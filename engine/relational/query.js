// Running a plan (see planner.js). Each operator takes the rows from its child, does its one job,
// and passes rows up. Along the way it counts rows in and out, and (when asked) records trace
// steps: which row was read, kept or discarded, and why. That trace drives the step-through view.
//
// Between operators a row is a "tuple": the current row of every table in FROM, by alias:
//   { rows: { b: { id: 4, title: '…' } }, refs: { b: { table: 'books', row: 3 } } }

/** @import * as AST from './ast.js' */
/** @import { RelationalDatabase, Row, Value } from '../types.js' */
/** @import { Binding, PlanNode } from './planner.js' */
import { SqlError } from './errors.js';
import { BTree } from './btree.js';
import { compare, evaluate } from './expressions.js';
import { formatExpr } from './format.js';
import { StepRecorder } from '../trace.js';
import { planSelect, resolveColumn } from './planner.js';

/**
 * @import { NodeStats, PlanTree, Stats, TraceStep } from '../trace.js'
 * @typedef {{ rows: Record<string, Row>, refs: Record<string, { table: string, row: number }> }} Tuple
 * @typedef {object} SelectResult
 * @property {{ name: string, type?: string }[]} columns
 * @property {Value[][]} rows
 * @property {PlanTree} plan
 * @property {Stats} stats
 * @property {TraceStep[]} [steps]   with { trace: true }
 * @property {boolean} [truncated]   with { trace: true }: steps stopped at the limit
 */

/**
 * Plan and run a SELECT.
 * @param {RelationalDatabase} db
 * @param {AST.Select} stmt
 * @param {import('./planner.js').PlanOptions & { trace?: boolean, traceLimit?: number }} [options]
 * @returns {SelectResult}
 */
export function select(db, stmt, options = {}) {
  const started = performance.now();
  const { plan, bindings, columns } = planSelect(db, stmt, options);
  const ctx = createContext(bindings, options.trace ? new StepRecorder(options.traceLimit) : null);

  const output = run(plan, ctx);

  /** @type {SelectResult} */
  const result = {
    columns: columns.map(({ name, type }) => (type ? { name, type } : { name })),
    rows: output.map((t) => t.values),
    plan: stripPlan(plan),
    stats: {
      examined: ctx.examined,
      returned: output.length,
      indexUsed: indexUsed(plan),
      ms: round(performance.now() - started),
      nodes: ctx.nodes,
    },
  };
  if (ctx.recorder) {
    result.steps = ctx.recorder.steps;
    result.truncated = ctx.recorder.truncated;
  }
  return result;
}

/** @param {Binding[]} bindings @param {StepRecorder | null} recorder */
function createContext(bindings, recorder) {
  return {
    bindings,
    examined: 0,
    /** @type {Record<string, NodeStats>} */
    nodes: {},
    comparisons: 0,
    /** @type {Record<string, NodeStats['seek']>} */
    seeks: {},
    recorder,
    /** @param {TraceStep} step */
    step(step) {
      recorder?.add(step);
    },
  };
}

/** Expression scope for one tuple: columns from its rows, aggregates from its group (if grouped). */
function scopeFor(ctx, tuple) {
  return {
    column: (/** @type {AST.ColumnRef} */ ref) => {
      const { binding, column } = resolveColumn(ctx.bindings, ref);
      return tuple.rows[binding.key]?.[column] ?? null;
    },
    aggregate: tuple.aggregates
      ? (/** @type {AST.Call} */ call) => tuple.aggregates.get(formatExpr(call))
      : undefined,
  };
}

/** The first table row a tuple came from, for trace steps. */
const refOf = (tuple) => Object.values(tuple.refs).find(Boolean);

/** Combine two tuples (a joined row). */
const merge = (left, right) => ({
  rows: { ...left.rows, ...right.rows },
  refs: { ...left.refs, ...right.refs },
});

/** The right side of a LEFT JOIN with no match: every column NULL. */
function nullTuple(node) {
  const { binding } = node.children[1];
  return {
    rows: { [binding.key]: Object.fromEntries(binding.table.columns.map((c) => [c.name, null])) },
    refs: { [binding.key]: null },
  };
}

/**
 * Run one plan node (and, through it, its children).
 * @param {PlanNode} node
 * @returns {any[]}  tuples, or projected rows ({ values, tuple }) above Project
 */
function run(node, ctx) {
  const input = node.children.map((child) => run(child, ctx));
  const [rows = [], right = []] = input;
  const before = ctx.comparisons;
  const output = operators[node.op](node, rows, ctx, right);
  /** @type {NodeStats} */
  const stats = {
    rowsIn: node.children.length ? rows.length + right.length : output.length,
    rowsOut: output.length,
  };
  if (ctx.comparisons > before) stats.comparisons = ctx.comparisons - before;
  if (ctx.seeks[node.id]) stats.seek = ctx.seeks[node.id];
  ctx.nodes[node.id] = stats;
  return output;
}

