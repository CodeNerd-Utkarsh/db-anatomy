// Document writes (issue #19): insert, update operators, upsert, delete; single-document atomicity.
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DocError } from '../engine/document/errors.js';
import { run } from '../engine/document/execute.js';
import { createApp } from '../server/app.js';
import { sampleDir } from './fixtures.js';

/** @type {any} */
let db;
beforeEach(() => {
  db = {
    name: 't',
    collections: {
      people: [
        { _id: 1, name: 'Ada', age: 36, tags: ['math'], address: { city: 'London' } },
        { _id: 2, name: 'Alan', age: 41, tags: ['math', 'logic'], scores: [3, 8, 1] },
        { _id: 3, name: 'Grace', age: 'unknown', tags: 'navy' },
      ],
    },
    meta: { indexes: [{ collection: 'people', fields: ['name'], unique: true }], validators: {} },
  };
});
const go = (q) => run(db, q)[0];
const doc = (id) => db.collections.people.find((d) => d._id === id);
function failure(q) {
  try {
    run(db, q);
  } catch (e) {
    if (e instanceof DocError) return e;
    throw e;
  }
  throw new Error(`expected ${q} to fail`);
}

describe('insert', () => {
  it('insertOne adds a document, generating the next _id', () => {
    const r = go("db.people.insertOne({ name: 'Edsger' })");
    expect(r).toMatchObject({ message: 'Inserted 1 document into people', changed: true, insertedIds: [4] });
    expect(doc(4)).toEqual({ _id: 4, name: 'Edsger' });
    expect(r.changes).toEqual([
      { collection: 'people', kind: 'insert', before: null, after: { _id: 4, name: 'Edsger' } },
    ]);
  });

  it('insertMany into a new collection creates it, with ObjectId-style ids', () => {
    const r = go('db.notes.insertMany([{ text: "a" }, { text: "b" }])');
    expect(r.insertedIds).toHaveLength(2);
    expect(db.collections.notes.map((d) => d.text)).toEqual(['a', 'b']);
    expect(String(r.insertedIds[0])).toMatch(/^[0-9a-f]{24}$/);
  });

  it('a duplicate _id or unique field is refused', () => {
    expect(failure("db.people.insertOne({ _id: 2, name: 'X' })")).toMatchObject({
      code: 'duplicate',
      message: 'Duplicate key: the document has _id = 2, which document 2 already has',
    });
    expect(failure("db.people.insertOne({ name: 'Ada' })").message).toBe(
      'Duplicate key: the document has name = "Ada", which document 1 already has',
    );
  });

  it('insertMany stops at the first error and keeps the ones before it (like MongoDB)', () => {
    const e = failure("db.people.insertMany([{ name: 'P' }, { name: 'Q' }, { name: 'Ada' }, { name: 'R' }])");
    expect(e.message).toMatch(/^Duplicate key: document 3 has name/);
    expect(e.completed.map((c) => c.after.name)).toEqual(['P', 'Q']);
    expect(e.changed).toBe(true);
    expect(db.collections.people.map((d) => d.name)).toEqual(['Ada', 'Alan', 'Grace', 'P', 'Q']);
  });
});

