// Running document reads (FR-DOC-2): find, findOne and countDocuments, as a small plan of stages
// named like MongoDB's explain() output, root first:
//
//   db.books.find({ year: { $gt: 2000 } }, { title: 1 }).sort({ year: -1 }).limit(3)
//
//   PROJECTION title
//   └─ LIMIT 3
//      └─ SORT year -1
//         └─ COLLSCAN books  filter: { year: { $gt: 2000 } }
//
// COLLSCAN reads every document and keeps those that match (in MongoDB the filter lives inside
// the scan stage). Each stage counts documents in and out, and records trace steps.
// Index scans (IXSCAN) come with #21.

/** @import { DocumentDatabase } from '../types.js' */
/** @import { Operation } from './parser.js' */
/** @import { PlanTree, Stats, TraceStep } from '../trace.js' */
import { StepRecorder, TRACE_VERSION } from '../trace.js';
import { compareValues, getPath, matches, resolve } from './match.js';

/**
 * @typedef {object} ReadResult
 * @property {Record<string, any>[]} [documents]  find, findOne
 * @property {number} [count]                     countDocuments
 * @property {PlanTree} plan
 * @property {Stats} stats
 * @property {import('../trace.js').Trace} [trace]
 * @property {boolean} changed
 */

/**
 * @param {DocumentDatabase} db
 * @param {Operation} operation
 * @param {{ trace?: boolean, traceLimit?: number }} [options]
 * @returns {ReadResult}
 */
export function read(db, operation, options = {}) {
  const started = performance.now();
  const { op, collection, args } = operation;
  const docs = db.collections[collection] ?? [];
  const recorder = options.trace ? new StepRecorder(options.traceLimit) : null;
  const step = (/** @type {TraceStep} */ s) => recorder?.add(s);
  /** @type {Record<string, { rowsIn: number, rowsOut: number }>} */
  const nodes = {};

  // Build the plan from the bottom up, then number it from the top (n1 = root).
  /** @type {(PlanTree & { run: (input: any[]) => any[] })[]} */
  const stages = [];
  const add = (opName, detail, run) => stages.push({ id: '', op: opName, detail, children: [], run });

  add(
    'COLLSCAN',
    `${collection}${Object.keys(args.filter).length ? `  filter: ${short(args.filter)}` : ''}`,
    () =>
      docs.filter((doc) => {
        const ref = { collection, id: doc._id };
        step({ node: stages[0].id, kind: 'read', ref });
        const verdict = matches(args.filter, doc);
        if (verdict.ok) step({ node: stages[0].id, kind: 'emit', ref });
        else step({ node: stages[0].id, kind: 'discard', ref, reason: /** @type {any} */ (verdict).reason });
        return verdict.ok;
      }),
  );
  if (op === 'countDocuments') {
    add('COUNT', 'count matching documents', (input) => input);
  } else {
    if (args.sort)
      add(
        'SORT',
        Object.entries(args.sort)
          .map(([f, d]) => `${f} ${d}`)
          .join(', '),
        (input) => sortDocs(input, args.sort),
      );
    if (args.skip) {
      add('SKIP', String(args.skip), (input) => {
        input.slice(0, args.skip).forEach((d) =>
          step({
            node: current().id,
            kind: 'discard',
            ref: { collection, id: d._id },
            reason: 'skipped by skip()',
          }),
        );
        return input.slice(args.skip);
      });
    }
    const limit = op === 'findOne' ? 1 : args.limit;
    if (limit !== undefined && limit !== 0) {
      add('LIMIT', String(limit), (input) => {
        input.slice(limit).forEach((d) =>
          step({
            node: current().id,
            kind: 'discard',
            ref: { collection, id: d._id },
            reason: 'past limit()',
          }),
        );
        return input.slice(0, limit);
      });
    }
    if (Object.keys(args.projection).length) {
      add('PROJECTION', describeProjection(args.projection), (input) =>
        input.map((d) => project(d, args.projection)),
      );
    }
  }

  // Link each stage to the one below it, number from the root, then run bottom-up.
  for (let i = 1; i < stages.length; i++) stages[i].children = [stages[i - 1]];
  stages.toReversed().forEach((s, i) => (s.id = `n${i + 1}`));
  let index = 0;
  const current = () => stages[index];
  let rows = [];
  for (; index < stages.length; index++) {
    const stage = stages[index];
    const before = index === 0 ? docs.length : rows.length;
    rows = stage.run(rows);
    nodes[stage.id] = { rowsIn: before, rowsOut: rows.length };
  }

  const plan = strip(stages.at(-1));
  /** @type {Stats} */
  const stats = {
    examined: docs.length,
    returned: op === 'countDocuments' ? 1 : rows.length,
    indexUsed: null,
    ms: Math.round((performance.now() - started) * 100) / 100,
    nodes,
  };
  /** @type {ReadResult} */
  const result =
    op === 'countDocuments'
      ? { count: rows.length, plan, stats, changed: false }
      : { documents: structuredClone(rows), plan, stats, changed: false };
  if (recorder) {
    result.trace = {
      version: TRACE_VERSION,
      engine: 'document',
      query: operation.source,
      plan,
      steps: recorder.steps,
      truncated: recorder.truncated,
      stats,
    };
  }
  return result;
}

