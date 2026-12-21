import { useEffect, useRef } from 'react';
import { SHORTCUTS } from '../shortcuts.js';

const GROUPS = [...new Set(SHORTCUTS.map((s) => s.group))];

/**
 * The keyboard cheat-sheet (FR-UI-5): every shortcut in web/src/shortcuts.js, by group.
 * A native modal <dialog>: Esc and the Close button shut it, focus returns where it was.
 *
 * @param {{ onClose: () => void }} props
 */
export default function ShortcutSheet({ onClose }) {
  const dialog = useRef(/** @type {HTMLDialogElement | null} */ (null));
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="open-dialog shortcut-sheet"
      aria-labelledby="shortcut-sheet-title"
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && dialog.current?.close()} // a click on the backdrop
    >
      <div className="open-head">
        <h2 id="shortcut-sheet-title">Keyboard shortcuts</h2>
        <button type="button" className="button" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
      <p className="open-hint">Single keys work when you’re not typing in the editor or a text field.</p>
      <div className="shortcut-groups">
        {GROUPS.map((group) => (
          <div key={group}>
            <h3 className="shortcut-group">{group}</h3>
            <dl className="shortcut-list">
              {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                <div key={s.id} className="shortcut-row">
                  <dt>
                    {s.keys.map((k, i) => (
                      <span key={i}>
                        {i > 0 && <span aria-hidden="true">+</span>}
                        <kbd>{k}</kbd>
                      </span>
                    ))}
                  </dt>
                  <dd>{s.label}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </dialog>
  );
}
