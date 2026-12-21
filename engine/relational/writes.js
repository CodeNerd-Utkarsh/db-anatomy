// INSERT, UPDATE and DELETE with constraints (issue #10, FR-REL-2, 6, 7).
//
// Each statement is all-or-nothing: it first works out the table's new rows on a copy,
// checks every constraint against that copy, and only then replaces the real rows.
// So a statement that fails halfway leaves the database exactly as it was.
//
// Constraints checked:
//   TYPE         each value fits its column type (text "42" in an INTEGER column becomes 42)
//   NOT NULL     no empty value where one is required (primary key columns included)
//   PRIMARY KEY  and UNIQUE (columns and unique indexes): no two rows share a key
//   FOREIGN KEY  every reference points at an existing row; deleting or re-keying a row that
//                others still reference is refused (RESTRICT) or cascades (ON DELETE CASCADE)

/** @import * as AST from './ast.js' */
/** @import { Column, RelationalDatabase, Row, Table } from '../types.js' */
import { getColumn, getTable, primaryKey } from './catalog.js';
import { SqlError } from './errors.js';
import { evaluate, isTrue } from './expressions.js';
import { coerce } from './types.js';

/**
 * @typedef {{ table: string, kind: 'insert' | 'update' | 'delete', before?: Row, after?: Row }} Change
 * @typedef {{ message: string, affected: number, changes: Change[] }} WriteResult
 */

/**
 * INSERT INTO t (cols) VALUES (…), (…)
 * @param {RelationalDatabase} db @param {AST.Insert} stmt @returns {WriteResult}
 */
export function insert(db, stmt) {
  const table = getTable(db, stmt.table.name, stmt.table.pos);
  const columns = (stmt.columns ?? table.columns.map((c) => c.name)).map((name) =>
    getColumn(table, name, stmt.pos),
  );
  const seen = new Set();
  for (const c of columns) {
    if (seen.has(c.name))
      throw new SqlError(`Column ${c.name} is listed twice`, {
        code: 'invalid',
        pos: stmt.pos,
        table: table.name,
      });
    seen.add(c.name);
  }

  const noColumns = {
    column: (ref) => {
      throw new SqlError(`Column names can't be used in VALUES (found ${ref.name})`, {
        code: 'invalid',
        pos: ref.pos,
        hint: 'VALUES takes fixed values. To copy data from a table, use UPDATE',
      });
    },
  };

  const newRows = stmt.rows.map((values, n) => {
    if (values.length !== columns.length) {
      throw new SqlError(`VALUES row ${n + 1} has ${values.length} values for ${columns.length} columns`, {
        code: 'invalid',
        pos: values[0]?.pos ?? stmt.pos,
        table: table.name,
        hint: `Columns: ${columns.map((c) => c.name).join(', ')}`,
      });
    }
    /** @type {Row} */
    const row = {};
    for (const c of table.columns) row[c.name] = c.default ?? null; // DEFAULT, else NULL
    columns.forEach(
      (c, i) => (row[c.name] = typed(table, c, evaluate(values[i], noColumns), `VALUES row ${n + 1}`)),
    );
    checkNotNull(table, row, `VALUES row ${n + 1}`);
    return row;
  });

  const nextRows = [...table.rows, ...newRows];
  const changed = newRows.map((_, i) => table.rows.length + i);
  checkUnique(db, table, nextRows, changed);
  checkReferences(db, table, nextRows, changed);

  table.rows = nextRows;
  const n = newRows.length;
  return {
    message: `Inserted ${n} row${n === 1 ? '' : 's'} into ${table.name}`,
    affected: n,
    changes: newRows.map((after) => ({ table: table.name, kind: 'insert', after })),
  };
}

/**
 * UPDATE t SET col = expr, … [WHERE …]
 * @param {RelationalDatabase} db @param {AST.Update} stmt @returns {WriteResult}
 */
export function update(db, stmt) {
  const table = getTable(db, stmt.table.name, stmt.table.pos);
  const assignments = stmt.set.map(({ column, value }) => ({
    column: getColumn(table, column, stmt.pos),
    value,
  }));

  const nextRows = [...table.rows];
  const changed = [];
  /** @type {Change[]} */
  const changes = [];
  table.rows.forEach((row, i) => {
    const scope = rowScope(table, stmt.table.alias, row);
    if (stmt.where && !isTrue(stmt.where, scope)) return;
    const after = { ...row };
    // Every SET expression sees the row as it was before this UPDATE.
    for (const { column, value } of assignments)
      after[column.name] = typed(table, column, evaluate(value, scope), `row ${i + 1}`, i);
    checkNotNull(table, after, `row ${i + 1}`, i);
    nextRows[i] = after;
    changed.push(i);
    changes.push({ table: table.name, kind: 'update', before: row, after });
  });

  checkUnique(db, table, nextRows, changed);
  checkReferences(db, table, nextRows, changed);
  // Changing a key that other rows refer to would orphan them.
  const rekeyed = changes.filter((c) => c.before !== c.after);
  restrictReferencedKeys(db, table, rekeyed, nextRows);

  table.rows = nextRows;
  const n = changed.length;
  return { message: `Updated ${n} row${n === 1 ? '' : 's'} in ${table.name}`, affected: n, changes };
}

