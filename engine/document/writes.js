// Document writes (FR-DOC-1, -3, -4): insert, update with operators, upsert, delete.
//
// Atomicity follows MongoDB: ONE document is all-or-nothing. If any operator fails on it
// ($inc on text, $push onto a non-array…), that document stays exactly as it was. But a write
// that touches MANY documents is not a transaction: if the 3rd of 5 fails, the first 2 stay
// changed. The error says so (`completed`), and the caller saves what did change, just as
// MongoDB would have. Compare that with SQL, where the whole statement is undone (M4 explores this).

/** @import { DocumentDatabase, DocIndexDef } from '../types.js' */
/** @import { Operation } from './parser.js' */
import { idMaker } from './ids.js';
import { deepEqual, matches, resolve } from './match.js';
import { DocError } from './errors.js';

/**
 * @typedef {{ collection: string, kind: 'insert' | 'update' | 'delete', before: Record<string, any> | null, after: Record<string, any> | null }} Change
 * @typedef {object} WriteResult
 * @property {string} message
 * @property {boolean} changed
 * @property {Change[]} changes
 * @property {number} [matched]
 * @property {number} [modified]
 * @property {number} [deleted]
 * @property {(string | number)[]} [insertedIds]
 * @property {string | number} [upsertedId]
 * @property {number} [examined]  documents checked against the filter (for the cost counter)
 */

/**
 * @param {DocumentDatabase} db  changed in place
 * @param {Operation} operation
 * @returns {WriteResult}
 */
export function write(db, operation) {
  const { op, collection, args } = operation;
  /** @type {Change[]} */
  const changes = [];
  try {
    switch (op) {
      case 'insertOne':
      case 'insertMany':
        return insert(db, collection, op === 'insertOne' ? [args.document] : args.documents, changes);
      case 'updateOne':
      case 'updateMany':
        return update(db, collection, args, op === 'updateOne', changes);
      case 'deleteOne':
      case 'deleteMany':
        return remove(db, collection, args.filter, op === 'deleteOne', changes);
    }
  } catch (error) {
    if (error instanceof DocError) {
      error.pos ??= operation.pos;
      error.completed = changes; // writes that happened before the failure (they stay, as in MongoDB)
    }
    throw error;
  }
  throw new DocError(`${op} is not a write`, { code: 'invalid' });
}

// ── insert ──

function insert(db, collection, docs, changes) {
  const target = (db.collections[collection] ??= []); // inserting into a new collection creates it, as in MongoDB
  const next = idMaker(target.map((d) => d._id));
  const ids = [];
  for (const [i, input] of docs.entries()) {
    const doc =
      '_id' in input && input._id !== null
        ? structuredClone(input)
        : { _id: next(), ...structuredClone(input) };
    checkId(doc._id, collection);
    checkUnique(db, collection, doc, null, docs.length > 1 ? `document ${i + 1}` : 'the document');
    target.push(doc);
    ids.push(doc._id);
    changes.push({ collection, kind: 'insert', before: null, after: structuredClone(doc) });
  }
  const n = ids.length;
  return {
    message: `Inserted ${n} document${n === 1 ? '' : 's'} into ${collection}`,
    changed: n > 0,
    changes,
    insertedIds: ids,
  };
}

// ── update ──

/** @param {Record<string, any>} args */
function update(db, collection, args, onlyOne, changes) {
  const { filter, update: spec, upsert } = args;
  checkConflicts(spec);
  const target = db.collections[collection] ?? [];
  let matched = 0;
  let modified = 0;
  let examined = 0;
  for (let i = 0; i < target.length; i++) {
    examined++;
    if (!matches(filter, target[i]).ok) continue;
    matched++;
    const before = target[i];
    const after = applyUpdate(before, spec); // on a copy: throws before anything changes
    if (!deepEqual(before, after)) {
      checkUnique(db, collection, after, before, `document ${JSON.stringify(before._id)}`);
      target[i] = after;
      modified++;
      changes.push({
        collection,
        kind: 'update',
        before: structuredClone(before),
        after: structuredClone(after),
      });
    }
    if (onlyOne) break;
  }

  if (matched === 0 && upsert) {
    const base = seedFromFilter(filter);
    const doc = applyUpdate(base, spec, true);
    if (!('_id' in doc)) Object.assign(doc, { _id: idMaker(target.map((d) => d._id))(), ...doc });
    const ordered = { _id: doc._id, ...doc };
    checkId(ordered._id, collection);
    checkUnique(db, collection, ordered, null, 'the upserted document');
    (db.collections[collection] ??= []).push(ordered); // an upsert may create the collection
    changes.push({ collection, kind: 'insert', before: null, after: structuredClone(ordered) });
    return {
      message: `No match, so inserted a new document into ${collection} (upsert)`,
      changed: true,
      changes,
      matched: 0,
      modified: 0,
      upsertedId: ordered._id,
      examined,
    };
  }
  return {
    message: `Matched ${matched} document${matched === 1 ? '' : 's'} in ${collection}, modified ${modified}`,
    changed: modified > 0,
    changes,
    matched,
    modified,
    examined,
  };
}

