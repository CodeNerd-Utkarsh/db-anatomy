// Choosing how to read a table: every row (TableScan), or only some through an index (IndexSeek).
//
//   SELECT * FROM books WHERE year = 1999
//     no index on year →  TableScan books        reads all 60 rows, Filter keeps a few
//     idx_books_year   →  IndexSeek books.year   walks the B+ tree to the 1999 leaf, reads only those
//
// The rule (FR-REL-8): use an index when a WHERE condition compares its *leading* column with a
// constant: =, <, <=, >, >=, BETWEEN. Conditions joined by AND each count; anything under OR or
// NOT doesn't. The Filter above still checks the whole WHERE, so the index only has to narrow
// down which rows are read, never decide on its own.

/** @import * as AST from './ast.js' */
/** @import { IndexDef, RelationalDatabase, Value } from '../types.js' */
/** @import { Binding, PlanNode } from './planner.js' */
import { evaluate } from './expressions.js';
import { formatExpr } from './format.js';

/**
 * @typedef {object} Bound
 * @property {Value} value
 * @property {boolean} inclusive
 *
 * @typedef {object} SeekRange  what to look up in the index
 * @property {Bound | null} low   null = open start
 * @property {Bound | null} high  null = open end
 *
 * @typedef {IndexDef & { implicit?: boolean }} UsableIndex  implicit: the primary key's own index
 */

/** The indexes a table has: the ones in `_indexes`, plus the one every primary key gets. */
export function indexesFor(db, table) {
  /** @type {UsableIndex[]} */
  const list = db.indexes.filter((i) => i.table.toLowerCase() === table.name.toLowerCase());
  const pk = table.columns.filter((c) => c.pk).map((c) => c.name);
  if (pk.length > 0 && !list.some((i) => i.columns.join() === pk.join())) {
    list.unshift({
      name: `${table.name}_pkey`,
      table: table.name,
      columns: pk,
      unique: true,
      implicit: true,
    });
  }
  return list;
}

/**
 * How to read one table, given the WHERE (or null).
 * @param {RelationalDatabase} db
 * @param {Binding} binding
 * @param {AST.Expr | null} where
 * @param {{ index?: boolean }} options  index: false = never use an index (to compare)
 * @returns {PlanNode}
 */
export function accessPath(db, binding, where, options = {}) {
  /** @type {PlanNode} */
  const scan = { id: '', op: 'TableScan', detail: describe(binding), binding, children: [] };
  if (!where || options.index === false) return scan;

  const conditions = conjuncts(where).flatMap((c) => condition(c, binding));
  let best = null;
  for (const index of indexesFor(db, binding.table)) {
    const column = index.columns[0].toLowerCase();
    const mine = conditions.filter((c) => c.column.toLowerCase() === column);
    if (mine.length === 0) continue;
    const range = combine(mine);
    const equality = range.low && range.high && range.low.value === range.high.value;
    // Prefer equality over a range, a unique index over a non-unique one.
    const score = (equality ? 2 : 1) + (equality && index.unique && index.columns.length === 1 ? 2 : 0);
    if (!best || score > best.score) best = { index, range, score, used: mine.map((c) => c.expr) };
  }
  if (!best) return scan;

  const { index, range } = best;
  return {
    id: '',
    op: 'IndexSeek',
    detail: `${describe(binding)} using ${index.name} (${index.columns[0]} ${describeRange(range)})`,
    binding,
    index,
    range,
    children: [],
  };
}

/** Split a AND b AND c into [a, b, c]. */
function conjuncts(expr) {
  return expr.type === 'binary' && expr.op === 'AND'
    ? [...conjuncts(expr.left), ...conjuncts(expr.right)]
    : [expr];
}

const FLIP = { '=': '=', '<': '>', '<=': '>=', '>': '<', '>=': '<=' };

/**
 * Is this condition "column of this table compared with a constant"?
 * @returns {{ column: string, low: Bound | null, high: Bound | null, expr: AST.Expr }[]}
 */
function condition(expr, binding) {
  if (expr.type === 'between' && !expr.not) {
    const column = columnOf(expr.expr, binding);
    const low = constant(expr.low);
    const high = constant(expr.high);
    if (column && low !== undefined && high !== undefined && low !== null && high !== null) {
      return [{ column, low: { value: low, inclusive: true }, high: { value: high, inclusive: true }, expr }];
    }
    return [];
  }
  if (expr.type !== 'binary' || !(expr.op in FLIP)) return [];
  let op = expr.op;
  let column = columnOf(expr.left, binding);
  let value = constant(expr.right);
  if (!column) {
    column = columnOf(expr.right, binding);
    value = constant(expr.left);
    op = FLIP[op]; // 2000 < year is year > 2000
  }
  if (!column || value === undefined || value === null) return []; // = NULL never matches: leave it to Filter
  const bound = (inclusive) => ({ value, inclusive });
  switch (op) {
    case '=':
      return [{ column, low: bound(true), high: bound(true), expr }];
    case '>':
    case '>=':
      return [{ column, low: bound(op === '>='), high: null, expr }];
    default:
      return [{ column, low: null, high: bound(op === '<='), expr }];
  }
}

/** The column name if `expr` is a column of this table. */
function columnOf(expr, binding) {
  if (expr.type !== 'column') return null;
  if (expr.table && expr.table.toLowerCase() !== binding.key) return null;
  const column = binding.table.columns.find((c) => c.name.toLowerCase() === expr.name.toLowerCase());
  return column ? column.name : null;
}

/** The value of an expression with no columns in it (5, 'x', -3, 2 * 10); undefined otherwise. */
function constant(expr) {
  const hasColumn = (e) =>
    e.type === 'column' ||
    Object.values(e).some((v) => v && typeof v === 'object' && 'type' in v && hasColumn(v));
  if (hasColumn(expr) || expr.type === 'call') return undefined;
  try {
    return evaluate(expr, { column: () => null });
  } catch {
    return undefined;
  }
}

/** Intersect several ranges on one column: year > 1990 AND year <= 2000. */
function combine(conditions) {
  /** @type {SeekRange} */
  const range = { low: null, high: null };
  for (const c of conditions) {
    if (
      c.low &&
      (!range.low || c.low.value > range.low.value || (c.low.value === range.low.value && !c.low.inclusive))
    )
      range.low = c.low;
    if (
      c.high &&
      (!range.high ||
        c.high.value < range.high.value ||
        (c.high.value === range.high.value && !c.high.inclusive))
    )
      range.high = c.high;
  }
  return range;
}

/** = 1999, > 2000, BETWEEN-like ranges as text. @param {SeekRange} range */
export function describeRange({ low, high }) {
  const show = (v) => formatExpr({ type: 'literal', value: v, pos: null });
  if (low && high && low.value === high.value) return `= ${show(low.value)}`;
  const parts = [];
  if (low) parts.push(`${low.inclusive ? '>=' : '>'} ${show(low.value)}`);
  if (high) parts.push(`${high.inclusive ? '<=' : '<'} ${show(high.value)}`);
  return parts.join(' and ');
}

function describe(b) {
  return b.name === b.table.name ? b.table.name : `${b.table.name} AS ${b.name}`;
}
