// `npm run samples`: (re)build the sample databases in data/.
//   data/relational/<name>.xlsx           tables as sheets, plus hidden _schema and _indexes
//   data/document/<name>/<collection>.json  plus _meta.json (indexes, validators)
// The data is generated from a fixed seed, so every run produces the same rows.
// (JSON files come out byte-identical; .xlsx files can differ in zip timestamps only.)

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeWorkbook } from '../server/storage/xlsx.js';
import { buildLibrary } from './samples/library.js';
import { buildSchool } from './samples/school.js';
import { buildShop } from './samples/shop.js';

const DATA = join(import.meta.dirname, '..', 'data');

for (const build of [buildLibrary, buildShop, buildSchool]) {
  const { relational, document } = build();

  await mkdir(join(DATA, 'relational'), { recursive: true });
  await writeWorkbook(join(DATA, 'relational', `${relational.name}.xlsx`), relational);

  const folder = join(DATA, 'document', document.name);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  for (const [collection, docs] of Object.entries(document.collections)) {
    await writeFile(join(folder, `${collection}.json`), JSON.stringify(docs, null, 2) + '\n');
  }
  await writeFile(join(folder, '_meta.json'), JSON.stringify(document.meta, null, 2) + '\n');

  const counts = relational.tables.map((t) => `${t.name} ${t.rows.length}`).join(', ');
  console.log(`${relational.name}: ${counts}`);
}