/**
 * DELETE FROM t [WHERE …]  (with ON DELETE CASCADE into referencing tables)
 * @param {RelationalDatabase} db @param {AST.Delete} stmt @returns {WriteResult}
 */
export function remove(db, stmt) {
  const table = getTable(db, stmt.table.name, stmt.table.pos);

  /** table → indexes of rows to delete */
  const doomed = new Map([[table, new Set()]]);
  table.rows.forEach((row, i) => {
    if (!stmt.where || isTrue(stmt.where, rowScope(table, stmt.table.alias, row))) doomed.get(table).add(i);
  });

  // Follow foreign keys: rows that reference a deleted row are deleted too (CASCADE) or stop us (RESTRICT).
  const queue = [table];
  while (queue.length > 0) {
    const target = queue.shift();
    const deleted = [...doomed.get(target)].map((i) => target.rows[i]);
    for (const { referencing, column } of referencesTo(db, target)) {
      const keys = new Set(deleted.map((r) => r[column.fk.column]).filter((v) => v !== null));
      if (keys.size === 0) continue;
      const already = doomed.get(referencing) ?? new Set();
      referencing.rows.forEach((row, i) => {
        if (already.has(i) || !keys.has(row[column.name])) return;
        if (column.fk.onDelete !== 'CASCADE') {
          const victim = target.rows.findIndex((r) => r[column.fk.column] === row[column.name]);
          throw new SqlError(
            `Can't delete ${target.name} row ${victim + 1}: ${referencing.name}.${column.name} = ${row[column.name]} still refers to it (row ${i + 1})`,
            {
              code: 'constraint',
              constraint: 'FOREIGN KEY',
              pos: stmt.pos,
              table: referencing.name,
              column: column.name,
              row: i,
              hint: `Delete or change those ${referencing.name} rows first, or declare the key with ON DELETE CASCADE`,
            },
          );
        }
        already.add(i);
        if (!doomed.has(referencing)) doomed.set(referencing, already);
        if (!queue.includes(referencing)) queue.push(referencing);
      });
    }
  }

  /** @type {Change[]} */
  const changes = [];
  for (const [t, indexes] of doomed) {
    for (const i of [...indexes].sort((a, b) => a - b))
      changes.push({ table: t.name, kind: 'delete', before: t.rows[i] });
    t.rows = t.rows.filter((_, i) => !indexes.has(i));
  }

  const n = doomed.get(table).size;
  const cascaded = [...doomed].filter(([t, set]) => t !== table || set.size !== n).length > 0;
  const extra = [...doomed]
    .filter(([t]) => t !== table)
    .map(([t, set]) => `${set.size} from ${t.name}`)
    .join(', ');
  return {
    message: `Deleted ${n} row${n === 1 ? '' : 's'} from ${table.name}${cascaded && extra ? ` (and ${extra} by ON DELETE CASCADE)` : ''}`,
    affected: n,
    changes,
  };
}

// ── Helpers ─────────────────────────────────────────────────────

/**
 * Column lookup for WHERE and SET: names refer to this row; a prefix must be the table or its alias.
 * @param {Table} table @param {string | undefined} alias @param {Row} row
 */
export function rowScope(table, alias, row) {
  return {
    column: (/** @type {AST.ColumnRef} */ ref) => {
      if (
        ref.table &&
        ![table.name, alias].filter(Boolean).some((n) => n.toLowerCase() === ref.table.toLowerCase())
      ) {
        throw new SqlError(`Unknown table ${ref.table} in ${ref.table}.${ref.name}`, {
          code: 'no-table',
          pos: ref.pos,
          hint: `This statement only uses ${table.name}${alias ? ` (alias ${alias})` : ''}`,
        });
      }
      return row[getColumn(table, ref.name, ref.pos).name];
    },
  };
}

/** Convert a value to the column's type, or throw a TYPE error. */
function typed(table, column, value, where, row) {
  const result = coerce(value, column.type);
  if ('value' in result) return result.value;
  throw new SqlError(`${table.name}.${column.name} (${where}): ${result.reason}`, {
    code: 'type',
    constraint: 'TYPE',
    table: table.name,
    column: column.name,
    row,
    hint: `${column.name} is ${column.type}`,
  });
}

