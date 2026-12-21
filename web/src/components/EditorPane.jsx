import Panel from './Panel.jsx';

/**
 * Where queries are typed. Plain textarea for now; highlighting and autocomplete come in issue #24.
 *
 * @param {object} props
 * @param {string} props.sql
 * @param {(sql: string) => void} props.onChange
 * @param {() => void} props.onRun
 * @param {boolean} props.canRun
 * @param {boolean} props.running
 * @param {string | null} props.database  the database queries run against
 */
export default function EditorPane({ sql, onChange, onRun, canRun, running, database }) {
  function onKeyDown(event) {
    // Cmd+Enter (Mac) or Ctrl+Enter runs the query (FR-UI-2).
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (canRun) onRun();
    }
  }

  return (
    <Panel
      title={database ? `Query · ${database}` : 'Query'}
      className="editor"
      actions={
        <button
          type="button"
          className="button button-primary"
          disabled={!canRun}
          onClick={onRun}
          title={database ? 'Run (⌘↵ or Ctrl+Enter)' : 'Pick a database first'}
        >
          {running ? 'Running…' : 'Run'} <kbd>⌘↵</kbd>
        </button>
      }
    >
      <textarea
        className="editor-input"
        aria-label="Query editor"
        spellCheck={false}
        value={sql}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={database ? 'Write SQL here…' : 'Pick a database in the Explorer to start.'}
      />
    </Panel>
  );
}
