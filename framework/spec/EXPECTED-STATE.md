# Expected state (expected-state@1)

Brett, Nov 29 2026: "You need to put a watchdog in the VPS to make sure this never happens again. Why can't we have a
watchdog that you keep updated on the regular that just keeps us straight? … You're gonna constantly keep updating him
all the time with every change." and "That's not going to be anything I have to do, right? It's going to be
automatically updated. It's just going to be for me to monitor."

What happened: the database cutover of Nov 29 2026 brought about 1,000 old builds back, 150+ of them marked landing,
and the lander kept opening repair sessions on them while only the Pipeline Autofixer was supposed to run. Nothing on
the VPS knew what was *supposed* to run, so nothing could tell.

## One build ID: no allowed list (Nov 30 2026)

Brett, Nov 30 2026: "Watchdog: remove the hand-kept allowed list. It judges only builds that have an id and are not
complete, plus axf sessions or claude processes that belong to no such build. Interval 20 minutes. Unreadable builds
store = alert, never silent. Autofixer stays never-touched." This section replaces everything below that speaks of the
`sessions` and `builds` lists, `allow`, `disallow`, `launch`, `finish` and of parking a build that is not on the list
(kept below as history). Contract of the id: `framework/spec/BUILD-ID.md`.

- **What may run is read, not kept.** Every pass reads the builds store. An *open* build has an id, is not deleted, and
  is not complete (`landed`, `complete`, `built`), `archived` or `rejected` (`watchdog-core.mjs` `isOpen`).
