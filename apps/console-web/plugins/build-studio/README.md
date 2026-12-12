# Build Studio (build-studio@1, plans@1; uses build-pipeline@1)

Plans, the orchestrator and the archive in **one plugin and one store** (Brett, Dec 12 2026: "put everything in one
plug-in. The pipeline, Plan Studio, and the orchestrator, one plug-in."). Replaces Plan Studio 2.0.

| Part | Where |
| --- | --- |
| Statuses and who may move them | `contract.json` (read by the server and the page) |
| Model: plans, steps, undo, send / recall, queue, pipeline reports | `server/model.py` |
| Store: one document + the archive table, moves in one transaction | `server/store.py` |
| Pipeline hook (wired, not built) | `server/pipeline.py`, `web/pipeline.ts`, [PIPELINE.md](PIPELINE.md) |
| One-time archive import | `server/importer.py`, route `import` |
| REST / MCP / CLI | `server/__init__.py` (plugin-commands@1: every route is a command) |
| Page: Plans, Orchestrator, Archive tabs | `web/` (`page.tsx`, `plans.tsx`, `orchestrator.tsx`, `archive.tsx`) |
| Right-click menus (only the target's actions) | `web/ctxmenu.tsx`; every item is a `build-studio.*` action |
| Self-test | `python3 apps/console-web/plugins/build-studio/test.py` (CI) |

## Data (no JSON files of its own; data-store@1 → axf-data Postgres tables)

- `plugins/build-studio/store.json` → `build_studio_items` (one row per plan or build, one `status`) and
  `build_studio_steps` (one row per step); the undo list sits in `store_heads`.
- `plugins/build-studio/archive/<id>.json` → `build_studio_archive` (one row per archived plan, step or old build
  record: id, kind, title, status then, source set, archived at / by, reason, the whole item). Nothing that loads live
  data reads it.
- A move between the two (archive, unarchive, send from the archive) is one **data-batch@1** write (`POST /v1/_batch`
  on axf-data): both keys land in one Postgres transaction or neither does.
- The namespace starts in `local` mode like every new one; cut it over with
  `node framework/cli/data-mode.mjs set plugins/build-studio cutover` once axf-data has the tables.

## Statuses

A new plan is **planned**. planned → **pending** or straight → **queued**; pending → queued; anything not started
(pending, queued) can be recalled to planned (queued → pending too); a failed build is re-planned. An emergency send goes
to the front of the queue. splitting, building, testing, built, fix-pr, landing, landed and failed are set only by the
pipeline's reports (PIPELINE.md).

## The one-time archive import

```bash
curl -X POST …/api/plugins/build-studio/import -d '{"sources": [
  {"set": "live",              "path": "/projects/amberx-axf/_data/plan-studio-2/tree.json", "format": "plan-tree"},
  {"set": "plan-tree-272",     "path": "<copy of plan-tree-default-20261211.json>",          "format": "plan-tree"},
  {"set": "plan-tree-nov29",   "path": "<copy of plan-tree-hub-nov29-before-restore-20261211.json>", "format": "plan-tree"},
  {"set": "builds-2026-12-11", "path": "<copy of builds-tables-20261211.sql.gz>",           "format": "builds-dump"}]}'
```

`dryRun: true` counts without writing. Idempotent: every row's id is its source set + the original id, so a second run
adds nothing. Counts on Dec 12 2026: live 100 plans (+3 loose items), 272 (+1), 190 (+1), 1,331 build records.
