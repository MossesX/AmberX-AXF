# Build orchestrator

Splits every build into small steps (10 min or less, pinned to Fable or Opus) and runs the build pipeline:
Pending → Queue → Building. The store is `_claude/builds/store.json`; the rules for sessions are in
`_claude/builds/README.md`.

- `orchestrator.mjs`: steps, phases, briefs, notes, approvals (`next | brief | act`), and the reads `fix-prs <id>` and
  `fix-merge [<id>]`.
- `pipeline.mjs`: the dispatcher on the VPS host (cron `axf-pipeline`, every minute, `flock /run/axf-pipeline.lock`).
- `watchdog.mjs`: the one build watchdog (cron `axf-build-watchdog`, every minute) and its watches in `watchdog/`: stuck or
  killed sessions recovered, builds standing in one status pushed on, left-over rows cleaned; see below.
- `pipeline-core.mjs`: the pure rules (plan, account pick, session end). Contract: `framework/core/build-pipeline.mjs`.
- `server/__init__.py`: the console REST routes (`/api/plugins/build-orchestrator/…`); `plugin.json` lists the commands
  (MCP tools, voice, CLI). `web/`: the Orchestrator view and its Pipeline tabs.

## Session end: phase done goes back to the Queue

A build's steps run in phases (a new phase where the model or the phase label changes). One headless session runs one
phase and then stops. When it ends:

| how it ended | where the build goes | reason |
|---|---|---|
| every step done | built / complete | `all-done` |
| its phase done, steps left | **Queue, same place; the next phase launches by itself** | `phase-done` |
| crash (non-zero exit, killed) | Queue, until `maxRuns` crashes (3) | `crash` |
| crash limit reached | Pending (Errors tab) | `crash-limit` |
| next phase is an upgrade Brett has not approved | Pending | `upgrade-blocked` |
| the session said it needs Brett | Pending | `needs-brett` |
| clean stop mid-phase | Pending | `stopped` |

Pending only when Brett is needed. A phase end never counts as a crash.

How it is wired:

1. The dispatcher records the phase it launches (`pipeline.phase`) and passes it to the session (`AXF_BUILD_PHASE`).
2. `deploy/claude-headless.sh` classifies the exit (0 = `phase-done`, SIGINT / SIGTERM = `stopped`, else `crash`),
   writes it on the `session-end` event, and once the agent slot is free calls
   `pipeline.mjs exit <id> --session <s> --exit <n> --kind <kind> --phase <p>` (detached, clean environment;
   `AXF_PIPELINE_EXIT=off` skips it).
3. `exit` re-runs itself under the cron's lock (`AXF_PIPELINE_LOCK`), ends the run through the builds store (journalled:
   "phase <n> done, requeued for <model>") and, when the build is back in the Queue, runs one dispatcher tick in-process,
   so a free slot and an account with the next phase's model start it at once. A run already ended is left alone, so the
   cron tick reading the same event never launches it twice. The store has the last word: a `phase-done` claim whose
   phase still has open steps lands as `stopped`.

## Repairing builds parked by the old rule

Before this, a clean phase end with steps left went to Pending and the next phase never started.
`pipeline.mjs requeue-stuck` lists those builds (dry run); `--apply` moves them back to the Queue at their place,
journalled. `builds-reconcile.mjs --apply` runs it on every pass (`AXF_RECONCILE_REQUEUE=off` skips it). Builds that
need Brett (`needs-brett`, `upgrade-blocked`, crash limit) stay where they are.

The same function on every surface:

| surface | how |
|---|---|
| CLI | `node apps/console-web/plugins/build-orchestrator/pipeline.mjs requeue-stuck [--apply] [--json]` |
| REST | `POST /api/plugins/build-orchestrator/pipeline/requeue-stuck` `{ "apply": true }` |
| MCP / AmberX voice | plugin command `pipeline-requeue-stuck` ("requeue the stuck builds") |
| console | action `build-orchestrator.requeue-stuck[:apply]`; a parked build's **Back to Queue** button |

