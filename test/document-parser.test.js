// Document query parser (issue #17): every supported method, JS-like values, errors with positions.
import { describe, expect, it } from 'vitest';
import { QuerySyntaxError } from '../engine/document/errors.js';
import { parse } from '../engine/document/parser.js';

const one = (text) => parse(text)[0];
const args = (text) => one(text).args;
/** The error a query throws (fails the test if it parses). */
function error(text) {
  try {
    parse(text);
  } catch (e) {
    if (e instanceof QuerySyntaxError) return e;
    throw e;
  }
  throw new Error(`Expected ${text} to fail`);
}

describe('values', () => {
  it('reads JSON and the friendlier JavaScript forms', () => {
    const { filter } = args(`db.x.find({
      plain: 1, 'single': 'it\\'s', "double": "a\\"b", neg: -2.5, exp: 1e3, dot: .5,
      yes: true, no: false, nothing: null, list: [1, 'two', [3],], nested: { a: { b: 1 } },
      "address.city": 'Northport', $or: [{ a: 1 }, { b: 2 }], // a comment
      /* another */ uni: "caf\\u00e9", $and: [{ c: 1 }],
    })`);
    expect(filter).toEqual({
      plain: 1,
      single: "it's",
      double: 'a"b',
      neg: -2.5,
      exp: 1000,
      dot: 0.5,
      yes: true,
      no: false,
      nothing: null,
      list: [1, 'two', [3]],
      nested: { a: { b: 1 } },
      'address.city': 'Northport',
      $or: [{ a: 1 }, { b: 2 }],
      uni: 'café',
      $and: [{ c: 1 }],
    });
  });

  it('ISODate and new Date become ISO strings', () => {
    expect(
      args('db.x.find({ a: ISODate(\'2024-05-01\'), b: new Date("2024-05-01T10:00:00Z") })').filter,
    ).toEqual({
      a: '2024-05-01T00:00:00.000Z',
      b: '2024-05-01T10:00:00.000Z',
    });
  });
});

