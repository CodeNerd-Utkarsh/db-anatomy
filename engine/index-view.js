// Indexes as data for the index visualizer (FR-VIS-5): the list of a database's indexes, and the
// B+ tree of one of them, built exactly as a query's seek builds it (so a seek's path names
// the same nodes).

import { indexesOf, buildTree } from './document/indexes.js';
import { indexesFor } from './relational/access.js';
import { BTree } from './relational/btree.js';

/**
 * @typedef {{ name: string, source: string, columns: string[], unique: boolean, implicit?: boolean }} IndexInfo
 *   source: its table or collection; implicit: the primary key's / _id's own index
 */

/**
 * @param {'relational' | 'document'} model
 * @param {any} db  a loaded workbook or document database
 * @returns {IndexInfo[]}
 */
export function listIndexes(model, db) {
  if (model === 'relational') {
    return db.tables.flatMap((table) =>
      indexesFor(db, table).map((i) => ({
        name: i.name,
        source: table.name,
        columns: i.columns,
        unique: Boolean(i.unique),
        ...(i.implicit ? { implicit: true } : {}),
      })),
    );
  }
  return Object.keys(db.collections).flatMap((collection) =>
    indexesOf(db, collection).map((i) => ({
      name: i.name,
      source: collection,
      columns: i.fields,
      unique: Boolean(i.unique),
      ...(i.builtIn ? { implicit: true } : {}),
    })),
  );
}

/**
 * One index's tree. Leaf entries point at row numbers (tables) or document positions
 * (collections; `ids` turns a position into the document's _id).
 *
 * @param {'relational' | 'document'} model
 * @param {any} db
 * @param {string} source  table or collection
 * @param {string} name    index name
 * @returns {(IndexInfo & { rows: number, tree: any, ids?: unknown[] }) | null}  null: no such index
 */
export function indexTree(model, db, source, name) {
  const info = listIndexes(model, db).find((i) => i.source === source && i.name === name);
  if (!info) return null;
  if (model === 'relational') {
    const table = db.tables.find((t) => t.name === source);
    return { ...info, rows: table.rows.length, tree: BTree.build(table.rows, info.columns).toJSON() };
  }
  const docs = db.collections[source];
  return {
    ...info,
    rows: docs.length,
    tree: buildTree(docs, info.columns).toJSON(),
    ids: docs.map((d) => d._id),
  };
}
