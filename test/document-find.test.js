// find: filters, projection, sort, limit, dot-paths (issue #18).
// A small fixture with the tricky cases (missing fields, nulls, arrays, nested arrays, mixed types),
// then the same features against the Library and Shop samples.
import { describe, expect, it } from 'vitest';
import { run } from '../engine/document/execute.js';
import { SAMPLES } from '../samples/index.js';

const DOCS = [
  {
    _id: 1,
    n: 5,
    s: 'apple',
    tags: ['red', 'fruit'],
    a: { b: 1, c: [1, 2] },
    items: [{ qty: 1 }, { qty: 9 }],
  },
  { _id: 2, n: 10, s: 'banana', tags: ['yellow', 'fruit'], a: { b: 2 }, items: [{ qty: 3 }] },
  { _id: 3, n: null, s: 'cherry', tags: [], a: { b: null } },
  { _id: 4, s: 'date', tags: 'single', items: [] },
  { _id: 5, n: '7', s: 'Elder', tags: [['nested']], a: { b: 3, c: 5 } },
];
/** @type {any} */
const db = { name: 't', collections: { things: DOCS }, meta: { indexes: [], validators: {} } };
const ids = (filter) => run(db, `db.things.find(${filter})`)[0].documents.map((d) => d._id);

describe('filter operators', () => {
  it.each([
    // equality
    ['{}', [1, 2, 3, 4, 5]],
    ['{ n: 5 }', [1]],
    ['{ n: "7" }', [5]],
    ['{ n: 7 }', []],
    ['{ n: null }', [3, 4]], // null matches missing too
    ['{ s: "Elder" }', [5]],
    // comparisons stay within a kind
    ['{ n: { $gt: 5 } }', [2]],
    ['{ n: { $gte: 5 } }', [1, 2]],
    ['{ n: { $lt: 10 } }', [1]],
    ['{ n: { $lte: 10, $gt: 5 } }', [2]],
    ['{ n: { $gt: "0" } }', [5]],
    ['{ s: { $gte: "b", $lt: "d" } }', [2, 3]],
    ['{ n: { $eq: 5 } }', [1]],
    ['{ n: { $ne: 5 } }', [2, 3, 4, 5]],
    ['{ n: { $in: [5, 10] } }', [1, 2]],
    ['{ n: { $in: [null] } }', [3, 4]],
    ['{ n: { $nin: [5, 10] } }', [3, 4, 5]],
    // $exists
    ['{ n: { $exists: true } }', [1, 2, 3, 5]],
    ['{ n: { $exists: false } }', [4]],
    ['{ "a.c": { $exists: true } }', [1, 5]],
    // $not
    ['{ n: { $not: { $gt: 5 } } }', [1, 3, 4, 5]],
    // logical
    ['{ $or: [{ n: 5 }, { s: "date" }] }', [1, 4]],
    ['{ $and: [{ n: { $gt: 1 } }, { n: { $lt: 8 } }] }', [1]],
    ['{ $or: [{ n: 5 }, { n: 10 }], s: "banana" }', [2]],
    // dot-paths
    ['{ "a.b": 2 }', [2]],
    ['{ "a.b": null }', [3, 4]],
    ['{ "a.b": { $gte: 2 } }', [2, 5]],
    ['{ a: { b: 2 } }', [2]], // exact embedded document
    ['{ a: { b: 1 } }', []], // { b: 1, c: [1,2] } is not exactly { b: 1 }
    // arrays: any element matches
    ['{ tags: "fruit" }', [1, 2]],
    ['{ tags: "single" }', [4]],
    ['{ tags: ["red", "fruit"] }', [1]], // the whole array
    ['{ tags: ["fruit", "red"] }', []], // order matters for whole arrays
    ['{ tags: ["nested"] }', [5]], // an element equal to the array
    ['{ tags: { $in: ["red", "yellow"] } }', [1, 2]],
    ['{ tags: [] }', [3]],
    ['{ "a.c": 2 }', [1]],
    ['{ "a.c": { $gt: 4 } }', [5]],
    ['{ "a.c.0": 1 }', [1]], // array position
    // through arrays of documents
    ['{ "items.qty": 9 }', [1]],
    ['{ "items.qty": { $gt: 2 } }', [1, 2]],
    ['{ "items.qty": { $exists: true } }', [1, 2]],
    ['{ "items.qty": { $lt: 2, $gt: 8 } }', [1]], // different elements may satisfy each (MongoDB does the same)
  ])('%s', (filter, expected) => {
    expect(ids(filter)).toEqual(expected);
  });

  it('discards say which condition failed', () => {
    const { trace } = /** @type {any} */ (
      run(db, 'db.things.find({ n: { $gt: 5 }, s: "banana" })', { trace: true })[0]
    );
    const reasons = Object.fromEntries(
      trace.steps.filter((s) => s.kind === 'discard').map((s) => [s.ref.id, s.reason]),
    );
    expect(reasons).toEqual({
      1: 'n 5 is not $gt 5',
      3: 'n null is not $gt 5',
      4: 'n is missing, so it is not $gt 5',
      5: 'n "7" is not $gt 5',
    });
  });
});