Rows from `GET /pipeline` (MCP `pipeline-status`, `pipeline-tab`) carry `requeue` (`{ reason, phase, next, at }`, a
queued build back after a finished phase) and `stuck` (`{ phase, next, why }`, a Pending build parked by mistake). A
build's pipeline row opens with `console_show build-orchestrator <id>` (action `build-orchestrator.open:<id>`).

## The build watchdog: one watchdog, three watches

`watchdog.mjs` (build-watchdogs@1) is the only watchdog entry in this plugin. It runs on the VPS host from ONE cron
(`axf-build-watchdog`, every minute, `flock /run/axf-build-watchdog.lock`; template `deploy/cron/axf-build-watchdog`,
installed by `install.mjs` / `deploy/install-console.sh`, which also remove the retired `axf-stale-watchdog`). Each pass
runs every watch that is on and due, writes what each caught to one log, and sends one alert.

| Watch | File | What it catches | What it does |
|---|---|---|---|
| `sessions` | `watchdog/sessions.mjs` (build-watchdog@1) | builds marked running whose session is stuck, was killed or failed | reset and requeue, retry, another account, give up past the cap (details in the next section) |
| `rows` | `watchdog/rows.mjs` (stale-row@1) | rows on Pending, the Queue, Building, the merge queue or UI Review whose PR merged or closed | completed or removed, logged in the Cleanups log |

A watch is a module exporting `WATCH = { id, label, what, schema, settings(), set(patch), scan(), run() }`; the list is
`WATCH_FILES` in `watchdog.mjs`, and `register(watch)` adds one at run time. A watch that throws or cannot load is
recorded and never stops the others. Pipeline 2.0 builds are skipped by both: `deploy/watchdog` is their watchdog.

**The `stale` watch was removed for good (Nov 30 2026).** Its `fail` and `ladder` actions put old landing builds back
to work: after the database cutover of Nov 29 2026 it revived 150+ of them. Builds standing in an active status are the
expected-state watchdog's now (`deploy/expected-state`, `framework/spec/EXPECTED-STATE.md`): one that is not on the
expected-state list is parked (archived, undo with `watchdog.mjs restore`), never pushed back to work. Its settings
(`stale.*`) and files (`watchdogs-stale*.json`) are deleted by the next pass (`RETIRED_WATCHES`).

**Settings** are one flat map: `enabled` (the master switch), `alerts` (`batch` / `each` / `off`; a give-up always
alerts) and each watch's own under `<watch>.<key>`: `sessions.staleMin`, `sessions.maxRetries`, `rows.intervalMin`, … Each watch stores its own where it always did.

