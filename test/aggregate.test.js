// Aggregation pipeline (issue #20) on the Library and Shop samples. Expected answers are computed
// in plain JavaScript from the same documents.
import { describe, expect, it } from 'vitest';
import { DocError } from '../engine/document/errors.js';
import { run } from '../engine/document/execute.js';
import { SAMPLES } from '../samples/index.js';

/** @type {any} */
const library = { ...SAMPLES.library().document, name: 'library' };
/** @type {any} */
const shop = { ...SAMPLES.shop().document, name: 'shop' };
const { books, loans, members } = library.collections;
const { orders, customers } = shop.collections;
const agg = (db, pipeline, options) => run(db, `db.${pipeline}`, options)[0];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const byKey = (rows) => [...rows].sort((a, b) => (JSON.stringify(a._id) < JSON.stringify(b._id) ? -1 : 1));

describe('Library', () => {
  it('$match + $group + $sort: books per genre with average pages', () => {
    const r = agg(
      library,
      'books.aggregate([{ $match: { year: { $gte: 1950 } } }, { $group: { _id: "$genre", n: { $sum: 1 }, pages: { $avg: "$pages" } } }, { $sort: { n: -1, _id: 1 } }])',
    );
    const groups = Object.groupBy(
      books.filter((b) => b.year >= 1950),
      (b) => b.genre,
    );
    const expected = Object.entries(groups)
      .map(([g, bs]) => ({ _id: g, n: bs.length, pages: sum(bs.map((b) => b.pages)) / bs.length }))
      .sort((a, b) => b.n - a.n || (a._id < b._id ? -1 : 1));
    expect(r.documents).toEqual(expected);
  });

  it('$unwind embedded authors, then count books per author', () => {
    const r = agg(
      library,
      'books.aggregate([{ $unwind: "$authors" }, { $group: { _id: "$authors.name", books: { $sum: 1 } } }, { $sort: { books: -1, _id: 1 } }, { $limit: 3 }])',
    );
    const counts = {};
    for (const b of books) for (const a of b.authors) counts[a.name] = (counts[a.name] ?? 0) + 1;
    const expected = Object.entries(counts)
      .map(([name, n]) => ({ _id: name, books: n }))
      .sort((a, b) => b.books - a.books || (a._id < b._id ? -1 : 1))
      .slice(0, 3);
    expect(r.documents).toEqual(expected);
  });

  it('$lookup joins loans to members (the referencing style)', () => {
    const r = agg(
      library,
      'loans.aggregate([{ $match: { returned: null } }, { $lookup: { from: "members", localField: "member_id", foreignField: "_id", as: "member" } }, { $unwind: "$member" }, { $project: { _id: 1, name: "$member.name" } }])',
    );
    const expected = loans
      .filter((l) => l.returned == null)
      .map((l) => ({ _id: l._id, name: members.find((m) => m._id === l.member_id).name }));
    expect(r.documents).toEqual(expected);
  });

  it('$count, and $count over nothing returns no document (as in MongoDB)', () => {
    expect(
      agg(library, 'loans.aggregate([{ $match: { returned: null } }, { $count: "open" }])').documents,
    ).toEqual([{ open: loans.filter((l) => l.returned == null).length }]);
    expect(agg(library, 'loans.aggregate([{ $match: { _id: -1 } }, { $count: "open" }])').documents).toEqual(
      [],
    );
  });

  it('$group with _id: null is one group; $min/$max/$first/$last/$push/$addToSet', () => {
    const r = agg(
      library,
      'books.aggregate([{ $sort: { year: 1 } }, { $group: { _id: null, oldest: { $min: "$year" }, newest: { $max: "$year" }, first: { $first: "$title" }, last: { $last: "$title" }, genres: { $addToSet: "$genre" }, n: { $count: {} } } }])',
    );
    const sorted = [...books].sort((a, b) => a.year - b.year);
    expect(r.documents).toEqual([
      {
        _id: null,
        oldest: sorted[0].year,
        newest: sorted.at(-1).year,
        first: sorted[0].title,
        last: sorted.at(-1).title,
        genres: [...new Set(sorted.map((b) => b.genre))],
        n: books.length,
      },
    ]);
  });

  it('compound group keys', () => {
    const r = agg(
      library,
      'books.aggregate([{ $group: { _id: { genre: "$genre", modern: { $gte: ["$year", 2000] } }, n: { $sum: 1 } } }])',
    );
    expect(sum(r.documents.map((d) => d.n))).toBe(books.length);
    expect(Object.keys(r.documents[0]._id)).toEqual(['genre', 'modern']);
  });
});

