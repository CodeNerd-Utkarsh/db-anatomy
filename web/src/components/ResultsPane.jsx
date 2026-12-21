import DataGrid from './DataGrid.jsx';
import Panel, { EmptyState } from './Panel.jsx';

/**
 * Messages from the last run, then the selected table.
 *
 * @param {object} props
 * @param {{ message?: string }[] | null} props.results
 * @param {{ message: string, line?: number, col?: number, hint?: string, constraint?: string } | null} props.error
 * @param {import('../../../engine/types.js').Table | null} props.table
 * @param {Set<number>} props.highlight
 * @param {string | null} props.database
 */
export default function ResultsPane({ results, error, table, highlight, database }) {
  return (
    <Panel title={table ? `Table · ${table.name}` : 'Results'} className="results">
      {error && (
        <div className="notice notice-error" role="alert">
          <p className="notice-title">
            {error.constraint && <span className="notice-tag">{error.constraint}</span>}
            {error.message}
            {error.line && (
              <span className="notice-pos">
                {' '}
                (line {error.line}, column {error.col})
              </span>
            )}
          </p>
          {error.hint && <p className="notice-hint">Hint: {error.hint}</p>}
        </div>
      )}
      {results && !error && (
        <div className="notice notice-ok" role="status">
          {results.map((r, i) => (
            <p key={i}>{r.message ?? 'Done'}</p>
          ))}
        </div>
      )}
      {table ? (
        <DataGrid table={table} highlight={highlight} />
      ) : (
        !error &&
        !results && (
          <EmptyState title={database ? 'Pick a table in the Explorer' : 'Pick a database in the Explorer'}>
            Its rows appear here. Writes you run are highlighted and saved to the file.
          </EmptyState>
        )
      )}
    </Panel>
  );
}
