// DDL (issue #9): CREATE/DROP TABLE and INDEX, and the round trip through a workbook.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqlError } from '../engine/relational/errors.js';
import { run } from '../engine/relational/execute.js';
import { loadWorkbook } from '../engine/relational/loader.js';
import { createStore } from '../server/storage/files.js';

/** @type {import('../engine/types.js').RelationalDatabase} */
let db;
beforeEach(() => {
  db = { name: 'test', tables: [], indexes: [] };
  run(db, 'CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE)');
});

/** Run SQL that must fail, and return the SqlError. */
function sqlError(sql) {
  try {
    run(db, sql);
  } catch (error) {
    expect(error).toBeInstanceOf(SqlError);
    return error;
  }
  throw new Error(`Expected an error for: ${sql}`);
}

describe('CREATE TABLE', () => {
  it('stores columns with their constraints', () => {
    const [result] = run(
      db,
      `CREATE TABLE books (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        author_id INTEGER REFERENCES authors (id) ON DELETE CASCADE,
        status TEXT DEFAULT 'available',
        price REAL DEFAULT 9,
        year INT,
        UNIQUE (title, year)
      )`,
    );
    expect(result).toEqual({ message: 'Created table books (6 columns)', changed: true });
    expect(db.tables[1].columns).toEqual([
      { name: 'id', type: 'INTEGER', pk: true },
      { name: 'title', type: 'TEXT', notNull: true },
      { name: 'author_id', type: 'INTEGER', fk: { table: 'authors', column: 'id', onDelete: 'CASCADE' } },
      { name: 'status', type: 'TEXT', default: 'available' },
      { name: 'price', type: 'REAL', default: 9 },
      { name: 'year', type: 'INTEGER' },
    ]);
    expect(db.indexes).toEqual([
      { name: 'uq_books_title_year', table: 'books', columns: ['title', 'year'], unique: true },
    ]);
  });

  it('composite primary key and table-level foreign key (RESTRICT is the default)', () => {
    run(db, 'CREATE TABLE books (id INTEGER PRIMARY KEY)');
    run(
      db,
      'CREATE TABLE book_authors (book_id INTEGER, author_id INTEGER, PRIMARY KEY (book_id, author_id), FOREIGN KEY (author_id) REFERENCES Authors (ID))',
    );
    expect(db.tables[2].columns).toEqual([
      { name: 'book_id', type: 'INTEGER', pk: true },
      { name: 'author_id', type: 'INTEGER', pk: true, fk: { table: 'authors', column: 'id' } },
    ]);
  });

  it('a table may reference itself', () => {
    run(db, 'CREATE TABLE staff (id INTEGER PRIMARY KEY, manager_id INTEGER REFERENCES staff (id))');
    expect(db.tables[1].columns[1].fk).toEqual({ table: 'staff', column: 'id' });
  });

  it.each([
    ['CREATE TABLE AUTHORS (id INTEGER)', 'Table AUTHORS already exists'],
    ['CREATE TABLE _secret (id INTEGER)', 'Invalid table name _secret'],
    ['CREATE TABLE t (a INTEGER, A TEXT)', 'Column A appears twice'],
    [
      'CREATE TABLE t (a INTEGER PRIMARY KEY, b INTEGER, PRIMARY KEY (b))',
      'A table can have only one primary key',
    ],
    ['CREATE TABLE t (a INTEGER REFERENCES writers (id))', 'No table named writers'],
    [
      'CREATE TABLE t (a INTEGER REFERENCES authors (name))',
      'a references authors.name, which is not a primary key or UNIQUE',
    ],
    ['CREATE TABLE t (a TEXT REFERENCES authors (id))', 'a is TEXT but authors.id is INTEGER'],
    ["CREATE TABLE t (a INTEGER DEFAULT 'lots')", 'DEFAULT for a: "lots" is not a whole number'],
    ['CREATE TABLE t (a INTEGER DEFAULT b)', 'DEFAULT for a must be a fixed value'],
    ['CREATE TABLE t (a INTEGER, PRIMARY KEY (z))', 't has no column named z'],
  ])('%s → %s', (sql, message) => {
    expect(sqlError(sql).message).toBe(message);
  });

  it('suggests a close table name', () => {
    expect(sqlError('CREATE TABLE t (a INTEGER REFERENCES author (id))').hint).toBe('Did you mean authors?');
  });
});

