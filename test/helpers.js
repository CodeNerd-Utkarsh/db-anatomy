// Shared test helpers.
import { join } from 'node:path';
import { expect } from 'vitest';
import { SqlError } from '../engine/relational/errors.js';
import { run } from '../engine/relational/execute.js';
import { loadWorkbook } from '../engine/relational/loader.js';
import { createStore } from '../server/storage/files.js';

const store = createStore(join(import.meta.dirname, '..', 'data'));
const cache = new Map();

/**
 * A fresh, checked copy of a sample workbook (read from disk once per test file).
 * @param {string} name
 * @returns {Promise<import('../engine/types.js').RelationalDatabase>}
 */
export async function sampleDb(name) {
  if (!cache.has(name)) {
    const { db: raw } = await store.loadRelational(name);
    cache.set(name, loadWorkbook(raw).db);
  }
  return structuredClone(cache.get(name));
}

/** Run SQL that must fail with a SqlError, and return the error. */
export function sqlError(db, sql) {
  try {
    run(db, sql);
  } catch (error) {
    expect(error).toBeInstanceOf(SqlError);
    return error;
  }
  throw new Error(`Expected an error for: ${sql}`);
}