/** One function per operator: (node, rows from the child, context, right child's rows) → rows to pass up. */
const operators = {
  /** Read every row of a table: the full scan. */
  TableScan(node, _rows, ctx) {
    const { binding } = node;
    return binding.table.rows.map((row, i) => {
      ctx.examined++;
      const ref = { table: binding.table.name, row: i };
      ctx.step({ node: node.id, kind: 'read', ref });
      return { rows: { [binding.key]: row }, refs: { [binding.key]: ref } };
    });
  },

  /**
   * Walk the index's B+ tree down to the first matching key, then along the leaves; read only
   * the rows it points to. Rows come out in index order.
   */
  IndexSeek(node, _rows, ctx) {
    const { binding, index, range } = node;
    const tree = treeFor(binding.table, index.columns);
    const found = tree.range({
      low: range.low && [range.low.value],
      high: range.high && [range.high.value],
      lowInclusive: range.low?.inclusive ?? true,
      highInclusive: range.high?.inclusive ?? true,
    });
    ctx.seeks[node.id] = {
      path: found.path,
      leaves: found.leaves,
      height: tree.height(),
      index: index.name,
      source: binding.table.name,
    };
    ctx.step({ node: node.id, kind: 'seek', path: found.path, leaves: found.leaves });
    return found.rows.map((i) => {
      ctx.examined++;
      const ref = { table: binding.table.name, row: i };
      ctx.step({ node: node.id, kind: 'read', ref });
      return { rows: { [binding.key]: binding.table.rows[i] }, refs: { [binding.key]: ref } };
    });
  },

  /** SELECT without FROM produces one empty row, so SELECT 1 + 1 works. */
  SingleRow() {
    return [{ rows: {}, refs: {} }];
  },

  /** Keep a row only when the condition is exactly TRUE (not FALSE, not UNKNOWN). */
  Filter(node, rows, ctx) {
    return rows.filter((tuple) => {
      const value = evaluate(node.predicate, scopeFor(ctx, tuple));
      const ref = refOf(tuple);
      if (value === true) {
        ctx.step({ node: node.id, kind: 'emit', ref });
        return true;
      }
      ctx.step({
        node: node.id,
        kind: 'discard',
        ref,
        reason: `${formatExpr(node.predicate)} is ${value === null ? 'UNKNOWN (NULL)' : 'false'}`,
      });
      return false;
    });
  },

  /**
   * Compare every left row with every right row; keep pairs where ON is TRUE.
   * LEFT JOIN also keeps left rows that matched nothing, with NULLs for the right side.
   */
  NestedLoopJoin(node, left, ctx, right) {
    const output = [];
    for (const l of left) {
      let matched = false;
      for (const r of right) {
        ctx.comparisons++;
        const pair = merge(l, r);
        if (evaluate(node.on, scopeFor(ctx, pair)) === true) {
          matched = true;
          output.push(pair);
          ctx.step({ node: node.id, kind: 'emit', refs: Object.values(pair.refs) });
        }
      }
      if (!matched && node.kind === 'LEFT') {
        const pair = merge(l, nullTuple(node));
        output.push(pair);
        ctx.step({
          node: node.id,
          kind: 'emit',
          refs: Object.values(pair.refs),
          reason: 'no match: right side is NULL',
        });
      } else if (!matched) {
        ctx.step({ node: node.id, kind: 'discard', refs: Object.values(l.refs), reason: 'no matching row' });
      }
    }
    return output;
  },

  /**
   * Build: put every right row in a lookup table by its key. Probe: for each left row, look
   * its key up instead of scanning the whole right side. NULL keys never match.
   */
  HashJoin(node, left, ctx, right) {
    const lookup = new Map();
    for (const r of right) {
      ctx.comparisons++; // one step to insert
      const key = evaluate(node.rightKey, scopeFor(ctx, r));
      if (key === null) continue;
      const k = JSON.stringify(key);
      if (!lookup.has(k)) lookup.set(k, []);
      lookup.get(k).push(r);
    }
    const output = [];
    for (const l of left) {
      ctx.comparisons++; // one step to probe
      const key = evaluate(node.leftKey, scopeFor(ctx, l));
      const matches = key === null ? [] : (lookup.get(JSON.stringify(key)) ?? []);
      for (const r of matches) {
        const pair = merge(l, r);
        output.push(pair);
        ctx.step({ node: node.id, kind: 'emit', refs: Object.values(pair.refs) });
      }
      if (matches.length === 0 && node.kind === 'LEFT') {
        const pair = merge(l, nullTuple(node));
        output.push(pair);
        ctx.step({
          node: node.id,
          kind: 'emit',
          refs: Object.values(pair.refs),
          reason: 'no match: right side is NULL',
        });
      } else if (matches.length === 0) {
        ctx.step({ node: node.id, kind: 'discard', refs: Object.values(l.refs), reason: 'no matching row' });
      }
    }
    return output;
  },

  /**
   * Put rows into groups by the GROUP BY keys and compute each aggregate per group.
   * Without GROUP BY everything is one group, even when there are no rows (COUNT(*) = 0).
   */
  Aggregate(node, rows, ctx) {
    const groups = new Map();
    for (const tuple of rows) {
      const scope = scopeFor(ctx, tuple);
      const key = JSON.stringify(node.groupBy.map((g) => evaluate(g, scope)));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(tuple);
    }
    if (groups.size === 0 && node.groupBy.length === 0) groups.set('[]', []);

    return [...groups.values()].map((members) => {
      const aggregates = new Map(
        node.aggregates.map((call) => [formatExpr(call), aggregate(call, members, ctx)]),
      );
      ctx.step({
        node: node.id,
        kind: 'emit',
        refs: members.map(refOf),
        reason: `group of ${members.length}`,
      });
      // The group's first row stands in for the GROUP BY columns (they're equal across the group).
      const first = members[0] ?? { rows: {}, refs: {} };
      return { rows: first.rows, refs: first.refs, aggregates };
    });
  },

  /** Order rows by the keys; NULLs come first when ascending. Stable for equal keys. */
  Sort(node, rows, ctx) {
    const keyed = rows.map((tuple) => ({
      tuple,
      keys: node.keys.map((k) => evaluate(k.expr, scopeFor(ctx, tuple))),
    }));
    keyed.sort((a, b) => {
      for (let i = 0; i < node.keys.length; i++) {
        const order = compareNullsFirst(a.keys[i], b.keys[i]);
        if (order !== 0) return node.keys[i].direction === 'DESC' ? -order : order;
      }
      return 0;
    });
    return keyed.map((k) => k.tuple);
  },

  /** Compute the output columns. */
  Project(node, rows, ctx) {
    return rows.map((tuple) => {
      const scope = scopeFor(ctx, tuple);
      return { values: node.columns.map((c) => evaluate(c.expr, scope)), tuple };
    });
  },

  /** Keep the first of each set of identical output rows. */
  Distinct(node, rows, ctx) {
    const seen = new Set();
    return rows.filter((row) => {
      const key = JSON.stringify(row.values);
      const ref = refOf(row.tuple);
      if (seen.has(key)) {
        ctx.step({ node: node.id, kind: 'discard', ref, reason: 'duplicate row' });
        return false;
      }
      seen.add(key);
      return true;
    });
  },

  /** Skip OFFSET rows, then keep at most LIMIT. */
  Limit(node, rows, ctx) {
    const start = node.offset ?? 0;
    const end = node.limit === null ? rows.length : start + node.limit;
    rows.forEach((row, i) => {
      if (i < start)
        ctx.step({ node: node.id, kind: 'discard', ref: refOf(row.tuple), reason: 'skipped by OFFSET' });
      else if (i >= end)
        ctx.step({ node: node.id, kind: 'discard', ref: refOf(row.tuple), reason: 'past LIMIT' });
    });
    return rows.slice(start, end);
  },
};

