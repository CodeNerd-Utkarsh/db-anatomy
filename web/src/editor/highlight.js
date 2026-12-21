// Syntax highlighting for the query editor (FR-UI-2): split the text into coloured pieces.
//
// It never fails: half-typed queries are the normal case while typing, so anything it does
// not recognise is just "plain". The pieces cover the whole text, in order, so joining their
// text gives back exactly what was typed (the editor draws them under a transparent textarea).

import { ACCUMULATORS, EXPRESSION_OPS } from '../../../engine/document/expressions.js';
import { FILTER_OPS, LOGICAL_OPS, METHODS, STAGES, UPDATE_OPS } from '../../../engine/document/parser.js';

/** SQL words shown as keywords (and offered by autocomplete). */
export const SQL_KEYWORDS = [
  'SELECT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'LIKE',
  'BETWEEN',
  'AS',
  'DISTINCT',
  'JOIN',
  'INNER',
  'LEFT',
  'OUTER',
  'ON',
  'GROUP',
  'BY',
  'HAVING',
  'ORDER',
  'ASC',
  'DESC',
  'LIMIT',
  'OFFSET',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'TABLE',
  'INDEX',
  'UNIQUE',
  'DROP',
  'ALTER',
  'ADD',
  'COLUMN',
  'PRIMARY',
  'KEY',
  'REFERENCES',
  'DEFAULT',
  'CHECK',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'EXPLAIN',
  'TRUE',
  'FALSE',
  'INTEGER',
  'REAL',
  'TEXT',
  'BOOLEAN',
  'DATE',
  'IF',
  'EXISTS',
];
export const SQL_FUNCTIONS = [
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'LOWER',
  'UPPER',
  'LENGTH',
  'COALESCE',
  'ROUND',
  'ABS',
];

/** Every $word the document engine knows, for highlighting and autocomplete. */
export const DOC_OPERATORS = [
  ...new Set([...FILTER_OPS, ...LOGICAL_OPS, ...UPDATE_OPS, ...STAGES, ...EXPRESSION_OPS, ...ACCUMULATORS]),
];
export const DOC_METHODS = Object.keys(METHODS);
export const CURSOR_METHODS = METHODS;

const KEYWORD_SET = new Set([...SQL_KEYWORDS, ...SQL_FUNCTIONS]);
const OPERATOR_SET = new Set(DOC_OPERATORS);
const METHOD_SET = new Set([...DOC_METHODS, ...Object.values(METHODS).flat()]);

/**
 * @typedef {'keyword' | 'function' | 'string' | 'number' | 'comment' | 'operator' | 'key' | 'method' | 'literal' | 'punct' | 'plain'} PieceType
 * @typedef {{ type: PieceType, text: string, start: number }} Piece
 */

// One pattern per kind of piece, tried in order at each position.
/** @type {[string, RegExp][]} */
const SQL_RULES = [
  ['comment', /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y],
  ['string', /'(?:[^']|'')*(?:'|$)/y],
  ['key', /"(?:[^"]|"")*(?:"|$)/y], // a quoted identifier: "order date"
  ['number', /\d+(?:\.\d+)?/y],
  ['word', /[A-Za-z_][\w]*/y],
  ['punct', /<>|!=|<=|>=|\|\||[(),;.*=<>+\-/%]/y],
];
/** @type {[string, RegExp][]} */
const DOC_RULES = [
  ['comment', /\/\/[^\n]*/y],
  ['string', /"(?:[^"\\\n]|\\.)*(?:"|$)|'(?:[^'\\\n]|\\.)*(?:'|$)/y],
  ['number', /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iy],
  ['word', /[A-Za-z_$][\w$]*/y],
  ['punct', /[{}[\](),:.;]/y],
];

/**
 * @param {string} text
 * @param {'relational' | 'document'} model
 * @returns {Piece[]}
 */
export function highlight(text, model) {
  const rules = model === 'document' ? DOC_RULES : SQL_RULES;
  /** @type {Piece[]} */
  const pieces = [];
  const push = (type, piece, start) => {
    const last = pieces.at(-1);
    if (last && last.type === type && type === 'plain')
      last.text += piece; // merge runs of plain text
    else pieces.push({ type, text: piece, start });
  };
  let i = 0;
  while (i < text.length) {
    let matched = false;
    for (const [kind, re] of rules) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (!m || m[0] === '') continue;
      push(classify(kind, m[0], text, i, model), m[0], i);
      i += m[0].length;
      matched = true;
      break;
    }
    if (!matched) {
      push('plain', text[i], i); // spaces, new lines, anything unexpected
      i++;
    }
  }
  return pieces;
}

/** Decide what a word (or a string, in a document query) is from the text around it. */
function classify(kind, word, text, at, model) {
  if (kind !== 'word') {
    // In a document query, a quoted key ("address.city": 1) is a key, not a value.
    if (model === 'document' && kind === 'string' && nextChar(text, at + word.length) === ':') return 'key';
    return /** @type {PieceType} */ (kind);
  }
  if (model === 'relational') {
    const upper = word.toUpperCase();
    if (SQL_FUNCTIONS.includes(upper) && nextChar(text, at + word.length) === '(') return 'function';
    return KEYWORD_SET.has(upper) ? 'keyword' : 'plain';
  }
  if (OPERATOR_SET.has(word) || word.startsWith('$')) return 'operator';
  if (word === 'db') return 'keyword';
  if (word === 'true' || word === 'false' || word === 'null') return 'literal';
  if (nextChar(text, at + word.length) === ':') return 'key';
  if (text[at - 1] === '.' && METHOD_SET.has(word)) return 'method';
  return 'plain';
}

/** The next character that isn't a space. */
function nextChar(text, from) {
  const m = /\S/.exec(text.slice(from, from + 40));
  return m ? m[0] : '';
}
