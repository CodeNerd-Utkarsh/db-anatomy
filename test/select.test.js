// SELECT on one table (issue #11): scan, filter, project, sort, limit, distinct, aliases.
// Expected answers are computed in plain JavaScript from the same rows.
import { beforeAll, describe, expect, it } from 'vitest';
import { run } from '../engine/relational/execute.js';
import { sampleDb, sqlError } from './helpers.js';

let db;
let books;
let members;
let loans;
beforeAll(async () => {
  db = await sampleDb('library');
  const rows = (name) => db.tables.find((t) => t.name === name).rows;
  books = rows('books');
  members = rows('members');
  loans = rows('loans');
});
// These tests are about single-table semantics, so they read whole tables; index use is in index.test.js.
const query = (sql, options = {}) => run(db, sql, { index: false, ...options })[0];

describe('scan, project, filter', () => {
  it('SELECT * returns every column and row, typed', () => {
    const r = query('SELECT * FROM books');
    expect(r.columns).toEqual([
      { name: 'id', type: 'INTEGER' },
      { name: 'title', type: 'TEXT' },
      { name: 'year', type: 'INTEGER' },
      { name: 'genre', type: 'TEXT' },
      { name: 'isbn', type: 'TEXT' },
      { name: 'pages', type: 'INTEGER' },
    ]);
    expect(r.rows).toEqual(books.map((b) => [b.id, b.title, b.year, b.genre, b.isbn, b.pages]));
    expect(r.stats).toMatchObject({ examined: 60, returned: 60 });
  });

  it('WHERE with AND, expressions and aliases', () => {
    const r = query(
      "SELECT title AS t, pages * 2 AS double_pages, year FROM books WHERE year >= 2000 AND genre = 'Fiction'",
    );
    expect(r.columns.map((c) => c.name)).toEqual(['t', 'double_pages', 'year']);
    const expected = books
      .filter((b) => b.year >= 2000 && b.genre === 'Fiction')
      .map((b) => [b.title, b.pages * 2, b.year]);
    expect(r.rows).toEqual(expected);
    expect(r.stats).toMatchObject({ examined: 60, returned: expected.length });
  });

  it('IN, LIKE, BETWEEN, IS NULL', () => {
    expect(query("SELECT id FROM books WHERE genre IN ('Poetry', 'History')").rows.flat()).toEqual(
      books.filter((b) => ['Poetry', 'History'].includes(b.genre)).map((b) => b.id),
    );
    expect(query("SELECT id FROM books WHERE title LIKE 'the %'").rows.flat()).toEqual(
      books.filter((b) => /^the /i.test(b.title)).map((b) => b.id),
    );
    expect(query('SELECT id FROM books WHERE year BETWEEN 1990 AND 1999').rows.flat()).toEqual(
      books.filter((b) => b.year >= 1990 && b.year <= 1999).map((b) => b.id),
    );
    expect(query('SELECT id FROM members WHERE city IS NULL').rows.flat()).toEqual(
      members.filter((m) => m.city === null).map((m) => m.id),
    );
  });

  it('a comparison with NULL keeps nothing (UNKNOWN is not TRUE)', () => {
    expect(query('SELECT id FROM loans WHERE returned = NULL').rows).toEqual([]);
    expect(query('SELECT id FROM loans WHERE returned IS NULL').rows.length).toBe(
      loans.filter((l) => l.returned === null).length,
    );
  });

  it('table prefix and alias in column names', () => {
    expect(query('SELECT b.title FROM books b WHERE b.id = 1').rows).toEqual([[books[0].title]]);
    expect(query('SELECT books.title FROM books WHERE books.id = 1').rows).toEqual([[books[0].title]]);
  });

  it('SELECT without FROM', () => {
    expect(query("SELECT 1 + 1 AS two, UPPER('a')")).toMatchObject({
      columns: [{ name: 'two' }, { name: "UPPER('a')" }],
      rows: [[2, 'A']],
    });
  });
});

