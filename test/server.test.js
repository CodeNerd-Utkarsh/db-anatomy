import { cp, mkdtemp, rm } from 'node:fs/promises';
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
const query = (name, sql) =>
  app.request(`/api/relational/${name}/query`, {
    method: 'POST',
    body: JSON.stringify({ sql }),
    headers: { 'Content-Type': 'application/json' },
  });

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
});
