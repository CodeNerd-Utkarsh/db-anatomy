// File access layer (FR-STO-1…6): list, load, save, create, rename, delete and reset databases.
//
//   <dataDir>/relational/<name>.xlsx                one workbook  = one relational database
//   <dataDir>/document/<name>/<collection>.json     one folder    = one document database
//
// Every write is atomic (write a temp file, then rename it over the old one), so a crash or a
// failed write never leaves a half-written file. Each load returns a `version` (the newest
// modified-time of the files); comparing versions later tells us someone edited the files
// outside the app (FR-STO-5).

/** @import { DocumentDatabase, RelationalDatabase } from '../../engine/types.js' */
import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadFolder, META_FILE } from '../../engine/document/loader.js';
import { SAMPLES } from '../../samples/index.js';
import { assertSafeName, resolveInside, StorageError } from './paths.js';
import { readWorkbook, workbookToBuffer } from './xlsx.js';

/** @typedef {'relational' | 'document'} Model */
/** @typedef {{ name: string, model: Model, version: number }} DatabaseInfo */

/**
 * Write a file atomically: write + flush a temp file in the same folder, then rename it.
 * Rename within one folder is atomic, so readers see the old file or the new one, never half.
 * @param {string} file
 * @param {string | Buffer} data
 */
export async function writeFileAtomic(file, data) {
  const temp = join(dirname(file), `.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync(); // make sure the bytes are on disk before the rename
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** @param {string} path */
async function exists(path) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Create a store over one data folder. Tests pass a temporary folder.
 * @param {string} dataDir
 */
export function createStore(dataDir) {
  const relationalDir = join(dataDir, 'relational');
  const documentDir = join(dataDir, 'document');

  /** @param {string} name */
  function workbookPath(name) {
    assertSafeName(name, 'database name');
    return resolveInside(relationalDir, `${name}.xlsx`);
  }

  /** @param {string} name */
  function folderPath(name) {
    assertSafeName(name, 'database name');
    return resolveInside(documentDir, name);
  }

  /** @param {Model} model @param {string} name */
  function pathOf(model, name) {
    if (model === 'relational') return workbookPath(name);
    if (model === 'document') return folderPath(name);
    throw new StorageError(`Unknown model: ${model}`, 'invalid-name');
  }

  /** Newest modified time (ms) of a workbook, or of every file in a document folder. */
  async function versionOf(/** @type {Model} */ model, /** @type {string} */ name) {
    const path = pathOf(model, name);
    if (!(await exists(path))) throw new StorageError(`No ${model} database named ${name}`, 'not-found');
    if (model === 'relational') return (await stat(path)).mtimeMs;
    const files = (await readdir(path)).filter((f) => f.endsWith('.json'));
    const times = await Promise.all(files.map(async (f) => (await stat(join(path, f))).mtimeMs));
    return Math.max((await stat(path)).mtimeMs, ...times);
  }

  // One write at a time per database, so two saves can't interleave their files.
  const queues = new Map();
  /** @template T @param {string} key @param {() => Promise<T>} task @returns {Promise<T>} */
  function serialized(key, task) {
    const run = (queues.get(key) ?? Promise.resolve()).then(task, task);
    queues.set(
      key,
      run.catch(() => {}),
    );
    return run;
  }

  return {
    dataDir,

    /** FR-STO-1: every database on disk. @returns {Promise<DatabaseInfo[]>} */
    async list() {
      await mkdir(relationalDir, { recursive: true });
      await mkdir(documentDir, { recursive: true });
      /** @type {DatabaseInfo[]} */
      const found = [];
      for (const file of await readdir(relationalDir)) {
        const name = file.replace(/\.xlsx$/, '');
        if (file.endsWith('.xlsx') && !file.startsWith('~$') && /^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
          found.push({ name, model: 'relational', version: await versionOf('relational', name) });
        }
      }
      for (const entry of await readdir(documentDir, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-z0-9][a-z0-9_-]*$/i.test(entry.name)) {
          found.push({
            name: entry.name,
            model: 'document',
            version: await versionOf('document', entry.name),
          });
        }
      }
      return found.sort((a, b) => a.model.localeCompare(b.model) || a.name.localeCompare(b.name));
    },

    /** FR-STO-3: read a workbook. @param {string} name */
    async loadRelational(name) {
      const version = await versionOf('relational', name);
      try {
        return { db: await readWorkbook(workbookPath(name), name), version };
      } catch (error) {
        throw new StorageError(`Could not read ${name}.xlsx: ${error.message}`, 'bad-file');
      }
    },

    /** The text of every .json file in a folder, unparsed (engine/document/loader.js reads it). @param {string} name */
    async readDocument(name) {
      const version = await versionOf('document', name);
      const folder = folderPath(name);
      const files = [];
      for (const file of (await readdir(folder)).filter((f) => f.endsWith('.json')).sort()) {
        files.push({ file, text: await readFile(join(folder, file), 'utf8') });
      }
      return { raw: { name, files }, version };
    },

    /**
     * FR-STO-3: read a document folder into a database. Never throws for bad file contents:
     * those become diagnostics, and the files are left out (and left alone when saving).
     * @param {string} name
     */
    async loadDocument(name) {
      const { raw, version } = await this.readDocument(name);
      return { ...loadFolder(raw), version };
    },

    /** FR-STO-4: save a workbook atomically. @param {RelationalDatabase} db */
    async saveRelational(db) {
      const file = workbookPath(db.name);
      return serialized(file, async () => {
        await mkdir(relationalDir, { recursive: true });
        await writeFileAtomic(file, await workbookToBuffer(db));
        return versionOf('relational', db.name);
      });
    },

    /**
     * FR-STO-4: save a document database. Each file is written atomically; collection files
     * that no longer exist in `db` are removed.
     * @param {DocumentDatabase} db
     */
    async saveDocument(db) {
      const folder = folderPath(db.name);
      return serialized(folder, async () => {
        await mkdir(folder, { recursive: true });
        const unreadable = new Set(db.unreadable ?? []); // broken files the user still has to fix: hands off
        for (const [collection, docs] of Object.entries(db.collections)) {
          assertSafeName(collection, 'collection name');
          await writeFileAtomic(
            resolveInside(folder, `${collection}.json`),
            JSON.stringify(docs, null, 2) + '\n',
          );
        }
        if (!unreadable.has(META_FILE)) {
          await writeFileAtomic(join(folder, META_FILE), JSON.stringify(db.meta, null, 2) + '\n');
        }
        for (const file of await readdir(folder)) {
          const collection = file.replace(/\.json$/, '');
          if (
            file.endsWith('.json') &&
            file !== META_FILE &&
            !unreadable.has(file) &&
            !(collection in db.collections)
          ) {
            await rm(join(folder, file));
          }
        }
        return versionOf('document', db.name);
      });
    },

    /**
     * FR-STO-5: has the database changed on disk since `knownVersion`?
     * @param {Model} model @param {string} name @param {number} [knownVersion]
     */
    async status(model, name, knownVersion) {
      const version = await versionOf(model, name);
      return { version, changed: version !== knownVersion };
    },

    /** FR-STO-2: create an empty database. @param {Model} model @param {string} name */
    async create(model, name) {
      const path = pathOf(model, name);
      if (await exists(path))
        throw new StorageError(`A ${model} database named ${name} already exists`, 'exists');
      if (model === 'relational') await this.saveRelational({ name, tables: [], indexes: [] });
      else await this.saveDocument({ name, collections: {}, meta: { indexes: [], validators: {} } });
    },

    /** FR-STO-2 @param {Model} model @param {string} from @param {string} to */
    async rename(model, from, to) {
      const source = pathOf(model, from);
      const target = pathOf(model, to);
      if (!(await exists(source))) throw new StorageError(`No ${model} database named ${from}`, 'not-found');
      if (await exists(target))
        throw new StorageError(`A ${model} database named ${to} already exists`, 'exists');
      await rename(source, target);
    },

    /** FR-STO-2: the UI asks for confirmation first. @param {Model} model @param {string} name */
    async remove(model, name) {
      const path = pathOf(model, name);
      if (!(await exists(path))) throw new StorageError(`No ${model} database named ${name}`, 'not-found');
      await rm(path, { recursive: true });
    },

    /**
     * First run: when the data folder holds no databases at all, create every bundled sample.
     * @returns {Promise<string[]>} the samples created (empty if there was already data)
     */
    async seedIfEmpty() {
      if ((await this.list()).length > 0) return [];
      for (const name of Object.keys(SAMPLES)) await this.resetSample(name);
      return Object.keys(SAMPLES);
    },

    /** FR-STO-6: rebuild a bundled sample (both models) from its generator. @param {string} name */
    async resetSample(name) {
      assertSafeName(name, 'database name');
      const build = SAMPLES[name];
      if (!build) throw new StorageError(`${name} is not a bundled sample`, 'not-found');
      const { relational, document } = build();
      await this.saveRelational(relational);
      await this.saveDocument(document);
    },
  };
}

/** @typedef {ReturnType<typeof createStore>} Store */
