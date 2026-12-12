# Build Studio (one plugin) — build log

Branch `claude/build-studio-one-plugin`. Hand build (Opus 5.5), no orchestrator runs. Brief: Plan Studio + Orchestrator +
pipeline hook in one plugin, one store, a separate archive table, pipeline wired but not built.

## NEEDS BRETT

(nothing yet)

## Goals (re-read every 20 min and before every commit)

1. One plugin `build-studio`: Plans / Orchestrator / Archive tabs + pipeline hook; one store (Postgres), one status field.
2. Separate archive table; one-time idempotent import (100 live, 272, 190, old build records); one-transaction moves.
3. Archive tab: list, search, filter (source set, kind), read-only open; Unarchive, Send to Pending/Queued, Delete forever.
4. Statuses: planned → pending | queued; pending → queued; recall to planned; emergency jumps the queue.
5. Orchestrator tab wired, pipeline NOT built: builds grid, steps, badges, model, timers, PR link, drawer; contract + stub adapter.
6. Grids: 3-line rows, hide/show + sort columns (remembered), Eastern date/time columns.
7. Right-click: only the target's actions; Send to… / Recall / Archive submenus; all are console-control commands.
8. Step + plan control: add anywhere, inline edit, remove with undo, reorder (drag + keys), move to plan, mark done.
9. Word-wrap everything, auto-growing multi-line text areas, no silent ellipsis.
10. Tests + CI green. 11. Report `_claude/builds/reports/build-studio-one-plugin.md`.

## Log (UTC)

- 04:02 — Started: read Claude settings, plan-studio-2 plugin, references to it. Why: orient before building. Result: plan-studio-2 is referenced by ~20 framework/CI files (data-tables, console-commands, CONTROL.md, help check, android.yml) that must be fixed when it goes.
- 04:07 — Design: live plans+builds = one document plugins/build-studio/store.json (DocTable → build_studio_items + build_studio_steps); archive = RecordTable build_studio_archive (one key per row, plugins/build-studio/archive/<id>.json); moves = new data-batch@1 (one transaction across keys) in axf-data + data_store.batch(); own target-only context menu (MenuList) because the console host always adds lead/strip/search items. Sources: live 100 plans (hub tree.json), 272 (plan-tree-default), 190 (hub nov29), 1331 builds (builds-tables sql dump). Why: brief goals 1-2, 7; 30 MB of archive can't be one record. <!-- axf-plugin:build-studio -->
- 04:12 — axf-data: data-batch@1 (POST /v1/_batch, SQLite + Postgres + engine), build_studio_items/_steps/_archive tables, tests (SQLite + a real Postgres 16) all green; console data_store.batch(). Next: the plugin (contract, server, web). Why: goal 1-2.
- 04:20 — Server part done: model.py (contract.json statuses), store.py (one doc + archive keys, data-batch moves), pipeline.py (build-pipeline@1 + stub), importer.py, routes, test.py — all ok in local and cutover mode; real counts 100/272/190/1331. Next: web UI. Re-read goals: on track (grids/menus/text still to do).
- 04:31 — Web UI written (page/plans/orchestrator/archive/menu/parts/api/css, 3 toolbar assets); console tsc clean. Next: remove plan-studio-2 via its uninstaller (dry run first) and fix every reference. Goals re-read: on track.
- 04:36 — plan-studio-2 removed with its own uninstaller (--all); references rewritten (rule, README, CONTROL.md, decisions, console-control tests, help intros, wake-listener voice, MCP plan_park text, token-control planner + test); local CI sweep running: fixed toolbar role, page head, toolbar handlers (literal), voice fixture, help coverage. Goals re-read: on track; still owed: report, THREADS, shots, PR.
- 04:46 — Shots taken (built console, mocked data): wrap bug found (textarea.fx-input white-space: pre beat my class) and fixed; menus show only target actions. Report + THREADS row written. Next: commit, push, PR, CI. Goals re-read: all 11 covered in code; VPS import still owed.
- 04:47 — Pushed claude/build-studio-one-plugin, PR #1173; CI dispatched (run 48932627490, broker push started none). VPS plan after merge: axf-data installer (tables + /v1/_batch), console via /usr/local/bin/axf-console-update (a bare reset would make the cron skip the rebuild), cut plugins/build-studio over, back up, import.
- 05:19 — Merged #1173 (CI green). VPS: axf-data rebuilt (twice: first build ran before the reset), console updated, plugins/build-studio cut over to Postgres, backup taken, import 1,898 rows (100/272/190 + 5 loose, 1,331 builds), rerun adds 0, Plans empty, production smoke test passed. Done.
