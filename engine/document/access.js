// How a read gets its documents: every one (COLLSCAN), or through an index (IXSCAN → FETCH),
// as MongoDB's explain() shows it. Shared by find (query.js) and aggregate (aggregate.js).
//
//   COLLSCAN books  filter: { year: 1999 }        read all 60, keep the matches
//
//   FETCH  filter: { year: 1999 }                 read only the documents the index pointed at,
//   └─ IXSCAN year_1  year = 1999                 and check the whole filter on each

/** @import { DocumentDatabase } from '../types.js' */
/** @import { TraceStep } from '../trace.js' */
import { chooseIndex, describeSeek, runSeek } from './indexes.js';
import { matches } from './match.js';

/**
 * @typedef {object} AccessStage
 * @property {string} id
 * @property {string} op
 * @property {string} detail
 * @property {(input: any[], id: string) => any[]} run
 * @property {number} [rowsIn]  set by run when it differs from the input length
 * @property {{ path: string[], leaves: string[], height: number, index?: string, source?: string }} [seek]
 */

/**
 * The first stages of a read plan, leaf first.
 * @param {DocumentDatabase} db
 * @param {string} collection
 * @param {Record<string, any>} filter
 * @param {{ index?: boolean }} options  index: false = always scan (to compare)
 * @param {(step: TraceStep) => void} step
 * @param {(doc: Record<string, any>) => any} [wrap]  shape of what the stages pass on
 * @returns {{ stages: AccessStage[], examined: () => number, indexUsed: string | null }}
 */
export function accessStages(db, collection, filter, options, step, wrap = (doc) => doc) {
  const docs = db.collections[collection] ?? [];
  const seek = options.index === false ? null : chooseIndex(db, collection, filter);
  const hasFilter = Object.keys(filter).length > 0;
  let examined = 0;

  /** Read one document, check the filter, record why it was kept or not. */
  const check = (doc, id) => {
    examined++;
    const ref = { collection, id: doc._id };
    step({ node: id, kind: 'read', ref });
    const verdict = matches(filter, doc);
    if (verdict.ok) step({ node: id, kind: 'emit', ref });
    else step({ node: id, kind: 'discard', ref, reason: /** @type {any} */ (verdict).reason });
    return verdict.ok;
  };

  if (!seek) {
    return {
      stages: [
        {
          id: '',
          op: 'COLLSCAN',
          detail: `${collection}${hasFilter ? `  filter: ${short(filter)}` : ''}`,
          run: (_input, id) => docs.filter((doc) => check(doc, id)).map(wrap),
          rowsIn: docs.length,
        },
      ],
      examined: () => examined,
      indexUsed: null,
    };
  }

  /** @type {AccessStage} */
  const ixscan = {
    id: '',
    op: 'IXSCAN',
    detail: `${collection}  ${describeSeek(seek)}`,
    run: (_input, id) => {
      const found = runSeek(docs, seek);
      ixscan.rowsIn = found.keysExamined; // keys looked at in the index
      ixscan.seek = {
        path: found.path,
        leaves: found.leaves,
        height: found.height,
        index: seek.index.name,
        source: collection,
      };
      step({ node: id, kind: 'seek', path: found.path, leaves: found.leaves });
      return found.positions;
    },
  };
  /** @type {AccessStage} */
  const fetch = {
    id: '',
    op: 'FETCH',
    detail: hasFilter ? `filter: ${short(filter)}` : 'documents',
    run: (positions, id) =>
      positions
        .map((i) => docs[i])
        .filter((doc) => check(doc, id))
        .map(wrap),
  };
  return { stages: [ixscan, fetch], examined: () => examined, indexUsed: seek.index.name };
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
