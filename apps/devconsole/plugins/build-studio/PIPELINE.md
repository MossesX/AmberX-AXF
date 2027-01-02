# The pipeline contract (build-pipeline@1)

Build Studio owns the plans, the queue and the one status field. A pipeline is whatever takes builds from the queue
and reports back. It never reads Build Studio's rows: it runs Build Studio's commands through the shell
(`POST /api/shell/run` `{ "command": "build-studio.pipeline.next", "args": {…} }`, or `ctx.run` from another plugin)
and Build Studio checks every move.

There is no stub. Whoever drives a pipeline says it is there with `build-studio.pipeline.hello`
`{ adapter, label, state, note }` on every pass; with no hello in the last 10 minutes `pipeline.status` says `none` /
`off`, queued builds keep "Waiting for pipeline" and nothing starts.

**Only one pipeline ever drives.** This Build Studio starts with its driver **off**: the old Build Studio and its
pipeline keep running the builds, and nothing is handed out or taken here until the driver is switched over
(section 6).

Typed shapes: `pipeline.ts`. Statuses and who may move them: `contract.ts`. The driver: `driver.ts`.

**Locked by a test:** `build-studio.test.ts` fails when the table in section 2 differs from `contract.ts` → `pipeline`.

## 1. What the pipeline takes

