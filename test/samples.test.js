// Checks the committed sample files in data/ (issue #5): sizes, constraints, and that they
// match what the generator builds. Reads the real files, as the app will.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildLibrary } from '../scripts/samples/library.js';
import { buildSchool } from '../scripts/samples/school.js';
import { buildShop } from '../scripts/samples/shop.js';
import { INDEXES_SHEET, SCHEMA_HEADERS, SCHEMA_SHEET } from '../server/storage/xlsx.js';

const DATA = join(import.meta.dirname, '..', 'data');
const DATASETS = { library: buildLibrary, shop: buildShop, school: buildSchool };

/** Read one sheet as an array of objects keyed by the header row. */
function sheetRows(sheet) {
  const [header, ...rows] = sheet.getSheetValues().slice(1); // getSheetValues() is 1-based
  const names = header.slice(1);
  return rows.filter(Boolean).map((r) => Object.fromEntries(names.map((n, i) => [n, r[i + 1] ?? null])));
}

describe.each(Object.keys(DATASETS))('%s', (name) => {
  describe('relational workbook', async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(join(DATA, 'relational', `${name}.xlsx`));
    const schema = sheetRows(workbook.getWorksheet(SCHEMA_SHEET));
    const tables = workbook.worksheets.filter((s) => !s.name.startsWith('_'));
    const rowsOf = (table) => sheetRows(workbook.getWorksheet(table));

    it('has hidden _schema and _indexes sheets', () => {
      expect(workbook.getWorksheet(SCHEMA_SHEET).state).toBe('hidden');
      expect(workbook.getWorksheet(INDEXES_SHEET).state).toBe('hidden');
      expect(Object.keys(schema[0])).toEqual(SCHEMA_HEADERS);
    });

    it.each(tables.map((t) => t.name))('%s has 20–500 rows and matches _schema', (table) => {
      const rows = rowsOf(table);
      expect(rows.length).toBeGreaterThanOrEqual(20);
      expect(rows.length).toBeLessThanOrEqual(500);
      const header = /** @type {unknown[]} */ (workbook.getWorksheet(table).getRow(1).values).slice(1);
      expect(header).toEqual(schema.filter((s) => s.table === table).map((s) => s.column));
    });

    it.each(tables.map((t) => t.name))('%s satisfies PK, UNIQUE, NOT NULL and FK', (table) => {
      const rows = rowsOf(table);
      const columns = schema.filter((s) => s.table === table);
      const key = (row, cols) => JSON.stringify(cols.map((c) => row[c.column]));

      const pk = columns.filter((c) => c.pk);
      expect(new Set(rows.map((r) => key(r, pk))).size).toBe(rows.length);

      for (const c of columns.filter((col) => col.unique)) {
        expect(new Set(rows.map((r) => r[c.column])).size, `${c.column} unique`).toBe(rows.length);
      }
      for (const c of columns.filter((col) => col.not_null || col.pk)) {
        expect(
          rows.every((r) => r[c.column] !== null),
          `${c.column} not null`,
        ).toBe(true);
      }
      for (const c of columns.filter((col) => col.fk_table)) {
        const targets = new Set(rowsOf(c.fk_table).map((r) => r[c.fk_column]));
        const orphans = rows.filter((r) => r[c.column] !== null && !targets.has(r[c.column]));
        expect(orphans, `${c.column} → ${c.fk_table}.${c.fk_column}`).toEqual([]);
      }
    });
  });

  describe('document folder', async () => {
    const folder = join(DATA, 'document', name);
    const files = (await readdir(folder)).filter((f) => f.endsWith('.json') && f !== '_meta.json');
    const read = async (file) => JSON.parse(await readFile(join(folder, file), 'utf8'));

    it.each(files)('%s has 20–500 documents with unique _id', async (file) => {
      const docs = await read(file);
      expect(docs.length).toBeGreaterThanOrEqual(20);
      expect(docs.length).toBeLessThanOrEqual(500);
      expect(new Set(docs.map((d) => d._id)).size).toBe(docs.length);
    });

    it('_meta.json lists indexes on existing collections', async () => {
      const meta = await read('_meta.json');
      const collections = files.map((f) => f.replace(/\.json$/, ''));
      for (const index of meta.indexes) expect(collections).toContain(index.collection);
    });

    it('matches the generator (run `npm run samples` after changing it)', async () => {
      const { document } = DATASETS[name]();
      for (const [collection, docs] of Object.entries(document.collections)) {
        expect(await read(`${collection}.json`)).toEqual(docs);
      }
    });
  });
});
