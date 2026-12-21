// Workbook loader (issue #7): samples load clean; broken workbooks give diagnostics, never crash.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadWorkbook } from '../engine/relational/loader.js';
import { coerce } from '../engine/relational/types.js';
import { SAMPLES } from '../samples/index.js';
import { createStore } from '../server/storage/files.js';
import { sampleDir } from './fixtures.js';

const store = createStore(await sampleDir());

describe('coerce (cell value → column type)', () => {
  it.each([
    ['42', 'INTEGER', 42],
    [42, 'INTEGER', 42],
    ['3.5', 'REAL', 3.5],
    [7, 'TEXT', '7'],
    ['TRUE', 'BOOLEAN', true],
    ['no', 'BOOLEAN', false],
    [0, 'BOOLEAN', false],
    ['2026-03-01', 'DATE', '2026-03-01'],
    ['2026-03-01T00:00:00.000Z', 'DATE', '2026-03-01'],
    [null, 'INTEGER', null],
  ])('%j as %s → %j', (value, type, expected) => {
    expect(coerce(value, /** @type {any} */ (type))).toEqual({ ok: true, value: expected });
  });

  it.each([
    ['abc', 'INTEGER'],
    [4.2, 'INTEGER'],
    ['', 'REAL'],
    ['maybe', 'BOOLEAN'],
    ['2026-13-45', 'DATE'],
    ['01/03/2026', 'DATE'],
  ])('%j is not a valid %s', (value, type) => {
    expect(coerce(value, /** @type {any} */ (type)).ok).toBe(false);
  });
});

describe('sample workbooks', () => {
  it.each(Object.keys(SAMPLES))('%s loads with no diagnostics', async (name) => {
    const { db: raw } = await store.loadRelational(name);
    const { db, diagnostics } = loadWorkbook(raw);
    expect(diagnostics).toEqual([]);
    expect(db.tables.map((t) => t.name)).toEqual(SAMPLES[name]().relational.tables.map((t) => t.name));
  });
});

/**
 * A small valid database to break in different ways.
 * @returns {any} loose on purpose: tests put wrong values in it
 */
function fixture() {
  return {
    name: 'fixture',
    tables: [
      {
        name: 'authors',
        header: ['id', 'name'],
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'name', type: 'TEXT', notNull: true },
        ],
        rows: [
          { id: 1, name: 'Ada' },
          { id: 2, name: 'Bram' },
        ],
      },
      {
        name: 'books',
        header: ['id', 'title', 'author_id', 'year'],
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'title', type: 'TEXT', unique: true },
          { name: 'author_id', type: 'INTEGER', fk: { table: 'authors', column: 'id' } },
          { name: 'year', type: 'INTEGER' },
        ],
        rows: [
          { id: 1, title: 'One', author_id: 1, year: 2001 },
          { id: 2, title: 'Two', author_id: 2, year: 2002 },
        ],
      },
    ],
    indexes: [{ name: 'idx_year', table: 'books', columns: ['year'], unique: false }],
  };
}

/** Run the loader and return just the messages, for readable assertions. */
const messagesOf = (raw) =>
  loadWorkbook(raw).diagnostics.map((d) => {
    const where = [d.table, d.row && `row ${d.row}`].filter(Boolean).join(' ');
    return `${d.severity}: ${where ? `${where}: ` : ''}${d.message}`;
  });

describe('broken workbooks give diagnostics', () => {
  it('the fixture itself is clean', () => {
    expect(messagesOf(fixture())).toEqual([]);
  });

  it('type mismatch keeps the raw value and points at the Excel row', () => {
    const raw = fixture();
    raw.tables[1].rows[1].year = 'soon';
    const { db, diagnostics } = loadWorkbook(raw);
    expect(diagnostics).toMatchObject([{ severity: 'error', table: 'books', column: 'year', row: 3 }]);
    expect(db.tables[1].rows[1].year).toBe('soon');
  });

  it('converts losslessly when it can (text "2001" in an INTEGER column)', () => {
    const raw = fixture();
    raw.tables[1].rows[0].year = '2001';
    const { db, diagnostics } = loadWorkbook(raw);
    expect(diagnostics).toEqual([]);
    expect(db.tables[1].rows[0].year).toBe(2001);
  });

  it('missing header column, extra column, duplicate and unnamed headers', () => {
    const raw = fixture();
    raw.tables[1].header = ['id', 'title', 'author_id', 'notes', 'id', ''];
    expect(messagesOf(raw)).toEqual([
      'error: books: Column id appears twice',
      'error: books: A column in row 1 has no name',
      'error: books: Column year is in _schema but missing from row 1; its values are NULL',
      'warning: books: Column notes has no _schema row and is ignored',
    ]);
  });

  it('NOT NULL, duplicate primary key and duplicate UNIQUE value', () => {
    const raw = fixture();
    raw.tables[0].rows.push({ id: 2, name: null });
    raw.tables[1].rows[1].title = 'One';
    expect(messagesOf(raw)).toEqual([
      'error: authors row 4: name must not be empty',
      'error: authors row 4: Duplicate primary key 2 (first in row 3)',
      'error: books row 3: Duplicate value One (first in row 2)',
    ]);
  });

  it('orphan foreign key is a warning; a bad FK target is an error', () => {
    const raw = fixture();
    raw.tables[1].rows[0].author_id = 99;
    expect(messagesOf(raw)).toEqual([
      'warning: books row 2: Orphan: author_id = 99 has no matching authors.id',
    ]);

    raw.tables[1].columns[2].fk = { table: 'writers', column: 'id' };
    expect(messagesOf(raw)).toEqual(['error: books: Foreign key points at writers.id, which does not exist']);
  });

  it('unknown type, no schema rows, no primary key, bad index', () => {
    const raw = fixture();
    raw.tables[0].columns[1].type = 'VARCHAR';
    raw.tables[1].columns = [];
    raw.indexes.push({ name: 'idx_ghost', table: 'ghosts', columns: ['x'], unique: false });
    raw.indexes.push({ name: 'idx_bad', table: 'authors', columns: ['nope'], unique: false });
    expect(messagesOf(raw)).toEqual([
      'error: authors: Unknown type VARCHAR (use INTEGER, REAL, TEXT, BOOLEAN, DATE); treated as TEXT',
      'warning: books: No _schema rows for books; types inferred from the data: id INTEGER, title TEXT, author_id INTEGER, year INTEGER',
      'warning: books: books has no primary key',
      'error: Index idx_ghost is on a table that does not exist: ghosts',
      'error: authors: Index idx_bad uses unknown column(s): nope',
    ]);
  });
});

describe('a broken .xlsx file end to end', () => {
  let dir;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('a workbook typed by hand in Excel, with no _schema sheet, still loads', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('people');
    sheet.addRow(['name', 'born']);
    sheet.addRow(['Ada', new Date('1990-05-01T00:00:00Z')]);
    sheet.addRow(['Bram', 1985]);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dir, 'relational'), { recursive: true });
    await workbook.xlsx.writeFile(join(dir, 'relational', 'handmade.xlsx'));

    const { db: raw } = await createStore(dir).loadRelational('handmade');
    const { db, diagnostics } = loadWorkbook(raw);
    expect(diagnostics.map((d) => d.severity)).toEqual(['warning', 'warning']); // no schema, no PK
    expect(db.tables[0].rows).toEqual([
      { name: 'Ada', born: '1990-05-01' },
      { name: 'Bram', born: '1985' },
    ]);
  });
});