describe('Shop', () => {
  it('$unwind line items, revenue per product, top 3', () => {
    const r = agg(
      shop,
      'orders.aggregate([{ $unwind: "$items" }, { $group: { _id: "$items.name", revenue: { $sum: { $multiply: ["$items.qty", "$items.unit_price"] } }, units: { $sum: "$items.qty" } } }, { $sort: { revenue: -1, _id: 1 } }, { $limit: 3 }])',
    );
    const revenue = {};
    for (const o of orders)
      for (const i of o.items) {
        revenue[i.name] ??= { revenue: 0, units: 0 };
        revenue[i.name].revenue += i.qty * i.unit_price;
        revenue[i.name].units += i.qty;
      }
    const expected = Object.entries(revenue)
      .map(([name, v]) => ({ _id: name, ...v }))
      .sort((a, b) => b.revenue - a.revenue || (a._id < b._id ? -1 : 1))
      .slice(0, 3);
    expect(r.documents).toEqual(expected);
  });

  it('$lookup customers, spend per city, with computed fields', () => {
    const r = agg(
      shop,
      'orders.aggregate([{ $lookup: { from: "customers", localField: "customer_id", foreignField: "_id", as: "c" } }, { $unwind: "$c" }, { $group: { _id: { $ifNull: ["$c.address.city", "unknown"] }, spent: { $sum: "$total" }, orders: { $sum: 1 } } }, { $project: { _id: 0, city: "$_id", spent: { $round: ["$spent", 2] }, orders: 1 } }])',
    );
    const groups = {};
    for (const o of orders) {
      const city = customers.find((c) => c._id === o.customer_id)?.address?.city ?? 'unknown';
      groups[city] ??= { spent: 0, orders: 0 };
      groups[city].spent += o.total;
      groups[city].orders++;
    }
    const expected = Object.entries(groups).map(([city, g]) => ({
      orders: g.orders,
      city,
      spent: Math.round(g.spent * 100) / 100,
    }));
    const key = (d) => d.city;
    expect([...r.documents].sort((a, b) => (key(a) < key(b) ? -1 : 1))).toEqual(
      expected.sort((a, b) => (key(a) < key(b) ? -1 : 1)),
    );
  });

  it('$project: include, exclude, computed, nested output, and missing stays missing', () => {
    const first = (stage) =>
      agg(shop, `customers.aggregate([{ $match: { _id: 1 } }, ${stage}])`).documents[0];
    const c = customers[0];
    expect(first('{ $project: { name: 1 } }')).toEqual({ _id: 1, name: c.name });
    expect(first('{ $project: { email: 0, address: 0 } }')).toEqual({
      _id: 1,
      name: c.name,
      signed_up: c.signed_up,
    });
    expect(
      first(
        '{ $project: { _id: 0, shout: { $toUpper: "$name" }, "where.city": "$address.city", nope: "$missing" } }',
      ),
    ).toEqual({
      shout: c.name.toUpperCase(),
      where: { city: c.address.city },
    });
  });
});

describe('$unwind details', () => {
  const db = /** @type {any} */ ({
    name: 't',
    collections: {
      x: [{ _id: 1, a: [1, 2] }, { _id: 2, a: [] }, { _id: 3 }, { _id: 4, a: 'one' }, { _id: 5, a: null }],
    },
    meta: { indexes: [] },
  });
  it('drops empty, missing and null unless preserveNullAndEmptyArrays; a single value is kept', () => {
    expect(agg(db, 'x.aggregate([{ $unwind: "$a" }])').documents).toEqual([
      { _id: 1, a: 1 },
      { _id: 1, a: 2 },
      { _id: 4, a: 'one' },
    ]);
    expect(
      agg(db, 'x.aggregate([{ $unwind: { path: "$a", preserveNullAndEmptyArrays: true } }])').documents.map(
        (d) => d._id,
      ),
    ).toEqual([1, 1, 2, 3, 4, 5]);
  });
});

