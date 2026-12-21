# DB Anatomy

[![CI](https://github.com/CodeNerd-Utkarsh/db-anatomy/actions/workflows/ci.yml/badge.svg)](https://github.com/CodeNerd-Utkarsh/db-anatomy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**Dissect a database, one query at a time.** A local, visual playground with two small engines built for teaching:
a **relational** engine whose tables live in **Excel workbooks**, and a **document (non-relational)** engine
whose collections live in **JSON files**. Run a query, then step through it: which rows were read, which
were filtered out, whether an index was used, and what a foreign key or a transaction rollback prevented.

> **v1.0.0.** Everything in the [spec](docs/spec.md) is built except one stretch goal (isolation anomalies); the [release notes](docs/releases/v1.0.0.md) list each requirement and the issues that delivered it.

![Stepping through a scan: each row read, then kept or dropped by the filter](docs/images/trace.gif)

| | |
| --- | --- |
| ![A three-table join and its plan tree, with row counts on every edge](docs/images/explore-plan.png) | ![An index seek raced against a full scan of the same rows](docs/images/index-race.png) |
| **Explore**: a join and its plan, with the cost of every step | **Index**: a B+ tree seek against a full scan |
| ![A lesson step, checked: rows, index used and rows examined](docs/images/learn.png) | ![The same question asked of tables and of documents, side by side](docs/images/compare.png) |
| **Learn**: seven lessons, each step checked | **Compare**: one question, both ways |
| ![The library workbook's ER diagram in the light theme](docs/images/er-diagram-light.png) | |
| **Diagrams**: tables and foreign keys, drawn from `_schema` | |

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

## Lessons

**Learn** (top bar) walks through seven lessons, each a few steps on a sandbox copy of a sample, so nothing is saved:

1. Tables and keys
2. Scans and indexes
3. Joins
4. Transactions
5. Documents
6. Embed or reference
7. Relational vs document

Each step has a short text, a query to run (edit it as you like), and a check that says whether you got the expected outcome. Steps replay in order, so step 6 sees the table step 5 created.

A lesson is a folder in `lessons/`: a `lesson.json` and a Markdown file per step. Add a folder to add a lesson; no code changes.

```json
{
  "title": "Tables and keys",
  "model": "relational",
  "database": "library",
  "steps": [
    {
      "title": "The primary key finds one row",
      "text": "02-primary-key.md",
      "query": "SELECT name FROM members WHERE id = 7",
      "expect": { "rows": 1, "indexUsed": "members_pkey" }
    }
  ]
}
```

`expect` can check `ok`, `error` (a pattern), `constraint`, `rows`, `documents`, `count`, `firstRow`, `firstDocument` (the fields given), `indexUsed` (a name, `true` or `false`), `examinedAtMost`, `message` (a pattern) and `transaction` (`active`, `aborted`, `rolled back`…). A step can set `"model"` to run on the other engine. `npm test` runs every lesson and fails if a step doesn't meet its own check.

## Keyboard and presentation

Press **?** for the list of shortcuts. The main ones: **⌘/Ctrl+Enter** runs the query, **[** and **]** step through the trace, **P** plays it, **1**–**4** pick the Trace, Plan, Index and Transaction tabs, and **Alt+1**–**3** switch between Explore, Learn and Compare. Single keys don't fire while you're typing in the editor.

**Present** (or **F**) is for a projector: larger type, with the sidebar and status hidden (Learn mode keeps its lesson text). **Esc** leaves it. **T** switches between the light and dark themes.

Accessibility: everything works from the keyboard, and animations follow the OS *reduce motion* setting. `npm test` renders each main screen and its dialogs in jsdom and checks them with [axe-core](https://github.com/dequelabs/axe-core); `test/tokens.test.js` checks every theme colour pair for WCAG AA contrast.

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
- [Release notes for v1.0.0 (`docs/releases/v1.0.0.md`)](docs/releases/v1.0.0.md): every requirement, and the issues that delivered it
- Screenshots: `npm run capture` (with `npm run dev` running) retakes the images in `docs/images/` with a headless Chrome

## Track progress

- **Project board (public):** [DB Anatomy on GitHub Projects](https://github.com/users/CodeNerd-Utkarsh/projects/6), where every task moves Todo → In progress → Done
- [Milestones](https://github.com/CodeNerd-Utkarsh/db-anatomy/milestones) · [Issues](https://github.com/CodeNerd-Utkarsh/db-anatomy/issues)

## License

[MIT](LICENSE): free for anyone to use, change and share.
