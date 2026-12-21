// Seek vs scan on the same query (FR-VIS-5), as two timelines on one clock: every tick, the seek
// takes one step (a tree node, a leaf, or a row it points at) and the scan reads one row. The
// seek is done long before the scan, which is the point.

/**
 * @typedef {{ type: 'node' | 'leaf', id: string } | { type: 'row', position: number }} SeekStep
 */

/**
 * The seek's steps: down the path (root to first leaf), along the further leaves, then each row read.
 * @param {{ path: string[], leaves: string[] }} seek
 * @param {number[]} positions  rows (or document positions) the seek read, in order
 * @returns {SeekStep[]}
 */
export function seekSteps(seek, positions) {
  return [
    ...seek.path.map((id, i) => ({
      type: /** @type {'leaf' | 'node'} */ (i === seek.path.length - 1 ? 'leaf' : 'node'),
      id,
    })),
    ...seek.leaves.slice(1).map((id) => ({ type: /** @type {const} */ ('leaf'), id })),
    ...positions.map((position) => ({ type: /** @type {const} */ ('row'), position })),
  ];
}

/**
 * What each side has done after `tick` ticks.
 * @param {SeekStep[]} steps
 * @param {number} scanRows  rows in the table (a scan reads them all)
 * @param {number} tick
 */
export function progressAt(steps, scanRows, tick) {
  const done = steps.slice(0, Math.max(0, Math.min(tick, steps.length)));
  return {
    visited: new Set(done.flatMap((s) => (s.type === 'row' ? [] : [s.id]))),
    current: done.at(-1) ?? null,
    seekRowsRead: done.filter((s) => s.type === 'row').length,
    seekDone: tick >= steps.length,
    scanRead: Math.max(0, Math.min(tick, scanRows)),
    scanDone: tick >= scanRows,
  };
}

/**
 * Rows the seek read, as positions: table row numbers, or document positions via _id.
 * nodes: the seek's plan node, and for documents its FETCH (MongoDB's IXSCAN finds ids, FETCH reads).
 * @param {any} trace @param {Set<string>} nodes @param {unknown[] | null} [ids]
 */
export function readPositions(trace, nodes, ids = null) {
  if (!trace) return [];
  const at = ids ? new Map(ids.map((id, i) => [id, i])) : null;
  return trace.steps
    .filter((s) => nodes.has(s.node) && s.kind === 'read' && s.ref)
    .map((s) => ('row' in s.ref ? s.ref.row : at?.get(s.ref.id)))
    .filter((p) => p !== undefined);
}