- **A session belongs to a build** (`ownerOf`) when its name is `axf-<build id>--<agent>` (or the build's alias), a step
  session `axf-<build id>-<step>--<agent>`, a session the build's record names (`steps[].tmux`, the last run), or the
  lander's fix session for the build's PR (`axf-lander-fix-pr<N>-…`). An exact id wins over a prefix.
- **An axf session that belongs to no open build is stopped** (one pass of grace while it is younger than `graceSec`).
  A `claude -p` process is judged by its session; one outside every tmux session and outside docker is stopped after
  the grace. Sessions that are not `axf-*` are nobody's business here.
- **The watchdog parks no build.** A build that should not run is refused by the intake gate (`build-gate.mjs`), which
  parks it as Rejected; its sessions then belong to no open build. `restore` still undoes a park from before.
- **The lander's fix builds need nothing special** (fix-pr@1: a red CI is fixed by its own PR off main). A fix build
  is an open build with an id from the one maker, and its session is named after it (`axf-<fix build id>--<agent>`),
  so it belongs to that build. Once the fix build landed or was closed, a session of that name belongs to no open build.
- **The Pipeline Autofixer is never touched**: `pipeline-autofixer` in a name or command line, its sessions
  `axf-autofix-*` and its builds `autofix-*`. A hard guard in `watchdog-core.mjs` (`isAutofixer`), not an entry in a file.
- **Every 20 minutes** (`axf-expected-state-watchdog.timer`, setting `intervalMin` default 20, 5 to 20). The path and
  launch triggers stay; the guard counts a pass late after 2 × interval + 5 minutes.
- **An unreadable builds store is never silent, and never a reason to stop anything.** With no builds every session
  would look orphaned, so that pass judges nothing: it returns `store-unreadable`, logs it, sends the FYI as an error,
  and records `storeUnreadableSince` on the last pass. The console's health@1 item `expected-state-store` ("VPS
  watchdog reads the builds store") is red from then until a pass reads the store again.
- **The document** keeps only the store reference (`store`: where the one builds store is and how many builds it
  should hold) and its history. `allow`, `disallow` and `replace` (and the commands `launch` / `finish`) are refused
  with code `retired` (HTTP 410). `check session|build <name>` answers from the builds store by the rules above.
- **The launcher asks first.** `deploy/claude-headless.sh` runs `check session <name>` before it opens a session on
  the tmux server the watchdog watches (`/tmp/tmux-<uid>/default`; `AXF_EXPECTED_STATE_SHARED_SOCKET` names another)
  and refuses with exit 3 when the answer is no, so nothing is started only to be stopped a pass later. No switch
  turns this off on that server (`AXF_EXPECTED_STATE_GATE=off` included); a run that must not be judged, such as a
  test, uses a tmux server of its own (`TMUX_TMPDIR`), which the watchdog never sees. A hand build is asked right
  after its record is written, and its session is ended if the answer is still no. A check that cannot answer
  (exit 4: the builds store cannot be read) never stops a launch. Test: `deploy/test/claude-headless-open-build.test.sh`.
  The same holds after claude exits: a finished session keeps its tab open for a while (2 min; up to a day with
  someone attached), and that wait ends the moment the session's build is no longer open. A hand build's record hears
  how the run ended first (stopped by hand closes the session at once; nothing to land archives the build, and the
  session closes with it), and during the wait the launcher asks again every few seconds (`AXF_CLOSE_POLL`), so a
  build landed, archived or deleted meanwhile takes its session with it (Dec 7 2026: a hand build archived at its
  end kept its session for the rest of the wait and the watchdog stopped it).
  Test: `deploy/test/claude-headless-close-wait.test.sh`.
- **Reach**: REST `GET /api/plugins/build-orchestrator/expected-state/check`, `…/watchdog`, `…/watchdog/settings`; <!-- axf-plugin:build-orchestrator -->
  the plugin commands `expected-state-check`, `expected-state-watchdog*` (MCP, CLI, voice);
  `node deploy/expected-state/expected-state.mjs check …`, `node deploy/expected-state/watchdog.mjs run|status|settings`.

## The file

One file on the VPS says what may run right now. Everything else that runs is wrong by definition.

| | |
|---|---|
| Where | `/projects/amberx-axf/_data/expected-state/state.json` on the VPS (`AXF_EXPECTED_STATE_DIR` elsewhere, `~/.axf/expected-state` off the VPS) |
| History | `history.jsonl` beside it: one `expected-state-change@1` line per change, append-only |
| Contract | `deploy/expected-state/expected-state-core.mjs` (pure) |
| Command | `deploy/expected-state/expected-state.mjs` (the only writer) |
| Seed | `deploy/expected-state/seed.json`: only the Pipeline Autofixer runs |

```jsonc
{ "$axf": "expected-state@1", "version": 1, "rev": 7, "updatedAt": "…", "updatedBy": "…", "why": "…",
  "sessions": [ entry ],   // tmux sessions that may exist
  "builds":   [ entry ],   // builds that may stand in an active status
  "store": { "key": "builds/store.json", "where": "axf-data", "mode": "cutover", "profile": "fresh-dec-4",
             "expectedBuilds": 39, "tolerance": 25, "at": "…", "by": "…", "why": "…" } }

entry = { "match": "axf-my-build--*", "label": "", "why": "…", "by": "…", "at": "…", "until": "", "protected": false }
```

- `match` is an exact name or a glob where `*` is any run of characters. A bare `*` is refused.
- `until` empty = allowed until taken off. With a time, the entry allows nothing once it has passed and leaves the
  file with the next change (that change's history line lists it under `expired`).
- `protected` is set only by the seed. No command takes a protected entry off, replaces it or shortens it. The
  Pipeline Autofixer's entries are protected: its session (`axf-pipeline-autofixer-*`) and the canary and fix builds it
  files itself (`autofix-*`, sessions `axf-autofix-*`). The watchdog never touches what a protected entry allows.
- `store` names the one active builds store and how many builds it should hold. A count further than `tolerance` from
  `expectedBuilds` is a jump (old builds re-imported, a store wiped): `storeCheck()`.
- `store.profile` is the build store (build-store-profiles@1, `profiles.mjs store`) the count was taken from. The
  expected count follows the active build store (Dec 7 2026): when Brett makes another store active, the next watchdog
  pass sees an active store that is not `store.profile`, reports `store-follow` instead of a jump, and writes that
  store's count and id into the file as a `store` change by `expected-state-watchdog` (source `watchdog`, in the
  history; dry run or not, it stops nothing). The last pass's count is compared only when it was read from the same
  store. When the active store cannot be told, the file's count stands as before.
- Until a file exists, every read answers with the seed (`seeded: false`), so a fresh host is never "everything
  allowed". The first change writes the seed first, as its own history line.
- Unknown top-level keys are kept on every write. A new kind of thing to allow (a systemd unit, a cron, a container)
  is one more entry in `KINDS`; nothing else changes shape.

## The rule

Every change updates the file first, automatically. Brett never updates it; he only reads it.

Before a session, launcher, dispatcher or lander queues, launches, relaunches or stops anything that runs on the VPS,
or moves, restores or re-imports the builds store, it runs the command with the reason:

```
node deploy/expected-state/expected-state.mjs launch <build> --why "…" [--until 2h]   the build + its sessions (axf-<build>--*)
node deploy/expected-state/expected-state.mjs finish <build> --why "…"                both off again
node deploy/expected-state/expected-state.mjs allow session|build <name-or-glob> [session|build <…>] --why "…" [--until …] [--label …]
node deploy/expected-state/expected-state.mjs disallow session|build <name-or-glob> --why "…"
node deploy/expected-state/expected-state.mjs store --sync | --expected <n> [--tolerance <n>] [--profile <build store>] --why "…"   (--sync records the active store too)
node deploy/expected-state/expected-state.mjs get [--full] | history [--limit n] [--since iso] | check session|build <name> | path
node deploy/expected-state/expected-state.mjs reset --why "…" --confirm                back to the seed
```

`--why` is required on every change (three characters or more). Who is `--by`, else `AXF_SESSION`, else the tmux
session's name, else `user@host`. Exit codes: 0 ok, 1 failed, 2 usage or invalid, 3 not allowed / refused. `check`
exits 0 when allowed and 3 when not, so a launcher can gate on it.

Since Dec 2 2026 the launcher of a build is Pipeline 2.0 only (PIPELINE-2.md → Pipeline 2 only): the builds@1
dispatcher (`pipeline.mjs tick`) launches nothing and refuses with `legacy-dispatcher-retired`, so it writes no
`launch` line of its own. The expected state of the builds store follows: every new or queued build has
`flow: "pipeline-2"`; a build with no flow is expected only while it is a builds@1 build that was already running,
until it finishes. A `--source dispatcher` line now always comes from the Pipeline 2.0 dispatcher (`pipeline2.mjs`).

The rule is build rule `expected-state-first` (in every build brief and every interactive session, build-rules@1) and
a line in `CLAUDE.md`.

### Account switch relaunches (account-switch@1)

A run whose Claude account ran out of credit or hit a usage limit carries on in the same tmux session on another
account with the same model (framework/spec/ACCOUNT-SWITCH.md). That is a relaunch, so the launcher says so first:

```
node deploy/expected-state/expected-state.mjs launch <build> --source dispatcher \
  --why "account switch: <from> hit its limit (credits|usage-limit); <session> resumes on <to> with the same model (<model>)"
```

`deploy/claude-headless.sh` runs it right after `claude-workers.mjs switch` picks the new account and before the run
starts again (`AXF_EXPECTED_STATE_GATE=off` skips it, as for every launch). The session name does not change, so the
watchdog sees the same allowed session and leaves it. The other switch paths:

- the VPS watchdog's account-limit rule (a run the launcher did not switch, e.g. killed mid-run) fails the step as
  `<from> hit its usage limit` pinned to the new account; the dispatcher relaunches it through its normal launch, which
  writes its own `launch` line;
- a job parked as **waiting-for-account** runs nothing, so nothing is written; the retry pass marks it resumed and the
  relaunch that follows is an ordinary launch with its own line;
- lander fix sessions, the Pipeline Autofixer and the split call are not build launches (no build id), so they write
  no line; their switch records are in the accounts/switches log.

## History: word for word

Every change appends one line:

```jsonc
{ "$axf": "expected-state-change@1", "rev": 8, "at": "…", "by": "axf-my-build--gina", "why": "…", "op": "allow",
  "source": "cli",            // cli · api · mcp · voice · dispatcher · watchdog · seed
  "session": "…", "build": "…", "host": "…",
  "said": "expected-state launch my-build --why \"Brett queued it from the console\"",   // the request as it was sent
  "added": [{ "kind": "build", "match": "my-build" }], "removed": [], "expired": [],
  "store": null,              // { before, after } when the store entry changed
  "counts": { "sessions": 3, "builds": 2 } }
```

A refused change writes nothing: not to the file, not to the history.

## Reach it

| | |
|---|---|
| CLI | `node deploy/expected-state/expected-state.mjs …`, `axf expected-state …` |
| REST | `/api/plugins/build-orchestrator/expected-state` (GET), `…/history`, `…/check?kind=&name=`, POST `…/allow`, `…/disallow`, `…/launch`, `…/finish`, PUT `…/store`, POST `…/reset` (`confirm: true`) <!-- axf-plugin:build-orchestrator --> |
| MCP / voice | the Build orchestrator's plugin commands `expected-state`, `expected-state-history`, `expected-state-check`, `expected-state-allow`, `expected-state-disallow`, `expected-state-launch`, `expected-state-finish`, `expected-state-store`, `expected-state-reset` |

All four run the same command (`expected-state.mjs api <op>`), so they refuse and record alike. Brett's own click in
the console is recorded as `console:<name>` whatever the request says.

## For the watchdog

The watchdog (same build, later steps) reads the file through the contract and never writes entries of its own
accord: `allowed(state, 'session' | 'build', name)`, `isProtected(…)`, `storeCheck(state, liveCount)`,
`ACTIVE_STATUSES` (the build statuses that count as active). What it stops, parks or blocks is its own log; this file
stays the one statement of what may run.

## The watchdog (expected-state-watchdog@1)

| | |
|---|---|
| Decisions | `deploy/expected-state/watchdog-core.mjs` (pure: `decide()`, `lifeOf()`, `policyOf()`, `alertOf()`, `batchOf()`, settings) |
| Runner | `deploy/expected-state/watchdog.mjs` (`run`, `status`, `log`, `settings`, `policy`, `restore`; also `expected-state watchdog …`) |
| Units | `deploy/expected-state/systemd/`: `axf-expected-state-watchdog@.service` (one pass, `%i` = trigger), `.timer` (every 5 min), `.path` (the checkout's git refs); `deploy/expected-state/install.sh` |
| Files | beside the expected-state file: `watchdog-settings.json`, `watchdog-last.json`, `watchdog.jsonl` (every pass that found something, settings changes, restores), `watchdog-parked.json`, `watchdog-batch.jsonl` (FYIs held for the next batch) |

Triggers: the timer every 5 minutes (setting `intervalMin` 5–20: a timer pass skips itself until that long since the
last one), every change to `/opt/axf`'s git refs (pull, merge, checkout: the path unit), and every session launch
(`deploy/claude-headless.sh` starts `axf-expected-state-watchdog@launch.service`). Path and launch passes closer than
`minGapSec` (30 s) to the last pass are skipped.

One pass compares, against the file:

| Seen | Not allowed → |
|---|---|
| tmux sessions named `axf-*` (others are not its business) | checked for life first (below); with no life: `tmux kill-session`; a session younger than `graceSec` (90 s) gets one pass of grace |
| `claude -p` processes, by the tmux session they run in | SIGTERM; one in no tmux session after the grace too; one inside a container is only reported |
| builds in an active status (`ACTIVE_STATUSES` + every Pipeline 2.0 status between pending and landed) | parked: archived with `archivedFrom` and a note; its sessions are stopped with it |
| the store's build count | further than `tolerance` from `expectedBuilds`, or from the last pass on the same build store: flagged, never acted on. Another build store made active: the expected count follows it (`store-follow`) |

Never touched: anything a protected entry allows, and anything with `pipeline-autofixer` in its name or command line
(a guard in the code, so a broken file still never stops the Pipeline Autofixer).

### Reality, not labels (Dec 7 2026)

Brett kept this rule in the Tighten Up Watchdog review: the watchdog checks what is really running (slots and live
sessions), not labels. A session whose name matches no open build is only a candidate. Before anything is stopped the
pass reads the session's **agent slot** and its **log** (`life` on each observed session; `lifeOf()` judges it):

| Evidence | Read from | Says alive when |
|---|---|---|
| its agent slot | the running entries of `framework/cli/agent-slots.mjs` (`loadState()`), matched by session name | the entry is `running` or `starting` and claude is not known to be gone from the session |
| its log | the newest write among `<AXF_HEADLESS_DIR>/<session>.meter.json` and the `*.log` / `*.jsonl` files in its worktree (the slot's `cwd`, else the folder its tmux session started in) | it was written in the last `quietSec` (setting, default 600 s) |

| Verdict | What the pass does |
|---|---|
| no life (no holding slot, log quiet or missing) | `kill-session`, as before; the reason says what the slot and the log showed |
| alive (either one) | `alive`: **not stopped**. Brett is told at once (a warning, never batched) with the command that stops it by hand |
| evidence not read (the slots store away, or a session with no `life`) | `unchecked`: not stopped, told at once, checked again on the next pass |

A `claude -p` process inside a session goes with its session's verdict. A `claude -p` process outside every tmux
session has no slot and no session log to read and is judged as before (grace, then SIGTERM).

### Stale slot holders: one doer (Dec 7 2026)

The watchdog is the one doer that clears stale slot holders. Every pass ends with
`node framework/cli/agent-slots.mjs clear-stale --by watchdog` (after the stops, so a session stopped on this pass gives
its slot back at once); a dry-run pass adds `--dry-run` and only lists them. Each holder cleared is a `clear-stale`
action in the pass (logged, and part of the FYI).

| `agent-slots.mjs` | |
|---|---|
| `clear-stale --by watchdog [--dry-run] [--json]` | clears, for entries this host started and past the start grace: a running or starting entry whose process is gone (pid dead, no tmux session); a running entry whose tmux session has no claude left (the slot is freed, the session stays for its log); a finished entry whose session is closed, or still open past `closeFinishedAfterSec` (that session is closed); a waiting entry whose waiter is gone; a heavy-lock holder whose process is gone. → `agent-slots-clear-stale@1` `{ by, at, dryRun, cleared: [{ id, kind: slot \| queue \| heavy, build, session, state, why }], closed, live }`. **Refused (exit 3) for any caller that is not `--by watchdog`** |
| `live [--json]` | prints the live running count: what really runs on the host (build-limit@1's count, the one the hard limit refuses on), or the booked slots when that count is not known. `--json`: `agent-slots-live@1` `{ live, source: host \| snapshot \| slots, booked, max, free, emergency, at }`. The dispatcher reads the same count as its hard limit |

`reap` and `sweep` still answer for the callers that have not moved yet (the launcher's sweep before a start, the
reaper cron); they are to be retired onto the watchdog's pass.

### What the watchdog follows (Dec 7 2026)

Three settings are not the watchdog's own. Each follows one key of the Claude settings document
(`/projects/_shared/_data/claude/settings.json` → `values`; `AXF_CLAUDE_SETTINGS_FILE` in tests), read on every pass
(`policyOf()`), so the watchdog, the dispatcher and the accounts router cannot disagree. `watchdog.mjs policy [--json]`
and `status` show them; setting one on the watchdog is refused with where it lives.

| Watchdog setting | Follows | |
|---|---|---|
| `switchAccount` | `accounts.mode`: `one` \| `multi`, default `multi` | on in multi-account mode, off in one-account mode: in one-account mode nothing switches accounts. Carried in `status` → `settings.switchAccount` and `policy`; never stored |
| retries | `pipeline.retries`: a whole number 0–20, default 3 | a stop that failed is tried again on later passes this many times (`watchdog-last.json` → `failures`); then the watchdog gives up on that target, stops trying and tells Brett once (`gaveUp`). A retry of a failed stop is not counted against its launcher as a new offense |
| alerts | `pipeline.alerts`: minutes between FYI batches (0 or `each` = every FYI at once), `batched`, or `{ fyi, batchMin }`; default batched every 30 min | an FYI (severity `info`) is held in `watchdog-batch.jsonl` and sent as one alert when the oldest has waited the window; anything that needs Brett (`warning` and up: a live session left running, evidence not read, a failed stop, a store jump, an unreadable store, missing infrastructure) goes at once and takes the held FYIs along. There is no off: `notify` stays `true` and `off` is refused |

Reversible: `watchdog.mjs restore <build> --why "…"` puts a parked build back to the status it left and on the list
(`launch`), so the next pass leaves it. A stopped session is relaunched by the dispatcher once its build is back.

Settings (`watchdog.mjs settings --enabled on|off --dry-run on|off --interval 5-20 --grace <s> --quiet <s> --why "…"`;
`quietSec` 60–86400 is how long a quiet log still counts as life):
on, **dry run on** by default. Dry run decides, logs and sends the FYI with "would have", and stops nothing; it stays on
until every launcher (dispatcher, lander, hand builds) writes the file before it starts something, or the first
enforcing pass would park every build the dispatcher holds.

Alerts: one per pass that found something new, `POST /api/alerts` source `pipeline`, key `expected-state:watchdog:<at>`,
notify type `expected-state.watchdog` (build orchestrator `notify.json`), pushed to AmberX at normal priority; sent at
once or batched as `pipeline.alerts` says (above).

Reach it: CLI above · REST `GET /api/plugins/build-orchestrator/expected-state/watchdog`, `…/watchdog/log`, <!-- axf-plugin:build-orchestrator -->
`PUT …/watchdog/settings`, `POST …/watchdog/restore` <!-- axf-plugin:build-orchestrator --> · MCP / voice: plugin
commands `expected-state-watchdog`, `expected-state-watchdog-log`, `expected-state-watchdog-settings`,
`expected-state-watchdog-restore`. A pass itself runs on the host only (it needs the host's tmux and processes).

### Expected infrastructure (Dec 1 2026)

Some things the pipeline needs on the host are not builds. `EXPECTED_INFRA` in `deploy/expected-state/watchdog-core.mjs`
lists each one as expected; the watchdog never stops any of them and flags one that is missing (`infra-missing`, one
FYI, with the command that puts it back). The last pass keeps what it found in `seen.infra`. An open list.

| id | What | Installed by |
|---|---|---|
| `lander-keep-tmux` | drop-in `axf-lander.service.d/keep-tmux.conf` (`KillMode=process`): the end of a lander tick must not kill the tmux sessions it started | `axf_lander_install` (`framework/deploy/axf-deploy.sh`) |
| `tmux-keepalive` | `tmux-keepalive.scope`: the always-on tmux server in its own scope, with the idle session `keepalive` | `deploy/tmux-keepalive/keepalive.sh` (`tmux-keepalive.service`) |
| `tmux-keepalive-timer` | `tmux-keepalive.timer`: at boot and every 5 minutes, brings the server back | `axf_tmux_keepalive_install` |
| `claude-loop` | `claude-loop.timer` and the session prefix `axf-claude-loop`: the overnight check-in belongs to no build on purpose; it is never judged by build ID and never stopped | `deploy/claude-loop/install.sh` |
| `gate-drill` | `axf-gate-drill.timer`: the nightly gate drill (every gate proved in a sandbox; one phone alert only on a miss) | `deploy/gate-drill/install.sh` |
| `pipeline-status` | `axf-pipeline-status.timer`: every minute the VPS writes the pipeline status snapshot the console reads | `deploy/pipeline-status/install.sh` |

Both used to be hand patches on the VPS (Nov 30 2026). The deploy script installs them on every deploy, idempotently
(`bash framework/deploy/test.sh` checks the files, the calls and a second run).

## Root cause (expected-state-cause@1)

Stopping a thing is not enough: whatever started it would start it again. For every session, `claude -p` process and
build the watchdog stops, it records what launched it, blocks that launcher from starting the same thing again, and
alerts. It files no junk fix builds (Dec 7 2026): only the same problem repeating on a known build is handed to a Fable
fix build, left in Pending. Nothing is fixed by hand.

| | |
|---|---|
| Decisions | `deploy/expected-state/cause-core.mjs` (pure: `attribute()`, `thingOf()`, `record()`, `blockOf()`, `clear()`, `fixBuild()`, `escalationOf()`) |
| Runner | `deploy/expected-state/watchdog.mjs` (`blocks`, `clear`, `gate`; the pass does the rest) |
| File | `watchdog-blocks.json` beside the expected-state file (`expected-state-blocks@1`) |

**What launched it** (`attribute()`, nearest evidence first): a launch stamp (`@axf_launcher` on the tmux session,
written by `claude-headless.sh` from the gate's answer; `AXF_LAUNCHER` in a process's environment), else the parent
chain's command lines (the dispatcher `orchestrator.mjs tick` / `pipeline.mjs tick` before `cron`, since cron runs it;
the lander; the console; an interactive `claude` = a session), else the systemd unit (`axf-lander.service`,
`cron.service`, any other `*.service` = `systemd:<unit>`), else the tmux session the process runs in, else for a build
who put it in its active status (`statusBy`), else a login shell, else `unknown` (orphaned, no stamp). Launcher kinds
are an open list: `dispatcher · lander · cron · systemd · session · console · shell · unknown`; the key is `kind:name`.

**The same thing** (`thingOf()`): `build:<id>` (a session of a build is its build), `session:<name>` without the
`-HHMMSS` a relaunch beside a live one gets, `process:<command line>` with its numbers masked.

**The block** (out of dry run): one per (launcher key, thing), id `<launcher>-<hash>`. It holds until it is cleared
(`watchdog.mjs clear <block id | launcher key | thing> --why "…"`) or the thing is put on the expected-state list
(approved since: nothing to block). Enforced twice: `claude-headless.sh` asks `watchdog.mjs gate --pid $$ --session …
--build …` before every tmux session (exit 3 refuses the launch and gives back its slot and limit place; the refusal is
counted on the block), and the next pass gives a blocked launcher's session no grace. A gate that cannot answer never
stops a launch.

**A closed build starts nothing** (Dec 3 2026): the same gate also refuses (exit 3, no block needed) when the build the
launch names (`--build`, the launcher's `AXF_BUILD_ID`) is in the store and is not open: complete, archived, rejected
or deleted. A build the store does not know yet (a hand build gets its record after it starts), a launch that names
no build and the Pipeline Autofixer are not refused. The dispatcher holds the same rule on its own side: it asks the
store right before and right after each launch, and a Pipeline 2.0 build that is archived, cancelled or deleted while
its steps are in their slots has those sessions stopped at once and again by every full pass on the host
(`stopClosedSessions`). <!-- axf-plugin:build-orchestrator -->

**The fix** (`fixBuild()`; no junk fix builds, Dec 7 2026): a first stop files nothing: the launcher is blocked, the
stop is logged and alerted. An unknown session (its name names no build in the store) and a stray `claude -p` process
never get a fix build, however often they come back: they are alerted and, as repeat offenders, escalated. Only when
the same launcher starts the same **known** build's session again (a repeat offender, below) does the watchdog file one
build `watchdog-fix-<launcher>-<hash>` in the orchestrator, one step pinned to **Fable**, carrying the evidence and the
order: fix the launcher in code so it does not start the thing; never by hand, never by widening the rule; a test;
clear the block when merged. The fix build is left in **Pending**: nothing the watchdog files queues itself. A block
that has a fix build and is hit again adds a note to it instead of filing a second one.

**Repeat offenders**: a block hit `REPEAT_AT` (2) times, or a launcher with `LAUNCHER_REPEAT_AT` (3) stops over its open
blocks, is escalated on AmberX: `POST /api/alerts` source `pipeline`, key `expected-state:repeat:<block>:<n>`, severity
critical, notify type `expected-state.repeat` (pushed, high), at most once per block every 6 hours. A cleared block hit
again starts with its old count, so it is a repeat offender at once.

Dry run reports the launcher of every would-be stop ("would block it and alert") and writes no block and files nothing.

Reach it: CLI `watchdog.mjs blocks [--all]`, `clear …`, `gate …` · REST `GET …/expected-state/watchdog/blocks`,
`POST …/watchdog/clear` <!-- axf-plugin:build-orchestrator --> · MCP / voice: plugin commands
`expected-state-watchdog-blocks`, `expected-state-watchdog-clear`; `expected-state-watchdog` (status) lists the open
blocks too.

## The page (view:expected-state)

Console → Builds → **VPS watchdog** (`apps/console-web/plugins/build-orchestrator/web/ExpectedState.tsx`): Brett's <!-- axf-plugin:build-orchestrator -->
monitor. It re-reads every 15 s while open and on every `builds.updated` event; there is no Refresh button. Tabs
(framework TabGroup `expected-state.tabs`):

| Tab | Shows |
|---|---|
| Allowed vs running | the expected-state list beside what the last check saw running (`seen` in `watchdog-last.json`: every `axf-*` session with its launcher, every active build, every `claude -p`), each with its verdict |
| Stopped | everything stopped, parked or flagged, why, what launched it and its fix build; **Undo (unarchive)** on a parked build (= `restore`) |
| Launchers & fixes | every block (open and cleared), how often it was hit and refused, the Fable fix build it opened; **Lift block** (= `clear`) |
| Checks | the last check and every check that found something; settings changes and undos |
| List changes | every change to the expected-state list, word for word, who and when |
| Settings | on/off, dry run, interval (5–20 min), grace, FYI to the phone |

The console runs in a container and cannot see the host's tmux, so "actually running" is what the last check saw
(`seenOf()` in `watchdog-core.mjs`, at most 200 per list).

| Door | How |
|---|---|
| Deep link | `view:expected-state`, `view:expected-state/tab:expected-state.tabs=<tab>`; action `expected-state.open[:<tab>]` (the FYI's link) |
| Console actions / voice | `expected-state.open`, `expected-state.status`, `expected-state.set:<key>:<value>`, `expected-state.restore:<build>`, `expected-state.clear:<block>` |
| Console control | `panel:expected-state` (get / set the tab), `setting:expected-state.watchdog.<enabled\|dryRun\|intervalMin\|graceSec\|notify>` |
| REST / MCP / CLI | the routes, plugin commands and `watchdog.mjs` commands above: the page calls the same routes |

## The guard and the server watch (expected-state-guard@1)

| | |
|---|---|
| Decisions | `deploy/expected-state/server-core.mjs` (pure: `guardOf()`, `serverOf()`, `alertOfGuard()`) |
| Runner | `deploy/expected-state/guard.mjs` (`run [--dry-run]`, `status`, `log`) |
| Units | `axf-expected-state-guard.service` + `.timer` (every 2 minutes), installed by `install.sh` with the watchdog's |
| Files | beside the expected-state file: `guard-state.json`, `guard.jsonl`, `watchdog-outbox.jsonl` |

**Never quits.** Each run checks the watchdog: its timer and path units active (a failed one is `reset-failed` and
re-enabled), a pass within 2 × `intervalMin` + 5 min (else one is started). "Watchdog down" and "watchdog back up"
each go to the phone once (notify type `expected-state.health`, high). Switched off on purpose is not down. The pass
unit has `StartLimitIntervalSec=0`: on Nov 30 2026 a burst of ref changes tripped systemd's start limit and failed the
path unit for good, which is the first thing the guard caught.

**The server** (setting `serverWatch`, on): the disk over `diskPct` (85) is cleaned in order of least harm (setting
`cleanup`, on): the Docker build cache older than a day, build folders (`AXF_BUILDS_DIR`, `/root/axf-builds`) of
builds that are finished or gone from the store, untouched 3 days, not on the list and not in use by any process
(`git worktree remove`, else `rm`), backups (`AXF_BACKUP_DIRS`, `/root/backups`) beyond the newest 3 and older than 7
days. The 5-minute load over cores × `loadFactor` (2) stops only processes over 50 % CPU for 30 min in the folder of a
build that is not on the list; everything else is named in the alert. The console not answering `/api/health` twice in
a row is restarted (`docker restart`). Each goes to the phone once when it starts and once when it is back to normal
(notify type `expected-state.server`, high), with what was done and how much disk it freed. Nothing with
`pipeline-autofixer` in it is touched.

**No alert is lost.** An alert the console does not take (down, restarting) waits in `watchdog-outbox.jsonl` and is
sent, oldest first and marked "held since …", by the first guard run that finds the console up. The watchdog's own
FYIs use the same outbox.

**Word for word.** Every update Claude and sessions send the expected state is a history line with `by`, `at`, `source`
and `said` (the request as sent) — see History above; the page's List changes tab shows them.

Reach it: CLI `node deploy/expected-state/guard.mjs status|log|run --dry-run` · REST `GET …/expected-state/guard`,
`…/guard/log` <!-- axf-plugin:build-orchestrator --> · MCP / voice: plugin commands `expected-state-guard`,
`expected-state-guard-log`; settings `serverWatch`, `cleanup`, `diskPct`, `loadFactor` through
`expected-state-watchdog-settings`, `expected-state.set:<key>:<value>` and `setting:expected-state.watchdog.<key>` ·
the page: summary chips (watchdog / console down since, disk / load high, alerts held, guard last ran), Checks →
Server and guard, Settings.