/** NOT NULL, including primary key columns. */
function checkNotNull(table, row, where, rowIndex) {
  for (const c of table.columns) {
    if ((c.notNull || c.pk) && row[c.name] === null) {
      throw new SqlError(`${table.name}.${c.name} must not be empty (${where})`, {
        code: 'constraint',
        constraint: 'NOT NULL',
        table: table.name,
        column: c.name,
        row: rowIndex,
        hint: c.pk ? `${c.name} is part of the primary key` : `${c.name} is NOT NULL`,
      });
    }
  }
}

/**
 * PRIMARY KEY, UNIQUE columns and unique indexes: the changed rows must not share a key
 * with any other row.
 * @param {RelationalDatabase} db @param {Table} table @param {Row[]} rows @param {number[]} changed
 */
function checkUnique(db, table, rows, changed) {
  const keySets = [
    { columns: primaryKey(table), constraint: 'PRIMARY KEY' },
    ...table.columns.filter((c) => c.unique).map((c) => ({ columns: [c.name], constraint: 'UNIQUE' })),
    ...db.indexes
      .filter((i) => i.unique && i.table.toLowerCase() === table.name.toLowerCase())
      .map((i) => ({ columns: i.columns, constraint: 'UNIQUE', index: i.name })),
  ].filter((k) => k.columns.length > 0);

  const isChanged = new Set(changed);
  for (const { columns, constraint, index } of keySets) {
    const firstRow = new Map();
    const keyOf = (row) =>
      columns.some((c) => row[c] === null) ? null : JSON.stringify(columns.map((c) => row[c]));
    // Unchanged rows first, so a clash is reported against the row that was already there.
    const order = [...rows.keys()].sort((a, b) => Number(isChanged.has(a)) - Number(isChanged.has(b)));
    for (const i of order) {
      const key = keyOf(rows[i]);
      if (key === null) continue; // NULLs never clash
      if (firstRow.has(key)) {
        const other = firstRow.get(key);
        const values = columns.map((c) => `${c} = ${rows[i][c]}`).join(', ');
        throw new SqlError(
          `Duplicate ${constraint === 'PRIMARY KEY' ? 'primary key' : 'value'} in ${table.name}: ${values} already exists (row ${other + 1})`,
          {
            code: 'constraint',
            constraint: /** @type {'PRIMARY KEY' | 'UNIQUE'} */ (constraint),
            table: table.name,
            column: columns.join(', '),
            row: other,
            hint: index ? `Unique index ${index}` : `${columns.join(', ')} must be different in every row`,
          },
        );
      }
      firstRow.set(key, i);
    }
  }
}

/** Outgoing foreign keys of the changed rows must point at existing rows. */
function checkReferences(db, table, rows, changed) {
  for (const column of table.columns.filter((c) => c.fk)) {
    const target = getTable(db, column.fk.table);
    const targetRows = target === table ? rows : target.rows;
    const keys = new Set(targetRows.map((r) => r[column.fk.column]));
    for (const i of changed) {
      const value = rows[i][column.name];
      if (value !== null && !keys.has(value)) {
        throw new SqlError(
          `${table.name}.${column.name} = ${value} has no matching ${target.name}.${column.fk.column}`,
          {
            code: 'constraint',
            constraint: 'FOREIGN KEY',
            table: table.name,
            column: column.name,
            row: i < table.rows.length ? i : undefined,
            hint: `Add ${target.name} ${column.fk.column} = ${value} first, or use an existing one`,
          },
        );
      }
    }
  }
}

/** Changing a key column that other rows still reference is refused (there is no ON UPDATE CASCADE). */
function restrictReferencedKeys(db, table, changes, nextRows) {
  for (const { referencing, column } of referencesTo(db, table)) {
    const key = column.fk.column;
    const stillThere = new Set(nextRows.map((r) => r[key]));
    for (const change of changes) {
      const old = change.before[key];
      if (old === null || change.after[key] === old || stillThere.has(old)) continue;
      const rows = referencing === table ? nextRows : referencing.rows;
      const i = rows.findIndex((r) => r[column.name] === old);
      if (i !== -1) {
        throw new SqlError(
          `Can't change ${table.name}.${key} from ${old}: ${referencing.name}.${column.name} still refers to it (row ${i + 1})`,
          {
            code: 'constraint',
            constraint: 'FOREIGN KEY',
            table: referencing.name,
            column: column.name,
            row: i,
            hint: `Update the ${referencing.name} rows first`,
          },
        );
      }
    }
  }
}

/**
 * Every column (in any table) whose foreign key points at `target`.
 * @param {RelationalDatabase} db @param {Table} target
 * @returns {{ referencing: Table, column: Column }[]}
 */
function referencesTo(db, target) {
  return db.tables.flatMap((t) =>
    t.columns
      .filter((c) => c.fk && c.fk.table.toLowerCase() === target.name.toLowerCase())
      .map((column) => ({ referencing: t, column })),
  );
}
