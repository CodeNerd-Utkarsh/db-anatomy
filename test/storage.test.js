// File access layer (issue #6): FR-STO-1…6 and NFR-SAFE.
// Each test works on a fresh temporary copy of the samples, never on data/ itself.
import { cp, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SAMPLES } from '../samples/index.js';
import { createStore, writeFileAtomic } from '../server/storage/files.js';
import { assertSafeName, resolveInside } from '../server/storage/paths.js';
import { sampleDir } from './fixtures.js';

let dir;
let store;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
  await cp(await sampleDir(), dir, { recursive: true });
  store = createStore(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('path safety (NFR-SAFE)', () => {
  const attacks = [
    '..',
    '../etc',
    '../../passwd',
    'a/b',
    'a\\b',
    '/etc/passwd',
    'C:\\Windows',
    '%2e%2e',
    '.hidden',
    '',
    'x'.repeat(65),
  ];

  it.each(attacks)('rejects the name %j', (name) => {
    expect(() => assertSafeName(name)).toThrow(/Invalid/);
  });

  it.each(attacks.filter(Boolean))('store refuses to load %j', async (name) => {
    await expect(store.loadRelational(name)).rejects.toMatchObject({ code: 'invalid-name' });
    await expect(store.loadDocument(name)).rejects.toMatchObject({ code: 'invalid-name' });
  });

  it('refuses unsafe collection names on save', async () => {
    const db = { name: 'evil', collections: { '../../escape': [] }, meta: { indexes: [] } };
    await expect(store.saveDocument(db)).rejects.toMatchObject({ code: 'invalid-name' });
  });

  it('resolveInside blocks escapes even with tricky parts', () => {
    expect(() => resolveInside(dir, '..', 'x')).toThrow(/escapes/);
    expect(() => resolveInside(dir, '/etc/passwd')).toThrow(/escapes/);
    expect(() => resolveInside(dir, 'a', '..', '..', 'x')).toThrow(/escapes/);
    expect(resolveInside(dir, 'relational', 'a.xlsx')).toBe(join(dir, 'relational', 'a.xlsx'));
  });

  it('accepts ordinary names', () => {
    for (const name of ['library', 'my_db', 'shop-2026', 'A1'])
      expect(() => assertSafeName(name)).not.toThrow();
  });
});

describe('list and load (FR-STO-1, FR-STO-3)', () => {
  it('lists every sample in both models', async () => {
    const list = await store.list();
    const names = list.map((d) => `${d.model}:${d.name}`);
    for (const name of Object.keys(SAMPLES)) {
      expect(names).toContain(`relational:${name}`);
      expect(names).toContain(`document:${name}`);
    }
  });

  it('reads a workbook back exactly as the generator built it', async () => {
    const { relational } = SAMPLES.library();
    const { db } = await store.loadRelational('library');
    expect(db.indexes).toEqual(relational.indexes);
    for (const table of relational.tables) {
      const loaded = db.tables.find((t) => t.name === table.name);
      expect(loaded.columns).toEqual(table.columns);
      expect(loaded.rows).toEqual(table.rows);
    }
  });

  it('reads a document folder', async () => {
    const { db } = await store.loadDocument('library');
    expect(Object.keys(db.collections).sort()).toEqual(['authors', 'books', 'loans', 'members']);
    expect(db.meta.indexes.length).toBeGreaterThan(0);
  });

  it('reports a broken JSON file as a diagnostic, and saving leaves it alone', async () => {
    const broken = '[{ "oops": ';
    await writeFile(join(dir, 'document', 'library', 'books.json'), broken);
    const { db, diagnostics } = await store.loadDocument('library');
    expect(diagnostics[0]).toMatchObject({ severity: 'error', file: 'books.json', line: 1 });
    expect(db.collections.books).toBeUndefined();
    await store.saveDocument(db);
    expect(await readFile(join(dir, 'document', 'library', 'books.json'), 'utf8')).toBe(broken);
  });

  it('reports a missing database as not-found', async () => {
    await expect(store.loadRelational('nope')).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('atomic save (FR-STO-4)', () => {
  it('saves and reloads a changed workbook', async () => {
    const { db } = await store.loadRelational('shop');
    db.tables.find((t) => t.name === 'products').rows[0].price = 99.99;
    await store.saveRelational(db);
    const { db: again } = await store.loadRelational('shop');
    expect(again.tables.find((t) => t.name === 'products').rows[0].price).toBe(99.99);
  });

  it('leaves no temp files behind', async () => {
    const { db } = await store.loadDocument('shop');
    await store.saveDocument(db);
    await writeFileAtomic(join(dir, 'x.txt'), 'hello');
    const leftovers = [...(await readdir(dir)), ...(await readdir(join(dir, 'document', 'shop')))];
    expect(leftovers.filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(await readFile(join(dir, 'x.txt'), 'utf8')).toBe('hello');
  });

  it('removes collection files that were dropped', async () => {
    const { db } = await store.loadDocument('shop');
    delete db.collections.products;
    await store.saveDocument(db);
    expect(await readdir(join(dir, 'document', 'shop'))).not.toContain('products.json');
  });

  it('serializes concurrent saves of one database', async () => {
    const { db } = await store.loadDocument('school');
    const saves = [1, 2, 3].map((n) =>
      store.saveDocument({ ...db, meta: { ...db.meta, validators: { n } } }),
    );
    await Promise.all(saves);
    const { db: after } = await store.loadDocument('school');
    expect(after.meta.validators).toEqual({ n: 3 });
  });
});

describe('external edits (FR-STO-5)', () => {
  it('detects a change made outside the app via mtime', async () => {
    const { version } = await store.loadRelational('library');
    expect((await store.status('relational', 'library', version)).changed).toBe(false);

    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, 'relational', 'library.xlsx'), later, later); // as if Excel saved it
    expect((await store.status('relational', 'library', version)).changed).toBe(true);
  });

  it('detects an edited collection file', async () => {
    const { version } = await store.loadDocument('library');
    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, 'document', 'library', 'loans.json'), later, later);
    expect((await store.status('document', 'library', version)).changed).toBe(true);
  });
});

describe('create, rename, delete, reset (FR-STO-2, FR-STO-6)', () => {
  it('creates, renames and deletes in both models', async () => {
    for (const model of /** @type {const} */ (['relational', 'document'])) {
      await store.create(model, 'scratch');
      await expect(store.create(model, 'scratch')).rejects.toMatchObject({ code: 'exists' });
      await store.rename(model, 'scratch', 'scratch2');
      await expect(store.rename(model, 'scratch2', 'library')).rejects.toMatchObject({ code: 'exists' });
      await store.remove(model, 'scratch2');
      await expect(store.remove(model, 'scratch2')).rejects.toMatchObject({ code: 'not-found' });
    }
  });

  it('resets a sample after it was changed or deleted', async () => {
    await store.remove('document', 'library');
    const { db } = await store.loadRelational('library');
    db.tables[0].rows = [];
    await store.saveRelational(db);

    await store.resetSample('library');
    const { db: relational } = await store.loadRelational('library');
    expect(relational.tables[0].rows.length).toBe(25);
    const { db: document } = await store.loadDocument('library');
    expect(document.collections.books.length).toBe(60);
  });

  it('seedIfEmpty fills an empty folder once, and leaves existing data alone', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
    try {
      const fresh = createStore(empty);
      expect(await fresh.seedIfEmpty()).toEqual(Object.keys(SAMPLES));
      expect((await fresh.list()).length).toBe(Object.keys(SAMPLES).length * 2);
      await fresh.remove('relational', 'shop');
      expect(await fresh.seedIfEmpty()).toEqual([]); // not empty: the deletion stays
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('only resets bundled samples', async () => {
    await expect(store.resetSample('mydb')).rejects.toMatchObject({ code: 'not-found' });
  });
});
