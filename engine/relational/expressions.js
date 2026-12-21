// Evaluating expressions (WHERE conditions, SET values, SELECT columns…) for one row.
//
// SQL uses three-valued logic: a condition is true, false or UNKNOWN. UNKNOWN comes from NULL:
//   NULL = 1      → UNKNOWN (we use null for it)
//   NULL AND FALSE → FALSE,  NULL AND TRUE → UNKNOWN
//   NULL OR TRUE   → TRUE,   NULL OR FALSE → UNKNOWN
// WHERE keeps a row only when its condition is exactly true.

/** @import * as AST from './ast.js' */
/** @import { Value } from '../types.js' */
import { SqlError } from './errors.js';

/**
 * How an expression finds column values. The caller decides what a name means:
 * one table's row, several joined rows, or "no columns allowed" (INSERT … VALUES).
 * @typedef {object} Scope
 * @property {(ref: AST.ColumnRef) => Value} column
 * @property {(call: AST.Call) => Value} [aggregate]  value of COUNT(…) etc., when grouping
 */

/**
 * @param {AST.Expr} expr
 * @param {Scope} scope
 * @returns {Value}
 */
export function evaluate(expr, scope) {
  switch (expr.type) {
    case 'literal':
      return expr.value;
    case 'column':
      return scope.column(expr);
    case 'star':
      throw new SqlError('* can only be used in SELECT * or COUNT(*)', { code: 'invalid', pos: expr.pos });
    case 'unary': {
      const value = evaluate(expr.operand, scope);
      if (value === null) return null;
      if (expr.op === 'NOT') return !truthy(value, expr);
      return -number(value, expr);
    }
    case 'binary':
      return binary(expr, scope);
    case 'isNull': {
      const isNull = evaluate(expr.expr, scope) === null;
      return expr.not ? !isNull : isNull;
    }
    case 'in': {
      const value = evaluate(expr.expr, scope);
      if (value === null) return null;
      let sawNull = false;
      for (const item of expr.list) {
        const candidate = evaluate(item, scope);
        if (candidate === null) sawNull = true;
        else if (compare(value, candidate, expr) === 0) return !expr.not;
      }
      // x IN (1, NULL) is UNKNOWN when x isn't 1: the NULL might have been x.
      return sawNull ? null : expr.not;
    }
    case 'like': {
      const value = evaluate(expr.expr, scope);
      const pattern = evaluate(expr.pattern, scope);
      if (value === null || pattern === null) return null;
      const matches = likeToRegExp(String(pattern)).test(String(value));
      return expr.not ? !matches : matches;
    }
    case 'between': {
      const value = evaluate(expr.expr, scope);
      const low = evaluate(expr.low, scope);
      const high = evaluate(expr.high, scope);
      if (value === null || low === null || high === null) return null;
      const inside = compare(value, low, expr) >= 0 && compare(value, high, expr) <= 0;
      return expr.not ? !inside : inside;
    }
    case 'call':
      return call(expr, scope);
    default:
      throw new SqlError(`Unknown expression ${/** @type {any} */ (expr).type}`, { code: 'invalid' });
  }
}

/** True only when the condition is exactly true (not false, not UNKNOWN). */
export function isTrue(expr, scope) {
  return evaluate(expr, scope) === true;
}

/** @param {AST.Binary} expr @param {Scope} scope @returns {Value} */
function binary(expr, scope) {
  // AND/OR look at the left side first and may not need the right one.
  if (expr.op === 'AND') {
    const left = evaluate(expr.left, scope);
    if (left !== null && !truthy(left, expr)) return false;
    const right = evaluate(expr.right, scope);
    if (right !== null && !truthy(right, expr)) return false;
    return left === null || right === null ? null : true;
  }
  if (expr.op === 'OR') {
    const left = evaluate(expr.left, scope);
    if (left !== null && truthy(left, expr)) return true;
    const right = evaluate(expr.right, scope);
    if (right !== null && truthy(right, expr)) return true;
    return left === null || right === null ? null : false;
  }

  const left = evaluate(expr.left, scope);
  const right = evaluate(expr.right, scope);
  if (left === null || right === null) return null; // anything with NULL is NULL

  switch (expr.op) {
    case '=':
      return compare(left, right, expr) === 0;
    case '!=':
      return compare(left, right, expr) !== 0;
    case '<':
      return compare(left, right, expr) < 0;
    case '<=':
      return compare(left, right, expr) <= 0;
    case '>':
      return compare(left, right, expr) > 0;
    case '>=':
      return compare(left, right, expr) >= 0;
    case '||':
      return String(left) + String(right);
    case '+':
      return number(left, expr) + number(right, expr);
    case '-':
      return number(left, expr) - number(right, expr);
    case '*':
      return number(left, expr) * number(right, expr);
    case '/':
    case '%': {
      const divisor = number(right, expr);
      if (divisor === 0) throw new SqlError('Division by zero', { code: 'invalid', pos: expr.pos });
      return expr.op === '/' ? number(left, expr) / divisor : number(left, expr) % divisor;
    }
  }
}

