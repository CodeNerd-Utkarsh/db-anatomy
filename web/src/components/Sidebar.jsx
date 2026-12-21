import Panel, { EmptyState } from './Panel.jsx';

/**
 * Left column: databases, and the tables or collections of the open one.
 *
 * @param {object} props
 * @param {{ name: string, model: 'relational' | 'document' }[] | null} props.databases  null while loading
 * @param {{ model: string, name: string } | null} props.selected  the open database
 * @param {{ name: string, count: number }[] | null} props.items  its tables or collections
 * @param {string | null} props.selectedItem
 * @param {(model: 'relational' | 'document', name: string) => void} props.onSelectDb
 * @param {(name: string) => void} props.onSelectItem
 */
export default function Sidebar({ databases, selected, items, selectedItem, onSelectDb, onSelectItem }) {
  const groups = /** @type {const} */ ([
    ['relational', 'Relational (Excel)', '.xlsx', 'No workbooks yet'],
    ['document', 'Document (JSON)', '/', 'No document folders yet'],
  ]);

  return (
    <Panel title="Explorer" className="sidebar">
      {groups.map(([model, heading, suffix, empty]) => {
        const list = databases?.filter((d) => d.model === model) ?? [];
        return (
          <div className="sidebar-section" key={model}>
            <h3 className="section-label">{heading}</h3>
            {databases === null && <EmptyState title="Loading…" />}
            {databases && list.length === 0 && <EmptyState title={empty} />}
            <ul className="tree">
              {list.map((d) => {
                const open = selected?.model === model && selected.name === d.name;
                return (
                  <li key={d.name}>
                    <button
                      type="button"
                      className={`tree-item tree-${model}`}
                      aria-expanded={open}
                      aria-current={open && !selectedItem ? 'true' : undefined}
                      onClick={() => onSelectDb(model, d.name)}
                    >
                      <span className="tree-icon" aria-hidden="true">
                        {open ? '▾' : '▸'}
                      </span>
                      {d.name}
                      {suffix}
                    </button>
                    {open && items && (
                      <ul className="tree">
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
              })}
            </ul>
          </div>
        );
      })}
    </Panel>
  );
}
