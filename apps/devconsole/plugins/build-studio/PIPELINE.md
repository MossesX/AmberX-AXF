# The pipeline contract (build-pipeline@1)

Build Studio owns the plans, the queue and the one status field. A pipeline is whatever takes builds from the queue
and reports back. It never reads Build Studio's rows: it runs Build Studio's commands through the shell
(`POST /api/shell/run` `{ "command": "build-studio.pipeline.next", "args": {…} }`, or `ctx.run` from another plugin)
and Build Studio checks every move.

There is no stub. Whoever drives a pipeline says it is there with `build-studio.pipeline.hello`
`{ adapter, label, state, note }` on every pass; with no hello in the last 10 minutes `pipeline.status` says `none` /
`off`, queued builds keep "Waiting for pipeline" and nothing starts.

Typed shapes: `pipeline.ts`. Statuses and who may move them: `contract.ts`.

**Locked by a test:** `build-studio.test.ts` fails when the table in section 2 differs from `contract.ts` → `pipeline`.

## 1. What the pipeline takes

| Command | What it answers |
| --- | --- |
| `pipeline.next` `{ limit?, lane?, rules? }` | the queued builds that may start now, in the order to take them: emergency sends first, then queue order. Nothing while paused, at most builds at once minus what is running |
| `pipeline.running` `{ lane?, rules? }` | the builds already in the pipeline (`splitting` … `landing`), each with its steps, their `status` and `result`, its `groups`, plus the brake and the steps asked to stop |
| `pipeline.groups` `{ id }` | the build's steps split into groups that run side by side |
| `pipeline.slots` `{ id? }` | the step slots: total, used, free, what is in each; with `id`, what that build may take (`freeFor`, `ahead`, `reserved`) |
| `pipeline.waits` `{ id, steps?, files? }` | the steps that may not start now because a run on the same files is going or due first |
| `pipeline.kills` | every running step asked to stop |
| `pipeline.status` | the pipeline as Build Studio sees it, and how much is queued and building |

- **The build.** `{ id, title, notes, priority, model, scopes, rules, steps: [{ id, title, text, model, files, brief, … }], … }`.
- **The model of every step.** Never a blank: `model` = the pick made by hand for the step, else the pick made by hand
  for the whole build, else the splitter's own pick (the word lists in `contract.ts`: a Fable word → Fable, else an
  Opus word → Opus, else unsure → Fable). `modelFrom` says who decided (`step` | `build` | `auto`), `modelWhy` the
  reason, `modelPick` what was picked by hand. Never Sonnet or Haiku. A step that is running or has run keeps its
  model; nothing is assigned once a build is landing or landed. Assigning on a build that was already split splits it
  again (`build.split.models`, `build.split.resplits`, `build.resplit` until the splitter reports a split again; the
  event `build-studio.build.resplit`).
