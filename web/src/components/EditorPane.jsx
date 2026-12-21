import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { complete } from '../editor/complete.js';
import { highlight } from '../editor/highlight.js';
import Panel from './Panel.jsx';

/**
 * Where queries are typed (FR-UI-2): SQL or MongoDB-style, with highlighting, autocomplete
 * from the open database's tables, columns and field paths, Cmd/Ctrl+Enter to run, and the
 * queries run on this database before (history).
 *
 * How the highlighting works, without an editor library: the textarea's own text is made
 * transparent, and a <pre> with the same font, padding and wrapping sits behind it, showing
 * the same text in colour. The textarea still does all the typing, selecting and undo.
 *
 * @param {object} props
 * @param {string} props.sql  the query text
 * @param {(sql: string) => void} props.onChange
 * @param {() => void} props.onRun
 * @param {boolean} props.canRun
 * @param {boolean} props.running
 * @param {string | null} props.database  the database queries run against
 * @param {'relational' | 'document' | null} [props.model]  SQL or MongoDB-style queries
 * @param {import('../editor/complete.js').SqlSchema | import('../editor/complete.js').DocSchema | null} [props.schema]
 * @param {string[]} [props.history]  earlier queries on this database, newest first
 */
export default function EditorPane({
  sql,
  onChange,
  onRun,
  canRun,
  running,
  database,
  model = null,
  schema = null,
  history = [],
}) {
  const inputRef = useRef(/** @type {HTMLTextAreaElement | null} */ (null));
  const layerRef = useRef(/** @type {HTMLPreElement | null} */ (null));
  const anchorRef = useRef(/** @type {HTMLSpanElement | null} */ (null));
  const [completion, setCompletion] = useState(
    /** @type {import('../editor/complete.js').Completion | null} */ (null),
  );
  const [active, setActive] = useState(0);
  const [popupAt, setPopupAt] = useState({ top: 0, left: 0 });
  const [historyOpen, setHistoryOpen] = useState(false);
  const language = model ?? 'relational';

  const pieces = useMemo(() => highlight(sql, language), [sql, language]);

  function suggest(text, cursor, explicit = false) {
    if (!model) return setCompletion(null);
    setCompletion(complete(text, cursor, model, schema, { explicit }));
    setActive(0);
  }

  function accept(item) {
    const { from, to } = completion;
    const next = sql.slice(0, from) + item.insert + sql.slice(to);
    onChange(next);
    setCompletion(null);
    const caret = from + item.insert.length;
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(caret, caret));
  }

  function onInput(event) {
    const { value, selectionStart } = event.target;
    onChange(value);
    // Suggest while typing; deleting only updates a list that is already open.
    const typing = event.nativeEvent.inputType?.startsWith('insert');
    if (typing || completion) suggest(value, selectionStart);
  }

  function onKeyDown(event) {
    // Cmd+Enter (Mac) or Ctrl+Enter runs the query.
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      setCompletion(null);
      if (canRun) onRun();
      return;
    }
    // Ctrl+Space asks for suggestions even before typing anything.
    if (event.key === ' ' && event.ctrlKey) {
      event.preventDefault();
      suggest(sql, event.currentTarget.selectionStart, true);
      return;
    }
    if (!completion) return;
    const count = completion.items.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => (i + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      accept(completion.items[active]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setCompletion(null);
    } else if (
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      setCompletion(null);
    }
  }

  // Keep the coloured layer scrolled exactly like the textarea.
  function onScroll(event) {
    if (!layerRef.current) return;
    layerRef.current.scrollTop = event.target.scrollTop;
    layerRef.current.scrollLeft = event.target.scrollLeft;
    setCompletion(null);
  }

  // Place the suggestion list under the start of the word being completed (an invisible
  // marker in the coloured layer sits exactly there).
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const layer = layerRef.current;
    if (!completion || !anchor || !layer) return;
    const lineHeight = parseFloat(getComputedStyle(layer).lineHeight) || 20;
    setPopupAt({
      top: anchor.offsetTop - layer.scrollTop + lineHeight,
      left: anchor.offsetLeft - layer.scrollLeft,
    });
  }, [completion]);

  // Keep the highlighted suggestion visible while moving through a long list.
  useLayoutEffect(() => {
    document.getElementById(`suggestion-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const title = database ? `${model === 'document' ? 'Document query' : 'SQL'} · ${database}` : 'Query';

  return (
    <Panel
      title={title}
      className="editor"
      actions={
        <>
          <div className="history">
            <button
              type="button"
              className="button"
              aria-expanded={historyOpen}
              aria-controls="query-history"
              disabled={history.length === 0}
              onClick={() => setHistoryOpen(!historyOpen)}
              title={history.length ? 'Queries run on this database' : 'No queries run on this database yet'}
            >
              History
            </button>
            {historyOpen && history.length > 0 && (
              <ul
                id="query-history"
                className="history-list"
                onKeyDown={(e) => e.key === 'Escape' && setHistoryOpen(false)}
              >
                {history.map((q, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      className="history-item"
                      onClick={() => {
                        onChange(q);
                        setHistoryOpen(false);
                        inputRef.current?.focus();
                      }}
                    >
                      {q}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            className="button button-primary"
            disabled={!canRun}
            onClick={onRun}
            title={database ? 'Run (⌘↵ or Ctrl+Enter)' : 'Pick a database first'}
          >
            {running ? 'Running…' : 'Run'} <kbd>⌘↵</kbd>
          </button>
        </>
      }
    >
      <div className="editor-surface">
        <pre className="editor-layer" ref={layerRef} aria-hidden="true">
          {renderPieces(pieces, completion?.from ?? -1, anchorRef)}
          {'\n'}
        </pre>
        <textarea
          ref={inputRef}
          className="editor-input"
          aria-label="Query editor"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={Boolean(completion)}
          aria-controls="editor-suggestions"
          aria-activedescendant={completion ? `suggestion-${active}` : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          value={sql}
          onChange={onInput}
          onKeyDown={onKeyDown}
          onScroll={onScroll}
          onBlur={() => setCompletion(null)}
          onClick={() => setCompletion(null)}
          placeholder={
            !database
              ? 'Pick a database in the Explorer to start.'
              : model === 'document'
                ? 'e.g. db.books.find({ year: { $gt: 2000 } }).sort({ year: -1 })   ·   Ctrl+Space for suggestions'
                : 'e.g. SELECT title FROM books WHERE year > 2000 ORDER BY year DESC   ·   Ctrl+Space for suggestions'
          }
        />
        {completion && (
          <ul
            id="editor-suggestions"
            className="suggest"
            role="listbox"
            aria-label="Suggestions"
            style={popupAt}
          >
            {completion.items.map((item, i) => (
              <li
                key={`${item.kind}:${item.label}`}
                id={`suggestion-${i}`}
                role="option"
                aria-selected={i === active}
                className="suggest-item"
                // mousedown, not click: keep the focus in the textarea
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(item);
                }}
              >
                <span className={`suggest-kind suggest-${item.kind}`}>{item.kind}</span>
                <span className="suggest-label">{item.label}</span>
                {item.detail && <span className="suggest-detail">{item.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

/** The coloured pieces, with an empty marker span at `at` (where the suggestion list goes). */
function renderPieces(pieces, at, anchorRef) {
  const out = [];
  for (const [i, p] of pieces.entries()) {
    const cls = p.type === 'plain' ? undefined : `tok tok-${p.type}`;
    if (at >= p.start && at < p.start + p.text.length) {
      const cut = at - p.start;
      if (cut > 0)
        out.push(
          <span key={`${i}a`} className={cls}>
            {p.text.slice(0, cut)}
          </span>,
        );
      out.push(<span key="anchor" ref={anchorRef} />);
      out.push(
        <span key={`${i}b`} className={cls}>
          {p.text.slice(cut)}
        </span>,
      );
    } else {
      out.push(
        <span key={i} className={cls}>
          {p.text}
        </span>,
      );
    }
  }
  if (at >= 0 && at >= (pieces.at(-1)?.start ?? 0) + (pieces.at(-1)?.text.length ?? 0)) {
    out.push(<span key="anchor" ref={anchorRef} />);
  }
  return out;
}
