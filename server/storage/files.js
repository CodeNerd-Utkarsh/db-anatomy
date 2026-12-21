// File access layer (FR-STO-1…6): list, load, save, create, rename, delete and reset databases.
//
//   <dataDir>/relational/<name>.xlsx                one workbook  = one relational database
//   <dataDir>/document/<name>/<collection>.json     one folder    = one document database
//
// Files the user opened from elsewhere on the computer (FR-STO-7) are kept in a registry,
// <dataDir>/opened.json, and read and written where they are. Only data/ and registered
// paths are ever touched.
//
// Every write is atomic (write a temp file, then rename it over the old one), so a crash or a
// failed write never leaves a half-written file. Each load returns a `version` (the newest
// modified-time of the files); comparing versions later tells us someone edited the files
// outside the app (FR-STO-5).

/** @import { DocumentDatabase, RelationalDatabase } from '../../engine/types.js' */
import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { loadFolder, META_FILE } from '../../engine/document/loader.js';
import { SAMPLES } from '../../samples/index.js';
import { assertSafeName, resolveInside, StorageError } from './paths.js';
import { readWorkbook, workbookToBuffer } from './xlsx.js';

/** @typedef {'relational' | 'document'} Model */
/**
 * @typedef {{ name: string, model: Model, version: number | null, opened?: true, path?: string, missing?: true, sample?: true }} DatabaseInfo
 *   opened: one of the user's own files (path is where it is); missing: it was moved or deleted;
 *   sample: a bundled sample's name, so it can be reset (FR-STO-6)
 * @typedef {{ model: Model, name: string, path: string }} OpenedFile
 */

