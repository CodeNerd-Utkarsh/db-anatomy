import { useEffect, useRef, useState } from 'react';
import { browseFiles, openFile } from '../api.js';

/**
 * "Open file…" (FR-STO-7). A browser page can't learn where a picked file lives, so the local
 * server lists folders and this dialog walks them. Pick an .xlsx workbook, or open the folder
 * you are in as a document database (one .json file per collection).
 *
 * @param {object} props
 * @param {(result: { opened: { model: 'relational' | 'document', name: string, path: string }, databases: any[] }) => void} props.onOpen
 * @param {() => void} props.onClose
 */
export default function OpenFileDialog({ onOpen, onClose }) {
  const dialog = useRef(/** @type {HTMLDialogElement | null} */ (null));
  const [path, setPath] = useState(/** @type {string | null} */ (null)); // null: the home folder
  const [listing, setListing] = useState(/** @type {any} */ (null));
  const [typed, setTyped] = useState('');
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let live = true;
    browseFiles(path ?? undefined)
      .then((found) => {
        if (!live) return;
        setListing(found);
        setTyped(found.path);
        setError(null);
      })
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [path]);

  async function open(target) {
    setBusy(true);
    setError(null);
    try {
      onOpen(await openFile(target));
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const close = () => dialog.current?.close(); // fires onClose, as Esc does

  return (
    <dialog ref={dialog} className="open-dialog" aria-labelledby="open-title" onClose={onClose}>
      <header className="open-head">
        <h2 id="open-title">Open your own file</h2>
        <button type="button" className="button" onClick={close} aria-label="Close">
          ✕
        </button>
      </header>
      <p className="open-hint">
        An <strong>Excel workbook</strong> becomes a relational database: each sheet is a table. A{' '}
        <strong>folder of .json files</strong> becomes a document database: each file is a collection. Every
        write is saved back to the same files.
      </p>

      <form
        className="open-path"
        onSubmit={(e) => {
          e.preventDefault();
          setPath(typed.trim() || null);
        }}
      >
        <button
          type="button"
          className="button"
          disabled={!listing?.parent}
          onClick={() => setPath(listing.parent)}
          aria-label="Up one folder"
          title="Up one folder"
        >
          ↑
        </button>
        <input
          className="open-input"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-label="Folder"
          spellCheck={false}
        />
        <button type="submit" className="button">
          Go
        </button>
        <button type="button" className="button" onClick={() => setPath(listing?.home ?? null)}>
          Home
        </button>
      </form>

      {error && (
        <p className="notice notice-error open-error" role="alert">
          {error}
        </p>
      )}

      <ul className="open-list" aria-label={listing ? `Contents of ${listing.path}` : 'Loading'}>
        {listing?.entries.length === 0 && <li className="open-empty">No folders or .xlsx workbooks here.</li>}
        {listing?.entries.map((entry) => (
          <li key={entry.path}>
            {entry.kind === 'folder' ? (
              <button type="button" className="open-entry" onClick={() => setPath(entry.path)}>
                <span className="open-icon open-icon-folder" aria-hidden="true">
                  ▸
                </span>
                {entry.name}
              </button>
            ) : (
              <button
                type="button"
                className="open-entry open-workbook"
                disabled={busy}
                onClick={() => open(entry.path)}
              >
                <span className="open-icon open-icon-workbook" aria-hidden="true">
                  ▦
                </span>
                {entry.name}
                <span className="open-action">Open workbook</span>
              </button>
            )}
          </li>
        ))}
      </ul>

      <footer className="open-foot">
        <span className="docs-count">
          {listing
            ? listing.jsonFiles > 0
              ? `${listing.jsonFiles} JSON file${listing.jsonFiles === 1 ? '' : 's'} in this folder`
              : 'No JSON files in this folder'
            : 'Loading…'}
        </span>
        <button
          type="button"
          className="button button-primary"
          disabled={!listing || busy || listing.jsonFiles === 0}
          onClick={() => open(listing.path)}
        >
          Open this folder as a document database
        </button>
      </footer>
    </dialog>
  );
}
