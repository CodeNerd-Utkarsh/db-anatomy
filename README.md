# DB Anatomy

[![CI](https://github.com/CodeNerd-Utkarsh/db-anatomy/actions/workflows/ci.yml/badge.svg)](https://github.com/CodeNerd-Utkarsh/db-anatomy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**Dissect a database, one query at a time.** A local, visual playground with two small engines built for teaching:
a **relational** engine whose tables live in **Excel workbooks**, and a **document (non-relational)** engine
whose collections live in **JSON files**. Run a query, then step through it: which rows were read, which
were filtered out, whether an index was used, and what a foreign key or a transaction rollback prevented.

> **Status: building.** M0–M2 are done: a SQL engine over Excel workbooks (joins, aggregates, B+ tree indexes, EXPLAIN) and a MongoDB-style engine over JSON folders (find, updates, aggregation pipelines, indexes, inferred shape), both producing step-by-step traces. M3 is done too: a data grid and document tree, plan trees, a step-through player, a seek vs scan index race, ER and relationship diagrams, before/after diffs with a cost counter, and **Open file…** to work on your own Excel workbooks and JSON folders in place. M4 too: `BEGIN`/`COMMIT`/`ROLLBACK` with an undo log and timeline, document atomicity with a simulated session, and **Compare** mode, six scenarios run both ways side by side. Next: M5, lessons and polish.

## Why

Real databases hide their internals, and slides freeze them. DB Anatomy keeps the data in files you can
open yourself (a workbook in Excel, a JSON file in any editor) and makes each operation visible:

- **Relational:** tables, primary and foreign keys, joins, indexes (B-tree), query plans, transactions.
- **Document:** flexible shapes, embedding or referencing, `$lookup`, aggregation pipelines, indexes.
- **Compare mode:** the same question answered both ways, side by side. It covers joins compared with
  embedding, update anomalies, schema changes and integrity.

## How data is stored

| | Relational | Document |
| --- | --- | --- |
| Database | `data/relational/<name>.xlsx` | `data/document/<name>/` |
| Table or collection | A worksheet | A `.json` file (an array of documents) |
| Schema | Hidden `_schema` sheet | Optional `_meta.json` validators |
| Indexes | Hidden `_indexes` sheet | `_meta.json` |

Plain values only (text, numbers, booleans, dates, nested objects and arrays): no media, blobs or embeddings.

## Getting started

Needs Node 24 or later.

```sh
npm install
npm run dev     # API on 127.0.0.1:3001 + web app on 127.0.0.1:5173 (opens the browser)
npm test
npm run check   # everything CI runs: lint, typecheck, format check, tests
npm run samples # reset data/ to the bundled samples
```

| Folder | What lives there |
| --- | --- |
| `engine/` | The two database engines, in plain JavaScript with no file or network access |
| `server/` | The [Hono](https://hono.dev) API that loads files and runs the engines |
| `web/` | The [React](https://react.dev) app, built with [Vite](https://vite.dev) |
| `data/` | Your local databases: `relational/*.xlsx` and `document/<name>/*.json`. Created from `samples/` on first run and not in git, so edit freely |
| `samples/` | Generators for the bundled Library, Shop and School databases |
| `test/` | [Vitest](https://vitest.dev) tests |

## API

The server listens on `127.0.0.1:3001` only. `GET /api/openapi.json` describes every endpoint. For example:

```sh
curl -s localhost:3001/api/relational/library/query \
  -H 'Content-Type: application/json' \
  -d '{"sql": "SELECT title FROM books WHERE year = 1999", "trace": true}'

curl -s localhost:3001/api/document/library/query \
  -H 'Content-Type: application/json' \
  -d '{"query": "db.books.find({ year: 1999 }, { title: 1 }).explain()"}'
```

## Docs

- [Spec (`docs/spec.md`)](docs/spec.md): goals, storage model, functional requirements, trace format
- [Delivery plan (`docs/delivery-plan.md`)](docs/delivery-plan.md): milestones M0–M5 and the task list

## Track progress

- **Project board (public):** [DB Anatomy on GitHub Projects](https://github.com/users/CodeNerd-Utkarsh/projects/6), where every task moves Todo → In progress → Done
- [Milestones](https://github.com/CodeNerd-Utkarsh/db-anatomy/milestones) · [Issues](https://github.com/CodeNerd-Utkarsh/db-anatomy/issues)

## License

[MIT](LICENSE): free for anyone to use, change and share.
