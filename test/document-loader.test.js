// Document loader (issue #16): JSON folders → collections, _id generation, _meta.json, diagnostics.
import { describe, expect, it } from 'vitest';
import { idMaker, objectId } from '../engine/document/ids.js';
import { loadFolder } from '../engine/document/loader.js';
import { SAMPLES } from '../samples/index.js';

/** A folder from { file: value } (values are stringified unless already text). */
const folder = (files, name = 'test') => ({
  name,
  files: Object.entries(files).map(([file, v]) => ({
    file,
    text: typeof v === 'string' ? v : JSON.stringify(v, null, 2),
  })),
});

describe('loadFolder', () => {
  it.each(Object.keys(SAMPLES))('loads the %s sample with no problems', (name) => {
    const { document } = SAMPLES[name]();
    const files = {
      ...Object.fromEntries(Object.entries(document.collections).map(([c, docs]) => [`${c}.json`, docs])),
      '_meta.json': document.meta,
    };
    const { db, diagnostics, generatedIds } = loadFolder(folder(files, name));
    expect(diagnostics).toEqual([]);
    expect(generatedIds).toBe(0);
    expect(db.collections).toEqual(document.collections);
    expect(db.meta.indexes).toEqual(document.meta.indexes);
    expect(db.unreadable).toEqual([]);
  });

  it('a folder with no _meta.json has no indexes or validators', () => {
    const { db, diagnostics } = loadFolder(folder({ 'notes.json': [{ _id: 1, text: 'hi' }] }));
    expect(diagnostics).toEqual([]);
    expect(db.meta).toEqual({ indexes: [], validators: {} });
  });

  it('generates missing _ids: next number when the collection counts, first in the document', () => {
    const { db, diagnostics, generatedIds } = loadFolder(
      folder({ 'notes.json': [{ _id: 4, a: 1 }, { a: 2 }, { a: 3, _id: null }] }),
    );
    expect(db.collections.notes).toEqual([
      { _id: 4, a: 1 },
      { _id: 5, a: 2 },
      { _id: 6, a: 3 },
    ]);
    expect(Object.keys(db.collections.notes[1])[0]).toBe('_id');
    expect(generatedIds).toBe(2);
    expect(diagnostics).toEqual([
      {
        severity: 'warning',
        file: 'notes.json',
        collection: 'notes',
        message: '2 documents in notes.json had no _id, so one was generated',
      },
    ]);
  });

  it('generates ObjectId-style ids when existing ids are not all numbers', () => {
    const { db } = loadFolder(folder({ 'tags.json': [{ _id: 'red' }, { name: 'blue' }] }));
    expect(db.collections.tags[1]._id).toMatch(/^[0-9a-f]{24}$/);
  });

  it('reports duplicate and unusable _ids but keeps the documents', () => {
    const { db, diagnostics } = loadFolder(folder({ 'x.json': [{ _id: 1 }, { _id: 1 }, { _id: { a: 1 } }] }));
    expect(db.collections.x).toHaveLength(3);
    expect(diagnostics.map((d) => d.message)).toEqual([
      'Documents 1 and 2 in x.json have the same _id 1',
      'Document 3 in x.json has an _id that is an object; use a string or a number',
    ]);
  });

  it('1 and "1" are different _ids', () => {
    expect(loadFolder(folder({ 'x.json': [{ _id: 1 }, { _id: '1' }] })).diagnostics).toEqual([]);
  });

  it.each([
    [
      '[{ "a": 1 },\n  { "b": 2 ',
      { line: 2, message: /^books\.json is not valid JSON \(line 2, column \d+\)/ },
    ],
    ['[{ "a": 1 }, }', { line: 1, message: /^books\.json is not valid JSON \(line 1, column 14\)/ }],
    ['', { message: /^books\.json is not valid JSON/ }],
  ])('malformed JSON %j gives a diagnostic with its position', (text, expected) => {
    const { db, diagnostics } = loadFolder(folder({ 'books.json': text, 'other.json': [{ _id: 1 }] }));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ severity: 'error', file: 'books.json', ...expected });
    expect(db.collections).toEqual({ other: [{ _id: 1 }] }); // the rest still loads
    expect(db.unreadable).toEqual(['books.json']);
  });

  it.each([
    [{ a: 1 }, 'books.json must hold an array of documents, like [ { … }, { … } ]'],
    [[{ _id: 1 }, 5], 'Entry 2 in books.json is a number (5), not a document ({ … })'],
    [[[1, 2]], 'Entry 1 in books.json is an array, not a document ({ … })'],
  ])('a collection file that is not an array of objects is left out: %j', (value, message) => {
    const { db, diagnostics } = loadFolder(folder({ 'books.json': value }));
    expect(diagnostics.map((d) => d.message)).toEqual([message]);
    expect(db.unreadable).toEqual(['books.json']);
  });

  it('reads indexes and validators from _meta.json, keeping unknown keys', () => {
    const meta = {
      indexes: [{ collection: 'books', fields: ['year'] }],
      validators: { books: { required: ['title'] } },
      note: 'mine',
    };
    const { db } = loadFolder(folder({ 'books.json': [], '_meta.json': meta }));
    expect(db.meta).toEqual({ ...meta, indexes: [{ collection: 'books', fields: ['year'], unique: false }] });
  });

  it('reports bad index entries and drops them', () => {
    const meta = {
      indexes: [
        { collection: 'books', fields: ['year'], unique: true },
        { collection: 'nope', fields: ['a'] },
        { collection: 'books', fields: [] },
        { collection: 'books', fields: ['a'], unique: 'yes' },
        'year',
      ],
    };
    const { db, diagnostics } = loadFolder(folder({ 'books.json': [], '_meta.json': meta }));
    expect(db.meta.indexes).toEqual([{ collection: 'books', fields: ['year'], unique: true }]);
    expect(diagnostics.map((d) => d.message)).toEqual([
      'Index 2 in _meta.json is on a collection that does not exist: nope',
      'Index 3 in _meta.json needs "fields": a list of field names, like ["year"] or ["address.city"]',
      'Index 4 in _meta.json has "unique" that is not true or false',
      'Index 5 in _meta.json must be an object like { "collection": "books", "fields": ["year"] }',
    ]);
  });

  it('a broken _meta.json is reported, the collections still load, and it is marked unreadable', () => {
    const { db, diagnostics } = loadFolder(
      folder({ 'books.json': [{ _id: 1 }], '_meta.json': '{ indexes: [] }' }),
    );
    expect(diagnostics[0]).toMatchObject({ severity: 'error', file: '_meta.json' });
    expect(db.collections.books).toHaveLength(1);
    expect(db.unreadable).toEqual(['_meta.json']);
  });
});