/** Sort by several fields; an array sorts by its smallest element ascending, its largest descending. */
export function sortDocs(docs, spec) {
  const keys = Object.entries(spec);
  const keyOf = (doc, field, direction) => {
    const { values } = resolve(doc, field);
    const flat = values.flatMap((v) => (Array.isArray(v) ? (v.length ? v : [undefined]) : [v]));
    if (flat.length === 0) return undefined;
    return flat.reduce((best, v) => (compareValues(v, best) * direction < 0 ? v : best));
  };
  return docs
    .map((doc, i) => ({ doc, i, keys: keys.map(([f, d]) => keyOf(doc, f, d)) }))
    .sort((a, b) => {
      for (let k = 0; k < keys.length; k++) {
        const c = compareValues(a.keys[k], b.keys[k]) * keys[k][1];
        if (c !== 0) return c;
      }
      return a.i - b.i;
    })
    .map((x) => x.doc);
}

/**
 * Keep or drop fields. { title: 1 } keeps title (and _id); { pages: 0 } drops pages; { _id: 0 } drops _id.
 * Dot-paths keep or drop inside nested objects (and inside each element of an array).
 */
export function project(doc, spec) {
  const entries = Object.entries(spec);
  const including = entries.some(([k, v]) => k !== '_id' && (v === 1 || v === true));
  const keepId = !entries.some(([k, v]) => k === '_id' && (v === 0 || v === false));
  if (including) {
    const out = keepId && '_id' in doc ? { _id: doc._id } : {};
    for (const [path, v] of entries)
      if (path !== '_id' && (v === 1 || v === true)) copyPath(doc, out, path.split('.'));
    return out;
  }
  const out = structuredClone(doc);
  for (const [path, v] of entries) if (v === 0 || v === false) dropPath(out, path.split('.'));
  if (!keepId) delete out._id;
  return out;
}

/** @param {any} from @param {any} to @param {string[]} parts */
function copyPath(from, to, parts) {
  const [part, ...rest] = parts;
  if (from === null || typeof from !== 'object' || !(part in from)) return;
  const value = from[part];
  if (rest.length === 0) {
    to[part] = structuredClone(value);
  } else if (Array.isArray(value)) {
    to[part] = value
      .filter((v) => v && typeof v === 'object')
      .map((item, i) => {
        const target = to[part]?.[i] ?? {};
        copyPath(item, target, rest);
        return target;
      });
  } else if (value && typeof value === 'object') {
    to[part] ??= {};
    copyPath(value, to[part], rest);
  }
}

/** @param {any} target @param {string[]} parts */
function dropPath(target, parts) {
  const [part, ...rest] = parts;
  if (target === null || typeof target !== 'object') return;
  if (Array.isArray(target)) return target.forEach((item) => dropPath(item, parts));
  if (rest.length === 0) delete target[part];
  else dropPath(target[part], rest);
}

function describeProjection(spec) {
  return Object.entries(spec)
    .map(([k, v]) => (v === 0 || v === false ? `-${k}` : k))
    .join(', ');
}

/** A value as shell-style text for the plan: { year: { $gt: 2000 } }, { "a.b": [1, 2] } */
export function short(value) {
  if (Array.isArray(value)) return `[${value.map(short).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    const key = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
    return `{ ${entries.map(([k, v]) => `${key(k)}: ${short(v)}`).join(', ')} }`;
  }
  return JSON.stringify(value);
}

function strip(node) {
  return { id: node.id, op: node.op, detail: node.detail, children: node.children.map(strip) };
}

export { getPath };
