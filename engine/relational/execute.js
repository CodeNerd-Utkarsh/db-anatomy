// Run parsed statements against an in-memory database.
// One entry point for every statement type; each type lives in its own module.

/** @import * as AST from './ast.js' */
/** @import { RelationalDatabase } from '../types.js' */
import { createIndex, createTable, dropIndex, dropTable } from './ddl.js';
import { SqlError } from './errors.js';
import { parse } from './parser.js';

/**
 * @typedef {object} Result
 * @property {string} [message]  for statements that don't return rows
 * @property {boolean} changed   true when the database was modified (so it needs saving)
 */

/**
 * Execute one statement. Changes `db` in place.
 * @param {RelationalDatabase} db
 * @param {AST.Statement} stmt
 * @returns {Result}
 */
export function execute(db, stmt) {
  switch (stmt.type) {
    case 'createTable':
      return { ...createTable(db, stmt), changed: true };
    case 'dropTable':
      return withChanged(db, () => dropTable(db, stmt));
    case 'createIndex':
      return { ...createIndex(db, stmt), changed: true };
    case 'dropIndex':
      return withChanged(db, () => dropIndex(db, stmt));
    default:
      throw new SqlError(`${stmt.type.toUpperCase()} is not supported yet`, {
        code: 'unsupported',
        pos: stmt.pos,
      });
  }
}

/**
 * Parse and run SQL text (one or more statements). Stops at the first error.
 * @param {RelationalDatabase} db
 * @param {string} sql
 * @returns {Result[]}
 */
export function run(db, sql) {
  return parse(sql).map((stmt) => execute(db, stmt));
}

/** For IF EXISTS statements, which may change nothing. */
function withChanged(db, action) {
  const before = db.tables.length + db.indexes.length;
  const result = action();
  return { ...result, changed: db.tables.length + db.indexes.length !== before };
}
