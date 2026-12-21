// The planner: turns a parsed SELECT into a plan, a tree of operators (FR-REL-8).
//
//   SELECT DISTINCT title FROM books WHERE year > 2000 ORDER BY title LIMIT 5
//
//   Limit 5
//   └─ Distinct
//      └─ Project title
//         └─ Sort title ASC
//            └─ Filter year > 2000
//               └─ TableScan books
//
// Rows flow from the leaves (scans) up to the root. Each operator does one small job,
// which is what makes the step-through view possible.

/** @import * as AST from './ast.js' */
/** @import { RelationalDatabase, Table, ColumnType } from '../types.js' */
import { accessPath } from './access.js';
import { getColumn, getTable } from './catalog.js';
import { SqlError } from './errors.js';
import { formatExpr } from './format.js';

/**
 * @typedef {{ key: string, name: string, table: Table }} Binding  a table in FROM, by alias or name
 * @typedef {{ expr: AST.Expr, name: string, type?: ColumnType }} OutputColumn
 * @typedef {{ join?: 'auto' | 'nested' | 'hash', index?: boolean }} PlanOptions
 *   join: force a join algorithm; index: false = never use an index (to compare plans)
 * @typedef {object} PlanNode
 * @property {string} id        n1 is the root
 * @property {string} op        TableScan, Filter, Sort, Project, Distinct, Limit …
 * @property {string} detail    one line for display, e.g. "year > 2000"
 * @property {PlanNode[]} children
 * @property {Binding} [binding]                       TableScan, IndexSeek
 * @property {import('./access.js').UsableIndex} [index]  IndexSeek
 * @property {import('./access.js').SeekRange} [range]    IndexSeek
 * @property {AST.Expr} [predicate]                     Filter
 * @property {{ expr: AST.Expr, direction: 'ASC' | 'DESC' }[]} [keys]  Sort
 * @property {OutputColumn[]} [columns]                 Project
 * @property {number | null} [limit]                    Limit
 * @property {number | null} [offset]                   Limit
 * @property {'INNER' | 'LEFT'} [kind]                  joins
 * @property {AST.Expr} [on]                            joins
 * @property {AST.ColumnRef} [leftKey]                  HashJoin: key on the left side
 * @property {AST.ColumnRef} [rightKey]                 HashJoin: key on the table being joined
 * @property {AST.Expr[]} [groupBy]                     Aggregate
 * @property {AST.Call[]} [aggregates]                  Aggregate: the calls to compute per group
 */

/**
 * @param {RelationalDatabase} db
 * @param {AST.Select} stmt
 * @param {PlanOptions} [options]
 * @returns {{ plan: PlanNode, bindings: Binding[], columns: OutputColumn[] }}
 */
