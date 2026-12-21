// NFR-PERF: tables up to 10,000 rows; a query without a trace runs in under 200 ms, and a
// trace is capped so it stays small enough to send and animate.
import { describe, expect, it } from 'vitest';
import { run } from '../engine/relational/execute.js';
import { run as runDocuments } from '../engine/document/execute.js';
import { TRACE_LIMIT } from '../engine/trace.js';

const N = 10_000;
const BUDGET_MS = 200;

function relational() {
  const db = /** @type {any} */ ({ name: 'perf', tables: [], indexes: [] });
  run(db, 'CREATE TABLE customers (id INTEGER PRIMARY KEY, city TEXT NOT NULL)');
  run(
    db,
    'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id), total REAL)',
  );
  const customers = db.tables.find((t) => t.name === 'customers');
  const orders = db.tables.find((t) => t.name === 'orders');
  for (let i = 1; i <= 1000; i++) customers.rows.push({ id: i, city: `City ${i % 25}` });
  for (let i = 1; i <= N; i++) orders.rows.push({ id: i, customer_id: (i % 1000) + 1, total: (i * 7) % 500 });
  return db;
}

/** The best of three runs, so one slow moment on a busy CI machine doesn't fail the build. */
function fastest(fn) {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    fn();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

describe(`${N.toLocaleString('en')} rows, no trace, under ${BUDGET_MS} ms`, () => {
  const db = relational();
  for (const sql of [
    'SELECT * FROM orders WHERE total > 250',
    'SELECT * FROM orders ORDER BY total DESC LIMIT 20',
    'SELECT customer_id, COUNT(*), SUM(total) FROM orders GROUP BY customer_id',
    'SELECT c.city, SUM(o.total) FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.city',
  ]) {
    it(sql, () => {
      expect(run(db, sql).at(-1).rows.length).toBeGreaterThan(0);
      expect(fastest(() => run(db, sql))).toBeLessThan(BUDGET_MS);
    });
  }

  it('a document find and an aggregation', () => {
    const docs = Array.from({ length: N }, (_, i) => ({
      _id: i + 1,
      customer: (i % 1000) + 1,
      total: (i * 7) % 500,
    }));
    const ddb = /** @type {any} */ ({
      name: 'perf',
      collections: { orders: docs },
      meta: { indexes: [], validators: {} },
    });
    for (const q of [
      'db.orders.find({ total: { $gt: 250 } })',
      'db.orders.aggregate([{ $group: { _id: "$customer", n: { $sum: 1 } } }, { $sort: { n: -1 } }])',
    ])
      expect(fastest(() => runDocuments(ddb, q))).toBeLessThan(BUDGET_MS);
  });

  it(`a trace stops at ${TRACE_LIMIT.toLocaleString('en')} steps and says so`, () => {
    const result = run(db, 'SELECT * FROM orders WHERE total > 250', { trace: true }).at(-1);
    expect(result.trace.steps.length).toBeLessThanOrEqual(TRACE_LIMIT);
    expect(result.trace.truncated).toBe(true);
  });
});
