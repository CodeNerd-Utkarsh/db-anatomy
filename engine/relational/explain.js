// EXPLAIN <statement>: the plan without running it (FR-REL-8).
//
//   EXPLAIN SELECT title FROM books WHERE year = 1999
//   Project title
//   └─ Filter year = 1999
//      └─ IndexSeek books using idx_books_year (year = 1999)

/** @import * as AST from './ast.js' */
/** @import { RelationalDatabase } from '../types.js' */
/** @import { PlanTree } from '../trace.js' */
import { accessPath } from './access.js';
import { formatExpr } from './format.js';
import { bindingFor, numberNodes, planSelect } from './planner.js';
import { stripPlan } from './query.js';

/**
 * @param {RelationalDatabase} db
 * @param {AST.Explain} stmt
 * @param {import('./planner.js').PlanOptions} [options]
 * @returns {{ plan: PlanTree, columns: { name: string }[], rows: string[][], explain: true }}
 */
export function explain(db, stmt, options = {}) {
  const plan = stripPlan(planFor(db, stmt.statement, options));
  return { plan, columns: [{ name: 'plan' }], rows: drawTree(plan).map((line) => [line]), explain: true };
}

/** @returns {import('./planner.js').PlanNode} */
function planFor(db, stmt, options) {
  if (stmt.type === 'select') return planSelect(db, stmt, options).plan;
  const binding = bindingFor(db, stmt.table);
  if (stmt.type === 'insert') {
    const root = {
      id: '',
      op: 'Insert',
      detail: `${stmt.rows.length} row(s) into ${binding.table.name}`,
      children: [],
    };
    numberNodes(root);
    return root;
  }
  // UPDATE and DELETE check every row today (writes.js), so the honest plan is a full scan.
  /** @type {import('./planner.js').PlanNode} */
  let node = accessPath(db, binding, null);
  if (stmt.where) node = { id: '', op: 'Filter', detail: formatExpr(stmt.where), children: [node] };
  const detail =
    stmt.type === 'update'
      ? `set ${stmt.set.map((s) => `${s.column} = ${formatExpr(s.value)}`).join(', ')}`
      : binding.table.name;
  node = { id: '', op: stmt.type === 'update' ? 'Update' : 'Delete', detail, children: [node] };
  numberNodes(node);
  return node;
}

/** The plan as indented text lines, root first. @param {PlanTree} root */
export function drawTree(root) {
  const lines = [];
  const visit = (node, prefix, childPrefix) => {
    lines.push(`${prefix}${node.op} ${node.detail}`.trimEnd());
    node.children.forEach((child, i) => {
      const last = i === node.children.length - 1;
      visit(child, `${childPrefix}${last ? '└─ ' : '├─ '}`, `${childPrefix}${last ? '   ' : '│  '}`);
    });
  };
  visit(root, '', '');
  return lines;
}
