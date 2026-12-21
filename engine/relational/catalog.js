// Finding tables, columns and indexes by name. SQL names are case-insensitive:
// SELECT * FROM Books finds the sheet "books".

/** @import { Column, IndexDef, RelationalDatabase, Table } from '../types.js' */
import { SqlError } from './errors.js';

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** @param {RelationalDatabase} db @param {string} name @returns {Table | undefined} */
export function findTable(db, name) {
  return db.tables.find((t) => same(t.name, name));
}

/**
 * Like findTable, but throws a helpful error when the table is missing.
 * @param {RelationalDatabase} db @param {string} name @param {import('./tokenizer.js').Pos} [pos]
 * @returns {Table}
 */
export function getTable(db, name, pos) {
  const table = findTable(db, name);
  if (table) return table;
  const close = closest(
    name,
    db.tables.map((t) => t.name),
  );
  throw new SqlError(`No table named ${name}`, {
    code: 'no-table',
    pos,
    table: name,
    hint: close
      ? `Did you mean ${close}?`
      : `Tables: ${db.tables.map((t) => t.name).join(', ') || 'none yet'}`,
  });
}

/** @param {Table} table @param {string} name @returns {Column | undefined} */
export function findColumn(table, name) {
  return table.columns.find((c) => same(c.name, name));
}

/**
 * @param {Table} table @param {string} name @param {import('./tokenizer.js').Pos} [pos]
 * @returns {Column}
 */
export function getColumn(table, name, pos) {
  const column = findColumn(table, name);
  if (column) return column;
  const close = closest(
    name,
    table.columns.map((c) => c.name),
  );
  throw new SqlError(`${table.name} has no column named ${name}`, {
    code: 'no-column',
    pos,
    table: table.name,
    column: name,
    hint: close ? `Did you mean ${close}?` : `Columns: ${table.columns.map((c) => c.name).join(', ')}`,
  });
}

/** @param {RelationalDatabase} db @param {string} name @returns {IndexDef | undefined} */
export function findIndex(db, name) {
  return db.indexes.find((i) => same(i.name, name));
}

/** Names of the primary key columns of a table. @param {Table} table */
export function primaryKey(table) {
  return table.columns.filter((c) => c.pk).map((c) => c.name);
}

/** The most similar name in a list, if one is close enough to be a typo. */
export function closest(name, candidates) {
  let best;
  let bestDistance = 3;
  for (const candidate of candidates) {
    const d = editDistance(name.toLowerCase(), candidate.toLowerCase());
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
}

/** Levenshtein distance: single-letter edits to turn a into b. */
export function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}
