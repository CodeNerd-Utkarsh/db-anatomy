// The document loader (issue #16, spec §4.2): turn the files of one folder into a database.
//
//   library/books.json    →  collection "books"  (a JSON array of objects)
//   library/_meta.json    →  indexes and validators
//
// Like the workbook loader it never throws: problems become diagnostics. A file it can't use
// (not JSON, not an array, an entry that isn't an object) is left out *and* left alone: its name
// goes in `unreadable` so saving never overwrites or deletes it. Fix the file and reload.

/** @import { Doc, DocIndexDef, DocumentDatabase } from '../types.js' */
import { idMaker } from './ids.js';
import { jsonErrorOffset } from './json-position.js';

export const META_FILE = '_meta.json';

/**
 * @typedef {object} Diagnostic
 * @property {'error' | 'warning'} severity
 * @property {string} message
 * @property {string} [file]        e.g. books.json
 * @property {string} [collection]
 * @property {number} [index]       position of the document in the array (0-based)
 * @property {number} [line]        for JSON syntax errors
 * @property {number} [col]
 *
 * @typedef {{ name: string, files: { file: string, text: string }[] }} RawFolder  as storage read it
 */

/**
 * @param {RawFolder} raw
 * @returns {{ db: DocumentDatabase, diagnostics: Diagnostic[], generatedIds: number }}
 *   generatedIds: how many documents got a new `_id` (the caller should save, so they stick)
 */
export function loadFolder(raw) {
  /** @type {Diagnostic[]} */
  const diagnostics = [];
  /** @type {DocumentDatabase} */
  const db = { name: raw.name, collections: {}, meta: { indexes: [], validators: {} }, unreadable: [] };
  let generatedIds = 0;
  let metaText = null;

  for (const { file, text } of [...raw.files].sort((a, b) => a.file.localeCompare(b.file))) {
    if (file === META_FILE) {
      metaText = text;
      continue;
    }
    const collection = file.replace(/\.json$/, '');
    const parsed = parseJson(text, file, diagnostics);
    if (parsed === undefined) {
      db.unreadable.push(file);
      continue;
    }
    if (!Array.isArray(parsed)) {
      diagnostics.push({
        severity: 'error',
        file,
        collection,
        message: `${file} must hold an array of documents, like [ { … }, { … } ]`,
      });
      db.unreadable.push(file);
      continue;
    }
    const bad = parsed.findIndex((d) => d === null || typeof d !== 'object' || Array.isArray(d));
    if (bad !== -1) {
      diagnostics.push({
        severity: 'error',
        file,
        collection,
        index: bad,
        message: `Entry ${bad + 1} in ${file} is ${describe(parsed[bad])}, not a document ({ … })`,
      });
      db.unreadable.push(file);
      continue;
    }
    generatedIds += checkIds(collection, file, parsed, diagnostics);
    db.collections[collection] = /** @type {Doc[]} */ (parsed);
  }

  if (metaText !== null) {
    const meta = parseJson(metaText, META_FILE, diagnostics);
    if (meta === undefined) db.unreadable.push(META_FILE);
    else if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
      diagnostics.push({
        severity: 'error',
        file: META_FILE,
        message: `${META_FILE} must be an object: { "indexes": [ … ], "validators": { … } }`,
      });
      db.unreadable.push(META_FILE);
    } else {
      const fields = /** @type {Record<string, any>} */ (meta);
      db.meta = {
        ...fields,
        indexes: checkIndexes(fields.indexes, db, diagnostics),
        validators: fields.validators ?? {},
      };
    }
  }

  return { db, diagnostics, generatedIds };
}

/**
 * JSON.parse, but a syntax error becomes a diagnostic with a line and column.
 * @returns {unknown} the value, or undefined when the text isn't JSON
 */
function parseJson(text, file, diagnostics) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const { line, col } = positionOf(text);
    diagnostics.push({
      severity: 'error',
      file,
      line,
      col,
      message: `${file} is not valid JSON${line ? ` (line ${line}, column ${col})` : ''}: ${error.message.replace(/ in JSON at position \d+.*$/s, '')}`,
    });
    return undefined;
  }
}

/** Line and column (1-based) of the first JSON error in the text. */
function positionOf(text) {
  const offset = jsonErrorOffset(text);
  if (offset === null) return {};
  const before = text.slice(0, offset).split('\n');
  return { line: before.length, col: before.at(-1).length + 1 };
}

/**
 * Every document needs an `_id`, and no two may share one. Missing ids are made (and counted);
 * duplicates and unusable ids are reported, but the documents are kept so nothing is lost.
 */
function checkIds(collection, file, docs, diagnostics) {
  const next = idMaker(docs.map((d) => d._id));
  const seen = new Map();
  let generated = 0;
  docs.forEach((doc, index) => {
    if (doc._id === undefined || doc._id === null) {
      // Put _id first, the way MongoDB shows it.
      const rest = { ...doc };
      delete rest._id;
      for (const key of Object.keys(doc)) delete doc[key];
      Object.assign(doc, { _id: next() }, rest);
      generated++;
      return;
    }
    if (!['string', 'number'].includes(typeof doc._id)) {
      diagnostics.push({
        severity: 'error',
        file,
        collection,
        index,
        message: `Document ${index + 1} in ${file} has an _id that is ${describe(doc._id)}; use a string or a number`,
      });
      return;
    }
    const key = `${typeof doc._id}:${doc._id}`;
    if (seen.has(key)) {
      diagnostics.push({
        severity: 'error',
        file,
        collection,
        index,
        message: `Documents ${seen.get(key) + 1} and ${index + 1} in ${file} have the same _id ${JSON.stringify(doc._id)}`,
      });
    } else seen.set(key, index);
  });
  if (generated > 0) {
    diagnostics.push({
      severity: 'warning',
      file,
      collection,
      message: `${generated} document${generated === 1 ? '' : 's'} in ${file} had no _id, so one was generated`,
    });
  }
  return generated;
}

/** Keep the index entries that make sense; report the rest. @returns {DocIndexDef[]} */
function checkIndexes(indexes, db, diagnostics) {
  if (indexes === undefined) return [];
  if (!Array.isArray(indexes)) {
    diagnostics.push({
      severity: 'error',
      file: META_FILE,
      message: `"indexes" in ${META_FILE} must be an array`,
    });
    return [];
  }
  return indexes.filter((index, i) => {
    const where = `Index ${i + 1} in ${META_FILE}`;
    const fail = (message) => (
      diagnostics.push({ severity: 'error', file: META_FILE, message: `${where} ${message}` }),
      false
    );
    if (!index || typeof index !== 'object')
      return fail('must be an object like { "collection": "books", "fields": ["year"] }');
    if (typeof index.collection !== 'string') return fail('needs a "collection"');
    if (
      !Array.isArray(index.fields) ||
      index.fields.length === 0 ||
      !index.fields.every((f) => typeof f === 'string' && f)
    ) {
      return fail('needs "fields": a list of field names, like ["year"] or ["address.city"]');
    }
    if (index.unique !== undefined && typeof index.unique !== 'boolean')
      return fail('has "unique" that is not true or false');
    if (!(index.collection in db.collections) && !db.unreadable.includes(`${index.collection}.json`)) {
      return fail(`is on a collection that does not exist: ${index.collection}`);
    }
    index.unique = index.unique ?? false;
    return true;
  });
}

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value === 'object' ? 'an object' : `a ${typeof value} (${JSON.stringify(value)})`;
}