| Command | What it answers |
| --- | --- |
| `pipeline.next` `{ limit?, lane?, rules?, queued? }` | the queued builds that may start now, in the order to take them: emergency sends first, then queue order. Nothing while paused, at most builds at once minus what is running. `queued: true` adds `queued`: every queued build of the lane (up to 20) with its steps, so the pipeline works out their real files before one is taken (a folder in a plan's list is a scope, not a file) and the hold between builds compares real files |
| `pipeline.running` `{ lane?, rules? }` | the builds already in the pipeline (`splitting` … `landing`; a test build that is over, at `built` unless it was sent to land, is not listed: it is no longer the pipeline's to move), each with its steps, their `status` and `result`, its `groups`, plus the brake and the steps asked to stop |
| `pipeline.groups` `{ id }` | the build's steps split into groups that run side by side |
| `pipeline.slots` `{ id? }` | the step slots: total, used, free, what is in each; with `id`, what that build may take (`freeFor`, `ahead`, `reserved`). The total is the slot limit worked out from the power when there is one (`from: power`, section 9), else the step slots set by hand. Every slot in use says where its step runs (`where`: `vps` or `runpod`, `whereSaid`, `pod`), a free one where the next step goes (`next`) |
| `pipeline.pods` | the build pods on RunPod: `pods` (each with its name, state, cores, memory, slots, busy, steps, price an hour and cost so far), `view` (how many, how busy, USD an hour, USD so far, the last RunPod trouble, dead pods not yet heard) and `image` (what a new one starts from). A read: also by voice ("show the build pods") |
| `pipeline.waits` `{ id, steps?, files? }` | the steps that may not start now because a run on the same files is going or due first |
| `pipeline.kills` | every running step asked to stop |
| `pipeline.status` | the pipeline as Build Studio sees it, and how much is queued and building |

- **The driver.** Every answer above carries `driver` `{ on, holder, epoch }`. While `on` is false (the old Build
  Studio drives) `pipeline.next` and `pipeline.running` hand out nothing, `pipeline.kills` is empty, and
  `pipeline.hello` and `pipeline.report` are refused. A pipeline keeps the `epoch` it was last told.
- **The build.** `{ id, title, notes, priority, model, scopes, rules, steps: [{ id, title, text, model, files, brief, … }], … }`.
- **The steps that run.** A plan's own steps are planning notes and stay as they were written (`steps` on the plan).
  The pipeline's splitter makes the build steps from the whole plan and reports them once, while the build is
  splitting (`design`, section 2). Build Studio keeps them beside the plan's steps (`buildSteps`), each linked to the
  planning steps it covers (`covers`), and from then on everything works on them: `steps` in `pipeline.running` are
  the build steps (the plan's own go along as `planSteps`, never run and never reported on), and so are the groups,
  the slots, the waits, kill and keep going, the fix runs' retests, the PR and the notes files. A recall, a stop or a
  re-plan of a failed build drops them: the plan is back as it was, with no build step left over, and the next send
  is designed anew. A build with no build steps (not designed: the splitter fell back, or it was running before build
  steps were kept) runs its plan's own steps, as before. The build's row says how many build steps the splitter made
  from how many, how many start at once, and shows the split log.
- **The model of every step.** Never a blank: `model` = the pick made by hand for the step, else the pick made by hand
  for the whole build (a pick made by hand always wins), else the model the pipeline's splitter picked for the step
  while splitting (it reports `splitModel`, fable or opus, and `splitModelWhy`, its one line why, with the step; kept
  on the step until its title or text is edited), else, only when the splitter could not answer for the step, the
  word lists in `contract.ts` (a Fable word → Fable, else an Opus word → Opus, else unsure → Fable). `modelFrom` says
  who picked (`step` | `build` = by hand, `splitter`, `auto` = the word lists), `modelWhy` the reason, `modelPick`
  what was picked by hand. The split log has one line per step saying the same. Never Sonnet or Haiku. A step that is running or has run keeps its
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
  every step to do, the build steps the splitter made dropped (the plan as it was written), and its PR, CI and fix
  PRs cleared (kept once in `build.stopped`). While asked to stop, a report
  may only move it to `stop.to` or `failed`. Never while `landing`.

## 2. What the pipeline reports

`pipeline.report`, one report at a time:

```json
{ "id": "p-…", "status": "building", "note": "split into 3 groups",
  "branch": "claude/…", "pr": { "number": 812, "url": "…", "base": "main", "stackedOn": 811, "state": "open" },
  "ci": { "state": "red", "url": "…" },
  "steps": [ { "id": "s-…", "status": "done", "result": "…", "files": ["a.ts"], "doing": "…", "error": "…", "progress": { "commits": 3 } } ],
  "split": { "how": "words", "lines": ["…"] },
  "design": { "slots": 6, "steps": [ { "id": "s1", "title": "…", "text": "…", "files": ["a.ts"], "after": [], "why": "", "minutes": 20,
                                       "covers": ["s-…"], "modelPick": "", "splitModel": "opus", "splitModelWhy": "…" } ] },
  "fixPr": { "number": 813, "url": "…", "touches": ["a.ts"], "state": "open" },
  "merged": { "sha": "…", "at": "…" } }
```

`design` = the build steps the splitter made from the whole plan. It is taken only while the build is splitting
(with the move to `splitting`, or after it) and before any step has started; a second one before anything started
replaces the first. Every build step names the planning steps it covers (`covers`, their ids) and every planning step
must be covered: nothing in the plan may be dropped. `after` names build steps before it in the list (by the `id` it
was reported under), `why` says why it waits, `modelPick` is a model set by hand on a planning step it does the work
of, `splitModel` the splitter's own pick. Build Studio gives every build step an id of its own (the reported one is
kept as `ref`) and answers the build with `buildSteps`: those ids are the ones every later report uses. A design that
is refused changes nothing and the refusal says "were not taken"; the pipeline then builds the plan's own steps and
says so loudly (the build's note, the split log, an alert).

**How big a report may be (Dec 30 2026).** A report with `design` goes in one call, whole: never cut, never in
pieces. The largest design the splitter makes is 40 build steps (`DESIGN_MAX_STEPS`) of up to 12,000 characters each
(`DESIGN_TEXT_MAX`, pipeline `host/splitter.py`), about 500 KB. The limits on the road:

| Where | Limit | Over it |
| --- | --- | --- |
| the pipeline's door (pipeline `host/door.py`, `BODY_MAX`) | 1000 * 1024 bytes (1,024,000), a little under the console's | refused before anything is sent, with its size and this limit in the words |
| the console on `/api/shell/run` (`server/host.ts`, `MAX_RUN_BODY_BYTES`) | 1 MB (1024 * 1024 bytes) | 413, "over 1 MB"; the server stops reading at the limit and nothing runs |
| the console on every other road (`MAX_BODY_BYTES`) | 64 KB (64 * 1024 bytes) | 413, "over 64 KB" |

Build Studio's store and its answer keep the design whole. Proved end to end, the real door through the real host:
`apps/devconsole/server/pipeline-report-limit.test.ts`.

Every field but `id` is optional. `epoch` (the driver's, as the pipeline was last told it) may be sent with a report:
one that differs from the driver's epoch now is refused, so a pipeline started before a hand-over never moves a build
after it. A status the contract does not allow is refused: the pipeline can never move a build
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
  more is refused. The number is the slot limit worked out from the power (section 9): on RunPod what the pods
  carry, with no fixed top; on the VPS what the VPS carries, never more than the step slots set by hand (the number
  in the table above) and never more than 12. When the power cannot be asked, it is the number set by hand. With two builds at once the first in line (an emergency send first, then the one that started
  first) gets slots first; a later build takes what is left.
- **Never two step runs on the same file at once.** A step that lists a file (or a folder holding it) waits while a
  step that meets it is running in any build, or is due now in a build ahead of it. A step that lists no files is
  never held.
- **Two builds over the same files.** A queued build that lists a file a build in the pipeline lists is held:
  `pipeline.next` hands out the next queued build that touches none of them, and a later build touching a held
  build's files waits behind it. Emergency sends and builds that list no files are never held.
- **Status and notes files are never a clash.** `_claude/THREADS.md`, `_claude/memory/STATUS.md`,
  `_claude/memory/decisions.md`, `tracker.json` and anything under `changes/`, `sessions/` or `_claude/builds/notes/`
  never meet (`isNotes` in `model.ts`): not in the groups, not between step runs, not between builds. A step writes
  its lines in a notes file of its own and the pipeline adds them to the shared files once, when the build's steps
  are brought together; the pipeline also reports every step's list without them.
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

## 6. Who drives (build-studio-driver@1)

Builds were running in the old console while this Build Studio was made, so there are two Build Studios for a while
and only one of them may drive. The lock is one part of this store's document, checked in the same write as every
change it guards.

| | The old Build Studio drives (the start) | This Build Studio drives |
| --- | --- | --- |
| The driver here | Off | On |
| Plans, the queue, the brake, the archive here | shown, as last read from the old one; every change is refused and says where to make it | changed here |
| A pipeline here | handed nothing; hello and reports refused | takes builds and reports |
| The clock here | stops no step | watches the steps |
| A reading of the old one (`driver.sync`) | taken | refused: nothing is read over these rows |

- **Reading the old one.** `driver.sync` `{ state, archive?, archiveIds?, testLog? }` puts what the old Build Studio
  holds on this one's rows (`importer.ts`): every plan and build under its own id with its steps, status, queue place,
  history, PR, CI and fix PRs; the brake and its numbers; the app list; archived rows and test runs in full. A reading
  replaces the copy of what it names and removes the copy of what the old one no longer has, so nothing is lost and
  nothing is there twice; the same reading again changes nothing. What was made here is never touched. The plugin
  reaches nothing but its own tables, so the reading is carried to it by the relay (`relay.ts`), which only reads
  the old console (GET) and never writes to it.
- **The switch.** `driver.take` ("switch the driver over") hands the driver to this one. It is refused unless the
  last reading is under 2 minutes old and says the old pipeline is **off**, and while a build is landing. It asks
  first: the second ask within 30 seconds (or `confirm: true`) does it. No plan or build is changed by the switch: a
  build in progress keeps its status, steps, results, branch, PR and history, and the pipeline here is handed it by
  `pipeline.running` to carry on from where it was. The old pipeline must stay off from then on; the old console is
  not changed by any of this, so switching it back on there is a person's mistake this side cannot stop, only show.
- **Handing it back.** `driver.release` ("hand the driver back") is the same switch the other way: refused while a
  pipeline is on here (it says hello with state `off`, or is quiet for 10 minutes) or a build is landing, asked
  twice. Nothing here is removed. The answer carries `export`: every plan and build as the old one keeps them, and
  `changed`, the ones made or moved here since the switch, to be told to the old Build Studio before its pipeline is
  switched on again (it reads nothing from here by itself).
- **What a hand-back carries.** `driver.export` (read only) says which plans and builds were made or moved here since
  this one took the driver (`changed`), every plan's id in order (`order`), the brake and the app list; with `id` it
  answers that one plan as the old one keeps it. The switch's way back (`deploy/devconsole-switch.mjs`, asked through
  the Pipeline plugin's `switchback`) reads it **before** the release, writes those plans into the old store, reads
  them back, and only then hands the driver back. So a reading from the old one afterwards finds every plan made here
  there too, and keeps it once.
- **The epoch** goes up by one with every hand-over, either way. `driver.changed` is told with the new holder.
- `driver` ("who drives the builds") says who drives, since when, what the last reading held, and what stands in the
  way of a switch now.

```bash
npx -y tsx relay.ts watch   --from <the old console> --to <this console>   # a reading every minute
npx -y tsx relay.ts take    --from <the old console> --to <this console> --yes
npx -y tsx relay.ts release --to <this console> --yes
```

**Locked by a test:** `driver.test.ts`.

## 7. The Fix Library

Failures that were seen before, each with what fixes it (`fixes.ts`; on the screen under **Testing → Fix Library**).
A fix run reads it before it starts, so a known failure is never worked out twice:

- `pipeline.fixes` `{ id? | app? }` answers `{ fixes, brief }`: every entry (`id`, `title`, `fails`, `fix`, `app`,
  who added and changed it, and when) and `brief`, the library as text for the fix run's brief: one block per entry
  (its name, **What fails**, **What fixes it**), the entries of the build's app first. An empty library answers an
  empty `brief`; the fix run goes on without one.
- A fix run that solves something new adds it with `fix.add` `{ title, fails, fix, app?, by }` (`by` is the pipeline's
  name, so the entry says where it came from). The same name twice is refused: change the entry with `fix.edit`.
- The library is this Build Studio's own (the old one holds none), so it is read and changed whoever drives the
  builds. It is one part of the plugin's document on axHub (`fixes`), never a file in a checkout.

**Locked by a test:** `screen.test.ts`.

## 8. Clashes and forecasts

The splitter's file list for a step is a forecast. Steps that share no forecast file run side by side, each in a
worktree of its own, and the pipeline compares what each really changed when it brings them together.

- A step's done report may carry `beyond`: the files it changed beyond the splitter's forecast (never for a step
  whose list is the plan's own: that list is a fence). They are kept on the step and in this Build Studio's document
  (`forecasts`, one row of the state table on axHub; `forecast.ts`): the step's name, its app, what was forecast and
  what it changed beyond it. The newest 300 are kept.
- Every build `pipeline.next` hands out (taken or `queued`) carries `forecast` `{ files, like }` on each step whose
  files are the splitter's to work out and whose name is like a step seen before (half its words or more, the same
  app): the files that step changed beyond its forecast, and which steps they come from. The splitter adds the ones
  that exist to its own forecast before the groups are made. No command of its own: nothing new is asked.
- A report may carry `clash`: `{ step, state: "again" | "in" | "failed", again, files, with, kind, kept, costS,
  tookS, text }`. `again` = two steps changed the same file and could not be put together: the step that finished
  first (`with`) is kept, `step` runs again on top of it (`again` = which re-run, never one of its tries; `costS` =
  the run that has to be done again; `kept` = the commit its first work is kept at). `in` = the step that ran again
  is in (`tookS` = how long the re-run took). `failed` = it still clashed after the cap. Each is a line of the
  build's history in plain words (what clashed, which step is kept, which runs again, the cost in time), is kept on
  the build (`build.clashes`, the pipeline's own words in `text`) and, for a test build, is an event of the test log.

## 9. Running a step: `pipeline.step` (build-studio-runs@1)

One host-only command places, runs, follows and stops a step, wherever it runs: `build-studio.pipeline.step`
`{ do, … }`. Behind it the switch for RunPod slots or VPS slots, the pool of build pods, the pods' runner, the
dispatch, the slot limit and the measuring are made once for the plugin (`runs.ts`). A pipeline that starts its steps
through it never has to know where a step runs.

A step is named by its build and its own id (`build`, `step`; the run's id is `<build>/<step>`). Every answer carries
`do`, `driver` `{ on, holder, epoch }` and `said` (one plain line). What is refused answers `ok: false` with `code`
`invalid` (or `not_available` for a step that was never sent) and the reason in `message`; nothing was started then.

| `do` | Takes | Answers |
| --- | --- | --- |
| `slots` | nothing | how many steps may run at once and why a step waits: `atOnce` (the number), `running`, `free`, `over` (running past it: none is ended), `top` (`12` on the VPS, `null` on RunPod: no fixed top, more than 12 is a valid answer), `from` (`power`: worked out, or `setting`: the step slots set by hand), `mode` (`automatic` or `own`), `runsOutFirst` (`cpu`, `memory`, `spending`, `accounts`), `limitWhy` (where the number came from, one line), `on` (the side new steps go to now: `vps` or `runpod`), `switch` (the side that is switched on), `usingVps` (RunPod is on but down, and the fallback sends steps to the VPS), `waits` (true = a step sent now would wait), `waitsCode` (`no_day_limit`, `day_limit`, `no_key`, `wrong_key`, `no_credit`, `not_answering`, `over_limit`, `no_limit`, `no_price`, `full`) and `why` (why it waits, in plain words), and `limit` (the whole slot limit, when one was worked out) |
| `place` | `{ build, step }` | where a step that starts now would go, with nothing started: `where` (`vps` or `runpod`), `whereSaid`, `waits`, and `why` and `code` when it would wait, plus `slots` (the answer above) |
| `run` | `{ build, step, branch, epoch, repo, brief, model, base?, timeoutMs?, commitMessage?, attempt?, keys? }` | the step is placed and started: `run` (below). It answers once the step is placed, or at once when it has to wait (`run.state` = `back`, `run.why` says why; nothing was started). A step that is already running answers `already: true` and is not started again |
| `follow` | `{ build, step, from? }` | `run` (below), `lines` (the step's log lines from `from`, at most 500, keys blacked out), `next` (read on from here), `dropped` (lines before these that are gone), and `report` once it is over: what to send as the step's entry of `pipeline.report` → `steps` |
| `stop` | `{ build, step, waitMs? }` | ends it now, wherever it runs: `stopped`, and `run` as it is after (it may still be `running` for a look or two on a pod; follow it to `stopped`) |
| `ended` | `{ build, step, state: done \| failed \| stopped \| timeout, exitCode?, why?, left?, usage? }` | for a step the host ran itself (`run.runBy` = `host`): it is over. `usage` is what the host measured (`{ cpuCores, cpuPeak, memGb, seconds, machine: { cores, memGb } }`, the shape a pod's runner reports); without it the row is time only. Answers `run` and `report` |
| `list` | nothing | every run kept: `runs`, and how many are `running` |

**`run`**: `{ id, build, step, attempt, state, ended, over, done, backInLine, where, whereSaid, pod, podName, runBy,
why, branch, commit, pushed, exitCode, left, report, epoch, startedAt, endedAt }`. `state` is `starting` (not placed
yet), `running`, then one of `done`, `failed`, `stopped`, `timeout` or `back`. Only `done` is done. `back` = the step
is in line again and nothing of it is done: it had to wait (the switch, the slot limit, no build pod), or its pod died
in the middle. `report` is `{ id, status: done | todo | failed, result, error? }`: `back` and `stopped` report `todo`.

**Where a step runs, and who runs it.**
- The switch says where (`slots.which`, `slots.runpod`, `slots.vps`; section 3). It is asked once, when the step
  starts: changing it never ends or moves a running step.
- **On a build pod** (`run.where` = `runpod`, `run.runBy` = `console`): Build Studio takes a slot on a pod (starting
  one when none has room), sends the step to the pod's runner (`services/runpod-build-pod/README.md`), looks at it
  every 5 s and answers `done` only with a commit on its branch. Nothing more is asked of the host but `follow`.
- **On the VPS** (`run.where` = `vps`, `run.runBy` = `host`): the host runs the step itself, as it always did. It
  starts it when `run` answers `running` on the VPS, ends the step's processes itself when it is over or stopped, and
  says `ended`. The place, the slot and the measurement are kept here, so both sides are counted the same. The
  command takes no command line: the console starts nothing of a caller's choosing on its own machine.
- **Waiting.** RunPod slots on with no most-per-day limit, the limit reached, no RunPod key, no credit, no
  most-per-hour limit on the RunPod app, RunPod not answering, or every slot taken: the step is `back` with the reason
  in `why`, and nothing was started. Send it again on a later pass. With "Use the VPS when RunPod is down" on, a step
  that gets no build pod because RunPod is down runs on the VPS instead, and every new step still asks RunPod first.
- **A console restart.** Every run is a row (never its keys or its log). When the console comes up again a step that
  was running on a pod is picked up where it is, not started again; a step the host runs waits for its `ended` again.
  `follow` answers as before. A step on a pod that is gone by then is `back`.
- **A pod that dies** with steps on it: each of those steps ends `back`, and only when the last one has is the
  pool's report of the dead pod dropped, so a restart in between does not lose it.

**A step's keys.** A step that may go to a build pod is sent with its own keys in `keys`, by environment name:
`CLAUDE_CODE_OAUTH_TOKEN` (a Claude worker sign-in on his subscription, never an API key) and `GITHUB_TOKEN` (a
token for that step's push). With RunPod slots on, `run` without both is refused. They are held in memory until the
dispatch hands them to that one step (a pod: in its start call; a step the host runs needs none from here), then dropped. They
are in no row, no setting, no log line and no answer; every log line has them blacked out (as written, URL-encoded,
in base64, and anything shaped like a token).

**What the pool starts a pod from.** One setting, `pods.image` (default: the name and stable tag in
`services/runpod-build-pod/image.json`; a test fails when they differ). The pipeline's key to the pods' runners is the
secret setting `pods.runnerToken`, made by itself the first time a pod starts. A private image is pulled with the
registry sign-in of `pods.registryUser` and the secret `pods.registryToken` (empty = a public image, no sign-in).
RunPod itself is reached only through the RunPod app's guarded door (`runpod.build.door`): what costs money is asked
there first, and the yes is given only inside the switch's most-per-day limit and the app's most-per-hour limit.

**The slot limit.** `atOnce` comes from the RunPod app's power model (`runpod.power.model`, asked with what its Power
tab reads, the pool's pods and Build Studio's running and waiting steps). On RunPod there is no fixed top. On the VPS
the fixed top of 12 stays and automatic never goes over the step slots set by hand (`step-slots`), so the VPS never
runs more steps than before. When the power cannot be asked (the RunPod app is not there, or the VPS was never read)
the step slots set by hand hold, as before. A lower limit never ends a running step: new ones wait.

**Measurements.** When a run ends (done, failed, stopped or timed out; never `back`) one row goes to the RunPod
app's `power-usage` table (`runpod.power.usage.record`): the cores used on average and at most, the most memory, the
seconds, where it ran and on which pod, the step's model, the machine's size and how it ended. A run whose CPU and
memory nobody measured is kept as a time-only row; it is never counted into what a step is expected to use.

**Events.** `build-studio.step.placed` `{ id, build, step, where, pod, runBy }` and `build-studio.step.ended`
`{ id, build, step, state, where, pod }`.

**Locked by a test:** `build-studio.test.ts`.

