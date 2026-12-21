// Guided lessons (FR-LRN-1): run a lesson step in a sandbox and check its expected outcome.
//
// A step runs on a fresh copy of the lesson's bundled sample. The steps before it are replayed
// first (their prefilled queries), so step 4 sees what steps 1–3 built, and every run is
// reproducible. Nothing is saved.
//
// An expected outcome lists facts that must all hold for the last statement of the run:
//   ok: true                   it ran without an error
//   error: "regex"             it failed, with a message matching this
//   constraint: "FOREIGN KEY"  …failing on this constraint
//   rows / documents / count   how many rows or documents came back, or the count
//   firstRow: [...]            the first result row, exactly
//   firstDocument: {...}       fields the first document must have (others may be there too)
//   indexUsed: "name" | true | false
//   examinedAtMost: n          rows or documents examined
//   message: "regex"           the result message (e.g. "Updated 3 rows")
//   transaction: "active" | "aborted" | "committed" | "rolled back"

import { createDocSession, runDocuments } from './document/session.js';
import { createSession, runSql } from './relational/transaction.js';
import { SAMPLES } from '../samples/index.js';

/**
 * @typedef {{ ok?: true, error?: string, constraint?: string, rows?: number, documents?: number,
 *             count?: number, firstRow?: unknown[], firstDocument?: Record<string, unknown>,
 *             indexUsed?: string | boolean, examinedAtMost?: number, message?: string,
 *             transaction?: string }} Expect
 * @typedef {{ title: string, text: string, query: string, expect?: Expect, model?: 'relational' | 'document' }} LessonStep
 *   model: run this step on the other engine (the lesson's model is the default)
 * @typedef {{ id: string, title: string, summary: string, model: 'relational' | 'document',
 *             database: string, steps: LessonStep[] }} Lesson
 * @typedef {{ results?: any[], error?: { message: string, constraint?: string, hint?: string,
 *             line?: number, col?: number }, transaction?: any }} Outcome
 * @typedef {{ fact: string, want: string, got: string, pass: boolean }} CheckLine
 */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);
/** "1 row", "5 rows", "1 document" */
const count = (n, plural) => `${n} ${n === 1 ? plural.slice(0, -1) : plural}`;

/**
 * Check an outcome against what the step expects. Every expected fact gets a line, so the UI
 * can show what passed and what didn't.
 * @param {Expect | undefined} expect
 * @param {Outcome} outcome
 * @returns {{ pass: boolean, lines: CheckLine[] }}
 */
export function checkOutcome(expect, outcome) {
  if (!expect) return { pass: true, lines: [] };
  const last = outcome.results?.at(-1);
  const error = outcome.error;
  /** @type {CheckLine[]} */
  const lines = [];
  const line = (fact, want, got, pass) => lines.push({ fact, want, got, pass });

  if (expect.ok) line('runs', 'no error', error ? `error: ${error.message}` : 'no error', !error);
  if (expect.error !== undefined) {
    const matches = Boolean(error) && new RegExp(expect.error, 'i').test(error.message);
    line(
      'error',
      `an error matching /${expect.error}/`,
      error ? error.message : 'it ran without an error',
      matches,
    );
  }
  if (expect.constraint !== undefined)
    line(
      'constraint',
      expect.constraint,
      error?.constraint ?? 'none',
      error?.constraint === expect.constraint,
    );
  for (const key of /** @type {const} */ (['rows', 'documents'])) {
    if (expect[key] === undefined) continue;
    const n = last?.[key]?.length;
    line(key, count(expect[key], key), n === undefined ? `no ${key}` : count(n, key), n === expect[key]);
  }
  if (expect.count !== undefined)
    line(
      'count',
      String(expect.count),
      last?.count === undefined ? 'no count' : String(last.count),
      last?.count === expect.count,
    );
  if (expect.firstRow !== undefined) {
    const row = last?.rows?.[0];
    line('first row', shown(expect.firstRow), row ? shown(row) : 'no rows', same(row, expect.firstRow));
  }
  if (expect.firstDocument !== undefined) {
    const doc = last?.documents?.[0];
    const fits = Boolean(doc) && Object.entries(expect.firstDocument).every(([k, v]) => same(doc[k], v));
    line('first document', shown(expect.firstDocument), doc ? shown(doc) : 'no documents', fits);
  }
  if (expect.indexUsed !== undefined) {
    const used = last?.stats?.indexUsed ?? null;
    const want = expect.indexUsed;
    const pass = want === true ? used !== null : want === false ? used === null : used === want;
    line(
      'index',
      want === true ? 'an index' : want === false ? 'no index (a scan)' : `index ${want}`,
      used ? `index ${used}` : 'no index',
      pass,
    );
  }
  if (expect.examinedAtMost !== undefined) {
    const n = last?.stats?.examined;
    line(
      'examined',
      `at most ${expect.examinedAtMost}`,
      n === undefined ? 'unknown' : String(n),
      n !== undefined && n <= expect.examinedAtMost,
    );
  }
  if (expect.message !== undefined) {
    const text = last?.message ?? '';
    line('message', `/${expect.message}/`, text || 'no message', new RegExp(expect.message, 'i').test(text));
  }
  if (expect.transaction !== undefined) {
    const status = outcome.transaction?.status ?? 'none';
    line('transaction', expect.transaction, status, status === expect.transaction);
  }
  return { pass: lines.every((l) => l.pass), lines };
}

