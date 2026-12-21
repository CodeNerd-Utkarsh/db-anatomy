// Where to draw each operator of a plan tree (FR-VIS-2).
//
// The root (the operator that returns the result) goes at the top; the operators feeding it go
// below, so rows flow upward, the way EXPLAIN trees are usually drawn:
//
//            Project
//               │ 12 rows
//          HashJoin
//          ╱       ╲
//    TableScan   TableScan
//
// Leaves take the next free column from left to right; a parent sits centred over its children.
// That's enough for plans (mostly chains, with two children at a join) and never overlaps.

/**
 * @typedef {{ id: string, op: string, detail: string, children: PlanNode[] }} PlanNode
 * @typedef {{ node: PlanNode, x: number, y: number, depth: number }} Placed  x, y: top-left corner
 * @typedef {{ from: Placed, to: Placed }} Edge  from a child up to its parent
 * @typedef {{ nodes: Placed[], edges: Edge[], width: number, height: number }} Layout
 */

export const NODE = { width: 196, height: 58, gapX: 20, gapY: 46, pad: 12 };

/**
 * @param {PlanNode} plan
 * @param {Partial<typeof NODE>} [size]
 * @returns {Layout}
 */
export function layoutTree(plan, size = {}) {
  const { width, height, gapX, gapY, pad } = { ...NODE, ...size };
  /** @type {Placed[]} */
  const nodes = [];
  /** @type {Edge[]} */
  const edges = [];
  let nextColumn = 0;
  let maxDepth = 0;

  /** @returns {Placed} */
  function place(node, depth) {
    maxDepth = Math.max(maxDepth, depth);
    const children = node.children.map((child) => place(child, depth + 1));
    const column = children.length ? (columnOf(children[0]) + columnOf(children.at(-1))) / 2 : nextColumn++;
    const placed = { node, depth, x: pad + column * (width + gapX), y: pad + depth * (height + gapY) };
    nodes.push(placed);
    for (const child of children) edges.push({ from: child, to: placed });
    return placed;
  }
  const columnOf = (p) => (p.x - pad) / (width + gapX);

  place(plan, 0);
  nodes.reverse(); // root first, like the plan
  return {
    nodes,
    edges,
    width: pad * 2 + nextColumn * width + Math.max(0, nextColumn - 1) * gapX,
    height: pad * 2 + (maxDepth + 1) * height + maxDepth * gapY,
  };
}

/** Line width for an edge: thicker when more rows flow along it (log scale, 1.5 to 7px). */
export function edgeWidth(rows) {
  if (!rows) return 1.5;
  return Math.min(7, 1.5 + Math.log10(rows + 1) * 1.6);
}
