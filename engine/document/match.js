// Does a document match a filter? (FR-DOC-2), following MongoDB's rules.
//
//   { year: 1999 }                     year equals 1999
//   { year: { $gt: 2000, $lt: 2010 } } every condition must hold
//   { "address.city": "Eastvale" }     a dot-path reaches into nested objects
//   { tags: "poetry" }                 on an array: true if ANY element matches
//   { "items.qty": { $gt: 3 } }        dot-paths go through arrays too: any item with qty > 3
//   { returned: null }                 null matches a missing field as well as null
//   { $or: [ {…}, {…} ] }             logical operators combine whole filters
//
// Comparisons ($gt, $lt …) only compare values of the same kind: numbers with numbers, text with
// text (ISO dates are text, so they compare in time order). 5 > "4" is simply false, never an error.
//
// Every check returns why it failed, so the step-through view can say "year 1998 is not $gt 2000".

/**
 * @typedef {import('./parser.js').Value} Value
 * @typedef {{ ok: true } | { ok: false, reason: string }} Verdict
 */

const OK = /** @type {Verdict} */ ({ ok: true });
const no = (reason) => /** @type {Verdict} */ ({ ok: false, reason });

/**
 * @param {Record<string, any>} filter
 * @param {Record<string, any>} doc
 * @returns {Verdict}
 */
export function matches(filter, doc) {
  for (const [key, condition] of Object.entries(filter)) {
    const verdict = key.startsWith('$') ? logical(key, condition, doc) : field(key, condition, doc);
    if (!verdict.ok) return verdict;
  }
  return OK;
}

function logical(op, filters, doc) {
  const verdicts = filters.map((f) => matches(f, doc));
  if (op === '$and') return verdicts.find((v) => !v.ok) ?? OK;
  // $or
  if (verdicts.some((v) => v.ok)) return OK;
  return no(
    `none of the $or branches match (${verdicts.map((v) => /** @type {any} */ (v).reason).join('; ')})`,
  );
}

/** One field's condition: a value to equal, or { $op: … }. */
function field(path, condition, doc) {
  const found = resolve(doc, path);
  if (isOperators(condition)) {
    for (const [op, operand] of Object.entries(condition)) {
      const verdict = operator(op, operand, found, path);
      if (!verdict.ok) return verdict;
    }
    return OK;
  }
  return equalsAny(found, condition) ? OK : no(`${show(path, found)} is not ${format(condition)}`);
}

function operator(op, operand, found, path) {
  switch (op) {
    case '$eq':
      return equalsAny(found, operand) ? OK : no(`${show(path, found)} is not ${format(operand)}`);
    case '$ne':
      return !equalsAny(found, operand) ? OK : no(`${path} is ${format(operand)}`);
    case '$in':
      return operand.some((v) => equalsAny(found, v))
        ? OK
        : no(`${show(path, found)} is not in ${format(operand)}`);
    case '$nin':
      return !operand.some((v) => equalsAny(found, v))
        ? OK
        : no(`${show(path, found)} is in ${format(operand)}`);
    case '$exists': {
      const exists = found.present;
      return exists === Boolean(operand) ? OK : no(`${path} ${exists ? 'exists' : 'is missing'}`);
    }
    case '$not':
      // The opposite of the inner condition, so a missing field matches { $not: { $gt: 5 } }.
      return conditionHolds(operand, found, path)
        ? no(`${show(path, found)} matches ${format(operand)}, and $not excludes it`)
        : OK;
    default: {
      // $gt $gte $lt $lte: true if any candidate value compares that way.
      const test = { $gt: (c) => c > 0, $gte: (c) => c >= 0, $lt: (c) => c < 0, $lte: (c) => c <= 0 }[op];
      const hit = found.candidates.some((v) => sameKind(v, operand) && test(compareValues(v, operand)));
      return hit ? OK : no(`${show(path, found)} is not ${op} ${format(operand)}`);
    }
  }
}

