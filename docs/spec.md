# DB Anatomy: how relational and non-relational databases work

> Started 2026-12-21. Spec version 0.1 (draft). Stack: JavaScript, Vite + React, Hono ([ADR 0001](adr/0001-stack.md)).

## 1. Problem

Most people learn databases through one of two routes. The first is a real engine (PostgreSQL, MongoDB), where
everything interesting happens out of sight. The second is slides, which show a B-tree once and never again.
Neither lets you watch a query work: which rows it reads, why an index helps, what a foreign key stops,
or why a document database lets two records have different shapes.

**DB Anatomy** is a small, local, visual database playground. It has two engines, built for teaching:

- A **relational engine** that stores its data in **Excel workbooks** (`.xlsx`). You can open the
  files in Excel and see the tables as rows and columns.
- A **document (non-relational) engine** that stores its data in **JSON files**. You can open those in any editor
  and see the documents.

Every operation can run **step by step**, with a visual trace of what the engine did. A **compare mode**
runs the same question against both models, side by side.

## 2. Audience

1. **Learners**, including the author: people who want to understand the internals by watching them.
2. **Teachers and presenters**: people who need a clean, professional screen to demonstrate concepts live.

## 3. Goals and non-goals

### Goals

1. Run a useful subset of SQL against Excel-backed tables, with real constraints (PK, FK, UNIQUE, NOT NULL).
2. Run a useful subset of document queries (Mongo-style) against JSON-backed collections.
3. **Show the work.** Every query produces a trace: plan tree, rows or documents touched, and the index used or ignored.
4. Make the classic trade-offs visible: normalization or embedding, joins or `$lookup`, schema-on-write or schema-on-read, full scan or index seek, and a transaction committed or rolled back.
5. Keep the files on disk as the single source of truth. When you edit a workbook in Excel, the app reflects the change.
6. A professional, polished UI that is good enough to present on a projector.
7. A lightweight local server: one command to start, with no database installed.

### Non-goals (v1)

- Media, blobs, binary data, vector embeddings, full-text search.
- Performance comparable to a real engine. Tables are small (see NFR-PERF).
- Full SQL or full MongoDB query compatibility. Only the documented subset.
- Multi-user concurrency, authentication, network replication or sharding. Simulated concurrency is a stretch item (FR-TXN-5).
- Hosting as a public multi-tenant service.

## 4. Storage model (the learning core)

### 4.1 Relational: one workbook is one database

| Database concept | Stored as |
| --- | --- |
| Database | One `.xlsx` workbook in `data/relational/` (e.g. `library.xlsx`) |
| Table | One worksheet. The sheet name is the table name |
| Columns | Row 1 of the sheet holds the column names |
| Rows | Rows 2…n, with one cell per column |
| Schema (types, PK, FK, UNIQUE, NOT NULL, DEFAULT) | A hidden sheet `_schema`, with one row per column: `table, column, type, pk, unique, not_null, default, fk_table, fk_column, on_delete` (`RESTRICT` or `CASCADE`) |
| Indexes | A hidden sheet `_indexes`, with one row per index: `name, table, columns, unique`. The index structure itself is built in memory at load time; it is not stored |
| Transaction log | Not stored. It is kept in memory and shown in the UI |

Supported column types: `INTEGER`, `REAL`, `TEXT`, `BOOLEAN`, `DATE` (ISO 8601). `NULL` is an empty cell.

`data/` is a local working copy and is not committed: the server creates it from the bundled samples (`samples/`) on first run, and `npm run samples` resets it.

### 4.2 Non-relational: one folder is one database

| Database concept | Stored as |
| --- | --- |
| Database | One folder in `data/document/` (e.g. `library/`) |
| Collection | One `.json` file holding an array of documents (e.g. `books.json`) |
| Document | A JSON object, with a mandatory `_id` (generated if missing) |
| Nested data | Objects and arrays inside a document (embedding) |
| Reference | A field that holds another document's `_id` (referencing) |
| Indexes | `_meta.json` in the folder: `{ "indexes": [{ "collection", "fields", "unique" }] }` |
| Optional validation | `_meta.json` → `validators` (a small JSON-Schema subset), off by default to show schema-on-read |

