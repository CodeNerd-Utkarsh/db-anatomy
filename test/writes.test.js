// INSERT / UPDATE / DELETE with constraints (issue #10), against the Library sample.
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { run } from '../engine/relational/execute.js';
import { loadWorkbook } from '../engine/relational/loader.js';
import { createStore } from '../server/storage/files.js';
import { sampleDir } from './fixtures.js';
import { sampleDb, sqlError } from './helpers.js';

let db;
beforeEach(async () => {
  db = await sampleDb('library');
});
const rows = (name) => db.tables.find((t) => t.name === name).rows;
const one = (sql) => run(db, sql)[0];

describe('INSERT', () => {
  it('inserts several rows, applying DEFAULT and converting types', () => {
    const result = one(
      "INSERT INTO members (id, name, email, joined) VALUES (41, 'Kim', 'kim@example.com', '2026-12-01'), (42, 'Lee', 'lee@example.com', '2026-12-02')",
    );
    expect(result).toMatchObject({ message: 'Inserted 2 rows into members', affected: 2, changed: true });
    expect(rows('members').at(-1)).toEqual({
      id: 42,
      name: 'Lee',
      email: 'lee@example.com',
      city: null,
      joined: '2026-12-02',
      active: true,
    });
    expect(result.changes[0]).toMatchObject({ table: 'members', kind: 'insert', after: { id: 41 } });
  });

  it("converts losslessly ('7' → 7) and inserts all columns in order when none are listed", () => {
    one("INSERT INTO authors VALUES ('26', 'Nia Obi', 'Norland', 1980)");
    expect(rows('authors').at(-1)).toEqual({ id: 26, name: 'Nia Obi', country: 'Norland', born: 1980 });
  });

  it.each([
    [
      "INSERT INTO authors (id, name) VALUES (1, 'Dup')",
      'PRIMARY KEY',
      'Duplicate primary key in authors: id = 1 already exists (row 1)',
    ],
    ['INSERT INTO authors (id) VALUES (99)', 'NOT NULL', 'authors.name must not be empty (VALUES row 1)'],
    [
      "INSERT INTO authors (name) VALUES ('No id')",
      'NOT NULL',
      'authors.id must not be empty (VALUES row 1)',
    ],
    [
      "INSERT INTO authors (id, name, born) VALUES (99, 'X', 'long ago')",
      'TYPE',
      'authors.born (VALUES row 1): "long ago" is not a whole number',
    ],
    [
      "INSERT INTO loans (id, book_id, member_id, loaned, due) VALUES (999, 9999, 1, '2026-01-01', '2026-01-22')",
      'FOREIGN KEY',
      'loans.book_id = 9999 has no matching books.id',
    ],
    ['INSERT INTO book_authors VALUES (1, 1), (1, 1)', 'PRIMARY KEY', null],
  ])('%s → %s violation', (sql, constraint, message) => {
    const before = structuredClone(db);
    const error = sqlError(db, sql);
    expect(error.constraint).toBe(constraint);
    if (message) expect(error.message).toBe(message);
    expect(db).toEqual(before); // nothing changed
  });

  it('a duplicate UNIQUE value (members.email) is refused', () => {
    const email = rows('members')[0].email;
    const error = sqlError(
      db,
      `INSERT INTO members (id, name, email, joined) VALUES (99, 'X', '${email}', '2026-01-01')`,
    );
    expect(error).toMatchObject({ constraint: 'UNIQUE', column: 'email', row: 0 });
    expect(error.message).toBe(`Duplicate value in members: email = ${email} already exists (row 1)`);
  });

  it('the whole statement fails if any row fails', () => {
    const count = rows('authors').length;
    sqlError(db, "INSERT INTO authors (id, name) VALUES (100, 'OK'), (101, NULL)");
    expect(rows('authors').length).toBe(count);
  });

  it.each([
    ['INSERT INTO authors (id, name) VALUES (1)', 'VALUES row 1 has 1 values for 2 columns'],
    ['INSERT INTO authors (id, id) VALUES (1, 2)', 'Column id is listed twice'],
    [
      'INSERT INTO authors (id, name) VALUES (100, name)',
      "Column names can't be used in VALUES (found name)",
    ],
    ['INSERT INTO writers VALUES (1)', 'No table named writers'],
  ])('%s → %s', (sql, message) => {
    expect(sqlError(db, sql).message).toBe(message);
  });
});

