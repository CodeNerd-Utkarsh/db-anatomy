// Index use in the planner and EXPLAIN (issue #13). Library has idx_books_year and idx_loans_member,
// and every primary key gets its own index.
import { beforeAll, describe, expect, it } from 'vitest';
import { run } from '../engine/relational/execute.js';
import { sampleDb } from './helpers.js';

let db;
let books;
let loans;
beforeAll(async () => {
  db = await sampleDb('library');
  books = db.tables.find((t) => t.name === 'books').rows;
  loans = db.tables.find((t) => t.name === 'loans').rows;
});
const q = (sql, options) => run(db, sql, options)[0];
/** The leaf that reads the first table. */
const access = (plan) => (plan.children.length ? access(plan.children[0]) : plan);
const ids = (r) => r.rows.map((row) => row[0]).sort((a, b) => a - b);

describe('the planner uses an index when WHERE matches its leading column', () => {
  it('same query with and without the index: different plans, same rows, far fewer examined', () => {
    const sql = 'SELECT id FROM books WHERE year = 1999';
    const withIndex = q(sql);
    const without = q(sql, { index: false });
    const expected = books.filter((b) => b.year === 1999).map((b) => b.id);

    expect(access(withIndex.plan)).toMatchObject({
      op: 'IndexSeek',
      detail: 'books using idx_books_year (year = 1999)',
    });
    expect(access(without.plan)).toMatchObject({ op: 'TableScan', detail: 'books' });
    expect(ids(withIndex)).toEqual(expected);
    expect(ids(without)).toEqual(expected);
    expect(withIndex.stats.examined).toBe(expected.length);
    expect(without.stats.examined).toBe(60);
  });

  it.each([
    ['year > 2010', (b) => b.year > 2010, 'year > 2010'],
    ['year >= 1990 AND year < 2000', (b) => b.year >= 1990 && b.year < 2000, 'year >= 1990 and < 2000'],
    ['year BETWEEN 1980 AND 1989', (b) => b.year >= 1980 && b.year <= 1989, 'year >= 1980 and <= 1989'],
    ['2015 <= year', (b) => b.year >= 2015, 'year >= 2015'],
    ["year < 1970 AND genre = 'Poetry'", (b) => b.year < 1970 && b.genre === 'Poetry', 'year < 1970'],
  ])('range: %s', (where, test, detail) => {
    const r = q(`SELECT id FROM books WHERE ${where}`);
    const seek = access(r.plan);
    expect(seek.op).toBe('IndexSeek');
    expect(seek.detail).toBe(`books using idx_books_year (${detail})`);
    expect(ids(r)).toEqual(books.filter(test).map((b) => b.id));
    expect(r.stats.examined).toBe(books.filter((b) => test({ ...b, genre: 'Poetry' })).length); // rows in the range
  });

  it('primary key equality uses the implicit unique index and reads one row', () => {
    const r = q('SELECT title FROM books WHERE id = 42');
    expect(access(r.plan).detail).toBe('books using books_pkey (id = 42)');
    expect(r.rows).toEqual([[books.find((b) => b.id === 42).title]]);
    expect(r.stats.examined).toBe(1);
  });

  it('prefers an equality on a unique index over a range on another', () => {
    expect(access(q('SELECT * FROM books WHERE year > 1900 AND id = 7').plan).detail).toBe(
      'books using books_pkey (id = 7)',
    );
  });

  it.each([
    ["SELECT * FROM books WHERE genre = 'Poetry'", 'no index on genre'],
    ['SELECT * FROM books WHERE year = 1999 OR id = 1', 'OR'],
    ['SELECT * FROM books WHERE NOT year = 1999', 'NOT'],
    ['SELECT * FROM books WHERE year + 1 = 2000', 'expression on the column'],
    ['SELECT * FROM books WHERE year = pages', 'not a constant'],
    ['SELECT * FROM books WHERE year = NULL', 'NULL'],
    ['SELECT * FROM books', 'no WHERE'],
  ])('falls back to a scan: %s (%s)', (sql) => {
    expect(access(q(sql).plan).op).toBe('TableScan');
  });

  it('works under joins and aggregates, on the first table', () => {
    const r = q('SELECT COUNT(*) FROM loans l JOIN books b ON b.id = l.book_id WHERE l.member_id = 3');
    expect(access(r.plan)).toMatchObject({
      op: 'IndexSeek',
      detail: 'loans AS l using idx_loans_member (member_id = 3)',
    });
    expect(r.rows).toEqual([[loans.filter((l) => l.member_id === 3).length]]);
  });

  it('reports the B+ tree nodes the seek visited', () => {
    const r = q('SELECT id FROM books WHERE year = 1999');
    const seek = r.stats.nodes[access(r.plan).id].seek;
    expect(seek.path).toHaveLength(seek.height);
    expect(seek.leaves.length).toBeGreaterThanOrEqual(1);
    const trace = q('SELECT id FROM books WHERE year = 1999', { trace: true }).trace.steps;
    expect(trace[0]).toMatchObject({ kind: 'seek', path: seek.path });
  });

  it('a new index is used right away, and a write is seen by the next seek', async () => {
    const copy = await sampleDb('library');
    run(copy, 'CREATE INDEX idx_books_pages ON books (pages)');
    expect(access(run(copy, 'SELECT id FROM books WHERE pages > 500')[0].plan).detail).toMatch(
      /idx_books_pages/,
    );
    const before = run(copy, 'SELECT id FROM books WHERE year = 1999')[0].rows.length;
    run(
      copy,
      "INSERT INTO books (id, title, year, genre, isbn, pages) VALUES (999, 'New', 1999, 'Poetry', '978-0-00-000000-0', 10)",
    );
    expect(run(copy, 'SELECT id FROM books WHERE year = 1999')[0].rows.length).toBe(before + 1);
  });
});

describe('EXPLAIN', () => {
  it('returns the plan as a tree and as text, without running', () => {
    const r = q('EXPLAIN SELECT title FROM books WHERE year = 1999 ORDER BY title');
    expect(r.explain).toBe(true);
    expect(r.stats).toBeUndefined();
    expect(r.rows.flat()).toEqual([
      'Project title',
      '└─ Sort title ASC',
      '   └─ Filter year = 1999',
      '      └─ IndexSeek books using idx_books_year (year = 1999)',
    ]);
  });

  it('draws joins with both branches', () => {
    const lines = q(
      'EXPLAIN SELECT b.title FROM books b JOIN book_authors ba ON ba.book_id = b.id',
    ).rows.flat();
    expect(lines).toEqual([
      'Project title',
      '└─ HashJoin INNER JOIN ON ba.book_id = b.id',
      '   ├─ TableScan books AS b',
      '   └─ TableScan book_authors AS ba',
    ]);
  });

  it('explains writes without changing anything', () => {
    expect(q('EXPLAIN DELETE FROM loans WHERE member_id = 3').rows.flat()).toEqual([
      'Delete loans',
      '└─ Filter member_id = 3',
      '   └─ TableScan loans',
    ]);
    expect(q('EXPLAIN UPDATE books SET pages = pages + 1 WHERE id = 1').rows.flat()[0]).toBe(
      'Update set pages = pages + 1',
    );
    expect(q("EXPLAIN INSERT INTO authors (id, name) VALUES (100, 'X')").rows.flat()).toEqual([
      'Insert 1 row(s) into authors',
    ]);
    expect(q('SELECT COUNT(*) FROM loans').rows).toEqual([[150]]);
  });
});