Supported value types: string, number, boolean, null, ISO date string, object, array.

## 5. Functional requirements

IDs are referenced from `delivery-plan.md` and from GitHub issues.

### FR-STO: Storage and files

- **FR-STO-1** List the databases found in `data/relational/*.xlsx` and `data/document/*/`.
- **FR-STO-2** Create, rename and delete a database from the UI. Deleting asks for confirmation.
- **FR-STO-3** Load a workbook or folder into the engine. Report problems (missing header, a type mismatch in a cell, an orphan FK) as diagnostics, never as a crash.
- **FR-STO-4** Persist every committed write back to the file, atomically: write a temp file, then rename it.
- **FR-STO-5** Detect external edits (file modified time) and offer to reload.
- **FR-STO-6** Reset any database to its bundled sample state.
- **FR-STO-7** Open your own files from your computer and work on them in place. A local **Open file…** dialog (served by the server, so it works in any browser) picks an `.xlsx` workbook, where each sheet name is a table, or a folder of `.json` files, where each file name is a collection. The server remembers opened paths in a registry and reads and writes only those, with the same atomic saves. A rewrite keeps the data, but not Excel formatting such as bold headers or column widths, and JSON files are saved pretty-printed. Writes land in the original files, and external edits are detected (FR-STO-5). A workbook without `_schema` loads with types inferred from its values; the first save adds the hidden `_schema` and `_indexes` sheets (or `_meta.json`). Note: Excel doesn't reload a file changed on disk, so reopen it there to see the app's writes; most code editors reload JSON automatically.

### FR-REL: Relational engine (SQL subset)

- **FR-REL-1 DDL:** `CREATE TABLE` (with `PRIMARY KEY`, `FOREIGN KEY … REFERENCES`, `UNIQUE`, `NOT NULL`, `DEFAULT`), `DROP TABLE`, `CREATE [UNIQUE] INDEX`, `DROP INDEX`.
- **FR-REL-2 Insert:** `INSERT INTO t (cols) VALUES (…), (…)`.
- **FR-REL-3 Select:** `SELECT` with column list or `*`, aliases, `WHERE` (comparison, `AND/OR/NOT`, `IN`, `LIKE`, `BETWEEN`, `IS [NOT] NULL`), `ORDER BY`, `LIMIT/OFFSET`, `DISTINCT`.
- **FR-REL-4 Joins:** `INNER JOIN` and `LEFT JOIN` on equality, across up to 3 tables.
- **FR-REL-5 Aggregates:** `COUNT, SUM, AVG, MIN, MAX` with `GROUP BY` and `HAVING`.
- **FR-REL-6 Update/Delete:** `UPDATE … SET … WHERE`, `DELETE FROM … WHERE`.
- **FR-REL-7 Constraints:** enforce PK, UNIQUE, NOT NULL, type and FK (on insert, update and delete; `ON DELETE RESTRICT` by default, `CASCADE` optional). A violation returns a clear error and highlights the offending row and the constraint.
- **FR-REL-8 Planner:** produce a plan tree from operators `TableScan`, `IndexSeek`, `Filter`, `NestedLoopJoin`, `HashJoin`, `Sort`, `Aggregate`, `Project` and `Limit`. Use an index when a `WHERE` equality or range matches its leading column. `EXPLAIN <query>` shows the plan without running it.
- **FR-REL-9 Errors:** syntax errors give the line, column and a hint.

### FR-DOC: Document engine (Mongo-style subset)

- **FR-DOC-1 Insert:** `insertOne`, `insertMany`.
- **FR-DOC-2 Find:** `find(filter, projection)` with `$eq $ne $gt $gte $lt $lte $in $nin $exists $and $or $not`, dot-paths into nested objects, and array element matching. Also `sort`, `limit` and `skip`.
- **FR-DOC-3 Update:** `updateOne` and `updateMany` with `$set $unset $inc $push $pull`, plus `upsert`.
- **FR-DOC-4 Delete:** `deleteOne`, `deleteMany`.
- **FR-DOC-5 Aggregate:** pipeline stages `$match $project $group $sort $limit $unwind $lookup $count`.
- **FR-DOC-6 Indexes:** `createIndex` and `dropIndex` on single or compound fields, and unique. `explain()` shows `COLLSCAN` or `IXSCAN` with documents examined and returned.
- **FR-DOC-7 Shape:** an inferred-schema view per collection, listing every field path, its types, and the percentage of documents that have it.
- **FR-DOC-8 Input:** queries are typed in a JS-like syntax (`db.books.find({ year: { $gt: 2000 } })`) or built with a form.

