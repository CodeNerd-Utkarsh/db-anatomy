// The trace: a record of what an engine did, which the UI replays step by step (spec §6, FR-API-2).
// Both engines produce this same shape, so one set of visual components can show either.
// The schema is docs/schema/trace-v1.json; bump TRACE_VERSION when the shape changes.
//
//   {
//     version: 1,
//     engine: 'relational',
//     query: "SELECT title FROM books WHERE year > 2000",
//     plan:  { id: 'n1', op: 'Project', detail: 'title', children: [ … ] },
//     steps: [ { node: 'n3', kind: 'read', ref: { table: 'books', row: 0 } }, … ],
//     truncated: false,
//     stats: { examined: 60, returned: 12, indexUsed: null, ms: 0.4, nodes: { n1: { rowsIn: 12, rowsOut: 12 } } }
//   }

export const TRACE_VERSION = 1;

/** Steps kept per trace (NFR-PERF): enough to step through, small enough to send and animate. */
export const TRACE_LIMIT = 5000;

/**
 * @typedef {{ table: string, row: number }} RowRef  row: 0-based position in the table
 * @typedef {{ collection: string, id: string | number }} DocRef  id: the document's _id
 * @typedef {RowRef | DocRef} Ref
 * @typedef {'read' | 'emit' | 'discard' | 'seek'} StepKind
 *   read:    an operator took a row from storage
 *   emit:    an operator passed a row (or joined pair, or group) up to its parent
 *   discard: an operator dropped a row; `reason` says why
 *   seek:    an index lookup walked its tree; `path` (root → leaf) and `leaves` (walked along)
 * @typedef {object} TraceStep
 * @property {string} node  the plan node doing it
 * @property {StepKind} kind
 * @property {Ref} [ref]                  one row or document
 * @property {(Ref | null)[]} [refs]      several (joins, groups); null = the NULL side of a LEFT JOIN
 * @property {string} [reason]
 * @property {string[]} [path]
 * @property {string[]} [leaves]
 *
 * @typedef {{ id: string, op: string, detail: string, children: PlanTree[] }} PlanTree
 * @typedef {{ rowsIn: number, rowsOut: number, comparisons?: number,
 *             seek?: { path: string[], leaves: string[], height: number, index?: string, source?: string } }} NodeStats
 * @typedef {{ examined: number, returned: number, indexUsed: string | null, ms: number,
 *             nodes: Record<string, NodeStats> }} Stats
 *
 * @typedef {object} Trace
 * @property {number} version
 * @property {'relational' | 'document'} engine
 * @property {string} query
 * @property {PlanTree} plan
 * @property {TraceStep[]} steps
 * @property {boolean} truncated  true when steps stopped at the limit (the query itself still finished)
 * @property {Stats} stats
 */

/** Collects steps up to a limit. */
export class StepRecorder {
  constructor(limit = TRACE_LIMIT) {
    this.limit = limit;
    /** @type {TraceStep[]} */
    this.steps = [];
    this.truncated = false;
  }

  /** @param {TraceStep} step */
  add(step) {
    if (this.steps.length < this.limit) this.steps.push(step);
    else this.truncated = true;
  }
}
