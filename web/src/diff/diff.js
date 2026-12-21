// Before/after of a write (FR-VIS-6), field by field. Rows are flat; documents are flattened
// to paths (address.city, items.0.qty) so a change deep inside shows exactly where it is.

/**
 * @typedef {'same' | 'changed' | 'added' | 'removed'} FieldStatus
 * @typedef {{ path: string, before?: unknown, after?: unknown, status: FieldStatus }} FieldDiff
 * @typedef {{ kind: 'insert' | 'update' | 'delete', table?: string, collection?: string,
 *             before: Record<string, any> | null, after: Record<string, any> | null }} Change
 */

/**
 * Leaf values by path. Empty objects and arrays are leaves themselves (so {} → [] shows).
 * @returns {Map<string, unknown>}
 */
export function flatten(value, prefix = '', out = new Map()) {
  const isContainer = value !== null && typeof value === 'object';
  const entries = isContainer
    ? Array.isArray(value)
      ? value.map((v, i) => [String(i), v])
      : Object.entries(value)
    : [];
  if (!isContainer || entries.length === 0) {
    if (prefix) out.set(prefix, value);
    return out;
  }
  for (const [key, v] of entries) flatten(v, prefix ? `${prefix}.${key}` : key, out);
  return out;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Every field of a write, with what happened to it. Order: the record's own field order
 * (the after version), then fields that only the before version had.
 * @param {Record<string, any> | null} before
 * @param {Record<string, any> | null} after
 * @returns {FieldDiff[]}
 */
export function diffRecord(before, after) {
  const old = before ? flatten(before) : new Map();
  const next = after ? flatten(after) : new Map();
  /** @type {FieldDiff[]} */
  const out = [];
  for (const [path, value] of next) {
    if (!old.has(path)) out.push({ path, after: value, status: 'added' });
    else if (same(old.get(path), value)) out.push({ path, before: value, after: value, status: 'same' });
    else out.push({ path, before: old.get(path), after: value, status: 'changed' });
  }
  for (const [path, value] of old) if (!next.has(path)) out.push({ path, before: value, status: 'removed' });
  return out;
}

/** "books row id 7", "members _id 12": how to name the record a change is about. */
export function recordLabel(change) {
  const record = change.after ?? change.before ?? {};
  const where = change.table ?? change.collection ?? '';
  if ('_id' in record) return `${where} _id ${JSON.stringify(record._id)}`;
  if ('id' in record) return `${where} id ${JSON.stringify(record.id)}`;
  const [key, value] = Object.entries(record)[0] ?? ['', ''];
  return `${where} ${key} ${JSON.stringify(value)}`.trim();
}

/** Counts per kind, and where: { insert: 1, update: 3, delete: 0, sources: ['books'] }. */
export function summarize(changes) {
  const counts = { insert: 0, update: 0, delete: 0 };
  for (const c of changes) counts[c.kind]++;
  return { ...counts, sources: [...new Set(changes.map((c) => c.table ?? c.collection))] };
}