describe('DROP TABLE', () => {
  it('drops a table and its indexes', () => {
    run(db, 'CREATE INDEX idx_name ON authors (name)');
    expect(run(db, 'DROP TABLE authors')).toEqual([
      { message: 'Dropped table authors (0 rows) and its index idx_name', changed: true },
    ]);
    expect(db.tables).toEqual([]);
    expect(db.indexes).toEqual([]);
  });

  it('refuses while a foreign key points at it (RESTRICT)', () => {
    run(db, 'CREATE TABLE books (id INTEGER PRIMARY KEY, author_id INTEGER REFERENCES authors (id))');
    const error = sqlError('DROP TABLE authors');
    expect(error).toMatchObject({
      message: "Can't drop authors: books.author_id references it",
      constraint: 'FOREIGN KEY',
      hint: 'Drop books first',
    });
    run(db, 'DROP TABLE books; DROP TABLE authors');
    expect(db.tables).toEqual([]);
  });

  it('IF EXISTS skips a missing table without changing anything', () => {
    expect(run(db, 'DROP TABLE IF EXISTS ghosts')).toEqual([
      { message: 'No table ghosts; nothing dropped', changed: false },
    ]);
    expect(sqlError('DROP TABLE ghosts').message).toBe('No table named ghosts');
  });
});

describe('CREATE / DROP INDEX', () => {
  it('creates and drops indexes, using the real column spelling', () => {
    expect(run(db, 'CREATE INDEX idx_name ON Authors (NAME)')[0].message).toBe(
      'Created index idx_name on authors (name)',
    );
    expect(db.indexes).toEqual([{ name: 'idx_name', table: 'authors', columns: ['name'], unique: false }]);
    run(db, 'DROP INDEX idx_name');
    expect(db.indexes).toEqual([]);
  });

  it('a unique index is refused over duplicate data', () => {
    db.tables[0].rows.push({ id: 1, name: 'Ada', email: null }, { id: 2, name: 'Ada', email: null });
    expect(sqlError('CREATE UNIQUE INDEX ux_name ON authors (name)')).toMatchObject({
      message: "Can't create unique index ux_name: rows 1 and 2 share name = Ada",
      constraint: 'UNIQUE',
      row: 1,
    });
  });

  it.each([
    ['CREATE INDEX i ON ghosts (a)', 'No table named ghosts'],
    ['CREATE INDEX i ON authors (nam)', 'authors has no column named nam'],
    ['DROP INDEX nope', 'No index named nope'],
  ])('%s → %s', (sql, message) => {
    expect(sqlError(sql).message).toBe(message);
  });

  it('duplicate index names are refused', () => {
    run(db, 'CREATE INDEX i ON authors (name)');
    expect(sqlError('CREATE INDEX I ON authors (email)').message).toBe('Index I already exists');
  });
});

describe('round trip through a workbook', () => {
  let dir;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('create → save → reload gives the same schema', async () => {
    run(
      db,
      `CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, author_id INTEGER REFERENCES authors (id) ON DELETE CASCADE,
         available BOOLEAN DEFAULT TRUE, added DATE DEFAULT '2026-01-01', price REAL DEFAULT 1.5, UNIQUE (title, author_id));
       CREATE UNIQUE INDEX ux_email ON authors (email);
       CREATE INDEX idx_books_author ON books (author_id)`,
    );
    const store = createStore(dir);
    await store.saveRelational(db);

    const { db: raw } = await store.loadRelational('test');
    const { db: reloaded, diagnostics } = loadWorkbook(raw);
    expect(diagnostics).toEqual([]);
    expect(reloaded.tables.map(({ name, columns, rows }) => ({ name, columns, rows }))).toEqual(db.tables);
    expect(reloaded.indexes).toEqual(db.indexes);
  });
});