/** An error as the UI shows it. */
const errorOf = (e) => ({
  message: e.reason ?? e.message,
  constraint: e.constraint,
  hint: e.hint,
  line: e.line ?? e.pos?.line,
  col: e.col ?? e.pos?.col,
});

/** The engine a step runs on: its own `model`, or the lesson's. */
export const modelOf = (lesson, step) => step?.model ?? lesson.model;

/**
 * A sandbox for one lesson: fresh copies of its sample, both ways, each with a session (a step
 * may switch engine, as "Relational vs document" does). `once` runs text the way the server
 * would (saving what a run commits); `current` is the data as the next query sees it (inside an
 * open transaction, its working copy).
 * @param {Lesson} lesson
 */
function sandbox(lesson) {
  const build = SAMPLES[lesson.database];
  if (!build) throw new Error(`Lesson ${lesson.id} uses an unknown sample: ${lesson.database}`);
  const sample = build();
  /** @type {Record<'relational' | 'document', { db: any, session: any }>} */
  const engines = {
    relational: { db: sample.relational, session: createSession() },
    document: { db: { ...sample.document, name: lesson.database }, session: createDocSession() },
  };
  return {
    once(text, /** @type {'relational' | 'document'} */ model) {
      const e = engines[model];
      try {
        const { results, save, transaction } =
          model === 'relational'
            ? runSql(e.db, e.session, text, { trace: true })
            : runDocuments(e.db, e.session, text, { trace: true });
        if (save) e.db = save;
        return { results, transaction };
      } catch (error) {
        if (error.save) e.db = error.save;
        throw error;
      }
    },
    current: (/** @type {'relational' | 'document'} */ model) =>
      engines[model].session.txn?.working ?? engines[model].db,
  };
}

/** Replay steps [0, end) of a lesson. Some are meant to fail (that's their lesson): carry on. */
function replay(box, lesson, end) {
  for (const step of lesson.steps.slice(0, end)) {
    try {
      box.once(step.query, modelOf(lesson, step));
    } catch {
      // expected by the lesson, or the learner will see it at that step
    }
  }
}

/**
 * The data after step `n` (0-based) ran with its own query, on that step's engine: for the Index tab.
 * @param {Lesson} lesson
 * @param {number} n
 */
export function stateAfter(lesson, n) {
  const box = sandbox(lesson);
  replay(box, lesson, n + 1);
  const model = modelOf(lesson, lesson.steps[n]);
  return { model, db: box.current(model) };
}

/**
 * Run step `n` (0-based) of a lesson with `query` (the step's own, or the learner's edit).
 * @param {Lesson} lesson
 * @param {number} n
 * @param {string} [query]
 * @returns {Outcome & { check: ReturnType<typeof checkOutcome> }}
 */
export function runLessonStep(lesson, n, query = lesson.steps[n]?.query) {
  const box = sandbox(lesson);
  replay(box, lesson, n);
  /** @type {Outcome} */
  let outcome;
  try {
    outcome = box.once(query, modelOf(lesson, lesson.steps[n]));
  } catch (error) {
    outcome = { error: errorOf(error), transaction: error.transaction ?? null, results: error.results };
  }
  return { ...outcome, check: checkOutcome(lesson.steps[n]?.expect, outcome) };
}
