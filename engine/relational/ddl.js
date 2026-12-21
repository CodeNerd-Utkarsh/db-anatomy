// DDL (issue #9, FR-REL-1): CREATE TABLE, DROP TABLE, CREATE INDEX, DROP INDEX, and
// ALTER TABLE … ADD COLUMN (compare mode, FR-CMP-2 scenario 3).
// Each function changes the in-memory database and returns a short message.
// Saving to the workbook (sheets, _schema, _indexes) is the storage layer's job.

/** @import * as AST from './ast.js' */
/** @import { Column, RelationalDatabase } from '../types.js' */
import { findIndex, findTable, getColumn, getTable, primaryKey } from './catalog.js';
import { SqlError } from './errors.js';
import { coerce } from './types.js';

// A table becomes a sheet: Excel allows 31 characters, and names starting with _ are ours.
const TABLE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;
const COLUMN_NAME = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

/**
 * @param {RelationalDatabase} db
 * @param {AST.CreateTable} stmt
 */
export function createTable(db, stmt) {
  const fail = (message, hint) => {
    throw new SqlError(message, { code: 'invalid', pos: stmt.pos, table: stmt.name, hint });
  };

  if (!TABLE_NAME.test(stmt.name)) {
    fail(
      `Invalid table name ${stmt.name}`,
      'Start with a letter; use letters, digits and _ (up to 31 characters)',
    );
  }
  if (findTable(db, stmt.name)) {
    throw new SqlError(`Table ${stmt.name} already exists`, {
      code: 'exists',
      pos: stmt.pos,
      table: stmt.name,
    });
  }

  /** @type {Column[]} */
  const columns = [];
  for (const def of stmt.columns) {
    if (!COLUMN_NAME.test(def.name))
      fail(`Invalid column name ${def.name}`, 'Start with a letter; use letters, digits and _');
    if (columns.some((c) => c.name.toLowerCase() === def.name.toLowerCase()))
      fail(`Column ${def.name} appears twice`);

    /** @type {Column} */
    const column = { name: def.name, type: def.dataType };
    if (def.pk) column.pk = true;
    if (def.notNull) column.notNull = true;
    if (def.unique) column.unique = true;
    if (def.default) column.default = defaultValue(def, fail);
    if (def.references)
      column.fk = {
        table: def.references.table,
        column: def.references.column,
        onDelete: def.references.onDelete,
      };
    columns.push(column);
  }

  // Table-level constraints, written after the columns.
  const table = { name: stmt.name, columns, rows: [] };
  if (stmt.primaryKey) {
    if (columns.some((c) => c.pk))
      fail(
        'A table can have only one primary key',
        'Mark columns PRIMARY KEY, or use PRIMARY KEY (a, b), not both',
      );
    for (const name of stmt.primaryKey) getColumn(table, name, stmt.pos).pk = true;
  }
  for (const fk of stmt.foreignKeys) {
    if (fk.columns.length !== 1 || fk.refColumns.length !== 1)
      fail('Only single-column foreign keys are supported');
    getColumn(table, fk.columns[0], stmt.pos).fk = {
      table: fk.table,
      column: fk.refColumns[0],
      onDelete: fk.onDelete,
    };
  }
  const newIndexes = [];
  for (const unique of stmt.uniques) {
    for (const name of unique) getColumn(table, name, stmt.pos);
    if (unique.length === 1) getColumn(table, unique[0]).unique = true;
    // UNIQUE (a, b) across columns is kept as a unique index.
    else
      newIndexes.push({
        name: `uq_${stmt.name}_${unique.join('_')}`,
        table: stmt.name,
        columns: unique,
        unique: true,
      });
  }

  // Every foreign key must point at a primary key or UNIQUE column of the same type.
  for (const column of columns.filter((c) => c.fk)) {
    const selfReference = column.fk.table.toLowerCase() === stmt.name.toLowerCase();
    const target = selfReference ? table : getTable(db, column.fk.table, stmt.pos);
    const targetColumn = getColumn(target, column.fk.column, stmt.pos);
    column.fk.table = target.name; // use the real spelling
    column.fk.column = targetColumn.name;
    const pk = primaryKey(target);
    const isKey = targetColumn.unique || (pk.length === 1 && pk[0] === targetColumn.name);
    if (!isKey) {
      fail(
        `${column.name} references ${target.name}.${targetColumn.name}, which is not a primary key or UNIQUE`,
        'A foreign key must point at a column that identifies one row',
      );
    }
    if (targetColumn.type !== column.type) {
      fail(
        `${column.name} is ${column.type} but ${target.name}.${targetColumn.name} is ${targetColumn.type}`,
        'Give both columns the same type',
      );
    }
    if (column.fk.onDelete === 'RESTRICT') delete column.fk.onDelete; // RESTRICT is the default
  }

  db.tables.push(table);
  db.indexes.push(...newIndexes);
  return {
    message: `Created table ${table.name} (${columns.length} column${columns.length === 1 ? '' : 's'})`,
  };
}