**Files** (the pipeline folder, shared with the console): `watchdogs.json` (`lastTick`, the heartbeat of every cron
minute; `lastPass`, the last time a watch ran; each watch's last run),
`watchdogs-caught.jsonl` (watchdog-catch@1: watch, build, status, cause, action, rung, ok, gaveUp, notified, note),
`watchdogs-settings.json`, `watchdogs-request.json`.

**Alerts and health.** Notify types `watchdog.caught` (FYI), `watchdog.fix` (a recovered session, FYI) and
`watchdog.gave-up` (alert). Systems check item **Build watchdog runs**: red when on and no heartbeat for 5 minutes, amber when
a watch cannot load or its last run failed; Auto fix reinstalls the cron and runs one pass (axHub `vps.run`).

| Reach it | How |
|---|---|
| Screen | Settings → Plugins → Build orchestrator → **Watchdog**: Caught, Watches (Run this watch, Dry run), Settings |
| REST | `GET watchdogs`, `GET watchdogs/caught?watch=&build=&limit=`, `GET watchdogs/scan?watch=`, `POST watchdogs/run {watch?, build?}`, `GET/PUT watchdogs/settings` |
| MCP | plugin commands `watchdogs-status`, `watchdogs-caught`, `watchdogs-scan`, `watchdogs-run`, `watchdogs-settings`, `watchdogs-settings-set` |
| CLI | `axf watchdog status\|watches\|scan [--watch id]\|run [--watch id] [--build id]\|caught\|settings\|set key=value…\|request\|install-cron` (= `node …/watchdog.mjs …`); a watch's own commands: `axf watchdog sessions requeue <id>`, `axf watchdog rows log` |
| Voice / actions | `watchdogs.status`, `watchdogs.run[:<watch>[:<build>]]`, `watchdogs.scan[:<watch>]`, `watchdogs.set:<key>:<value>`, `watchdogs.open[:caught\|watches\|settings]` (and the older `watchdog.status`, `watchdog.run[:<build>]`) |
| Deep link | `build-orchestrator.focus:watchdog[?build=<id>]`; console-control `panel:build-orchestrator.watchdogs`, `setting:orchestrator.watchdogs.<key>` |

### Expected state (expected-state@1)

One file on the VPS says what may run right now: tmux sessions, active builds, the active builds store and its build
count (`framework/spec/EXPECTED-STATE.md`). Sessions and launchers update it before they change what runs; Brett only
reads it. `server/expected_state.py` runs the same command sessions run, `deploy/expected-state/expected-state.mjs`.

| Reach it | How |
|---|---|
| REST | `GET expected-state`, `GET expected-state/history?limit=&since=`, `GET expected-state/check?kind=&name=`, `POST expected-state/allow\|disallow {kind, match \| items, why}`, `POST expected-state/launch\|finish {build, why}`, `PUT expected-state/store {expectedBuilds \| sync, tolerance, why}`, `POST expected-state/reset {why, confirm: true}` |
| MCP / voice | plugin commands `expected-state`, `expected-state-history`, `expected-state-check`, `expected-state-allow`, `expected-state-disallow`, `expected-state-launch`, `expected-state-finish`, `expected-state-store`, `expected-state-reset` |
| CLI | `axf expected-state …` (= `node deploy/expected-state/expected-state.mjs …`) |

The older per-watch routes and commands still answer (`watchdog/*` for the row cleaner, `recovery-watchdog/*` for the
session watch).

## The session watch: stuck builds fix themselves


Brett, Nov 13 2026: "if anything stops working, the server/orchestrator fixes it automatically with no one asking.
Detect builds marked running with no live session (e.g. killed exit 143, failed exit 1), reset and requeue them, retry
failed sessions, keep every slot filled, and send an FYI to the phone for each fix. Never wait for Brett to notice."

`watchdog/sessions.mjs` (build-watchdog@1; the decision table is `framework/core/build-watchdog.mjs`, golden cases
`framework/spec/fixtures/build-watchdog.json`) is run by the build watchdog's one cron on the VPS host. One pass:

1. **Evidence.** `deploy/claude-headless.sh` records every run's end the moment claude exits (or the wrapper gets HUP /
   TERM): exit code, signal, exit kind, a usage / login stop, account, time, on the build (`pipeline.runEnd`, through
   `builds-live.mjs run-end`, live on main) and in `<slots dir>/runs/<build>.json` (`agent-slots.mjs run-end`).
2. **Probe.** Every build marked running is probed: `agent-slots.mjs alive <build>` (a claude pid in its worktree or with
   its `AXF_BUILD_ID`, its `axf-<build>*` tmux sessions, the heartbeat = newest of its log and meter) plus that evidence.
   `agent-slots.mjs reap` frees orphan slots whose process is gone.
3. **Decide** (`decide()`): killed 143 / OOM 137 / failed exit / tmux or claude gone / stale heartbeat → **retry** (a
   hung live session is killed first); exit 0 never processed → **requeue**; usage limit or dead login →
   **retry-other-account** (the account is marked out, the next worker planned); past `maxRetries` since the last
   ticked step, or every account tried → **give-up** (Pending, Errors tab, banner item, alert). A live or just-started
   build is never touched.