describe('plan, stats and trace', () => {
  it('one node per stage; a leading $match uses an index; refs survive $group and $lookup', () => {
    const r = agg(
      library,
      'loans.aggregate([{ $match: { member_id: 3 } }, { $lookup: { from: "books", localField: "book_id", foreignField: "_id", as: "book" } }, { $group: { _id: "$member_id", n: { $sum: 1 } } }])',
      { trace: true },
    );
    const chain = [];
    for (let n = r.plan; n; n = n.children[0]) chain.push(`${n.id} ${n.op}`);
    // Library's _meta.json indexes loans.member_id, so the $match becomes IXSCAN → FETCH.
    expect(chain).toEqual(['n1 $group', 'n2 $lookup', 'n3 FETCH', 'n4 IXSCAN']);
    const mine = loans.filter((l) => l.member_id === 3);
    expect(r.stats.nodes).toMatchObject({
      n4: { rowsIn: mine.length, rowsOut: mine.length },
      n3: { rowsIn: mine.length, rowsOut: mine.length },
      n2: { rowsIn: mine.length, rowsOut: mine.length },
      n1: { rowsIn: mine.length, rowsOut: 1 },
    });
    expect(r.stats.indexUsed).toBe('member_id_1');
    expect(r.stats.examined).toBe(mine.length + books.length);
    const group = r.trace.steps.find((s) => s.node === 'n1');
    expect(group.refs.filter((ref) => ref.collection === 'books')).toHaveLength(mine.length);
    expect(group.reason).toBe(`group 3: ${mine.length} documents`);
  });

  it('without a usable index the pipeline starts with a COLLSCAN carrying the $match filter', () => {
    const r = agg(library, 'loans.aggregate([{ $match: { member_id: 3 } }, { $count: "n" }])', {
      index: false,
    });
    expect(r.plan.children[0]).toMatchObject({ op: 'COLLSCAN', detail: 'loans  filter: { member_id: 3 }' });
    expect(r.stats.examined).toBe(loans.length);
  });

  it('.explain() returns the plan without documents', () => {
    const r = agg(library, 'books.aggregate([{ $match: { year: 1999 } }, { $count: "n" }]).explain()');
    expect(r.explain).toBe(true);
    expect(r.documents).toBeUndefined();
    expect(r.plan.op).toBe('$count');
  });
});

describe('errors', () => {
  it.each([
    ['books.aggregate([{ $group: { n: { $sum: 1 } } }])', 'Stage 1 ($group): needs an _id: what to group by'],
    [
      'books.aggregate([{ $group: { _id: "$genre", n: { $total: 1 } } }])',
      'Stage 1 ($group): n needs one accumulator, like { $sum: "$qty" }',
    ],
    [
      'books.aggregate([{ $project: { title: 1, pages: 0 } }])',
      "Stage 1 ($project): can't mix excluding fields (0) with including or computing them (except _id: 0)",
    ],
    [
      'books.aggregate([{ $unwind: "authors" }])',
      'Stage 1 ($unwind): takes a field path like "$items", or { path: "$items", preserveNullAndEmptyArrays: true }',
    ],
    ['books.aggregate([{ $limit: 0 }])', 'Stage 1 ($limit): takes a whole number above 0'],
    [
      'books.aggregate([{ $lookup: { from: "authors" } }])',
      'Stage 1 ($lookup): takes { from, localField, foreignField, as }',
    ],
    [
      'books.aggregate([{ $count: "$n" }])',
      'Stage 1 ($count): takes the name of the output field, like "total"',
    ],
    ['books.aggregate([{ $project: { x: { $multiply: ["$title", 2] } } }])', 'needs numbers'],
    ['books.aggregate([{ $project: { x: { $size: "$title" } } }])', '$size needs an array, but got'],
    ['books.aggregate([{ $project: { x: { $bogus: 1 } } }])', 'Unknown expression operator $bogus'],
  ])('%s', (q, message) => {
    let error;
    try {
      agg(library, q);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DocError);
    expect(error.message).toContain(message);
  });
});

describe('results are copies', () => {
  it('changing aggregate output does not change the collection', () => {
    const r = agg(library, 'books.aggregate([{ $match: { _id: 1 } }])');
    r.documents[0].title = 'changed';
    expect(books[0].title).not.toBe('changed');
    expect(byKey(r.documents)).toHaveLength(1);
  });
});
