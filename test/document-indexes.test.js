// Document indexes and explain (issue #21): createIndex/dropIndex, COLLSCAN vs IXSCAN.
import { beforeEach, describe, expect, it } from 'vitest';
import { DocError } from '../engine/document/errors.js';
import { run } from '../engine/document/execute.js';
import { SAMPLES } from '../samples/index.js';

/** @type {any} */
let db;
beforeEach(() => {
  db = { ...SAMPLES.library().document, name: 'library' };
});
const go = (q, options) => run(db, q, options)[0];
/** The bottom of the plan (the access stage) and the one above it. */
const access = (plan) => {
  const chain = [];
  for (let n = plan; n; n = n.children[0]) chain.push(n);
  return chain.slice(-2).reverse();
};
const ids = (r) => r.documents.map((d) => d._id).sort((a, b) => a - b);

describe('same query with and without an index', () => {
  it('COLLSCAN reads every document; after createIndex, IXSCAN reads only the matches', () => {
    const { books } = db.collections;
    const pages = books[0].pages;
    const query = `db.books.find({ pages: ${pages} })`;
    const expected = books.filter((b) => b.pages === pages).map((b) => b._id);

    const before = go(`${query}.explain()`);
    expect(access(before.plan)[0]).toMatchObject({
      op: 'COLLSCAN',
      detail: `books  filter: { pages: ${pages} }`,
    });
    expect(before.stats).toMatchObject({ examined: books.length, indexUsed: null });

    expect(go('db.books.createIndex({ pages: 1 })')).toMatchObject({
      message: 'Created index pages_1 on books',
      changed: true,
      name: 'pages_1',
    });

    const after = go(`${query}.explain()`);
    const [ixscan, fetch] = access(after.plan);
    expect(ixscan).toMatchObject({ op: 'IXSCAN', detail: `books  pages_1  pages = ${pages}` });
    expect(fetch).toMatchObject({ op: 'FETCH', detail: `filter: { pages: ${pages} }` });
    expect(after.stats).toMatchObject({
      examined: expected.length,
      returned: expected.length,
      indexUsed: 'pages_1',
    });
    expect(after.stats.nodes[ixscan.id].seek.path.length).toBe(after.stats.nodes[ixscan.id].seek.height);

    expect(ids(go(query))).toEqual(expected);
    expect(go(query, { index: false }).stats.examined).toBe(books.length); // forced scan, same answer
    expect(ids(go(query, { index: false }))).toEqual(expected);
  });
});

describe('which index is used', () => {
  it.each([
    ['{ year: 1999 }', 'year_1  year = 1999'],
    ['{ year: { $gte: 1990, $lt: 2000 } }', 'year_1  year [1990, 2000)'],
    ['{ year: { $gt: 2010 } }', 'year_1  year (2010, MaxKey]'],
    ['{ $and: [{ year: { $lte: 1950 } }, { genre: "Poetry" }] }', 'year_1  year [MinKey, 1950]'],
    ['{ _id: 5 }', '_id_  _id = 5'],
    ['{ year: { $gt: 1900 }, _id: 5 }', '_id_  _id = 5'], // unique equality beats a range
    ['{ isbn: "x" }', 'isbn_1  isbn = "x"'],
  ])('%s → %s', (filter, detail) => {
    const [first] = access(go(`db.books.find(${filter})`).plan);
    expect(first.op).toBe('IXSCAN');
    expect(first.detail).toBe(`books  ${detail}`);
  });

  it.each([
    ['{ genre: "Poetry" }', 'no index on genre'],
    ['{ $or: [{ year: 1999 }, { year: 2000 }] }', '$or'],
    ['{ year: null }', 'null'],
    ['{ year: { $ne: 1999 } }', '$ne'],
    ['{ year: { $in: [1999, 2000] } }', '$in'],
  ])('%s → COLLSCAN (%s)', (filter) => {
    expect(access(go(`db.books.find(${filter})`).plan)[0].op).toBe('COLLSCAN');
  });

  it('every result matches the plain scan, for a spread of ranges', () => {
    for (const filter of [
      '{ year: { $gte: 1980 } }',
      '{ year: { $lt: 1960, $gt: 1940 } }',
      '{ year: { $gte: 2030 } }',
      '{ _id: { $lte: 10 } }',
    ]) {
      expect(ids(go(`db.books.find(${filter})`))).toEqual(
        ids(go(`db.books.find(${filter})`, { index: false })),
      );
    }
  });
});

