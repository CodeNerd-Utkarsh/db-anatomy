// Running a plan (see planner.js). Each operator takes the rows from its child, does its one job,
// and passes rows up. Along the way it counts rows in and out, and (when asked) records trace
// steps: which row was read, kept or discarded, and why. That trace drives the step-through view.
//
// Between operators a row is a "tuple": the current row of every table in FROM, by alias:
//   { rows: { b: { id: 4, title: '…' } }, refs: { b: { table: 'books', row: 3 } } }

/** @import * as AST from './ast.js' */
/** @import { RelationalDatabase, Row, Value } from '../types.js' */
/** @import { Binding, PlanNode } from './planner.js' */
import { compare, evaluate } from './expressions.js';
import { formatExpr } from './format.js';
import { planSelect, resolveColumn } from './planner.js';

export const TRACE_LIMIT = 5000; // NFR-PERF: keep step-through watchable

/**
 * @typedef {{ rows: Record<string, Row>, refs: Record<string, { table: string, row: number }> }} Tuple
 * @typedef {{ node: string, kind: 'read' | 'emit' | 'discard', ref?: { table: string, row: number }, reason?: string }} TraceStep
 * @typedef {{ id: string, op: string, detail: string, children: PlanTree[] }} PlanTree  the plan as plain data
 * @typedef {{ examined: number, returned: number, ms: number, nodes: Record<string, { rowsIn: number, rowsOut: number }> }} Stats
 * @typedef {object} SelectResult
 * @property {{ name: string, type?: string }[]} columns
 * @property {Value[][]} rows
 * @property {PlanTree} plan
 * @property {Stats} stats
 * @property {TraceStep[]} [trace]
 * @property {boolean} [traceTruncated]
 */

/**
 * Plan and run a SELECT.
 * @param {RelationalDatabase} db
 * @param {AST.Select} stmt
 * @param {{ trace?: boolean }} [options]
 * @returns {SelectResult}
 */
export function select(db, stmt, options = {}) {
  const started = performance.now();
  const { plan, bindings, columns } = planSelect(db, stmt);
  const ctx = createContext(bindings, options.trace);

  const output = run(plan, ctx);

  /** @type {SelectResult} */
  const result = {
    columns: columns.map(({ name, type }) => (type ? { name, type } : { name })),
    rows: output.map((t) => t.values),
    plan: stripPlan(plan),
    stats: {
      examined: ctx.examined,
      returned: output.length,
      ms: round(performance.now() - started),
      nodes: ctx.nodes,
    },
  };
  if (ctx.trace) {
    result.trace = ctx.trace;
    if (ctx.truncated) result.traceTruncated = true;
  }
  return result;
}

function createContext(bindings, trace) {
  return {
    bindings,
    examined: 0,
    /** @type {Record<string, { rowsIn: number, rowsOut: number }>} */
    nodes: {},
    /** @type {TraceStep[] | null} */
    trace: trace ? [] : null,
    truncated: false,
    /** @param {TraceStep} step */
    step(step) {
      if (!this.trace) return;
      if (this.trace.length >= TRACE_LIMIT) this.truncated = true;
      else this.trace.push(step);
    },
  };
}

/** Expression scope for one tuple. */
function scopeFor(ctx, tuple) {
  return {
    column: (/** @type {AST.ColumnRef} */ ref) => {
      const { binding, column } = resolveColumn(ctx.bindings, ref);
      return tuple.rows[binding.key][column];
    },
  };
}

/** The first table row a tuple came from, for trace steps. */
const refOf = (tuple) => Object.values(tuple.refs)[0];

/**
 * Run one plan node (and, through it, its children).
 * @param {PlanNode} node
 * @returns {any[]}  tuples, or projected rows ({ values, tuple }) above Project
 */
function run(node, ctx) {
  const input = node.children.map((child) => run(child, ctx));
  const [rows = []] = input;
  const output = operators[node.op](node, rows, ctx);
  ctx.nodes[node.id] = { rowsIn: node.children.length ? rows.length : output.length, rowsOut: output.length };
  return output;
}

/** One function per operator: (node, rows from the child, context) → rows to pass up. */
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
  Limit(node, rows) {
    const start = node.offset ?? 0;
    return rows.slice(start, node.limit === null ? undefined : start + node.limit);
  },
};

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

const round = (ms) => Math.round(ms * 100) / 100;
