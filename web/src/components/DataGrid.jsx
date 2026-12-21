/**
 * A table of rows (FR-VIS-1): sticky header, type badges, key icons, NULL shown distinctly.
 *
 * @param {object} props
 * @param {import('../../../engine/types.js').Table} props.table
 * @param {Set<number>} [props.highlight]  indexes of rows to highlight (just written)
 */
export default function DataGrid({ table, highlight = new Set() }) {
  return (
    <div className="grid-wrap">
      <table className="grid">
        <thead>
          <tr>
            <th className="grid-rownum" aria-label="Row number">
              #
            </th>
            {table.columns.map((c) => (
              <th key={c.name} scope="col">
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
                <span className="type-badge">{c.type}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i} className={highlight.has(i) ? 'grid-row-changed' : undefined}>
              <td className="grid-rownum">{i + 1}</td>
              {table.columns.map((c) => (
                <td key={c.name} className={`cell cell-${c.type.toLowerCase()}`}>
                  {row[c.name] === null ? <span className="null">NULL</span> : String(row[c.name])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.rows.length === 0 && <p className="grid-empty">{table.name} has no rows yet.</p>}
    </div>
  );
}
