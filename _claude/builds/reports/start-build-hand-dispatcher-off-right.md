# Start a build by hand with the dispatcher off (`start-build-hand-dispatcher-off-right`, Fable) — Nov 28 2026

Brett: "I need a way to have the dispatcher off and be able to send them through manually. Context menu or something."

## Before / after

| | Before | After |
|---|---|---|
| Starting one build | Only the dispatcher started builds: a builds@1 build had to be queued and wait its turn; a Pipeline 2.0 build started by itself when it was next in line. With automatic starting off, nothing could be sent through. | **Start now** launches the named build at once on a free agent slot, on an account that runs its next phase's model, through `deploy/claude-headless.sh --account`. |
| The switches | `builds.launchWithoutAsking`, `builds.autoQueuePending`, the Queue's turn order, the cron tick | Unchanged, and never read by Start now. |
| Build kinds | — | Every build with steps left: builds@1 in Pending, in the Queue, on hold, blocked or failed; Pipeline 2.0 builds (split first if needed, released from hold, attempt counts reset if it had given up). |
| No slot or account free | — | The build goes to the front of the line (`<pipeline dir>/start-now.json`) and starts the moment one frees: on every session exit and at the start of every dispatcher round, before anything else is planned. |
| Several builds | — | One call takes a list; in the tables Ctrl / Cmd-click (or **Mark to start together**) marks rows and one tap starts them all. |

What still applies to a start by hand: the model gate (an upgrade waiting for Brett's approval is refused; the triage
gate gives Pipeline 2.0 steps their model), step pins, the dispatch gate (never a second session on a build), the
budgets, the slot cap.

## How each part is reached

| Reach | Start | State read |
|---|---|---|
| Menu | Right-click (long-press on a phone) a build row in the Build orchestrator table, or a sent row in Plan Studio 2.0: **Start now** ("Start 3 builds now" when the row is one of several marked) | — |
| Deep link / console action | `build.start:<id or name>[,…]` · `build.start-rows:<id>` · `plan-studio-2.start-now:<row>` | `build.start-status[:<build>]` |
| Voice | "start the icon build": the action `build.start` with the spoken name, matched on id, number and title | "did the icon build start" → `build.start-status` |
| control@1 | `function:build.start` (press, value = ids or names) · `view:build-orchestrator/button:start-now` | the same button's state (`marked`, `last`) · `setting:build-orchestrator.start-now.menu` |
| REST | `POST /api/plugins/build-orchestrator/start {ids: […]}` · `POST /api/plugins/plan-studio-2/start-now {ids: [rows]}` | `GET /api/plugins/build-orchestrator/start/status?id=<build>` (no id: every recent start and the line) |
| MCP | plugin commands `pipeline-start`, `start-now` (Plan Studio 2.0) | `pipeline-start-status` |
| CLI | `axf builds start <id…>` · `node apps/console-web/plugins/build-orchestrator/pipeline.mjs start <id…> [--by who]` · `… start --pending` | `axf builds start status [id]` · `pipeline.mjs start status [id]` |
| Other plugins | capability `axf.build-dispatch@1`: `start(ids, by)` | `start_status(id)` |

Every answer has one entry per build: `state` (`started`, `queued`, `requested`, `refused`, `failed`), `why` and a
plain `say` line.

## Decisions made without asking

1. **No single "dispatcher off" switch exists on main.** What starts builds by themselves is the two Claude settings,
   the Queue's order and the cron tick. Start now is written to read none of them; the check runs with both settings
   off. If a master switch is added later, the hand line is drained before anything such a switch would gate.
2. **One active Pipeline 2.0 build at a time still holds.** With nothing active, the build started by hand takes the
   active place at once, ahead of older and urgent builds. With another build active it is not run beside it (the
   contract treats that as a breach for the watchdog): it becomes first in line and starts by itself when the place
   frees. A builds@1 build is launched straight away either way, as a hand build is.
3. **From the console's container** (no Claude logins, tmux or worktrees there) the ask is filed and the host starts it
   on its next round or session exit, within a minute. If the cron itself is stopped, run `pipeline.mjs start <id>` or
   `start --pending` on the host: that needs no cron.
