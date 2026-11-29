# Autonomous fixer watch page (live console UI)

Build `autonomous-fixer-watch-page-live-console` (B-3400, Pipeline 2.0, six steps, Fable). Final report, step s6,
Nov 29 2026. PR #960 (branch `lander/autonomous-fixer-watch-page-live-console`).

## Result

Builds → Fixer Watch is one console page that follows the autonomous VPS fixer live, with no refresh. All six parts
of the brief are built. The design is in UI Review as item `r-20261129-b9dd1ade` (17 pictures, desktop and phone,
three layout options) and is **waiting there: the PR must not merge until it is approved**.

Until a fixer source is set up on the VPS the page says it is waiting for a run, and Systems check shows a
"Fixer Watch" item with the exact settings to add (see "Needs Brett").

## What was built

| Step | What | Where |
|---|---|---|
| s1 | fixer-run@1, the contract for the live stream of one fixer run: the event envelope, 11 event kinds, ordering by `seq`, transport and resume, the folded document | `framework/spec/FIXER-RUN.md`, `framework/schemas/fixer-run.json` |
| s2 | The reference reducer: fold (`step`, `reduce`, `replay`, `snapshotOf`), the views the page draws (`tree`, `flatRows`, `planCosts`, `totals`, `healthOf`), strict validation for emitters | `framework/core/fixer-run.mjs` |
| s3 | The golden fixture and its check; the Kotlin twin recorded as a deferred gap | `framework/spec/fixtures/fixer-run.json`, `framework/spec/check-fixer-run.mjs`, `framework/spec/PORTING.md` |
| s4 | The plugin: the page, the server part (ingest, Python port of the reducer, health, routes, kill switch), settings, commands, help, alerts, CLI, self-test, browser test, three layouts, a Systems check item | `apps/console-web/plugins/fixer-watch/` |
| s5 | Table `fixer_run_events`: one row per event, unique on run id + seq; no JSON data file | `services/axf-data/tables.py`, `services/axf-data/test_pg.py`, `framework/schemas/data-store-paths.json`, `framework/spec/DATA-INVENTORY.md` |
| s6 | All tests and checks on the six steps together, three small fixes, this report, the THREADS row, the PR text | this file, `_claude/THREADS.md` |

### The six parts of the brief

| Part | Built as |
|---|---|
| 1. Terminal tab | The session's raw output as it is written. Follows the newest line; "Load earlier output" when there is more; copy output |
| 2. Plain English tab | One line per thing the fixer does, in everyday words. Uses the fixer's own summary when it gives one, otherwise a template per event kind. No commands or paths |
| 3. Plan tree | Every plan is added as it is made. Decisions and actions indent under what caused them. Live badge on every row (running, passed, failed, skipped), rolled up to the parent. Twisty per branch, Expand all, Collapse all, Go to running. Right-click menu: details, show in terminal, expand, expand everything under it, collapse, expand all, collapse all, copy (title, commands, output, row id). One click opens a row's details inline. Arrow-key navigation |
| 4. Timer | Total runtime, time on the current action, time left in the cap (turns to the warning look when low) |
| 5. Cost meter | Dollars and tokens so far, tokens by price class, the spend cap when there is one; cost on every row of the tree and the total per plan |
| 6. Health strip | CPU, memory, disk free, and the kill switch. The switch asks for a reason and stops nothing until it is confirmed |

Everything on the page is one document folded from one stream, so the tabs and the strips cannot disagree. A dropped
connection resumes from the last event it saw (`Last-Event-ID`), and the page stops following when the run ends.

## How each part is reached

Three routes into everything, all generated from what the plugin already has:

- **Plugin commands** (plugin-commands@1): REST `/api/control/fixer-watch/<command>`, MCP tool
  `fixer-watch_<command>`, CLI `axf fixer-watch <command> [--field value]`.
- **Console control** (console-control@1) for anything on the open page by its address: REST
  `POST /api/console-control`, MCP `console_control` (`console_focus`, `console_press`, `console_set`), CLI
  `axf console <verb> <address>`.
- **Voice** (AmberX): the assistant runs the same MCP tools, so every row below that has an MCP entry can be asked
  for in words. This build adds no fixed phrase list; the phrases in the table are examples of what maps onto the
  tool named beside them.