describe('projection', () => {
  const first = (q) => run(db, q)[0].documents[0];
  it.each([
    ['db.things.find({ _id: 1 }, { s: 1 })', { _id: 1, s: 'apple' }],
    ['db.things.find({ _id: 1 }, { s: 1, _id: 0 })', { s: 'apple' }],
    ['db.things.find({ _id: 1 }, { "a.b": 1 })', { _id: 1, a: { b: 1 } }],
    ['db.things.find({ _id: 1 }, { "items.qty": 1 })', { _id: 1, items: [{ qty: 1 }, { qty: 9 }] }],
    ['db.things.find({ _id: 2 }, { tags: 0, items: 0, a: 0 })', { _id: 2, n: 10, s: 'banana' }],
    [
      'db.things.find({ _id: 1 }, { "a.c": 0, tags: 0, items: 0, n: 0 })',
      { _id: 1, s: 'apple', a: { b: 1 } },
    ],
    ['db.things.find({ _id: 4 }, { n: 1 })', { _id: 4 }],
    ['db.things.find({ _id: 4 }, { _id: 0 })', { s: 'date', tags: 'single', items: [] }],
  ])('%s', (q, expected) => {
    expect(first(q)).toEqual(expected);
  });

  it('returns copies: changing a result does not change the collection', () => {
    first('db.things.find({ _id: 1 })').a.b = 99;
    expect(DOCS[0].a.b).toBe(1);
  });
});

describe('sort, skip, limit', () => {
  const order = (q) => run(db, q)[0].documents.map((d) => d._id);
  it.each([
    ['db.things.find().sort({ n: 1 })', [3, 4, 1, 2, 5]], // null and missing sort together (stable), then numbers, then text
    ['db.things.find().sort({ n: -1 })', [5, 2, 1, 3, 4]],
    ['db.things.find().sort({ s: 1 })', [5, 1, 2, 3, 4]], // "Elder" < "apple": uppercase first, like MongoDB's default
    ['db.things.find().sort({ "a.b": -1, _id: 1 })', [5, 2, 1, 3, 4]],
    ['db.things.find({ "items.qty": { $exists: true } }).sort({ "items.qty": 1 })', [1, 2]], // smallest element: 1 vs 3
    ['db.things.find({ "items.qty": { $exists: true } }).sort({ "items.qty": -1 })', [1, 2]], // largest: 9 vs 3
    ['db.things.find().sort({ _id: -1 }).skip(1).limit(2)', [4, 3]],
    ['db.things.find().limit(0)', [1, 2, 3, 4, 5]], // 0 = no limit
    ['db.things.find().skip(10)', []],
  ])('%s', (q, expected) => {
    expect(order(q)).toEqual(expected);
  });

  it('findOne returns at most one document; countDocuments counts', () => {
    expect(run(db, 'db.things.findOne({ tags: "fruit" })')[0].documents.map((d) => d._id)).toEqual([1]);
    expect(run(db, 'db.things.countDocuments({ tags: "fruit" })')[0].count).toBe(2);
    expect(run(db, 'db.nothing.countDocuments()')[0].count).toBe(0);
  });
});

