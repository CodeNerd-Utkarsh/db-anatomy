// Query editor (issue #24): syntax highlighting and schema-aware autocomplete.
import { describe, expect, it } from 'vitest';
import { shapeOf } from '../engine/document/shape.js';
import { SAMPLES } from '../samples/index.js';
import { complete } from '../web/src/editor/complete.js';
import { highlight } from '../web/src/editor/highlight.js';

const library = SAMPLES.library();
const sqlSchema = { tables: library.relational.tables };
const docSchema = {
  collections: Object.fromEntries(
    Object.entries(library.document.collections).map(([name, docs]) => [
      name,
      shapeOf(docs)
        .fields.map((f) => f.path.replaceAll('[]', ''))
        .filter((p, i, all) => all.indexOf(p) === i),
    ]),
  ),
};

/**
 * Complete at the | in the text; returns the labels.
 * @param {string} textWithBar
 * @param {'relational' | 'document'} [model]
 */
function at(textWithBar, model = 'relational', explicit = false) {
  const cursor = textWithBar.indexOf('|');
  const text = textWithBar.replace('|', '');
  const result = complete(text, cursor, model, model === 'document' ? docSchema : sqlSchema, { explicit });
  return result ? result.items.map((i) => i.label) : [];
}
/**
 * Apply the first suggestion; returns the new text.
 * @param {string} textWithBar
 * @param {'relational' | 'document'} [model]
 */
function accept(textWithBar, model = 'relational') {
  const cursor = textWithBar.indexOf('|');
  const text = textWithBar.replace('|', '');
  const r = complete(text, cursor, model, model === 'document' ? docSchema : sqlSchema);
  return text.slice(0, r.from) + r.items[0].insert + text.slice(r.to);
}

describe('highlight', () => {
  it.each([
    [
      "SELECT title, COUNT(*) FROM books WHERE year > 1990 AND genre = 'it''s' -- note\nORDER BY 2",
      'relational',
    ],
    [
      'db.books.find({ "address.city": "x", year: { $gte: 1990 } }, { title: 1 }).sort({ year: -1 }) // all',
      'document',
    ],
    ['SELECT "unterminated', 'relational'],
    ["db.books.find({ title: 'half", 'document'],
    ['§ weird ¶ input \u0000', 'relational'],
  ])('covers the whole text, in order: %s', (text, model) => {
    const pieces = highlight(text, /** @type {any} */ (model));
    expect(pieces.map((p) => p.text).join('')).toBe(text);
    let pos = 0;
    for (const p of pieces) {
      expect(p.start).toBe(pos);
      pos += p.text.length;
    }
  });

  const types = (text, model) =>
    Object.fromEntries(
      highlight(text, model)
        .filter((p) => p.type !== 'plain' && p.type !== 'punct')
        .map((p) => [p.text, p.type]),
    );

  it('SQL: keywords in any case, functions before (, strings, numbers, comments, quoted names', () => {
    expect(
      types("select count(*) from books where title = 'Dune' and year >= 1965 -- hi", 'relational'),
    ).toEqual({
      select: 'keyword',
      count: 'function',
      from: 'keyword',
      where: 'keyword',
      "'Dune'": 'string',
      and: 'keyword',
      1965: 'number',
      '-- hi': 'comment',
    });
    expect(types('SELECT "order date" FROM t', 'relational')['"order date"']).toBe('key');
  });

  it('documents: db, methods after a dot, keys before a colon, $operators, literals', () => {
    expect(
      types(
        'db.books.find({ "address.city": "Leeds", year: { $gt: 2000 }, active: true }).limit(5)',
        'document',
      ),
    ).toEqual({
      db: 'keyword',
      find: 'method',
      '"address.city"': 'key',
      '"Leeds"': 'string',
      year: 'key',
      $gt: 'operator',
      2000: 'number',
      active: 'key',
      true: 'literal',
      limit: 'method',
      5: 'number',
    });
  });
});

