import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listIndexes, loadIndexTree } from '../api.js';
import { progressAt, readPositions, seekSteps } from '../index/demo.js';
import { layoutBTree } from '../index/tree-layout.js';
import { EmptyState } from './Panel.jsx';

/**
 * The Index tab (FR-VIS-5). After a query that used an index: its B+ tree, and a side-by-side
 * demo on the same query: the seek descends the tree and reads only what the leaves point at,
 * while a scan walks every row, both on one clock. Otherwise: pick any index to see its tree.
 *
 * @param {object} props
 * @param {'relational' | 'document' | null} props.model
 * @param {string | null} props.database
 * @param {any} props.result  the last result with a plan (stats.nodes, trace)
 * @param {boolean} props.reducedMotion
 * @param {{ listIndexes: () => Promise<any>, loadIndexTree: (source: string, index: string) => Promise<any> } | null} [props.source]
 *   where the indexes come from: the open database by default, or a lesson's sandbox
 */
export default function IndexView({ model, database, result, reducedMotion, source: from = null }) {
  const api = useMemo(
    () =>
      from ?? {
        listIndexes: () => listIndexes(model, database),
        loadIndexTree: (source, index) => loadIndexTree(model, database, source, index),
      },
    [from, model, database],
  );
  // The plan node that walked an index, if any (IndexSeek or IXSCAN), and its parent FETCH.
  const seekNode = useMemo(() => {
    if (!result?.plan) return null;
    let found = null;
    const walk = (n, parent) => {
      const seek = result.stats?.nodes?.[n.id]?.seek;
      if (seek && !found)
        found = { id: n.id, op: n.op, seek, parent: parent?.op === 'FETCH' ? parent.id : null };
      n.children.forEach((c) => walk(c, n));
    };
    walk(result.plan, null);
    return found;
  }, [result]);

  const [indexes, setIndexes] = useState(/** @type {any[] | null} */ (null));
  const [picked, setPicked] = useState(/** @type {string | null} */ (null)); // "source/index"
  const [view, setView] = useState(/** @type {any} */ (null));
  const [failed, setFailed] = useState(/** @type {string | null} */ (null));

  useEffect(() => {
    if (!model || !database) return;
    let live = true;
    api
      .listIndexes()
      .then((r) => live && setIndexes(r.indexes))
      .catch((e) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [model, database, api]);

  // Show the seek's index when there is one, else what the user picked, else the first non-implicit.
  const fallback = indexes?.find((i) => !i.implicit) ?? indexes?.[0];
  const choice =
    (seekNode && `${seekNode.seek.source}/${seekNode.seek.index}`) ??
    picked ??
    (fallback && `${fallback.source}/${fallback.name}`);

  useEffect(() => {
    if (!model || !database || !choice) return;
    let live = true;
    const [source, index] = choice.split('/');
    api
      .loadIndexTree(source, index)
      .then((v) => live && setView(v))
      .catch((e) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [model, database, choice, api]);

  if (!model || !database)
    return <EmptyState title="No database open">Open one to see its indexes.</EmptyState>;
  if (failed) return <p className="notice notice-error">{failed}</p>;
  if (indexes?.length === 0)
    return <EmptyState title="No indexes">This database has no indexes yet. Try CREATE INDEX.</EmptyState>;
  if (!view || view.source + '/' + view.name !== choice) return <EmptyState title="Loading the index…" />;

  return (
    <div className="index-view">
      {seekNode ? (
        <p className="index-lead">
          This query used <strong>{view.name}</strong> on {view.source} ({view.columns.join(', ')}). Press
          Play to race its seek against a full scan of the same {view.rows}{' '}
          {model === 'document' ? 'documents' : 'rows'}.
        </p>
      ) : (
        <div className="index-lead">
          {result?.plan ? (
            <p>This query didn't use an index: it read every {model === 'document' ? 'document' : 'row'}.</p>
          ) : null}
          <label className="index-pick">
            Index{' '}
            <select value={choice} onChange={(e) => setPicked(e.target.value)}>
              {indexes?.map((i) => (
                <option key={`${i.source}/${i.name}`} value={`${i.source}/${i.name}`}>
                  {i.source}.{i.name} ({i.columns.join(', ')}){i.implicit ? ' · built in' : ''}
                </option>
              ))}
            </select>
          </label>
          <p className="index-hint">
            A query filtering on <code>{view.columns[0]}</code> (=, &lt;, &gt;, BETWEEN) can seek this index
            instead of scanning.
          </p>
        </div>
      )}
      {seekNode ? (
        <SeekVsScan view={view} seekNode={seekNode} result={result} reducedMotion={reducedMotion} />
      ) : (
        <TreeDiagram view={view} progress={null} />
      )}
    </div>
  );
}

/** The race: tree on top (seek), the table's rows below (scan), shared Play and counters. */
function SeekVsScan({ view, seekNode, result, reducedMotion }) {
  const steps = useMemo(() => {
    const nodes = new Set([seekNode.id, seekNode.parent].filter(Boolean));
    return seekSteps(seekNode.seek, readPositions(result.trace, nodes, view.ids ?? null));
  }, [seekNode, result, view]);
  const keep = useMemo(() => new Set([...seekNode.seek.path, ...seekNode.seek.leaves]), [seekNode]);
  const matches = useMemo(
    () => new Set(steps.flatMap((s) => (s.type === 'row' ? [s.position] : []))),
    [steps],
  );
  const total = Math.max(steps.length, view.rows); // ticks until both are done
  const [tick, setTick] = useState(total); // start finished: the final picture, until Play
  const [playing, setPlaying] = useState(false);
  const progress = progressAt(steps, view.rows, tick);

  // One clock for both: the scan takes 2–8 seconds whatever the table size; the seek keeps pace.
  useEffect(() => {
    if (!playing) return;
    const duration = Math.min(8000, Math.max(2000, view.rows * 40));
    const start = performance.now();
    let frame = requestAnimationFrame(function tickFrame(now) {
      const t = Math.floor(((now - start) / duration) * view.rows);
      setTick(Math.min(t, total));
      if (t < total) frame = requestAnimationFrame(tickFrame);
      else setPlaying(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, total, view.rows]);

  const play = () => {
    if (reducedMotion) {
      setTick(total); // no animation: show where both end up
      return;
    }
    setTick(0);
    setPlaying(true);
  };

  const unit = view.ids ? 'documents' : 'rows';
  const units = (/** @type {number} */ n) => (n === 1 ? unit.slice(0, -1) : unit);
  return (
    <>
      <div className="index-controls">
        <button type="button" className="button button-primary" onClick={play} disabled={playing}>
          {playing ? 'Racing…' : tick >= total ? 'Play the race' : 'Play'}
        </button>
        {reducedMotion && (
          <span className="index-hint">Reduced motion: showing the result without animation.</span>
        )}
      </div>
      <div className="race" role="group" aria-label="Seek versus scan">
        <section className="race-side">
          <h4 className="race-title">
            Seek <span className="race-op">{seekNode.op}</span>
          </h4>
          <p className="race-count" aria-live="off">
            <strong>{progress.visited.size}</strong> tree node{progress.visited.size === 1 ? '' : 's'} ·{' '}
            <strong>{progress.seekRowsRead}</strong> {units(progress.seekRowsRead)} read{' '}
            {progress.seekDone && <span className="race-done">done</span>}
          </p>
          <TreeDiagram view={view} keep={keep} progress={progress} />
        </section>
        <section className="race-side">
          <h4 className="race-title">
            Scan <span className="race-op">{view.ids ? 'COLLSCAN' : 'TableScan'}</span>
          </h4>
          <p className="race-count" aria-live="off">
            <strong>{progress.scanRead}</strong> of {view.rows} {unit} read{' '}
            {progress.scanDone && <span className="race-done">done</span>}
          </p>
          <ScanStrip rows={view.rows} read={progress.scanRead} matches={matches} />
        </section>
      </div>
      <p className="race-summary" role="status">
        Same answer, {matches.size} {units(matches.size)}: the seek touched{' '}
        {seekNode.seek.path.length + seekNode.seek.leaves.length - 1} tree nodes and read {matches.size}{' '}
        {units(matches.size)}; the scan read all {view.rows}.
      </p>
    </>
  );
}

/**
 * The B+ tree. `keep`: nodes that must stay drawn when a level is too wide (the whole seek), so
 * nothing moves while it plays. With progress, visited nodes are lit and the current one outlined.
 */
function TreeDiagram({ view, keep = EMPTY, progress }) {
  const layout = useMemo(() => layoutBTree(view.tree, keep), [view, keep]);
  const focus = progress?.visited ?? EMPTY;
  const h = layout.boxHeight;
  const current = progress?.current && progress.current.type !== 'row' ? progress.current.id : null;
  const canvasRef = useRef(/** @type {HTMLDivElement | null} */ (null));

  // Scaled to fit the panel (not below MIN_SCALE); past that it scrolls, starting at the seek's
  // first leaf (or the middle).
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scale = Math.max(MIN_SCALE, Math.min(1, canvas.clientWidth / layout.width));
    const target = layout.items.find((i) => i.kind === 'node' && i.node.leaf && keep.has(i.node.id));
    const x = target ? target.x + target.w / 2 : layout.width / 2;
    canvas.scrollLeft = x * scale - canvas.clientWidth / 2;
  }, [layout, keep]);

  return (
    <div className="bt-canvas" ref={canvasRef}>
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        style={{ width: '100%', maxWidth: layout.width, minWidth: layout.width * MIN_SCALE }}
        role="img"
        aria-label={`B+ tree of ${view.name}`}
      >
        {layout.edges.map(({ from, to }) => (
          <line
            key={`${from.node.id}-${to.node.id}`}
            className={
              focus.has(from.node.id) && focus.has(to.node.id) ? 'bt-edge bt-edge-walked' : 'bt-edge'
            }
            x1={from.x + from.w / 2}
            y1={from.y + h}
            x2={to.x + to.w / 2}
            y2={to.y}
          />
        ))}
        {layout.links.map(({ from, to, adjacent }) => (
          <line
            key={`${from.node.id}>${to.node.id}`}
            className={`bt-link${adjacent ? '' : ' bt-link-skip'}${focus.has(from.node.id) && focus.has(to.node.id) ? ' bt-edge-walked' : ''}`}
            x1={from.x + from.w}
            y1={from.y + h / 2}
            x2={to.x}
            y2={to.y + h / 2}
          />
        ))}
        {layout.items.map((item) =>
          item.kind === 'gap' ? (
            <text
              key={`gap-${item.x}-${item.y}`}
              className="bt-gap"
              x={item.x + item.w / 2}
              y={item.y + h / 2 + 4}
              textAnchor="middle"
            >
              … {item.count} more
            </text>
          ) : (
            <g
              key={item.node.id}
              className={[
                'bt-node',
                item.node.leaf && 'bt-leaf',
                focus.has(item.node.id) && 'bt-visited',
                current === item.node.id && 'bt-current',
              ]
                .filter(Boolean)
                .join(' ')}
              transform={`translate(${item.x}, ${item.y})`}
            >
              <title>{`${item.node.leaf ? 'Leaf' : 'Node'} ${item.node.id}: ${item.label}`}</title>
              <rect width={item.w} height={h} rx={6} />
              <text x={item.w / 2} y={h / 2 + 4} textAnchor="middle">
                {item.label.length > 24 ? `${item.label.slice(0, 23)}…` : item.label}
              </text>
            </g>
          ),
        )}
      </svg>
    </div>
  );
}

const EMPTY = new Set();
const MIN_SCALE = 0.8; // below this the keys get too small to read; scroll instead

/** Every row as a small cell, drawn on a canvas (cheap for 10,000 rows): read, matched, cursor. */
function ScanStrip({ rows, read, matches }) {
  const ref = useRef(/** @type {HTMLCanvasElement | null} */ (null));
  const cell = rows <= 200 ? 12 : rows <= 2000 ? 6 : 3;
  const width = 280;
  const cols = Math.floor(width / cell);
  const height = Math.ceil(rows / cols) * cell;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const css = getComputedStyle(canvas);
    const color = (name) => css.getPropertyValue(name).trim();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < rows; i++) {
      const x = (i % cols) * cell;
      const y = Math.floor(i / cols) * cell;
      const done = i < read;
      ctx.fillStyle = done
        ? matches.has(i)
          ? color('--color-success')
          : color('--color-text-muted')
        : color('--color-surface-raised');
      ctx.globalAlpha = done && !matches.has(i) ? 0.45 : 1;
      ctx.fillRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
    }
    ctx.globalAlpha = 1;
    if (read > 0 && read < rows) {
      ctx.strokeStyle = color('--color-accent');
      ctx.lineWidth = 2;
      ctx.strokeRect(((read - 1) % cols) * cell, Math.floor((read - 1) / cols) * cell, cell, cell);
    }
  }, [rows, read, matches, cell, cols, height]);

  return (
    <canvas
      ref={ref}
      className="scan-strip"
      style={{ width, height }}
      role="img"
      aria-label={`${read} of ${rows} read; ${matches.size} match`}
    />
  );
}
