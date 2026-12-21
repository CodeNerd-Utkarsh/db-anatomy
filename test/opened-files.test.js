// Open your own files, edited in place (issue #47, FR-STO-7, NFR-SAFE).
// Each test makes a temporary data/ folder and, beside it, "the user's own" files.
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inferType, loadWorkbook } from '../engine/relational/loader.js';
import { createApp } from '../server/app.js';
import { browse } from '../server/storage/browse.js';
import { createStore } from '../server/storage/files.js';
import { readWorkbook } from '../server/storage/xlsx.js';

let root;
let dataDir;
let mine; // the user's own folder, outside data/

/** A workbook typed by hand in Excel: no _schema sheet. */
async function handmadeWorkbook(file) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Sales');
  sheet.addRow(['id', 'region', 'amount', 'paid', 'day']);
  sheet.addRow([1, 'North', 12.5, true, new Date('2026-01-05T00:00:00Z')]);
  sheet.addRow([2, 'South', 30, false, new Date('2026-01-06T00:00:00Z')]);
  sheet.addRow([3, 'North', 7.25, true, null]);
  await workbook.xlsx.writeFile(file);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'db-anatomy-open-'));
  dataDir = join(root, 'data');
  mine = join(root, 'My Files');
  await mkdir(join(mine, 'shop'), { recursive: true });
  await handmadeWorkbook(join(mine, 'Sales 2026.xlsx'));
  await writeFile(
    join(mine, 'shop', 'orders.json'),
    JSON.stringify([
      { _id: 1, item: 'pen', qty: 2 },
      { _id: 2, item: 'ink', qty: 1 },
    ]),
  );
  await writeFile(join(mine, 'notes.txt'), 'not a database');
});

afterEach(() => rm(root, { recursive: true, force: true }));

const json = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('inferType (workbooks without _schema)', () => {
  it.each([
    [[1, 2, null], 'INTEGER'],
    [[1, 2.5], 'REAL'],
    [[true, false, null], 'BOOLEAN'],
    [['2026-01-05', null], 'DATE'],
    [['007', '008'], 'TEXT'], // stored as text in Excel on purpose
    [[1, 'two'], 'TEXT'],
    [[null, ''], 'TEXT'],
    [['2026-01-05T10:00:00.000Z'], 'TEXT'],
  ])('%j → %s', (values, type) => expect(inferType(values)).toBe(type));
});

