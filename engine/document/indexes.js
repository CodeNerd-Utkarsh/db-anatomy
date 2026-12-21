// Indexes for document collections (FR-DOC-6): createIndex, dropIndex, and using them in reads.
//
//   db.books.createIndex({ year: 1 })              → index "year_1", kept in _meta.json
//   db.books.find({ year: { $gte: 1990 } })        → IXSCAN year_1, then FETCH the documents
//   db.books.find({ genre: "Poetry" })             → COLLSCAN (no index on genre)
//
// Every collection also has the built-in "_id_" index. An index on an array field is *multikey*:
// each element gets its own key, so { tags: "poetry" } can use an index on tags.
//
// A B+ tree (the same one the relational engine uses) is built from the documents when a query
// needs it. Documents without the field aren't in the tree, so a filter on null never uses one.

/** @import { DocIndexDef, DocumentDatabase } from '../types.js' */
import { BTree } from '../relational/btree.js';
import { DocError } from './errors.js';
import { compareValues, deepEqual, resolve } from './match.js';

/** @typedef {DocIndexDef & { name: string, builtIn?: boolean }} NamedIndex */

/** MongoDB's default name: { year: 1, title: -1 } → "year_1_title_-1". */
export function indexName(def) {
  return def.name ?? def.fields.map((f, i) => `${f}_${def.directions?.[i] ?? 1}`).join('_');
}

/** The collection's indexes, the built-in _id_ first. @returns {NamedIndex[]} */
export function indexesOf(db, collection) {
  return [
    { collection, fields: ['_id'], unique: true, name: '_id_', builtIn: true },
    ...db.meta.indexes.filter((i) => i.collection === collection).map((i) => ({ ...i, name: indexName(i) })),
  ];
}

/** db.c.createIndex({ a: 1, b: -1 }, { unique, name }) */
export function createIndex(db, { collection, args }) {
  const fields = Object.keys(args.keys);
  const directions = Object.values(args.keys);
  /** @type {DocIndexDef} */
  const def = { collection, fields, unique: args.unique };
  if (directions.some((d) => d === -1)) def.directions = directions;
  if (args.name) def.name = args.name;
  const name = indexName(def);

  const existing = indexesOf(db, collection);
  const same = existing.find(
    (i) =>
      i.fields.join() === fields.join() && (i.directions ?? fields.map(() => 1)).join() === directions.join(),
  );
  if (same && same.unique === def.unique)
    return { message: `Index ${same.name} already exists on ${collection}`, changed: false, name: same.name };
  if (same)
    throw new DocError(
      `An index on the same fields (${same.name}) already exists with unique: ${same.unique}`,
      { code: 'exists', hint: 'Drop it first to change it' },
    );
  if (existing.some((i) => i.name === name))
    throw new DocError(`An index named ${name} already exists on ${collection}`, { code: 'exists' });

  const docs = (db.collections[collection] ??= []);
  if (def.unique) {
    const seen = [];
    for (const doc of docs) {
      const key = fields.map((f) => resolve(doc, f).values[0]);
      if (key.every((v) => v === undefined)) continue;
      const clash = seen.find((s) => deepEqual(s.key, key));
      if (clash) {
        throw new DocError(
          `Can't create unique index ${name}: documents ${JSON.stringify(clash.id)} and ${JSON.stringify(doc._id)} both have ${fields.join(', ')} = ${JSON.stringify(key.length === 1 ? key[0] : key)}`,
          {
            code: 'duplicate',
            collection,
            hint: 'Fix the duplicates first, or create the index without unique',
          },
        );
      }
      seen.push({ key, id: doc._id });
    }
  }
  db.meta.indexes.push(def);
  return { message: `Created index ${name} on ${collection}`, changed: true, name };
}

/** db.c.dropIndex('year_1') or dropIndex({ year: 1 }) */
export function dropIndex(db, { collection, args }) {
  const target = args.index;
  const all = indexesOf(db, collection);
  const found =
    typeof target === 'string'
      ? all.find((i) => i.name === target)
      : all.find(
          (i) =>
            i.fields.join() === Object.keys(target).join() &&
            (i.directions ?? i.fields.map(() => 1)).join() === Object.values(target).join(),
        );
  if (!found) {
    const names = all.map((i) => i.name).join(', ');
    throw new DocError(
      `No index ${typeof target === 'string' ? target : JSON.stringify(target)} on ${collection}`,
      { code: 'not-found', hint: `Indexes: ${names}` },
    );
  }
  if (found.builtIn)
    throw new DocError("The _id_ index can't be dropped", {
      code: 'invalid',
      hint: 'Every collection keeps it',
    });
  db.meta.indexes = db.meta.indexes.filter(
    (i) => !(i.collection === collection && indexName(i) === found.name),
  );
  return { message: `Dropped index ${found.name} from ${collection}`, changed: true, name: found.name };
}

// ── Choosing and using an index ──

