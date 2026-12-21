import { usePersistentState } from '../hooks/usePersistentState.js';
import Splitter from './Splitter.jsx';

/**
 * The app layout (FR-UI-1):
 *
 *   ┌──────────────── top bar ────────────────┐
 *   │ sidebar ┃ editor              ┃ right   │
 *   │         ┃━━━━━━━━━━━━━━━━━━━━━┃ panel   │
 *   │         ┃ results             ┃         │
 *   └─────────────────────────────────────────┘
 *
 * ┃ and ━ are Splitters. Sizes are kept in state (and localStorage) and passed
 * to CSS as custom properties; shell.css does the actual layout with CSS grid.
 *
 * The areas are passed in as props ("slots"), so App decides what goes in each.
 *
 * @param {{ topBar: React.ReactNode, sidebar: React.ReactNode, editor: React.ReactNode,
 *           results: React.ReactNode, panel: React.ReactNode }} props
 */
export default function Shell({ topBar, sidebar, editor, results, panel }) {
  const [sidebarWidth, setSidebarWidth] = usePersistentState('layout.sidebar', 260);
  const [panelWidth, setPanelWidth] = usePersistentState('layout.rightPanel', 360);
  const [editorHeight, setEditorHeight] = usePersistentState('layout.editor', 240);

  // CSS custom properties read by shell.css. React's types don't list custom
  // properties, so we tell the type checker this object is fine as a style.
  const sizes = /** @type {React.CSSProperties} */ ({
    '--sidebar-width': `${sidebarWidth}px`,
    '--panel-width': `${panelWidth}px`,
    '--editor-height': `${editorHeight}px`,
  });

  return (
    <div className="shell" style={sizes}>
      {topBar}
      <main className="workspace">
        {sidebar}
        <Splitter
          orientation="vertical"
          label="Resize sidebar"
          value={sidebarWidth}
          min={180}
          max={420}
          onChange={setSidebarWidth}
        />
        <div className="center">
          {editor}
          <Splitter
            orientation="horizontal"
            label="Resize editor"
            value={editorHeight}
            min={120}
            max={600}
            onChange={setEditorHeight}
          />
          {results}
        </div>
        <Splitter
          orientation="vertical"
          label="Resize anatomy panel"
          value={panelWidth}
          min={260}
          max={640}
          reverse
          onChange={setPanelWidth}
        />
        {panel}
      </main>
    </div>
  );
}