4. **Recover** (`run`): the step reset, its slots, worker claim and build lock released, a leftover tmux session with no
   claude closed, the build back to the Queue through `pipeline.mjs setPipeline`, with a `recoveries[]` entry in the
   same store write (journal action `watchdog-recover`). A per-build lock, a re-read under it and a cooldown keep it
   idempotent: a second pass does nothing. The retry count is the build's own recoveries (a give-up hands it to Brett;
   his requeue starts a fresh count).
5. **Fill the slots** (only with `sessions.fillSlots` on; the orchestrator tick fills them every minute): the dispatcher tick runs while slots are free and the Queue has work; slots still idle with Queue
   work are recorded as an `idle-slots` fix and the self-check is asked for.
6. **Tell the phone:** notify types `watchdog.fix` (FYI, pushed at normal priority: `low` never leaves the banner) and
   `watchdog.gave-up` (alert), through the console's alerts API and axf.notify@1 to AmberX, with build, cause, action
   and attempt; batched per pass or one per fix. Each sent fix gets `notified` on its record.

**The self-check** (`pipeline.mjs selfCheck`): releases dead worker claims and expired limits, requeues builds marked
running that hold no session or slot, then checks every Claude account one by one (subscription: signed in, limited,
free slots; API key: saved, not rejected, free slots), writes `accounts-host.json` for the console and keeps the result
in `state.selfCheck`. The tick decides when it runs with `pipeline-core.mjs checkDue()`, first match wins:

| Trigger | When |
| --- | --- |
| asked for | every Build orchestrator load (`POST /pipeline/selfcheck`, reason `console-load`), the **Check accounts now** button, the watchdog, voice, `pipeline.mjs selfcheck --request` |
| back after downtime | the dispatcher's first tick after it was down `selfCheckWakeMin` (5) minutes or more |
| stuck | queued builds wait and the tick launched nothing |
| routine sweep | every `selfCheckEveryMin` (30) minutes |

Both minute settings are pipeline settings (0 turns that trigger off).

Files (pipeline folder, shared with the console): `build-watchdog.json` (last pass, last scan, recent fixes),
`build-watchdog-settings.json`, `build-watchdog-request.json` (a pass the console asked for). The console container
can't see the host's processes (`AXF_WATCHDOG_HOST=request`): it shows the host's last scan and hands passes to the cron.

Systems check (health@1): **Build watchdog** (red when on and the last pass is older than 3 min; Auto fix reinstalls the
cron and runs one pass, through axHub `vps.run`) and **Builds the watchdog gave up on** (Fix = Requeue, ask first).

| Reach it | How |
|---|---|
| Screen | Build orchestrator → **Watchdog** tab (last pass, running builds with liveness, recent fixes, gave up, Run now); each build's expanded row lists its **Recoveries** |
| Settings | Settings → Plugins → Build orchestrator → **Watchdog**: on/off, interval, stale heartbeat, max retries, retry on another account, FYI batched / per fix |
| REST | `GET watchdog/status`, `GET watchdog/scan`, `POST watchdog/run {build?}`, `POST watchdog/requeue {builds?}`, `GET/PUT watchdog/settings`, `GET builds/<id>/recoveries` |
| MCP | plugin commands `watchdog-status`, `watchdog-scan`, `watchdog-run`, `watchdog-requeue`, `watchdog-settings`, `watchdog-settings-set`, `build-recoveries` |
| CLI | `axf watchdog status\|scan\|run [--build id]\|set key=value…\|settings\|recoveries <id>\|requeue [id…]` (= `node …/watchdog.mjs …`) |
| Voice / actions | `watchdog.status`, `watchdog.run[:<build>]` |
| Deep link | `build-orchestrator.focus:watchdog[?build=<id>]` (console_open `build-orchestrator` focus `watchdog`; console_show `build-orchestrator/watchdog`) |

