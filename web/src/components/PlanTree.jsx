import { useLayoutEffect, useMemo, useRef } from 'react';
import { NODE, edgeWidth, layoutTree } from '../plan/layout.js';
import { helpFor } from '../plan/operators.js';

/**
 * @typedef {{ rowsIn: number, rowsOut: number, comparisons?: number, seek?: { path: string[], leaves: string[], height?: number } }} NodeStats
 */

/**
 * The operator tree of a query (FR-VIS-2), for either engine: the root returns the result,
 * the operators below feed it. Each edge is labelled with the rows flowing up it and drawn
 * thicker when more rows flow. Click (or Enter on) a node to see what it does.
 *
 * @param {object} props
 * @param {import('../plan/layout.js').PlanNode} props.plan
 * @param {Record<string, NodeStats>} [props.stats]  counts per node id
 * @param {string | null} [props.activeNode]  the node the step player is on (issue #26)
 * @param {string | null} [props.selected]
 * @param {(id: string) => void} [props.onSelect]
 */
export default function PlanTree({
  plan,
  stats = {},
  activeNode = null,
  selected = null,
  onSelect = () => {},
}) {
  const layout = useMemo(() => layoutTree(plan), [plan]);
  const canvasRef = useRef(/** @type {HTMLDivElement | null} */ (null));

  // A wide plan (several joins) is scaled down to fit the panel, but not below MIN_SCALE so the
  // text stays readable; past that it scrolls, starting with the root in view.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const root = layout.nodes[0];
    const scale = Math.max(MIN_SCALE, Math.min(1, canvas.clientWidth / layout.width));
    canvas.scrollLeft = (root.x + NODE.width / 2) * scale - canvas.clientWidth / 2;
  }, [layout]);
  const { width: w, height: h } = NODE;
  const chosen = layout.nodes.find((p) => p.node.id === (selected ?? activeNode))?.node ?? null;

  return (
    <div className="plan-view">
      <div className="plan-canvas" ref={canvasRef}>
        <svg
          style={{ width: '100%', maxWidth: layout.width, minWidth: layout.width * MIN_SCALE }}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="group"
          aria-label="Query plan: rows flow from the bottom up"
        >
          {layout.edges.map(({ from, to }) => {
            const rows = stats[from.node.id]?.rowsOut;
            const x1 = from.x + w / 2;
            const y1 = from.y;
            const x2 = to.x + w / 2;
            const y2 = to.y + h;
            const mid = (y1 + y2) / 2;
            const label = rows === undefined ? '' : `${rows} row${rows === 1 ? '' : 's'}`;
            return (
              <g key={from.node.id} className="plan-edge">
                <path
                  d={`M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`}
                  strokeWidth={edgeWidth(rows)}
                />
                {label && (
                  <g transform={`translate(${(x1 + x2) / 2}, ${mid})`}>
                    <rect
                      x={-label.length * 3.4 - 6}
                      y={-9}
                      width={label.length * 6.8 + 12}
                      height={18}
                      rx={9}
                    />
                    <text textAnchor="middle" dy="4">
                      {label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
          {layout.nodes.map(({ node, x, y }) => {
            const s = stats[node.id];
            const classes = ['plan-box', `plan-kind-${kindOf(node.op)}`];
            if (node.id === activeNode) classes.push('plan-box-active');
            if (node.id === chosen?.id) classes.push('plan-box-selected');
            const work = workOf(s);
            return (
              <g
                key={node.id}
                className={classes.join(' ')}
                transform={`translate(${x}, ${y})`}
                role="button"
                tabIndex={0}
                aria-pressed={node.id === chosen?.id}
                aria-current={node.id === activeNode ? 'step' : undefined}
                onClick={() => onSelect(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(node.id);
                  }
                }}
              >
                {/* The button's name is its drawn text (so speech users can say what they see, WCAG 2.5.3);
                    the title adds the full detail in words, as its description and tooltip. */}
                <title>{`${node.op}: ${node.detail}${s ? `. ${s.rowsIn} rows in, ${s.rowsOut} out` : ''}`}</title>
                <rect width={w} height={h} rx={8} />
                <rect className="plan-box-kind" x={4} y={8} width={3} height={h - 16} rx={1.5} />
                <text className="plan-box-op" x={14} y={19}>
                  {node.op}{' '}
                </text>
                {s && (
                  <text className="plan-box-rows" x={w - 10} y={19} textAnchor="end">
                    {s.rowsIn} → {s.rowsOut}{' '}
                  </text>
                )}
                <text className="plan-box-detail" x={14} y={36}>
                  {clip(node.detail, 28)}{' '}
                </text>
                {work && (
                  <text className="plan-box-work" x={14} y={51}>
                    {work}{' '}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {chosen && <NodeDetails node={chosen} stats={stats[chosen.id]} />}
    </div>
  );
}

/** The selected node in full: what it is, what it did. */
function NodeDetails({ node, stats }) {
  return (
    <section className="plan-details" aria-live="polite">
      <h3 className="plan-details-title">
        {node.op} <span className="plan-details-id">{node.id}</span>
      </h3>
      <p className="plan-details-text">{node.detail}</p>
      {helpFor(node.op) && <p className="plan-details-help">{helpFor(node.op)}</p>}
      {stats && (
        <dl className="plan-details-stats">
          <dt>Rows in</dt>
          <dd>{stats.rowsIn}</dd>
          <dt>Rows out</dt>
          <dd>{stats.rowsOut}</dd>
          {stats.comparisons !== undefined && (
            <>
              <dt>Comparisons</dt>
              <dd>{stats.comparisons}</dd>
            </>
          )}
          {stats.seek && (
            <>
              <dt>B+ tree</dt>
              <dd>
                {stats.seek.path.length} level{stats.seek.path.length === 1 ? '' : 's'} down,{' '}
                {stats.seek.leaves.length} leaf
                {stats.seek.leaves.length === 1 ? '' : 's'} read
              </dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}

function workOf(s) {
  if (!s) return '';
  if (s.seek)
    return `B+ tree: ${s.seek.path.length} down, ${s.seek.leaves.length} leaf${s.seek.leaves.length === 1 ? '' : 's'}`;
  if (s.comparisons !== undefined) return `${s.comparisons} comparisons`;
  return '';
}

const MIN_SCALE = 0.55;

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/**
 * The family an operator belongs to, shown as a coloured bar on its box: reads that touch
 * every row (scan), reads through an index (seek), joins, and the rest (shape).
 *
 * @param {string} op
 */
function kindOf(op) {
  if (/seek|ixscan|lookup/i.test(op)) return 'seek';
  if (/scan/i.test(op)) return 'scan';
  if (/join|nested|hash|merge/i.test(op)) return 'join';
  return 'shape';
}
