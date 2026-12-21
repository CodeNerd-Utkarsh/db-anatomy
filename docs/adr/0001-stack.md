# ADR 0001: Tech stack

- **Status:** Accepted
- **Date:** 2026-12-21
- **Issue:** #1 · **Spec:** [§10 Open questions](../spec.md#10-open-questions)

## Context

DB Anatomy is a learning project. The codebase should be as easy to read as the app is to use, so we
favour plain JavaScript, few dependencies, and hand-written code where the code itself teaches something
(parsers, planner, B-tree, diagrams).

## Decision

**Plain JavaScript (ES modules) everywhere: Vite + React for the web app, Hono for the server.**

| Layer | Choice | Notes |
| --- | --- | --- |
| Language | JavaScript (ESM), no TypeScript | Shared shapes (the trace, §6) documented with JSDoc `@typedef`; `// @ts-check` optional for editor hints, no build step for it |
| Runtime | Node 24 LTS, npm | |
| Web app | **Vite + React** (`.jsx`) | Vite dev server with a proxy to the API |
| Server | **Hono** on `@hono/node-server` | Small, readable routing; binds to `localhost` (FR-API-3) |
| Engines | Plain JS modules in `engine/`, no I/O | Pure functions in → results + trace out; easy to test |
| SQL parser | Hand-written tokenizer + recursive descent | Good errors with line, column and hint (FR-REL-9) |
| Document query parser | Hand-written parser for the JS-like syntax | No `eval` (FR-DOC-8) |
| Excel I/O | ExcelJS, behind a small adapter | Hidden `_schema` / `_indexes` sheets; adapter allows swapping later |
| Files | `fs.watch` for external edits; write temp file + `rename` for atomic saves | FR-STO-4, FR-STO-5 |
| UI state | React state + context; a small store only if needed | |
| Diagrams | Hand-written SVG React components (plan tree, B-tree, ER) | Readable over clever |
| Query editor | Start with a `<textarea>` + highlight layer; adopt CodeMirror only if needed | FR-UI-2 |
| Styling | Plain CSS with design tokens as CSS variables; light/dark themes | NFR-UI |
| Tests | Vitest (engine unit tests + golden trace files) | NFR-TEST |
| Format / lint | Prettier + ESLint (default React config) | |

### Layout

```
engine/        relational/, document/, trace.js      # pure JS, shared by server and tests
server/        index.js (Hono app), routes/, files.js
web/           index.html, src/ (React components)    # Vite app
data/          relational/*.xlsx, document/<db>/
test/          *.test.js, golden/*.json
```

One `npm run dev` starts the Hono server and the Vite dev server together.

## Consequences

- No compile-time type checking; the trace contract is guarded by JSDoc and golden-file tests.
- Fewer ready-made UI widgets: more CSS and component work in M3/M5, but nothing hidden.
- OpenAPI (FR-API-4) is a small hand-written `openapi.json` rather than generated.
- React and Hono are new to the author: code should favour clarity and comments over shortcuts.
- ExcelJS (4.4.0) is no longer actively released and `npm audit` flags some of its dependencies.
  `uuid` is pinned to a fixed version through `overrides` in `package.json`. The `unzipper` advisory
  (Zip Slip) concerns extracting archives to disk, which ExcelJS does not do; newer `unzipper`
  versions break ExcelJS's reader, so it is left as is. All ExcelJS use is in `server/storage/xlsx.js`,
  so moving to another library later touches one file.
