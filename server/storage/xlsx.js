// The Excel adapter: the ONLY file that talks to ExcelJS.
// If we ever swap libraries, this is the file to rewrite (see ADR 0001).
//
// Workbook layout (spec §4.1):
//   one visible sheet per table   row 1 = column names, rows 2… = data, empty cell = NULL
//   hidden "_schema" sheet         one row per column: table, column, type, pk, unique, not_null, default, fk_table, fk_column, on_delete
//   hidden "_indexes" sheet        one row per index:  name, table, columns (comma-separated), unique

/** @import { Column, ColumnType, RelationalDatabase, Row, Value } from '../../engine/types.js' */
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
  'on_delete',
];
export const INDEXES_HEADERS = ['name', 'table', 'columns', 'unique'];

// A fixed timestamp keeps regenerated sample files stable.
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');

/**
 * Turn a relational database into .xlsx bytes. Saving them is files.js's job (atomically).
 * @param {RelationalDatabase} db
 * @returns {Promise<Buffer>}
 */
export async function workbookToBuffer(db) {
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
        c.fk ? (c.fk.onDelete ?? 'RESTRICT') : null,
      ]);
    }
  }

  const indexes = workbook.addWorksheet(INDEXES_SHEET, { state: 'hidden' });
  indexes.addRow(INDEXES_HEADERS).font = { bold: true };
  for (const index of db.indexes) {
    indexes.addRow([index.name, index.table, index.columns.join(','), index.unique]);
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * Read an .xlsx file into a relational database. Tolerant: it reads what is there and
 * leaves checking (missing schema rows, wrong types…) to the loader in the engine (issue #7).
 *
 * @param {string} file
 * @param {string} name  database name (the file name without .xlsx)
 * @returns {Promise<RelationalDatabase>}
 */
export async function readWorkbook(file, name) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);

  const schemaSheet = workbook.getWorksheet(SCHEMA_SHEET);
  const indexSheet = workbook.getWorksheet(INDEXES_SHEET);
  const schemaRows = schemaSheet ? sheetToObjects(schemaSheet) : [];
  const indexRows = indexSheet ? sheetToObjects(indexSheet) : [];

  const tables = workbook.worksheets
    .filter((sheet) => !sheet.name.startsWith('_'))
    .map((sheet) => ({
      name: sheet.name,
      header: headerOf(sheet),
      columns: schemaRows
        .filter((r) => r.table === sheet.name)
        .map((r) => {
          /** @type {Column} */
          const column = {
            name: String(r.column),
            type: /** @type {ColumnType} */ (String(r.type).toUpperCase()),
          };
          if (r.pk === true) column.pk = true;
          if (r.unique === true) column.unique = true;
          if (r.not_null === true) column.notNull = true;
          if (r.default !== null) column.default = r.default;
          if (r.fk_table) {
            column.fk = { table: String(r.fk_table), column: String(r.fk_column) };
            if (String(r.on_delete ?? '').toUpperCase() === 'CASCADE') column.fk.onDelete = 'CASCADE';
          }
          return column;
        }),
      rows: sheetToObjects(sheet),
    }));

  const indexes = indexRows.map((r) => ({
    name: String(r.name),
    table: String(r.table),
    columns: String(r.columns)
      .split(',')
      .map((c) => c.trim()),
    unique: r.unique === true,
  }));

  return { name, tables, indexes };
}

/**
 * Rows 2… of a sheet as objects keyed by the names in row 1.
 * @param {ExcelJS.Worksheet} sheet
 * @returns {Row[]}
 */
function sheetToObjects(sheet) {
  const header = headerOf(sheet);
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    /** @type {Row} */
    const obj = {};
    header.forEach((name, i) => {
      if (name) obj[name] = cellValue(row.getCell(i + 1).value);
    });
    rows.push(obj);
  });
  return rows;
}

/**
 * The column names in row 1, left to right. An empty header cell gives ''.
 * @param {ExcelJS.Worksheet} sheet
 * @returns {string[]}
 */
function headerOf(sheet) {
  const row = sheet.getRow(1);
  return Array.from({ length: row.cellCount }, (_, i) => {
    const value = cellValue(row.getCell(i + 1).value);
    return value === null ? '' : String(value);
  });
}

/**
 * ExcelJS gives rich objects for some cells; reduce each to a plain value.
 * @param {ExcelJS.CellValue} value
 * @returns {Value}
 */
function cellValue(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    // A date typed in Excel. Keep the day only when there is no time part.
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  if (typeof value === 'object') {
    if ('result' in value) return cellValue(/** @type {ExcelJS.CellValue} */ (value.result)); // formula
    if ('richText' in value) return value.richText.map((part) => part.text).join(''); // styled text
    if ('text' in value) return String(value.text); // hyperlink
    if ('error' in value) return null; // #N/A, #DIV/0! …
  }
  return /** @type {Value} */ (value);
}
