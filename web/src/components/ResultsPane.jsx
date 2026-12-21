import Panel, { EmptyState } from './Panel.jsx';

/** Query results (the data grid comes in issue #23). */
export default function ResultsPane() {
  return (
    <Panel title="Results" className="results">
      <EmptyState title="Run a query to see results">
        Rows the engine returns appear here, with the rows it read and skipped.
      </EmptyState>
    </Panel>
  );
}