## Emergency builds

Two emergency slots beside the orchestrator's (Brett, Nov 20 2026), for work he rams through by hand.

- **Start.** Only from Brett's own signed-in console: **Send to emergency** on a build's expanded row in the builds
  table (`POST pipeline/emergency {id}`), or in Plan Studio 2.0's Send dialog. The server takes it from a signed-in hub
  admin's session only; the console token (REST commands, MCP, the CLI, voice) and every session get 403. The button is
  never a toolbar button, a registered action or a console-control target, so nothing can press it for him.
- **What it does.** The build is tagged `emergency: { at, by }` and gets an emergency grant on the VPS hard limit. It
  skips the one-active-build line (`pipeline2.mjs` emergency lane) and its steps go out to the emergency slot pool:
  `emergencySlots` places (default 2), counted apart from `maxBuilds` (Settings → Plugins → Agent cap). The orchestrator
  never uses those slots for an ordinary build.
- **Landing.** The lander takes emergency builds first. Any build about to merge on a head that lacks main's newest
  code pulls main again and re-runs CI first (`framework/spec/PIPELINE-2.md` rules 8 and 9).
- **Table.** An Emergency badge on the row; emergency builds in flight sort to the top.
- `GET pipeline/emergency` lists them; `POST pipeline/emergency/clear {id}` makes one ordinary again.
  CLI: `node framework/cli/emergency-builds.mjs list | clear <build>` (`send` works only with Brett's console click).

## Hand builds

A session started outside the orchestrator (axHub `vps.build_start`, a console launch) is a build too (Brett,
Nov 23 2026). Until then it had no record: nothing to tick, nothing to link, and the lander never saw its PR.

- **Record.** `deploy/claude-headless.sh` calls `framework/cli/hand-build.mjs start` once the session runs, when it
  sits in a worktree on the branch `claude/<its name>`. The record is a Pipeline 2.0 build tagged `hand: { at, by }`
  with one step, `s1`, already `building`. It shows on the board like any build; `builds-live.mjs link` works on it.
- **The line.** It runs beside the one active build: it never waits for the active place, never holds it, and the
  dispatcher never launches it (`framework/spec/PIPELINE-2.md` rule 8).
- **The end.** The launcher calls `hand-build.mjs exit`; a pass sweeps a session that vanished without it. Exit 0 with
  commits on the branch: the branch is pushed, the build is `build-complete`, and the lander lands it (its own PR
  `lander/<name>`, main pulled in, CI, the build rules, merged). Exit 0 with nothing to land, or stopped by hand:
  archived. Anything else: `failed`. Nothing relaunches a hand build; started again under the same name it carries on.
- CLI: `node framework/cli/hand-build.mjs list | start … | exit … | sweep`. `AXF_HAND_BUILDS=off` skips the record.

## Budgets

The two budget settings are enforced by the dispatcher's tick (build-budget@1, `framework/cli/build-budget.mjs`):
**Budget per build (USD)** and **Daily budget (USD)** in Settings → Claude settings → Builds. 0 = no cap, which is the
default until Brett saves a number; only he raises a cap or removes it.

- **Spend** is read from the headless meters: a build's spend is every session of it over its whole life, the day's
  spend every session that started today.
- **At the per-build cap** the build is stopped: its sessions end (work stays in the worktrees), its steps in a slot
  are `failed`, and its record carries `budgetStop`. **At the daily cap** every build with a session out is stopped
  the same way and no build takes the active place.
- **Brett is told once**: one alert per pass that stopped something, with the numbers and the setting to change, and
  a note on each build. A stop is released by itself when the cap allows it again (raised, removed, a new day); a
  pipeline build then goes on, a hand build is started again by hand.
- CLI: `node framework/cli/build-budget.mjs status | check | enforce`.

## Fix merge failed

Brett, Dec 2 2026: when a build's CI fix PR merges green, the lander merges the original PR right away (no second CI
run) and smoke tests main. If the smoke test fails, the merge is reverted on main, the build gets the status
`fix-merge-failed` and a Fable fix build takes the break (`deploy/lander/run.mjs`; the status and its moves are
`framework/core/build-pipeline.mjs`: `fixMergeMove`, `enforceFixMerge`).

