// The "Open file…" dialog's folder browser (FR-STO-7). The browser can't hand a web page the
// real path of a picked file, so the local server lists folders instead. It only reads names:
// file contents are read once the user opens something.

import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { StorageError } from './paths.js';

/**
 * @typedef {{ name: string, path: string, kind: 'folder' | 'workbook' }} Entry
 * @typedef {{ path: string, parent: string | null, home: string, entries: Entry[], jsonFiles: number }} Listing
 */

/**
 * Sub-folders and .xlsx workbooks of one folder (hidden files and Excel lock files left out),
 * and how many .json files it holds, so the dialog can offer it as a document database.
 * @param {string} [path]  absolute; the home folder when left out
 * @returns {Promise<Listing>}
 */
export async function browse(path) {
  const home = homedir();
  if (path !== undefined && (typeof path !== 'string' || !isAbsolute(path))) {
    throw new StorageError(`Give a full path, like ${home}`, 'invalid-name');
  }
  const dir = resolve(path ?? home);
  const info = await stat(dir).catch(() => null);
  if (!info) throw new StorageError(`No such folder: ${dir}`, 'not-found');
  if (!info.isDirectory()) throw new StorageError(`Not a folder: ${dir}`, 'invalid-name');

  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    throw new StorageError(`Can't read ${dir}: ${error.code ?? error.message}`, 'bad-file');
  }
  /** @type {Entry[]} */
  const entries = [];
  let jsonFiles = 0;
  for (const entry of names) {
    if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
    if (entry.isDirectory()) entries.push({ name: entry.name, path: join(dir, entry.name), kind: 'folder' });
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.xlsx'))
      entries.push({ name: entry.name, path: join(dir, entry.name), kind: 'workbook' });
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json') && entry.name !== '_meta.json')
      jsonFiles++;
  }
  entries.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  const parent = dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, home, entries, jsonFiles };
}