- **The rules.** Build Studio keeps no rules. The pipeline reads them through the rules store's one door and hands the
  list in as `rules` (`[{ id, title, text, why?, appliesTo? }]`) when it asks for builds. Each build then carries
  `rules` (the ones for every build, and the ones for one of its `scopes`; a build with no scopes named reads them
  all) and every step its `brief`: the rules, numbered, then `Step: <title>` and its text, then the files it may
  touch, then `Done means:` (the step's own `checks` first, then the defaults in `contract.ts` → `stepBrief`). With
  no rules handed in, the brief has no rules part.
- **Hand-over.** When a build reaches `queued` the event `build-studio.build.queued` is told; when a person pulls it
  back before it starts, `build-studio.build.recalled`. What is known of the pipeline then is kept on the build as
  `build.pipeline` (`waiting` when none is there).
- **Recall or stop a running build.** `recall` on a build in the pipeline moves nothing: the build gets `stop`
  `{ to, by, at, why, from }`, keeps its status and its slot, and the event `build-studio.build.stop.asked` is told.
  The pipeline stops its runs, closes its open PRs, deletes its branches and worktrees, and only then reports
  `status` = `stop.to` with `stopped` `{ stoppedRuns, closed, removed }`. Build Studio puts the build back there with
  every step to do and its PR, CI and fix PRs cleared (kept once in `build.stopped`). While asked to stop, a report
  may only move it to `stop.to` or `failed`. Never while `landing`.

## 2. What the pipeline reports

`pipeline.report`, one report at a time:

```json
{ "id": "p-…", "status": "building", "note": "split into 3 groups",
  "branch": "claude/…", "pr": { "number": 812, "url": "…", "base": "main", "stackedOn": 811, "state": "open" },
  "ci": { "state": "red", "url": "…" },
  "steps": [ { "id": "s-…", "status": "done", "result": "…", "files": ["a.ts"], "doing": "…", "error": "…", "progress": { "commits": 3 } } ],
  "split": { "how": "words", "lines": ["…"] },
  "fixPr": { "number": 813, "url": "…", "touches": ["a.ts"], "state": "open" },
  "merged": { "sha": "…", "at": "…" } }
```

Every field but `id` is optional. A status the contract does not allow is refused: the pipeline can never move a build
backwards into `planned`, and a person can never move one into a pipeline status.

| from | the pipeline may move it to |
| --- | --- |
| queued | splitting, building, failed |
| splitting | building, failed |
| building | testing, built, fix-pr, failed |
| testing | built, fix-pr, building, failed |
| fix-pr | testing, building, built, failed |
| built | landing, fix-pr, failed |
| landing | landed, fix-pr, built, failed |

The first `splitting` / `building` sets `startedAt`; `landed` / `failed` set `finishedAt`. Every move is a line in the
build's history (who, when, why) and the event `build-studio.build.status`.

## 3. The brake

Build Studio holds the brake, not the pipeline. Its numbers are settings of the plugin (they show in its settings);
each is set with its command below, and who changed one, when, from what to what is logged.

| Number | Command | Default, range |
| --- | --- | --- |
| Builds at once | `builds-at-once` | 2, 1 to 5 |
| Step slots | `step-slots` | 6, 1 to 12 |
| Queue limit | `queue-limit` | 20, 1 to 100 |
| Step time cap, minutes | `step-cap` | 30, 5 to 240 |
| Loop check: same thing in a row, same error, minutes with no progress | `loop-check` | 5, 3, 60 |

- **Pause.** `pause` / `resume` (and `test-lane.pause` / `test-lane.resume`), with who, when and why.
- **Enforced, not asked.** `pipeline.next` hands out nothing while paused and at most builds at once minus the builds
  running; a report that starts a build (`queued` → `splitting` / `building`) is refused while paused or full. Builds
  already started keep reporting, and giving up on a queued one (`failed`) is always allowed. Lowering a number never
  stops a running build or step.
- **Step slots.** At most that many step runs go at once across every build, both lanes. A report that would start
  more is refused. With two builds at once the first in line (an emergency send first, then the one that started
  first) gets slots first; a later build takes what is left.
- **Never two step runs on the same file at once.** A step that lists a file (or a folder holding it) waits while a
  step that meets it is running in any build, or is due now in a build ahead of it. A step that lists no files is
  never held.
- **Two builds over the same files.** A queued build that lists a file a build in the pipeline lists is held:
  `pipeline.next` hands out the next queued build that touches none of them, and a later build touching a held
  build's files waits behind it. Emergency sends and builds that list no files are never held.
- **The emergency lane.** An emergency send that finds every live slot full still starts, in one extra slot only
  emergency sends may take. Pause still stops it.
- **Queue limit.** A send to the live queue that finds it full is refused ("Queue full") and nothing is queued;
  `queue` with `limit` raises the limit first.
- **Fix cap.** One build gets at most 3 fix PRs; a report carrying one more is refused, and the pipeline reports the
  build `failed` instead. An attempt with no PR (`state: "abandoned"`, no `number`) counts.
- **Step time cap.** A step run past the cap is marked over time and asked about (the event
  `build-studio.step.overtime`); it is never stopped just for running long. `step.keep` lets it run and asks again a
  cap later; `step.kill` sets the step's `kill`, which the pipeline reads (`pipeline.kills`, and on the step in
  `pipeline.running`): it stops the run and reports the step `failed`.
- **Loop check.** The only time a step is stopped on its own: the same `doing` five times in a row, the same `error`
  three times, or a run that reports `progress` but shows none new for 60 minutes. Its `kill` is set (reason `loop`),
  it is marked `stuck`, and the event `build-studio.step.stuck` is told. A run that never reports `progress` is never
  stopped for that. The clock's pass runs once a minute (`time-check` runs it now).

## 4. The rules a pipeline must keep

1. **Parallel steps never touch the same file.** Two steps that list the same file are never in one group, order is
   kept across groups, and a step that lists no files runs alone. A listed folder (ending in `/`) meets every file
   in it. A step that lists `after` goes after every group holding one of those steps. The splitter reports the files
   it worked out as the step's `files` with `filesFrom: "splitter"`.
2. **A fix goes out as its own PR** (`fixPr`), listed on the build with its own number and state.
3. **Retest only what a fix touches:** the steps whose `files` meet the fix's `touches`, and any step with no files
   listed (`retest` on the fix PR).
4. **Statuses only through reports.** The pipeline never writes Build Studio's rows.

## 5. The test lane

A second lane beside the live line. Lanes never share a queue, a brake or a slot.

- `test-lane` (or `queue` `{ lane: "test" }`) queues a plan in the test lane; `{ land: true }` lets that one test
  build land on main.
- `pipeline.next` / `pipeline.running` with `{ lane: "test" }` read only the test lane; the live ones never list a
  test build. Its cap is 1 and its fix cap 3.
- A test build is over at `built`: it holds no slot there and a report that would move it to `landing` is refused.
- Every trip of a test build through the pipeline is one run in the test log (`test-log`, `test-log.run`): who sent
  it, an event for every report on it, and how it ended (`built`, `failed`, `landed` or `recalled`). The events are
  written in the same write as the build.