describe('UPDATE', () => {
  it('updates matching rows; SET expressions see the old row', () => {
    const before = rows('books').filter((b) => b.genre === 'Poetry');
    const result = one("UPDATE books SET pages = pages + 10, title = UPPER(title) WHERE genre = 'Poetry'");
    expect(result.affected).toBe(before.length);
    const after = rows('books').filter((b) => b.genre === 'Poetry');
    expect(after.map((b) => b.pages)).toEqual(before.map((b) => b.pages + 10));
    expect(result.changes[0]).toMatchObject({
      kind: 'update',
      before: { pages: before[0].pages },
      after: { pages: before[0].pages + 10 },
    });
  });

  it('WHERE with NULL: returned IS NULL matches unreturned loans only', () => {
    const open = rows('loans').filter((l) => l.returned === null).length;
    expect(one("UPDATE loans SET returned = '2026-12-21' WHERE returned IS NULL").affected).toBe(open);
  });

  it('an UPDATE matching nothing changes nothing', () => {
    expect(one('UPDATE books SET pages = 1 WHERE id = -1')).toMatchObject({ affected: 0, changed: false });
  });

  it.each([
    ['UPDATE authors SET id = 2 WHERE id = 1', 'PRIMARY KEY'],
    ['UPDATE authors SET name = NULL WHERE id = 1', 'NOT NULL'],
    ["UPDATE books SET year = 'recent' WHERE id = 1", 'TYPE'],
    ['UPDATE loans SET member_id = 999 WHERE id = 1', 'FOREIGN KEY'],
  ])('%s → %s violation', (sql, constraint) => {
    const before = structuredClone(db);
    expect(sqlError(db, sql).constraint).toBe(constraint);
    expect(db).toEqual(before);
  });

  it('changing a key that others reference is refused (RESTRICT)', () => {
    const referenced = rows('book_authors')[0].author_id;
    expect(sqlError(db, `UPDATE authors SET id = 1000 WHERE id = ${referenced}`).message).toMatch(
      new RegExp(`^Can't change authors.id from ${referenced}: book_authors.author_id still refers to it`),
    );
  });

  it('table prefixes and aliases', () => {
    expect(one('UPDATE books b SET pages = b.pages WHERE b.id = 1').affected).toBe(1);
    expect(sqlError(db, 'UPDATE books SET pages = 1 WHERE authors.id = 1').message).toBe(
      'Unknown table authors in authors.id',
    );
  });
});

describe('DELETE', () => {
  it('deletes matching rows', () => {
    const result = one('DELETE FROM loans WHERE returned IS NOT NULL');
    expect(rows('loans').every((l) => l.returned === null)).toBe(true);
    expect(result.changes.every((c) => c.kind === 'delete')).toBe(true);
  });

  it('refuses to delete a row others reference (RESTRICT, the default)', () => {
    const member = rows('loans')[0].member_id;
    const error = sqlError(db, `DELETE FROM members WHERE id = ${member}`);
    expect(error).toMatchObject({ constraint: 'FOREIGN KEY', table: 'loans', column: 'member_id' });
    expect(error.message).toMatch(
      /^Can't delete members row \d+: loans.member_id = \d+ still refers to it \(row \d+\)$/,
    );
  });

  it('ON DELETE CASCADE removes referencing rows, recursively', () => {
    run(
      db,
      `CREATE TABLE shelves (id INTEGER PRIMARY KEY);
       CREATE TABLE boxes (id INTEGER PRIMARY KEY, shelf_id INTEGER REFERENCES shelves (id) ON DELETE CASCADE);
       CREATE TABLE items (id INTEGER PRIMARY KEY, box_id INTEGER REFERENCES boxes (id) ON DELETE CASCADE);
       INSERT INTO shelves VALUES (1), (2);
       INSERT INTO boxes VALUES (10, 1), (11, 1), (12, 2);
       INSERT INTO items VALUES (100, 10), (101, 11), (102, 12)`,
    );
    expect(one('DELETE FROM shelves WHERE id = 1').message).toBe(
      'Deleted 1 row from shelves (and 2 from boxes, 2 from items by ON DELETE CASCADE)',
    );
    expect(rows('boxes')).toEqual([{ id: 12, shelf_id: 2 }]);
    expect(rows('items')).toEqual([{ id: 102, box_id: 12 }]);
  });

  it('a cascade that reaches a RESTRICT key stops the whole delete', () => {
    run(
      db,
      `CREATE TABLE a (id INTEGER PRIMARY KEY);
       CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE CASCADE);
       CREATE TABLE c (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b (id));
       INSERT INTO a VALUES (1); INSERT INTO b VALUES (1, 1); INSERT INTO c VALUES (1, 1)`,
    );
    const before = structuredClone(db);
    expect(sqlError(db, 'DELETE FROM a').constraint).toBe('FOREIGN KEY');
    expect(db).toEqual(before);
  });

  it('DELETE without WHERE empties a table nobody references', () => {
    expect(one('DELETE FROM loans').affected).toBe(150);
    expect(rows('loans')).toEqual([]);
  });
});

describe('writes persist to the workbook', () => {
  it('insert, update and delete survive save and reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
    try {
      await cp(await sampleDir(), dir, { recursive: true });
      const store = createStore(dir);
      run(
        db,
        "INSERT INTO authors (id, name) VALUES (26, 'New Author'); UPDATE books SET pages = 1 WHERE id = 1; DELETE FROM loans WHERE id = 1",
      );
      await store.saveRelational(db);

      const { db: raw } = await store.loadRelational('library');
      const { db: reloaded, diagnostics } = loadWorkbook(raw);
      expect(diagnostics).toEqual([]);
      const get = (name) => reloaded.tables.find((t) => t.name === name).rows;
      expect(get('authors').at(-1)).toEqual({ id: 26, name: 'New Author', country: null, born: null });
      expect(get('books')[0].pages).toBe(1);
      expect(get('loans').some((l) => l.id === 1)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