The plugin's own REST routes are under `/api/plugins/fixer-watch/`, and the same reads work from a terminal with
`node apps/console-web/plugins/fixer-watch/fixer-watch.mjs` (`AXF_CONSOLE_URL`, `AXF_TOKEN`).

| Part | Deep link | REST | MCP | CLI | Voice |
|---|---|---|---|---|---|
| The page | `view:fixer-watch` | `POST /api/control/fixer-watch/open` | `fixer-watch_open` | `axf fixer-watch open` | "open Fixer Watch" |
| Run picker and run state | `view:fixer-watch/status:fixer-watch.run` | `GET /api/plugins/fixer-watch/runs`, `GET …/run/<id>/state` (`<id>` may be `current`) | `fixer-watch_runs`, `fixer-watch_state` | `axf fixer-watch runs`, `axf fixer-watch state --run_id current`; `fixer-watch.mjs runs`, `state` | "what is the fixer doing", "list the fixer runs" |
| Terminal tab | `view:fixer-watch/tab:fixer-watch.tabs=terminal` (pane `pane:fixer-watch.terminal`) | `POST /api/control/fixer-watch/tab` `{args:["terminal"]}`; the output itself: `GET …/run/<id>/events?kinds=output`, live: `GET …/run/<id>/stream` | `fixer-watch_tab`, `fixer-watch_events` | `axf fixer-watch tab --args terminal`; `fixer-watch.mjs watch --raw` | "show the fixer's terminal" |
| Plain English tab | `view:fixer-watch/tab:fixer-watch.tabs=plain` (pane `pane:fixer-watch.plain`) | `POST /api/control/fixer-watch/tab` `{args:["plain"]}`; the lines: `GET …/run/<id>/events?kinds=say` | `fixer-watch_tab`, `fixer-watch_events` | `axf fixer-watch tab --args plain`; `fixer-watch.mjs watch --plain` | "show the fixer in plain English" |
| Plan tree | `view:fixer-watch/tab:fixer-watch.tabs=tree` (pane `pane:fixer-watch.tree`) | `POST /api/control/fixer-watch/tab` `{args:["tree"]}`; the tree: `GET …/run/<id>/state` | `fixer-watch_tab`, `fixer-watch_state` | `axf fixer-watch tab --args tree`; `fixer-watch.mjs tree` | "show the fixer's plan tree" |
| A row of the tree | `row:fixer-watch.<row id>` | `POST /api/control/fixer-watch/select` `{args:["<row id>"]}` | `fixer-watch_select` | `axf fixer-watch select --args <row id>` | "select the failed step" |
| Collapse / expand a branch | `row:fixer-watch.<row id>` | `POST /api/control/fixer-watch/expand`, `collapse`, `expand-below` | `fixer-watch_expand`, `fixer-watch_collapse`, `fixer-watch_expand-below` | `axf fixer-watch expand --args <row id>` | "expand that branch", "collapse it" |
| Collapse all / expand all / go to running | `toolbar:fixer-watch/button:expand-all`, `…/button:collapse-all`, `…/button:running` | `POST /api/control/fixer-watch/expand-all`, `collapse-all`; `POST /api/console-control/toolbars/fixer-watch/press` `{button}` | `fixer-watch_expand-all`, `fixer-watch_collapse-all`; `console_control_toolbar` | `axf fixer-watch expand-all`; `axf console toolbar press fixer-watch running` | "expand all", "collapse all", "go to what's running" |
| Row details (the single click) | `details:fixer-watch.<row id>` | `POST /api/control/fixer-watch/details` `{args:["<row id>"]}` | `fixer-watch_details` | `axf fixer-watch details --args <row id>` | "show the details of that step" |
| Right-click menu items | menu `fixer-watch.row` on `row:fixer-watch.<row id>` | each item is a command: `details`, `show-in-terminal`, `expand`, `expand-below`, `collapse`, `expand-all`, `collapse-all`, `copy` under `POST /api/control/fixer-watch/` | `fixer-watch_show-in-terminal`, `fixer-watch_copy` and the ones above | `axf fixer-watch show-in-terminal --args <row id>`, `axf fixer-watch copy --args output <row id>` | "show that step in the terminal", "copy its output" |
| Timer | `section:fixer-watch.timer`; `stat:fixer-watch.runtime`, `stat:fixer-watch.action-time`, `stat:fixer-watch.time-left` | `GET …/run/<id>/state` (`timer`) | `fixer-watch_state` | `fixer-watch.mjs state` | "how long has the fixer been running", "how long does it have left" |
| Cost meter and cost per plan | `section:fixer-watch.cost`; `stat:fixer-watch.usd`, `stat:fixer-watch.tokens`; per plan on its row | `GET …/run/<id>/state` (`cost`, and each node's own and subtree cost); `GET …/run/<id>/events?kinds=cost` | `fixer-watch_state`, `fixer-watch_events` | `fixer-watch.mjs state`, `tree` | "what has the fixer cost so far" |
| Health strip | `section:fixer-watch.health`; `stat:fixer-watch.disk` and one stat per figure | `GET /api/plugins/fixer-watch/health`; `POST …/health/interval` `{seconds}` | `fixer-watch_health`, `fixer-watch_health-interval` | `axf fixer-watch health`; `fixer-watch.mjs health` | "how is the fixer's host doing" |
| Kill switch | `group:fixer-watch.kill` (button `kill-switch`, form `form:fixer-watch.kill-confirm`) | `POST /api/plugins/fixer-watch/kill` `{confirm:true, reason}`; as a command it is destructive: confirm token plus `confirm:true` and a `reason` | `fixer-watch_kill` (destructive, two steps) | `axf fixer-watch kill --confirm true --reason "…"`; `fixer-watch.mjs kill --reason "…" --confirm` | "stop the fixer": asks for the reason and a confirmation, never stops on the first sentence |
| Which fixer is watched | none (a read) | `GET /api/plugins/fixer-watch/source` | `fixer-watch_source` | `axf fixer-watch source` | "which fixer are you watching" |
| Settings | Settings → Plugins → Fixer Watch: `view:settings/tab:plugins/subtab:fixer-watch` | settings@1 keys `fixer-watch.*` (default tab, layout, terminal buffer, health interval) | `console_set` on the setting's address | `axf console set <address> --value …` | "set the Fixer Watch layout to side rail" |

The live stream (`GET …/run/<id>/stream`, server-sent events) is deliberately not a command: a tool call cannot hold
a stream open. Tools read `events` with `since` instead, which is the same data.

## Tests and checks

Run in this step on steps s1 to s5 merged together, plus the three fixes below (commit `9125ca615`).

| Check | Result |
|---|---|
| `node framework/spec/check-fixer-run.mjs` (the fixture check) | 38,795 checks passed |
| `python3 apps/console-web/plugins/fixer-watch/test.py` (reducer port against the reference core and the golden fixture, ingest, health, every route, stream resume, kill switch, alerts) | 76 checks passed |
| `services/axf-data/test_pg.py` on a throwaway Postgres 16 | 28 passed, including `test_fixer_run_events_table`; 1 failed (`test_backup_routes`), the same on main: this host has no `pg_dump`, CI sets `AXF_DATA_PG_TOOLS` |
| Console type-check (`npx tsc --noEmit` after the bake) | passed |
| `axf.mjs validate --framework`, `tracker.mjs --check`, `plugins.mjs --check`, `project.mjs validate --all`, `check-tracking-files.mjs` | passed |
| `check-controls.mjs`, `check-toolbars.mjs`, `check-chrome-assets.mjs`, `check-plugin-settings.mjs`, `check-banner-widgets.mjs` | passed |
| `check-ui-review.mjs` | passed after fix 3 below (66 checks) |
| `check-theme.mjs`, `check-plugin-pages.mjs`, `check-console-control.mjs`, `check-token-registry.mjs`, `check-json-data-writes.mjs` | fail, with nothing from this build in the output; see "Already failing on main" |
| All 86 `framework/spec/check-*.mjs` | 74 passed on the first sweep. Of the 12 that did not: 2 were this build's (fixed below), 2 came from a status file that was on main for a short time at 03:03 UTC and is gone again, 8 fail the same way on main |
| Browser test `e2e/shots.mjs` (the page on a scripted live stream, desktop and phone) | passed: every scene showed what it should (rows, badges, live clocks, each layout), 18 pictures, with fix 1 in place |

### Fixed in this step

Three check findings in the plugin, all small, fixed on the s6 branch because step s4 had already been ticked:

1. `check-plugin-pages.mjs`: the page head had no one-sentence description. Added one line under the title: "Follow
   the autonomous fixer live: what it is doing, what it has cost and how the host is holding up." **This line is not
   in the UI Review pictures**, which were taken before it.
2. `check-token-registry.mjs`: `plugin.json` did not list the 36 tokens the plugin's files read. Regenerated with
   `token-registry.mjs manifest fixer-watch --write`.
3. `check-ui-review.mjs`: a comment in `e2e/shots.mjs` showed a submit command without `--name`. Reworded.

To test the steps together, the s6 branch merges s1 to s5 (no conflicts). The lander gets the same commits from each
step's branch, so nothing lands twice.

### Already failing on main

Not caused by this build and not touched (other builds' files). Each was run on main at `034b18d55` for comparison:

- `check-theme.mjs`: 7 findings in `build-orchestrator` test files (the word "red" in test strings).
- `check-plugin-pages.mjs`: `build-profiles` (no page head) and `pipeline-autofixer` (no description).
- `check-console-control.mjs`: one tab group without an address in `pipeline-autofixer`.
- `check-token-registry.mjs`: 40 findings in other plugins.
- `check-json-data-writes.mjs`: `build-orchestrator/pipeline.mjs` and `pipeline-autofixer/e2e/planted.mjs`.
- `check-agent-slots.mjs` (74 of 79), `check-build-limit.mjs`, `check-build-hook.mjs`: they count live sessions and
  tmux on this VPS, which was busy with builds; `check-build-hook.mjs` aborts.
- `check-one-store.mjs`, `check-settings-iface.mjs`, `check-shipped-manifest.mjs`, `check-help-coverage.mjs`: crash
  on this host's Node 20; CI runs Node 22.

Not run here: the full CI workflow (the lander starts the one run on the build's branch before the merge), the
Android jobs (no Android change) and the Molly and Walkthrough Studio builds.

## Decisions

- **One contract, two reducers.** The page folds the stream in the browser with the reference core; the server folds
  it with a Python port (`server/fold.py`). The port is held to the reference twice: the same event script through
  both, and the golden fixture.
- **`seq` is the only ordering key.** A duplicate is dropped, a gap is not applied (the page re-reads from its
  cursor), a snapshot replaces the document.
- **The ingest writes, nothing else does.** It tails the fixer's stream-json output and, when there is one, the
  fixer's own plan log. Secrets are redacted before an event gets its `seq`. One row per event; the last row of a
  batch carries the tailer's cursor, so a restart writes nothing twice.
- **The kill switch is two steps everywhere.** On the page it asks for a reason; as a command it is destructive and
  needs a confirm token. A kill that cannot stop the fixer is recorded as refused and raises the alert.
- **Three layouts, one default.** Strips on top (default), strips in a side rail, and the Plan tree kept in view
  beside the other two tabs. Setting `fixer-watch.layout`; on a phone all three stack the same way. Brett picks in
  UI Review; the other two stay one setting away.
- **No Android work.** The Kotlin twin of fixer-run@1 is a deferred gap in `framework/spec/PORTING.md`: reader side
  only, when a live fixer card is wanted in AmberX.

## Needs Brett

1. **UI Review**: approve, or pick another layout, on item `r-20261129-b9dd1ade` (Fixer Watch: live page for the
   autonomous fixer). The PR waits on it.
2. **Point the page at the fixer.** Nothing on the VPS provides `axf.fixer-source@1` yet, so the page waits for a
   run. Either a fixer plugin provides that capability, or the console's environment gets `AXF_FIXER_WATCH_OUTPUT`
   (the fixer's stream-json log) and, for the kill switch, one of `AXF_FIXER_WATCH_UNIT`, `AXF_FIXER_WATCH_SESSION`
   or `AXF_FIXER_WATCH_STOP`. Systems check carries this as the "Fixer Watch" item with the exact lines; the full
   list is in the plugin's README under "Where the fixer is".

## Not in this build

- Wiring the Pipeline Autofixer (or any other fixer) as the `axf.fixer-source@1` provider. `FIXER-RUN.md` has the
  mapping to autofix@1.
- A fixed voice phrase list for the page. Voice reaches it through the MCP tools.
- The Kotlin reader (deferred, above).
