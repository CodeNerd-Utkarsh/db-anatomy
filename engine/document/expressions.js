// Aggregation expressions: the little language inside $project and $group (FR-DOC-5).
//
//   "$price"                          the value of a field (dot-paths work: "$address.city")
//   { $multiply: ["$qty", "$price"] } an operator over other expressions
//   { genre: "$genre", y: "$year" }   an object of expressions (e.g. a compound group key)
//   5, "text", true                   a literal (text not starting with $)
//   { $literal: "$5" }                a literal that would otherwise look like a field
//
// As in MongoDB, a missing field or null makes arithmetic and $concat return null instead of failing.

import { DocError } from './errors.js';
import { compareValues, getPath } from './match.js';

/** Operators available in expressions, for error messages. */
export const EXPRESSION_OPS = [
  '$add',
  '$subtract',
  '$multiply',
  '$divide',
  '$mod',
  '$round',
  '$abs',
  '$concat',
  '$toUpper',
  '$toLower',
  '$substr',
  '$size',
  '$ifNull',
  '$cond',
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$and',
  '$or',
  '$not',
  '$in',
  '$literal',
];

/**
 * @param {any} expr
 * @param {Record<string, any>} doc
 * @returns {any}  undefined means "missing"
 */
export function evaluate(expr, doc) {
  if (typeof expr === 'string') return expr.startsWith('$') ? getPath(doc, expr.slice(1)) : expr;
  if (Array.isArray(expr)) return expr.map((e) => evaluate(e, doc));
  if (expr === null || typeof expr !== 'object') return expr;
  const keys = Object.keys(expr);
  if (keys.length === 1 && keys[0].startsWith('$')) return operator(keys[0], expr[keys[0]], doc);
  if (keys.some((k) => k.startsWith('$'))) {
    throw new DocError(`An expression object has one $operator, but this one has ${keys.join(', ')}`, {
      code: 'invalid',
    });
  }
  return Object.fromEntries(keys.map((k) => [k, evaluate(expr[k], doc)]));
}

const missing = (v) => v === undefined || v === null;

function operator(op, arg, doc) {
  if (op === '$literal') return arg;
  const args = () => (Array.isArray(arg) ? arg : [arg]).map((a) => evaluate(a, doc));
  const numbers = (name, values) => {
    for (const v of values) {
      if (!missing(v) && typeof v !== 'number')
        throw new DocError(`${name} needs numbers, but got ${JSON.stringify(v)}`, { code: 'type' });
    }
    return values;
  };
  switch (op) {
    case '$add':
    case '$multiply': {
      const values = numbers(op, args());
      if (values.some(missing)) return null;
      return op === '$add' ? values.reduce((a, b) => a + b, 0) : values.reduce((a, b) => a * b, 1);
    }
    case '$subtract':
    case '$divide':
    case '$mod': {
      const [a, b] = numbers(op, pair(op, args()));
      if (missing(a) || missing(b)) return null;
      if (op !== '$subtract' && b === 0) throw new DocError(`${op} by zero`, { code: 'invalid' });
      return op === '$subtract' ? a - b : op === '$divide' ? a / b : a % b;
    }
    case '$round': {
      const [value, places = 0] = numbers(op, args());
      if (missing(value)) return null;
      const f = 10 ** places;
      return Math.round(value * f) / f;
    }
    case '$abs': {
      const [value] = numbers(op, args());
      return missing(value) ? null : Math.abs(value);
    }
    case '$concat': {
      const values = args();
      if (values.some(missing)) return null;
      for (const v of values)
        if (typeof v !== 'string')
          throw new DocError(`$concat needs text, but got ${JSON.stringify(v)}`, { code: 'type' });
      return values.join('');
    }
    case '$toUpper':
    case '$toLower': {
      const [v] = args();
      if (missing(v)) return '';
      const text = String(v);
      return op === '$toUpper' ? text.toUpperCase() : text.toLowerCase();
    }
    case '$substr': {
      const [text, start, length] = args();
      return missing(text) ? '' : String(text).substr(start, length);
    }
    case '$size': {
      const [v] = args();
      if (!Array.isArray(v))
        throw new DocError(
          `$size needs an array, but got ${v === undefined ? 'a missing field' : JSON.stringify(v)}`,
          { code: 'type' },
        );
      return v.length;
    }
    case '$ifNull': {
      const values = args();
      return values.find((v) => !missing(v)) ?? null;
    }
    case '$cond': {
      const [test, yes, no] = Array.isArray(arg) ? arg : [arg.if, arg.then, arg.else];
      return truthy(evaluate(test, doc)) ? evaluate(yes, doc) : evaluate(no, doc);
    }
    case '$eq':
    case '$ne':
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte': {
      const [a, b] = pair(op, args());
      const c = compareValues(a ?? null, b ?? null);
      return { $eq: c === 0, $ne: c !== 0, $gt: c > 0, $gte: c >= 0, $lt: c < 0, $lte: c <= 0 }[op];
    }
    case '$and':
      return args().every(truthy);
    case '$or':
      return args().some(truthy);
    case '$not':
      return !truthy(args()[0]);
    case '$in': {
      const [value, list] = pair(op, args());
      if (!Array.isArray(list))
        throw new DocError('$in needs an array as its second argument', { code: 'type' });
      return list.some((item) => compareValues(item, value) === 0);
    }
    default:
      throw new DocError(`Unknown expression operator ${op}`, {
        code: 'invalid',
        hint: `Known: ${EXPRESSION_OPS.join(' ')}`,
      });
  }
}

function pair(op, values) {
  if (values.length !== 2) throw new DocError(`${op} takes two arguments: [a, b]`, { code: 'invalid' });
  return values;
}

/** Truthiness in aggregation: false, 0, null and missing are false; everything else is true. */
const truthy = (v) => !(v === false || v === 0 || missing(v));

// ── Accumulators for $group ──

export const ACCUMULATORS = [
  '$sum',
  '$avg',
  '$min',
  '$max',
  '$first',
  '$last',
  '$push',
  '$addToSet',
  '$count',
];

/**
 * Compute one accumulator over a group's documents.
 * @param {string} op
 * @param {any} expr
 * @param {Record<string, any>[]} docs
 */
export function accumulate(op, expr, docs) {
  if (op === '$count') return docs.length;
  const values = docs.map((d) => evaluate(expr, d));
  switch (op) {
    case '$sum':
      return values.filter((v) => typeof v === 'number').reduce((a, b) => a + b, 0); // non-numbers are skipped
    case '$avg': {
      const nums = values.filter((v) => typeof v === 'number');
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    }
    case '$min':
    case '$max': {
      const present = values.filter((v) => !missing(v));
      if (present.length === 0) return null;
      return present.reduce((best, v) => (compareValues(v, best) * (op === '$min' ? -1 : 1) > 0 ? v : best));
    }
    case '$first':
      return values[0] ?? null;
    case '$last':
      return values.at(-1) ?? null;
    case '$push':
      return values.filter((v) => v !== undefined);
    case '$addToSet': {
      const out = [];
      for (const v of values) if (v !== undefined && !out.some((o) => compareValues(o, v) === 0)) out.push(v);
      return out;
    }
    default:
      throw new DocError(`Unknown accumulator ${op}`, {
        code: 'invalid',
        hint: `Known: ${ACCUMULATORS.join(' ')}`,
      });
  }
}
