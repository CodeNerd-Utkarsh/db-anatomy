// Expression evaluation: three-valued logic, LIKE, IN, BETWEEN, arithmetic, functions.
import { describe, expect, it } from 'vitest';
import { evaluate } from '../engine/relational/expressions.js';
import { parseStatement } from '../engine/relational/parser.js';

const row = { a: 1, b: null, name: 'Ada Lovelace', year: 2001, price: 9.5, day: '2026-03-01' };
const scope = { column: (ref) => row[ref.name] };
/** Evaluate the expression in `SELECT <expr>` against the row above. */
const value = (expr) =>
  evaluate(/** @type {any} */ (parseStatement(`SELECT ${expr}`)).columns[0].expr, scope);

describe('three-valued logic (NULL = unknown)', () => {
  it.each([
    ['b = 1', null],
    ['b != 1', null],
    ['NOT (b = 1)', null],
    ['b = 1 AND a = 2', false],
    ['b = 1 AND a = 1', null],
    ['b = 1 OR a = 1', true],
    ['b = 1 OR a = 2', null],
    ['b IS NULL', true],
    ['a IS NOT NULL', true],
    ['b + 1', null],
  ])('%s → %j', (expr, expected) => {
    expect(value(expr)).toBe(expected);
  });
});

describe('IN, LIKE, BETWEEN', () => {
  it.each([
    ['a IN (1, 2)', true],
    ['a IN (2, 3)', false],
    ['a IN (2, NULL)', null],
    ['a NOT IN (2, 3)', true],
    ["name LIKE 'ada%'", true],
    ["name LIKE '%love%'", true],
    ["name LIKE 'Ad_ L%'", true],
    ["name LIKE 'Ada'", false],
    ["name NOT LIKE 'B%'", true],
    ['year BETWEEN 2000 AND 2010', true],
    ['year NOT BETWEEN 2000 AND 2010', false],
    ["day BETWEEN '2026-01-01' AND '2026-12-31'", true],
  ])('%s → %j', (expr, expected) => {
    expect(value(expr)).toBe(expected);
  });
});

describe('arithmetic, comparison and functions', () => {
  it.each([
    ['1 + 2 * 3', 7],
    ['price * 2', 19],
    ['10 % 3', 1],
    ["'a' || 'b'", 'ab'],
    ["year = '2001'", true],
    ["LOWER('AbC')", 'abc'],
    ['UPPER(name)', 'ADA LOVELACE'],
    ['LENGTH(name)', 12],
    ['ABS(-4)', 4],
    ['ROUND(2.567, 1)', 2.6],
    ['COALESCE(b, a, 5)', 1],
  ])('%s → %j', (expr, expected) => {
    expect(value(expr)).toBe(expected);
  });

  it.each([
    ['1 / 0', 'Division by zero'],
    ['name > 3', "Can't compare the text 'Ada Lovelace' with the number 3"],
    ['name + 1', "Expected a number but got the text 'Ada Lovelace'"],
    ['COUNT(*)', 'COUNT() can only be used in SELECT or HAVING'],
  ])('%s throws %s', (expr, message) => {
    expect(() => value(expr)).toThrow(message);
  });
});
