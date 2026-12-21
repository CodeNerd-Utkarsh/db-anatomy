// Transactions (FR-TXN-1, FR-TXN-2, FR-TXN-4): BEGIN / COMMIT / ROLLBACK for the relational engine.
//
// Outside a transaction every statement is its own ("autocommit"), as before. After BEGIN,
// statements run on a working copy held in a session; nothing reaches the workbook until
// COMMIT. Each write also records how to undo it (the undo log), and every statement goes on a
// timeline. A failing statement marks the transaction aborted: later statements are refused
// until ROLLBACK (or COMMIT, which then rolls back, as in PostgreSQL).
//
// A session outlives one request: BEGIN in one run, UPDATE in the next, COMMIT in a third.

/** @import { RelationalDatabase } from '../types.js' */
import { SqlError } from './errors.js';
import { execute } from './execute.js';
import { parse } from './parser.js';

/**
 * @typedef {'begin' | 'read' | 'write' | 'schema' | 'commit' | 'rollback' | 'error' | 'refused'} StepKind
 * @typedef {{ n: number, sql: string, kind: StepKind, message: string, changes: number }} TimelineEntry
 * @typedef {{ step: number, kind: 'insert' | 'update' | 'delete', table: string,
 *             before: Record<string, any> | null, after: Record<string, any> | null }
 *   | { step: number, kind: 'schema', sql: string }} UndoEntry
 *   The undo log: what each write changed, so it could be reversed (newest last).
 * @typedef {{ working: RelationalDatabase, timeline: TimelineEntry[], undo: UndoEntry[], aborted: string | null }} Transaction
 * @typedef {{ txn: Transaction | null }} Session  one per database
 * @typedef {{ status: 'active' | 'aborted' | 'committed' | 'rolled back', timeline: TimelineEntry[],
 *             undo: UndoEntry[], aborted: string | null }} TransactionView
 */

/** @returns {Session} */
export const createSession = () => ({ txn: null });

/** @param {Transaction} txn @param {TransactionView['status']} [status] @returns {TransactionView} */
function viewOf(txn, status) {
  return {
    status: status ?? (txn.aborted ? 'aborted' : 'active'),
    timeline: txn.timeline,
    undo: txn.undo,
    aborted: txn.aborted,
  };
}

const READS = new Set(['select', 'explain']);
const WRITES = new Set(['insert', 'update', 'delete']);

/** @param {Transaction} txn @param {Omit<TimelineEntry, 'n'>} entry */
function record(txn, entry) {
  const step = { n: txn.timeline.length + 1, ...entry };
  txn.timeline.push(step);
  return step.n;
}

/**
 * Run one request's SQL, transaction-aware.
 *
 * @param {RelationalDatabase} db  the database as it is on disk (changed in place by autocommit writes)
 * @param {Session} session  changed in place: a transaction may begin or end here
 * @param {string} sql
 * @param {import('./execute.js').Options} [options]
 * @returns {{ results: any[], save: RelationalDatabase | null, transaction: TransactionView | null }}
 *   save: what to write to the workbook (null: nothing to save);
 *   transaction: the open transaction, or the one this run ended
 * @throws {Error & { save?: RelationalDatabase | null, transaction?: TransactionView | null }}
 *   an error still says what must be saved (a transaction committed earlier in the same run)
 */
