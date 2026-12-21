// Run parsed statements against an in-memory database.
// One entry point for every statement type; each type lives in its own module.

/** @import * as AST from './ast.js' */
/** @import { RelationalDatabase } from '../types.js' */
import { createIndex, createTable, dropIndex, dropTable } from './ddl.js';
import { SqlError } from './errors.js';
import { explain } from './explain.js';
import { parse } from './parser.js';
import { select } from './query.js';
import { insert, remove, update } from './writes.js';

/**
 * @typedef {object} Result
 * @property {string} [message]  for statements that don't return rows
 * @property {boolean} changed   true when the database was modified (so it needs saving)
 * @property {number} [affected] rows inserted, updated or deleted
 * @property {import('./writes.js').Change[]} [changes]  before/after of each written row (for the diff view)
 * @property {{ name: string, type?: string }[]} [columns]  SELECT: output columns
 * @property {import('../types.js').Value[][]} [rows]       SELECT: output rows
 * @property {import('./query.js').PlanTree} [plan]   SELECT: the plan tree
 * @property {import('./query.js').Stats} [stats]      SELECT: rows examined and returned, time
 * @property {import('./query.js').TraceStep[]} [trace]  SELECT with { trace: true }: step-by-step events
 * @property {boolean} [traceTruncated]  the trace hit its size limit
 * @property {boolean} [explain]  EXPLAIN: the plan only, nothing ran (rows are the plan as text)
 */

/**
 * Execute one statement. Changes `db` in place.
 * @param {RelationalDatabase} db
 * @param {AST.Statement} stmt
 * @param {import('./planner.js').PlanOptions & { trace?: boolean }} [options]
 * @returns {Result}
 */
export function execute(db, stmt, options = {}) {
  switch (stmt.type) {
    case 'select':
      return { ...select(db, stmt, options), changed: false };
    case 'explain':
      return { ...explain(db, stmt, options), changed: false };
    case 'createTable':
      return { ...createTable(db, stmt), changed: true };
    case 'dropTable':
      return withChanged(db, () => dropTable(db, stmt));
    case 'createIndex':
      return { ...createIndex(db, stmt), changed: true };
    case 'dropIndex':
      return withChanged(db, () => dropIndex(db, stmt));
    case 'insert':
      return { ...insert(db, stmt), changed: true };
    case 'update': {
      const result = update(db, stmt);
      return { ...result, changed: result.affected > 0 };
    }
    case 'delete': {
      const result = remove(db, stmt);
      return { ...result, changed: result.changes.length > 0 };
    }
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
 * @param {import('./planner.js').PlanOptions & { trace?: boolean }} [options]
 * @returns {Result[]}
 */
export function run(db, sql, options = {}) {
  return parse(sql).map((stmt) => execute(db, stmt, options));
}

/** For IF EXISTS statements, which may change nothing. */
function withChanged(db, action) {
  const before = db.tables.length + db.indexes.length;
  const result = action();
  return { ...result, changed: db.tables.length + db.indexes.length !== before };
}
