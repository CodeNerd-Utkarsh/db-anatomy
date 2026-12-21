// Run document queries: parse the text, then hand each operation to the module for its kind.
// Reads (find, findOne, countDocuments) are in query.js, writes in writes.js, pipelines in aggregate.js.

/** @import { DocumentDatabase } from '../types.js' */
import { aggregate } from './aggregate.js';
import { DocError } from './errors.js';
import { createIndex, dropIndex } from './indexes.js';
import { parse } from './parser.js';
import { read } from './query.js';
import { write } from './writes.js';

export { DocError };

/**
 * Run every operation in the text, in order. Changes `db` in place.
 * @param {DocumentDatabase} db
 * @param {string} text
 * @param {{ trace?: boolean, traceLimit?: number, index?: boolean }} [options]  index: false = never use an index
 * @returns {any[]}
 */
export function run(db, text, options = {}) {
  const results = [];
  for (const operation of parse(text)) {
    try {
      results.push(runOne(db, operation, options));
    } catch (error) {
      // Earlier operations (and, for multi-document writes, earlier documents) stay done, as in
      // MongoDB: tell the caller so it can save them and show what happened before the error.
      if (error instanceof DocError) {
        error.changed = results.some((r) => r.changed) || (error.completed?.length ?? 0) > 0;
        error.results = results;
      }
      throw error;
    }
  }
  return results;
}

/** @param {DocumentDatabase} db @param {import('./parser.js').Operation} operation @returns {any} */
function runOne(db, operation, options) {
  switch (operation.op) {
    case 'find':
    case 'findOne':
    case 'countDocuments':
      return read(db, operation, options);
    case 'insertOne':
    case 'insertMany':
    case 'updateOne':
    case 'updateMany':
    case 'deleteOne':
    case 'deleteMany':
      return write(db, operation);
    case 'aggregate':
      return aggregate(db, operation, options);
    case 'createIndex':
      return createIndex(db, operation);
    case 'dropIndex':
      return dropIndex(db, operation);
    default:
      throw new DocError(`${operation.op}() is not supported yet`, {
        code: 'unsupported',
        pos: operation.pos,
      });
  }
}