describe('plan, stats and trace', () => {
  it('builds MongoDB-style stages with counts', () => {
    /** @type {any} */
    const r = run(db, 'db.things.find({ n: { $gte: 5 } }, { s: 1 }).sort({ n: -1 }).skip(1).limit(1)', {
      trace: true,
    })[0];
    const chain = [];
    for (let node = r.plan; node; node = node.children[0])
      chain.push(`${node.id} ${node.op}: ${node.detail}`);
    expect(chain).toEqual([
      'n1 PROJECTION: s',
      'n2 LIMIT: 1',
      'n3 SKIP: 1',
      'n4 SORT: n -1',
      'n5 COLLSCAN: things  filter: { n: { $gte: 5 } }',
    ]);
    expect(r.stats).toMatchObject({ examined: 5, returned: 1, indexUsed: null });
    expect(r.stats.nodes).toEqual({
      n5: { rowsIn: 5, rowsOut: 2 },
      n4: { rowsIn: 2, rowsOut: 2 },
      n3: { rowsIn: 2, rowsOut: 1 },
      n2: { rowsIn: 1, rowsOut: 1 },
      n1: { rowsIn: 1, rowsOut: 1 },
    });
    expect(r.trace).toMatchObject({ version: 1, engine: 'document', truncated: false });
    expect(r.trace.steps.filter((s) => s.kind === 'read').map((s) => s.ref)).toEqual(
      DOCS.map((d) => ({ collection: 'things', id: d._id })),
    );
    expect(r.trace.steps.find((s) => s.reason === 'skipped by skip()').ref.id).toBe(2);
  });
});

describe('against the samples', () => {
  /** @type {any} */
  const library = { ...SAMPLES.library().document, name: 'library' };
  /** @type {any} */
  const shop = { ...SAMPLES.shop().document, name: 'shop' };
  const { books, members } = library.collections;

  it('range on year, sorted, projected', () => {
    const r = run(
      library,
      'db.books.find({ year: { $gte: 1990, $lt: 2000 } }, { title: 1, year: 1, _id: 0 }).sort({ year: 1, title: 1 })',
    )[0];
    const expected = books
      .filter((b) => b.year >= 1990 && b.year < 2000)
      .sort((a, b) => a.year - b.year || (a.title < b.title ? -1 : 1))
      .map((b) => ({ title: b.title, year: b.year }));
    expect(r.documents).toEqual(expected);
  });

  it('dot-path into embedded authors (array of objects)', () => {
    const name = books[0].authors[0].name;
    const r = run(library, `db.books.countDocuments({ "authors.name": ${JSON.stringify(name)} })`)[0];
    expect(r.count).toBe(books.filter((b) => b.authors.some((a) => a.name === name)).length);
  });

  it('missing nested field: members without an address city', () => {
    const r = run(library, 'db.members.countDocuments({ "address.city": null })')[0];
    expect(r.count).toBe(members.filter((m) => m.address?.city == null).length);
  });

  it('orders with any line of qty 5 or more, shipped or paid', () => {
    const r = run(
      shop,
      'db.orders.find({ "items.qty": { $gte: 5 }, status: { $in: ["shipped", "paid"] } })',
    )[0];
    const expected = shop.collections.orders.filter(
      (o) => o.items.some((i) => i.qty >= 5) && ['shipped', 'paid'].includes(o.status),
    );
    expect(r.documents.map((d) => d._id)).toEqual(expected.map((o) => o._id));
  });
});
