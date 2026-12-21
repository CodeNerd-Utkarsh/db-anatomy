// The Excel adapter: the ONLY file that talks to ExcelJS.
// If we ever swap libraries, this is the file to rewrite (see ADR 0001).
//
// Workbook layout (spec §4.1):
//   one visible sheet per table   row 1 = column names, rows 2… = data, empty cell = NULL
//   hidden "_schema" sheet         one row per column: table, column, type, pk, unique, not_null, default, fk_table, fk_column
//   hidden "_indexes" sheet        one row per index:  name, table, columns (comma-separated), unique

/** @import { RelationalDatabase } from '../../engine/types.js' */
import ExcelJS from 'exceljs';

export const SCHEMA_SHEET = '_schema';
export const INDEXES_SHEET = '_indexes';
export const SCHEMA_HEADERS = [
  'table',
  'column',
  'type',
  'pk',
  'unique',
  'not_null',
  'default',
  'fk_table',
  'fk_column',
];
export const INDEXES_HEADERS = ['name', 'table', 'columns', 'unique'];

// A fixed timestamp keeps regenerated sample files stable.
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');

/**
 * Write a relational database to an .xlsx file.
 * @param {string} file
 * @param {RelationalDatabase} db
 */
export async function writeWorkbook(file, db) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'DB Anatomy';
  workbook.created = FIXED_DATE;
  workbook.modified = FIXED_DATE;

  for (const table of db.tables) {
    const sheet = workbook.addWorksheet(table.name, { views: [{ state: 'frozen', ySplit: 1 }] });
    const names = table.columns.map((c) => c.name);
    sheet.addRow(names).font = { bold: true };
    for (const row of table.rows) {
      // null/undefined → empty cell, which means NULL.
      sheet.addRow(names.map((n) => (row[n] === null || row[n] === undefined ? null : row[n])));
    }
    sheet.columns.forEach((col, i) => {
      const longest = Math.max(names[i].length, ...table.rows.map((r) => String(r[names[i]] ?? '').length));
      col.width = Math.min(40, longest + 2);
    });
  }

  const schema = workbook.addWorksheet(SCHEMA_SHEET, { state: 'hidden' });
  schema.addRow(SCHEMA_HEADERS).font = { bold: true };
  for (const table of db.tables) {
    for (const c of table.columns) {
      schema.addRow([
        table.name,
        c.name,
        c.type,
        Boolean(c.pk),
        Boolean(c.unique),
        Boolean(c.notNull),
        c.default ?? null,
        c.fk?.table ?? null,
        c.fk?.column ?? null,
      ]);
    }
  }

  const indexes = workbook.addWorksheet(INDEXES_SHEET, { state: 'hidden' });
  indexes.addRow(INDEXES_HEADERS).font = { bold: true };
  for (const index of db.indexes) {
    indexes.addRow([index.name, index.table, index.columns.join(','), index.unique]);
  }

  await workbook.xlsx.writeFile(file);
}
