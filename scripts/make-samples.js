// `npm run samples`: (re)build every bundled sample database in data/.
//   data/relational/<name>.xlsx             tables as sheets, plus hidden _schema and _indexes
//   data/document/<name>/<collection>.json   plus _meta.json (indexes, validators)
// The data is generated from a fixed seed, so every run produces the same rows.
// (JSON files come out byte-identical; .xlsx files can differ in zip timestamps only.)

import { join } from 'node:path';
import { SAMPLES } from '../samples/index.js';
import { createStore } from '../server/storage/files.js';

const store = createStore(join(import.meta.dirname, '..', 'data'));

for (const name of Object.keys(SAMPLES)) {
  await store.resetSample(name);
  const { db } = await store.loadRelational(name);
  console.log(`${name}: ${db.tables.map((t) => `${t.name} ${t.rows.length}`).join(', ')}`);
}