/**
 * Apply update operators to a copy of the document; the original is never touched.
 * @param {Record<string, any>} doc
 * @param {Record<string, Record<string, any>>} spec
 */
export function applyUpdate(doc, spec, inserting = false) {
  const out = structuredClone(doc);
  for (const [op, fields] of Object.entries(spec)) {
    for (const [path, value] of Object.entries(fields)) {
      if (path === '_id' || path.startsWith('_id.')) {
        if (inserting && op === '$set') {
          out._id = value;
          continue;
        }
        throw new DocError(`${op} can't change _id`, {
          code: 'immutable',
          hint: 'Delete the document and insert a new one instead',
        });
      }
      switch (op) {
        case '$set':
          setPath(out, path, structuredClone(value));
          break;
        case '$unset':
          unsetPath(out, path);
          break;
        case '$inc': {
          const current = getOne(out, path);
          if (current === undefined) setPath(out, path, value);
          else if (typeof current !== 'number') {
            throw new DocError(`Can't $inc ${path}: it holds ${describe(current)}, not a number`, {
              code: 'type',
              hint: `Use $set to replace it`,
            });
          } else setPath(out, path, current + value);
          break;
        }
        case '$push': {
          const current = getOne(out, path);
          const items =
            value && typeof value === 'object' && !Array.isArray(value) && '$each' in value
              ? value.$each
              : [value];
          if (!Array.isArray(items)) throw new DocError('$each takes an array', { code: 'invalid' });
          if (current === undefined) setPath(out, path, structuredClone(items));
          else if (!Array.isArray(current)) {
            throw new DocError(`Can't $push to ${path}: it holds ${describe(current)}, not an array`, {
              code: 'type',
              hint: 'Use $set to make it an array first',
            });
          } else current.push(...structuredClone(items));
          break;
        }
        case '$pull': {
          const current = getOne(out, path);
          if (current === undefined) break;
          if (!Array.isArray(current))
            throw new DocError(`Can't $pull from ${path}: it holds ${describe(current)}, not an array`, {
              code: 'type',
            });
          setPath(
            out,
            path,
            current.filter((item) => !pullMatches(item, value)),
          );
          break;
        }
      }
    }
  }
  return out;
}

/** $pull: { tags: "x" } removes "x"; { qty: { $lt: 2 } } removes matching numbers; { items: { qty: 0 } } removes matching documents. */
function pullMatches(item, condition) {
  const isObject = condition && typeof condition === 'object' && !Array.isArray(condition);
  if (!isObject) return deepEqual(item, condition);
  if (Object.keys(condition).some((k) => k.startsWith('$'))) return matches({ v: condition }, { v: item }).ok;
  return item && typeof item === 'object' && !Array.isArray(item) && matches(condition, item).ok;
}

/** { $set: { a: 1 }, $inc: { a: 1 } } would update a twice: refuse, as MongoDB does. */
function checkConflicts(spec) {
  const seen = new Map();
  for (const [op, fields] of Object.entries(spec)) {
    for (const path of Object.keys(fields)) {
      for (const [other, otherOp] of seen) {
        if (path === other || path.startsWith(`${other}.`) || other.startsWith(`${path}.`)) {
          throw new DocError(`${op} ${path} and ${otherOp} ${other} would both change the same field`, {
            code: 'invalid',
            hint: 'Use one operator per field',
          });
        }
      }
      seen.set(path, op);
    }
  }
}

/** For an upsert, the new document starts with the filter's plain equalities: { name: 'Ada', "a.b": 1 }. */
function seedFromFilter(filter) {
  const doc = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key.startsWith('$')) continue;
    const isOps =
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).some((k) => k.startsWith('$'));
    if (!isOps) setPath(doc, key, structuredClone(value));
    else if ('$eq' in value) setPath(doc, key, structuredClone(value.$eq));
  }
  return doc;
}

