import Panel, { EmptyState } from './Panel.jsx';

/**
 * Left column: databases and their tables.
 *
 * @param {object} props
 * @param {{ name: string, model: string }[] | null} props.databases  null while loading
 * @param {string | null} props.selectedDb
 * @param {{ tables: { name: string, rows: unknown[] }[] } | null} props.db  the open database
 * @param {string | null} props.selectedTable
 * @param {(name: string) => void} props.onSelectDb
 * @param {(name: string) => void} props.onSelectTable
 */
export default function Sidebar({ databases, selectedDb, db, selectedTable, onSelectDb, onSelectTable }) {
  const relational = databases?.filter((d) => d.model === 'relational') ?? [];
  const documents = databases?.filter((d) => d.model === 'document') ?? [];

  return (
    <Panel title="Explorer" className="sidebar">
      <div className="sidebar-section">
        <h3 className="section-label">Relational (Excel)</h3>
        {databases === null && <EmptyState title="Loading…" />}
        {databases && relational.length === 0 && <EmptyState title="No workbooks yet" />}
        <ul className="tree">
          {relational.map((d) => (
            <li key={d.name}>
              <button
                type="button"
                className="tree-item"
                aria-expanded={selectedDb === d.name}
                aria-current={selectedDb === d.name && !selectedTable ? 'true' : undefined}
                onClick={() => onSelectDb(d.name)}
              >
                <span className="tree-icon" aria-hidden="true">
                  {selectedDb === d.name ? '▾' : '▸'}
                </span>
                {d.name}.xlsx
              </button>
              {selectedDb === d.name && db && (
                <ul className="tree">
                  {db.tables.map((t) => (
                    <li key={t.name}>
                      <button
                        type="button"
                        className="tree-item tree-leaf"
                        aria-current={selectedTable === t.name ? 'true' : undefined}
                        onClick={() => onSelectTable(t.name)}
                      >
                        {t.name}
                        <span className="tree-count">{t.rows.length}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="sidebar-section">
        <h3 className="section-label">Document (JSON)</h3>
        {documents.length === 0 ? (
          <EmptyState title="No collections yet" />
        ) : (
          <ul className="tree">
            {documents.map((d) => (
              <li key={d.name} className="tree-item tree-disabled" title="The document engine arrives in M2">
                {d.name}/
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
