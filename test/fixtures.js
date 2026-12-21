// A fresh folder of sample databases for tests, built from the generators (data/ is a local
// working copy and not in git, so tests never depend on it). Built once per test file.
import { rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/storage/files.js';

let pending;

/** Path of a temporary folder holding every bundled sample. @returns {Promise<string>} */
export function sampleDir() {
  pending ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'db-anatomy-samples-'));
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
    await createStore(dir).seedIfEmpty();
    return dir;
  })();
  return pending;
}