/** Does every operator in { $op: … } hold for these values? (used by $not) */
function conditionHolds(conditions, found, path) {
  return Object.entries(conditions).every(([op, operand]) => operator(op, operand, found, path).ok);
}

// ── Reaching values by path ───────────────────────────────────────────────────

/**
 * Every value a path can reach, MongoDB-style: "items.qty" on { items: [{qty: 1}, {qty: 4}] }
 * reaches 1 and 4. For matching, an array counts as itself and as each of its elements.
 * @returns {{ present: boolean, values: any[], candidates: any[] }}
 *   values: what the path reaches; candidates: those plus array elements (for matching)
 */
export function resolve(doc, path) {
  let current = [doc];
  for (const part of path.split('.')) {
    const next = [];
    for (const value of current) {
      if (Array.isArray(value)) {
        if (/^\d+$/.test(part) && Number(part) < value.length) next.push(value[Number(part)]);
        for (const item of value) if (isObject(item) && part in item) next.push(item[part]);
      } else if (isObject(value) && part in value) next.push(value[part]);
    }
    current = next;
  }
  const candidates = current.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));
  return { present: current.length > 0, values: current, candidates };
}

/** The value at a path for display or projection: undefined when missing. */
export function getPath(doc, path) {
  const { values } = resolve(doc, path);
  return values.length === 0 ? undefined : values.length === 1 ? values[0] : values;
}

/** Equality with MongoDB's array and null rules. */
function equalsAny(found, value) {
  if (value === null && !found.present) return true; // { a: null } matches a missing a
  return found.candidates.some((v) => deepEqual(v, value));
}

// ── Comparing values ──────────────────────────────────────────────────────────

/** MongoDB's order between kinds of value: null < numbers < text < objects < arrays < booleans. */
const KIND_ORDER = { missing: 0, null: 1, number: 2, string: 3, object: 4, array: 5, boolean: 6 };

export function kindOf(v) {
  if (v === undefined) return 'missing';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v === 'object' ? 'object' : /** @type {'number' | 'string' | 'boolean'} */ (typeof v);
}

const sameKind = (a, b) => kindOf(a) === kindOf(b) && kindOf(a) !== 'null' && kindOf(a) !== 'missing';

/** Total order over any two values, for sorting. */
export function compareValues(a, b) {
  const ka = kindOf(a);
  const kb = kindOf(b);
  if (ka !== kb) {
    const order = KIND_ORDER[ka] - KIND_ORDER[kb];
    return ka === 'missing' || kb === 'missing' ? (ka === 'null' || kb === 'null' ? 0 : order) : order; // missing sorts with null
  }
  switch (ka) {
    case 'number':
    case 'string':
      return a < b ? -1 : a > b ? 1 : 0;
    case 'boolean':
      return Number(a) - Number(b);
    case 'array': {
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        const c = compareValues(a[i], b[i]);
        if (c !== 0) return c;
      }
      return a.length - b.length;
    }
    case 'object': {
      const ea = Object.entries(a);
      const eb = Object.entries(b);
      for (let i = 0; i < Math.min(ea.length, eb.length); i++) {
        const c = ea[i][0] < eb[i][0] ? -1 : ea[i][0] > eb[i][0] ? 1 : compareValues(ea[i][1], eb[i][1]);
        if (c !== 0) return c;
      }
      return ea.length - eb.length;
    }
    default:
      return 0;
  }
}

/** Same value: objects compare by their fields in any order. */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (kindOf(a) !== kindOf(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isObject(a)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isOperators = (v) => isObject(v) && Object.keys(v).some((k) => k.startsWith('$'));

const format = (v) => JSON.stringify(v);
function show(path, found) {
  if (!found.present) return `${path} is missing, so it`;
  return `${path} ${found.values.length === 1 ? format(found.values[0]) : format(found.values)}`;
}
