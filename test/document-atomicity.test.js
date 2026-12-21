// Document atomicity and the simulated session (issue #31, FR-TXN-3).
import { describe, expect, it } from 'vitest';
import { parse } from '../engine/document/parser.js';
import { createDocSession, runDocuments } from '../engine/document/session.js';
import { DEMOS } from '../samples/demos.js';
import { SAMPLES } from '../samples/index.js';

const library = () => ({ ...SAMPLES.library().document, name: 'library' });

/** Run and catch: the result, or the error. @returns {any} */
function attempt(db, session, text) {
  try {
    return { ok: true, ...runDocuments(db, session, text) };
  } catch (error) {
    return { ok: false, error };
  }
}

describe('the scripted demo is reproducible', () => {
  for (const demo of DEMOS.filter((d) => d.model === 'document')) {
    it(demo.title, () => {
      // As the server does it: every step loads the database from disk and saves what it returns.
      let disk = SAMPLES[demo.database]().document;
      const session = createDocSession();
      const load = () => ({ ...structuredClone(disk), name: demo.database });
      for (const step of demo.steps) {
        if ('check' in step) {
          const { results } = runDocuments(load(), session, step.check);
          const r = results[0];
          expect(r.documents?.[0] ?? r.document ?? r.count, step.say).toEqual(step.result);
          continue;
        }
        const outcome = attempt(load(), session, step.query);
        if (step.expect.ok) expect(outcome.ok, `${step.query}: ${outcome.error?.message}`).toBe(true);
        if (step.expect.error) {
          expect(outcome.ok, step.query).toBe(false);
          expect(outcome.error.message).toMatch(new RegExp(step.expect.error, 'i'));
        }
        if (step.expect.kept !== undefined) expect(outcome.error.completed).toHaveLength(step.expect.kept);
        const save = outcome.ok ? outcome.save : outcome.error.save;
        if (save) disk = save;
      }
      expect(session.txn).toBeNull();
    });
  }
});

describe('runDocuments', () => {
  it('parses session methods', () => {
    expect(parse('session.startTransaction(); session.commitTransaction()').map((o) => o.op)).toEqual([
      'startTransaction',
      'commitTransaction',
    ]);
    expect(() => parse('session.begin()')).toThrow(/Unknown session method begin/);
    expect(() => parse('session.startTransaction({})')).toThrow(
      expect.objectContaining({ hint: 'startTransaction() takes no arguments here' }),
    );
  });

  it('writes inside a transaction wait for commit, across runs; reads see them', () => {
    const disk = library();
    const session = createDocSession();
    runDocuments(disk, session, 'session.startTransaction()');
    const r = runDocuments(library(), session, 'db.loans.deleteMany({}); db.loans.countDocuments({})');
    expect(r.save).toBeNull();
    expect(r.results[1].count).toBe(0);
    expect(disk.collections.loans.length).toBeGreaterThan(0);
    const done = runDocuments(library(), session, 'session.commitTransaction()');
    expect(done.save.collections.loans).toEqual([]);
    expect(done.transaction.status).toBe('committed');
    expect(
      done.transaction.undo.every((/** @type {any} */ u) => u.kind === 'delete' && u.collection === 'loans'),
    ).toBe(true);
  });

  it('outside a transaction, the documents before an error are saved (as in MongoDB)', () => {
    const db = library();
    const out = attempt(
      db,
      createDocSession(),
      'db.books.updateMany({ _id: { $lte: 3 } }, { $set: { isbn: "X" } })',
    );
    expect(out.ok).toBe(false);
    expect(out.error.save).toBe(db);
    expect(out.error.completed).toHaveLength(1);
  });

  it('inside a transaction, an error saves nothing and keeps nothing', () => {
    const session = createDocSession();
    runDocuments(library(), session, 'session.startTransaction()');
    const out = attempt(
      library(),
      session,
      'db.books.updateMany({ _id: { $lte: 3 } }, { $set: { isbn: "X" } })',
    );
    expect(out.error.save).toBeNull();
    expect(out.error.completed).toEqual([]);
    expect(out.error.transaction.status).toBe('aborted');
    expect(out.error.transaction.timeline.at(-1).message).toMatch(
      /1 document had already changed, but the abort drops them too/,
    );
    expect(attempt(library(), session, 'db.books.find({})').error.message).toMatch(/aborted/);
  });

  it('start twice, or commit/abort without a transaction, is an error', () => {
    const session = createDocSession();
    runDocuments(library(), session, 'session.startTransaction()');
    expect(attempt(library(), session, 'session.startTransaction()').error.message).toMatch(
      /already in progress/,
    );
    expect(attempt(library(), createDocSession(), 'session.commitTransaction()').error.message).toMatch(
      /no transaction/,
    );
    expect(attempt(library(), createDocSession(), 'session.abortTransaction()').error.message).toMatch(
      /no transaction/,
    );
  });
});
