// The Hono app: routes only, no networking.
// Keeping it separate from index.js lets tests call it with app.request() and a temporary data folder.
import { join } from 'node:path';
import { Hono } from 'hono';
import { ENGINES } from '../engine/index.js';
import { SqlError, SqlSyntaxError } from '../engine/relational/errors.js';
import { run } from '../engine/relational/execute.js';
import { loadWorkbook } from '../engine/relational/loader.js';
import { createStore } from './storage/files.js';
import { StorageError } from './storage/paths.js';

export const DEFAULT_DATA_DIR = join(import.meta.dirname, '..', 'data');

/**
 * Build the app over one data folder.
 * @param {{ dataDir?: string }} [options]
 */
export function createApp({ dataDir = DEFAULT_DATA_DIR } = {}) {
  const store = createStore(dataDir);
  const app = new Hono();

  // Every API route lives under /api, so the Vite dev server can proxy just that prefix.
  const api = new Hono();

  api.get('/health', (c) => c.json({ ok: true, name: 'db-anatomy', engines: ENGINES }));

  // FR-STO-1: every database on disk.
  api.get('/databases', async (c) => c.json(await store.list()));

  // Load a workbook: tables, indexes, and any problems found in the file (FR-STO-3).
  api.get('/relational/:name', async (c) => {
    const { db: raw, version } = await store.loadRelational(c.req.param('name'));
    const { db, diagnostics } = loadWorkbook(raw);
    return c.json({ ...db, diagnostics, version });
  });

  // Run SQL against a workbook. Statements run in order; if any changed data, the workbook is saved.
  // On an error, nothing is saved: statements before it are lost too (transactions come in M4).
  api.post('/relational/:name/query', async (c) => {
    const { sql } = /** @type {{ sql?: unknown }} */ (await c.req.json());
    if (typeof sql !== 'string' || sql.trim() === '')
      return c.json({ error: { message: 'Write a query first' } }, 400);
    const { db: raw } = await store.loadRelational(c.req.param('name'));
    const { db } = loadWorkbook(raw);
    const results = run(db, sql);
    let version;
    if (results.some((r) => r.changed)) version = await store.saveRelational(db);
    return c.json({ results, version });
  });

  // Turn known errors into JSON the UI can show (message, position, hint, constraint…).
  api.onError((error, c) => {
    if (error instanceof SqlSyntaxError) {
      const { reason, line, col, offset, hint } = error;
      return c.json({ error: { kind: 'syntax', message: reason, line, col, offset, hint } }, 400);
    }
    if (error instanceof SqlError) {
      const { message, code, pos, table, column, row, constraint, hint } = /** @type {any} */ (error);
      return c.json(
        {
          error: {
            kind: 'sql',
            message,
            code,
            line: pos?.line,
            col: pos?.col,
            offset: pos?.offset,
            table,
            column,
            row,
            constraint,
            hint,
          },
        },
        400,
      );
    }
    if (error instanceof StorageError) {
      return c.json(
        { error: { kind: 'storage', message: error.message, code: error.code } },
        error.code === 'not-found' ? 404 : 400,
      );
    }
    console.error(error);
    return c.json({ error: { kind: 'internal', message: 'Something went wrong on the server' } }, 500);
  });

  app.route('/api', api);
  return app;
}
