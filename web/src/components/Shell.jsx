import { usePersistentState } from '../hooks/usePersistentState.js';
import EditorPane from './EditorPane.jsx';
import ResultsPane from './ResultsPane.jsx';
import RightPanel from './RightPanel.jsx';
import Sidebar from './Sidebar.jsx';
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
 * @param {{ topBar: React.ReactNode }} props
 */
export default function Shell({ topBar }) {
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
      <div className="workspace">
        <Sidebar />
        <Splitter
          orientation="vertical"
          label="Resize sidebar"
          value={sidebarWidth}
          min={180}
          max={420}
          onChange={setSidebarWidth}
        />
        <div className="center">
          <EditorPane />
          <Splitter
            orientation="horizontal"
            label="Resize editor"
            value={editorHeight}
            min={120}
            max={600}
            onChange={setEditorHeight}
          />
          <ResultsPane />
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
        <RightPanel />
      </div>
    </div>
  );
}
