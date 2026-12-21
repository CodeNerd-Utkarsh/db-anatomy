// Guided lessons (issues #34, #35): FR-LRN-1, FR-LRN-2, FR-LRN-3.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkOutcome, runLessonStep, stateAfter } from '../engine/lessons.js';
import { createApp } from '../server/app.js';
import { DEFAULT_LESSONS_DIR, listLessons, readLesson } from '../server/lessons.js';
import { parseInline, parseMarkdown } from '../web/src/lessons/markdown.js';

const json = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('every bundled lesson passes its own checks', async () => {
  const lessons = await listLessons(DEFAULT_LESSONS_DIR);
  it('lessons load without problems', () => {
    expect(lessons.length).toBeGreaterThan(0);
    expect(lessons.filter((l) => l.problem)).toEqual([]);
  });
  for (const { id } of lessons) {
    it(id, async () => {
      const lesson = await readLesson(DEFAULT_LESSONS_DIR, id);
      for (const [n, step] of lesson.steps.entries()) {
        expect(step.text.trim(), `${id} step ${n + 1} has text`).not.toBe('');
        expect(step.expect, `${id} step ${n + 1} has an expected outcome`).toBeTruthy();
        const { check } = runLessonStep(lesson, n);
        const failing = check.lines
          .filter((l) => !l.pass)
          .map((l) => `${l.fact}: want ${l.want}, got ${l.got}`);
        expect(failing, `${id} step ${n + 1}: ${step.title}`).toEqual([]);
      }
    });
  }
});

describe('checkOutcome', () => {
  const ok = {
    results: [{ rows: [[1, 'a']], stats: { examined: 3, indexUsed: 'pk' }, message: 'Updated 1 row' }],
    transaction: null,
  };
  it('passes when every fact holds, and reports each', () => {
    const { pass, lines } = checkOutcome(
      { ok: true, rows: 1, firstRow: [1, 'a'], indexUsed: 'pk', examinedAtMost: 3, message: 'updated' },
      ok,
    );
    expect(pass).toBe(true);
    expect(lines.map((l) => l.fact)).toEqual(['runs', 'rows', 'first row', 'index', 'examined', 'message']);
  });
  it('fails with what was wanted and what came back', () => {
    const { pass, lines } = checkOutcome({ rows: 2, indexUsed: false }, ok);
    expect(pass).toBe(false);
    expect(lines).toEqual([
      { fact: 'rows', want: '2 rows', got: '1 row', pass: false },
      { fact: 'index', want: 'no index (a scan)', got: 'index pk', pass: false },
    ]);
  });
  it('errors, constraints, documents, counts and transactions', () => {
    const failed = {
      error: { message: 'Duplicate key', constraint: 'UNIQUE' },
      transaction: { status: 'aborted' },
    };
    expect(
      checkOutcome({ error: 'duplicate', constraint: 'UNIQUE', transaction: 'aborted' }, failed).pass,
    ).toBe(true);
    expect(checkOutcome({ ok: true }, failed).pass).toBe(false);
    expect(checkOutcome({ error: 'x' }, ok).lines[0].got).toBe('it ran without an error');
    const docs = { results: [{ documents: [{ _id: 1, a: { b: 2 }, c: 3 }] }] };
    expect(checkOutcome({ documents: 1, firstDocument: { a: { b: 2 } } }, docs).pass).toBe(true);
    expect(checkOutcome({ count: 0 }, { results: [{ count: 0 }] }).pass).toBe(true);
    expect(checkOutcome(undefined, ok)).toEqual({ pass: true, lines: [] });
  });
});

describe('the sandbox', () => {
  const lesson = {
    id: 'demo',
    title: 'Demo',
    summary: '',
    model: /** @type {const} */ ('relational'),
    database: 'library',
    steps: [
      { title: 'a', text: 't', query: 'CREATE INDEX idx_members_city ON members (city)' },
      {
        title: 'b',
        text: 't',
        query: "SELECT name FROM members WHERE city = 'Eastvale'",
        expect: { indexUsed: 'idx_members_city' },
      },
      { title: 'c', text: 't', query: 'BEGIN; DELETE FROM loans' },
      {
        title: 'd',
        text: 't',
        query: 'SELECT COUNT(*) FROM loans',
        expect: { firstRow: [0], transaction: 'active' },
      },
    ],
  };
  it('replays the steps before, so later steps see what earlier ones built', () => {
    expect(runLessonStep(lesson, 1).check.pass).toBe(true);
    expect(runLessonStep(lesson, 3).check.pass).toBe(true); // inside the transaction step 3 opened
  });
  it('a learner’s edit runs instead of the step’s query', () => {
    const { check } = runLessonStep(lesson, 1, "SELECT name FROM members WHERE name = 'x'");
    expect(check.pass).toBe(false);
  });
  it('each run starts fresh: nothing leaks from one run to the next', () => {
    runLessonStep(lesson, 2, 'DROP TABLE loans');
    expect(runLessonStep(lesson, 3).check.pass).toBe(true);
  });
  it('stateAfter gives the data the Index tab shows', () => {
    expect(stateAfter(lesson, 0).db.indexes.some((i) => i.name === 'idx_members_city')).toBe(true);
  });
});