### FR-TXN: Transactions and consistency

- **FR-TXN-1** Relational `BEGIN / COMMIT / ROLLBACK`. Writes inside a transaction stay in memory until commit, and an undo log is visible.
- **FR-TXN-2** A failing statement inside a transaction marks it aborted. The demo shows atomicity: nothing reaches the file.
- **FR-TXN-3** Document engine: single-document writes are atomic; multi-document writes are not, unless `session` is used (a simulated multi-document transaction), to teach the difference.
- **FR-TXN-4** Visual timeline of a transaction's statements and their effects.
- **FR-TXN-5** *(Stretch)* Two simulated sessions side by side, to show isolation anomalies (dirty read, lost update) at different isolation levels.

### FR-VIS: Visualization (the point of the project)

- **FR-VIS-1 Data grid:** a table view of any table or collection, with sticky headers, type badges, PK and FK icons, and NULL shown distinctly.
- **FR-VIS-2 Document view:** a collapsible tree and a raw JSON view, with differing shapes highlighted.
- **FR-VIS-3 Step-through execution:** play, pause and step through a query. Each step highlights the rows or documents the current operator reads, keeps or discards. Speed is adjustable.
- **FR-VIS-4 Plan tree:** the operator tree, with row counts flowing along the edges and the active operator highlighted during a step-through.
- **FR-VIS-5 Index view:** an animated B-tree (or sorted index for small sets) for a chosen index. A seek is shown descending the tree; a scan is shown walking every row.
- **FR-VIS-6 Schema diagram (ER):** tables as boxes, FKs as arrows, generated from `_schema`.
- **FR-VIS-7 Document relationship diagram:** collections, with embedded and referenced links drawn differently.
- **FR-VIS-8 Diff view:** after a write, show which cells or fields changed (before and after).
- **FR-VIS-9 Cost counter:** for every query, rows or documents examined compared with returned, index used (yes or no), and time taken.

### FR-CMP: Compare mode

- **FR-CMP-1** A bundled dataset modeled both ways: normalized tables in the workbook, and embedded plus referenced documents in JSON.
- **FR-CMP-2** Paired scenarios, with the equivalent SQL and document query side by side. Each runs with both traces visible. At least:
  1. Read one entity with its children (a join, compared with one embedded read).
  2. Update a value that appears in many places (one row, compared with many duplicated copies: an update anomaly).
  3. Add a new optional attribute (`ALTER`/schema change, compared with just writing it).
  4. Many-to-many relationship (junction table, compared with an array of references and `$lookup`).
  5. Enforce integrity (FK error, compared with an orphaned reference that nothing stops).
  6. Aggregate report (`GROUP BY`, compared with `$group`).
- **FR-CMP-3** Each scenario ends with a short "what this shows" note.

### FR-LRN: Guided lessons

- **FR-LRN-1** A lesson is a sequence of steps. Each step has explanatory text, a prefilled query, and an expected outcome.
- **FR-LRN-2** Starter lessons: Tables and keys · Joins · Indexes · Transactions · Documents and embedding · Schema flexibility · Relational vs document.
- **FR-LRN-3** Lessons are Markdown and JSON files in the repo, so new lessons need no code.

### FR-UI: Application shell

- **FR-UI-1** Layout: a left sidebar (databases, tables or collections, lessons), a centre editor with results, a right panel (trace, plan, index), all resizable.
- **FR-UI-2** Query editor with syntax highlighting, autocomplete for table, column and field names, and run with Ctrl/Cmd+Enter.
- **FR-UI-3** Query history per database, with rerun.
- **FR-UI-4** Light and dark themes, plus a presentation mode with a larger font and hidden chrome.
- **FR-UI-5** Keyboard shortcuts for run, step and switching panels.
- **FR-UI-6** Empty, loading and error states for every panel, with no blank screens.

