// Laying out a B+ tree for the index view (FR-VIS-5), one row of boxes per level.
//
// A big index has thousands of leaves, too many to draw. So a level with more than `maxPerLevel`
// nodes shows only the ends and the nodes around the ones that matter (the seek's path and the
// leaves it walked); the runs in between become "… 37 more" gaps.
//
//                  [1990]
//             ┌──────┴──────┐
//        [1960|1975]     [2005]
//        ┌───┼───┐       ┌──┴──┐
//      […] […] […] … 12 more … […]

const BOX_H = 26;
const GAP_X = 8;
const GAP_Y = 34;
const GAP_W = 64; // width of a "… N more" gap
const PAD = 10;

/**
 * @typedef {{ id: string, leaf: boolean, keys: unknown[][], rows?: number[][], next?: string | null, children?: TreeNode[] }} TreeNode
 * @typedef {{ kind: 'node', node: TreeNode, x: number, y: number, w: number, label: string }} NodeItem
 * @typedef {NodeItem
 *   | { kind: 'gap', count: number, x: number, y: number, w: number }} Item
 * @typedef {{ items: Item[], edges: { from: NodeItem, to: NodeItem }[], links: { from: NodeItem, to: NodeItem, adjacent: boolean }[], width: number, height: number, boxHeight: number }} TreeLayout
 */

/** One key as text: 1999, "Fiction", or 1999·"Dune" for a compound key. */
export function formatKey(key) {
  return key
    .map((v) =>
      typeof v === 'string' ? JSON.stringify(v.length > 12 ? `${v.slice(0, 11)}…` : v) : String(v),
    )
    .join('·');
}

/**
 * @param {{ root: TreeNode }} tree  from BTree#toJSON()
 * @param {Set<string>} focus  node ids to keep visible (path and leaves walked)
 * @param {number} [maxPerLevel]
 * @returns {TreeLayout}
 */
export function layoutBTree(tree, focus = new Set(), maxPerLevel = 16) {
  // Breadth first: every level's nodes, left to right.
  const levels = [];
  for (let level = [tree.root]; level.length; level = level.flatMap((n) => n.children ?? []))
    levels.push(level);

  /** @type {Item[][]} */
  const rows = levels.map((level, depth) => {
    const keep = visibleIndexes(level, focus, maxPerLevel);
    /** @type {Item[]} */
    const items = [];
    let x = 0;
    let previous = -1;
    for (const i of keep) {
      if (i > previous + 1) {
        items.push({ kind: 'gap', count: i - previous - 1, x, y: 0, w: GAP_W });
        x += GAP_W + GAP_X;
      }
      const node = level[i];
      const label = node.keys.length ? node.keys.map(formatKey).join(' | ') : '∅';
      const w = Math.min(170, Math.max(30, label.length * 6.6 + 14));
      items.push({ kind: 'node', node, x, y: 0, w, label });
      x += w + GAP_X;
      previous = i;
    }
    if (previous < level.length - 1)
      items.push({ kind: 'gap', count: level.length - 1 - previous, x, y: 0, w: GAP_W });
    for (const item of items) item.y = PAD + depth * (BOX_H + GAP_Y);
    return items;
  });

  // Centre every level under the widest.
  const widthOf = (items) => (items.length ? items.at(-1).x + items.at(-1).w : 0);
  const widest = Math.max(...rows.map(widthOf));
  for (const items of rows) {
    const shift = PAD + (widest - widthOf(items)) / 2;
    for (const item of items) item.x += shift;
  }

  // Parent → child edges where both are drawn; leaf → next leaf links.
  /** @type {Map<string, NodeItem>} */
  const byId = new Map(rows.flat().flatMap((item) => (item.kind === 'node' ? [[item.node.id, item]] : [])));
  const edges = [];
  for (const item of byId.values()) {
    for (const child of item.node.children ?? []) {
      const to = byId.get(child.id);
      if (to) edges.push({ from: item, to });
    }
  }
  const leaves = /** @type {NodeItem[]} */ (rows.at(-1).filter((i) => i.kind === 'node'));
  const links = leaves
    .slice(1)
    .map((to, k) => ({ from: leaves[k], to, adjacent: leaves[k].node.next === to.node.id }));

  return {
    items: rows.flat(),
    edges,
    links,
    width: widest + PAD * 2,
    height: PAD * 2 + rows.length * BOX_H + (rows.length - 1) * GAP_Y,
    boxHeight: BOX_H,
  };
}

/** Which nodes of a level to draw: all if few; else the ends and those around the focus. */
function visibleIndexes(level, focus, max) {
  if (level.length <= max) return level.map((_, i) => i);
  const keep = new Set([0, level.length - 1]);
  const focused = level.flatMap((n, i) => (focus.has(n.id) ? [i] : []));
  // Around each focused node first (one either side), then more around the first focused one, up to max.
  for (const i of focused) for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < level.length) keep.add(j);
  const centre = focused[0] ?? 0;
  for (let d = 2; keep.size < max && d < level.length; d++) {
    if (centre - d >= 0) keep.add(centre - d);
    if (keep.size < max && centre + d < level.length) keep.add(centre + d);
  }
  return [...keep].sort((a, b) => a - b);
}
