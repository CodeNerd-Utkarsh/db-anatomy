import { useState } from 'react';
import DataGrid from './DataGrid.jsx';
import DocumentView from './DocumentView.jsx';
import SchemaDiagram from './SchemaDiagram.jsx';
import Panel, { EmptyState } from './Panel.jsx';

/**
 * Messages from the last run, then the query result or the selected table / collection.
 *
 * @param {object} props
 * @param {any[] | null} props.results  results of the last run, one per statement
 * @param {{ message: string, line?: number, col?: number, hint?: string, constraint?: string, completed?: any[] } | null} props.error
 * @param {{ kind: 'table', table: import('../../../engine/types.js').Table, highlight: Set<number> }
 *   | { kind: 'collection', name: string, documents: Record<string, any>[], highlight: Set<unknown> }
 *   | { kind: 'diagram', model: 'relational' | 'document', db: any, name: string } | null} props.view
 * @param {(name: string) => void} [props.onOpenItem]  open a table or collection (from the diagram)
 * @param {{ kind: 'table', name: string, table: import('../../../engine/types.js').Table, marks: Map<number, string>, focus: number | null }
 *   | { kind: 'collection', name: string, documents: Record<string, any>[], marks: Map<unknown, string>, focus: unknown } | null} [props.source]
 *   the table or collection the step player is reading, with each row's state so far
 * @param {string | null} props.database
 */
export default function ResultsPane({
  results,
  error,
  view,
  source = null,
  database,
  onOpenItem = () => {},
}) {
  // While the step player runs, show where it is reading (switchable back to the result).
  const [showResult, setShowResult] = useState(false);
  const watching = Boolean(source) && !showResult && !error;
  // The last statement that returned rows, documents or a plan is the one shown.
  const shown = results?.findLast((r) => r.rows || r.documents || r.explain) ?? null;
  const messages = results?.filter((r) => r.message || r.count !== undefined) ?? [];

  let title = 'Results';
  if (watching) title = `Step player · ${source.name}`;
  else if (shown?.explain) title = 'Explain';
  else if (shown) title = 'Query result';
  else if (view?.kind === 'table') title = `Table · ${view.table.name}`;
  else if (view?.kind === 'collection') title = `Collection · ${view.name}`;
  else if (view?.kind === 'diagram') title = `Diagram · ${view.name}`;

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
          {error.completed?.length > 0 && (
            <p className="notice-hint">
              {error.completed.length} document write{error.completed.length === 1 ? ' was' : 's were'} done
              before the error and kept: MongoDB doesn't undo the earlier documents of a multi-document write.
            </p>
          )}
        </div>
      )}
      {!error && messages.length > 0 && (
        <div className="notice notice-ok" role="status">
          {messages.map((r, i) => (
            <p key={i}>{r.message ?? `Count: ${r.count}`}</p>
          ))}
        </div>
      )}
      {!error && shown?.explain && (
        <p className="stats" role="status">
          {shown.stats ? <Stats stats={shown.stats} /> : 'Plan only: nothing ran.'} The plan is in the Plan
          tab.
        </p>
      )}
      {!error && shown?.stats && !shown.explain && (
        <p className="stats" role="status">
          <Stats stats={shown.stats} />
        </p>
      )}
      {source && !error && (
        <div className="source-bar">
          <div className="segmented" role="tablist" aria-label="Show">
            <button
              type="button"
              role="tab"
              className="segment"
              aria-selected={watching}
              onClick={() => setShowResult(false)}
            >
              Source: {source.name}
            </button>
            <button
              type="button"
              role="tab"
              className="segment"
              aria-selected={!watching}
              onClick={() => setShowResult(true)}
            >
              Result
            </button>
          </div>
          <span className="docs-count">
            Rows the step player has reached are coloured: see the legend in Trace.
          </span>
        </div>
      )}
      {watching && source.kind === 'table' && (
        <DataGrid
          key={`source-${source.name}`}
          columns={source.table.columns}
          rows={source.table.rows.map((row) => source.table.columns.map((c) => row[c.name]))}
          marks={source.marks}
          focus={source.focus}
          label={`Source table ${source.name}`}
        />
      )}
      {watching && source.kind === 'collection' && (
        <DocumentView
          key={`source-${source.name}`}
          documents={source.documents}
          label={source.name}
          marks={source.marks}
          focus={source.focus}
        />
      )}
      {!watching && !error && shown?.rows && (
        <DataGrid
          key="result"
          columns={shown.columns}
          rows={shown.rows}
          emptyText="No rows matched."
          label="Query result"
        />
      )}
      {!watching && !error && shown?.documents && (
        <DocumentView key="result" documents={shown.documents} label="Query result" />
      )}
      {!watching && !shown && view?.kind === 'diagram' && (
        <SchemaDiagram model={view.model} db={view.db} onOpen={onOpenItem} />
      )}
      {!watching && !shown && view?.kind === 'table' && (
        <DataGrid
          key={view.table.name}
          columns={view.table.columns}
          rows={view.table.rows.map((row) => view.table.columns.map((c) => row[c.name]))}
          highlight={view.highlight}
          emptyText={`${view.table.name} has no rows yet.`}
          label={`Table ${view.table.name}`}
        />
      )}
      {!watching && !shown && view?.kind === 'collection' && (
        <DocumentView
          key={view.name}
          documents={view.documents}
          label={view.name}
          highlight={view.highlight}
        />
      )}
      {!error && !results && !view && (
        <EmptyState
          title={database ? 'Pick a table or collection, or run a query' : 'Pick a database in the Explorer'}
        >
          Rows and documents appear here. Writes you run are highlighted and saved to the files.
        </EmptyState>
      )}
    </Panel>
  );
}

function Stats({ stats }) {
  return (
    <>
      <strong>{stats.returned}</strong> returned · <strong>{stats.examined}</strong> examined
      {stats.indexUsed ? (
        <>
          {' '}
          · index <strong>{stats.indexUsed}</strong>
        </>
      ) : (
        ' · no index'
      )}{' '}
      · {stats.ms} ms.
    </>
  );
}