/** A database name made from a file name: "Sales 2024 (v2).xlsx" → "Sales_2024__v2_". */
function nameFromFile(path) {
  const stem = basename(path, extname(path))
    .replace(/[^a-z0-9_-]/gi, '_')
    .replace(/^[^a-z0-9]+/i, '')
    .slice(0, 56);
  return stem || 'file';
}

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

  // The registry of opened files, read once and kept in memory.
  const registryFile = join(dataDir, 'opened.json');
  /** @type {OpenedFile[] | null} */
  let opened = null;
  /** @returns {Promise<OpenedFile[]>} */
  async function registry() {
    if (opened) return opened;
    try {
      const parsed = JSON.parse(await readFile(registryFile, 'utf8'));
      opened = (Array.isArray(parsed) ? parsed : []).filter(
        (o) =>
          (o?.model === 'relational' || o?.model === 'document') &&
          typeof o.name === 'string' &&
          /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(o.name) &&
          typeof o.path === 'string' &&
          isAbsolute(o.path),
      );
    } catch {
      opened = []; // no registry yet (or an unreadable one: start over rather than fail)
    }
    return opened;
  }
  async function saveRegistry() {
    await mkdir(dataDir, { recursive: true });
    await writeFileAtomic(registryFile, JSON.stringify(opened, null, 2) + '\n');
  }
  /** @param {Model} model @param {string} name */
  async function openedFile(model, name) {
    return (await registry()).find((o) => o.model === model && o.name.toLowerCase() === name.toLowerCase());
  }
  /** @param {Model} model @param {string} name */
  async function refuseOpened(model, name, action) {
    if (await openedFile(model, name))
      throw new StorageError(
        `${name} is one of your own files: close it instead (DB Anatomy never ${action} files you opened)`,
        'invalid-name',
      );
  }

  /**
   * Where a database lives: its registered path if the user opened it, else inside data/.
   * @param {Model} model @param {string} name
   */
  async function pathOf(model, name) {
    assertSafeName(name, 'database name');
    if (model !== 'relational' && model !== 'document')
      throw new StorageError(`Unknown model: ${model}`, 'invalid-name');
    const own = await openedFile(model, name);
    if (own) return own.path;
    return model === 'relational'
      ? resolveInside(relationalDir, `${name}.xlsx`)
      : resolveInside(documentDir, name);
  }
  const workbookPath = (/** @type {string} */ name) => pathOf('relational', name);
  const folderPath = (/** @type {string} */ name) => pathOf('document', name);

  /** Newest modified time (ms) of a workbook, or of every file in a document folder. */
  async function versionOf(/** @type {Model} */ model, /** @type {string} */ name) {
    const path = await pathOf(model, name);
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
      for (const o of await registry()) {
        // An opened file takes the name over (open() never picks a name already in use).
        const at = found.findIndex(
          (d) => d.model === o.model && d.name.toLowerCase() === o.name.toLowerCase(),
        );
        if (at >= 0) found.splice(at, 1);
        const version = await versionOf(o.model, o.name).catch(() => null);
        found.push({
          name: o.name,
          model: o.model,
          version,
          opened: true,
          path: o.path,
          ...(version === null && { missing: /** @type {const} */ (true) }),
        });
      }
      for (const d of found) if (!d.opened && Object.hasOwn(SAMPLES, d.name)) d.sample = true;
      return found.sort((a, b) => a.model.localeCompare(b.model) || a.name.localeCompare(b.name));
    },

    /** FR-STO-3: read a workbook. @param {string} name */
    async loadRelational(name) {
      const version = await versionOf('relational', name);
      try {
        return { db: await readWorkbook(await workbookPath(name), name), version };
      } catch (error) {
        throw new StorageError(`Could not read ${name}.xlsx: ${error.message}`, 'bad-file');
      }
    },

    /** The text of every .json file in a folder, unparsed (engine/document/loader.js reads it). @param {string} name */
    async readDocument(name) {
      const version = await versionOf('document', name);
      const folder = await folderPath(name);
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
      const file = await workbookPath(db.name);
      return serialized(file, async () => {
        await mkdir(dirname(file), { recursive: true });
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
      const folder = await folderPath(db.name);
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
      const path = await pathOf(model, name);
      if (await exists(path))
        throw new StorageError(`A ${model} database named ${name} already exists`, 'exists');
      if (model === 'relational') await this.saveRelational({ name, tables: [], indexes: [] });
      else await this.saveDocument({ name, collections: {}, meta: { indexes: [], validators: {} } });
    },

    /** FR-STO-2 @param {Model} model @param {string} from @param {string} to */
    async rename(model, from, to) {
      await refuseOpened(model, from, 'renames');
      const source = await pathOf(model, from);
      const target = await pathOf(model, to);
      if (!(await exists(source))) throw new StorageError(`No ${model} database named ${from}`, 'not-found');
      if (await exists(target))
        throw new StorageError(`A ${model} database named ${to} already exists`, 'exists');
      await rename(source, target);
    },

    /** FR-STO-2: the UI asks for confirmation first. @param {Model} model @param {string} name */
    async remove(model, name) {
      await refuseOpened(model, name, 'deletes');
      const path = await pathOf(model, name);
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
      await refuseOpened('relational', name, 'overwrites');
      await refuseOpened('document', name, 'overwrites');
      const { relational, document } = build();
      await this.saveRelational(relational);
      await this.saveDocument(document);
    },

    /**
     * FR-STO-7: open the user's own file where it is: an .xlsx workbook (a relational database,
     * one sheet per table) or a folder of .json files (a document database, one file per
     * collection). It is added to the registry under a name made from the file name.
     * Opening the same path again gives the same entry.
     * @param {string} path  absolute
     * @returns {Promise<OpenedFile>}
     */
    async open(path) {
      if (typeof path !== 'string' || !isAbsolute(path))
        throw new StorageError(
          'Give the full path of an .xlsx workbook or a folder of .json files',
          'invalid-name',
        );
      const full = resolve(path);
      const info = await stat(full).catch(() => null);
      if (!info) throw new StorageError(`Nothing at ${full}`, 'not-found');
      /** @type {Model} */
      let model;
      if (info.isFile() && full.toLowerCase().endsWith('.xlsx')) model = 'relational';
      else if (info.isDirectory()) model = 'document';
      else throw new StorageError('Pick an .xlsx workbook or a folder of .json files', 'bad-file');
      const inData = relative(resolve(dataDir), full);
      if (!inData.startsWith('..') && !isAbsolute(inData))
        throw new StorageError('That is inside data/ already, so it is in the Explorer', 'exists');

      const list = await registry();
      const known = list.find((o) => o.path === full);
      if (known) return known;
      const taken = new Set([
        ...(await this.list()).filter((d) => d.model === model).map((d) => d.name.toLowerCase()),
        ...Object.keys(SAMPLES), // so resetting a sample can never reach an opened file
      ]);
      const base = nameFromFile(full);
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
      /** @type {OpenedFile} */
      const entry = { model, name, path: full };
      list.push(entry);
      await saveRegistry();
      return entry;
    },

    /** FR-STO-7: forget an opened file. The file itself is left alone. @param {Model} model @param {string} name */
    async close(model, name) {
      const list = await registry();
      const at = list.findIndex(
        (o) => o.model === model && o.name.toLowerCase() === String(name).toLowerCase(),
      );
      if (at < 0) throw new StorageError(`${name} is not an opened file`, 'not-found');
      const [entry] = list.splice(at, 1);
      await saveRegistry();
      return entry;
    },
  };
}

/** @typedef {ReturnType<typeof createStore>} Store */
