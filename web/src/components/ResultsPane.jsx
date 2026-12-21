import { useState } from 'react';
import CostBar from './CostBar.jsx';
import DataGrid from './DataGrid.jsx';
import DiffView from './DiffView.jsx';
import { TXN_COMMANDS } from '../txn/undo.js';
import DocumentView from './DocumentView.jsx';
import SchemaDiagram from './SchemaDiagram.jsx';
import Panel, { EmptyState } from './Panel.jsx';

/**
 * Messages from the last run and what each statement cost, then the query result, the changes
 * a write made (before → after), or the selected table / collection.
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
 * @param {boolean} [props.changedOnDisk]  its files were saved outside DB Anatomy since they were loaded
 * @param {() => void} [props.onReload]
 * @param {any} [props.transaction]  the transaction, open or just ended
 * @param {'relational' | 'document' | null} [props.model]
 * @param {React.ReactNode} [props.banner]  shown first (a lesson's check)
 * @param {string} [props.emptyTitle]  what the empty pane says
 * @param {(sql: string) => void} [props.onRunSql]
 */
export default function ResultsPane({
  results,
  error,
  view,
  source = null,
  database,
  onOpenItem = () => {},
  changedOnDisk = false,
  onReload = () => {},
  transaction = null,
  onRunSql = () => {},
  model = null,
  banner = null,
  emptyTitle = undefined,
}) {
  const commands = TXN_COMMANDS[model ?? 'relational'];
  const txnOpen = transaction?.status === 'active' || transaction?.status === 'aborted';
  // Choices that belong to one run; a new run starts from the defaults.
  const [choice, setChoice] = useState({ results: null, showResult: false, tab: 'changes' });
  const current = choice.results === results ? choice : { results, showResult: false, tab: 'changes' };
  const choose = (patch) => setChoice({ ...current, ...patch });

  // While the step player runs, show where it is reading (switchable back to the result).
  const watching = Boolean(source) && !current.showResult && !error;
  // The last statement that returned rows, documents or a plan is the one shown.
  const shown = results?.findLast((r) => r.rows || r.documents || r.explain) ?? null;
  const messages = results?.filter((r) => r.message || r.count !== undefined) ?? [];
  // Rows or documents written: by the run, or kept from a multi-document write that failed part-way.
  const written = error ? (error.completed ?? []) : (results?.flatMap((r) => r.changes ?? []) ?? []);
  const showDiff = written.length > 0 && !shown && !watching && current.tab === 'changes';

  let title = 'Results';
  if (watching) title = `Step player · ${source.name}`;
  else if (shown?.explain) title = 'Explain';
  else if (shown) title = 'Query result';
  else if (showDiff) title = 'Changes';
  else if (view?.kind === 'table') title = `Table · ${view.table.name}`;
  else if (view?.kind === 'collection') title = `Collection · ${view.name}`;
  else if (view?.kind === 'diagram') title = `Diagram · ${view.name}`;

  return (
    <Panel title={title} className="results">
      {banner}
      {txnOpen && (
        <div
          className={`notice txn-bar ${transaction.status === 'aborted' ? 'notice-error' : 'notice-warning'}`}
          role="status"
        >
          <p>
            {transaction.status === 'aborted' ? (
              <>
                <strong>Transaction aborted</strong>: {transaction.aborted}. Nothing more runs until you end
                it.
              </>
            ) : (
              <>
                <strong>Transaction open</strong>: {transaction.undo.length} uncommitted change
                {transaction.undo.length === 1 ? '' : 's'}, shown here but not in the file yet.
              </>
            )}
          </p>
          <span className="txn-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={transaction.status === 'aborted'}
              onClick={() => onRunSql(commands.commit)}
            >
              Commit
            </button>
            <button type="button" className="button" onClick={() => onRunSql(commands.abort)}>
              {model === 'document' ? 'Abort' : 'Rollback'}
            </button>
          </span>
        </div>
      )}
      {changedOnDisk && (
        <div className="notice notice-warning disk-changed" role="status">
          <p>
            <strong>{database}</strong> was changed on disk outside DB Anatomy (saved in Excel or an editor,
            perhaps). What you see is the older version.
          </p>
          <button type="button" className="button" onClick={onReload}>
            Reload from disk
          </button>
        </div>
      )}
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
      {!error &&
        results
          ?.filter((r) => r.stats)
          .map((r, i) => (
            <CostBar
              key={i}
              stats={r.stats}
              write={Boolean(r.changes)}
              label={results.length > 1 ? `Statement ${results.indexOf(r) + 1}` : undefined}
            />
          ))}
      {!error && shown?.explain && (
        <p className="stats" role="status">
          {shown.stats ? 'It ran to count the rows, but returns none.' : 'Plan only: nothing ran.'} The plan
          is in the Plan tab.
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
              onClick={() => choose({ showResult: false })}
            >
              Source: {source.name}
            </button>
            <button
              type="button"
              role="tab"
              className="segment"
              aria-selected={!watching}
              onClick={() => choose({ showResult: true })}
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
          label="Result rows"
        />
      )}
      {!watching && !error && shown?.documents && (
        <DocumentView key="result" documents={shown.documents} label="Result documents" />
      )}
      {written.length > 0 && !shown && !watching && (
        <div className="source-bar">
          <div className="segmented" role="tablist" aria-label="Show">
            <button
              type="button"
              role="tab"
              className="segment"
              aria-selected={showDiff}
              onClick={() => choose({ tab: 'changes' })}
            >
              Changes ({written.length})
            </button>
            <button
              type="button"
              role="tab"
              className="segment"
              aria-selected={!showDiff}
              onClick={() => choose({ tab: 'table' })}
            >
              {view?.kind === 'collection'
                ? `Collection: ${view.name}`
                : view?.kind === 'table'
                  ? `Table: ${view.table.name}`
                  : 'Table'}
            </button>
          </div>
        </div>
      )}
      {showDiff && <DiffView key="diff" changes={written} />}
      {!watching && !shown && !showDiff && view?.kind === 'diagram' && (
        <SchemaDiagram model={view.model} db={view.db} onOpen={onOpenItem} />
      )}
      {!watching && !shown && !showDiff && view?.kind === 'table' && (
        <DataGrid
          key={view.table.name}
          columns={view.table.columns}
          rows={view.table.rows.map((row) => view.table.columns.map((c) => row[c.name]))}
          highlight={view.highlight}
          scrollTo={view.highlight.size ? Math.min(...view.highlight) : null}
          emptyText={`${view.table.name} has no rows yet.`}
          label={`Table ${view.table.name}`}
        />
      )}
      {!watching && !shown && !showDiff && view?.kind === 'collection' && (
        <DocumentView
          key={view.name}
          documents={view.documents}
          label={view.name}
          highlight={view.highlight}
        />
      )}
      {!error && !results && !view && (
        <EmptyState
          title={
            emptyTitle ??
            (database ? 'Pick a table or collection, or run a query' : 'Pick a database in the Explorer')
          }
        >
          Rows and documents appear here. Writes you run are highlighted and saved to the files.
        </EmptyState>
      )}
    </Panel>
  );
}
