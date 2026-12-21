/**
 * A table of rows (FR-VIS-1): sticky header, type badges, key icons, NULL shown distinctly.
 * Used for stored tables and for query results.
 *
 * @param {object} props
 * @param {{ name: string, type?: string, pk?: boolean, fk?: { table: string, column: string } }[]} props.columns
 * @param {unknown[][]} props.rows  one array of values per row, in column order
 * @param {Set<number>} [props.highlight]  indexes of rows to highlight (just written)
 * @param {string} [props.emptyText]
 */
export default function DataGrid({ columns, rows, highlight = new Set(), emptyText = 'No rows.' }) {
  return (
    <div className="grid-wrap">
      <table className="grid">
        <thead>
          <tr>
            <th className="grid-rownum" aria-label="Row number">
              #
            </th>
            {columns.map((c, i) => (
              <th key={i} scope="col">
                <span className="grid-colname">
                  {c.pk && (
                    <span className="key key-pk" title="Primary key">
                      PK
                    </span>
                  )}
                  {c.fk && (
                    <span className="key key-fk" title={`References ${c.fk.table}.${c.fk.column}`}>
                      FK
                    </span>
                  )}
                  {c.name}
                </span>
                <span className="type-badge">{c.type ?? '\u00a0'}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className={highlight.has(i) ? 'grid-row-changed' : undefined}>
              <td className="grid-rownum">{i + 1}</td>
              {row.map((value, j) => (
                <td key={j} className={`cell ${typeof value === 'number' ? 'cell-number' : ''}`}>
                  {value === null ? <span className="null">NULL</span> : String(value)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="grid-empty">{emptyText}</p>}
    </div>
  );
}
