// Trace format v1 (issue #14): every trace matches docs/schema/trace-v1.json, and representative
// queries match their saved "golden" traces in test/golden/, so any change to what the engine
// records shows up as a diff in review.
//
// After an intended change, regenerate with:  UPDATE_GOLDEN=1 npm test -- trace
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { run as runDocument } from '../engine/document/execute.js';
import { run } from '../engine/relational/execute.js';
import { SAMPLES } from '../samples/index.js';
import { TRACE_VERSION } from '../engine/trace.js';
import { sampleDb } from './helpers.js';

const schema = JSON.parse(readFileSync(join(import.meta.dirname, '../docs/schema/trace-v1.json'), 'utf8'));
const validate = new Ajv2020({ allErrors: true }).compile(schema);
const GOLDEN = join(import.meta.dirname, 'golden');

/** Representative queries, one golden file each. */
const CASES = [
  ['scan-filter', 'library', "SELECT id, name FROM members WHERE city = 'Northport'"],
  ['index-seek', 'library', 'SELECT id, title FROM books WHERE year BETWEEN 1990 AND 1995'],
  ['pk-lookup', 'library', 'SELECT title FROM books WHERE id = 42'],
  ['sort-limit-offset', 'library', 'SELECT name FROM authors ORDER BY born DESC LIMIT 3 OFFSET 2'],
  ['distinct', 'library', 'SELECT DISTINCT country FROM authors'],
  [
    'hash-join',
    'library',
    'SELECT b.title, a.name FROM authors a JOIN book_authors ba ON ba.author_id = a.id JOIN books b ON b.id = ba.book_id WHERE a.id = 3',
  ],
  [
    'left-join-nested',
    'library',
    'SELECT a.name, ba.book_id FROM authors a LEFT JOIN book_authors ba ON ba.author_id = a.id AND ba.book_id < 5',
  ],
  [
    'group-having',
    'shop',
    'SELECT category, COUNT(*) AS n, AVG(price) AS avg_price FROM products GROUP BY category HAVING COUNT(*) > 3 ORDER BY n DESC',
  ],
  ['no-from', 'library', "SELECT 1 + 1 AS two, UPPER('x') AS up"],
];

let dbs;
beforeAll(async () => {
  dbs = { library: await sampleDb('library'), shop: await sampleDb('shop') };
});

/** Pretty JSON, but one step per line, so files stay short and diffs show which steps changed. */
function formatGolden(trace) {
  const { steps, ...rest } = trace;
  const text = JSON.stringify({ ...rest, steps: '@steps' }, null, 2);
  const lines = steps.map((step) => `    ${JSON.stringify(step)}`).join(',\n');
  return `${text.replace('"@steps"', steps.length ? `[\n${lines}\n  ]` : '[]')}\n`;
}

/** Time varies between runs; everything else must be exactly reproducible. */
const stable = (trace) => ({ ...trace, stats: { ...trace.stats, ms: 0 } });

describe('trace v1', () => {
  it.each(CASES)('%s matches the schema and its golden file', (name, db, sql) => {
    const { trace } = run(dbs[db], sql, { trace: true })[0];
    expect(validate(trace), JSON.stringify(validate.errors, null, 2)).toBe(true);

    const file = join(GOLDEN, `${name}.json`);
    const actual = stable(trace);
    if (process.env.UPDATE_GOLDEN) writeFileSync(file, formatGolden(actual));
    expect(existsSync(file), `${file} is missing: run UPDATE_GOLDEN=1 npm test -- trace`).toBe(true);
    expect(actual).toEqual(JSON.parse(readFileSync(file, 'utf8')));
  });

  it('has the version, engine and each statement’s own text', () => {
    const results = run(dbs.library, 'SELECT 1;\n  SELECT id FROM books WHERE id = 2 ;', { trace: true });
    expect(results.map((r) => r.trace.query)).toEqual(['SELECT 1', 'SELECT id FROM books WHERE id = 2']);
    expect(results[0].trace).toMatchObject({
      version: TRACE_VERSION,
      engine: 'relational',
      truncated: false,
    });
  });

  it('stops recording at the limit, flags it, and still returns every row and full stats', () => {
    const { trace, rows } = run(dbs.library, 'SELECT * FROM loans', { trace: true, traceLimit: 10 })[0];
    expect(validate(trace)).toBe(true);
    expect(trace.steps).toHaveLength(10);
    expect(trace.truncated).toBe(true);
    expect(rows).toHaveLength(150);
    expect(trace.stats).toMatchObject({ examined: 150, returned: 150 });
  });

  it('the default limit is 5,000 steps', () => {
    // 150 loans × 60 books nested-loop: thousands of steps.
    const { trace } = run(dbs.library, 'SELECT * FROM loans l JOIN books b ON b.id <> l.book_id', {
      trace: true,
    })[0];
    expect(trace.steps).toHaveLength(5000);
    expect(trace.truncated).toBe(true);
  });

  it('every step names a node in the plan and every read row exists', () => {
    for (const [, db, sql] of CASES) {
      const { trace } = run(dbs[db], sql, { trace: true })[0];
      const ids = new Set();
      const walk = (n) => (ids.add(n.id), n.children.forEach(walk));
      walk(trace.plan);
      for (const step of trace.steps) {
        expect(ids.has(step.node)).toBe(true);
        for (const ref of /** @type {any[]} */ ([step.ref, ...(step.refs ?? [])].filter(Boolean))) {
          expect(dbs[db].tables.find((t) => t.name === ref.table).rows[ref.row]).toBeDefined();
        }
      }
    }
  });

  it('document engine traces match the same schema', () => {
    const library = /** @type {any} */ ({ ...SAMPLES.library().document, name: 'library' });
    const [result] = runDocument(
      library,
      'db.books.find({ year: { $gt: 2000 } }, { title: 1 }).sort({ year: -1 }).limit(3)',
      { trace: true },
    );
    expect(validate(result.trace), JSON.stringify(validate.errors, null, 2)).toBe(true);
    expect(result.trace.engine).toBe('document');
  });

  it('the schema rejects malformed traces', () => {
    const good = stable(run(dbs.library, 'SELECT id FROM books WHERE id = 1', { trace: true })[0].trace);
    expect(validate(good)).toBe(true);
    expect(validate({ ...good, version: 2 })).toBe(false);
    expect(
      validate({ ...good, steps: [{ node: 'n1', kind: 'discard', ref: { table: 'books', row: 0 } }] }),
    ).toBe(false); // no reason
    expect(validate({ ...good, steps: [{ node: 'x', kind: 'read', ref: { table: 'books', row: 0 } }] })).toBe(
      false,
    );
    expect(validate({ ...good, extra: true })).toBe(false);
  });
});