describe('opening files (store)', () => {
  it('a workbook: named after the file, listed with its path, types inferred', async () => {
    const store = createStore(dataDir);
    const entry = await store.open(join(mine, 'Sales 2026.xlsx'));
    expect(entry).toEqual({ model: 'relational', name: 'Sales_2026', path: join(mine, 'Sales 2026.xlsx') });
    const listed = (await store.list()).find((d) => d.name === 'Sales_2026');
    expect(listed).toMatchObject({ model: 'relational', opened: true, path: entry.path });
    expect(listed.version).toBeGreaterThan(0);

    const { db, diagnostics } = loadWorkbook((await store.loadRelational('Sales_2026')).db);
    expect(db.tables[0].columns.map((c) => `${c.name} ${c.type}`)).toEqual([
      'id INTEGER',
      'region TEXT',
      'amount REAL',
      'paid BOOLEAN',
      'day DATE',
    ]);
    expect(diagnostics[0].message).toMatch(/types inferred from the data/);
  });

  it('a folder of JSON files is a document database', async () => {
    const store = createStore(dataDir);
    expect(await store.open(join(mine, 'shop'))).toMatchObject({ model: 'document', name: 'shop-2' }); // "shop" is a sample
    const { db } = await store.loadDocument('shop-2');
    expect(Object.keys(db.collections)).toEqual(['orders']);
  });

  it('opening the same path twice gives the same entry; the registry outlives the server', async () => {
    const store = createStore(dataDir);
    const a = await store.open(join(mine, 'Sales 2026.xlsx'));
    expect(await store.open(join(mine, '.', 'Sales 2026.xlsx'))).toEqual(a);
    expect((await createStore(dataDir).list()).filter((d) => d.opened)).toHaveLength(1);
  });

  it('names never collide with data/ databases or samples', async () => {
    const store = createStore(dataDir);
    await store.create('relational', 'Sales_2026');
    expect((await store.open(join(mine, 'Sales 2026.xlsx'))).name).toBe('Sales_2026-2');
    await handmadeWorkbook(join(mine, 'library.xlsx'));
    expect((await store.open(join(mine, 'library.xlsx'))).name).toBe('library-2');
  });

  it('refuses what is not a workbook or folder, relative paths, missing paths and data/ itself', async () => {
    const store = createStore(dataDir);
    await expect(store.open(join(mine, 'notes.txt'))).rejects.toMatchObject({ code: 'bad-file' });
    await expect(store.open('My Files/Sales 2026.xlsx')).rejects.toMatchObject({ code: 'invalid-name' });
    await expect(store.open(join(mine, 'nope.xlsx'))).rejects.toMatchObject({ code: 'not-found' });
    await store.create('relational', 'inside');
    await expect(store.open(join(dataDir, 'relational', 'inside.xlsx'))).rejects.toMatchObject({
      code: 'exists',
    });
  });

  it('close forgets a file and leaves it alone; delete, rename and reset are refused for it', async () => {
    const store = createStore(dataDir);
    const { path } = await store.open(join(mine, 'Sales 2026.xlsx'));
    await expect(store.remove('relational', 'Sales_2026')).rejects.toThrow(/close it instead/);
    await expect(store.rename('relational', 'Sales_2026', 'other')).rejects.toThrow(/close it instead/);
    await store.close('relational', 'Sales_2026');
    expect((await store.list()).some((d) => d.name === 'Sales_2026')).toBe(false);
    expect((await stat(path)).isFile()).toBe(true);
    await expect(store.close('relational', 'Sales_2026')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('a moved or deleted file stays listed as missing', async () => {
    const store = createStore(dataDir);
    await store.open(join(mine, 'Sales 2026.xlsx'));
    await rm(join(mine, 'Sales 2026.xlsx'));
    expect((await store.list()).find((d) => d.name === 'Sales_2026')).toMatchObject({
      missing: true,
      version: null,
    });
  });
});

describe('paths outside the registry are still refused (NFR-SAFE)', () => {
  it('names cannot reach a registered file’s neighbours or anything else', async () => {
    const store = createStore(dataDir);
    await store.open(join(mine, 'Sales 2026.xlsx'));
    for (const name of ['../My Files/Sales 2026', '..', 'Sales_2026/../x', '/etc/passwd'])
      await expect(store.loadRelational(name)).rejects.toMatchObject({ code: 'invalid-name' });
    // An unregistered name means data/, where it doesn't exist: the file next door stays out of reach.
    await expect(store.loadRelational('notes')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('collection names inside an opened folder are checked too', async () => {
    const store = createStore(dataDir);
    await store.open(join(mine, 'shop'));
    const { db } = await store.loadDocument('shop-2');
    db.collections['../escape'] = [];
    await expect(store.saveDocument(db)).rejects.toMatchObject({ code: 'invalid-name' });
  });

  it('a hand-edited registry with a bad entry is ignored', async () => {
    await mkdir(dataDir, { recursive: true });
    await writeFile(
      join(dataDir, 'opened.json'),
      JSON.stringify([
        { model: 'relational', name: '../x', path: '/etc/hosts' },
        { model: 'relational', name: 'rel', path: 'relative/path.xlsx' },
      ]),
    );
    expect((await createStore(dataDir).list()).filter((d) => d.opened)).toEqual([]);
  });
});

describe('queries and writes land in the original files (API)', () => {
  it('workbook: UPDATE writes the file, the first save adds _schema, and an outside edit is detected', async () => {
    const app = createApp({ dataDir });
    const file = join(mine, 'Sales 2026.xlsx');
    const { opened } = await (await app.request('/api/opened', json({ path: file }))).json();
    const name = opened.name;

    const res = await app.request(
      `/api/relational/${name}/query`,
      json({ sql: "UPDATE Sales SET amount = amount * 2 WHERE region = 'North'" }),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.results[0].affected).toBe(2);

    const onDisk = await readWorkbook(file, name);
    expect(onDisk.tables.map((t) => t.name)).toEqual(['Sales']);
    expect(onDisk.tables[0].rows.map((r) => r.amount)).toEqual([25, 30, 14.5]);
    expect(onDisk.tables[0].columns.map((c) => c.type)).toEqual([
      'INTEGER',
      'TEXT',
      'REAL',
      'BOOLEAN',
      'DATE',
    ]); // _schema now
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    expect(workbook.worksheets.map((w) => w.name)).toEqual(
      expect.arrayContaining(['Sales', '_schema', '_indexes']),
    );

    // Someone saves the file in Excel.
    const { version } = await (await app.request(`/api/relational/${name}/status`)).json();
    const later = new Date(Date.now() + 5000);
    await utimes(file, later, later);
    const status = await (await app.request(`/api/relational/${name}/status?version=${version}`)).json();
    expect(status.changed).toBe(true);
  });

  it('JSON folder: a write lands in the collection file and adds _meta.json', async () => {
    const app = createApp({ dataDir });
    const { opened } = await (await app.request('/api/opened', json({ path: join(mine, 'shop') }))).json();
    const res = await app.request(
      `/api/document/${opened.name}/query`,
      json({ query: 'db.orders.updateOne({ _id: 2 }, { $inc: { qty: 4 } })' }),
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(await readFile(join(mine, 'shop', 'orders.json'), 'utf8'))[1]).toEqual({
      _id: 2,
      item: 'ink',
      qty: 5,
    });
    expect(JSON.parse(await readFile(join(mine, 'shop', '_meta.json'), 'utf8'))).toHaveProperty('indexes');
  });

  it('close over the API, and the errors it gives', async () => {
    const app = createApp({ dataDir });
    const { opened } = await (await app.request('/api/opened', json({ path: join(mine, 'shop') }))).json();
    const res = await app.request(`/api/opened/document/${opened.name}`, { method: 'DELETE' });
    expect((await res.json()).closed).toMatchObject({ name: opened.name });
    expect((await app.request(`/api/opened/document/${opened.name}`, { method: 'DELETE' })).status).toBe(404);
    expect((await app.request('/api/opened', json({ path: join(mine, 'notes.txt') }))).status).toBe(400);
    expect((await app.request('/api/opened', json({}))).status).toBe(400);
  });
});

describe('the API only serves this computer', () => {
  it('another Host is refused (DNS rebinding); a POST must be JSON', async () => {
    const app = createApp({ dataDir });
    expect((await app.request('http://evil.example/api/databases')).status).toBe(403);
    expect((await app.request('http://127.0.0.1:5173/api/health')).status).toBe(200);
    const form = await app.request('/api/opened', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ path: join(mine, 'shop') }),
    });
    expect(form.status).toBe(415);
    expect((await createStore(dataDir).list()).some((d) => d.opened)).toBe(false);
  });
});

describe('browse (the Open file dialog)', () => {
  it('lists folders, then workbooks; counts JSON files; skips hidden files', async () => {
    await writeFile(join(mine, '.secret.xlsx'), '');
    await writeFile(join(mine, '~$Sales 2026.xlsx'), '');
    const listing = await browse(mine);
    expect(listing.path).toBe(mine);
    expect(listing.parent).toBe(root);
    expect(listing.entries.map((e) => `${e.kind} ${e.name}`)).toEqual([
      'folder shop',
      'workbook Sales 2026.xlsx',
    ]);
    expect((await browse(join(mine, 'shop'))).jsonFiles).toBe(1);
    expect((await browse()).path).toBe(listing.home);
  });

  it('refuses relative paths, files and missing folders', async () => {
    await expect(browse('My Files')).rejects.toMatchObject({ code: 'invalid-name' });
    await expect(browse(join(mine, 'notes.txt'))).rejects.toMatchObject({ code: 'invalid-name' });
    await expect(browse(join(mine, 'nope'))).rejects.toMatchObject({ code: 'not-found' });
    const app = createApp({ dataDir });
    expect((await app.request(`/api/files?path=${encodeURIComponent(mine)}`)).status).toBe(200);
    expect((await app.request('/api/files?path=relative')).status).toBe(400);
  });
});
