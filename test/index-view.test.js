// Index visualizer data (issue #27): index lists and trees whose node ids match a seek's path.
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as runDocument } from '../engine/document/execute.js';
import { indexTree, listIndexes } from '../engine/index-view.js';
import { run as runSql } from '../engine/relational/execute.js';
import { SAMPLES } from '../samples/index.js';
import { createApp } from '../server/app.js';
import { sampleDir } from './fixtures.js';

const library = SAMPLES.library();
const docDb = () => ({ ...SAMPLES.library().document, name: 'library' });

/** All nodes of a toJSON() tree by id, and each child's parent. */
function index(tree) {
  const nodes = new Map();
  const parent = new Map();
  const walk = (n) => {
    nodes.set(n.id, n);
    for (const c of n.children ?? []) {
      parent.set(c.id, n.id);
      walk(c);
    }
  };
  walk(tree.root);
  return { nodes, parent };
}

/** The seek stats of the first index node in a result. */
const seekOf = (result) => Object.values(result.stats.nodes).find((n) => n.seek).seek;

describe('listIndexes', () => {
  it('relational: implicit primary keys plus the workbook indexes', () => {
    const list = listIndexes('relational', library.relational);
    expect(list).toContainEqual({
      name: 'books_pkey',
      source: 'books',
      columns: ['id'],
      unique: true,
      implicit: true,
    });
    expect(list).toContainEqual(
      expect.objectContaining({ name: 'idx_books_year', source: 'books', columns: ['year'] }),
    );
  });

  it('document: _id_ per collection plus _meta.json indexes', () => {
    const list = listIndexes('document', docDb());
    expect(list).toContainEqual({
      name: '_id_',
      source: 'books',
      columns: ['_id'],
      unique: true,
      implicit: true,
    });
    expect(list).toContainEqual(
      expect.objectContaining({ name: 'year_1', source: 'books', columns: ['year'] }),
    );
    expect(list.filter((i) => i.name === '_id_')).toHaveLength(Object.keys(docDb().collections).length);
  });
});

describe.each([
  [
    'relational',
    () => runSql(library.relational, 'SELECT * FROM books WHERE year BETWEEN 1980 AND 1999').at(-1),
    library.relational,
  ],
  [
    'document',
    () => runDocument(docDb(), 'db.books.find({ year: { $gte: 1980, $lte: 1999 } })').at(-1),
    docDb(),
  ],
])('%s: the tree matches the seek', (model, query, /** @type {any} */ db) => {
  const result = query();
  const seek = seekOf(result);
  const view = indexTree(/** @type {any} */ (model), db, seek.source, seek.index);

  it('the seek names its index and source', () => {
    expect(seek).toMatchObject({
      index: model === 'relational' ? 'idx_books_year' : 'year_1',
      source: 'books',
    });
    expect(view.rows).toBe(
      model === 'relational'
        ? db.tables.find((t) => t.name === 'books').rows.length
        : db.collections.books.length,
    );
  });

  it('the path walks from the root down parent to child, ending at the first leaf walked', () => {
    const { nodes, parent } = index(view.tree);
    expect(seek.path[0]).toBe(view.tree.root.id);
    for (let i = 1; i < seek.path.length; i++) expect(parent.get(seek.path[i])).toBe(seek.path[i - 1]);
    expect(nodes.get(seek.path.at(-1)).leaf).toBe(true);
    expect(seek.leaves[0]).toBe(seek.path.at(-1));
    expect(seek.path).toHaveLength(seek.height);
  });

  it('the leaves walked are consecutive along the leaf links', () => {
    const { nodes } = index(view.tree);
    for (let i = 1; i < seek.leaves.length; i++)
      expect(nodes.get(seek.leaves[i - 1]).next).toBe(seek.leaves[i]);
  });

  it('the rows the seek read are the ones its leaves point at, in range', () => {
    const { nodes } = index(view.tree);
    const pointed = seek.leaves.flatMap((id) => {
      const leaf = nodes.get(id);
      return leaf.keys.flatMap((k, i) => (k[0] >= 1980 && k[0] <= 1999 ? leaf.rows[i] : []));
    });
    expect(pointed.length).toBe(result.stats.returned);
  });
});