export function planSelect(db, stmt, options = {}) {
  /** @type {Binding[]} */
  const bindings = [];
  /** @type {PlanNode} */
  let node = { id: '', op: 'SingleRow', detail: 'no FROM: one empty row', children: [] };

  if (stmt.from) {
    bindings.push(bindingFor(db, stmt.from));
    // The first table may be read through an index when WHERE narrows it (see access.js).
    node = accessPath(db, bindings[0], stmt.where, options);

    // Joins, left to right: each one combines the tree so far with one more table.
    for (const join of stmt.joins) {
      const binding = bindingFor(db, join.table);
      if (bindings.some((b) => b.key === binding.key)) {
        throw new SqlError(`${binding.name} appears twice in FROM`, {
          code: 'invalid',
          pos: join.table.pos,
          hint: 'Give the second one an alias: JOIN books b2 ON …',
        });
      }
      const visible = [...bindings, binding];
      checkColumns(join.on, visible, 'ON can only use tables joined so far');
      node = joinNode(node, scanNode(binding), join, bindings, binding, options.join ?? 'auto');
      bindings.push(binding);
    }
  }

  if (stmt.where) {
    checkColumns(stmt.where, bindings);
    node = { id: '', op: 'Filter', detail: formatExpr(stmt.where), predicate: stmt.where, children: [node] };
  }

  const columns = outputColumns(stmt, bindings);
  const orderKeys = stmt.orderBy.map(({ expr, direction }) => ({
    expr: resolveOrderKey(expr, stmt, columns),
    direction,
  }));

  // GROUP BY or any aggregate: rows become groups, one output row per group.
  const aggregates = [...columns.map((c) => c.expr), stmt.having, ...orderKeys.map((k) => k.expr)].flatMap(
    (e) => (e ? collectAggregates(e) : []),
  );
  if (stmt.groupBy.length > 0 || aggregates.length > 0) {
    for (const g of stmt.groupBy) {
      if (containsAggregate(g))
        throw new SqlError("GROUP BY can't contain an aggregate", { code: 'invalid', pos: g.pos });
      checkColumns(g, bindings);
    }
    const grouped = [...columns.map((c) => c.expr), stmt.having, ...orderKeys.map((k) => k.expr)].filter(
      Boolean,
    );
    for (const expr of grouped) checkGrouped(expr, stmt.groupBy, bindings);

    const unique = [...new Map(aggregates.map((a) => [formatExpr(a), a])).values()];
    const detail = [
      stmt.groupBy.length ? `group by ${stmt.groupBy.map(formatExpr).join(', ')}` : 'one group',
      ...unique.map(formatExpr),
    ];
    node = {
      id: '',
      op: 'Aggregate',
      detail: detail.join('; '),
      groupBy: stmt.groupBy,
      aggregates: unique,
      children: [node],
    };

    if (stmt.having) {
      node = {
        id: '',
        op: 'Filter',
        detail: `HAVING ${formatExpr(stmt.having)}`,
        predicate: stmt.having,
        children: [node],
      };
    }
  } else if (stmt.having) {
    throw new SqlError('HAVING needs GROUP BY or an aggregate', {
      code: 'invalid',
      pos: stmt.having.pos,
      hint: 'Use WHERE to filter rows',
    });
  }

  if (orderKeys.length > 0) {
    node = {
      id: '',
      op: 'Sort',
      detail: orderKeys.map((k) => `${formatExpr(k.expr)} ${k.direction}`).join(', '),
      keys: orderKeys,
      children: [node],
    };
  }

  node = { id: '', op: 'Project', detail: columns.map((c) => c.name).join(', '), columns, children: [node] };
  if (stmt.distinct) node = { id: '', op: 'Distinct', detail: 'remove duplicate rows', children: [node] };
  if (stmt.limit !== null || stmt.offset !== null) {
    const parts = [stmt.limit !== null && `${stmt.limit}`, stmt.offset && `offset ${stmt.offset}`].filter(
      Boolean,
    );
    node = {
      id: '',
      op: 'Limit',
      detail: parts.join(', '),
      limit: stmt.limit,
      offset: stmt.offset,
      children: [node],
    };
  }

  numberNodes(node);
  return { plan: node, bindings, columns };
}

/** @param {Binding} binding @returns {PlanNode} */
function scanNode(binding) {
  return { id: '', op: 'TableScan', detail: describeBinding(binding), binding, children: [] };
}

/**
 * Pick the join algorithm.
 *   HashJoin        ON is one equality between a column on each side: build a lookup table of
 *                   the right side by its key, then probe it once per left row (≈ n + m steps).
 *   NestedLoopJoin  anything else: compare every left row with every right row (n × m steps).
 * @returns {PlanNode}
 */
function joinNode(left, right, join, leftBindings, rightBinding, choice) {
  const keys = equalityKeys(join.on, leftBindings, rightBinding);
  if (choice === 'hash' && !keys) {
    throw new SqlError('A hash join needs ON to be one equality between the two sides', {
      code: 'unsupported',
      pos: join.on.pos,
      hint: 'e.g. ON a.id = b.a_id',
    });
  }
  const useHash = keys && choice !== 'nested';
  const detail = `${join.kind} JOIN ON ${formatExpr(join.on)}`;
  return useHash
    ? {
        id: '',
        op: 'HashJoin',
        detail,
        kind: join.kind,
        on: join.on,
        leftKey: keys.left,
        rightKey: keys.right,
        children: [left, right],
      }
    : { id: '', op: 'NestedLoopJoin', detail, kind: join.kind, on: join.on, children: [left, right] };
}

