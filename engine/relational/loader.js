// The workbook loader (issue #7, FR-STO-3): check a freshly read workbook against its
// `_schema` and turn it into clean, typed tables. Problems become diagnostics; it never throws.
//
// Input:  a RelationalDatabase as server/storage/xlsx.js read it (columns from _schema, raw rows).
// Output: { db, diagnostics }  where db has typed values and only known columns.
//
// Row numbers in diagnostics are Excel row numbers (header = row 1, first data row = row 2),
// so they match what you see when you open the file.

/** @import { Column, RelationalDatabase, Row, Table } from '../types.js' */
import { COLUMN_TYPES, coerce } from './types.js';

/**
 * @typedef {object} Diagnostic
 * @property {'error' | 'warning'} severity  error = the data breaks a rule; warning = suspicious but usable
 * @property {string} message
 * @property {string} [table]
 * @property {string} [column]
 * @property {number} [row]  Excel row number
 */

/** Excel row number of the i-th data row. */
const excelRow = (i) => i + 2;

/**
 * @param {RelationalDatabase} raw
 * @returns {{ db: RelationalDatabase, diagnostics: Diagnostic[] }}
 */
export function loadWorkbook(raw) {
  /** @type {Diagnostic[]} */
  const diagnostics = [];
  const report = (/** @type {Diagnostic} */ d) => diagnostics.push(d);

  /** @type {Table[]} */
  const tables = raw.tables.map((sheet) => checkTable(sheet, report));

  checkForeignKeys(tables, report);
  const indexes = raw.indexes.filter((index) => {
    const table = tables.find((t) => t.name === index.table);
    if (!table) {
      report({
        severity: 'error',
        message: `Index ${index.name} is on a table that does not exist: ${index.table}`,
      });
      return false;
    }
    const missing = index.columns.filter((c) => !table.columns.some((col) => col.name === c));
    if (missing.length > 0) {
      report({
        severity: 'error',
        table: index.table,
        message: `Index ${index.name} uses unknown column(s): ${missing.join(', ')}`,
      });
      return false;
    }
    return true;
  });

  return { db: { name: raw.name, tables, indexes }, diagnostics };
}

/**
 * Check one sheet: header vs schema, types, NOT NULL, PRIMARY KEY, UNIQUE.
 * @param {Table} sheet
 * @param {(d: Diagnostic) => void} report
 * @returns {Table}
 */