describe('ids', () => {
  it('objectId: 24 hex digits, unique, time first', () => {
    const ids = Array.from({ length: 1000 }, objectId);
    expect(new Set(ids).size).toBe(1000);
    expect(ids.every((id) => /^[0-9a-f]{24}$/.test(id))).toBe(true);
    expect(parseInt(ids[0].slice(0, 8), 16)).toBeCloseTo(Date.now() / 1000, -1);
  });

  it('idMaker continues integer ids and falls back to objectIds', () => {
    const next = idMaker([3, 1, 2]);
    expect([next(), next()]).toEqual([4, 5]);
    expect(idMaker([])()).toMatch(/^[0-9a-f]{24}$/);
    expect(idMaker([1, 'a'])()).toMatch(/^[0-9a-f]{24}$/);
  });
});

describe('jsonErrorOffset', () => {
  it.each([
    ['{"a": [1, 2, {"b": null}], "c": "x\\u00e9"}', null],
    ['  [ ]  ', null],
    ['-1.5e3', null],
    ['', 0],
    ['[1, 2', 5],
    ['[1,, 2]', 3],
    ['{a: 1}', 1],
    ['{"a" 1}', 5],
    ['[tru]', 4],
    ['"x\\q"', 3],
    ['[01]', 2],
    ['[1] x', 4],
  ])('%j → %s', async (text, offset) => {
    const { jsonErrorOffset } = await import('../engine/document/json-position.js');
    expect(jsonErrorOffset(text)).toBe(offset);
    expect(offset === null).toBe(isJson(text));
  });
});

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
