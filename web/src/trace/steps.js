// Reading a trace (spec §6) for the step player (FR-VIS-3): words for each step, and the state
// of every row or document as of a given step.

/**
 * @typedef {import('../../../engine/trace.js').Trace} Trace
 * @typedef {import('../../../engine/trace.js').TraceStep} TraceStep
 * @typedef {import('../../../engine/trace.js').Ref} Ref
 * @typedef {'read' | 'emit' | 'discard'} RowState
 */

/** A stable key for a row or document: "books#17", "members#7". */
export const refKey = (/** @type {Ref} */ ref) =>
  'table' in ref ? `${ref.table}#${ref.row}` : `${ref.collection}#${ref.id}`;

/** Where a ref lives: the table or collection name. */
export const sourceOf = (/** @type {Ref} */ ref) => ('table' in ref ? ref.table : ref.collection);

/** The rows or documents a step is about (null sides of a LEFT JOIN left out). */
export const refsOf = (/** @type {TraceStep} */ step) =>
  step.ref ? [step.ref] : (step.refs ?? []).filter(Boolean);

/** "books row 18" (1-based, like the grid) or "members _id 7". */
export function describeRef(/** @type {Ref} */ ref) {
  return 'table' in ref
    ? `${ref.table} row ${ref.row + 1}`
    : `${ref.collection} _id ${JSON.stringify(ref.id)}`;
}

/**
 * One step in words, e.g. "Filter dropped books row 18: year > 2015 is false".
 * @param {TraceStep} step
 * @param {Map<string, { op: string }>} nodes  plan nodes by id
 */
export function describeStep(step, nodes) {
  const op = nodes.get(step.node)?.op ?? step.node;
  const refs = refsOf(step);
  const what =
    refs.length === 0
      ? 'nothing'
      : refs.length === 1
        ? describeRef(refs[0])
        : refs.map(describeRef).join(' + ');
  switch (step.kind) {
    case 'seek':
      return `${op} walked the B+ tree: ${step.path?.length ?? 0} node${step.path?.length === 1 ? '' : 's'} down, then ${step.leaves?.length ?? 0} ${step.leaves?.length === 1 ? 'leaf' : 'leaves'}`;
    case 'read':
      return `${op} read ${what}`;
    case 'emit':
      return refs.length > 1 && step.reason
        ? `${op} passed on ${step.reason}`
        : `${op} passed on ${what}${step.reason ? ` (${step.reason})` : ''}`;
    case 'discard':
      return `${op} dropped ${what}${step.reason ? `: ${step.reason}` : ''}`;
    default:
      return `${op}: ${step.kind}`;
  }
}

/**
 * Every row's latest state after steps 0..upto, per source (table or collection).
 * A row is "read" once an operator takes it, "emit" once passed on, "discard" once dropped:
 * whatever happened to it last wins, so a row that passed the filter but fell past LIMIT shows dropped.
 *
 * @param {TraceStep[]} steps
 * @param {number} upto  index of the current step (inclusive); -1 = nothing yet
 * @returns {Map<string, Map<string, { ref: Ref, state: RowState }>>}  source → refKey → latest state
 */
export function rowStates(steps, upto) {
  /** @type {Map<string, Map<string, { ref: Ref, state: RowState }>>} */
  const out = new Map();
  for (let i = 0; i <= upto && i < steps.length; i++) {
    const step = steps[i];
    if (step.kind === 'seek') continue;
    for (const ref of refsOf(step)) {
      const source = sourceOf(ref);
      if (!out.has(source)) out.set(source, new Map());
      out.get(source).set(refKey(ref), { ref, state: /** @type {RowState} */ (step.kind) });
    }
  }
  return out;
}

/** The source the player should show at a step: that of the step itself, else the closest earlier one. */
export function sourceAt(/** @type {TraceStep[]} */ steps, /** @type {number} */ index) {
  for (let i = Math.min(index, steps.length - 1); i >= 0; i--) {
    const [ref] = refsOf(steps[i]);
    if (ref) return sourceOf(ref);
  }
  const first = steps.map(refsOf).find((r) => r.length);
  return first ? sourceOf(first[0]) : null;
}