it('documents: ids turn positions into _ids', () => {
  const db = docDb();
  const view = indexTree('document', db, 'books', '_id_');
  expect(view.ids).toEqual(db.collections.books.map((d) => d._id));
  expect(indexTree('document', db, 'books', 'nope')).toBeNull();
});

describe('API', () => {
  let dir;
  let app;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
    await cp(await sampleDir(), dir, { recursive: true });
    app = createApp({ dataDir: dir });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('lists indexes and serves one tree, for both models', async () => {
    const list = await (await app.request('/api/relational/library/indexes')).json();
    expect(list.indexes.map((i) => i.name)).toContain('idx_books_year');
    const tree = await (await app.request('/api/relational/library/indexes/books/idx_books_year')).json();
    expect(tree).toMatchObject({ name: 'idx_books_year', source: 'books', columns: ['year'], rows: 60 });
    expect(tree.tree.root.id).toMatch(/^b\d+$/);
    const doc = await (await app.request('/api/document/library/indexes/books/year_1')).json();
    expect(doc.ids).toHaveLength(doc.rows);
  });

  it('404 for an unknown index or database', async () => {
    expect((await app.request('/api/relational/library/indexes/books/nope')).status).toBe(404);
    expect((await app.request('/api/document/nowhere/indexes')).status).toBe(404);
  });
});

describe('tree layout and the race (web)', async () => {
  const { layoutBTree, formatKey } = await import('../web/src/index/tree-layout.js');
  const { progressAt, seekSteps } = await import('../web/src/index/demo.js');
  const { BTree } = await import('../engine/relational/btree.js');

  // 10,000 rows make thousands of leaves: far too many to draw.
  const rows = Array.from({ length: 10000 }, (_, i) => ({ n: i }));
  const tree = BTree.build(rows, ['n']).toJSON();
  const big = BTree.build(rows, ['n']).range({ low: [5000], high: [5010] });

  it('a wide level keeps the seek visible and counts the rest in gaps', () => {
    const focus = new Set([...big.path, ...big.leaves]);
    const layout = layoutBTree(tree, focus);
    const drawn = new Set(layout.items.flatMap((i) => (i.kind === 'node' ? [i.node.id] : [])));
    for (const id of focus) expect(drawn.has(id), id).toBe(true);
    // every node is either drawn or inside a gap
    let total = 0;
    for (let level = [tree.root]; level.length; level = level.flatMap((n) => n.children ?? []))
      total += level.length;
    const gaps = layout.items.reduce((sum, i) => sum + (i.kind === 'gap' ? i.count : 0), 0);
    expect(drawn.size + gaps).toBe(total);
    // no two items on a level overlap
    const byLevel = Object.groupBy(layout.items, (i) => i.y);
    for (const items of Object.values(byLevel)) {
      for (let k = 1; k < items.length; k++)
        expect(items[k].x).toBeGreaterThanOrEqual(items[k - 1].x + items[k - 1].w);
    }
    expect(
      layout.links
        .filter((l) => focus.has(l.from.node.id) && focus.has(l.to.node.id))
        .every((l) => l.adjacent),
    ).toBe(true);
  });

  it('a small tree is drawn whole', () => {
    const small = BTree.build(rows.slice(0, 20), ['n']).toJSON();
    expect(layoutBTree(small).items.every((i) => i.kind === 'node')).toBe(true);
  });

  it('keys read naturally', () => {
    expect(formatKey([1999])).toBe('1999');
    expect(formatKey([1999, 'Dune'])).toBe('1999·"Dune"');
    expect(formatKey(['A very long title indeed'])).toBe('"A very long…"');
  });

  it('on one clock the seek finishes long before the scan', () => {
    const steps = seekSteps(big, big.rows);
    expect(steps.map((s) => s.type).slice(0, big.path.length)).toEqual([
      ...Array(big.path.length - 1).fill('node'),
      'leaf',
    ]);
    const end = progressAt(steps, 10000, steps.length);
    expect(end).toMatchObject({ seekDone: true, seekRowsRead: 11, scanDone: false });
    expect(end.scanRead).toBe(steps.length);
    expect(progressAt(steps, 10000, 0)).toMatchObject({ seekRowsRead: 0, scanRead: 0, current: null });
    expect(progressAt(steps, 10000, 10000).scanDone).toBe(true);
  });
});
