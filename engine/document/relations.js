// How the collections of a document database relate (FR-VIS-4), read from the data itself:
// MongoDB has no foreign keys, so the diagram infers two kinds of link.
//
//   embedded    data stored inside the document: an object (members.address) or an array of
//               objects (orders.items[]). One read gets it all; no join.
//   reference   a field holding another collection's _id (loans.member_id → members): joined
//               with $lookup when needed.
//
// A field counts as a reference when its name points at a collection (member_id, members_ids,
// or the _id inside an embedded authors[] → authors) AND nearly all its values (90%) are _ids that
// exist there. Both are needed: small integers would otherwise "match" any collection.

import { shapeOf } from './shape.js';

const MATCH = 0.9;

/**
 * @typedef {{ collection: string, path: string, kind: 'object' | 'array' }} Embedded
 *   path like "address" or "items[]"
 * @typedef {{ from: string, path: string, to: string, many: boolean, matched: number, total: number }} Reference
 *   path like "member_id" or "items[].product_id"; many: inside an array (one document refers to several)
 * @typedef {{ embedded: Embedded[], references: Reference[] }} Relations
 */

/**
 * @param {Record<string, Record<string, any>[]>} collections
 * @returns {Relations}
 */
export function relationsOf(collections) {
  const names = Object.keys(collections);
  const ids = new Map(names.map((n) => [n, new Set(collections[n].map((d) => d._id))]));
  /** @type {Embedded[]} */
  const embedded = [];
  /** @type {Reference[]} */
  const references = [];

  for (const [collection, docs] of Object.entries(collections)) {
    for (const field of shapeOf(docs).fields) {
      if (field.path.endsWith('[]') && field.types.object) {
        embedded.push({ collection, path: field.path, kind: 'array' });
      } else if (!field.path.endsWith('[]') && field.types.object && !field.path.includes('[]')) {
        embedded.push({ collection, path: field.path, kind: 'object' });
      }
      if (field.path === '_id') continue;
      const target = targetFor(field.path, names);
      if (!target) continue;
      const values = docs
        .flatMap((d) => valuesAt(d, field.path))
        .filter((v) => v !== null && v !== undefined);
      if (values.length === 0) continue;
      const matched = values.filter((v) => ids.get(target).has(v)).length;
      if (matched / values.length >= MATCH) {
        references.push({
          from: collection,
          path: field.path,
          to: target,
          many: field.path.includes('[]'),
          matched,
          total: values.length,
        });
      }
    }
  }
  return { embedded, references };
}

/**
 * Which collection a field's name points at, if any:
 * member_id / memberId / member_ids → members; authors[]._id → authors; category_id → categories.
 */
export function targetFor(path, names) {
  const parts = path.replace(/\[\]/g, '').split('.');
  let word = parts.at(-1);
  if (word === '_id') {
    if (parts.length < 2) return null;
    word = parts.at(-2); // the _id inside an embedded copy: authors[]._id
  } else {
    const stripped = word.replace(/(_ids?|Ids?)$/, '');
    if (stripped === word || !stripped) return null; // a plain field like "title" or "address.city"
    word = stripped;
  }
  const lower = word.toLowerCase();
  const found = names.find((n) => {
    const name = n.toLowerCase();
    return (
      name === lower || name === `${lower}s` || name === `${lower}es` || name === lower.replace(/y$/, 'ies')
    );
  });
  return found ?? null; // may be the collection itself: employees.manager_id → employees
}

/** All values at a path; "[]" steps into every array element. */
export function valuesAt(doc, path) {
  let current = [doc];
  for (const part of path.split('.')) {
    const isArray = part.endsWith('[]');
    const key = isArray ? part.slice(0, -2) : part;
    current = current.flatMap((v) =>
      v && typeof v === 'object' && !Array.isArray(v) && key in v ? [v[key]] : [],
    );
    if (isArray) current = current.flatMap((v) => (Array.isArray(v) ? v : []));
  }
  return current;
}
