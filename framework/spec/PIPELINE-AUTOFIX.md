# PIPELINE-AUTOFIX — autofix@1, the Pipeline Autofixer's records

Status: contract since Nov 28 2026 (build `pipeline-autofixer`, step s1; Brett: "a headless session on the VPS that does
everything needed to fix the pipeline with zero human intervention, and a live UI screen to watch it."). Reference
engine: `framework/core/pipeline-autofix.mjs` (pure, no IO, no clock). Fixture:
`framework/spec/fixtures/pipeline-autofix.json` (`node framework/spec/check-pipeline-autofix.mjs`, `--write`
regenerates the `out` blocks). Web only; Kotlin twin deferred (PORTING.md).

## Why

One headless Claude session runs on the VPS until the pipeline works. It decides what to fix, makes the change, pulls
main, runs CI once, merges, tests, and moves on; it never asks Brett for anything. Brett watches it on one screen: a live
terminal, a live activity list with badges, and totals. The runner, the store, the REST / MCP / CLI surfaces and the
screen all need the same words for what the session is doing. This contract is those words: five records, the moves
between their states, and one reducer that turns the session's events into the document every surface reads.

Not an asset type: none of these records has a look. The screen is built from framework controls on the console's assets.

## Records

Every `norm*` returns the full shape in the key order below and is a fixed point. Every `validate*` reads the raw record
and returns `{ ok, errors[] }`. Times are ISO strings, `''` when not set. Costs are USD, rounded to 4 places, never
negative.

### run

| Field | Meaning |
| --- | --- |
| `id` | the run's id |
| `state` | `starting` · `running` · `stuck` · `restarting` · `waiting-missing` · `passed` · `stopped` |
| `startedAt` | when the run began (kept when the same run is restarted) |
| `lastSeenAt` | the newest heartbeat; never before `startedAt`, never goes back |
| `session` | the tmux / headless session name |
| `model` | the model the session runs on |
| `costUsd` | the session's cost so far, as it last reported it; never goes down |
| `lastTaskReadAt` | when the session last read its task memory |

| State | Meaning | May go to |
| --- | --- | --- |
| `starting` | launched, nothing heard yet | running, stuck, restarting, waiting-missing, stopped |
| `running` | working | stuck, restarting, waiting-missing, passed, stopped |
| `stuck` | silent for `STUCK_MIN` (10) minutes, or it said so | running, restarting, waiting-missing, stopped |
| `restarting` | the runner is replacing the session | starting, running, stuck, stopped |
| `waiting-missing` | every open job needs something only Brett can supply | running, restarting, stopped |
| `passed` | the full pipeline test passed | nothing (terminal) |
| `stopped` | ended without passing | starting |

`RUN_MOVES` is the table, `canMove(from, to)` reads it. Only a running run passes, and never while an activity is still
running. `isLive`, `isEnded` and `isStale(run, now)` answer the questions the runner asks.

### task memory

`{ doing, done[], next[], notes, updatedAt, rereadDueAt }`: the job in hand, the jobs finished (oldest first), the jobs
queued (first is next), free notes, when the memory was last written and when it must be read again. A job is in exactly
one place: `normTask` drops from `next` whatever is in `doing` or `done`.

**The 20-minute rule.** `rereadDue(task, now, { stuck, run })` is true when:

- `rereadDueAt` has passed (`REREAD_MIN` = 20 minutes after the last read), or
- the memory was never read, or there is no usable clock, or
- the run is stuck (`stuck: true`, or `run.state === 'stuck'`), however recently it was read.

`readTask(run, task, now)` is the read: it stamps `run.lastTaskReadAt` and sets `task.rereadDueAt` 20 minutes on.
Writing the memory (`taskOps.set / start / done / next / note`) stamps `updatedAt` and never moves `rereadDueAt`:
writing is not reading. A restart and a new run clear `rereadDueAt`, so a fresh session reads the memory first.
`rereadInMin` gives the minutes left for the screen.

### activity

`{ id, runId, kind, title, state, startedAt, endedAt, durationMs, costUsd, details }`

- `kind`: `action` · `check` · `test` · `fix` · `ci` · `merge` · `restart`
- `state` (the badge): `running` · `pass` · `fail` · `skipped`
- A running activity has no `endedAt` and `durationMs` 0; a finished one always has both, and `durationMs` is
  `endedAt - startedAt` whatever the raw record said. `activityDuration(activity, now)` gives the live figure for a
  running row.
- `details` (the expandable row): `{ commands[], output, errors[], files[], prs[], ciRuns[] }`. `prs` are
  `{ number, url, title, state: open | merged | closed | '' }` (a bare number, `#n` or a pull URL is accepted); `ciRuns`
  are `{ id, name, url, state }` with an activity state as their badge. `mergeDetails` appends lists and output and
  updates a PR or CI run already listed in place. Long output keeps its tail (`LIMITS.output`); long lists keep their
  newest entries.

### missing

`{ id, what, kind, why, at, notified }`: something the session cannot get by itself. `kind`: `token` · `key` · `tool` ·
`other`. `notified` is the ISO time Brett was told, `''` until then; `toNotify(missing)` lists the ones still to tell.
`missingId(kind, what)` gives a stable id, so the same gap reported twice is one record, logged at its first time and
told once. This is the only thing the Autofixer ever tells Brett.

### totals

`totals(run, activities, task)` → `{ progressPct, pass, fail, running, costUsd, next }`

| Field | Rule |
| --- | --- |
| `progressPct` | jobs done out of every job in the task memory (done + doing + next), a whole number rounded down. A passed run is 100; a run that has not passed shows 99 at most, because only the full pipeline test says it is finished. No jobs yet: 0. |
| `pass` / `fail` / `running` | this run's activities by badge (`skipped` is in none of the three) |
| `costUsd` | the run's own figure, or the sum of its activities when that is larger |
| `next` | the first job in `next`, `''` when nothing is queued |

Progress can go down: queueing a new job is an honest drop.

## The document and the reducer

`{ $axf: 'autofix@1', run, task, activities[], missing[] }` is what a store keeps (`emptyState`, `normState`,
`validateState`). `step(state, event)` → `{ state, ok, error }` applies one event `{ type, at, ... }`. It is total: an
unknown event, an illegal move or an event for a record that is not there returns the state untouched with `ok: false`
and the reason. `reduce` is `step(...).state`; `replay(events)` runs a whole log and lists what was refused.

Every accepted event from the session is a heartbeat, and a starting or stuck session that speaks is `running`.

| Event | Fields | Effect |
| --- | --- | --- |
| `run-start` | `id`, `session`, `model` | the same id from `stopped` or `restarting` keeps its history and cost; a new id replaces an ended run, clears its activities and keeps the task memory |
| `heartbeat` | `costUsd?` | alive; the cost so far |
| `stuck` | | → `stuck` (from the runner's clock or the session itself) |
| `resume` | | → `running` |
| `restart` | `session?` | → `restarting`; activities still running end as `fail` with the reason |
| `pass` | | → `passed`; refused while an activity runs |
| `stop` | | → `stopped`; activities still running end as `skipped` |
| `task-set` | `task` | the memory file was rewritten |
| `task-read` | | the 20-minute read |
| `task-start` | `item?` | start a job (default: first of `next`); the one in hand goes back to the front of `next` |
| `task-done` | `item?` | finish a job (default: `doing`) |
| `task-next` | `items`, `front?` | queue jobs; `front` to come back to one first |
| `task-note` | `text`, `append?` | notes |
| `activity-start` | `activity` | open an activity, `running`, id made up (`a<n>`) when absent |
| `activity-detail` | `id`, `details`, `costUsd?` | add to a running activity |
| `activity-end` | `id`, `state`, `costUsd?`, `details?` | close it: `pass`, `fail` or `skipped`; a closed activity is never reopened |
| `missing` | `missing`, `blocking?` | log a missing thing; `blocking` moves the run to `waiting-missing` |
| `missing-notified` | `id` | Brett was told (the first time is kept) |
| `missing-resolved` | `id` | it is here: the record goes, and a waiting run with nothing left resumes |

`tick(state, now)` is the runner's clock: it returns the events to send. A live run silent for `STUCK_MIN` gets `stuck`;
a run still silent after twice that gets `restart`; a run that ended, is restarting or is waiting for a missing thing is
left alone.

## Decisions

- **`notified` is a time, not a flag.** The screen shows when Brett was told; `true` in a raw record reads as "told when
  logged".
- **A resolved missing thing leaves the document.** The document is the live picture; the event log is the history.
- **`waiting-missing` is opt-in** (`blocking: true`). A missing thing normally does not stop the run: it moves on to the
  next job and comes back.
- **Progress is counted on jobs, not activities.** Activities have no known total; the task memory does.
- **Limits** (`LIMITS`): 1000 activities, 100 missing records, 500 done jobs, 200 entries per details list, 20 000
  characters of output. The newest are kept.

- **The session runs outside the build slots** (Brett, Nov 29 2026: "The auto fixer shouldn't even be using a slot").
  `deploy/pipeline-autofixer/run.sh` launches it with `claude-headless.sh --no-slot`: no agent slot, no queue, no
  hard-limit gate, not in `axf-builds.slice`. Its tmux session carries `@axf_slots=off`; `agent-slots.mjs` leaves such
  a session out of every view and sweep, `build-limit.mjs` neither counts nor adopts it (`OFF_SLOTS_ALLOWANCE` = 1:
  a second marked session counts as a build). One at a time stays run.sh's lock and session check; the restart cap,
  the fix cycle's runaway guard and the run's cost meter stay its guards. Host-only: no Kotlin twin.

## Not in this step

The JSON Schema file under `framework/schemas`, the `.d.mts` types, the store, the runner, the API surfaces, the screen
and the CI line for `check-pipeline-autofix.mjs` belong to the later steps of the build.
