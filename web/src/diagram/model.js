// What a relationship diagram shows (FR-VIS-4), for either model, as boxes with rows plus links:
//
//   relational  one box per table, one row per column (PK / FK marked); a link per foreign key,
//               from the FK column to the referenced column ("many" end at the FK).
//   document    one box per collection, a row per field; embedded objects and arrays show their
//               fields indented inside the box (no line: the data lives there); a dashed link
//               per inferred reference, from the field to the other collection's _id.

import { relationsOf } from '../../../engine/document/relations.js';
import { shapeOf } from '../../../engine/document/shape.js';

/**
 * @typedef {{ key: string, label: string, type: string, depth: number, pk?: boolean, fk?: boolean, embedded?: 'object' | 'array' }} Row
 *   key: the column name or field path; depth: nesting inside embedded data
 * @typedef {{ id: string, title: string, subtitle: string, rows: Row[] }} Box
 * @typedef {{ from: { box: string, row: string }, to: { box: string, row: string }, kind: 'fk' | 'ref', many: boolean, label?: string }} Link
 * @typedef {{ boxes: Box[], links: Link[] }} DiagramModel
 */

/** @returns {DiagramModel} */
export function relationalModel(db) {
  const boxes = db.tables.map((t) => ({
    id: t.name,
    title: t.name,
    subtitle: `${t.rows.length} row${t.rows.length === 1 ? '' : 's'}`,
    rows: t.columns.map((c) => ({
      key: c.name,
      label: c.name,
      type: c.type,
      depth: 0,
      pk: c.pk,
      fk: Boolean(c.fk),
    })),
  }));
  const names = new Map(db.tables.map((t) => [t.name.toLowerCase(), t.name]));
  const links = db.tables.flatMap((t) =>
    t.columns
      .filter((c) => c.fk && names.has(c.fk.table.toLowerCase()))
      .map((c) => ({
        from: { box: t.name, row: c.name },
        to: { box: names.get(c.fk.table.toLowerCase()), row: c.fk.column },
        kind: /** @type {const} */ ('fk'),
        many: true,
        label: c.fk.onDelete === 'CASCADE' ? 'on delete cascade' : undefined,
      })),
  );
  return { boxes, links };
}

const MAX_DEPTH = 2; // embedded fields shown this deep; deeper ones are summarised by their parent

/** @returns {DiagramModel} */
export function documentModel(collections) {
  const { embedded, references } = relationsOf(collections);
  const embeddedAt = new Map(embedded.map((e) => [`${e.collection}:${e.path}`, e.kind]));
  const boxes = Object.entries(collections).map(([name, docs]) => {
    const fields = shapeOf(docs).fields;
    /** @type {Row[]} */
    const rows = [];
    for (const f of fields) {
      // "items[]" is the element of "items": show the array field once, as embedded, and its
      // element's fields under it.
      if (f.path.endsWith('[]')) continue;
      const depth = (f.path.match(/\./g) ?? []).length;
      if (depth > MAX_DEPTH) continue;
      const kind = embeddedAt.get(`${name}:${f.path}`) ?? embeddedAt.get(`${name}:${f.path}[]`);
      const types = Object.keys(f.types).filter((t) => !(kind === 'array' && t === 'array'));
      const type = kind === 'array' ? 'array · object' : types.join(' | ');
      const label = f.path.split('.').at(-1).replace(/\[\]/g, '') + (kind === 'array' ? '[ ]' : '');
      rows.push({
        key: f.path.replace(/\[\]/g, ''),
        label,
        type,
        depth,
        pk: f.path === '_id',
        ...(kind ? { embedded: kind } : {}),
      });
    }
    return {
      id: name,
      title: name,
      subtitle: `${docs.length} document${docs.length === 1 ? '' : 's'}`,
      rows,
    };
  });
  const links = references.map((r) => ({
    from: { box: r.from, row: r.path.replace(/\[\]/g, '') },
    to: { box: r.to, row: '_id' },
    kind: /** @type {const} */ ('ref'),
    many: r.many,
  }));
  return { boxes, links };
}
