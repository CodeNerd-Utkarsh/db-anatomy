// The aggregation pipeline (FR-DOC-5): documents flow through stages, each one reshaping them.
//
//   db.orders.aggregate([
//     { $match: { status: "shipped" } },                               keep some
//     { $unwind: "$items" },                                           one per line item
//     { $group: { _id: "$items.name", sold: { $sum: "$items.qty" } } }, one per product
//     { $sort: { sold: -1 } }, { $limit: 3 },                          top three
//   ])
//
// The plan is the pipeline, root last-stage first, over a COLLSCAN of the collection (or an IXSCAN
// when the pipeline starts with a $match an index can serve). Each item
// carries the source documents it came from (`refs`), so after $group or $lookup the step-through
// can still show which documents made it.

/** @import { DocumentDatabase } from '../types.js' */
/** @import { Operation } from './parser.js' */
/** @import { DocRef, PlanTree, Stats, TraceStep } from '../trace.js' */
import { StepRecorder, TRACE_VERSION } from '../trace.js';
import { DocError } from './errors.js';
import { ACCUMULATORS, accumulate, evaluate } from './expressions.js';
import { getPath, matches, resolve } from './match.js';
import { accessStages } from './access.js';
import { project, short, sortDocs } from './query.js';
import { setPath } from './writes.js';

/** @typedef {{ doc: Record<string, any>, refs: DocRef[] }} Item */

/**
 * @param {DocumentDatabase} db
 * @param {Operation} operation
 * @param {{ trace?: boolean, traceLimit?: number, index?: boolean }} [options]
 */
