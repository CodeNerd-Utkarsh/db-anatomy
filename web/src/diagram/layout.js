// Auto-layout for relationship diagrams (FR-VIS-4): columns by how tables depend on each other.
//
//   column 0: tables nothing they point at (authors, members)   ← referenced
//   column 1: tables pointing only at column 0 (books → ?, loans → books, members)
//   …
//
// Each table goes one column right of the furthest table it references, so every link points
// left. Inside a column, tables are first ordered by the average position of the tables they link
// to; then small columns (up to 6 tables) try every order and keep the one with fewest crossings.

export const BOX = { width: 210, header: 34, row: 20, pad: 8, gapX: 90, gapY: 28, margin: 16 };

/**
 * @param {import('./model.js').DiagramModel} model
 * @returns {{ positions: Map<string, { x: number, y: number, width: number, height: number }>, width: number, height: number, crossings: number }}
 *   crossings: links that still cross (between the same two columns)
 */
export function layoutDiagram(model) {
  const ids = model.boxes.map((b) => b.id);
  const targets = new Map(ids.map((id) => [id, new Set()]));
  for (const l of model.links) if (l.from.box !== l.to.box) targets.get(l.from.box)?.add(l.to.box);

  // Column: 1 + the furthest column among the tables it references (cycles are cut).
  const column = new Map();
  const visiting = new Set();
  const columnOf = (id) => {
    if (column.has(id)) return column.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const c = Math.max(-1, ...[...targets.get(id)].map(columnOf)) + 1;
    visiting.delete(id);
    column.set(id, c);
    return c;
  };
  ids.forEach(columnOf);

  // Pull tables right, next to their nearest referrer, so no link has to jump a column (and run
  // behind the boxes in between): members, referenced only by loans, sits just left of loans.
  const referrers = new Map(ids.map((id) => [id, []]));
  for (const [from, set] of targets) for (const to of set) referrers.get(to).push(from);
  for (const id of [...ids].sort((a, b) => column.get(b) - column.get(a))) {
    const refs = referrers.get(id);
    if (refs.length === 0) continue;
    const limit = Math.min(...refs.map((r) => column.get(r))) - 1; // left of every referrer
    if (limit > column.get(id)) column.set(id, limit);
  }

  const columns = [];
  for (const id of ids) (columns[column.get(id)] ??= []).push(id);

  // Order inside columns by the barycentre of linked tables in neighbouring columns.
  const neighbours = new Map(ids.map((id) => [id, new Set()]));
  for (const l of model.links) {
    if (l.from.box === l.to.box) continue;
    neighbours.get(l.from.box)?.add(l.to.box);
    neighbours.get(l.to.box)?.add(l.from.box);
  }
  const indexIn = () =>
    new Map(columns.flatMap((col) => col.map((id, i) => [id, i / Math.max(1, col.length - 1)])));
  for (let sweep = 0; sweep < 2; sweep++) {
    for (const col of columns) {
      const at = indexIn();
      const score = (id) => {
        const near = [...neighbours.get(id)].map((n) => at.get(n));
        return near.length ? near.reduce((a, b) => a + b, 0) / near.length : at.get(id);
      };
      col.sort((a, b) => score(a) - score(b));
    }
  }

  // Sizes, then stack each column and centre the columns vertically.
  const boxOf = new Map(model.boxes.map((b) => [b.id, b]));
  const heightOf = (id) => BOX.header + boxOf.get(id).rows.length * BOX.row + BOX.pad;
  const columnHeight = (col) => col.reduce((h, id) => h + heightOf(id), 0) + (col.length - 1) * BOX.gapY;
  const place = () => {
    const tallest = Math.max(0, ...columns.map(columnHeight));
    const positions = new Map();
    columns.forEach((col, c) => {
      let y = BOX.margin + (tallest - columnHeight(col)) / 2;
      for (const id of col) {
        const height = heightOf(id);
        positions.set(id, { x: BOX.margin + c * (BOX.width + BOX.gapX), y, width: BOX.width, height });
        y += height + BOX.gapY;
      }
    });
    return { positions, tallest };
  };

  // Small columns: try every order and keep the one whose links cross least, counted row by row
  // (a table whose book_id is above its author_id wants books above authors).
  const rowIndex = (box, key) =>
    Math.max(
      0,
      boxOf.get(box).rows.findIndex((r) => r.key === key),
    );
  const crossings = () => {
    const { positions } = place();
    const segs = model.links
      .filter((l) => l.from.box !== l.to.box)
      .map((l) => {
        const a = positions.get(l.from.box);
        const b = positions.get(l.to.box);
        return {
          ca: a.x,
          cb: b.x,
          ya: rowY(a, rowIndex(l.from.box, l.from.row)),
          yb: rowY(b, rowIndex(l.to.box, l.to.row)),
        };
      });
    let n = 0;
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const s = segs[i];
        const t = segs[j];
        if (s.ca !== t.ca || s.cb !== t.cb || s.yb === t.yb || s.ya === t.ya) continue;
        if (Math.sign(s.ya - t.ya) !== Math.sign(s.yb - t.yb)) n++;
      }
    }
    return n;
  };
  for (let sweep = 0; sweep < 2; sweep++) {
    columns.forEach((col, c) => {
      if (col.length < 2 || col.length > 6) return;
      let best = [...col];
      let bestScore = crossings();
      for (const order of permutations(col)) {
        columns[c] = order;
        const score = crossings();
        if (score < bestScore) {
          best = order;
          bestScore = score;
        }
      }
      columns[c] = best;
    });
  }

  const { positions, tallest } = place();
  const crossed = crossings();
  return {
    crossings: crossed,
    positions,
    width: BOX.margin * 2 + columns.length * BOX.width + Math.max(0, columns.length - 1) * BOX.gapX,
    height: BOX.margin * 2 + tallest,
  };
}

/** The y of a row's middle inside its box. */
export const rowY = (pos, index) => pos.y + BOX.header + index * BOX.row + BOX.row / 2;

/** Every order of a short list. */
function permutations(list) {
  if (list.length <= 1) return [list];
  return list.flatMap((item, i) =>
    permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}