// ── delete ──

function remove(db, collection, filter, onlyOne, changes) {
  if (!(collection in db.collections))
    return {
      message: `Deleted 0 documents from ${collection}`,
      changed: false,
      changes,
      deleted: 0,
      examined: 0,
    };
  const target = db.collections[collection];
  const kept = [];
  let examined = 0;
  for (const doc of target) {
    const checking = !onlyOne || changes.length === 0; // deleteOne stops checking after its match
    if (checking) examined++;
    const hit = checking && matches(filter, doc).ok;
    if (hit) changes.push({ collection, kind: 'delete', before: structuredClone(doc), after: null });
    else kept.push(doc);
  }
  db.collections[collection] = kept;
  const n = changes.length;
  return {
    message: `Deleted ${n} document${n === 1 ? '' : 's'} from ${collection}`,
    changed: n > 0,
    changes,
    deleted: n,
    examined,
  };
}

// ── constraints ──

function checkId(id, collection) {
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new DocError(`_id must be text or a number, not ${describe(id)}`, { code: 'invalid', collection });
  }
}

/**
 * _id is always unique; so is every index marked unique in _meta.json.
 * @param {Record<string, any>} doc  the new or changed document
 * @param {Record<string, any> | null} replacing  the document it replaces (an update), which doesn't count
 */
function checkUnique(db, collection, doc, replacing, what) {
  /** @type {DocIndexDef[]} */
  const unique = [
    { collection, fields: ['_id'], unique: true },
    ...db.meta.indexes.filter((i) => i.collection === collection && i.unique),
  ];
  for (const index of unique) {
    const key = index.fields.map((f) => resolve(doc, f).values[0]);
    if (key.every((v) => v === undefined)) continue; // like a sparse index: documents without the fields don't clash
    const clash = db.collections[collection].find(
      (other) =>
        other !== replacing && index.fields.every((f, k) => deepEqual(resolve(other, f).values[0], key[k])),
    );
    if (clash) {
      const fields = index.fields.join(', ');
      throw new DocError(
        `Duplicate key: ${what} has ${fields} = ${JSON.stringify(key.length === 1 ? key[0] : key)}, which document ${JSON.stringify(clash._id)} already has`,
        {
          code: 'duplicate',
          collection,
          hint:
            index.fields[0] === '_id' && index.fields.length === 1
              ? 'Every _id must be different; leave _id out to get a new one'
              : `A unique index on ${collection} (${fields}) allows each value once`,
        },
      );
    }
  }
}

// ── paths ──

function getOne(doc, path) {
  const { values } = resolve(doc, path);
  return values.length === 1 ? values[0] : undefined;
}

/** Set a dot-path, creating objects on the way; numeric parts index into arrays. */
export function setPath(doc, path, value) {
  const parts = path.split('.');
  let node = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    const key = Array.isArray(node) ? arrayIndex(node, part, path) : part;
    if (node[key] === undefined || node[key] === null) node[key] = {};
    else if (typeof node[key] !== 'object') {
      throw new DocError(
        `Can't set ${path}: ${parts.slice(0, i + 1).join('.')} holds ${describe(node[key])}, not a document`,
        { code: 'type' },
      );
    }
    node = node[key];
  }
  const last = parts.at(-1);
  node[Array.isArray(node) ? arrayIndex(node, last, path) : last] = value;
}

function unsetPath(doc, path) {
  const parts = path.split('.');
  let node = doc;
  for (const part of parts.slice(0, -1)) {
    if (node === null || typeof node !== 'object') return;
    node = node[part];
  }
  if (node && typeof node === 'object' && !Array.isArray(node)) delete node[parts.at(-1)];
  else if (Array.isArray(node) && /^\d+$/.test(parts.at(-1))) node[Number(parts.at(-1))] = null; // MongoDB leaves a null in arrays
}

function arrayIndex(array, part, path) {
  if (!/^\d+$/.test(part))
    throw new DocError(`Can't set ${path}: ${part} is not a position in an array`, {
      code: 'type',
      hint: 'Use a number, e.g. items.0.qty',
    });
  return Number(part);
}

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') return 'a document';
  return `${typeof value === 'string' ? 'text' : `a ${typeof value}`} ${JSON.stringify(value)}`;
}