export function aggregate(db, operation, options = {}) {
  const started = performance.now();
  const { collection, args } = operation;
  const recorder = options.trace ? new StepRecorder(options.traceLimit) : null;
  const step = (/** @type {TraceStep} */ s) => recorder?.add(s);
  let examined = 0; // documents read from other collections by $lookup

  // A leading $match is folded into how the collection is read, so it can use an index (as MongoDB does).
  const [first] = args.pipeline;
  const leadingMatch = first && '$match' in first ? first.$match : null;
  const access = accessStages(db, collection, leadingMatch ?? {}, options, step, (doc) => ({
    doc,
    refs: [{ collection, id: doc._id }],
  }));

  /** @type {{ id: string, op: string, detail: string, run: (items: Item[], id: string) => Item[], rowsIn?: number, seek?: any }[]} */
  const stages = [...access.stages];

  args.pipeline.forEach((stage, i) => {
    if (i === 0 && leadingMatch) return;
    const [name] = Object.keys(stage);
    const spec = stage[name];
    const where = `Stage ${i + 1} (${name})`;
    const fail = (message, hint) => {
      throw new DocError(`${where}: ${message}`, { code: 'invalid', pos: operation.pos, hint });
    };
    stages.push({ id: '', op: name, detail: detailOf(name, spec), run: stageRunner(name, spec, fail) });
  });

  /** @returns {(items: Item[], id: string) => Item[]} */
  function stageRunner(name, spec, fail) {
    switch (name) {
      case '$match':
        return (items, id) =>
          items.filter((item) => {
            const verdict = matches(spec, item.doc);
            if (verdict.ok) step({ node: id, kind: 'emit', refs: item.refs });
            else
              step({
                node: id,
                kind: 'discard',
                refs: item.refs,
                reason: /** @type {any} */ (verdict).reason,
              });
            return verdict.ok;
          });

      case '$project': {
        if (!isObject(spec) || Object.keys(spec).length === 0)
          fail('takes an object like { title: 1, total: { $sum: "$items.qty" } }');
        const entries = Object.entries(spec);
        const isFlag = (v) => v === 0 || v === 1 || v === true || v === false;
        const excluding = entries.every(([, v]) => v === 0 || v === false);
        if (!excluding && entries.some(([k, v]) => k !== '_id' && (v === 0 || v === false))) {
          fail("can't mix excluding fields (0) with including or computing them (except _id: 0)");
        }
        return (items) =>
          items.map((item) => {
            if (excluding) return { ...item, doc: project(item.doc, spec) };
            const flags = Object.fromEntries(entries.filter(([, v]) => isFlag(v)));
            const computed = entries.filter(([, v]) => !isFlag(v));
            // _id comes along unless the projection says _id: 0 or computes a new _id.
            const keepId = !('_id' in spec) || spec._id === 1 || spec._id === true;
            const out = keepId && '_id' in item.doc ? { _id: item.doc._id } : {};
            const included = Object.keys(flags).filter((k) => k !== '_id' && flags[k]);
            if (included.length)
              Object.assign(out, project(item.doc, Object.fromEntries(included.map((k) => [k, 1]))));
            if (!keepId) delete out._id;
            for (const [key, expr] of computed) {
              const value = evaluate(expr, item.doc);
              if (value !== undefined) setPath(out, key, value); // a missing field stays missing, as in MongoDB
            }
            return { ...item, doc: out };
          });
      }

      case '$group': {
        if (!isObject(spec) || !('_id' in spec))
          fail(
            'needs an _id: what to group by',
            'e.g. { _id: "$genre", n: { $sum: 1 } }, or _id: null for one group',
          );
        const outputs = Object.entries(spec).filter(([k]) => k !== '_id');
        for (const [field, acc] of outputs) {
          const ops = isObject(acc) ? Object.keys(acc) : [];
          if (ops.length !== 1 || !ACCUMULATORS.includes(ops[0])) {
            fail(
              `${field} needs one accumulator, like { $sum: "$qty" }`,
              `Accumulators: ${ACCUMULATORS.join(' ')}`,
            );
          }
        }
        return (items, id) => {
          /** @type {Map<string, { key: any, items: Item[] }>} */
          const groups = new Map();
          for (const item of items) {
            const key = evaluate(spec._id, item.doc) ?? null;
            const k = JSON.stringify(key);
            if (!groups.has(k)) groups.set(k, { key, items: [] });
            groups.get(k).items.push(item);
          }
          return [...groups.values()].map(({ key, items: members }) => {
            const doc = { _id: key };
            for (const [field, acc] of outputs) {
              const [op] = Object.keys(acc);
              doc[field] = accumulate(
                op,
                acc[op],
                members.map((m) => m.doc),
              );
            }
            const refs = members.flatMap((m) => m.refs);
            step({
              node: id,
              kind: 'emit',
              refs,
              reason: `group ${JSON.stringify(key)}: ${members.length} document${members.length === 1 ? '' : 's'}`,
            });
            return { doc, refs };
          });
        };
      }

      case '$sort': {
        if (!isObject(spec) || !Object.values(spec).every((d) => d === 1 || d === -1))
          fail('takes { field: 1 or -1 }');
        return (items) => {
          const itemOf = new Map(items.map((item) => [item.doc, item]));
          return sortDocs(
            items.map((item) => item.doc),
            spec,
          ).map((doc) => itemOf.get(doc));
        };
      }

      case '$limit':
      case '$skip': {
        if (!Number.isInteger(spec) || spec < (name === '$limit' ? 1 : 0))
          fail(`takes a whole number${name === '$limit' ? ' above 0' : ''}`);
        return (items, id) => {
          const kept = name === '$limit' ? items.slice(0, spec) : items.slice(spec);
          const dropped = name === '$limit' ? items.slice(spec) : items.slice(0, spec);
          for (const it of dropped)
            step({
              node: id,
              kind: 'discard',
              refs: it.refs,
              reason: name === '$limit' ? 'past $limit' : 'skipped by $skip',
            });
          return kept;
        };
      }

      case '$unwind': {
        const options = typeof spec === 'string' ? { path: spec } : spec;
        if (!isObject(options) || typeof options.path !== 'string' || !options.path.startsWith('$')) {
          fail('takes a field path like "$items", or { path: "$items", preserveNullAndEmptyArrays: true }');
        }
        const path = options.path.slice(1);
        const keepEmpty = options.preserveNullAndEmptyArrays === true;
        return (items, id) =>
          items.flatMap((item) => {
            const value = getPath(item.doc, path);
            if (Array.isArray(value) && value.length > 0) {
              return value.map((element) => {
                const doc = structuredClone(item.doc);
                setPath(doc, path, element);
                return { doc, refs: item.refs };
              });
            }
            if (value === undefined || value === null || Array.isArray(value)) {
              if (keepEmpty) return [item];
              step({
                node: id,
                kind: 'discard',
                refs: item.refs,
                reason: `${path} is ${value === undefined ? 'missing' : Array.isArray(value) ? 'an empty array' : 'null'}`,
              });
              return [];
            }
            return [item]; // a single value counts as a one-element array, as in MongoDB
          });
      }

      case '$lookup': {
        const keys = ['from', 'localField', 'foreignField', 'as'];
        if (!isObject(spec) || !keys.every((k) => typeof spec[k] === 'string')) {
          fail(
            'takes { from, localField, foreignField, as }',
            'e.g. { from: "customers", localField: "customer_id", foreignField: "_id", as: "customer" }',
          );
        }
        const { from, localField, foreignField, as } = spec;
        return (items) => {
          const foreign = db.collections[from] ?? [];
          examined += foreign.length;
          // Index the other collection by foreignField once (a hash join), instead of scanning it per document.
          const byKey = new Map();
          for (const f of foreign) {
            const { present, candidates } = resolve(f, foreignField);
            for (const v of present ? candidates : [null]) {
              const k = JSON.stringify(v);
              if (!byKey.has(k)) byKey.set(k, []);
              if (!byKey.get(k).includes(f)) byKey.get(k).push(f);
            }
          }
          return items.map((item) => {
            const { present, candidates } = resolve(item.doc, localField);
            const found = [];
            for (const v of present ? candidates : [null]) {
              for (const f of byKey.get(JSON.stringify(v)) ?? []) if (!found.includes(f)) found.push(f);
            }
            const doc = structuredClone(item.doc);
            setPath(doc, as, structuredClone(found));
            return { doc, refs: [...item.refs, ...found.map((f) => ({ collection: from, id: f._id }))] };
          });
        };
      }

      case '$count': {
        if (typeof spec !== 'string' || spec === '' || spec.startsWith('$') || spec.includes('.'))
          fail('takes the name of the output field, like "total"');
        // Like MongoDB, counting nothing gives no document at all (not { total: 0 }).
        return (items) =>
          items.length ? [{ doc: { [spec]: items.length }, refs: items.flatMap((i) => i.refs) }] : [];
      }
      default:
        return fail('is not supported');
    }
  }

  // Number the plan from the root (the last stage), then run from the source up.
  stages.toReversed().forEach((s, i) => (s.id = `n${i + 1}`));
  /** @type {Record<string, import('../trace.js').NodeStats>} */
  const nodes = {};
  let items = [];
  for (const stage of stages) {
    const before = items.length;
    items = stage.run(items, stage.id);
    nodes[stage.id] = {
      rowsIn: stage.rowsIn ?? before,
      rowsOut: items.length,
      ...(stage.seek && { seek: stage.seek }),
    };
  }

  /** @type {PlanTree} */
  let plan = null;
  for (const stage of stages)
    plan = { id: stage.id, op: stage.op, detail: stage.detail, children: plan ? [plan] : [] };

  /** @type {Stats} */
  const stats = {
    examined: access.examined() + examined,
    returned: items.length,
    indexUsed: access.indexUsed,
    ms: Math.round((performance.now() - started) * 100) / 100,
    nodes,
  };
  /** @type {any} */
  const result = { documents: structuredClone(items.map((i) => i.doc)), plan, stats, changed: false };
  if (args.explain) {
    delete result.documents;
    result.explain = true;
  }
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

function detailOf(name, spec) {
  if (name === '$lookup' && isObject(spec))
    return `${spec.from} on ${spec.localField} = ${spec.from}.${spec.foreignField} as ${spec.as}`;
  if (name === '$unwind') return typeof spec === 'string' ? spec : (spec?.path ?? '');
  return typeof spec === 'object' ? short(spec) : String(spec);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