export function runSql(db, session, sql, options = {}) {
  let base = db; // the database outside any transaction
  let dirty = false; // base has changes that are not on disk yet
  /** @type {RelationalDatabase | null} */
  let durable = null; // committed in this run: saved even if a later statement fails
  /** @type {TransactionView | null} */
  let ended = null;

  const fail = (error) => {
    error.save = durable;
    error.transaction = session.txn ? viewOf(session.txn) : ended;
    return error;
  };

  let statements;
  try {
    statements = parse(sql);
  } catch (error) {
    // Any error inside a transaction aborts it, a typo included (as in PostgreSQL).
    if (session.txn && !session.txn.aborted) {
      session.txn.aborted = error.reason ?? error.message;
      record(session.txn, { sql: sql.trim(), kind: 'error', message: session.txn.aborted, changes: 0 });
    }
    throw fail(error);
  }

  const results = [];
  for (const [i, stmt] of statements.entries()) {
    const end = statements[i + 1]?.pos.offset ?? sql.length;
    const text = sql.slice(stmt.pos.offset, end).trim().replace(/;$/, '').trim();
    const txn = session.txn;

    if (stmt.type === 'begin') {
      if (txn)
        throw fail(
          new SqlError('A transaction is already open: COMMIT or ROLLBACK it first', {
            code: 'transaction',
            pos: stmt.pos,
          }),
        );
      if (dirty) durable = base; // autocommit writes before BEGIN are done
      session.txn = { working: structuredClone(base), timeline: [], undo: [], aborted: null };
      record(session.txn, {
        sql: text,
        kind: 'begin',
        message: 'Transaction started: writes stay in memory until COMMIT',
        changes: 0,
      });
      ended = null;
      results.push({ message: 'BEGIN: writes now stay in memory until COMMIT', changed: false });
      continue;
    }

    if (stmt.type === 'commit' || stmt.type === 'rollback') {
      const word = stmt.type.toUpperCase();
      if (!txn) {
        results.push({ message: `No transaction is open, so ${word} does nothing`, changed: false });
        continue;
      }
      const writes = txn.undo.length;
      const rollingBack = stmt.type === 'rollback' || txn.aborted !== null;
      let message;
      if (rollingBack) {
        message =
          stmt.type === 'commit'
            ? `The transaction was aborted, so COMMIT rolled it back: none of its ${writes} change${writes === 1 ? '' : 's'} reached the file`
            : `Rolled back: ${writes} change${writes === 1 ? '' : 's'} undone, the file is untouched`;
      } else {
        message = `Committed: ${writes} change${writes === 1 ? '' : 's'} written to the file`;
        base = structuredClone(txn.working);
        durable = txn.working;
        dirty = true;
      }
      record(txn, { sql: text, kind: rollingBack ? 'rollback' : 'commit', message, changes: writes });
      ended = viewOf(txn, rollingBack ? 'rolled back' : 'committed');
      session.txn = null;
      results.push({ message, changed: !rollingBack && writes > 0 });
      continue;
    }

    if (txn?.aborted) {
      record(txn, { sql: text, kind: 'refused', message: 'Not run: the transaction is aborted', changes: 0 });
      throw fail(
        new SqlError('The transaction is aborted by an earlier error, so this statement was not run', {
          code: 'aborted',
          pos: stmt.pos,
          hint: 'End it with ROLLBACK. COMMIT works too, but rolls back.',
        }),
      );
    }

    try {
      const result = /** @type {any} */ (
        execute(txn ? txn.working : base, stmt, { ...options, query: text })
      );
      if (txn) {
        const kind = READS.has(stmt.type) ? 'read' : WRITES.has(stmt.type) ? 'write' : 'schema';
        const changes = result.changes ?? [];
        const n = record(txn, {
          sql: text,
          kind,
          message: result.message ?? `${result.rows?.length ?? 0} row(s) read`,
          changes: changes.length,
        });
        if (kind === 'schema' && result.changed) txn.undo.push({ step: n, kind: 'schema', sql: text });
        for (const c of changes)
          txn.undo.push({ step: n, kind: c.kind, table: c.table, before: c.before, after: c.after });
        result.inTransaction = true; // written to the working copy, not the file
        result.changed = false;
      } else if (result.changed) {
        dirty = true;
      }
      results.push(result);
    } catch (error) {
      if (txn) {
        txn.aborted = error.message;
        record(txn, { sql: text, kind: 'error', message: error.message, changes: 0 });
      }
      throw fail(error);
    }
  }

  return {
    results,
    save: dirty ? base : null,
    transaction: session.txn ? viewOf(session.txn) : ended,
  };
}

/** The open transaction of a session, for the UI. @param {Session} session */
export const transactionOf = (session) => (session.txn ? viewOf(session.txn) : null);