describe('methods', () => {
  it('find with filter, projection and chained sort/skip/limit/explain', () => {
    const op = one(
      'db.books.find({ year: { $gt: 2000 } }, { title: 1, _id: 0 }).sort({ year: -1, title: 1 }).skip(5).limit(10).explain()',
    );
    expect(op).toMatchObject({ op: 'find', collection: 'books', pos: { line: 1, col: 1 } });
    expect(op.args).toEqual({
      filter: { year: { $gt: 2000 } },
      projection: { title: 1, _id: 0 },
      sort: { year: -1, title: 1 },
      skip: 5,
      limit: 10,
      explain: true,
    });
  });

  it('find() with no arguments means every document', () => {
    expect(args('db.books.find()')).toEqual({ filter: {}, projection: {} });
  });

  it.each([
    ['db.books.findOne({ _id: 3 })', 'findOne', { filter: { _id: 3 }, projection: {} }],
    ['db.books.countDocuments({ genre: "Poetry" })', 'countDocuments', { filter: { genre: 'Poetry' } }],
    ['db.books.countDocuments()', 'countDocuments', { filter: {} }],
    [
      "db.authors.insertOne({ name: 'Ada', tags: ['math'] })",
      'insertOne',
      { document: { name: 'Ada', tags: ['math'] } },
    ],
    [
      'db.authors.insertMany([{ name: "A" }, { name: "B" }])',
      'insertMany',
      { documents: [{ name: 'A' }, { name: 'B' }] },
    ],
    [
      'db.books.updateOne({ _id: 1 }, { $set: { pages: 10 }, $inc: { reads: 1 } })',
      'updateOne',
      { filter: { _id: 1 }, update: { $set: { pages: 10 }, $inc: { reads: 1 } }, upsert: false },
    ],
    [
      'db.books.updateMany({}, { $unset: { draft: "" }, $push: { tags: "x" }, $pull: { tags: "y" } }, { upsert: true })',
      'updateMany',
      {
        filter: {},
        update: { $unset: { draft: '' }, $push: { tags: 'x' }, $pull: { tags: 'y' } },
        upsert: true,
      },
    ],
    ['db.loans.deleteOne({ _id: 9 })', 'deleteOne', { filter: { _id: 9 } }],
    ['db.loans.deleteMany({ returned: null })', 'deleteMany', { filter: { returned: null } }],
    [
      'db.books.aggregate([{ $match: { year: { $gte: 2000 } } }, { $group: { _id: "$genre", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 3 }])',
      'aggregate',
      {
        pipeline: [
          { $match: { year: { $gte: 2000 } } },
          { $group: { _id: '$genre', n: { $sum: 1 } } },
          { $sort: { n: -1 } },
          { $limit: 3 },
        ],
      },
    ],
    [
      'db.books.aggregate([{ $count: "n" }]).explain()',
      'aggregate',
      { pipeline: [{ $count: 'n' }], explain: true },
    ],
    [
      'db.books.createIndex({ year: 1, title: -1 })',
      'createIndex',
      { keys: { year: 1, title: -1 }, unique: false, name: undefined },
    ],
    [
      'db.books.createIndex({ isbn: 1 }, { unique: true, name: "isbn_1" })',
      'createIndex',
      { keys: { isbn: 1 }, unique: true, name: 'isbn_1' },
    ],
    ["db.books.dropIndex('year_1')", 'dropIndex', { index: 'year_1' }],
    ['db.books.dropIndex({ year: 1 })', 'dropIndex', { index: { year: 1 } }],
  ])('%s', (text, op, expected) => {
    const parsed = one(text);
    expect(parsed.op).toBe(op);
    expect(parsed.args).toEqual(expected);
  });

  it('several statements, by ; or by line, each with its own text and position', () => {
    const ops = parse('db.a.find({});db.b.deleteMany({})\n  db.c.countDocuments()');
    expect(ops.map((o) => [o.op, o.collection, o.source, o.pos.line, o.pos.col])).toEqual([
      ['find', 'a', 'db.a.find({})', 1, 1],
      ['deleteMany', 'b', 'db.b.deleteMany({})', 1, 15],
      ['countDocuments', 'c', 'db.c.countDocuments()', 2, 3],
    ]);
  });
});

