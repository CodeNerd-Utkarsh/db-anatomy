import Panel, { EmptyState } from './Panel.jsx';

/** Left column: databases, their tables or collections, and lessons. Filled in from issue #6 on. */
export default function Sidebar() {
  return (
    <Panel title="Explorer" className="sidebar">
      <div className="sidebar-section">
        <h3 className="section-label">Relational</h3>
        <EmptyState title="No workbooks yet">Sample databases arrive with issue #5.</EmptyState>
      </div>
      <div className="sidebar-section">
        <h3 className="section-label">Document</h3>
        <EmptyState title="No collections yet" />
      </div>
      <div className="sidebar-section">
        <h3 className="section-label">Lessons</h3>
        <EmptyState title="Coming in M5" />
      </div>
    </Panel>
  );
}