/** Turn DEFAULT <literal> into a value of the column's type. */
function defaultValue(def, fail) {
  if (def.default.type !== 'literal')
    fail(`DEFAULT for ${def.name} must be a fixed value`, "e.g. DEFAULT 0 or DEFAULT 'paid'");
  const result = coerce(def.default.value, def.dataType);
  if ('value' in result) return result.value;
  fail(`DEFAULT for ${def.name}: ${result.reason}`);
}

/**
 * @param {RelationalDatabase} db
 * @param {AST.DropTable} stmt
 */
export function dropTable(db, stmt) {
  const table = findTable(db, stmt.name);
  if (!table) {
    if (stmt.ifExists) return { message: `No table ${stmt.name}; nothing dropped` };
    getTable(db, stmt.name, stmt.pos); // throws with a suggestion
  }

  // RESTRICT: refuse while another table's foreign key points here.
  for (const other of db.tables.filter((t) => t !== table)) {
    const fk = other.columns.find((c) => c.fk && c.fk.table.toLowerCase() === table.name.toLowerCase());
    if (fk) {
      throw new SqlError(`Can't drop ${table.name}: ${other.name}.${fk.name} references it`, {
        code: 'constraint',
        constraint: 'FOREIGN KEY',
        pos: stmt.pos,
        table: table.name,
        hint: `Drop ${other.name} first`,
      });
    }
  }

  db.tables.splice(db.tables.indexOf(table), 1);
  const dropped = db.indexes.filter((i) => i.table.toLowerCase() === table.name.toLowerCase());
  db.indexes = db.indexes.filter((i) => !dropped.includes(i));
  const extra =
    dropped.length > 0
      ? ` and its index${dropped.length === 1 ? '' : 'es'} ${dropped.map((i) => i.name).join(', ')}`
      : '';
  return { message: `Dropped table ${table.name} (${table.rows.length} rows)${extra}` };
}

/**
 * @param {RelationalDatabase} db
 * @param {AST.CreateIndex} stmt
 */
export function createIndex(db, stmt) {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(stmt.name)) {
    throw new SqlError(`Invalid index name ${stmt.name}`, { code: 'invalid', pos: stmt.pos });
  }
  if (findIndex(db, stmt.name)) {
    throw new SqlError(`Index ${stmt.name} already exists`, { code: 'exists', pos: stmt.pos });
  }
  const table = getTable(db, stmt.table, stmt.pos);
  const columns = stmt.columns.map((name) => getColumn(table, name, stmt.pos).name);

  // A UNIQUE index can't be created over data that already has duplicates.
  if (stmt.unique) {
    const seen = new Map();
    table.rows.forEach((row, i) => {
      if (columns.some((c) => row[c] === null)) return;
      const key = JSON.stringify(columns.map((c) => row[c]));
      if (seen.has(key)) {
        throw new SqlError(
          `Can't create unique index ${stmt.name}: rows ${seen.get(key) + 1} and ${i + 1} share ${columns.join(', ')} = ${columns.map((c) => row[c]).join(', ')}`,
          {
            code: 'constraint',
            constraint: 'UNIQUE',
            pos: stmt.pos,
            table: table.name,
            row: i,
          },
        );
      }
      seen.set(key, i);
    });
  }

  db.indexes.push({ name: stmt.name, table: table.name, columns, unique: stmt.unique });
  return {
    message: `Created ${stmt.unique ? 'unique ' : ''}index ${stmt.name} on ${table.name} (${columns.join(', ')})`,
  };
}

