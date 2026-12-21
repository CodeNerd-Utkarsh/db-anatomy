import Panel, { EmptyState } from './Panel.jsx';

/**
 * Left column: databases, and the tables or collections of the open one. Files the user opened
 * from elsewhere on the computer (FR-STO-7) come first, each with its path and a Close button.
 *
 * @param {object} props
 * @param {{ name: string, model: 'relational' | 'document', opened?: boolean, path?: string, missing?: boolean }[] | null} props.databases  null while loading
 * @param {{ model: string, name: string } | null} props.selected  the open database
 * @param {{ name: string, count: number }[] | null} props.items  its tables or collections
 * @param {string | null} props.selectedItem
 * @param {(model: 'relational' | 'document', name: string) => void} props.onSelectDb
 * @param {(name: string | null) => void} props.onSelectItem  null: the database's diagram
 * @param {() => void} [props.onOpenFile]  show the Open file dialog
 * @param {(model: 'relational' | 'document', name: string) => void} [props.onCloseFile]
 * @param {(action: 'create' | 'rename' | 'delete' | 'reset', database?: { model: 'relational' | 'document', name: string }) => void} [props.onManage]
 *   FR-STO-2, FR-STO-6: new, rename, delete, reset to sample
 * @param {boolean} [props.offline]  the server could not be reached: say so, with Retry (FR-UI-6)
 * @param {() => void} [props.onRetry]
 */
export default function Sidebar({
  databases,
  selected,
  items,
  selectedItem,
  onSelectDb,
  onSelectItem,
  onOpenFile = () => {},
  onCloseFile = () => {},
  offline = false,
  onRetry = () => {},
  onManage = () => {},
}) {
  const groups = /** @type {const} */ ([
    ['relational', 'Relational (Excel)', 'No workbooks yet'],
    ['document', 'Document (JSON)', 'No document folders yet'],
  ]);
  const suffix = (model) => (model === 'relational' ? '.xlsx' : '/');
  const own = databases?.filter((d) => d.opened) ?? [];

  const entry = (d) => {
    const open = selected?.model === d.model && selected.name === d.name;
    return (
      <li key={`${d.model}:${d.name}`}>
        <div className="tree-row">
          <button
            type="button"
            className={`tree-item tree-${d.model}`}
            aria-expanded={open}
            aria-current={open && !selectedItem ? 'true' : undefined}
            disabled={d.missing}
            title={d.path}
            onClick={() => onSelectDb(d.model, d.name)}
          >
            <span className="tree-icon" aria-hidden="true">
              {open ? '▾' : '▸'}
            </span>
            {d.name}
            {suffix(d.model)}
            {d.missing && <span className="tree-missing"> missing</span>}
          </button>
          {d.opened && (
            <button
              type="button"
              className="tree-close"
              onClick={() => onCloseFile(d.model, d.name)}
              aria-label={`Close ${d.name} (the file is kept)`}
              title="Close (the file is kept)"
            >
              ✕
            </button>
          )}
        </div>
        {d.opened && <p className="tree-path">{d.path}</p>}
        {open && !d.opened && (
          <div className="tree-actions" role="group" aria-label={`Manage ${d.name}${suffix(d.model)}`}>
            <button type="button" className="tree-action" onClick={() => onManage('rename', d)}>
              Rename
            </button>
            {d.sample && (
              <button type="button" className="tree-action" onClick={() => onManage('reset', d)}>
                Reset to sample
              </button>
            )}
            <button
              type="button"
              className="tree-action tree-action-danger"
              onClick={() => onManage('delete', d)}
            >
              Delete
            </button>
          </div>
        )}
        {open && items && (
          <ul className="tree">
            <li>
              <button
                type="button"
                className="tree-item tree-leaf tree-diagram"
                aria-current={!selectedItem ? 'true' : undefined}
                onClick={() => onSelectItem(null)}
              >
                Diagram
              </button>
            </li>
            {items.map((t) => (
              <li key={t.name}>
                <button
                  type="button"
                  className="tree-item tree-leaf"
                  aria-current={selectedItem === t.name ? 'true' : undefined}
                  onClick={() => onSelectItem(t.name)}
                >
                  {t.name}
                  <span className="tree-count">{t.count}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <Panel title="Explorer" className="sidebar">
      <div className="sidebar-section">
        <div className="sidebar-buttons">
          <button type="button" className="button sidebar-open" onClick={onOpenFile}>
            Open file…
          </button>
          <button type="button" className="button sidebar-open" onClick={() => onManage('create')}>
            New…
          </button>
        </div>
        {own.length > 0 && (
          <>
            <h3 className="section-label">Your files</h3>
            <ul className="tree">{own.map(entry)}</ul>
          </>
        )}
      </div>
      {offline && (
        <div className="sidebar-section">
          <div className="notice notice-error" role="alert">
            <p className="notice-title">Can’t reach the server</p>
            <p>
              Is it running? Start everything with <code>npm run dev</code>, then try again.
            </p>
            <button type="button" className="button" onClick={onRetry}>
              Retry
            </button>
          </div>
        </div>
      )}
      {groups.map(([model, heading, empty]) => {
        const list = databases?.filter((d) => d.model === model && !d.opened) ?? [];
        return (
          <div className="sidebar-section" key={model}>
            <h3 className={`section-label section-${model}`}>{heading}</h3>
            {databases === null && !offline && <EmptyState title="Loading…" />}
            {databases && list.length === 0 && <EmptyState title={empty} />}
            <ul className="tree">{list.map(entry)}</ul>
          </div>
        );
      })}
    </Panel>
  );
}
