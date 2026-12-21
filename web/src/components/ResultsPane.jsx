import DataGrid from './DataGrid.jsx';
import Panel, { EmptyState } from './Panel.jsx';

/**
 * Messages from the last run, then either the SELECT result or the selected table.
 *
 * @param {object} props
 * @param {{ message?: string, columns?: { name: string, type?: string }[], rows?: unknown[][],
 *           stats?: { examined: number, returned: number, ms: number }, explain?: boolean }[] | null} props.results
 * @param {{ message: string, line?: number, col?: number, hint?: string, constraint?: string } | null} props.error
 * @param {import('../../../engine/types.js').Table | null} props.table
 * @param {Set<number>} props.highlight
 * @param {string | null} props.database
 */
export default function ResultsPane({ results, error, table, highlight, database }) {
  const selected = results?.findLast((r) => r.rows) ?? null; // the last SELECT in the run
  const messages = results?.filter((r) => r.message) ?? [];

  let title = 'Results';
  if (selected?.explain) title = 'Explain';
  else if (selected) title = 'Query result';
  else if (table) title = `Table · ${table.name}`;

  return (
    <Panel title={title} className="results">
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
      {!error && messages.length > 0 && (
        <div className="notice notice-ok" role="status">
          {messages.map((r, i) => (
            <p key={i}>{r.message}</p>
          ))}
        </div>
      )}
      {!error && selected?.explain && (
        <p className="stats" role="status">
          Plan only: nothing ran. Remove EXPLAIN to run it.
        </p>
      )}
      {!error && selected?.stats && (
        <p className="stats" role="status">
          <strong>{selected.stats.returned}</strong> row{selected.stats.returned === 1 ? '' : 's'} returned ·{' '}
          <strong>{selected.stats.examined}</strong> examined · {selected.stats.ms} ms
        </p>
      )}
      {!error && selected ? (
        <DataGrid columns={selected.columns} rows={selected.rows} emptyText="No rows matched." />
      ) : table ? (
        <DataGrid
          columns={table.columns}
          rows={table.rows.map((row) => table.columns.map((c) => row[c.name]))}
          highlight={highlight}
          emptyText={`${table.name} has no rows yet.`}
        />
      ) : (
        !error &&
        !results && (
          <EmptyState title={database ? 'Pick a table, or run a query' : 'Pick a database in the Explorer'}>
            Rows appear here. Writes you run are highlighted and saved to the file.
          </EmptyState>
        )
      )}
    </Panel>
  );
}
