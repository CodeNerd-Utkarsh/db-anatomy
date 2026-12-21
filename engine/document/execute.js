// Run document queries: parse the text, then hand each operation to the module for its kind.
// Reads (find, findOne, countDocuments) are in query.js; writes and aggregation arrive in #19–#21.

/** @import { DocumentDatabase } from '../types.js' */
import { parse } from './parser.js';
import { read } from './query.js';

export class DocError extends Error {
  /**
   * @param {string} message
   * @param {{ code: string, pos?: { line: number, col: number, offset: number }, hint?: string, collection?: string }} details
   */
  constructor(message, { code, pos, hint, collection }) {
    super(message);
    this.name = 'DocError';
    this.code = code;
    this.pos = pos;
    this.hint = hint;
    this.collection = collection;
  }
}

/**
 * @param {DocumentDatabase} db
 * @param {string} text
 * @param {{ trace?: boolean, traceLimit?: number }} [options]
 */
export function run(db, text, options = {}) {
  return parse(text).map((operation) => {
    switch (operation.op) {
      case 'find':
      case 'findOne':
      case 'countDocuments':
        return read(db, operation, options);
      default:
        throw new DocError(`${operation.op}() is not supported yet`, {
          code: 'unsupported',
          pos: operation.pos,
        });
    }
  });
}