/**
 * Order two non-NULL values: negative, 0 or positive.
 * Numbers compare as numbers, text as text (dates are ISO text, so they sort correctly).
 * A number and a numeric text ("2001") compare as numbers; other mixes are an error.
 * @param {Value} a @param {Value} b @param {{ pos?: AST.Pos }} [at]
 */
export function compare(a, b, at) {
  if (typeof a === typeof b) {
    if (typeof a === 'string') return a < b ? -1 : a > b ? 1 : 0;
    return Number(a) - Number(b);
  }
  const numeric = (v) =>
    typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));
  if (typeof a !== 'boolean' && typeof b !== 'boolean' && numeric(a) && numeric(b))
    return Number(a) - Number(b);
  throw new SqlError(`Can't compare ${describe(a)} with ${describe(b)}`, {
    code: 'type',
    constraint: 'TYPE',
    pos: at?.pos,
    hint: 'Compare values of the same type, e.g. a number with a number',
  });
}

/** Scalar functions; aggregates come from the scope (see aggregate.js). */
function call(expr, scope) {
  if (['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].includes(expr.name)) {
    if (!scope.aggregate) {
      throw new SqlError(`${expr.name}() can only be used in SELECT or HAVING`, {
        code: 'invalid',
        pos: expr.pos,
        hint: 'Aggregates summarise many rows, so they are not allowed in WHERE. Use HAVING to filter groups',
      });
    }
    return scope.aggregate(expr);
  }
  const args = expr.args.map((a) => evaluate(a, scope));
  const need = (n) => {
    if (args.length !== n)
      throw new SqlError(`${expr.name} takes ${n} argument${n === 1 ? '' : 's'}`, {
        code: 'invalid',
        pos: expr.pos,
      });
  };
  switch (expr.name) {
    case 'COALESCE':
      return args.find((a) => a !== null) ?? null;
    case 'LOWER':
      need(1);
      return args[0] === null ? null : String(args[0]).toLowerCase();
    case 'UPPER':
      need(1);
      return args[0] === null ? null : String(args[0]).toUpperCase();
    case 'LENGTH':
      need(1);
      return args[0] === null ? null : String(args[0]).length;
    case 'ABS':
      need(1);
      return args[0] === null ? null : Math.abs(number(args[0], expr));
    case 'ROUND': {
      if (args.length < 1 || args.length > 2)
        throw new SqlError('ROUND takes 1 or 2 arguments', { code: 'invalid', pos: expr.pos });
      if (args.some((a) => a === null)) return null;
      const factor = 10 ** (args.length === 2 ? number(args[1], expr) : 0);
      return Math.round(number(args[0], expr) * factor) / factor;
    }
    default:
      throw new SqlError(`Unknown function ${expr.name}`, { code: 'invalid', pos: expr.pos });
  }
}

/** LIKE pattern → regular expression: % = any run of characters, _ = one character. Case-insensitive. */
function likeToRegExp(pattern) {
  let source = '';
  for (const ch of pattern) {
    if (ch === '%') source += '.*';
    else if (ch === '_') source += '.';
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'is');
}

function number(value, expr) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) return Number(value);
  throw new SqlError(`Expected a number but got ${describe(value)}`, {
    code: 'type',
    constraint: 'TYPE',
    pos: expr.pos,
  });
}

function truthy(value, expr) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  throw new SqlError(`Expected TRUE or FALSE but got ${describe(value)}`, {
    code: 'type',
    constraint: 'TYPE',
    pos: expr.pos,
    hint: 'Conditions must be comparisons, e.g. WHERE year > 2000',
  });
}

function describe(value) {
  return typeof value === 'string'
    ? `the text '${value}'`
    : typeof value === 'boolean'
      ? String(value).toUpperCase()
      : `the number ${value}`;
}