describe('lessons on disk, and the API', () => {
  let dir;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'db-anatomy-lessons-'));
    await mkdir(join(dir, '01-good'));
    await writeFile(
      join(dir, '01-good', 'lesson.json'),
      JSON.stringify({
        title: 'Good',
        model: 'document',
        database: 'library',
        steps: [
          { title: 'Count', text: 'step.md', query: 'db.books.countDocuments({})', expect: { count: 60 } },
        ],
      }),
    );
    await writeFile(join(dir, '01-good', 'step.md'), 'Count the **books**.');
    await mkdir(join(dir, '02-broken'));
    await writeFile(join(dir, '02-broken', 'lesson.json'), '{ not json');
    await mkdir(join(dir, '03-bad-sample'));
    await writeFile(
      join(dir, '03-bad-sample', 'lesson.json'),
      JSON.stringify({ title: 'x', model: 'relational', database: 'nope', steps: [{ query: 'SELECT 1' }] }),
    );
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('a new folder is a new lesson: no code change', async () => {
    const list = await listLessons(dir);
    expect(list.map((l) => l.id)).toEqual(['01-good', '02-broken', '03-bad-sample']);
    expect(list[0]).toMatchObject({ title: 'Good', steps: 1 });
    expect(list[1].problem).toMatch(/not valid JSON/);
    expect(list[2].problem).toMatch(/bundled sample/);
    expect((await readLesson(dir, '01-good')).steps[0].text).toBe('Count the **books**.');
    await expect(readLesson(dir, '../etc')).rejects.toMatchObject({ code: 'invalid-name' });
    await expect(readLesson(dir, 'nope')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('GET the list and a lesson; POST runs a step and checks it', async () => {
    const app = createApp({ dataDir: join(dir, 'data'), lessonsDir: dir });
    expect((await (await app.request('/api/lessons')).json()).length).toBe(3);
    expect((await (await app.request('/api/lessons/01-good')).json()).steps).toHaveLength(1);
    const run = await (await app.request('/api/lessons/01-good/steps/1/run', json({}))).json();
    expect(run.check).toMatchObject({ pass: true });
    const edited = await (
      await app.request(
        '/api/lessons/01-good/steps/1/run',
        json({ query: 'db.books.countDocuments({ year: 2015 })' }),
      )
    ).json();
    expect(edited.check.pass).toBe(false);
    expect((await app.request('/api/lessons/01-good/steps/2/run', json({}))).status).toBe(404);
    expect((await app.request('/api/lessons/02-broken')).status).toBe(400);
    const indexes = await (await app.request('/api/lessons/01-good/steps/1/indexes')).json();
    expect(indexes.indexes.map((i) => i.name)).toContain('_id_');
  });
});

describe('lesson Markdown', () => {
  it('blocks: headings, paragraphs, lists, code, quotes', () => {
    const blocks = parseMarkdown(
      '# Title\n\nOne\nline.\n\n- a\n- b\n\n1. first\n\n```sql\nSELECT 1\n```\n> note',
    );
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'code', 'quote']);
    expect(blocks[1]).toEqual({ type: 'paragraph', inline: [{ type: 'text', text: 'One line.' }] });
    expect(blocks[2]).toMatchObject({ ordered: false, items: [[{ text: 'a' }], [{ text: 'b' }]] });
    expect(blocks[4]).toEqual({ type: 'code', lang: 'sql', text: 'SELECT 1' });
  });
  it('inline: code, bold, italic, and only web links', () => {
    expect(parseInline('a `x` **b** *c* [d](https://e.org) [f](javascript:alert(1))')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'code', text: 'x' },
      { type: 'text', text: ' ' },
      { type: 'strong', text: 'b' },
      { type: 'text', text: ' ' },
      { type: 'em', text: 'c' },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'd', href: 'https://e.org' },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'f' },
      { type: 'text', text: ')' },
    ]);
  });
});
