import Panel from './Panel.jsx';

/** Where queries are typed. A plain textarea for now; highlighting and autocomplete come in issue #24. */
export default function EditorPane() {
  return (
    <Panel
      title="Query"
      className="editor"
      actions={
        <button type="button" className="button button-primary" disabled title="Engines arrive in M1">
          Run <kbd>⌘↵</kbd>
        </button>
      }
    >
      <textarea
        className="editor-input"
        aria-label="Query editor"
        spellCheck={false}
        placeholder={'SELECT title, year\nFROM books\nWHERE year > 2000;'}
      />
    </Panel>
  );
}
