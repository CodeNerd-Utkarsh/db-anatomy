// Inferred shape (FR-DOC-7): what the documents in a collection actually look like.
// A document database has no schema up front ("schema on read"), so this reads every document
// and reports, for each field path, which types it holds and how many documents have it.
//
//   books (60 documents)
//   _id            number              100%
//   title          string              100%
//   subtitle       string               15%   ← optional
//   pages          number 58, string 2 100%   ← mixed: worth a look
//   authors        array               100%
//   authors[].name string              100%   ← a field inside array elements
//
// Types: string, number, boolean, null, object, array, and date for text in ISO date form
// (spec §4.2 stores dates as ISO strings).

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * @typedef {'string' | 'number' | 'boolean' | 'null' | 'object' | 'array' | 'date'} ShapeType
 * @typedef {object} FieldShape
 * @property {string} path           a.b for nested objects, items[].qty inside arrays
 * @property {Partial<Record<ShapeType, number>>} types  documents holding each type at this path
 * @property {number} present        documents that have the path
 * @property {number} percent        present / documents, rounded to one decimal
 * @property {boolean} mixed         more than one type besides null
 * @typedef {{ documents: number, fields: FieldShape[] }} Shape
 */

/** @returns {ShapeType} */
export function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  if (typeof value === 'string' && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value))) return 'date';
  return /** @type {ShapeType} */ (typeof value);
}

/**
 * @param {Record<string, any>[]} docs
 * @returns {Shape}
 */
export function shapeOf(docs) {
  /** @type {Map<string, { types: Map<ShapeType, Set<number>>, docs: Set<number> }>} */
  const paths = new Map();
  const note = (path, type, docIndex) => {
    if (!paths.has(path)) paths.set(path, { types: new Map(), docs: new Set() });
    const entry = paths.get(path);
    entry.docs.add(docIndex);
    if (!entry.types.has(type)) entry.types.set(type, new Set());
    entry.types.get(type).add(docIndex);
  };
  const walk = (value, path, docIndex) => {
    const type = typeOf(value);
    if (path) note(path, type, docIndex);
    if (type === 'object')
      for (const [key, v] of Object.entries(value)) walk(v, path ? `${path}.${key}` : key, docIndex);
    if (type === 'array') for (const item of value) walk(item, `${path}[]`, docIndex);
  };
  docs.forEach((doc, i) => walk(doc, '', i));

  const total = docs.length;
  const fields = [...paths].map(([path, { types, docs: present }]) => {
    const counts = Object.fromEntries([...types].map(([type, set]) => [type, set.size]));
    return {
      path,
      types: counts,
      present: present.size,
      percent: total ? Math.round((present.size / total) * 1000) / 10 : 0,
      mixed: Object.keys(counts).filter((t) => t !== 'null').length > 1,
    };
  });
  return { documents: total, fields };
}