describe('errors say where and what to try', () => {
  it.each([
    // [query, message, line, col, hint]
    ['', 'Write a query first', 1, 1, 'e.g. db.books.find({})'],
    [
      'books.find({})',
      'Expected db but found "books"',
      1,
      1,
      'Queries start with db.<collection>, e.g. db.books.find({})',
    ],
    ['db.books.fnd({})', 'Unknown method fnd', 1, 10, 'Did you mean find?'],
    ['db.books.find({ year: { $gtt: 5 } })', 'Unknown operator $gtt', 1, 25, 'Did you mean $gt?'],
    [
      'db.books.find({ $gt: 5 })',
      'Unknown operator $gt',
      1,
      17,
      '$gt goes inside a field: { year: { $gt: … } }',
    ],
    [
      'db.books.find({ a: { $or: [] } })',
      'Unknown operator $or',
      1,
      22,
      '$or goes at the top: { $or: [ … ] }',
    ],
    [
      'db.books.find({ $or: {} })',
      '$or takes a non-empty array of filters',
      1,
      17,
      '{ $or: [{ … }, { … }] }',
    ],
    ['db.books.find({ a: { $in: 5 } })', '$in takes an array', 1, 22, '{ a: { $in: [1, 2] } }'],
    [
      'db.books.find({ a: { $gt: 1, b: 2 } })',
      'Mixed operators and fields in the condition for a',
      1,
      17,
      'Use either { $gt: 1 } or a whole embedded document { a: 1 }',
    ],
    [
      'db.books.find({ address.city: 1 })',
      'Put a dotted field name in quotes',
      1,
      17,
      'Write "address.city": …',
    ],
    ['db.books.find({ a: 1, a: 2 })', 'a appears twice in this object', 1, 23, undefined],
    ['db.books.find({ a: 1 }', 'Expected "," or ")" but found the end of the query', 1, 23, undefined],
    [
      'db.books.find({ a: 1, })\n.sort({ a: 2 })',
      'Sort direction for a must be 1 (ascending) or -1 (descending)',
      2,
      9,
      undefined,
    ],
    ['db.books.find({}).limit(-1)', '.limit() takes a whole number, 0 or more', 1, 25, undefined],
    [
      'db.books.find({}).count()',
      ".count() can't follow find()",
      1,
      19,
      'After find() you can use: .sort(), .limit(), .skip(), .explain()',
    ],
    [
      'db.books.find({}, { a: 1, b: 0 })',
      "A projection can't mix 1 and 0 (except for _id)",
      1,
      19,
      'List the fields to keep, or the fields to drop',
    ],
    ['db.books.find({ a: yes })', 'yes is not a value', 1, 20, 'Put text in quotes: "yes"'],
    ["db.books.find({ a: 'oops })", 'This text never ends', 1, 20, "Close it with '"],
    [
      'db.books.updateOne({}, { pages: 3 })',
      'Updates use operators, but pages is a field',
      1,
      26,
      'Wrap the fields in $set: { $set: { pages: … } }',
    ],
    [
      'db.books.updateOne({}, { $sett: { a: 1 } })',
      'Unknown update operator $sett',
      1,
      26,
      'Did you mean $set?',
    ],
    ['db.books.updateOne({}, { $inc: { a: "1" } })', '$inc needs a number for a', 1, 34, undefined],
    [
      'db.books.updateOne({})',
      'updateOne() takes 2 to 3 arguments, not 1',
      1,
      10,
      'Usage: db.books.updateOne({ filter }, { $set: { field: value } }, { upsert: true })',
    ],
    [
      'db.books.updateOne({}, { $set: { a: 1 } }, { upsrt: true })',
      'Unknown option upsrt',
      1,
      46,
      'Did you mean upsert?',
    ],
    [
      'db.books.insertOne({ $x: 1 })',
      "A document to insert can't have a field named $x",
      1,
      22,
      'Field names starting with $ are operators',
    ],
    ['db.books.insertMany({ a: 1 })', 'insertMany() takes an array of documents', 1, 21, 'Wrap them in [ ]'],
    ['db.books.aggregate([{ $grup: {} }])', 'Unknown stage $grup', 1, 23, 'Did you mean $group?'],
    [
      'db.books.aggregate([{ $match: {}, $limit: 1 }])',
      'A stage has exactly one $name, but this one has 2',
      1,
      21,
      'Split it into separate stages',
    ],
    ['db.books.aggregate([{ $match: { a: { $bad: 1 } } }])', 'Unknown operator $bad', 1, 38, undefined],
    ['db.books.createIndex({ a: 2 })', 'Index direction for a must be 1 or -1', 1, 24, undefined],
    ["db.books.find({ d: ISODate('soon') })", '"soon" is not a date', 1, 28, 'Use YYYY-MM-DD'],
    ['db.books.find({ a: 1 }) #', 'Unexpected character "#"', 1, 25, undefined],
  ])('%j → %s', (text, message, line, col, hint) => {
    const e = error(text);
    expect(e.reason).toBe(message);
    expect([e.line, e.col]).toEqual([line, col]);
    if (hint !== undefined) expect(e.hint).toBe(hint);
  });

  it('never runs code: JavaScript beyond values is refused', () => {
    expect(error('db.books.find({ a: process.exit() })').reason).toBe('process is not a value');
    expect(error('db.books.find({ a: () => 1 })').reason).toBe('Unexpected character "="');
    expect(error('db.books.find({ $where: "sleep(1)" })').reason).toBe('Unknown operator $where');
  });
});
