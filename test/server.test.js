import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { sampleDir } from './fixtures.js';

let dir;
let app;
beforeAll(async () => {
  // Work on a copy, because the query endpoint writes to the files.
  dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
  await cp(await sampleDir(), dir, { recursive: true });
  app = createApp({ dataDir: dir });
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** POST a query; app.request() runs the route in-process: no port, no network. */
const query = (name, sql, extra = {}, path = 'query') =>
  app.request(`/api/relational/${name}/${path}`, {
    method: 'POST',
    body: JSON.stringify({ sql, ...extra }),
    headers: { 'Content-Type': 'application/json' },
  });
const post = (url, body) =>
  app.request(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });

describe('API', () => {
  it('GET /api/health reports ok', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, name: 'db-anatomy', engines: [] });
  });

  it('unknown API routes return 404', async () => {
    expect((await app.request('/api/nope')).status).toBe(404);
  });

  it('GET /api/databases lists the samples', async () => {
    const list = await (await app.request('/api/databases')).json();
    expect(list.map((d) => `${d.model}:${d.name}`)).toContain('relational:library');
  });

  it('GET /api/relational/:name returns tables and diagnostics', async () => {
    const body = await (await app.request('/api/relational/shop')).json();
    expect(body.tables.map((t) => t.name)).toEqual(['customers', 'products', 'orders', 'order_items']);
    expect(body.diagnostics).toEqual([]);
  });

  it('a missing or unsafe database name is refused', async () => {
    expect((await app.request('/api/relational/nope')).status).toBe(404);
    expect((await app.request('/api/relational/..%2Fetc')).status).toBe(400);
  });

  it('POST query runs writes and saves the workbook', async () => {
    const res = await query('shop', 'UPDATE products SET stock = 7 WHERE id = 1');
    expect(res.status).toBe(200);
    expect((await res.json()).results[0]).toMatchObject({
      message: 'Updated 1 row in products',
      changed: true,
    });
    const after = await (await app.request('/api/relational/shop')).json();
    expect(after.tables[1].rows[0].stock).toBe(7);
  });

  it('syntax and constraint errors come back as JSON with details', async () => {
    expect((await (await query('shop', 'SELEC 1')).json()).error).toMatchObject({
      kind: 'syntax',
      line: 1,
      col: 1,
      hint: 'Did you mean SELECT?',
    });
    expect((await (await query('shop', 'DELETE FROM customers')).json()).error).toMatchObject({
      kind: 'sql',
      constraint: 'FOREIGN KEY',
    });
  });

  it('POST query returns SELECT rows, stats and plan; a trace only when asked', async () => {
    const plain = (await (await query('library', 'SELECT title FROM books WHERE id = 3')).json()).results[0];
    expect(plain).toMatchObject({
      changed: false,
      columns: [{ name: 'title', type: 'TEXT' }],
      stats: { examined: 1, indexUsed: 'books_pkey' },
    });
    expect(plain.trace).toBeUndefined();

    const traced = (
      await (await query('library', 'SELECT title FROM books WHERE id = 3', { trace: true })).json()
    ).results[0];
    expect(traced.trace).toMatchObject({
      version: 1,
      engine: 'relational',
      query: 'SELECT title FROM books WHERE id = 3',
      truncated: false,
    });
  });

  it('POST query passes join and index choices to the planner', async () => {
    const sql = 'SELECT COUNT(*) FROM books b JOIN book_authors ba ON ba.book_id = b.id WHERE b.id = 3';
    const ops = (plan) => [plan.op, ...plan.children.flatMap(ops)];
    const r = (await (await query('library', sql, { join: 'nested', index: false })).json()).results[0];
    expect(ops(r.plan)).toContain('NestedLoopJoin');
    expect(ops(r.plan)).not.toContain('IndexSeek');
  });

  it.each([
    [{ sql: '' }, 'Write a query first'],
    [{ sql: 'SELECT 1', trace: 'yes' }, '"trace" must be true or false'],
    [{ sql: 'SELECT 1', join: 'merge' }, '"join" must be one of auto, nested, hash'],
    [{ sql: 'SELECT 1', index: 1 }, '"index" must be true or false'],
  ])('a bad query body %j is a 400', async (body, message) => {
    const res = await post('/api/relational/library/query', JSON.stringify(body));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toEqual({ kind: 'request', message });
  });

  it('a body that is not JSON is a 400', async () => {
    const res = await post('/api/relational/library/query', 'SELECT 1');
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/must be JSON/);
  });

  it('POST explain returns plans and changes nothing', async () => {
    const res = await query(
      'library',
      'SELECT id FROM books WHERE year = 1999; EXPLAIN DELETE FROM loans; DELETE FROM loans',
      {},
      'explain',
    );
    const { results } = await res.json();
    expect(results.map((r) => r.explain)).toEqual([true, true, true]);
    expect(results[0].rows[0][0]).toBe('Project id');
    expect(results[2].rows.flat()).toEqual(['Delete loans', '└─ TableScan loans']);
    const loans = (await (await app.request('/api/relational/library')).json()).tables.find(
      (t) => t.name === 'loans',
    );
    expect(loans.rows).toHaveLength(150);
  });

  it('POST explain refuses statements without a plan', async () => {
    const res = await query('library', 'CREATE INDEX i ON books (pages)', {}, 'explain');
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('Only SELECT, INSERT, UPDATE and DELETE have a plan');
  });

  it('GET /api/document/:name loads the collections', async () => {
    const body = await (await app.request('/api/document/library')).json();
    expect(Object.keys(body.collections).sort()).toEqual(expect.arrayContaining(['books', 'members']));
    expect(body.version).toEqual(expect.any(Number));
  });

  it('GET /api/document/:name saves generated _ids so they stay the same, and reports broken files', async () => {
    const folder = join(dir, 'document', 'school');
    await writeFile(join(folder, 'notes.json'), JSON.stringify([{ text: 'a' }, { text: 'b' }]));
    await writeFile(join(folder, 'broken.json'), '[{ "x": ');
    const first = await (await app.request('/api/document/school')).json();
    const again = await (await app.request('/api/document/school')).json();
    expect(first.collections.notes.map((d) => d._id)).toEqual(again.collections.notes.map((d) => d._id));
    expect(first.diagnostics.map((d) => d.file)).toEqual(['broken.json', 'notes.json']);
    expect(again.diagnostics.map((d) => d.file)).toEqual(['broken.json']);
    expect(await readFile(join(folder, 'broken.json'), 'utf8')).toBe('[{ "x": ');
    await rm(join(folder, 'broken.json'));
    await rm(join(folder, 'notes.json'));
  });

  it('GET status tells whether the file changed since a version', async () => {
    const { version } = await (await app.request('/api/relational/school')).json();
    expect(await (await app.request(`/api/relational/school/status?version=${version}`)).json()).toEqual({
      version,
      changed: false,
    });
    expect((await (await app.request('/api/relational/school/status?version=1')).json()).changed).toBe(true);
    expect((await (await app.request('/api/document/school/status')).json()).changed).toBe(true);
    expect((await app.request('/api/relational/nope/status')).status).toBe(404);
  });

  it('POST reset puts a sample back the way it shipped', async () => {
    await query('school', 'DELETE FROM enrollments');
    const count = async () =>
      (await (await app.request('/api/relational/school')).json()).tables.find(
        (t) => t.name === 'enrollments',
      ).rows.length;
    expect(await count()).toBe(0);
    const res = await post('/api/databases/school/reset', '');
    expect(res.status).toBe(200);
    expect((await res.json()).reset).toBe('school');
    expect(await count()).toBeGreaterThan(0);
    expect((await post('/api/databases/mine/reset', '')).status).toBe(404);
  });

  it('POST, rename and DELETE manage databases (FR-STO-2); samples are marked (FR-STO-6)', async () => {
    const listed = await (await app.request('/api/databases')).json();
    expect(listed.find((d) => d.name === 'school' && d.model === 'relational').sample).toBe(true);

    const made = await post('/api/databases', JSON.stringify({ model: 'relational', name: 'scratch' }));
    expect(made.status).toBe(201);
    const { databases } = await made.json();
    expect(databases.find((d) => d.name === 'scratch')).toMatchObject({ model: 'relational' });
    expect(databases.find((d) => d.name === 'scratch').sample).toBeUndefined();
    expect((await (await app.request('/api/relational/scratch')).json()).tables).toEqual([]);
    expect(
      (await post('/api/databases', JSON.stringify({ model: 'relational', name: 'scratch' }))).status,
    ).toBe(409);
    expect((await post('/api/databases', JSON.stringify({ model: 'graph', name: 'x' }))).status).toBe(400);
    expect((await post('/api/databases', JSON.stringify({ model: 'document', name: '../up' }))).status).toBe(
      400,
    );

    // An open transaction goes with the database it was on.
    await query('scratch', 'CREATE TABLE t (id INTEGER PRIMARY KEY)');
    await query('scratch', 'BEGIN; INSERT INTO t (id) VALUES (1)');
    const renamed = await post(
      '/api/databases/relational/scratch/rename',
      JSON.stringify({ to: 'scratch2' }),
    );
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).databases.map((d) => d.name)).toContain('scratch2');
    expect((await app.request('/api/relational/scratch')).status).toBe(404);
    const after = await (await app.request('/api/relational/scratch2')).json();
    expect(after.tables[0].rows).toEqual([]); // the uncommitted insert didn't come along
    expect(after.transaction ?? null).toBe(null);

    const gone = await app.request('/api/databases/relational/scratch2', { method: 'DELETE' });
    expect(gone.status).toBe(200);
    expect((await gone.json()).databases.map((d) => d.name)).not.toContain('scratch2');
    expect((await app.request('/api/databases/relational/scratch2', { method: 'DELETE' })).status).toBe(404);
  });

  it('GET /api/openapi.json describes every route', async () => {
    const doc = await (await app.request('/api/openapi.json')).json();
    expect(doc.openapi).toBe('3.1.0');
    const described = Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`),
    );
    // Routes from the app itself, with :param written as {param}; the model pattern expands to both models.
    const routes = app.routes
      .filter((r) => r.path.startsWith('/api/') && r.method !== 'ALL')
      .flatMap((r) => {
        const path = r.path.replace(/:(\w+)(\{[^}]*\})?/g, (_, p) => `{${p}}`);
        return path.includes('{model}')
          ? ['relational', 'document'].map((m) => `${r.method} ${path.replace('{model}', m)}`)
          : [`${r.method} ${path}`];
      });
    expect(described.sort()).toEqual([...new Set(routes)].sort());
  });
});
