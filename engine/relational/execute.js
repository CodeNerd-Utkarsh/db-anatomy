// Run parsed statements against an in-memory database.
// One entry point for every statement type; each type lives in its own module.

/** @import * as AST from './ast.js' */
/** @import { RelationalDatabase } from '../types.js' */
import { createIndex, createTable, dropIndex, dropTable } from './ddl.js';
import { SqlError } from './errors.js';
import { explain } from './explain.js';
import { parse } from './parser.js';
import { select } from './query.js';
import { TRACE_VERSION } from '../trace.js';
import { insert, remove, update } from './writes.js';

/**
 * @typedef {object} Result
 * @property {string} [message]  for statements that don't return rows
 * @property {boolean} changed   true when the database was modified (so it needs saving)
 * @property {number} [affected] rows inserted, updated or deleted
 * @property {import('./writes.js').Change[]} [changes]  before/after of each written row (for the diff view)
 * @property {{ name: string, type?: string }[]} [columns]  SELECT: output columns
 * @property {import('../types.js').Value[][]} [rows]       SELECT: output rows
 * @property {import('../trace.js').PlanTree} [plan]   SELECT: the plan tree
 * @property {import('../trace.js').Stats} [stats]      SELECT: rows examined and returned, time
 * @property {import('../trace.js').Trace} [trace]      SELECT with { trace: true }: the step-by-step record
 * @property {boolean} [explain]  EXPLAIN: the plan only, nothing ran (rows are the plan as text)
 */

/**
 * @typedef {import('./planner.js').PlanOptions & { trace?: boolean, traceLimit?: number, query?: string }} Options
 *   trace: record a trace for SELECTs; traceLimit: most steps to keep; query: the statement's SQL, for the trace
 */

/**
 * Execute one statement. Changes `db` in place.
 * @param {RelationalDatabase} db
 * @param {AST.Statement} stmt
 * @param {Options} [options]
 * @returns {Result}
 */
export function execute(db, stmt, options = {}) {
  switch (stmt.type) {
    case 'select': {
      const { steps, truncated, ...result } = select(db, stmt, options);
      if (!steps) return { ...result, changed: false };
      /** @type {import('../trace.js').Trace} */
      const trace = {
        version: TRACE_VERSION,
        engine: 'relational',
        query: options.query ?? '',
        plan: result.plan,
        steps,
        truncated,
        stats: result.stats,
      };
      return { ...result, trace, changed: false };
    }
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
 * @param {Options} [options]
 * @returns {Result[]}
 */
export function run(db, sql, options = {}) {
  const statements = parse(sql);
  return statements.map((stmt, i) => {
    // Each statement's own text, for its trace: from where it starts to where the next one does.
    const end = statements[i + 1]?.pos.offset ?? sql.length;
    const query = sql.slice(stmt.pos.offset, end).trim().replace(/;$/, '').trim();
    return execute(db, stmt, { ...options, query });
  });
}

/** For IF EXISTS statements, which may change nothing. */
function withChanged(db, action) {
  const before = db.tables.length + db.indexes.length;
  const result = action();
  return { ...result, changed: db.tables.length + db.indexes.length !== before };
}
