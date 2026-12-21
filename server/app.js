// The Hono app: routes only, no networking.
// Keeping it separate from index.js lets tests call it with app.request() and a temporary data folder.
import { join } from 'node:path';
import { Hono } from 'hono';
import { DocError, QuerySyntaxError } from '../engine/document/errors.js';
import { createDocSession, docTransactionOf, runDocuments } from '../engine/document/session.js';
import { shapeOf } from '../engine/document/shape.js';
import { ENGINES } from '../engine/index.js';
import { SqlError, SqlSyntaxError } from '../engine/relational/errors.js';
import { execute } from '../engine/relational/execute.js';
import { loadWorkbook } from '../engine/relational/loader.js';
import { indexTree, listIndexes } from '../engine/index-view.js';
import { parse } from '../engine/relational/parser.js';
import { createSession, runSql, transactionOf } from '../engine/relational/transaction.js';
import { runScenario, scenarioList } from '../engine/compare.js';
import { runLessonStep, stateAfter } from '../engine/lessons.js';
import { DEFAULT_LESSONS_DIR, listLessons, readLesson } from './lessons.js';
import { openapi } from './openapi.js';
import { browse } from './storage/browse.js';
import { createStore } from './storage/files.js';
import { StorageError } from './storage/paths.js';

export const DEFAULT_DATA_DIR = join(import.meta.dirname, '..', 'data');

/**
 * Build the app over one data folder.
 * @param {{ dataDir?: string, lessonsDir?: string }} [options]
 */