/**
 * @typedef {{ value: any, inclusive: boolean } | null} Bound
 * @typedef {{ index: NamedIndex, low: Bound, high: Bound }} Seek
 */

/**
 * Pick an index for a filter: one whose first field has an equality or range condition on a
 * plain value, joined by AND (top level or $and). Prefers equality, and unique indexes.
 * @returns {Seek | null}
 */
export function chooseIndex(db, collection, filter) {
  const conditions = collect(filter);
  let best = null;
  for (const index of indexesOf(db, collection)) {
    const mine = conditions.filter((c) => c.field === index.fields[0]);
    if (mine.length === 0) continue;
    const range = mine.reduce(intersect, { low: null, high: null });
    const equality = range.low && range.high && compareValues(range.low.value, range.high.value) === 0;
    const score = (equality ? 2 : 1) + (equality && index.unique && index.fields.length === 1 ? 2 : 0);
    if (!best || score > best.score) best = { index, ...range, score };
  }
  if (!best) return null;
  const { index, low, high } = best;
  return { index, low, high };
}

/** Conditions an index can serve: field = value, or field { $gt/$gte/$lt/$lte/$eq: value }. */
function collect(filter) {
  const out = [];
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and') for (const f of value) out.push(...collect(f));
    if (key.startsWith('$')) continue;
    if (plain(value))
      out.push({ field: key, low: { value, inclusive: true }, high: { value, inclusive: true } });
    else if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => k.startsWith('$'))
    ) {
      for (const [op, v] of Object.entries(value)) {
        if (!plain(v)) continue;
        if (op === '$eq')
          out.push({ field: key, low: { value: v, inclusive: true }, high: { value: v, inclusive: true } });
        if (op === '$gt' || op === '$gte')
          out.push({ field: key, low: { value: v, inclusive: op === '$gte' }, high: null });
        if (op === '$lt' || op === '$lte')
          out.push({ field: key, low: null, high: { value: v, inclusive: op === '$lte' } });
      }
    }
  }
  return out;
}

/** Numbers, text and booleans can be looked up; null, documents and arrays are left to the scan. */
const plain = (v) => typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean';

function intersect(range, c) {
  const low = !c.low ? range.low : !range.low ? c.low : pick(range.low, c.low, 1);
  const high = !c.high ? range.high : !range.high ? c.high : pick(range.high, c.high, -1);
  return { low, high };
}
/** The tighter bound: the larger low (sign 1) or the smaller high (sign -1). */
function pick(a, b, sign) {
  const c = compareValues(a.value, b.value) * sign;
  if (c !== 0) return c > 0 ? a : b;
  return a.inclusive ? b : a;
}

/**
 * Walk the index: the positions of the documents whose keys fall in the range, in key order.
 * @param {Record<string, any>[]} docs
 * @param {Seek} seek
 */
/**
 * The B+ tree of an index over these documents: keys in MongoDB's order, each pointing at
 * document positions. Built the same way every time, so node ids match a seek's path.
 * @param {Record<string, any>[]} docs
 * @param {string[]} fields
 */
export function buildTree(docs, fields) {
  const tree = new BTree(undefined, compareValues);
  docs.forEach((doc, i) => {
    for (const key of keysOf(doc, fields)) tree.insert(key, i);
  });
  return tree;
}

export function runSeek(docs, seek) {
  const tree = buildTree(docs, seek.index.fields);
  const found = tree.range({
    low: seek.low && [seek.low.value],
    high: seek.high && [seek.high.value],
    lowInclusive: seek.low?.inclusive ?? true,
    highInclusive: seek.high?.inclusive ?? true,
  });
  const positions = [...new Set(found.rows)]; // a multikey index can point at one document several times
  return {
    positions,
    keysExamined: found.rows.length,
    path: found.path,
    leaves: found.leaves,
    height: tree.height(),
  };
}

/** Index keys for one document: one per element when a field holds an array (multikey). */
function keysOf(doc, fields) {
  let keys = [[]];
  for (const field of fields) {
    const { values } = resolve(doc, field);
    const flat = values
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .filter((v) => v !== null && v !== undefined);
    if (flat.length === 0) return []; // documents without the field aren't indexed
    const unique = flat.filter((v, i) => flat.findIndex((w) => deepEqual(v, w)) === i);
    keys = keys.flatMap((k) => unique.map((v) => [...k, v]));
  }
  return keys;
}

/** "year_1 [1990, 2000)" style bounds for the plan. @param {Seek} seek */
export function describeSeek({ index, low, high }) {
  const show = (v) => JSON.stringify(v);
  if (low && high && compareValues(low.value, high.value) === 0)
    return `${index.name}  ${index.fields[0]} = ${show(low.value)}`;
  const from = low ? `${low.inclusive ? '[' : '('}${show(low.value)}` : '[MinKey';
  const to = high ? `${show(high.value)}${high.inclusive ? ']' : ')'}` : 'MaxKey]';
  return `${index.name}  ${index.fields[0]} ${from}, ${to}`;
}
