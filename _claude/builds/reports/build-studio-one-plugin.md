# Build Studio: Plan Studio + Orchestrator + Pipeline in one plugin (pipeline wired, not built)

Branch `claude/build-studio-one-plugin` · hand build (Opus 5.5) · Dec 12 2026 · build log
`_claude/memory/docs/build-studio-one-plugin-log.md`.

Brett (voice, Dec 12 2026): "Put everything in one plug-in. The pipeline, Plan Studio, in the orchestrator, one
plug-in." … "a separate table for archives so they never come back" … "I only want actions that are available where the
mouse is clicked" … "any plan in Plan Studio, when it's built, its status is going to be planned" … "wire it up to use
the pipeline, just don't build it yet" … "Just make it sick, dude."

## What was built

| Goal | Done |
| --- | --- |
| 1. One plugin, one store | `apps/console-web/plugins/build-studio` (Plans, Orchestrator, Archive tabs + pipeline hook). One document `plugins/build-studio/store.json` → Postgres `build_studio_items` (one row per plan/build, one `status`) + `build_studio_steps`. No profiles, no second store, no JSON copies. Plan Studio 2.0 removed with its own uninstaller (`--all`). |
| 2. Archive table | `build_studio_archive` (RecordTable: id, kind plan / step / build-record, title, status then, source set, archived at / by, reason, the whole item in `extra`). Live reads never touch it (tested). Moves are one transaction: new **data-batch@1** in axf-data (`POST /v1/_batch`, SQLite + Postgres + staged engine), `data_store.batch()` in the console. |
| 3. Archive tab | Grid with search, source-set and kind filters, read-only drawer (notes, every step, the original record). Unarchive, Send to pending / queued / queued as emergency, Copy text, Delete forever (asks first). |
| 4. Statuses | `contract.json`: planned → pending / queued; pending → queued; queued → pending / planned (recall); failed → planned (re-plan). Emergency = front of the queue. splitting … landed, fix-pr, failed: pipeline only. Refusals tested both ways. |
| 5. Orchestrator, pipeline wired | Builds grid driven by status, toolbar filters (no tabs), steps under each row (expand), status badge, model, live timer, PR / CI / fix PRs, detail drawer with timeline. Pipeline contract `PIPELINE.md` + typed `server/pipeline.py` / `web/pipeline.ts`; `StubAdapter` answers until a real `build-pipeline@1` is provided (queued shows "Waiting for pipeline"). No runner, dispatcher, lander, cron, timer, watchdog or host service. |
| 6. Grids | Three-line rows (bigger header line, two smaller lines), hide / show columns and sort asc / desc from the header click or its menu, remembered per device; created / updated / sent / started / finished columns in Eastern time. |
| 7. Right-click | The page owns its menu (`web/ctxmenu.tsx`): only the actions of the thing under the pointer (plan, step, build, build step, archive row, column header, text box, tab bar, background); no app-wide items, no other plugins' entries, nothing greyed out. Submenus Send to…, Recall, Queue order, Priority, Model, Move, Add a step, Columns. Long-press on touch. |
| 8. Step + plan control | Add above / below / at the end, inline edit, done, reorder by drag (grip) and Alt+↑ / Alt+↓, move to another plan, remove with undo, archive one step; plans add / rename / notes / priority / model / duplicate / reorder / remove with undo. |
| 9. Text | Everything wraps; every multi-line box is an auto-growing text area; long notes in rows say how much more there is (no silent ellipsis). Phone and desktop shots below. |
| 10. Tests + CI | `test.py` (runs in local mode and in cutover against an in-process axf-data), axf-data SQLite + real Postgres tests for data-batch@1 and the new tables, console-control / help / toolbar / voice checks updated. |

## How each action is reached

Every menu item and button is a registered action `build-studio.<verb>:<args>` (40, all in the console-control
inventory as `function:build-studio.*`): REST `/api/console-control`, MCP `console_control_*`, `axf console`, voice
("run build studio send …"). Every server route is also a plugin command (plugin-commands@1, 29 commands: MCP
`build_studio_<id>`, REST `/api/plugins/build-studio/<route>`, CLI `axf build-studio <id>`). Voice: `POST say` ("new
plan X", "add step Y to X", "queue X", "send X as an emergency", "recall X", "archive X", "unarchive X", "rename X to Y",
"mark step N of X done", "remove X", "undo") and the wake-listener entries `build-studio/say`, `build-studio/undo`.
"Put it in a plan for later" (MCP `plan_park`, control@1 `planner.plans`) now lands in Build Studio as planned (plans@1
provided by `plans.mjs` and the server part).

## The pipeline contract (summary; full text `apps/console-web/plugins/build-studio/PIPELINE.md`)

- Takes: the queue from `GET pipeline/next` (emergency first, then queue order); hand-over through `adapter.accept(item)`
  / `adapter.recall(item)`.