/** For ON a.x = b.y, which side is which; null if ON isn't a single column equality across the sides. */
function equalityKeys(on, leftBindings, rightBinding) {
  if (on.type !== 'binary' || on.op !== '=' || on.left.type !== 'column' || on.right.type !== 'column')
    return null;
  const all = [...leftBindings, rightBinding];
  const sideOf = (ref) => (resolveColumn(all, ref).binding === rightBinding ? 'right' : 'left');
  const a = sideOf(on.left);
  const b = sideOf(on.right);
  if (a === b) return null;
  return a === 'left' ? { left: on.left, right: on.right } : { left: on.right, right: on.left };
}

/** Every column the expression uses must exist in these tables (outside aggregates too). */
function checkColumns(expr, bindings, hint) {
  for (const ref of columnRefs(expr, true)) {
    try {
      resolveColumn(bindings, ref);
    } catch (error) {
      if (hint && error.code === 'no-table') error.hint = hint;
      throw error;
    }
  }
}

/**
 * In a grouped query every column used outside an aggregate must be a GROUP BY key,
 * otherwise one group would have many possible values for it.
 */
function checkGrouped(expr, groupBy, bindings) {
  const groupTexts = new Set(groupBy.map((g) => formatExpr(g).toLowerCase()));
  const groupColumns = new Set(
    groupBy
      .filter((g) => g.type === 'column')
      .map((g) => {
        const { binding, column } = resolveColumn(bindings, g);
        return `${binding.key}.${column}`.toLowerCase();
      }),
  );
  const ok = (e) => {
    if (groupTexts.has(formatExpr(e).toLowerCase())) return true;
    if (e.type === 'call' && ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].includes(e.name)) return true;
    if (e.type === 'column') {
      const { binding, column } = resolveColumn(bindings, e);
      if (groupColumns.has(`${binding.key}.${column}`.toLowerCase())) return true;
      throw new SqlError(`${binding.name}.${column} must be in GROUP BY or inside an aggregate`, {
        code: 'invalid',
        pos: e.pos,
        hint: `Each group has one row in the result, so ${column} needs one value per group: add it to GROUP BY, or use e.g. MAX(${column})`,
      });
    }
    return children(e).every(ok);
  };
  ok(expr);
}

/** Column references in an expression; skips aggregate arguments unless `all`. */
function columnRefs(expr, all = false) {
  if (expr.type === 'column') return [expr];
  if (!all && expr.type === 'call' && ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].includes(expr.name)) return [];
  return children(expr).flatMap((c) => columnRefs(c, all));
}

/** Aggregate calls in an expression (not nested inside each other). */
function collectAggregates(expr) {
  if (expr.type === 'call' && ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].includes(expr.name)) {
    if (expr.args.some(containsAggregate))
      throw new SqlError(`Aggregates can't be nested: ${formatExpr(expr)}`, {
        code: 'invalid',
        pos: expr.pos,
      });
    return [expr];
  }
  return children(expr).flatMap(collectAggregates);
}

/** The sub-expressions directly inside an expression. @param {AST.Expr} e @returns {AST.Expr[]} */
function children(e) {
  switch (e.type) {
    case 'unary':
      return [e.operand];
    case 'binary':
      return [e.left, e.right];
    case 'isNull':
      return [e.expr];
    case 'in':
      return [e.expr, ...e.list];
    case 'like':
      return [e.expr, e.pattern];
    case 'between':
      return [e.expr, e.low, e.high];
    case 'call':
      return e.args;
    default:
      return [];
  }
}

/** @param {RelationalDatabase} db @param {AST.TableRef} ref @returns {Binding} */
export function bindingFor(db, ref) {
  const table = getTable(db, ref.name, ref.pos);
  const name = ref.alias ?? table.name;
  return { key: name.toLowerCase(), name, table };
}

function describeBinding(b) {
  return b.name === b.table.name ? b.table.name : `${b.table.name} AS ${b.name}`;
}

/** Give nodes ids n1, n2, … from the root down, so the top of the tree reads first. */
export function numberNodes(root) {
  let n = 0;
  const visit = (node) => {
    node.id = `n${++n}`;
    node.children.forEach(visit);
  };
  visit(root);
}

/**
 * Expand * and t.*, and name every output column.
 * @param {AST.Select} stmt @param {Binding[]} bindings @returns {OutputColumn[]}
 */
