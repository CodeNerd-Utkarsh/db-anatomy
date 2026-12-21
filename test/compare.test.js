// Compare mode (issues #32, #33): FR-CMP-2, FR-CMP-3, and ALTER TABLE … ADD COLUMN for scenario 3.
import { describe, expect, it } from 'vitest';
import { runScenario, scenarioList } from '../engine/compare.js';
import { parse } from '../engine/relational/parser.js';
import { run } from '../engine/relational/execute.js';
import { SCENARIOS } from '../samples/compare.js';
import { SAMPLES } from '../samples/index.js';
import { createApp } from '../server/app.js';

const last = (side, step = -1) => side.steps.at(step).results?.at(-1);

describe('ALTER TABLE … ADD COLUMN', () => {
  it('parses with or without COLUMN', () => {
    expect(parse('ALTER TABLE members ADD COLUMN phone TEXT')[0]).toMatchObject({
      type: 'alterTable',
      table: 'members',
      column: { name: 'phone', dataType: 'TEXT' },
    });
    expect(
      /** @type {any} */ (parse("ALTER TABLE t ADD tier TEXT NOT NULL DEFAULT 'basic'")[0]).column,
    ).toMatchObject({
      notNull: true,
    });
    expect(() => parse('ALTER TABLE t DROP COLUMN x')).toThrow(/Expected ADD/);
  });

  it('every existing row gets the DEFAULT, or NULL', () => {
    const db = SAMPLES.library().relational;
    expect(run(db, 'ALTER TABLE members ADD COLUMN phone TEXT')[0]).toMatchObject({
      message: 'Added column phone TEXT to members: 40 existing rows now have phone = NULL',
      changed: true,
    });
    run(db, "ALTER TABLE members ADD tier TEXT NOT NULL DEFAULT 'basic'");
    const members = db.tables.find((t) => t.name === 'members');
    expect(members.rows.every((r) => r.phone === null && r.tier === 'basic')).toBe(true);
    // The new NOT NULL is enforced from now on.
    expect(() => run(db, 'UPDATE members SET tier = NULL WHERE id = 1')).toThrow(/tier/);
  });

  it('refuses what would leave existing rows invalid', () => {
    const db = SAMPLES.library().relational;
    expect(() => run(db, 'ALTER TABLE members ADD x INTEGER NOT NULL')).toThrow(/already has 40 rows/);
    expect(() => run(db, 'ALTER TABLE members ADD name TEXT')).toThrow(/already exists/);
    expect(() => run(db, 'ALTER TABLE members ADD k INTEGER PRIMARY KEY')).toThrow(/primary key/);
    expect(() => run(db, 'ALTER TABLE members ADD u INTEGER UNIQUE DEFAULT 1')).toThrow(/UNIQUE/);
    expect(() => run(db, 'ALTER TABLE nope ADD a TEXT')).toThrow(/No table named nope/);
    expect(() => run(db, 'ALTER TABLE loans ADD ref_book TEXT REFERENCES books (id)')).toThrow(
      /is TEXT but books.id is INTEGER/,
    );
    run(db, 'ALTER TABLE loans ADD ref_book INTEGER REFERENCES books (id)');
    expect(() => run(db, 'UPDATE loans SET ref_book = 999 WHERE id = 1')).toThrow(/no matching books.id/);
  });
});

describe('compare scenarios', () => {
  it('every scenario has both sides, a caption each, and a “what this shows” note', () => {
    for (const s of SCENARIOS) {
      expect(s.note.length, s.id).toBeGreaterThan(80);
      expect(s.relational.steps.length && s.document.steps.length, s.id).toBeTruthy();
      expect(s.relational.caption && s.document.caption, s.id).toBeTruthy();
    }
    expect(scenarioList().map((s) => s.id)).toEqual(SCENARIOS.map((s) => s.id));
  });

  it('1 · read with children: a join over three tables vs one document', () => {
    const { relational, document } = runScenario('read-with-children');
    expect(last(relational).rows).toHaveLength(2); // the title, once per author
    expect(last(document).documents[0].authors).toHaveLength(2);
    expect(document.examined).toBe(1);
    expect(relational.examined).toBeGreaterThan(50);
  });

  it('2 · update anomaly: one row vs stale embedded copies', () => {
    const { relational, document } = runScenario('update-anomaly');
    expect(last(relational, 0).affected).toBe(1);
    expect(last(relational).rows.every((r) => r[1] === 'Zane M. Moreau')).toBe(true);
    const stale = last(document).documents;
    expect(stale).toHaveLength(5);
    expect(stale.every((b) => b.authors.find((a) => a._id === 6).name === 'Zane Moreau')).toBe(true);
  });

  it('3 · optional attribute: a schema change for every row vs one field on one document', () => {
    const { relational, document } = runScenario('optional-attribute');
    expect(last(relational, 0).message).toMatch(/40 existing rows now have phone = NULL/);
    expect(last(relational).rows).toEqual([
      [1, 'Sven Sato', '555-0101'],
      [2, 'Yara Ivanova', null],
      [3, 'Nadia Tanaka', null],
    ]);
    expect(last(document).documents.map((d) => 'phone' in d)).toEqual([true, false, false]);
  });

  it('4 · many-to-many: a junction join vs $lookup through an array', () => {
    const { relational, document } = runScenario('many-to-many');
    const titles = last(relational).rows.map((r) => r[1]);
    expect(titles).toHaveLength(5);
    expect(
      last(document)
        .documents[0].books.map((b) => b.title)
        .sort(),
    ).toEqual([...titles].sort());
  });

  it('5 · integrity: the FK refuses the loan; the document store keeps an orphan', () => {
    const { relational, document } = runScenario('integrity');
    expect(relational.steps[0].error).toMatchObject({ constraint: 'FOREIGN KEY' });
    expect(relational.steps[0].error.message).toMatch(/999 has no matching members.id/);
    expect(last(document, 0).message).toMatch(/Inserted 1 document/);
    expect(last(document).count).toBe(0);
  });

  it('6 · aggregate report: GROUP BY and $group agree', () => {
    const { relational, document } = runScenario('aggregate-report');
    const sql = last(relational).rows.map(([genre, books, avg]) => [genre, books, avg]);
    const docs = last(document).documents.map((d) => [d._id, d.books, Math.round(d.avg_pages)]);
    expect(docs).toEqual(sql);
    expect(relational.examined).toBe(60);
    expect(document.examined).toBe(60);
  });

  it('the menu lists all six, in order', () => {
    expect(scenarioList().map((s) => s.id)).toEqual([
      'read-with-children',
      'update-anomaly',
      'optional-attribute',
      'many-to-many',
      'integrity',
      'aggregate-report',
    ]);
  });

  it('runs on fresh copies: running twice gives the same result', () => {
    const a = runScenario('update-anomaly');
    const b = runScenario('update-anomaly');
    expect(last(b.relational, 0).affected).toBe(last(a.relational, 0).affected);
    expect(runScenario('nope')).toBeNull();
  });

  it('API: list, run, and 404', async () => {
    const app = createApp({ dataDir: '/nonexistent-data-dir-for-compare' });
    const list = await (await app.request('/api/compare')).json();
    expect(list.length).toBe(SCENARIOS.length);
    const res = await app.request(`/api/compare/${list[0].id}`);
    expect(res.status).toBe(200);
    expect((await res.json()).scenario.id).toBe(list[0].id);
    expect((await app.request('/api/compare/nope')).status).toBe(404);
  });
});