/**
 * @param {RelationalDatabase} db
 * @param {AST.DropIndex} stmt
 */
export function dropIndex(db, stmt) {
  const index = findIndex(db, stmt.name);
  if (!index) {
    if (stmt.ifExists) return { message: `No index ${stmt.name}; nothing dropped` };
    throw new SqlError(`No index named ${stmt.name}`, {
      code: 'invalid',
      pos: stmt.pos,
      hint: db.indexes.length
        ? `Indexes: ${db.indexes.map((i) => i.name).join(', ')}`
        : 'There are no indexes',
    });
  }
  db.indexes.splice(db.indexes.indexOf(index), 1);
  return { message: `Dropped index ${index.name}` };
}

/**
 * ALTER TABLE t ADD [COLUMN] c TYPE [constraints]. The schema changes for every row at once:
 * existing rows get the DEFAULT, or NULL. That is the point compare mode makes: in a table,
 * a new attribute is a schema change; in a document store you just write it.
 * @param {RelationalDatabase} db
 * @param {AST.AlterTable} stmt
 */
export function alterTable(db, stmt) {
  const table = getTable(db, stmt.table, stmt.pos);
  const def = stmt.column;
  const fail = (message, hint) => {
    throw new SqlError(message, { code: 'invalid', pos: def.pos ?? stmt.pos, table: table.name, hint });
  };
  if (!COLUMN_NAME.test(def.name))
    fail(`Invalid column name ${def.name}`, 'Start with a letter; use letters, digits and _');
  if (table.columns.some((c) => c.name.toLowerCase() === def.name.toLowerCase()))
    throw new SqlError(`Column ${def.name} already exists in ${table.name}`, {
      code: 'exists',
      pos: stmt.pos,
      table: table.name,
      column: def.name,
    });
  if (def.pk) fail('ADD COLUMN can’t add a primary key', 'A table’s primary key is set when it is created');

  /** @type {Column} */
  const column = { name: def.name, type: def.dataType };
  const fill = def.default ? defaultValue(def, fail) : null;
  if (def.default) column.default = fill;
  const rows = table.rows.length;
  if (def.notNull) {
    if (fill === null && rows > 0)
      fail(
        `${def.name} is NOT NULL but ${table.name} already has ${rows} row${rows === 1 ? '' : 's'}`,
        'Give it a DEFAULT, so existing rows have a value',
      );
    column.notNull = true;
  }
  if (def.unique) {
    if (fill !== null && rows > 1)
      fail(`${def.name} is UNIQUE, but its DEFAULT would give ${rows} rows the same value`);
    column.unique = true;
  }
  if (def.references) {
    const target = getTable(db, def.references.table, stmt.pos);
    const targetColumn = getColumn(target, def.references.column, stmt.pos);
    if (targetColumn.type !== column.type)
      fail(
        `${def.name} is ${column.type} but ${target.name}.${targetColumn.name} is ${targetColumn.type}`,
        'Give both columns the same type',
      );
    if (fill !== null) fail('A new foreign key column must start empty (no DEFAULT)');
    column.fk = { table: target.name, column: targetColumn.name };
    if (def.references.onDelete === 'CASCADE') column.fk.onDelete = 'CASCADE';
  }

  table.columns.push(column);
  for (const row of table.rows) row[column.name] = fill;
  const value = fill === null ? 'NULL' : JSON.stringify(fill);
  return {
    message: `Added column ${column.name} ${column.type} to ${table.name}: ${rows} existing row${rows === 1 ? '' : 's'} now ${rows === 1 ? 'has' : 'have'} ${column.name} = ${value}`,
    affected: rows,
  };
}
