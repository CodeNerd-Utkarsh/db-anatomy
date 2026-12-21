// Relational transactions (issue #30): FR-TXN-1, FR-TXN-2, FR-TXN-4.
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession, runSql } from '../engine/relational/transaction.js';
import { SAMPLES } from '../samples/index.js';
import { createApp } from '../server/app.js';
import { sampleDir } from './fixtures.js';

const fresh = () => SAMPLES.library().relational;
const pagesOf = (db, id) => db.tables.find((t) => t.name === 'books').rows.find((r) => r.id === id).pages;

describe('runSql (engine)', () => {
  it('autocommit: a write outside a transaction is saved at once', () => {
    const db = fresh();
    const { save, transaction } = runSql(db, createSession(), 'UPDATE books SET pages = 1 WHERE id = 1');
    expect(save).toBe(db);
    expect(transaction).toBeNull();
  });

  it('BEGIN keeps writes in the working copy, across runs, until COMMIT', () => {
    const disk = fresh();
    const before = pagesOf(disk, 1);
    const session = createSession();
    expect(runSql(disk, session, 'BEGIN').transaction.status).toBe('active');

    const second = runSql(
      fresh(),
      session,
      'UPDATE books SET pages = pages + 100 WHERE id = 1; SELECT pages FROM books WHERE id = 1',
    );
    expect(second.save).toBeNull(); // nothing for the file yet
    expect(second.results[0]).toMatchObject({ inTransaction: true, changed: false });
    expect(second.results[1].rows).toEqual([[before + 100]]); // the transaction sees its own write
    expect(pagesOf(disk, 1)).toBe(before);

    const third = runSql(fresh(), session, 'COMMIT');
    expect(pagesOf(third.save, 1)).toBe(before + 100);
    expect(third.transaction.status).toBe('committed');
    expect(third.transaction.timeline.map((s) => s.kind)).toEqual(['begin', 'write', 'read', 'commit']);
    expect(session.txn).toBeNull();
  });

  it('ROLLBACK discards everything; the undo log says how each write would be reversed', () => {
    const session = createSession();
    const { transaction } = runSql(
      fresh(),
      session,
      `BEGIN;
       UPDATE books SET pages = 0 WHERE id <= 2;
       INSERT INTO authors (id, name, country, born) VALUES (900, 'New', 'NZ', 1990);
       DELETE FROM loans WHERE id = 1;
       ROLLBACK`,
    );
    expect(transaction.status).toBe('rolled back');
    expect(transaction.undo.map((/** @type {any} */ u) => `${u.kind} ${u.table}`)).toEqual([
      'update books',
      'update books',
      'insert authors',
      'delete loans',
    ]);
    expect(transaction.undo[0]).toMatchObject({ step: 2, before: { id: 1 }, after: { id: 1, pages: 0 } });
    expect(transaction.timeline.at(-1).message).toMatch(/4 changes undone, the file is untouched/);
  });

  it('a failing statement aborts the transaction; later statements are refused; COMMIT rolls back', () => {
    const session = createSession();
    runSql(fresh(), session, 'BEGIN; UPDATE books SET pages = 1 WHERE id = 1');
    expect(() => runSql(fresh(), session, "INSERT INTO books (id, title) VALUES (1, 'dup')")).toThrow(
      /must not be empty/,
    );
    expect(session.txn.aborted).toBeTruthy();

    let refused;
    try {
      runSql(fresh(), session, 'SELECT * FROM books');
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: 'aborted', transaction: { status: 'aborted' } });

    const done = runSql(fresh(), session, 'COMMIT');
    expect(done.save).toBeNull();
    expect(done.results[0].message).toMatch(/aborted, so COMMIT rolled it back/);
    expect(done.transaction.timeline.map((s) => s.kind)).toEqual([
      'begin',
      'write',
      'error',
      'refused',
      'rollback',
    ]);
  });

  it('a syntax error inside a transaction aborts it too', () => {
    const session = createSession();
    runSql(fresh(), session, 'BEGIN');
    expect(() => runSql(fresh(), session, 'UPDTE books SET pages = 1')).toThrow();
    expect(session.txn.aborted).toBeTruthy();
  });

  it('BEGIN twice is an error; COMMIT or ROLLBACK without a transaction does nothing', () => {
    const session = createSession();
    runSql(fresh(), session, 'BEGIN TRANSACTION');
    expect(() => runSql(fresh(), session, 'BEGIN')).toThrow(/already open/);
    expect(runSql(fresh(), createSession(), 'COMMIT').results[0].message).toMatch(/No transaction is open/);
    expect(runSql(fresh(), createSession(), 'ROLLBACK').save).toBeNull();
  });

  it('a commit earlier in the run survives a later error; autocommit before BEGIN does too', () => {
    const disk = fresh();
    let caught;
    try {
      runSql(
        disk,
        createSession(),
        'BEGIN; UPDATE books SET pages = 7 WHERE id = 1; COMMIT; SELECT * FROM nope',
      );
    } catch (error) {
      caught = error;
    }
    expect(pagesOf(caught.save, 1)).toBe(7);

    const db = fresh();
    const session = createSession();
    const r = runSql(
      db,
      session,
      'UPDATE books SET pages = 5 WHERE id = 2; BEGIN; UPDATE books SET pages = 6 WHERE id = 2',
    );
    expect(pagesOf(r.save, 2)).toBe(5); // the autocommitted write before BEGIN is saved…
    expect(pagesOf(session.txn.working, 2)).toBe(6); // …the one after it waits for COMMIT
    let error;
    try {
      runSql(db, session, 'SELECT * FROM nope');
    } catch (e) {
      error = e;
    }
    expect(error.save).toBeNull(); // an error in the transaction saves nothing
    let early;
    try {
      runSql(fresh(), createSession(), 'UPDATE books SET pages = 5 WHERE id = 2; BEGIN; SELECT * FROM nope');
    } catch (e) {
      early = e;
    }
    expect(pagesOf(early.save, 2)).toBe(5); // BEGIN made the write before it final
  });

  it('schema changes inside a transaction are logged and undone by ROLLBACK', () => {
    const session = createSession();
    const disk = fresh();
    runSql(disk, session, 'BEGIN; CREATE TABLE tmp (id INTEGER PRIMARY KEY)');
    expect(session.txn.undo).toEqual([
      { step: 2, kind: 'schema', sql: 'CREATE TABLE tmp (id INTEGER PRIMARY KEY)' },
    ]);
    runSql(disk, session, 'ROLLBACK');
    expect(disk.tables.some((t) => t.name === 'tmp')).toBe(false);
  });
});