- Reports: `POST pipeline/report {id, status?, note?, branch?, pr?, ci?, steps?, fixPr?, merged?}`; each status move is
  checked against `contract.json` → `pipeline`.
- Rules: parallel steps never share a file (`parallel_groups`); a fix goes out as its own PR (`fixPr`); retest only the
  steps a fix touches (`retest_steps`); stacked PRs (`pr.stackedOn`) land in order through one merge queue.
- Swap: a plugin provides `build-pipeline@1` with `status / accept / recall`; nothing in Build Studio changes.

## Import counts (the one-time archive import)

Dry run on the real files (Dec 12 2026, `BUILD_STUDIO_REAL=1 python3 apps/console-web/plugins/build-studio/test.py`):

| Set | File | Rows |
| --- | --- | --- |
| `live` | `/projects/amberx-axf/_data/plan-studio-2/tree.json` (the 100 live plans) | 100 plans + 3 loose items |
| `plan-tree-272` | `plan-tree-default-20261211.json` | 272 plans + 1 loose item |
| `plan-tree-nov29` | `plan-tree-hub-nov29-before-restore-20261211.json` | 190 plans + 1 loose item |
| `builds-2026-12-11` | `builds-tables-20261211.sql.gz` (`builds` + `build_steps` + `build_notes`) | 1,331 build records |

Ids are the source set + the original id, so a second run adds nothing (tested). Live run on the VPS: see the end of
this report (filled in after the merge).

## What's left for the real pipeline

The adapter itself (a plugin providing `build-pipeline@1`), the splitter that fills each step's `files`, the runner that
builds groups in parallel, CI watching, fix PRs, and the merge queue that lands stacked PRs — all reporting through
`pipeline/report`. Build Studio's side (queue, statuses, steps, PR / CI / fix PR display, timers) is done.

## Changes outside the plugin

- `services/axf-data`: data-batch@1 (`store.py`, `pg.py`, `engine.py`, `main.py`), tables `build_studio_items`,
  `build_studio_steps`, `build_studio_archive` (`tables.py`), tests (`test_store.py`, `test_pg.py`).
- `apps/console-web/server/data_store.py`: `batch()` + `Remote.meta() / batch()`.
- Plan Studio 2.0 removed; references moved to Build Studio: shared rule "Put it in a plan for later", plugins README,
  CONTROL.md, decisions, console-control tests, help intros, wake-listener voice catalog, MCP `plan_park` text,
  token-control planner docs and test, console e2e suite, page-toolbar voice fixture, JSON-writes baseline.
- Found red on main while running the full sweep (latent, CI scoping never ran it): text-threads had no default settings
  interface asset; generated with `settings-iface.mjs defaults --write`.

## Shots (mocked data, built console)

![Plans](build-studio-one-plugin/shots/plans-desktop.png)
![Plan menu](build-studio-one-plugin/shots/plans-menu-desktop.png)
![Step menu](build-studio-one-plugin/shots/step-menu-desktop.png)
![Orchestrator](build-studio-one-plugin/shots/orchestrator-desktop.png)
![Column menu](build-studio-one-plugin/shots/column-menu-desktop.png)
![Archive](build-studio-one-plugin/shots/archive-desktop.png)
![Phone: editor](build-studio-one-plugin/shots/editor-phone.png)
![Phone: orchestrator](build-studio-one-plugin/shots/orchestrator-phone.png)

## After the merge (VPS)

Dec 12 2026, after PR 1173 merged (c4c602540), CI green on run 48932627490:

- Live Plan Studio tree copied first: `/root/axf-archive/plan-tree-live-20261212-before-build-studio.json`; axf-data
  backup taken (`axf data backup`) before the cutover and import.
- axf-data rebuilt with the merged code (`deploy/install-data.sh`; my first run built it before `/opt/axf` was reset, so
  it ran twice): `/v1/_batch` and the `build_studio_*` tables are live. Console updated through
  `/usr/local/bin/axf-console-update`; it loads with no errors, `plan-studio-2` answers 404, the stub pipeline answers.
- `plugins/build-studio` moved local → shadow → cutover (an empty namespace has no local manifest, so an empty store
  document was seeded and migrated first). It is on Postgres only.
- Import: live 100 plans + 3 loose items, 272 + 1, 190 + 1, 1,331 build records = **1,898 rows in
  `build_studio_archive`**; a second run added 0. `build_studio_items` holds 0 rows: Plans starts empty.
- Smoke test on production: add → queue ("Waiting for pipeline") → archive → delete forever, each one transaction; the
  tables were back to 1,898 / 0 afterwards.
- Found: `token-control/test.mjs` (planner case) writes a "Control test plan" through plans@1 into the main checkout's
  data folder when run on the VPS (it did with Plan Studio 2.0 too). The one it wrote during this build was moved to
  `/root/axf-archive/build-studio-test-junk-store-20261212.json` before the cutover. Worth pointing that test at a
  scratch data dir.
