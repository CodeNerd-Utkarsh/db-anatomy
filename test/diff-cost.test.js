// Diff view and cost counter (issue #29): field-level before/after, and cost numbers for writes.
import { describe, expect, it } from 'vitest';
import { run as runDocument } from '../engine/document/execute.js';
import { run as runSql } from '../engine/relational/execute.js';
import { SAMPLES } from '../samples/index.js';
import { diffRecord, flatten, recordLabel, summarize } from '../web/src/diff/diff.js';

describe('diffRecord', () => {
  it('update: changed, same, added and removed fields, in record order', () => {
    const before = { _id: 1, name: 'Ada', age: 36, address: { city: 'London', zip: 'N1' }, tags: ['a'] };
    const after = {
      _id: 1,
      name: 'Ada',
      age: 37,
      address: { city: 'Leeds' },
      tags: ['a', 'b'],
      phone: '555',
    };
    expect(diffRecord(before, after)).toEqual([
      { path: '_id', before: 1, after: 1, status: 'same' },
      { path: 'name', before: 'Ada', after: 'Ada', status: 'same' },
      { path: 'age', before: 36, after: 37, status: 'changed' },
      { path: 'address.city', before: 'London', after: 'Leeds', status: 'changed' },
      { path: 'tags.0', before: 'a', after: 'a', status: 'same' },
      { path: 'tags.1', after: 'b', status: 'added' },
      { path: 'phone', after: '555', status: 'added' },
      { path: 'address.zip', before: 'N1', status: 'removed' },
    ]);
  });

  it('insert: every field added; delete: every field removed', () => {
    expect(diffRecord(null, { id: 1, a: null }).map((f) => f.status)).toEqual(['added', 'added']);
    expect(diffRecord({ id: 1, a: 2 }, null).map((f) => f.status)).toEqual(['removed', 'removed']);
  });

  it('null ↔ value and empty containers are real changes', () => {
    expect(diffRecord({ a: null }, { a: 0 })[0].status).toBe('changed');
    expect(diffRecord({ a: {} }, { a: [] })[0]).toEqual({
      path: 'a',
      before: {},
      after: [],
      status: 'changed',
    });
    expect([...flatten({ a: { b: [] } })]).toEqual([['a.b', []]]);
  });

  it('labels and summaries', () => {
    expect(recordLabel({ kind: 'update', table: 'books', before: { id: 7 }, after: { id: 7 } })).toBe(
      'books id 7',
    );
    expect(recordLabel({ kind: 'delete', collection: 'members', before: { _id: 'x' }, after: null })).toBe(
      'members _id "x"',
    );
    expect(
      recordLabel({
        kind: 'insert',
        table: 'book_authors',
        before: null,
        after: { book_id: 1, author_id: 2 },
      }),
    ).toBe('book_authors book_id 1');
    expect(
      summarize([
        { kind: 'insert', table: 'a', before: null, after: {} },
        { kind: 'delete', table: 'b', before: {}, after: null },
        { kind: 'delete', table: 'b', before: {}, after: null },
      ]),
    ).toEqual({ insert: 1, update: 0, delete: 2, sources: ['a', 'b'] });
  });
});

describe('the diff of real writes', () => {
  it('relational UPDATE: only the SET column changes', () => {
    const db = SAMPLES.library().relational;
    const [r] = runSql(db, 'UPDATE books SET pages = pages + 1 WHERE id = 3');
    const changed = diffRecord(r.changes[0].before, r.changes[0].after).filter((f) => f.status !== 'same');
    expect(changed).toEqual([
      {
        path: 'pages',
        before: changed[0].before,
        after: /** @type {number} */ (changed[0].before) + 1,
        status: 'changed',
      },
    ]);
  });

  it('document $set on a nested field and $push', () => {
    const db = { ...SAMPLES.library().document, name: 'library' };
    const [r] = runDocument(
      db,
      'db.members.updateOne({ _id: 2 }, { $set: { "address.city": "Leeds" }, $push: { tags: "new" } })',
    );
    const changed = diffRecord(r.changes[0].before, r.changes[0].after).filter((f) => f.status !== 'same');
    expect(changed.map((f) => `${f.path} ${f.status}`)).toEqual(
      expect.arrayContaining(['address.city changed', expect.stringMatching(/^tags(\.0)? added$/)]),
    );
  });
});

describe('cost numbers for writes, both engines', () => {
  it.each([
    ['UPDATE books SET pages = pages + 1 WHERE year > 2015', { examined: 60, indexUsed: null }],
    [
      "INSERT INTO authors (id, name, country, born) VALUES (900, 'X', 'Y', 1900)",
      { examined: 0, returned: 1 },
    ],
    ['DELETE FROM loans WHERE id <= 3', { examined: 150, returned: 3 }],
  ])('SQL %s', (sql, /** @type {any} */ expected) => {
    const [r] = runSql(SAMPLES.library().relational, sql);
    expect(r.stats).toMatchObject({ ...expected, returned: expected.returned ?? r.changes.length });
    expect(r.stats.ms).toBeGreaterThanOrEqual(0);
  });

  it('documents: updateOne and deleteOne stop checking at their match; *Many check all', () => {
    const db = { ...SAMPLES.library().document, name: 'library' };
    const books = db.collections.books;
    const first = books.findIndex((b) => /** @type {number} */ (b.year) > 2015);
    expect(
      runDocument(db, 'db.books.updateOne({ year: { $gt: 2015 } }, { $inc: { pages: 1 } })')[0].stats,
    ).toMatchObject({
      examined: first + 1,
      returned: 1,
      indexUsed: null,
    });
    expect(
      runDocument(db, 'db.books.updateMany({ year: { $gt: 2015 } }, { $inc: { pages: 1 } })')[0].stats
        .examined,
    ).toBe(books.length);
    const loans = db.collections.loans.length;
    expect(runDocument(db, 'db.loans.deleteOne({ _id: 5 })')[0].stats).toMatchObject({
      examined: 5,
      returned: 1,
    });
    expect(runDocument(db, 'db.loans.deleteMany({ _id: { $lte: 3 } })')[0].stats).toMatchObject({
      examined: loans - 1,
      returned: 3,
    });
    expect(runDocument(db, 'db.authors.insertOne({ name: "Z" })')[0].stats).toMatchObject({
      examined: 0,
      returned: 1,
    });
    // the result itself no longer carries a loose "examined"
    expect('examined' in runDocument(db, 'db.loans.deleteMany({ _id: 9999 })')[0]).toBe(false);
  });

  it('reads keep their cost numbers (with the index)', () => {
    const [r] = runSql(SAMPLES.library().relational, 'SELECT * FROM books WHERE year = 1999');
    expect(r.stats).toMatchObject({
      indexUsed: 'idx_books_year',
      returned: r.rows.length,
      examined: r.rows.length,
    });
  });
});
