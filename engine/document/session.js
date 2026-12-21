// Atomicity in the document engine (FR-TXN-3), and a simulated multi-document transaction.
//
// Without a transaction, MongoDB's rules apply: one document's write is atomic (all its update
// operators apply, or none), but a write over many documents is not. If the 3rd of 10 documents
// fails, the first 2 stay changed. Inside session.startTransaction() … commitTransaction(),
// writes go to a working copy and reach the files only on commit; an error aborts the whole
// transaction, and those first 2 documents are dropped with it.
//
// As in MongoDB, an aborted transaction can't commit: end it with session.abortTransaction().
// The timeline and undo log have the same shape as the relational engine's (transaction.js).

/** @import { DocumentDatabase } from '../types.js' */
import { DocError } from './errors.js';
import { runOne } from './execute.js';
import { parse } from './parser.js';

/** @typedef {import('../relational/transaction.js').TransactionView} TransactionView */
/**
 * @typedef {{ working: DocumentDatabase, timeline: import('../relational/transaction.js').TimelineEntry[],
 *             undo: any[], aborted: string | null }} DocTransaction
 * @typedef {{ txn: DocTransaction | null }} DocSession
 */

/** @returns {DocSession} */
export const createDocSession = () => ({ txn: null });

const READS = new Set(['find', 'findOne', 'countDocuments', 'aggregate']);
const WRITES = new Set(['insertOne', 'insertMany', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany']);

/** @param {DocTransaction} txn @param {TransactionView['status']} [status] @returns {TransactionView} */
function viewOf(txn, status) {
  return {
    status: status ?? (txn.aborted ? 'aborted' : 'active'),
    timeline: txn.timeline,
    undo: txn.undo,
    aborted: txn.aborted,
  };
}

function record(txn, entry) {
  txn.timeline.push({ n: txn.timeline.length + 1, ...entry });
  return txn.timeline.length;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Run one request's document queries, session-aware.
 *
 * @param {DocumentDatabase} db  as on disk; changed in place by writes outside a transaction
 * @param {DocSession} session  changed in place
 * @param {string} text
 * @param {{ trace?: boolean, traceLimit?: number, index?: boolean }} [options]
 * @returns {{ results: any[], save: DocumentDatabase | null, transaction: TransactionView | null }}
 * @throws {Error & { save?: DocumentDatabase | null, transaction?: TransactionView | null }}
 *   save: what must still be written (writes outside a transaction are never undone, as in MongoDB)
 */
export function runDocuments(db, session, text, options = {}) {
  let base = db;
  let dirty = false;
  /** @type {TransactionView | null} */
  let ended = null;
  const results = [];

  const fail = (error) => {
    error.save = dirty ? base : null;
    error.transaction = session.txn ? viewOf(session.txn) : ended;
    if (error instanceof DocError) error.results = results;
    return error;
  };

  let operations;
  try {
    operations = parse(text);
  } catch (error) {
    throw fail(error);
  }

  for (const operation of operations) {
    const txn = session.txn;
    const { op, source, pos } = operation;

    if (op === 'startTransaction') {
      if (txn)
        throw fail(
          new DocError('Transaction already in progress on this session', {
            code: 'transaction',
            pos,
            hint: 'End it with session.commitTransaction() or session.abortTransaction()',
          }),
        );
      session.txn = { working: structuredClone(base), timeline: [], undo: [], aborted: null };
      record(session.txn, {
        sql: source,
        kind: 'begin',
        message: 'Transaction started: writes stay in memory until commitTransaction()',
        changes: 0,
      });
      ended = null;
      results.push({
        message: 'Transaction started: writes now wait for commitTransaction()',
        changed: false,
      });
      continue;
    }

    if (op === 'commitTransaction' || op === 'abortTransaction') {
      if (!txn)
        throw fail(
          new DocError('There is no transaction in progress on this session', {
            code: 'transaction',
            pos,
            hint: 'Start one with session.startTransaction()',
          }),
        );
      const writes = txn.undo.length;
      if (op === 'commitTransaction' && txn.aborted) {
        record(txn, {
          sql: source,
          kind: 'refused',
          message: 'Not committed: the transaction is aborted',
          changes: 0,
        });
        throw fail(
          new DocError('The transaction was aborted by an error, so it cannot commit', {
            code: 'aborted',
            pos,
            hint: 'End it with session.abortTransaction(): none of its writes are kept',
          }),
        );
      }
      let message;
      if (op === 'abortTransaction') {
        message = `Aborted: ${plural(writes, 'change')} dropped, the files are untouched`;
      } else {
        message = `Committed: ${plural(writes, 'change')} written to the files together`;
        base = structuredClone(txn.working);
        dirty = dirty || writes > 0;
      }
      const committed = op === 'commitTransaction';
      record(txn, { sql: source, kind: committed ? 'commit' : 'rollback', message, changes: writes });
      ended = viewOf(txn, committed ? 'committed' : 'rolled back');
      session.txn = null;
      results.push({ message, changed: committed && writes > 0 });
      continue;
    }

    if (txn?.aborted) {
      record(txn, {
        sql: source,
        kind: 'refused',
        message: 'Not run: the transaction is aborted',
        changes: 0,
      });
      throw fail(
        new DocError('Transaction has been aborted, so this operation was not run', {
          code: 'aborted',
          pos,
          hint: 'End it with session.abortTransaction()',
        }),
      );
    }

    const target = txn ? txn.working : base;
    try {
      const result = runOne(target, operation, options);
      if (txn) {
        const kind = READS.has(op) ? 'read' : WRITES.has(op) ? 'write' : 'schema';
        const changes = result.changes ?? [];
        const n = record(txn, {
          sql: source,
          kind,
          message: result.message ?? `${result.documents?.length ?? result.count ?? 0} document(s) read`,
          changes: changes.length,
        });
        if (kind === 'schema') txn.undo.push({ step: n, kind: 'schema', sql: source });
        for (const c of changes)
          txn.undo.push({
            step: n,
            kind: c.kind,
            collection: c.collection,
            before: c.before,
            after: c.after,
          });
        result.inTransaction = true;
        result.changed = false;
      } else if (result.changed) {
        dirty = true;
      }
      results.push(result);
    } catch (error) {
      const done = error instanceof DocError ? (error.completed?.length ?? 0) : 0;
      if (txn) {
        txn.aborted = error.message;
        record(txn, {
          sql: source,
          kind: 'error',
          message:
            done > 0
              ? `${error.message}. ${plural(done, 'document')} had already changed, but the abort drops them too`
              : error.message,
          changes: 0,
        });
        if (error instanceof DocError) error.completed = []; // nothing is kept inside a transaction
      } else if (done > 0) {
        dirty = true; // MongoDB keeps the documents written before the error
      }
      throw fail(error);
    }
  }

  return { results, save: dirty ? base : null, transaction: session.txn ? viewOf(session.txn) : ended };
}

/** @param {DocSession} session */
export const docTransactionOf = (session) => (session.txn ? viewOf(session.txn) : null);