function checkTable(sheet, report) {
  const table = sheet.name;
  const header = sheet.header;
  const headerNames = header ?? [...new Set(sheet.rows.flatMap((r) => Object.keys(r)))];

  // Header problems.
  const seen = new Set();
  for (const name of headerNames) {
    if (!name) report({ severity: 'error', table, message: 'A column in row 1 has no name' });
    else if (seen.has(name))
      report({ severity: 'error', table, column: name, message: `Column ${name} appears twice` });
    seen.add(name);
  }

  /** @type {Column[]} */
  let columns = sheet.columns.map((c) => ({ ...c }));
  if (columns.length === 0) {
    // No _schema rows (a workbook made in Excel, FR-STO-7): infer each column's type from its values.
    columns = headerNames
      .filter(Boolean)
      .map((name) => ({ name, type: inferType(sheet.rows.map((r) => r[name])) }));
    report({
      severity: 'warning',
      table,
      message: `No _schema rows for ${table}; types inferred from the data: ${columns.map((c) => `${c.name} ${c.type}`).join(', ')}`,
    });
  }

  for (const column of columns) {
    if (!COLUMN_TYPES.includes(/** @type {any} */ (column.type))) {
      report({
        severity: 'error',
        table,
        column: column.name,
        message: `Unknown type ${column.type} (use ${COLUMN_TYPES.join(', ')}); treated as TEXT`,
      });
      column.type = 'TEXT';
    }
    if (header && !header.includes(column.name)) {
      report({
        severity: 'error',
        table,
        column: column.name,
        message: `Column ${column.name} is in _schema but missing from row 1; its values are NULL`,
      });
    }
  }
  for (const name of headerNames) {
    if (name && !columns.some((c) => c.name === name)) {
      report({
        severity: 'warning',
        table,
        column: name,
        message: `Column ${name} has no _schema row and is ignored`,
      });
    }
  }

  // Values: coerce each cell to its column's type.
  /** @type {Row[]} */
  const rows = sheet.rows.map((rawRow, i) => {
    /** @type {Row} */
    const row = {};
    for (const column of columns) {
      const result = coerce(rawRow[column.name] ?? null, column.type);
      if ('value' in result) {
        row[column.name] = result.value;
      } else {
        report({
          severity: 'error',
          table,
          column: column.name,
          row: excelRow(i),
          message: `Type mismatch: ${result.reason}`,
        });
        row[column.name] = rawRow[column.name]; // keep what is in the file, so nothing is lost
      }
    }
    return row;
  });

  // Rows Excel shows as empty at the end of a sheet are not data.
  while (rows.length > 0 && Object.values(rows.at(-1)).every((v) => v === null)) rows.pop();

  // NOT NULL (primary key columns are NOT NULL too).
  for (const column of columns.filter((c) => c.notNull || c.pk)) {
    rows.forEach((row, i) => {
      if (row[column.name] === null) {
        report({
          severity: 'error',
          table,
          column: column.name,
          row: excelRow(i),
          message: `${column.name} must not be empty`,
        });
      }
    });
  }

  // PRIMARY KEY (possibly several columns) and UNIQUE: report the second and later copies.
  const pk = columns.filter((c) => c.pk).map((c) => c.name);
  if (pk.length === 0) report({ severity: 'warning', table, message: `${table} has no primary key` });
  const keySets = [pk, ...columns.filter((c) => c.unique).map((c) => [c.name])].filter((k) => k.length > 0);
  for (const key of keySets) {
    const firstSeen = new Map();
    rows.forEach((row, i) => {
      if (key.some((k) => row[k] === null)) return; // NULLs never clash
      const value = JSON.stringify(key.map((k) => row[k]));
      if (firstSeen.has(value)) {
        report({
          severity: 'error',
          table,
          column: key.join(', '),
          row: excelRow(i),
          message: `Duplicate ${key === pk ? 'primary key' : 'value'} ${key.map((k) => row[k]).join(', ')} (first in row ${firstSeen.get(value)})`,
        });
      } else {
        firstSeen.set(value, excelRow(i));
      }
    });
  }

  return { name: table, columns, rows };
}

/**
 * Every foreign key must point at an existing table and column, and every value at an existing row.
 * An orphan is a warning: the data loads, but the FK would reject it on the next write.
 * @param {Table[]} tables
 * @param {(d: Diagnostic) => void} report
 */
function checkForeignKeys(tables, report) {
  for (const table of tables) {
    for (const column of table.columns.filter((c) => c.fk)) {
      const target = tables.find((t) => t.name === column.fk.table);
      if (!target || !target.columns.some((c) => c.name === column.fk.column)) {
        report({
          severity: 'error',
          table: table.name,
          column: column.name,
          message: `Foreign key points at ${column.fk.table}.${column.fk.column}, which does not exist`,
        });
        continue;
      }
      const keys = new Set(target.rows.map((r) => r[column.fk.column]));
      table.rows.forEach((row, i) => {
        const value = row[column.name];
        if (value !== null && !keys.has(value)) {
          report({
            severity: 'warning',
            table: table.name,
            column: column.name,
            row: excelRow(i),
            message: `Orphan: ${column.name} = ${value} has no matching ${column.fk.table}.${column.fk.column}`,
          });
        }
      });
    }
  }
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The narrowest type that fits every value of a column (NULLs ignored): BOOLEAN, INTEGER,
 * REAL or DATE when all values are that, otherwise TEXT. Text that only looks like a number
 * ("007") stays TEXT: Excel stored it as text on purpose.
 * @param {unknown[]} values
 * @returns {Column['type']}
 */
export function inferType(values) {
  const present = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (present.length === 0) return 'TEXT';
  if (present.every((v) => typeof v === 'boolean')) return 'BOOLEAN';
  if (present.every((v) => typeof v === 'number' && Number.isInteger(v))) return 'INTEGER';
  if (present.every((v) => typeof v === 'number' && Number.isFinite(v))) return 'REAL';
  if (present.every((v) => typeof v === 'string' && ISO_DAY.test(v))) return 'DATE';
  return 'TEXT';
}
