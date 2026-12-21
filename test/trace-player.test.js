// Step player (issue #26): words for each step and row states, over real traces of both engines.
import { describe, expect, it } from 'vitest';
import { run as runDocument } from '../engine/document/execute.js';
import { run as runSql } from '../engine/relational/execute.js';
import { SAMPLES } from '../samples/index.js';
import { describeStep, refKey, rowStates, sourceAt } from '../web/src/trace/steps.js';

const library = SAMPLES.library();
const sqlTrace = (sql, options = {}) =>
  runSql(library.relational, sql, { trace: true, ...options }).at(-1).trace;
const docTrace = (q) =>
  runDocument({ ...SAMPLES.library().document, name: 'library' }, q, { trace: true }).at(-1).trace;
const nodesOf = (trace) => {
  const map = new Map();
  const walk = (n) => {
    map.set(n.id, n);
    n.children.forEach(walk);
  };
  walk(trace.plan);
  return map;
};

describe('describeStep', () => {
  it('relational: seek, read, emit and discard with reasons, rows numbered from 1', () => {
    const trace = sqlTrace('SELECT title FROM books WHERE year > 2015 ORDER BY year LIMIT 2');
    const nodes = nodesOf(trace);
    const words = trace.steps.map((s) => describeStep(s, nodes));
    expect(words[0]).toMatch(/^IndexSeek walked the B\+ tree: \d+ nodes down, then \d+ (leaf|leaves)$/);
    expect(words[1]).toMatch(/^IndexSeek read books row \d+$/);
    expect(words.some((w) => /^Limit dropped books row \d+: past LIMIT$/.test(w))).toBe(true);
    expect(words.some((w) => /^Filter passed on books row \d+$/.test(w))).toBe(true);
  });

  it('filter discards say why', () => {
    const trace = sqlTrace("SELECT title FROM books WHERE genre = 'Poetry'", { index: false });
    const nodes = nodesOf(trace);
    const dropped = trace.steps.find((s) => s.kind === 'discard');
    expect(describeStep(dropped, nodes)).toMatch(/^Filter dropped books row \d+: /);
  });

  it('documents: refs by _id; joins and groups list several', () => {
    const trace = docTrace(
      'db.loans.aggregate([{ $match: { member_id: 3 } }, { $group: { _id: "$member_id", n: { $sum: 1 } } }])',
    );
    const nodes = nodesOf(trace);
    const words = trace.steps.map((s) => describeStep(s, nodes));
    expect(words).toContainEqual(expect.stringMatching(/^FETCH read loans _id \d+$/));
    // a group passes on all its documents at once, described by the group's reason
    expect(words.at(-1)).toMatch(/^\$group passed on group 3: \d+ documents$/);
  });
});

describe('rowStates', () => {
  const trace = sqlTrace("SELECT title FROM books WHERE genre = 'Poetry' LIMIT 1", { index: false });

  it('nothing before the first step', () => {
    expect(rowStates(trace.steps, -1).size).toBe(0);
  });

  it('the latest thing that happened to each row wins', () => {
    const all = rowStates(trace.steps, trace.steps.length - 1).get('books');
    const poetry = library.relational.tables
      .find((t) => t.name === 'books')
      .rows.flatMap((r, i) => (r.genre === 'Poetry' ? [i] : []));
    const books = library.relational.tables.find((t) => t.name === 'books').rows;
    // Every row was read; the Filter dropped the non-poetry ones, LIMIT 1 dropped all poetry but
    // the first: so the first poetry book is the only one passed on.
    expect(all.size).toBe(books.length);
    expect(all.get(refKey({ table: 'books', row: poetry[0] })).state).toBe('emit');
    for (const [key, { state }] of all) if (key !== `books#${poetry[0]}`) expect(state, key).toBe('discard');
  });

  it('grows step by step', () => {
    let previous = 0;
    for (let i = 0; i < trace.steps.length; i++) {
      const size = rowStates(trace.steps, i).get('books')?.size ?? 0;
      expect(size).toBeGreaterThanOrEqual(previous);
      previous = size;
    }
  });
});

describe('sourceAt', () => {
  it('the table of the current step, or the nearest earlier one (a seek has none)', () => {
    const trace = sqlTrace('SELECT * FROM books b JOIN loans l ON l.book_id = b.id WHERE b.year = 1999');
    expect(trace.steps[0].kind).toBe('seek');
    expect(sourceAt(trace.steps, 0)).toBe('books'); // before any row: the first table read
    const loanStep = trace.steps.findIndex((s) => /** @type {any} */ (s.ref)?.table === 'loans');
    expect(sourceAt(trace.steps, loanStep)).toBe('loans');
  });
});

describe('truncated traces', () => {
  it('stop at the step limit but keep the full counts', () => {
    const big = {
      name: 'big',
      tables: [
        {
          name: 't',
          columns: [{ name: 'n', type: 'INTEGER', pk: true, notNull: true, unique: false }],
          rows: Array.from({ length: 6000 }, (_, i) => ({ n: i })),
        },
      ],
      indexes: [],
    };
    const trace = runSql(/** @type {any} */ (big), 'SELECT n FROM t WHERE n % 2 = 0', { trace: true }).at(
      -1,
    ).trace;
    expect(trace.truncated).toBe(true);
    expect(trace.steps).toHaveLength(5000);
    expect(trace.stats.returned).toBe(3000);
    expect(rowStates(trace.steps, trace.steps.length - 1).get('t').size).toBe(5000); // of 6000 rows, only those reached;
  });
});