describe('update operators', () => {
  it.each([
    ['{ $set: { age: 37 } }', { age: 37 }],
    ['{ $set: { "address.city": "Paris", "address.zip": "75" } }', { address: { city: 'Paris', zip: '75' } }],
    ['{ $set: { "meta.first.seen": 1 } }', { meta: { first: { seen: 1 } } }],
    ['{ $unset: { address: "" } }', { address: undefined }],
    ['{ $unset: { "address.city": 1 } }', { address: {} }],
    ['{ $inc: { age: 1 } }', { age: 37 }],
    ['{ $inc: { age: -6, visits: 2 } }', { age: 30, visits: 2 }],
    ['{ $push: { tags: "logic" } }', { tags: ['math', 'logic'] }],
    ['{ $push: { tags: { $each: ["a", "b"] } } }', { tags: ['math', 'a', 'b'] }],
    ['{ $push: { pets: "cat" } }', { pets: ['cat'] }],
    ['{ $pull: { tags: "math" } }', { tags: [] }],
    ['{ $set: { "tags.0": "maths" } }', { tags: ['maths'] }],
  ])('%s', (update, expected) => {
    const r = go(`db.people.updateOne({ _id: 1 }, ${update})`);
    expect(r).toMatchObject({ matched: 1, modified: 1, changed: true });
    for (const [key, value] of Object.entries(expected)) expect(doc(1)[key]).toEqual(value);
  });

  it('$pull with a condition', () => {
    go('db.people.updateOne({ _id: 2 }, { $pull: { scores: { $lt: 5 } } })');
    expect(doc(2).scores).toEqual([8]);
  });

  it('updateMany updates every match; an update that changes nothing is matched but not modified', () => {
    expect(go('db.people.updateMany({ tags: "math" }, { $set: { field: "cs" } })')).toMatchObject({
      matched: 2,
      modified: 2,
    });
    expect(go('db.people.updateMany({ tags: "math" }, { $set: { field: "cs" } })')).toMatchObject({
      matched: 2,
      modified: 0,
      changed: false,
    });
  });

  it('updateOne changes only the first match', () => {
    go('db.people.updateOne({ tags: "math" }, { $set: { first: true } })');
    expect(db.collections.people.map((d) => d.first ?? false)).toEqual([true, false, false]);
  });

  it('records before and after', () => {
    const { changes } = go('db.people.updateOne({ _id: 1 }, { $inc: { age: 1 } })');
    expect(changes[0].before.age).toBe(36);
    expect(changes[0].after.age).toBe(37);
  });

  it.each([
    [
      'db.people.updateOne({ _id: 3 }, { $inc: { age: 1 } })',
      'Can\'t $inc age: it holds text "unknown", not a number',
    ],
    [
      'db.people.updateOne({ _id: 3 }, { $push: { tags: "x" } })',
      'Can\'t $push to tags: it holds text "navy", not an array',
    ],
    [
      'db.people.updateOne({ _id: 1 }, { $set: { "name.first": "A" } })',
      'Can\'t set name.first: name holds text "Ada", not a document',
    ],
    ['db.people.updateOne({ _id: 1 }, { $set: { _id: 9 } })', "$set can't change _id"],
    [
      'db.people.updateOne({ _id: 1 }, { $set: { a: 1 }, $inc: { a: 1 } })',
      '$inc a and $set a would both change the same field',
    ],
    [
      'db.people.updateOne({ _id: 1 }, { $set: { address: 1, "address.city": 2 } })',
      '$set address.city and $set address would both change the same field',
    ],
    [
      'db.people.updateOne({ _id: 1 }, { $set: { name: "Alan" } })',
      'Duplicate key: document 1 has name = "Alan", which document 2 already has',
    ],
  ])('%s → %s', (q, message) => {
    const before = structuredClone(db.collections.people);
    expect(failure(q).message).toBe(message);
    expect(db.collections.people).toEqual(before);
  });

  it('one document is all-or-nothing: a failing operator leaves it unchanged', () => {
    failure('db.people.updateOne({ _id: 3 }, { $set: { name: "G" }, $inc: { age: 1 } })');
    expect(doc(3)).toEqual({ _id: 3, name: 'Grace', age: 'unknown', tags: 'navy' });
  });

  it('many documents are not: updateMany keeps the documents done before the failure', () => {
    const e = failure('db.people.updateMany({}, { $inc: { age: 1 } })');
    expect(e.completed.map((c) => c.after._id)).toEqual([1, 2]);
    expect(e.changed).toBe(true);
    expect([doc(1).age, doc(2).age, doc(3).age]).toEqual([37, 42, 'unknown']);
  });
});

