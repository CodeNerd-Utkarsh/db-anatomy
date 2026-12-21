// Joins (nested loop + hash) and aggregates (issue #12), against Library and Shop.
// Expected answers are computed in plain JavaScript from the same rows.
import { beforeAll, describe, expect, it } from 'vitest';
import { run } from '../engine/relational/execute.js';
import { sampleDb, sqlError } from './helpers.js';

let library;
let shop;
let t; // table rows by name, across both
beforeAll(async () => {
  library = await sampleDb('library');
  shop = await sampleDb('shop');
  t = Object.fromEntries([...library.tables, ...shop.tables].map((x) => [x.name, x.rows]));
});
const q = (db, sql, options) => run(db, sql, options)[0];
/** The first join node in a plan (depth-first). */
const findJoin = (plan) => (plan.op.endsWith('Join') ? plan : plan.children.map(findJoin).find(Boolean));
const sorted = (rows) => [...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

describe('joins', () => {
  const bookAuthorSql = `SELECT b.title, a.name FROM books b
    JOIN book_authors ba ON ba.book_id = b.id
    JOIN authors a ON a.id = ba.author_id`;

  it('INNER JOIN across three tables', () => {
    const expected = t.book_authors.map((ba) => [
      t.books.find((b) => b.id === ba.book_id).title,
      t.authors.find((a) => a.id === ba.author_id).name,
    ]);
    expect(sorted(q(library, bookAuthorSql).rows)).toEqual(sorted(expected));
  });

  it('hash and nested loop give the same rows; the plan shows which ran', () => {
    const hash = q(library, bookAuthorSql, { join: 'hash' });
    const nested = q(library, bookAuthorSql, { join: 'nested' });
    expect(sorted(hash.rows)).toEqual(sorted(nested.rows));
    const ops = (plan) => (plan.children.length ? [plan.op, ...plan.children.flatMap(ops)] : [plan.op]);
    expect(ops(hash.plan).filter((o) => o.endsWith('Join'))).toEqual(['HashJoin', 'HashJoin']);
    expect(ops(nested.plan).filter((o) => o.endsWith('Join'))).toEqual(['NestedLoopJoin', 'NestedLoopJoin']);
  });

  it('a nested loop does n × m comparisons; a hash join about n + m', () => {
    const sql = 'SELECT * FROM books b JOIN book_authors ba ON ba.book_id = b.id';
    const join = (r) => r.stats.nodes[findJoin(r.plan).id];
    expect(join(q(library, sql, { join: 'nested' })).comparisons).toBe(60 * 80);
    expect(join(q(library, sql, { join: 'hash' })).comparisons).toBe(60 + 80);
  });

  it('auto picks a hash join for an equality and a nested loop otherwise', () => {
    const first = (sql) => findJoin(q(library, sql).plan).op;
    expect(first('SELECT * FROM books b JOIN book_authors ba ON ba.book_id = b.id')).toBe('HashJoin');
    expect(first('SELECT * FROM books b JOIN loans l ON l.book_id = b.id AND l.returned IS NULL')).toBe(
      'NestedLoopJoin',
    );
    expect(first('SELECT * FROM books b JOIN authors a ON b.year > a.born + 60')).toBe('NestedLoopJoin');
  });

  it('LEFT JOIN keeps unmatched rows with NULLs, with both algorithms', () => {
    const sql = 'SELECT a.id, ba.book_id FROM authors a LEFT JOIN book_authors ba ON ba.author_id = a.id';
    const expected = t.authors.flatMap((a) => {
      const links = t.book_authors.filter((ba) => ba.author_id === a.id);
      return links.length ? links.map((ba) => [a.id, ba.book_id]) : [[a.id, null]];
    });
    expect(sorted(q(library, sql, { join: 'hash' }).rows)).toEqual(sorted(expected));
    expect(sorted(q(library, sql, { join: 'nested' }).rows)).toEqual(sorted(expected));
  });

  it('LEFT JOIN … WHERE right IS NULL finds rows with no match', () => {
    const never = t.books.filter((b) => !t.loans.some((l) => l.book_id === b.id)).map((b) => b.id);
    expect(
      q(
        library,
        'SELECT b.id FROM books b LEFT JOIN loans l ON l.book_id = b.id WHERE l.id IS NULL',
      ).rows.flat(),
    ).toEqual(never);
  });

  it('SELECT * over a join returns every column of both tables', () => {
    const r = q(library, 'SELECT * FROM book_authors ba JOIN authors a ON a.id = ba.author_id LIMIT 1');
    expect(r.columns.map((c) => c.name)).toEqual(['book_id', 'author_id', 'id', 'name', 'country', 'born']);
  });

  it.each([
    [
      'SELECT id FROM authors a JOIN book_authors ba ON ba.author_id = a.id JOIN books b ON b.id = ba.book_id',
      'Column id is ambiguous: a.id or b.id',
    ],
    ['SELECT * FROM books b JOIN authors a ON a.id = x.id', 'Unknown table x in x.id'],
    ['SELECT * FROM books JOIN books ON books.id = books.id', 'books appears twice in FROM'],
  ])('%s → error', (sql, message) => {
    expect(sqlError(library, sql).message).toBe(message);
  });

  it('ON may only use tables joined so far', () => {
    const error = sqlError(
      library,
      'SELECT * FROM books b JOIN book_authors ba ON ba.author_id = a.id JOIN authors a ON a.id = ba.author_id',
    );
    expect(error.hint).toBe('ON can only use tables joined so far');
  });

  it('forcing a hash join without an equality is refused', () => {
    expect(() =>
      run(library, 'SELECT * FROM books b JOIN authors a ON b.year > a.born', { join: 'hash' }),
    ).toThrow('A hash join needs ON to be one equality between the two sides');
  });
});

describe('aggregates', () => {
  it('COUNT(*), COUNT(col), COUNT(DISTINCT col), SUM, AVG, MIN, MAX over a table', () => {
    const r = q(
      library,
      'SELECT COUNT(*), COUNT(returned), COUNT(DISTINCT member_id), MIN(loaned), MAX(loaned) FROM loans',
    );
    const returned = t.loans.filter((l) => l.returned !== null);
    const loaned = t.loans.map((l) => l.loaned).sort();
    expect(r.rows).toEqual([
      [150, returned.length, new Set(t.loans.map((l) => l.member_id)).size, loaned[0], loaned.at(-1)],
    ]);
    expect(r.columns.map((c) => c.name)).toEqual([
      'COUNT(*)',
      'COUNT(returned)',
      'COUNT(DISTINCT member_id)',
      'MIN(loaned)',
      'MAX(loaned)',
    ]);
  });

  it('GROUP BY with SUM, AVG and ORDER BY an aggregate', () => {
    const r = q(
      library,
      'SELECT genre, COUNT(*) AS n, SUM(pages) AS total, AVG(pages) AS average FROM books GROUP BY genre ORDER BY n DESC, genre',
    );
    const groups = new Map();
    for (const b of t.books) groups.set(b.genre, [...(groups.get(b.genre) ?? []), b.pages]);
    const expected = [...groups]
      .map(([g, p]) => [g, p.length, p.reduce((a, b) => a + b, 0), p.reduce((a, b) => a + b, 0) / p.length])
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    expect(r.rows).toEqual(expected);
  });

  it('HAVING filters groups', () => {
    const counts = new Map();
    for (const l of t.loans) counts.set(l.member_id, (counts.get(l.member_id) ?? 0) + 1);
    const busy = [...counts]
      .filter(([, n]) => n >= 6)
      .map(([m]) => m)
      .sort((a, b) => a - b);
    expect(
      q(
        library,
        'SELECT member_id FROM loans GROUP BY member_id HAVING COUNT(*) >= 6 ORDER BY member_id',
      ).rows.flat(),
    ).toEqual(busy);
  });

  it('aggregates over a join (order totals in Shop)', () => {
    const r = q(
      shop,
      `SELECT o.id, SUM(oi.qty * oi.unit_price) AS total FROM orders o JOIN order_items oi ON oi.order_id = o.id
       GROUP BY o.id ORDER BY total DESC LIMIT 3`,
    );
    const totals = t.orders.map((o) => [
      o.id,
      t.order_items.filter((i) => i.order_id === o.id).reduce((s, i) => s + i.qty * i.unit_price, 0),
    ]);
    totals.sort((a, b) => b[1] - a[1]);
    expect(r.rows.map(([id, total]) => [id, Math.round(Number(total) * 100)])).toEqual(
      totals.slice(0, 3).map(([id, x]) => [id, Math.round(x * 100)]),
    );
  });

  it('NULL handling: NULLs skipped, all-NULL gives NULL, COUNT gives 0, empty input is one group', () => {
    expect(
      q(library, 'SELECT COUNT(*), COUNT(returned), SUM(id), MAX(returned) FROM loans WHERE id < 0').rows,
    ).toEqual([[0, 0, null, null]]);
    expect(q(library, 'SELECT MAX(returned) FROM loans WHERE returned IS NULL').rows).toEqual([[null]]);
    expect(q(library, 'SELECT genre, COUNT(*) FROM books WHERE id < 0 GROUP BY genre').rows).toEqual([]);
    const cities = t.members.filter((m) => m.city !== null);
    expect(q(library, 'SELECT COUNT(city), COUNT(*) FROM members').rows).toEqual([
      [cities.length, t.members.length],
    ]);
  });

  it('NULL forms its own group', () => {
    const r = q(library, 'SELECT city, COUNT(*) FROM members GROUP BY city ORDER BY city');
    expect(r.rows[0]).toEqual([null, t.members.filter((m) => m.city === null).length]);
  });

  it('the plan shows the Aggregate step and HAVING filter', () => {
    const { plan } = q(library, 'SELECT genre, COUNT(*) FROM books GROUP BY genre HAVING COUNT(*) > 5');
    expect(plan.op).toBe('Project');
    expect(plan.children[0]).toMatchObject({ op: 'Filter', detail: 'HAVING COUNT(*) > 5' });
    expect(plan.children[0].children[0]).toMatchObject({
      op: 'Aggregate',
      detail: 'group by genre; COUNT(*)',
    });
  });

  it.each([
    [
      'SELECT title, COUNT(*) FROM books GROUP BY genre',
      'books.title must be in GROUP BY or inside an aggregate',
    ],
    ['SELECT * FROM books GROUP BY genre', 'books.id must be in GROUP BY or inside an aggregate'],
    ['SELECT genre FROM books HAVING genre = 1', 'HAVING needs GROUP BY or an aggregate'],
    ['SELECT SUM(COUNT(*)) FROM books', "Aggregates can't be nested: SUM(COUNT(*))"],
  ])('%s → error', (sql, message) => {
    expect(sqlError(library, sql).message).toBe(message);
  });

  it('SUM of text is a type error', () => {
    expect(sqlError(library, 'SELECT SUM(title) FROM books')).toMatchObject({
      constraint: 'TYPE',
      message: expect.stringMatching(/^SUM needs numbers/),
    });
  });
});
