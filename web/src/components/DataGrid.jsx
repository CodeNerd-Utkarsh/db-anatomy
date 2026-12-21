import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const OVERSCAN = 12; // extra rows above and below the visible ones, so fast scrolling doesn't flash blank

/**
 * A table of rows (FR-VIS-1): sticky header, type badges, key icons, NULL shown distinctly.
 * Used for stored tables and for query results.
 *
 * Virtualized: only the rows in view (plus a few) are in the page; empty spacer rows above and
 * below keep the scrollbar the right size. So 10,000 rows scroll as smoothly as 10.
 *
 * @param {object} props
 * @param {{ name: string, type?: string, pk?: boolean, fk?: { table: string, column: string } }[]} props.columns
 * @param {unknown[][]} props.rows  one array of values per row, in column order
 * @param {Set<number>} [props.highlight]  indexes of rows to highlight (just written)
 * @param {Map<number, string>} [props.marks]  extra class per row index (the step player's row states)
 * @param {number | null} [props.focus]  a row to keep scrolled into view (the player's current row)
 * @param {number | null} [props.scrollTo]  a row to bring into view once, without marking it (first written row)
 * @param {string} [props.emptyText]
 * @param {string} [props.label]  accessible name for the table
 */
export default function DataGrid({
  columns,
  rows,
  highlight = new Set(),
  marks = null,
  focus = null,
  scrollTo = null,
  emptyText = 'No rows.',
  label,
}) {
  const wrapRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const firstRowRef = useRef(/** @type {HTMLTableRowElement | null} */ (null));
  const [view, setView] = useState({ top: 0, height: 800 });
  const [rowHeight, setRowHeight] = useState(30);

  // Follow the scroll position and the visible height.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setView({ top: el.scrollTop, height: el.clientHeight }));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, []);

  // Measure a real row once, so the spacer sizes match the theme's font and padding.
  useLayoutEffect(() => {
    const h = firstRowRef.current?.getBoundingClientRect().height;
    if (h && Math.abs(h - rowHeight) > 0.5) setRowHeight(h);
  }, [rows, rowHeight]);

  // Bring the focused row into view (instantly: no smooth scrolling, which also suits reduced motion).
  useEffect(() => {
    const el = wrapRef.current;
    const target = focus ?? scrollTo;
    if (!el || target === null) return;
    const header = el.querySelector('thead')?.getBoundingClientRect().height ?? 0;
    const top = target * rowHeight;
    if (top < el.scrollTop || top + rowHeight > el.scrollTop + el.clientHeight - header) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 3);
    }
  }, [focus, scrollTo, rowHeight]);

  const start = Math.max(0, Math.floor(view.top / rowHeight) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((view.top + view.height) / rowHeight) + OVERSCAN);

  return (
    <div className="grid-wrap" ref={wrapRef} tabIndex={0} role="region" aria-label={label ?? 'Rows'}>
      <table className="grid" aria-rowcount={rows.length + 1}>
        <thead>
          <tr aria-rowindex={1}>
            <th className="grid-rownum" scope="col" aria-label="Row number">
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
          {start > 0 && (
            <tr className="grid-spacer" aria-hidden="true" style={{ height: start * rowHeight }} />
          )}
          {rows.slice(start, end).map((row, k) => {
            const i = start + k;
            return (
              <tr
                key={i}
                ref={k === 0 ? firstRowRef : undefined}
                aria-rowindex={i + 2}
                className={
                  [highlight.has(i) && 'grid-row-changed', marks?.get(i), focus === i && 'row-current']
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                aria-current={focus === i ? 'true' : undefined}
              >
                <td className="grid-rownum">{i + 1}</td>
                {row.map((value, j) => (
                  <Cell key={j} value={value} />
                ))}
              </tr>
            );
          })}
          {end < rows.length && (
            <tr
              className="grid-spacer"
              aria-hidden="true"
              style={{ height: (rows.length - end) * rowHeight }}
            />
          )}
        </tbody>
      </table>
      {rows.length === 0 && <p className="grid-empty">{emptyText}</p>}
    </div>
  );
}

/** One value: NULL in its own style, numbers right-aligned, long text cut with the full value on hover. */
function Cell({ value }) {
  if (value === null || value === undefined) {
    return (
      <td className="cell">
        <span className="null">NULL</span>
      </td>
    );
  }
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const shown = text.replace(/\n/g, '⏎'); // one line per row keeps every row the same height
  return (
    <td
      className={`cell ${typeof value === 'number' ? 'cell-number' : ''}`}
      title={text.length > 40 ? text : undefined}
    >
      {shown}
    </td>
  );
}
