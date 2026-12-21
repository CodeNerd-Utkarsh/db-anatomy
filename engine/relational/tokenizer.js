// Step 1 of reading SQL: split the text into tokens.
//
//   SELECT name FROM books WHERE year > 2000;
//   └word┘ └word┘ └word┘ └word┘ └word┘ └word┘ op └number┘ op
//
// Every token remembers where it started (line, column, offset), so errors can point at it.
// The tokenizer doesn't know what words mean: SELECT and books are both "word" tokens;
// the parser decides which words are keywords.

import { SqlSyntaxError } from './errors.js';

/**
 * @typedef {{ line: number, col: number, offset: number }} Pos
 * @typedef {'word' | 'quoted' | 'string' | 'number' | 'op' | 'eof'} TokenType
 *   word    an identifier or keyword: books, SELECT
 *   quoted  an identifier in double quotes: "order date"
 *   string  a text literal in single quotes: 'Ada'
 *   number  42, 3.5
 *   op      punctuation and operators: ( ) , ; . * = <> != < <= > >= + - / % ||
 * @typedef {{ type: TokenType, value: string, pos: Pos, end: number }} Token
 */

// Longest operators first, so "<=" is read as one token, not "<" then "=".
const OPERATORS = [
  '<>',
  '!=',
  '<=',
  '>=',
  '||',
  '(',
  ')',
  ',',
  ';',
  '.',
  '*',
  '=',
  '<',
  '>',
  '+',
  '-',
  '/',
  '%',
];

/**
 * @param {string} sql
 * @returns {Token[]}  always ends with an 'eof' token
 */
export function tokenize(sql) {
  /** @type {Token[]} */
  const tokens = [];
  let i = 0;
  let line = 1;
  let lineStart = 0; // offset where the current line begins, to compute columns

  const pos = () => ({ line, col: i - lineStart + 1, offset: i });

  /** Move forward n characters, keeping line numbers right. */
  function advance(n = 1) {
    for (let k = 0; k < n; k++) {
      if (sql[i] === '\n') {
        line++;
        lineStart = i + 1;
      }
      i++;
    }
  }

  while (i < sql.length) {
    const ch = sql[i];

    // Whitespace
    if (/\s/.test(ch)) {
      advance();
      continue;
    }

    // Comments: -- to end of line, and /* … */
    if (sql.startsWith('--', i)) {
      while (i < sql.length && sql[i] !== '\n') advance();
      continue;
    }
    if (sql.startsWith('/*', i)) {
      const start = pos();
      const close = sql.indexOf('*/', i + 2);
      if (close === -1)
        throw new SqlSyntaxError('Comment is never closed', start, 'End a /* comment with */');
      advance(close + 2 - i);
      continue;
    }

    const start = pos();

    // Words: letters, digits and underscores, not starting with a digit
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j++;
      tokens.push({ type: 'word', value: sql.slice(i, j), pos: start, end: j });
      advance(j - i);
      continue;
    }

    // Numbers: 42, 3.5, .5
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      const match = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(sql.slice(i));
      const text = match[0];
      if (/[A-Za-z_]/.test(sql[i + text.length] ?? '')) {
        throw new SqlSyntaxError(
          `Names can't start with a digit: ${text}${sql[i + text.length]}…`,
          start,
          'Start the name with a letter, or put it in double quotes',
        );
      }
      tokens.push({ type: 'number', value: text, pos: start, end: i + text.length });
      advance(text.length);
      continue;
    }

    // Strings in single quotes; '' inside means one quote: 'it''s'
    if (ch === "'") {
      let j = i + 1;
      let value = '';
      for (;;) {
        if (j >= sql.length) {
          throw new SqlSyntaxError(
            'Text is never closed',
            start,
            "End the text with a single quote ('). To write a quote inside text, double it: 'it''s'",
          );
        }
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            value += "'";
            j += 2;
            continue;
          }
          break;
        }
        value += sql[j++];
      }
      tokens.push({ type: 'string', value, pos: start, end: j + 1 });
      advance(j + 1 - i);
      continue;
    }

    // Identifiers in double quotes: "order date"
    if (ch === '"') {
      const close = sql.indexOf('"', i + 1);
      if (close === -1) {
        throw new SqlSyntaxError(
          'Quoted name is never closed',
          start,
          'End the name with a double quote (")',
        );
      }
      tokens.push({ type: 'quoted', value: sql.slice(i + 1, close), pos: start, end: close + 1 });
      advance(close + 1 - i);
      continue;
    }

    const op = OPERATORS.find((o) => sql.startsWith(o, i));
    if (op) {
      tokens.push({ type: 'op', value: op, pos: start, end: i + op.length });
      advance(op.length);
      continue;
    }

    const hint =
      ch === '`' ? 'Use double quotes for names ("name") and single quotes for text (\'text\')' : undefined;
    throw new SqlSyntaxError(`Unexpected character ${JSON.stringify(ch)}`, start, hint);
  }

  tokens.push({ type: 'eof', value: '', pos: pos(), end: i });
  return tokens;
}
