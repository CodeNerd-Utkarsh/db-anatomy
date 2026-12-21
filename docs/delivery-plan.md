# DB Anatomy: Delivery Plan

| | |
| --- | --- |
| **Version** | 0.1 · 2026-12-21 (draft) |
| **Spec** | [`spec.md`](spec.md) (requirement IDs referenced below) |
| **Tracking** | [Milestones](https://github.com/CodeNerd-Utkarsh/db-anatomy/milestones) · [Issues](https://github.com/CodeNerd-Utkarsh/db-anatomy/issues) · [Project #6 (public)](https://github.com/users/CodeNerd-Utkarsh/projects/6) |

This is a living document: update it in the same PR as any change to scope or order.
Stack: plain JavaScript, Vite + React and Hono ([ADR 0001](adr/0001-stack.md)).

## 1. Milestones

| Milestone | Goal (exit criteria) | Issues | Status |
| --- | --- | --- | --- |
| **M0 · Foundations** | Stack chosen; repo skeleton runs (`dev` starts server + UI); CI green; sample datasets committed as `.xlsx` and `.json` | #1–#6 | Done |
| **M1 · Relational engine** | SQL subset parses, plans and runs against a workbook; constraints enforced; writes persist; trace emitted | #7–#15 | In progress |
| **M2 · Document engine** | Mongo-style subset runs against JSON collections; indexes + explain; inferred shape; trace emitted | #16–#22 | Not started |
| **M3 · Visualization** | Grid, document tree, plan tree, step-through player, index view, ER diagram, diff view; open your own files | #23–#29, #47 | Not started |
| **M4 · Transactions + compare mode** | BEGIN/COMMIT/ROLLBACK with undo log; six paired compare scenarios | #30–#33 | Not started |
| **M5 · Lessons + polish** | Seven starter lessons; presentation mode; accessibility pass; README with screenshots; v1.0 tag | #34–#38 | Not started |

## 2. Task list (task N = issue #N)

### M0 · Foundations
1. Decide and record the tech stack (ADR in `docs/adr/0001-stack.md`). *Spec §10*
2. Repo skeleton: client, server and engine packages; one `dev` command. *NFR-RUN*
3. Design tokens and app shell layout (sidebar, editor, results and right panel). *FR-UI-1, NFR-UI*
4. CI: lint, typecheck, test. *NFR-TEST*
5. Sample datasets: Library, Shop and School as `.xlsx` (with `_schema` and `_indexes`) and as JSON. *§7, FR-CMP-1*
6. File access layer: list, load, atomic save, path-safety, and change detection. *FR-STO-1..5, NFR-SAFE*

### M1 · Relational engine
7. Workbook loader + schema validation diagnostics. *FR-STO-3, §4.1*
8. SQL tokenizer + parser (subset) with good error messages. *FR-REL-9*
9. DDL: CREATE/DROP TABLE and INDEX. *FR-REL-1*
10. INSERT / UPDATE / DELETE with constraint enforcement. *FR-REL-2, 6, 7*
11. SELECT: scan, filter, project, sort, limit, distinct. *FR-REL-3*
12. Joins (nested loop + hash) and aggregates. *FR-REL-4, 5*
13. In-memory B-tree index + planner (index seek). EXPLAIN. *FR-REL-8*
14. Trace format v1 (shared with M2) + golden tests. *§6, FR-API-2*
15. Query API endpoints. *FR-API-1, 3, 4*

### M2 · Document engine
16. Collection loader, `_id` generation and `_meta.json`. *§4.2*
17. Query language parser (JS-like) or form builder. *FR-DOC-8*
18. find / projection / sort / limit with operators and dot-paths. *FR-DOC-2*
19. insert / update operators / delete / upsert. *FR-DOC-1, 3, 4*
20. Aggregation pipeline incl. `$lookup` and `$unwind`. *FR-DOC-5*
21. Indexes + explain (COLLSCAN or IXSCAN). *FR-DOC-6*
22. Inferred-shape analysis. *FR-DOC-7*

### M3 · Visualization
23. Data grid + document tree/raw JSON views. *FR-VIS-1, 2*
24. Query editor: highlighting, autocomplete, history. *FR-UI-2, 3*
25. Plan tree component. *FR-VIS-4*
26. Step-through player (replays a trace over the grid, tree and plan). *FR-VIS-3*
27. Index visualizer (B-tree seek compared with a scan). *FR-VIS-5*
28. ER diagram + document relationship diagram. *FR-VIS-6, 7*
29. Diff view + cost counter. *FR-VIS-8, 9*
47. Open your own Excel and JSON files, edited in place (added 2026-12-21; numbered by its issue). *FR-STO-7*

### M4 · Transactions + compare mode
30. Relational transactions with undo log + timeline. *FR-TXN-1, 2, 4*
31. Document atomicity demo + simulated session. *FR-TXN-3*
32. Compare mode layout + scenarios 1–3. *FR-CMP-2, 3*
33. Compare scenarios 4–6. *FR-CMP-2, 3*

### M5 · Lessons + polish
34. Lesson format + runner. *FR-LRN-1, 3*
35. Seven starter lessons. *FR-LRN-2*
36. Themes + presentation mode + shortcuts. *FR-UI-4, 5*
37. Accessibility + reduced-motion pass; empty, loading and error states. *NFR-A11Y, FR-UI-6*
38. README screenshots and GIFs; v1.0 release. *NFR-DOCS*

Stretch: FR-TXN-5 (isolation anomalies), §9 ideas.

## 3. Order

```mermaid
flowchart LR
  M0["M0 Foundations"] --> M1["M1 Relational"] --> M3["M3 Visualization"]
  M0 --> M2["M2 Document"] --> M3
  M3 --> M4["M4 Txn + Compare"] --> M5["M5 Lessons + polish"]
```

M1 comes before M2 because it fixes the trace format (#14), which M2 reuses. A thin UI slice (#23 grid) may
be pulled forward into M1 so there is something to look at early.

## 4. Working agreement

- One issue per branch (`<area>/<issue>-<slug>`), squash-merged with the GitHub noreply email.
- Each PR names the FR IDs it covers; the board moves Todo → In progress → Done.
- Slow pace: finish one issue, review it together, then start the next.