/**
 * One aggregate over a group's rows. NULLs are skipped; COUNT(*) counts rows.
 * Over no values: COUNT is 0, the others are NULL.
 * @param {AST.Call} call
 */
function aggregate(call, members, ctx) {
  const [arg] = call.args;
  if (call.name === 'COUNT' && arg.type === 'star') return members.length;
  let values = members.map((t) => evaluate(arg, scopeFor(ctx, t))).filter((v) => v !== null);
  if (call.distinct) values = [...new Map(values.map((v) => [JSON.stringify(v), v])).values()];
  if (call.name === 'COUNT') return values.length;
  if (values.length === 0) return null;
  switch (call.name) {
    case 'SUM':
    case 'AVG': {
      for (const v of values) {
        if (typeof v !== 'number') {
          throw new SqlError(`${call.name} needs numbers, but got ${JSON.stringify(v)}`, {
            code: 'type',
            constraint: 'TYPE',
            pos: call.pos,
          });
        }
      }
      const sum = values.reduce((a, b) => a + b, 0);
      return call.name === 'SUM' ? sum : sum / values.length;
    }
    case 'MIN':
      return values.reduce((a, b) => (compare(b, a) < 0 ? b : a));
    case 'MAX':
      return values.reduce((a, b) => (compare(b, a) > 0 ? b : a));
  }
}

function compareNullsFirst(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return compare(a, b);
}

/**
 * The plan as plain data for the UI: drop the table objects and AST pieces.
 * @param {PlanNode} node
 * @returns {PlanTree}
 */
export function stripPlan(node) {
  return { id: node.id, op: node.op, detail: node.detail, children: node.children.map(stripPlan) };
}

/**
 * Index trees are built from the rows when first needed and kept while those rows are unchanged.
 * (A real database keeps them on disk and updates them on every write; here the sheet is the
 * source of truth and the tree is rebuilt after it changes.)
 */
const trees = new WeakMap();
function treeFor(table, columns) {
  const key = columns.join('\u0000');
  let perTable = trees.get(table.rows);
  if (!perTable) trees.set(table.rows, (perTable = new Map()));
  if (!perTable.has(key)) perTable.set(key, BTree.build(table.rows, columns));
  return perTable.get(key);
}

/** The first index the plan reads through, if any. */
function indexUsed(node) {
  if (node.op === 'IndexSeek') return node.index.name;
  for (const child of node.children) {
    const name = indexUsed(child);
    if (name) return name;
  }
  return null;
}

const round = (ms) => Math.round(ms * 100) / 100;