describe('multikey and compound indexes', () => {
  it('an index on an array field has a key per element', () => {
    go('db.members.updateMany({ _id: { $lte: 3 } }, { $set: { tags: ["a", "b"] } })');
    go('db.members.updateOne({ _id: 4 }, { $set: { tags: ["b", "b", "c"] } })');
    go('db.members.createIndex({ tags: 1 })');
    const r = go('db.members.find({ tags: "b" })');
    expect(access(r.plan)[0].op).toBe('IXSCAN');
    expect(ids(r)).toEqual([1, 2, 3, 4]); // document 4 once, though "b" appears twice
  });

  it('compound indexes serve their first field; directions give the name', () => {
    expect(go('db.loans.createIndex({ book_id: 1, loaned: -1 })').name).toBe('book_id_1_loaned_-1');
    expect(access(go('db.loans.find({ book_id: 14 })').plan)[0].detail).toBe(
      'loans  book_id_1_loaned_-1  book_id = 14',
    );
    expect(access(go('db.loans.find({ loaned: "2025-01-01" })').plan)[0].op).toBe('COLLSCAN');
    expect(db.meta.indexes.at(-1)).toEqual({
      collection: 'loans',
      fields: ['book_id', 'loaned'],
      unique: false,
      directions: [1, -1],
    });
  });

  it('an index works inside an aggregate that starts with $match', () => {
    const r = go('db.books.aggregate([{ $match: { year: 1999 } }, { $count: "n" }])');
    expect(r.stats.indexUsed).toBe('year_1');
  });
});

describe('createIndex and dropIndex', () => {
  it('creating the same index again does nothing; a custom name is kept', () => {
    expect(go('db.books.createIndex({ year: 1 })')).toMatchObject({
      changed: false,
      message: 'Index year_1 already exists on books',
    });
    expect(go('db.books.createIndex({ title: 1 }, { name: "by_title" })').name).toBe('by_title');
    expect(access(go('db.books.find({ title: "x" })').plan)[0].detail).toBe('books  by_title  title = "x"');
  });

  it('a unique index is refused when the data already has duplicates', () => {
    const genre = db.collections.books[0].genre;
    const e = (() => {
      try {
        go('db.books.createIndex({ genre: 1 }, { unique: true })');
      } catch (err) {
        return err;
      }
    })();
    expect(e).toBeInstanceOf(DocError);
    expect(e.message).toMatch(
      new RegExp(
        `^Can't create unique index genre_1: documents \\d+ and \\d+ both have genre = "${genre}"|^Can't create unique index genre_1`,
      ),
    );
    expect(db.meta.indexes.some((i) => i.fields[0] === 'genre')).toBe(false);
  });

  it('a new unique index is enforced on later writes', () => {
    go('db.members.createIndex({ email: 1 }, { unique: true })');
    const email = db.collections.members[0].email;
    expect(() => go(`db.members.insertOne({ email: ${JSON.stringify(email)} })`)).toThrow(/Duplicate key/);
  });

  it('dropIndex by name or keys; _id_ stays; unknown names list the indexes', () => {
    expect(go("db.books.dropIndex('year_1')")).toMatchObject({
      changed: true,
      message: 'Dropped index year_1 from books',
    });
    expect(access(go('db.books.find({ year: 1999 })').plan)[0].op).toBe('COLLSCAN');
    expect(go('db.books.dropIndex({ isbn: 1 })').name).toBe('isbn_1');
    expect(() => go("db.books.dropIndex('_id_')")).toThrow("The _id_ index can't be dropped");
    expect(() => go("db.books.dropIndex('nope')")).toThrow('No index nope on books');
  });
});