describe('upsert', () => {
  it('inserts from the filter equalities plus the update when nothing matches', () => {
    const r = go(
      'db.people.updateOne({ name: "Barbara", "address.city": "Boston", age: { $gt: 1 } }, { $set: { tags: ["cs"] } }, { upsert: true })',
    );
    expect(r).toMatchObject({ matched: 0, upsertedId: 4, changed: true });
    expect(doc(4)).toEqual({ _id: 4, name: 'Barbara', address: { city: 'Boston' }, tags: ['cs'] });
  });

  it('uses the filter _id, and updates normally when something matches', () => {
    go('db.people.updateOne({ _id: 99 }, { $inc: { n: 1 } }, { upsert: true })');
    expect(doc(99)).toEqual({ _id: 99, n: 1 });
    expect(go('db.people.updateOne({ _id: 99 }, { $inc: { n: 1 } }, { upsert: true })')).toMatchObject({
      matched: 1,
      modified: 1,
    });
    expect(doc(99).n).toBe(2);
  });
});

describe('delete', () => {
  it('deleteOne removes the first match; deleteMany all of them', () => {
    expect(go('db.people.deleteOne({ tags: "math" })')).toMatchObject({
      deleted: 1,
      message: 'Deleted 1 document from people',
    });
    expect(db.collections.people.map((d) => d._id)).toEqual([2, 3]);
    expect(go('db.people.deleteMany({})').deleted).toBe(2);
    expect(db.collections.people).toEqual([]);
  });

  it('deleting or updating in a missing collection does nothing and creates nothing', () => {
    expect(go('db.ghosts.deleteMany({})')).toMatchObject({ deleted: 0, changed: false });
    expect(go('db.ghosts.updateMany({}, { $set: { a: 1 } })')).toMatchObject({ matched: 0, changed: false });
    expect('ghosts' in db.collections).toBe(false);
  });
});

describe('through the API, writes persist to the JSON files', () => {
  let dir;
  let app;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
    await cp(await sampleDir(), dir, { recursive: true });
    app = createApp({ dataDir: dir });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const post = (query) =>
    app.request('/api/document/library/query', {
      method: 'POST',
      body: JSON.stringify({ query }),
      headers: { 'Content-Type': 'application/json' },
    });
  const file = async (name) =>
    JSON.parse(await readFile(join(dir, 'document', 'library', `${name}.json`), 'utf8'));

  it('an update is saved to the collection file', async () => {
    const res = await post('db.members.updateOne({ _id: 1 }, { $set: { active: false } })');
    expect(res.status).toBe(200);
    expect((await res.json()).version).toEqual(expect.any(Number));
    expect((await file('members')).find((m) => m._id === 1).active).toBe(false);
  });

  it('a read does not touch the files', async () => {
    const before = await readFile(join(dir, 'document', 'library', 'books.json'), 'utf8');
    const body = await (await post('db.books.find({ year: { $gt: 2010 } }).limit(2)')).json();
    expect(body.results[0].documents).toHaveLength(2);
    expect(body.version).toBeUndefined();
    expect(await readFile(join(dir, 'document', 'library', 'books.json'), 'utf8')).toBe(before);
  });

  it('a failing insertMany saves the documents before the error and says so', async () => {
    const isbn = (await file('books'))[0].isbn;
    const res = await post(
      `db.books.insertMany([{ title: "One" }, { title: "Two", isbn: ${JSON.stringify(isbn)} }])`,
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatchObject({ kind: 'document', code: 'duplicate' });
    expect(body.error.completed.map((c) => c.after.title)).toEqual(['One']);
    expect(body.version).toEqual(expect.any(Number));
    expect((await file('books')).map((b) => b.title)).toContain('One');
  });

  it('createIndex is saved to _meta.json', async () => {
    expect((await post('db.books.createIndex({ pages: 1 })')).status).toBe(200);
    const meta = JSON.parse(await readFile(join(dir, 'document', 'library', '_meta.json'), 'utf8'));
    expect(meta.indexes).toContainEqual({ collection: 'books', fields: ['pages'], unique: false });
  });

  it('syntax errors come back with a position', async () => {
    const body = await (await post('db.books.find({ year: { $gtt: 1 } })')).json();
    expect(body.error).toMatchObject({ kind: 'syntax', line: 1, col: 25, hint: 'Did you mean $gt?' });
  });
});
