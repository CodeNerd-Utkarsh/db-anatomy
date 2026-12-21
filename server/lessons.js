// Lessons on disk (FR-LRN-3): lessons/<id>/lesson.json, with each step's text in a Markdown
// file beside it. The folder is scanned on every request, so adding a lesson needs no code
// change (and no restart).
//
// lesson.json:
//   { "title": "Joins", "summary": "…", "model": "relational", "database": "library",
//     "steps": [ { "title": "…", "text": "01-inner-join.md", "query": "SELECT …", "expect": { "rows": 5 } } ] }

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SAMPLES } from '../samples/index.js';
import { assertSafeName, resolveInside, StorageError } from './storage/paths.js';

export const DEFAULT_LESSONS_DIR = join(import.meta.dirname, '..', 'lessons');

/**
 * @param {string} dir
 * @param {string} id
 * @returns {Promise<import('../engine/lessons.js').Lesson>}
 */
export async function readLesson(dir, id) {
  assertSafeName(id, 'lesson id');
  const folder = resolveInside(dir, id);
  let raw;
  try {
    raw = JSON.parse(await readFile(join(folder, 'lesson.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new StorageError(`No lesson named ${id}`, 'not-found');
    throw new StorageError(`Lesson ${id}: lesson.json is not valid JSON (${error.message})`, 'bad-file');
  }
  const problem = (what) => new StorageError(`Lesson ${id}: ${what}`, 'bad-file');
  if (typeof raw?.title !== 'string') throw problem('needs a "title"');
  if (raw.model !== 'relational' && raw.model !== 'document')
    throw problem('"model" must be relational or document');
  if (!SAMPLES[raw.database])
    throw problem(`"database" must be a bundled sample (${Object.keys(SAMPLES).join(', ')})`);
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw problem('needs at least one step');

  const steps = [];
  for (const [i, step] of raw.steps.entries()) {
    if (typeof step?.query !== 'string') throw problem(`step ${i + 1} needs a "query"`);
    if (step.model !== undefined && step.model !== 'relational' && step.model !== 'document')
      throw problem(`step ${i + 1}: "model" must be relational or document`);
    let text = typeof step.text === 'string' ? step.text : '';
    // "text" names a Markdown file in the lesson folder, or is the text itself.
    if (/^[\w.-]+\.md$/.test(text)) {
      try {
        text = await readFile(resolveInside(folder, text), 'utf8');
      } catch {
        throw problem(`step ${i + 1}: can't read ${step.text}`);
      }
    }
    steps.push({
      title: String(step.title ?? `Step ${i + 1}`),
      text,
      query: step.query,
      expect: step.expect,
      ...(step.model && { model: step.model }),
    });
  }
  return {
    id,
    title: raw.title,
    summary: String(raw.summary ?? ''),
    model: raw.model,
    database: raw.database,
    steps,
  };
}

/** Every lesson, in folder-name order (prefix them 01-, 02-… to order them). Broken ones are listed with their problem. */
export async function listLessons(dir) {
  let names;
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  const out = [];
  for (const id of names.sort()) {
    try {
      const { title, summary, model, database, steps } = await readLesson(dir, id);
      out.push({ id, title, summary, model, database, steps: steps.length });
    } catch (error) {
      out.push({ id, title: id, problem: error.message });
    }
  }
  return out;
}
