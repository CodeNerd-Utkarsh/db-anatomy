// Path safety (NFR-SAFE): the server must never read or write outside data/.
// Two layers: names must look like plain identifiers, AND the resolved path must stay inside the root.

import { isAbsolute, relative, resolve } from 'node:path';

/** Database, table-file and collection names: letters, digits, _ and -, starting with a letter or digit. */
const SAFE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export class StorageError extends Error {
  /**
   * @param {string} message
   * @param {'invalid-name' | 'outside-root' | 'not-found' | 'exists' | 'bad-file'} code
   */
  constructor(message, code) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

/**
 * Throw unless `name` is a safe identifier. Blocks "..", "a/b", "C:\\x", "%2e%2e" and the like.
 * @param {string} name
 * @param {string} what  for the error message, e.g. "database name"
 */
export function assertSafeName(name, what = 'name') {
  if (typeof name !== 'string' || !SAFE_NAME.test(name)) {
    throw new StorageError(
      `Invalid ${what}: use letters, digits, _ or - (got ${JSON.stringify(name)})`,
      'invalid-name',
    );
  }
}

/**
 * Join parts onto root and prove the result is still inside root.
 * @param {string} root
 * @param {...string} parts
 */
export function resolveInside(root, ...parts) {
  const base = resolve(root);
  const target = resolve(base, ...parts);
  const rel = relative(base, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new StorageError(`Path escapes the data folder: ${parts.join('/')}`, 'outside-root');
  }
  return target;
}