describe('transactions over the API', () => {
  let dir;
  let app;
  const sql = (q) =>
    app.request('/api/relational/library/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: q }),
    });
  const file = () => readFile(join(dir, 'relational', 'library.xlsx'));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'db-anatomy-txn-'));
    await cp(await sampleDir(), dir, { recursive: true });
    app = createApp({ dataDir: dir });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('ROLLBACK leaves the workbook untouched, byte for byte', async () => {
    const original = await file();
    await sql('BEGIN');
    const update = await (await sql('UPDATE books SET pages = 1; DELETE FROM loans')).json();
    expect(update.transaction).toMatchObject({ status: 'active' });
    expect(update.version).toBeUndefined();
    expect((await file()).equals(original)).toBe(true);

    // While it is open, loading the workbook shows the working copy.
    const shown = await (await app.request('/api/relational/library')).json();
    expect(shown.transaction.status).toBe('active');
    expect(shown.tables.find((t) => t.name === 'loans').rows).toEqual([]);

    const rolled = await (await sql('ROLLBACK')).json();
    expect(rolled.transaction.status).toBe('rolled back');
    expect((await file()).equals(original)).toBe(true);
    const after = await (await app.request('/api/relational/library')).json();
    expect(after.transaction).toBeNull();
    expect(after.tables.find((t) => t.name === 'loans').rows.length).toBeGreaterThan(0);
  });

  it('COMMIT writes the file; an error response carries the aborted transaction', async () => {
    await sql('BEGIN; UPDATE books SET pages = 4242 WHERE id = 3');
    const bad = await sql('SELECT * FROM nope');
    expect(bad.status).toBe(400);
    expect((await bad.json()).transaction).toMatchObject({ status: 'aborted' });
    await sql('ROLLBACK');

    const original = await file();
    await sql('BEGIN; UPDATE books SET pages = 4242 WHERE id = 3');
    const done = await (await sql('COMMIT')).json();
    expect(done.version).toBeGreaterThan(0);
    expect((await file()).equals(original)).toBe(false);
    const books = (await (await app.request('/api/relational/library')).json()).tables.find(
      (t) => t.name === 'books',
    );
    expect(books.rows.find((r) => r.id === 3).pages).toBe(4242);
  });
});
