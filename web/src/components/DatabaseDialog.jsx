import { useEffect, useRef, useState } from 'react';
import { createDatabase, deleteDatabase, renameDatabase, resetDatabase } from '../api.js';

const where = (model, name) =>
  model === 'relational' ? `data/relational/${name}.xlsx` : `data/document/${name}/`;
const label = (model, name) => (model === 'relational' ? `${name}.xlsx` : `${name}/`);

/**
 * Create, rename, delete or reset a database (FR-STO-2, FR-STO-6). Delete and reset ask first:
 * neither can be undone. A native modal <dialog>, like Open file.
 *
 * @param {object} props
 * @param {'create' | 'rename' | 'delete' | 'reset'} props.action
 * @param {{ model: 'relational' | 'document', name: string } | null} [props.database]  the one acted on
 * @param {(result: { databases: any[], select: { model: 'relational' | 'document', name: string } | null }) => void} props.onDone
 * @param {() => void} props.onClose
 */
export default function DatabaseDialog({ action, database = null, onDone, onClose }) {
  const dialog = useRef(/** @type {HTMLDialogElement | null} */ (null));
  const [model, setModel] = useState(database?.model ?? 'relational');
  const [name, setName] = useState(action === 'rename' ? (database?.name ?? '') : '');
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const title = {
    create: 'New database',
    rename: `Rename ${database && label(database.model, database.name)}`,
    delete: `Delete ${database && label(database.model, database.name)}?`,
    reset: `Reset ${database?.name} to its sample?`,
  }[action];

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (action === 'create') {
        const { databases } = await createDatabase(model, name.trim());
        onDone({ databases, select: { model, name: name.trim() } });
      } else if (action === 'rename' && database) {
        const { databases } = await renameDatabase(database.model, database.name, name.trim());
        onDone({ databases, select: { model: database.model, name: name.trim() } });
      } else if (action === 'delete' && database) {
        const { databases } = await deleteDatabase(database.model, database.name);
        onDone({ databases, select: null });
      } else if (action === 'reset' && database) {
        const { databases } = await resetDatabase(database.name);
        onDone({ databases, select: database });
      }
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const named = action === 'create' || action === 'rename';
  const danger = action === 'delete' || action === 'reset';

  return (
    <dialog
      ref={dialog}
      className="open-dialog database-dialog"
      aria-labelledby="database-title"
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <div className="open-head">
          <h2 id="database-title">{title}</h2>
        </div>
        <div className="database-body">
          {action === 'create' && (
            <fieldset className="database-kind">
              <legend>Kind</legend>
              <label>
                <input
                  type="radio"
                  name="model"
                  checked={model === 'relational'}
                  onChange={() => setModel('relational')}
                />{' '}
                Relational: an Excel workbook, one sheet per table
              </label>
              <label>
                <input
                  type="radio"
                  name="model"
                  checked={model === 'document'}
                  onChange={() => setModel('document')}
                />{' '}
                Document: a folder, one JSON file per collection
              </label>
            </fieldset>
          )}
          {named && (
            <label className="database-name">
              Name
              <input
                className="open-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,63}"
                title="Letters, digits, _ or -, starting with a letter or digit"
                required
                autoFocus
                spellCheck={false}
              />
            </label>
          )}
          {named && name.trim() && <p className="open-hint">Saved as {where(model, name.trim())}</p>}
          {action === 'delete' && database && (
            <p>
              This deletes <code>{where(database.model, database.name)}</code> and everything in it. It can’t
              be undone.
            </p>
          )}
          {action === 'reset' && database && (
            <p>
              This puts back the bundled sample, both <code>{where('relational', database.name)}</code> and{' '}
              <code>{where('document', database.name)}</code>. Any changes you made to them are lost.
            </p>
          )}
          {error && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="database-actions">
          <button type="button" className="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            type="submit"
            className={`button ${danger ? 'button-danger' : 'button-primary'}`}
            disabled={busy || (named && !name.trim())}
            autoFocus={!named}
          >
            {{ create: 'Create', rename: 'Rename', delete: 'Delete', reset: 'Reset' }[action]}
          </button>
        </div>
      </form>
    </dialog>
  );
}