export function createApp({ dataDir = DEFAULT_DATA_DIR, lessonsDir = DEFAULT_LESSONS_DIR } = {}) {
  const store = createStore(dataDir);
  const app = new Hono();
  // FR-TXN-1: one session per workbook, holding its open transaction (if any) between requests.
  // Kept in memory only: restarting the server rolls open transactions back.
  /** @type {Map<string, import('../engine/relational/transaction.js').Session>} */
  const sessions = new Map();
  /** @type {Map<string, import('../engine/document/session.js').DocSession>} */
  const docSessions = new Map();
  const docSessionOf = (/** @type {string} */ name) => {
    const key = name.toLowerCase();
    if (!docSessions.has(key)) docSessions.set(key, createDocSession());
    return /** @type {import('../engine/document/session.js').DocSession} */ (docSessions.get(key));
  };
  const sessionOf = (/** @type {string} */ name) => {
    const key = name.toLowerCase();
    if (!sessions.has(key)) sessions.set(key, createSession());
    return /** @type {import('../engine/relational/transaction.js').Session} */ (sessions.get(key));
  };

  // Every API route lives under /api, so the Vite dev server can proxy just that prefix.
  const api = new Hono();

  // The API can list folders and open files on this computer, so only this computer's pages
  // may use it: a request must name a loopback host (this stops DNS-rebinding pages), and a
  // POST, PUT or DELETE must send JSON (a plain cross-site form can't, and a script on another
  // site has to ask first, which fails: there are no CORS headers).
  api.use('*', async (c, next) => {
    const host = (c.req.header('host') ?? new URL(c.req.url).host).replace(/:\d+$/, '').toLowerCase();
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host))
      return c.json(
        { error: { kind: 'request', message: `Requests must come to localhost, not ${host}` } },
        403,
      );
    const writes = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
    const json = (c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json');
    if (writes && c.req.method !== 'DELETE' && !json)
      return c.json({ error: { kind: 'request', message: 'Send the body as application/json' } }, 415);
    return next();
  });

  api.get('/health', (c) => c.json({ ok: true, name: 'db-anatomy', engines: ENGINES }));

  // FR-STO-1: every database on disk.
  api.get('/databases', async (c) => c.json(await store.list()));

  // Load a workbook: tables, indexes, and any problems found in the file (FR-STO-3).
  // While a transaction is open, its working copy is shown (uncommitted changes included).
  api.get('/relational/:name', async (c) => {
    const name = c.req.param('name');
    const { db: raw, version } = await store.loadRelational(name);
    const { db, diagnostics } = loadWorkbook(raw);
    const session = sessionOf(name);
    const shown = session.txn ? { ...session.txn.working, name: db.name } : db;
    return c.json({ ...shown, diagnostics, version, transaction: transactionOf(session) });
  });

  // Run SQL against a workbook. Statements run in order. Outside a transaction, if any changed
  // data the workbook is saved, and on an error nothing is (statements before it are lost too).
  // Inside BEGIN … COMMIT, writes stay in the session until COMMIT (FR-TXN-1).
  // With "trace": true each SELECT also returns its step-by-step trace (spec §6).
  api.post('/relational/:name/query', async (c) => {
    const { sql, options } = await queryBody(c);
    const name = c.req.param('name');
    const { db: raw } = await store.loadRelational(name);
    const { db } = loadWorkbook(raw);
    try {
      const { results, save, transaction } = runSql(db, sessionOf(name), sql, options);
      const version = save ? await store.saveRelational(save) : undefined;
      return c.json({ results, version, transaction });
    } catch (error) {
      // A transaction committed earlier in the same run still counts.
      if (error.save) error.version = await store.saveRelational(error.save);
      throw error;
    }
  });

  // The plan of each statement, without running anything (FR-REL-8). "SELECT …" and "EXPLAIN SELECT …" both work.
  api.post('/relational/:name/explain', async (c) => {
    const { sql, options } = await queryBody(c);
    const { db: raw } = await store.loadRelational(c.req.param('name'));
    const { db } = loadWorkbook(raw);
    const results = parse(sql).map((stmt) => {
      const statement = stmt.type === 'explain' ? stmt.statement : stmt;
      if (!['select', 'insert', 'update', 'delete'].includes(statement.type)) {
        throw new SqlError('Only SELECT, INSERT, UPDATE and DELETE have a plan', {
          code: 'unsupported',
          pos: stmt.pos,
        });
      }
      return execute(
        db,
        { type: 'explain', statement: /** @type {any} */ (statement), pos: stmt.pos },
        options,
      );
    });
    return c.json({ results });
  });

  // Load a document database: its collections, _meta.json, and any problems found in the files.
  // Documents without an _id get one, and the folder is saved right away so those ids stay put.
  api.get('/document/:name', async (c) => {
    const { db, diagnostics, generatedIds } = await store.loadDocument(c.req.param('name'));
    let { version } = await store.status('document', db.name);
    if (generatedIds > 0) version = await store.saveDocument(db);
    // While a transaction is open, its working copy is shown (FR-TXN-3).
    const session = docSessionOf(db.name);
    const shown = session.txn ? { ...session.txn.working, name: db.name } : db;
    return c.json({ ...shown, diagnostics, version, transaction: docTransactionOf(session) });
  });

  // Run a document query. Unlike SQL, a failing multi-document write keeps the documents it already
  // changed (MongoDB has no statement-level rollback), so those are saved before the error is
  // returned, unless a transaction is open (FR-TXN-3): then nothing is saved until it commits.
  api.post('/document/:name/query', async (c) => {
    const { query, trace, index } = await documentBody(c);
    const name = c.req.param('name');
    const { db } = await store.loadDocument(name);
    try {
      const { results, save, transaction } = runDocuments(db, docSessionOf(name), query, { trace, index });
      const version = save ? await store.saveDocument(save) : undefined;
      return c.json({ results, version, transaction });
    } catch (error) {
      if (error.save) error.version = await store.saveDocument(error.save);
      throw error;
    }
  });

  // FR-DOC-7: the inferred shape of every collection: field paths, their types, and how common they are.
  api.get('/document/:name/shape', async (c) => {
    const { db } = await store.loadDocument(c.req.param('name'));
    return c.json({
      collections: Object.fromEntries(
        Object.entries(db.collections).map(([name, docs]) => [name, shapeOf(docs)]),
      ),
    });
  });

  // FR-VIS-5: a database's indexes, and one index's B+ tree (node ids match a seek's path).
  const loadAny = async (model, name) =>
    model === 'relational'
      ? loadWorkbook((await store.loadRelational(name)).db).db
      : (await store.loadDocument(name)).db;

  api.get('/:model{relational|document}/:name/indexes', async (c) => {
    const model = /** @type {'relational' | 'document'} */ (c.req.param('model'));
    return c.json({ indexes: listIndexes(model, await loadAny(model, c.req.param('name'))) });
  });

  api.get('/:model{relational|document}/:name/indexes/:source/:index', async (c) => {
    const model = /** @type {'relational' | 'document'} */ (c.req.param('model'));
    const { source, index } = c.req.param();
    const found = indexTree(model, await loadAny(model, c.req.param('name')), source, index);
    if (!found) return c.json({ error: { kind: 'request', message: `No index ${index} on ${source}` } }, 404);
    return c.json(found);
  });

  // FR-STO-6: has the file changed since the version the client last saw? (e.g. edited in Excel)
  api.get('/:model{relational|document}/:name/status', async (c) => {
    const known = Number(c.req.query('version'));
    const model = /** @type {'relational' | 'document'} */ (c.req.param('model'));
    return c.json(await store.status(model, c.req.param('name'), Number.isFinite(known) ? known : undefined));
  });

  // FR-LRN: lessons. Steps run in a sandbox (a fresh copy of the lesson's sample, with the
  // steps before replayed), so nothing is saved and every check is reproducible.
  api.get('/lessons', async (c) => c.json(await listLessons(lessonsDir)));
  api.get('/lessons/:id', async (c) => c.json(await readLesson(lessonsDir, c.req.param('id'))));
  api.post('/lessons/:id/steps/:n/run', async (c) => {
    const lesson = await readLesson(lessonsDir, c.req.param('id'));
    const n = Number(c.req.param('n')) - 1; // steps are numbered from 1 in the URL
    if (!Number.isInteger(n) || n < 0 || n >= lesson.steps.length)
      throw new StorageError(`Lesson ${lesson.id} has no step ${c.req.param('n')}`, 'not-found');
    const body = /** @type {any} */ (await c.req.json().catch(() => ({})));
    const query = typeof body?.query === 'string' && body.query.trim() ? body.query : undefined;
    return c.json(runLessonStep(lesson, n, query));
  });

  // The Index tab inside a lesson: indexes as they are after step n, in the sandbox.
  const lessonAt = async (c) => {
    const lesson = await readLesson(lessonsDir, c.req.param('id'));
    const n = Number(c.req.param('n')) - 1;
    if (!Number.isInteger(n) || n < 0 || n >= lesson.steps.length)
      throw new StorageError(`Lesson ${lesson.id} has no step ${c.req.param('n')}`, 'not-found');
    return stateAfter(lesson, n);
  };
  api.get('/lessons/:id/steps/:n/indexes', async (c) => {
    const { model, db } = await lessonAt(c);
    return c.json({ indexes: listIndexes(model, db) });
  });
  api.get('/lessons/:id/steps/:n/indexes/:source/:index', async (c) => {
    const { model, db } = await lessonAt(c);
    const found = indexTree(model, db, c.req.param('source'), c.req.param('index'));
    if (!found)
      throw new StorageError(`No index ${c.req.param('index')} on ${c.req.param('source')}`, 'not-found');
    return c.json(found);
  });

  // FR-CMP-2: compare mode. A scenario runs both ways on fresh copies of the library sample:
  // nothing is saved, so it is a GET.
  api.get('/compare', (c) => c.json(scenarioList()));
  api.get('/compare/:id', (c) => {
    const outcome = runScenario(c.req.param('id'));
    if (!outcome) throw new StorageError(`No compare scenario named ${c.req.param('id')}`, 'not-found');
    return c.json(outcome);
  });

  // FR-STO-7: the Open file dialog browses folders here (names only), then opens a path.
  api.get('/files', async (c) => c.json(await browse(c.req.query('path') || undefined)));

  api.post('/opened', async (c) => {
    const body = await c.req.json().catch(() => {
      throw new BadRequest('The request body must be JSON, like {"path": "/Users/me/sales.xlsx"}');
    });
    const opened = await store.open(/** @type {any} */ (body)?.path);
    return c.json({ opened, databases: await store.list() });
  });

  api.delete('/opened/:model{relational|document}/:name', async (c) => {
    const model = /** @type {'relational' | 'document'} */ (c.req.param('model'));
    const closed = await store.close(model, c.req.param('name'));
    return c.json({ closed, databases: await store.list() });
  });

  // FR-STO-2: create, rename and delete a database. An open transaction on it goes with it.
  const forget = (/** @type {string} */ name) => {
    sessions.delete(name.toLowerCase());
    docSessions.delete(name.toLowerCase());
  };
  const MODELS = ['relational', 'document'];
  const modelOf = (/** @type {unknown} */ m) => {
    if (!MODELS.includes(/** @type {string} */ (m)))
      throw new StorageError('"model" must be relational or document', 'invalid-name');
    return /** @type {'relational' | 'document'} */ (m);
  };
  api.post('/databases', async (c) => {
    const body = /** @type {any} */ (await c.req.json().catch(() => ({})));
    const model = modelOf(body?.model);
    await store.create(model, body?.name);
    return c.json({ created: { model, name: body.name }, databases: await store.list() }, 201);
  });
  api.post('/databases/:model{relational|document}/:name/rename', async (c) => {
    const body = /** @type {any} */ (await c.req.json().catch(() => ({})));
    const model = modelOf(c.req.param('model'));
    const from = c.req.param('name');
    await store.rename(model, from, body?.to);
    forget(from);
    return c.json({ renamed: { model, from, to: body.to }, databases: await store.list() });
  });
  api.delete('/databases/:model{relational|document}/:name', async (c) => {
    const model = modelOf(c.req.param('model'));
    const name = c.req.param('name');
    await store.remove(model, name);
    forget(name);
    return c.json({ deleted: { model, name }, databases: await store.list() });
  });

  // FR-STO-5: put a bundled sample back the way it shipped (both its workbook and its JSON folder).
  api.post('/databases/:name/reset', async (c) => {
    const name = c.req.param('name');
    await store.resetSample(name);
    forget(name);
    return c.json({ reset: name, databases: await store.list() });
  });

  // FR-API-4: this API, described for tools and people.
  api.get('/openapi.json', (c) => c.json(openapi));

  // Turn known errors into JSON the UI can show (message, position, hint, constraint…).
  api.onError((error, c) => {
    if (error instanceof SqlSyntaxError || error instanceof QuerySyntaxError) {
      const { reason, line, col, offset, hint, transaction, version } = /** @type {any} */ (error);
      return c.json(
        { error: { kind: 'syntax', message: reason, line, col, offset, hint }, transaction, version },
        400,
      );
    }
    if (error instanceof SqlError) {
      const { message, code, pos, table, column, row, constraint, hint, transaction, version } =
        /** @type {any} */ (error);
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
          transaction,
          version,
        },
        400,
      );
    }
    if (error instanceof DocError) {
      const { message, code, pos, hint, collection, completed, results, version, transaction } =
        /** @type {any} */ (error);
      return c.json(
        {
          error: {
            kind: 'document',
            message,
            code,
            line: pos?.line,
            col: pos?.col,
            offset: pos?.offset,
            hint,
            collection,
            completed,
          },
          results,
          version,
          transaction,
        },
        400,
      );
    }
    if (error instanceof StorageError) {
      return c.json(
        { error: { kind: 'storage', message: error.message, code: error.code } },
        error.code === 'not-found' ? 404 : error.code === 'exists' ? 409 : 400,
      );
    }
    if (error instanceof BadRequest)
      return c.json({ error: { kind: 'request', message: error.message } }, 400);
    console.error(error);
    return c.json({ error: { kind: 'internal', message: 'Something went wrong on the server' } }, 500);
  });

  app.route('/api', api);
  return app;
}