describe('ORDER BY, LIMIT, OFFSET, DISTINCT', () => {
  const byYearThenTitle = () =>
    [...books].sort((a, b) => b.year - a.year || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));

  it('ORDER BY several keys and directions', () => {
    expect(query('SELECT id FROM books ORDER BY year DESC, title').rows.flat()).toEqual(
      byYearThenTitle().map((b) => b.id),
    );
  });

  it('ORDER BY an alias or a column position', () => {
    const expected = [...books].sort((a, b) => a.pages - b.pages || a.id - b.id).map((b) => b.id);
    expect(query('SELECT id, pages AS p FROM books ORDER BY p, id').rows.map((r) => r[0])).toEqual(expected);
    expect(query('SELECT id, pages FROM books ORDER BY 2, 1').rows.map((r) => r[0])).toEqual(expected);
  });

  it('NULLs sort first ascending, last descending', () => {
    const asc = query('SELECT returned FROM loans ORDER BY returned').rows.flat();
    const nulls = loans.filter((l) => l.returned === null).length;
    expect(asc.slice(0, nulls).every((v) => v === null)).toBe(true);
    expect(
      query('SELECT returned FROM loans ORDER BY returned DESC')
        .rows.flat()
        .slice(-nulls)
        .every((v) => v === null),
    ).toBe(true);
  });

  it('LIMIT and OFFSET', () => {
    const all = byYearThenTitle().map((b) => b.id);
    expect(query('SELECT id FROM books ORDER BY year DESC, title LIMIT 5').rows.flat()).toEqual(
      all.slice(0, 5),
    );
    expect(query('SELECT id FROM books ORDER BY year DESC, title LIMIT 5 OFFSET 10').rows.flat()).toEqual(
      all.slice(10, 15),
    );
    expect(query('SELECT id FROM books OFFSET 58').rows.flat()).toEqual([59, 60]);
  });

  it('DISTINCT removes duplicate output rows, keeping first-seen order', () => {
    const genres = [...new Set(books.map((b) => b.genre))];
    expect(query('SELECT DISTINCT genre FROM books').rows.flat()).toEqual(genres);
    expect(query('SELECT DISTINCT genre FROM books ORDER BY genre').rows.flat()).toEqual([...genres].sort());
  });
});

describe('plan, stats and trace', () => {
  it('builds the operator tree in the expected order', () => {
    const { plan } = query('SELECT DISTINCT genre FROM books WHERE year > 2000 ORDER BY genre LIMIT 3');
    const ops = [];
    for (let node = plan; node; node = node.children[0]) ops.push(`${node.id} ${node.op}: ${node.detail}`);
    expect(ops).toEqual([
      'n1 Limit: 3',
      'n2 Distinct: remove duplicate rows',
      'n3 Project: genre',
      'n4 Sort: genre ASC',
      'n5 Filter: year > 2000',
      'n6 TableScan: books',
    ]);
  });

  it('counts rows in and out of each operator', () => {
    const { stats } = query('SELECT id FROM books WHERE year > 2000 LIMIT 2');
    const kept = books.filter((b) => b.year > 2000).length;
    expect(stats.nodes).toEqual({
      n1: { rowsIn: kept, rowsOut: 2 },
      n2: { rowsIn: kept, rowsOut: kept },
      n3: { rowsIn: 60, rowsOut: kept },
      n4: { rowsIn: 60, rowsOut: 60 },
    });
  });

  it('records read, emit and discard steps with reasons', () => {
    const trace = query("SELECT id FROM members WHERE city = 'Northport'", { trace: true }).trace.steps;
    expect(trace.filter((s) => s.kind === 'read')).toHaveLength(members.length);
    const first = members[0];
    const step = trace.find((s) => s.node === 'n2' && /** @type {any} */ (s.ref).row === 0);
    if (first.city === 'Northport')
      expect(step).toEqual({ node: 'n2', kind: 'emit', ref: { table: 'members', row: 0 } });
    else
      expect(step.reason).toBe(`city = 'Northport' is ${first.city === null ? 'UNKNOWN (NULL)' : 'false'}`);
  });

  it('no trace unless asked', () => {
    expect(query('SELECT id FROM books').trace).toBeUndefined();
  });
});

describe('errors', () => {
  it.each([
    ['SELECT nope FROM books', 'books has no column named nope'],
    ['SELECT titel FROM books', 'books has no column named titel'],
    ['SELECT * FROM book', 'No table named book'],
    ['SELECT x.title FROM books', 'Unknown table x in x.title'],
    ['SELECT id FROM books ORDER BY 9', 'ORDER BY 9: there are 1 columns'],
    ['SELECT *', 'SELECT * needs a FROM clause'],
    ['SELECT id FROM books WHERE COUNT(*) > 1', 'COUNT() can only be used in SELECT or HAVING'],
  ])('%s → %s', (sql, message) => {
    expect(sqlError(db, sql).message).toBe(message);
  });

  it('typos get a suggestion', () => {
    expect(sqlError(db, 'SELECT titel FROM books').hint).toBe('Did you mean title?');
    expect(sqlError(db, 'SELECT * FROM book').hint).toBe('Did you mean books?');
  });
});