### FR-API: Server

- **FR-API-1** A REST (JSON) API: list databases, load a database, run a query (optionally with a trace), explain, reset, and file status.
- **FR-API-2** The engines run on the server. The client gets results plus a serialisable **trace** (an ordered list of step events) that it replays for animation.
- **FR-API-3** Binds to `localhost` only, by default.
- **FR-API-4** An OpenAPI description for the API.

## 6. Trace format (shared contract)

Both engines emit the same shape, so one set of visual components can replay either:

```json
{
  "version": 1,
  "engine": "relational",
  "query": "SELECT …",
  "plan": { "id": "n1", "op": "Filter", "detail": "year > 2000", "children": [ … ] },
  "steps": [
    { "node": "n2", "kind": "read",    "ref": { "table": "books", "row": 4 } },
    { "node": "n1", "kind": "discard", "ref": { "table": "books", "row": 4 }, "reason": "year = 1998" },
    { "node": "n1", "kind": "emit",    "ref": { "table": "books", "row": 5 } }
  ],
  "truncated": false,
  "stats": { "examined": 12, "returned": 5, "indexUsed": null, "ms": 1.8, "nodes": { "n1": { "rowsIn": 12, "rowsOut": 5 } } }
}
```

Version 1 is fixed (M1). Its JSON Schema is [`docs/schema/trace-v1.json`](schema/trace-v1.json) and the code side is `engine/trace.js`. Every trace also carries `version`, `truncated` (steps stopped at the 5,000 cap; the query and stats are still complete) and per-node stats (`rowsIn`, `rowsOut`, join `comparisons`, index `seek` path). Step kinds: `read`, `emit`, `discard` (with a `reason`) and `seek` (the B+ tree nodes walked). A joined pair or a group uses `refs` (several rows) instead of `ref`. Document traces use `{ "collection", "id" }` refs. Golden files in `test/golden/` pin the traces of representative queries.

## 7. Sample datasets

All fictional and free to publish.

- **Library** (primary, used in compare mode): authors, books, members, loans, book_authors (many-to-many).
- **Shop**: customers, products, orders, order_items. Good for aggregates and transactions.
- **School**: students, courses, enrollments. Good for many-to-many and lessons.

Each dataset is about 20–500 rows per table, so the step-through stays watchable.

## 8. Non-functional requirements

- **NFR-PERF** Tables up to 10,000 rows. A query without a trace runs in under 200 ms; trace capture is capped (e.g. 5,000 steps) with a "trace truncated" notice.
- **NFR-UI** A professional, consistent design system: one type scale, spacing scale, and colour tokens; accessible contrast (WCAG 2.1 AA); responsive from 1280 px wide upward; usable on a projector.
- **NFR-A11Y** Full keyboard navigation; animations respect `prefers-reduced-motion`.
- **NFR-RUN** `git clone` → install → one command → app opens. No external database, Docker optional.
- **NFR-TEST** Engines have unit tests per FR, plus golden-file tests for traces. CI runs lint, typecheck and tests on every PR.
- **NFR-SAFE** The server reads and writes only inside `data/` and the files the user explicitly opened (FR-STO-7), so file names cannot escape them (path traversal).
- **NFR-DOCS** README with screenshots or GIFs; each FR traceable to issues.

## 9. Out of scope / later ideas

- Key-value and graph models (a possible M6: a "Redis-like" and a "graph" tab).
- Write-ahead log and crash-recovery visualisation.
- Query optimiser cost model (join order).
- Exporting a lesson as a shareable static page.

## 10. Open questions

1. ~~**Tech stack:**~~ Decided 2026-12-21: plain JavaScript, **Vite + React** web app, **Hono** server. See [ADR 0001](adr/0001-stack.md).
2. ~~**Name:**~~ Decided 2026-12-21: **DB Anatomy** (repo `db-anatomy`).
3. ~~**License:**~~ Decided 2026-12-21: **MIT**, open to all.
4. ~~**User files (FR-STO-7):**~~ Decided 2026-12-21: **v1**, editing the user's own files in place (issue #47).
5. **Trace size:** is a cap of 5,000 steps right for smooth animation?
