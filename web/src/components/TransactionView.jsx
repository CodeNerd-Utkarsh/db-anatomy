import { TXN_COMMANDS, undoText } from '../txn/undo.js';
import { EmptyState } from './Panel.jsx';

const KIND_LABEL = {
  begin: 'BEGIN',
  read: 'read',
  write: 'write',
  schema: 'schema',
  commit: 'COMMIT',
  rollback: 'ROLLBACK',
  error: 'error',
  refused: 'not run',
};

const STATUS = {
  active: 'Open: nothing is saved until it commits',
  aborted: 'Aborted: an error stopped it. Roll it back to end it',
  committed: 'Committed: its changes are in the file',
  'rolled back': 'Rolled back: the file was never touched',
};

/**
 * A transaction's story (FR-TXN-1, FR-TXN-4): every statement on a timeline with what it did,
 * and the undo log, newest first, the order a rollback walks it in.
 *
 * @param {object} props
 * @param {import('../../../engine/relational/transaction.js').TransactionView | null} props.transaction
 * @param {(sql: string) => void} [props.onRun]  run COMMIT or ROLLBACK
 * @param {boolean} [props.busy]
 * @param {'relational' | 'document' | null} [props.model]
 */
export default function TransactionView({
  transaction,
  onRun = () => {},
  busy = false,
  model = 'relational',
}) {
  const commands = TXN_COMMANDS[model ?? 'relational'];
  if (!transaction && model === 'document')
    return (
      <EmptyState title="No transaction yet">
        One document's write is atomic; a write over many documents is not. Run{' '}
        <code>session.startTransaction()</code> to make several writes all or nothing, then{' '}
        <code>session.commitTransaction()</code> or <code>session.abortTransaction()</code>.
      </EmptyState>
    );
  if (!transaction)
    return (
      <EmptyState title="No transaction yet">
        Run <code>BEGIN</code>, then some writes: they stay in memory until <code>COMMIT</code>, and{' '}
        <code>ROLLBACK</code> undoes them all. Every step shows up here.
      </EmptyState>
    );
  const open = transaction.status === 'active' || transaction.status === 'aborted';
  return (
    <div className="txn">
      <p className={`txn-status txn-status-${transaction.status.replace(' ', '-')}`} role="status">
        {STATUS[transaction.status]}
      </p>
      {open && (
        <div className="txn-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={busy || transaction.status === 'aborted'}
            onClick={() => onRun(commands.commit)}
          >
            Commit
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => onRun(commands.abort)}>
            {model === 'document' ? 'Abort' : 'Rollback'}
          </button>
        </div>
      )}

      <h3 className="section-label">Timeline</h3>
      <ol className="txn-timeline">
        {transaction.timeline.map((step) => (
          <li key={step.n} className={`txn-step txn-step-${step.kind}`}>
            <span className="txn-kind">{KIND_LABEL[step.kind]}</span>
            <code className="txn-sql">{step.sql}</code>
            <span className="txn-message">{step.message}</span>
          </li>
        ))}
      </ol>

      <h3 className="section-label">
        Undo log <span className="docs-count">({transaction.undo.length})</span>
      </h3>
      {transaction.undo.length === 0 ? (
        <p className="docs-count">No writes yet, so nothing to undo.</p>
      ) : (
        <ol className="txn-undo" reversed>
          {[...transaction.undo].reverse().map((entry, i) => (
            <li key={i}>
              <span className="txn-undo-step">step {entry.step}</span> {undoText(entry)}
            </li>
          ))}
        </ol>
      )}
      {open && (
        <p className="docs-count">
          A rollback walks this log from the top: newest change first. (Here the writes went to a working
          copy, so rolling back just drops it; the log shows what a database that writes in place would have
          to undo.)
        </p>
      )}
    </div>
  );
}