/** A request the client got wrong (missing SQL, bad JSON…): answered with 400 and the message. */
class BadRequest extends Error {}

const JOIN_CHOICES = ['auto', 'nested', 'hash'];

/**
 * Read and check the body of a document query request: { query, trace, index }.
 * @param {import('hono').Context} c
 */
async function documentBody(c) {
  let body;
  try {
    body = await c.req.json();
  } catch {
    throw new BadRequest('The request body must be JSON, like {"query": "db.books.find({})"}');
  }
  const { query, trace = false, index = true } = body ?? {};
  if (typeof query !== 'string' || query.trim() === '') throw new BadRequest('Write a query first');
  if (typeof trace !== 'boolean') throw new BadRequest('"trace" must be true or false');
  if (typeof index !== 'boolean') throw new BadRequest('"index" must be true or false');
  return { query, trace, index };
}

/**
 * Read and check the body of a query or explain request.
 * @param {import('hono').Context} c
 * @returns {Promise<{ sql: string, options: import('../engine/relational/execute.js').Options }>}
 */
async function queryBody(c) {
  let body;
  try {
    body = await c.req.json();
  } catch {
    throw new BadRequest('The request body must be JSON, like {"sql": "SELECT 1"}');
  }
  const { sql, trace = false, join = 'auto', index = true } = body ?? {};
  if (typeof sql !== 'string' || sql.trim() === '') throw new BadRequest('Write a query first');
  if (typeof trace !== 'boolean') throw new BadRequest('"trace" must be true or false');
  if (!JOIN_CHOICES.includes(join)) throw new BadRequest(`"join" must be one of ${JOIN_CHOICES.join(', ')}`);
  if (typeof index !== 'boolean') throw new BadRequest('"index" must be true or false');
  return { sql, options: { trace, join, index } };
}
