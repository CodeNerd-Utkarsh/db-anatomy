// Shared shapes, written as JSDoc so editors and `npm run typecheck` understand them.
// This file has no code; import types with  /** @import { Table } from '../engine/types.js' */

/**
 * @typedef {'INTEGER' | 'REAL' | 'TEXT' | 'BOOLEAN' | 'DATE'} ColumnType
 *
 * @typedef {string | number | boolean | null} Value  a cell value; DATE values are ISO strings (YYYY-MM-DD)
 *
 * @typedef {object} Column  one row of the `_schema` sheet (spec §4.1)
 * @property {string} name
 * @property {ColumnType} type
 * @property {boolean} [pk]        part of the primary key (several columns = composite key)
 * @property {boolean} [unique]
 * @property {boolean} [notNull]
 * @property {Value} [default]
 * @property {{ table: string, column: string, onDelete?: 'RESTRICT' | 'CASCADE' }} [fk]  foreign key target (RESTRICT by default)
 *
 * @typedef {Record<string, Value>} Row
 *
 * @typedef {object} Table
 * @property {string} name
 * @property {Column[]} columns
 * @property {Row[]} rows
 * @property {string[]} [header]  row 1 exactly as in the file (set by the reader; the loader checks it)
 *
 * @typedef {object} IndexDef  one row of the `_indexes` sheet
 * @property {string} name
 * @property {string} table
 * @property {string[]} columns
 * @property {boolean} unique
 *
 * @typedef {object} RelationalDatabase  one workbook
 * @property {string} name
 * @property {Table[]} tables
 * @property {IndexDef[]} indexes
 *
 * @typedef {Record<string, unknown> & { _id: string | number }} Doc  a document (spec §4.2)
 *
 * @typedef {object} DocIndexDef  an entry in `_meta.json` → indexes
 * @property {string} collection
 * @property {string[]} fields
 * @property {boolean} unique
 * @property {string} [name]            defaults to MongoDB's style: year_1, year_1_title_-1
 * @property {(1 | -1)[]} [directions]  only stored when some field is descending
 *
 * @typedef {object} DocumentDatabase  one folder
 * @property {string} name
 * @property {Record<string, Doc[]>} collections
 * @property {{ indexes: DocIndexDef[], validators?: Record<string, object> }} meta
 * @property {string[]} [unreadable]  files the loader couldn't use; saving leaves them as they are
 */

export {};