describe('autocomplete: SQL', () => {
  it('tables after FROM, JOIN, INTO, UPDATE', () => {
    expect(at('SELECT * FROM |', 'relational', true)).toEqual(sqlSchema.tables.map((t) => t.name));
    expect(at('SELECT * FROM bo|')).toEqual(['books', 'book_authors']);
    expect(at('SELECT * FROM books JOIN lo|')).toEqual(['loans']);
    expect(at('INSERT INTO me|')).toEqual(['members']);
    expect(at('UPDATE au|')).toEqual(['authors', 'book_authors']);
  });

  it('columns of the tables in the query, even when FROM comes after the cursor', () => {
    expect(at('SELECT ti| FROM books')).toEqual(expect.arrayContaining(['title']));
    expect(at('SELECT ye| FROM books')[0]).toBe('year');
    // members has no "year", so with only members in the query it isn't offered
    expect(at('SELECT ye| FROM members')).not.toContain('year');
  });

  it('alias.column and table.column', () => {
    const books = sqlSchema.tables.find((t) => t.name === 'books').columns.map((c) => c.name);
    expect(at('SELECT b.| FROM books b')).toEqual(books);
    expect(at('SELECT l.| FROM books AS b JOIN loans AS l ON l.book_id = b.id')).toEqual(
      sqlSchema.tables.find((t) => t.name === 'loans').columns.map((c) => c.name),
    );
    expect(at('SELECT books.ti| FROM books')).toEqual(['title']);
    expect(at('SELECT x.| FROM books')).toEqual([]); // unknown alias
  });

  it('keywords and functions, in the case being typed', () => {
    expect(accept('SELECT title FROM books WH|')).toBe('SELECT title FROM books WHERE');
    expect(accept('select title from books wh|')).toBe('select title from books where');
    expect(at('SELECT COU|')).toContain('COUNT()'); // after columns that start with cou, like country
    expect(accept('SELECT COU| FROM books')).toBe('SELECT COUNT( FROM books');
  });

  it('nothing inside a text value or a comment, nor without a prefix unless asked', () => {
    expect(at("SELECT * FROM books WHERE title = 'bo|")).toEqual([]);
    expect(at('SELECT * FROM books -- bo|')).toEqual([]);
    expect(at('SELECT * FROM books /* bo|')).toEqual([]);
    expect(at('SELECT |')).toEqual([]);
    expect(at('SELECT |', 'relational', true).length).toBeGreaterThan(10);
  });
});

describe('autocomplete: documents', () => {
  it('collections after db., methods after db.<collection>.', () => {
    expect(at('db.|', 'document')).toEqual(Object.keys(docSchema.collections));
    expect(at('db.bo|', 'document')).toEqual(['books']);
    expect(accept('db.books.fi|', 'document')).toBe('db.books.find(');
    expect(at('db.books.up|', 'document')).toEqual(['updateOne()', 'updateMany()']);
  });

  it('cursor methods follow the method they belong to', () => {
    expect(at('db.books.find({}).|', 'document')).toEqual(['sort()', 'limit()', 'skip()', 'explain()']);
    expect(at('db.books.aggregate([]).|', 'document')).toEqual(['explain()']);
  });

  it('field paths of that collection, from its inferred shape; dotted paths are quoted', () => {
    expect(at('db.books.find({ ye|', 'document')).toEqual(['year']);
    expect(at('db.books.find({ year: 1999, ge|', 'document')).toEqual(['genre', 'pages']); // starts with, then contains
    expect(at('db.members.find({ addr|', 'document')).toEqual(['address', 'address.city']);
    expect(accept('db.members.find({ address.c|', 'document')).toBe('db.members.find({ "address.city"');
    expect(at('db.books.find({ authors.n|', 'document')).toEqual(['authors.name']);
    expect(at('db.books.find({ year: ye|', 'document')).toEqual([]); // a value, not a key
  });

  it('operators; stages first at the top of a pipeline; update operators first in an update', () => {
    expect(at('db.books.find({ year: { $g|', 'document')).toEqual(['$gt', '$gte']); // no $group in a filter
    expect(at('db.books.aggregate([{ $|', 'document').slice(0, 3)).toEqual(['$match', '$project', '$group']);
    expect(at('db.books.updateOne({ _id: 1 }, { $|', 'document')[0]).toBe('$set');
    expect(at('db.books.aggregate([{ $group: { _id: "$genre", n: { $su|', 'document')).toEqual([
      '$sum',
      '$subtract',
      '$substr',
    ]);
  });

  it('"$field" references inside an aggregate', () => {
    expect(at('db.books.aggregate([{ $group: { _id: "$ge|', 'document')).toEqual(['$genre', '$pages']);
    expect(accept('db.books.aggregate([{ $group: { _id: "$ge|', 'document')).toBe(
      'db.books.aggregate([{ $group: { _id: "$genre',
    );
    expect(at('db.books.find({ title: "$ge|', 'document')).toEqual([]); // in find, that's just text
  });

  it('nothing in a comment; db offered at the start', () => {
    expect(at('// db.bo|', 'document')).toEqual([]);
    expect(at('d|', 'document')).toEqual(['db']);
  });

  it('no suggestion when the only one is exactly what is typed', () => {
    expect(at('db.books|', 'document')).toEqual([]);
  });
});