function outputColumns(stmt, bindings) {
  return stmt.columns.flatMap(({ expr, alias }) => {
    if (expr.type === 'star') {
      const targets = expr.table ? bindings.filter((b) => b.key === expr.table.toLowerCase()) : bindings;
      if (expr.table && targets.length === 0) {
        throw new SqlError(`Unknown table ${expr.table} in ${expr.table}.*`, {
          code: 'no-table',
          pos: expr.pos,
        });
      }
      if (targets.length === 0)
        throw new SqlError('SELECT * needs a FROM clause', { code: 'invalid', pos: expr.pos });
      return targets.flatMap((b) =>
        b.table.columns.map((c) => ({
          expr: /** @type {AST.ColumnRef} */ ({ type: 'column', table: b.name, name: c.name, pos: expr.pos }),
          name: c.name,
          type: c.type,
        })),
      );
    }
    const type = expr.type === 'column' ? columnType(expr, bindings) : undefined;
    return [{ expr, name: alias ?? (expr.type === 'column' ? expr.name : formatExpr(expr)), type }];
  });
}

/** The declared type of a plain column reference, when it can be found. */
function columnType(ref, bindings) {
  const candidates = ref.table ? bindings.filter((b) => b.key === ref.table.toLowerCase()) : bindings;
  for (const b of candidates) {
    const column = b.table.columns.find((c) => c.name.toLowerCase() === ref.name.toLowerCase());
    if (column) return column.type;
  }
  return undefined;
}

/** ORDER BY total → the expression behind the alias "total"; ORDER BY 2 → the second column. */
function resolveOrderKey(expr, stmt, columns) {
  if (expr.type === 'literal' && typeof expr.value === 'number') {
    const column = columns[expr.value - 1];
    if (!Number.isInteger(expr.value) || !column) {
      throw new SqlError(`ORDER BY ${expr.value}: there are ${columns.length} columns`, {
        code: 'invalid',
        pos: expr.pos,
      });
    }
    return column.expr;
  }
  if (expr.type === 'column' && !expr.table) {
    const aliased = stmt.columns.find((c) => c.alias && c.alias.toLowerCase() === expr.name.toLowerCase());
    if (aliased) return aliased.expr;
  }
  return expr;
}

/** Does the expression use COUNT, SUM, AVG, MIN or MAX anywhere? @param {AST.Expr} expr */
export function containsAggregate(expr) {
  if (!expr || typeof expr !== 'object') return false;
  if (expr.type === 'call' && ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].includes(expr.name)) return true;
  return Object.values(expr).some((v) =>
    Array.isArray(v)
      ? v.some(containsAggregate)
      : v && typeof v === 'object' && 'type' in v && containsAggregate(v),
  );
}

/**
 * Column lookup over the tables in FROM: t.col, or col when only one table has it.
 * @param {Binding[]} bindings
 * @param {AST.ColumnRef} ref
 * @returns {{ binding: Binding, column: string }}
 */
export function resolveColumn(bindings, ref) {
  if (ref.table) {
    const binding = bindings.find((b) => b.key === ref.table.toLowerCase());
    if (!binding) {
      throw new SqlError(`Unknown table ${ref.table} in ${ref.table}.${ref.name}`, {
        code: 'no-table',
        pos: ref.pos,
        hint: bindings.length
          ? `Tables in this query: ${bindings.map((b) => b.name).join(', ')}`
          : 'Add a FROM clause',
      });
    }
    return { binding, column: getColumn(binding.table, ref.name, ref.pos).name };
  }
  const matches = bindings.filter((b) =>
    b.table.columns.some((c) => c.name.toLowerCase() === ref.name.toLowerCase()),
  );
  if (matches.length === 1)
    return { binding: matches[0], column: getColumn(matches[0].table, ref.name).name };
  if (matches.length > 1) {
    throw new SqlError(
      `Column ${ref.name} is ambiguous: ${matches.map((b) => `${b.name}.${ref.name}`).join(' or ')}`,
      {
        code: 'invalid',
        pos: ref.pos,
        hint: `Prefix it with the table: ${matches[0].name}.${ref.name}`,
      },
    );
  }
  if (bindings.length === 0)
    throw new SqlError(`No column ${ref.name}: the query has no FROM`, { code: 'no-column', pos: ref.pos });
  if (bindings.length === 1) getColumn(bindings[0].table, ref.name, ref.pos); // throws with a "Did you mean"
  throw new SqlError(`No table in this query has a column named ${ref.name}`, {
    code: 'no-column',
    pos: ref.pos,
  });
}