4. **A spoken name that fits two builds equally is asked about, never guessed** (starting the wrong build costs money).
5. **A held build is released by the start**; a Pipeline 2.0 build that had given up gets its attempt counts reset, as
   Retry does.
6. **Menu place.** The item leads the row's menu by default. Three places were built and sent to UI Review; the pick is
   one browser-local preference (`start-now-menu`), so changing it needs no code.

## UI Review

Waiting in UI Review: item `r-20261128-2085ae8b`, kind Menus & toolbars, group
"start-build-hand-dispatcher-off-right - Nov 28 3:45 PM", choice set `start-now-menu`, three options with desktop and
phone shots (option assets in `apps/console-web/plugins/build-orchestrator/assets/context-menu/`):

1. **Leads the menu** (default here): Start now and Mark to start together right under Console settings. Includes the
   shot with three rows marked.
2. **Inside a Build submenu**, with Hold, Archive and Delete.
3. **After the build actions**, at the end of the menu.

The shots are of the Build orchestrator table. Plan Studio 2.0's rows carry the same item through the same preference;
they were not photographed.

## Needs Brett

The build record was set to `archived` at 15:23 UTC on Nov 28 by "claude", six minutes into the step and while it was
still `building`; no command of the build session was running at that moment. The step carried on and finished: the
branch is pushed and linked to draft PR #948. An archived build is out of the flow, so the lander will not land it by
itself. A systems check banner item says so (`pipeline:built-but-archived:start-build-hand-dispatcher-off-right`): bring
the build back from the Archive, or land the branch by hand; if the archive was meant, nothing is lost.

## Tests

| Check | Result |
|---|---|
| `node framework/spec/check-build-start-now.mjs` | 20 checks passed (scratch store, fake launcher; then parity) |
| `node apps/console-web/plugins/build-orchestrator/test/start-now.test.mjs` | 8 passed |
| `python3 apps/console-web/plugins/plan-studio-2/server/test_orchestrate.py` | 33 passed (8 new for Start now) |
| build-orchestrator plugin tests (`test.mjs`, `test/*.test.mjs`, groups, status-table, toolbar, build-id, pipeline sync) | all pass except `pipeline.test.mjs` |
| `pipeline.test.mjs` | **fails, and fails the same way on the base commit** (c0bd40844): the dispatch-gate CLI case expects "dispatched by the orchestrator on w-max" and gets a gate refusal. Not touched by this build. |
| plan-studio-2 `test.mjs`, `live.test.mjs`, `shipped.test.mjs`, `toolbar.test.mjs` | pass |
| `check-console-control.mjs`, `check-toolbars.mjs`, `check-theme.mjs`, `check-controls.mjs` | pass |
| `framework/spec/check-plugin-commands.mjs` | pass (59 checks) |
| `plugin-lifecycle.mjs check` for both plugins | pass on a clean checkout of the branch; in the build worktree it also lists the launcher's own untracked scratch files (`.axf-brief.md`, `.axf-focus.json`) |
| `help-coverage.mjs --check` | pass (one new entry: Plan Studio 2.0's Start now) |
| `framework/spec/check-build-*.mjs` | pass, except `check-build-hook.mjs`, which crashes on this host on the base commit too (not touched) |
| `axf validate --framework` | valid, 600 assets |
| `tsc --noEmit` (console-web), `npm run build` | no errors in the changed files; build ok |

## Files

- `apps/console-web/plugins/build-orchestrator/pipeline.mjs`: `startNow`, `startPending`, `startStatus`, the `start`
  command; the tick and every session exit drain the hand line first.
- `…/pipeline2.mjs`: `startNow` for Pipeline 2.0 builds; `nextToActivate` puts hand starts first.
- `…/server/__init__.py`: `POST /start`, `GET /start/status`, `axf.build-dispatch@1` `start` / `start_status`.
- `…/web/startNow.ts`, `start-now-core.mjs`: actions, menu item, marked rows, control@1 targets, the name match.
- `…/web/StatusTable.tsx`, `index.tsx`: Ctrl / Cmd-click marking, the menu wiring.
- `apps/console-web/plugins/plan-studio-2/`: `POST /start-now`, the menu item and row marking.
- `framework/cli/axf.mjs`: `axf builds start`.
- `framework/spec/check-build-start-now.mjs`.
