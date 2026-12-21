// Turn an expression back into SQL text: for result column names (SELECT price * 2 → "price * 2")
// and for plan details (Filter: year > 2000).

/** @import * as AST from './ast.js' */

const PRECEDENCE = {
  OR: 1,
  AND: 2,
  '=': 4,
  '!=': 4,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '||': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

/**
 * @param {AST.Expr} expr
 * @returns {string}
 */
export function formatExpr(expr) {
  switch (expr.type) {
    case 'literal':
      if (expr.value === null) return 'NULL';
      if (typeof expr.value === 'string') return `'${expr.value.replaceAll("'", "''")}'`;
      if (typeof expr.value === 'boolean') return expr.value ? 'TRUE' : 'FALSE';
      return String(expr.value);
    case 'column':
      return expr.table ? `${expr.table}.${expr.name}` : expr.name;
    case 'star':
      return expr.table ? `${expr.table}.*` : '*';
    case 'unary':
      return expr.op === 'NOT' ? `NOT ${wrap(expr.operand, 3)}` : `-${wrap(expr.operand, 7)}`;
    case 'binary': {
      const p = PRECEDENCE[expr.op];
      return `${wrap(expr.left, p)} ${expr.op} ${wrap(expr.right, p + 0.5)}`;
    }
    case 'isNull':
      return `${wrap(expr.expr, 4)} IS ${expr.not ? 'NOT ' : ''}NULL`;
    case 'in':
      return `${wrap(expr.expr, 4)} ${expr.not ? 'NOT ' : ''}IN (${expr.list.map(formatExpr).join(', ')})`;
    case 'like':
      return `${wrap(expr.expr, 4)} ${expr.not ? 'NOT ' : ''}LIKE ${wrap(expr.pattern, 4)}`;
    case 'between':
      return `${wrap(expr.expr, 4)} ${expr.not ? 'NOT ' : ''}BETWEEN ${wrap(expr.low, 5)} AND ${wrap(expr.high, 5)}`;
    case 'call':
      return `${expr.name}(${expr.distinct ? 'DISTINCT ' : ''}${expr.args.map(formatExpr).join(', ')})`;
  }
}

/** Add parentheses when a child binds more loosely than its parent. */
function wrap(expr, parentPrecedence) {
  const own =
    expr.type === 'binary' ? PRECEDENCE[expr.op] : expr.type === 'unary' && expr.op === 'NOT' ? 3 : 10;
  const text = formatExpr(expr);
  return own < parentPrecedence ? `(${text})` : text;
}