The build carries `fixMergeFailure`: `{ at, mergeSha, revertSha, failed: [smoke checks], fixBuild }`. The record stays
on the build after it moved on.

| | |
|---|---|
| Where it shows | The Errors tab; never in the Pending, Queue or Building tables or the merge queue. Label: Fix merge failed. |
| Every list and get | `status: "fix-merge-failed"` with `fixMergeFailure` on the row: `GET /state`, `/table`, `/pipeline`, `/pipeline/tab/errors`, `pipeline.mjs status \| show <id> \| tab errors`, `orchestrator.mjs list` |
| Status filter | `?status=fix-merge-failed` on every list route; `orchestrator.mjs list --status fix-merge-failed` |
| Read one | `orchestrator.mjs fix-merge <id>` = `GET /api/plugins/build-orchestrator/fix-merge/<id>` = MCP `build_orchestrator_fix_merge` (plugin command `fix-merge`). Asked of the fix build, it answers with the build it fixes. |
| Read all | `orchestrator.mjs fix-merge` = `GET …/fix-merge` = MCP `build_orchestrator_fix_merge_list` (plugin command `fix-merge-list`) |
| Deep link | `row:<build>` (console-control@1: the build's row; the alert and the systems check item link there) |

`fix-merge <id>` answers `{ build, status, failed, fixMergeFailure, failedChecks, mergeSha, revertSha, at, fixBuild:
{ id, title, status, pr, branch, landed }, waitsFor, returnsTo, target, line }`. `failed` says whether the build is in
the status now; `waitsFor` is `fix-build` until the fix build landed; `line` is the same in one sentence.

The dispatcher (`pipeline.mjs` `fixMergeRound`, every tick) never starts such a build. Each one is a wait of the plan
(`fix-merge-failed: waits for fix build <id> (<status>)`) until the fix build named in its record is complete (landed,
complete or built). Then:

- a builds@1 build goes back to the Queue (`queued`); with every step done the same tick hands it on to the lander;
- a Pipeline 2.0 build is put back by the lander at `build-complete`, the status the lander takes builds from. The
  lander starts the new landing run in that same write, so the dispatcher leaves it alone and says so in the wait.

The store checks every move: nothing leaves `fix-merge-failed` before its fix build landed, except to the Archive.
`orchestrator.mjs act` keeps the status through a note, a rename or a tick, and a refused move is an error (exit 1),
never a silent "done".

Tests: `node …/test/fix-merge.test.mjs` (the CLI and the dispatcher on a scratch store) and the fix-merge checks in
`python3 …/test.py` (the routes and the status filter on the real CLIs; it runs the node test too).

## Build store profiles (the one table)

Plans and builds are rows of one table (build-item@1, `framework/spec/DATA-STORE.md` → "The one table"). A build store
profile is a whole named store of them; one is active and every builds and plans screen shows its rows only.

- REST: `GET|POST store-profiles`, `GET|POST store-profiles/active` (`{profile}` switches).
- MCP: `store-profile-list`, `store-profile-switch`, `store-profile-create`. CLI: `node framework/cli/profiles.mjs store list|get|create|switch`.
- Console: Settings → Plugins → Build orchestrator → Build store, the deep link `view:builds/tab:store-profiles`, the
  action `build-orchestrator.store-profile-switch:<name>`, voice "switch build store to <name>". An open panel reloads
  when the store is switched from anywhere in the console.
- Systems check item `builds-one-table` ("Plans and builds in one table"): amber while the table is a copy in shadow
  mode, with the cutover commands (`node framework/cli/data-mode.mjs table shadow`, then `table cutover`, run once this
  code is on main and the dispatcher and console run it); green once the table is the store.
- Tests: `python3 …/server/test_store_profiles.py`, `node framework/spec/check-build-items.mjs`; UI Review shots:
  `node …/store-profiles-shots.mjs <out-dir>`.

## Tests

`node apps/console-web/plugins/build-orchestrator/test/p2-hand-budget.test.mjs` (hand builds and budgets through the
dispatcher), `node --test deploy/lander/test/hand.test.mjs` (the lander lands a hand build on green CI) and
`node framework/spec/check-build-budget.mjs` (the budget engine against its fixture).

`node apps/console-web/plugins/build-orchestrator/test/emergency.test.mjs` (emergency builds: the console-only start,
the emergency lane beside the active build, the two pools) and `python3 …/server/test_emergency.py` (the routes: 403 for
everything but Brett's signed-in click).


**The hold on main (main-hold@1; Brett, Nov 28 2026: "After a CI skip, nothing new builds or lands until main is green
again."):** before a Queue build starts, the dispatcher asks `framework/cli/main-hold.mjs blocks building --build <id>`
(exit 0 = free, 4 = held; the fix-forward build is let through there). It is asked in both start paths: `tick` for
builds@1 launches, and the Pipeline 2.0 pass (`advance`) before the next build in line takes the active place. While
it holds, nothing starts: the build keeps its place and gets one note per hold, the tick prints one line
(`held: main is red after a CI skip`), `state.json` carries `mainHold`, and neither the "nothing is building while the
Queue has work" alert nor the automatic self-check is raised. Builds already running and emergency builds carry on. A
missing main-hold.mjs, a check that fails or one that times out means not held (logged as `main-hold-check-failed`).
`AXF_PIPELINE_MAIN_HOLD` names another check file, or `off`. Tests: the hold case in `pipeline.test.mjs` and
`node …/test/main-hold.test.mjs`.


`node apps/console-web/plugins/build-orchestrator/pipeline.test.mjs` (pure rules and the CLI end to end on a scratch
store with a fake launcher), `node …/test-watchdog.mjs` (the session watch on a temp store, fake probe), `node …/test/watchdogs.test.mjs` (the one
watchdog),
`python3 …/server/test_watchdogs.py` (the routes), `node …/test/watchdog.test.mjs` (the row cleaner), `bash
…/test-watchdog-e2e.sh` (a fake claude started through the dispatcher and claude-headless.sh, killed, recovered and
relaunched; needs tmux), `node framework/spec/check-build-watchdog.mjs`, `node framework/spec/check-build-pipeline.mjs`, `node framework/spec/check-builds-store.mjs`.

## Pipeline 2 only

Since Dec 2 2026 only Pipeline 2.0 (pipeline2.mjs) launches builds. Every path that files a build ends in
`web/orchestrator-core.mjs` `apply()` (`add`, `import`), which now stamps `flow: 'pipeline-2'` on the new record: the
console's `POST /pipeline/request`, `pipeline.mjs request`, `orchestrator.mjs act add`, the MCP tools, Plan Studio's
send and the un-reject re-add all go through it. The watchdog (`watchdog/sessions.mjs`) no longer counts queued builds@1
builds as fill work (`queueWork()` is empty), so it never ticks the old dispatcher to start one. Checked with no change
needed: `server/__init__.py` routes (they call `pipeline.mjs` / `orchestrator.mjs` / `pipeline2.mjs`, never a launch of
their own), `apps/console-web/server/` (no build records made there), `groups.mjs` (queue goes through `pipeline.mjs
queue`, which hands a Pipeline 2.0 build to its flow). The old launch path itself refusing is in `pipeline.mjs`.
