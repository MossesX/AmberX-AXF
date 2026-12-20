# The pipeline contract (build-pipeline@1)

Build Studio owns the plans, the queue and the one status field. A pipeline is **one adapter** that takes builds from
the queue and reports back. The live adapter is the Pipeline v1 plugin (`build-pipeline@1`, on since Dec 12 2026),
moved along by its driver on the VPS host. There is no stub: with the pipeline switched off, `pipeline/status` says
`none` / `off`, queued builds keep "Waiting for pipeline" and nothing starts.

Typed interfaces: Python `server/pipeline.py` (`PipelineAdapter` Protocol), TypeScript `web/pipeline.ts`. Statuses and
who may move them: `contract.json` (one file both sides read).

**Locked by a test:** `test.py` (in CI) fails when the table in section 2 differs from `contract.json` → `pipeline`, when
`StepStatus` in `web/pipeline.ts` differs from `stepStatuses`, or when a build or step the server hands over carries a
field `QueuedBuild` / `PipelineStep` doesn't declare (or the other way round). Change all of them together.

## 1. What the pipeline takes

- **The queue.** `GET /api/plugins/build-studio/pipeline/next?limit=n` (or `build-studio@1.next(n)` in process): queued
  builds in the order to take them. **Emergency sends first**, then the order they were queued in (`queueRank`; a person
  can move a build earlier or later). Only `queued` builds are offered.
- **Running builds.** `build-studio@1.running()` (in process), or `GET pipeline/running` (REST, each build with its
  `groups`, plus the brake): the builds already in the pipeline (`splitting` … `landing`) in the same shape, with every
  step's `status` and `result`, so an adapter reads a running build's steps and briefs without touching the store.
  `GET pipeline/groups?id=` = `build-studio@1.parallel_groups(id)`. A pipeline whose hands run on another host (the
  driver) reads these instead of the in-process capability.
- **The build.** One item: `{ id, title, notes, priority, model, scopes, rules, steps: [{ id, title, text, model, files, brief }], … }`.
  Steps carry the `files` they are expected to touch (filled in by the planner or by the pipeline's splitter). `rules` and
  every step's `brief` are the **rules part** (below).
- **The model of every step.** Every step the pipeline takes carries the model it runs on, never a blank (model
  assignment, Dec 19 2026; `model.step_model`): `model` = the pick made by hand for the step, else the pick made by hand
  for the whole build (the build's own `model`, its default), else **the splitter's own pick**: model-policy@1's one
  word list (`framework/schemas/model-policy.json` → `work`) read over the step's title and text (a Fable word → Fable,
  else an Opus word → Opus, else unsure → Fable). `modelFrom` says who decided (`step` | `build` | `auto`), `modelWhy`
  the reason, `modelPick` what was picked by hand for the step (`""` = nothing), `runsOn` the same with the splitter's
  suggestion. Models are assigned by hand in the Model dialog (right-click a plan, a build or a step → Model
  assignment), `POST models-assign {id, build?, steps?: {step: model}}` (fable | opus | auto), `GET models?id=` and by
  voice. A step that is running or has run keeps its model; nothing is assigned once a build is landing or landed.
  **Re-split:** when models are assigned on a build that was already split, Build Studio splits it again with them:
  the split record's model lines are made again (`build.split.models`, `build.split.resplits`, `resplitAt`,
  `resplitBy`; the splitter's own files and wait-for lines stay), the history says so, `build.resplit` = `{at, by, n,
  why}` stays on the build until the pipeline's splitter reports a split again, and an adapter that offers
  `resplit(item)` is told at once. Every step still to run is launched on its assigned model either way, because the
  pipeline reads the steps fresh (`running()`) before each launch.
- **The rules.** Build Studio's Rules tab is the rules table every build reads (`server/rules.py`; axf-data table
  `build_studio_rules`, one row per rule). Every build the adapter sees, from `accept(item)` and from `pipeline/next`,
  carries:
  - `rules`: the rules that are **on**, in table order, that apply to every build (`all`) or to one of the build's
    `scopes` (`ui`, `server`, `data`, … from contract.json → `ruleScopes`; an open list). A build with no scopes named
    reads every rule that is on. Each: `{ id, n, title, text, why, appliesTo }`.
  - on every step, `brief`, made by the one template (`pipeline.step_brief`): those rules as text ("Rules every build
    follows …", numbered), then `Step: <title>` and the step's text, then `Files this step may touch:` (when it lists any),
    then `Done means:`, a numbered checklist (`doneMeans` on the step): the step's own `checks` first (set with
    `step-edit` `{patch: {checks: [...]}}`), then the defaults in `contract.json` → `stepBrief.doneMeans`. A step is done
    only when every line holds. The pipeline puts `brief` in front of whoever builds the step, and nothing else.

  One read function makes them: `rules.rules_for(doc, scopes)` (in process `build-studio@1.rules(scopes)`, REST
  `GET rules/brief?scopes=ui,server`). The adapter never reads the rules table and never copies the rules elsewhere;
  `pipeline.for_pipeline(item, doc)` hands it a copy with both fields (the store's item is never changed). The adapter
  answers with the rule ids it got (kept on `build.pipeline.rules`).
- **Hand-over.** When a build reaches `queued` (or is re-sent as an emergency) Build Studio calls `adapter.accept(item)`;
  when a person recalls it before it starts, `adapter.recall(item)`. What the adapter answers (`{ state, note }`) is kept
  on the item as `build.pipeline` and shown in the Orchestrator.
- **Recall or stop a running build** (`contract.json` → `pipelineControl.stop`). `POST recall` `{id, to?: planned |
  pending, why?}` on a build in the pipeline (voice "recall X" / "stop X") moves nothing: the build gets `stop` `{to, by,
  at, why, from}` (`canStop` on the item says it may be asked), keeps its status and its slot (nothing else starts on its
  files), and `adapter.recall(item)` is told (it answers `stopping`). The pipeline then stops its headless runs, closes
  every open PR from its branches (never merged), deletes its branches on origin and removes its worktrees, local
  branches and brief files; only once nothing is left does it report `status` = `stop.to` with `stopped` `{stoppedRuns,
  closed, removed}`. Build Studio puts the build back there with every step to do and its PR, CI and fix PRs cleared
  (kept once in `build.stopped`); a test build's run ends `recalled`. While asked to stop, a report may only move it to
  `stop.to` or `failed` (anything else is refused, 409), and a move to planned or pending without a stop asked is refused.
  Never while `landing` (the merge into main is under way). Pipeline v1: `POST stop` / `stop()`, run by its driver on
  every pass, even while paused; GitHub trouble or anything still there reports nothing and the next pass tries again.

## 2. What the pipeline reports

`POST /api/plugins/build-studio/pipeline/report` (or `build-studio@1.report(report)`), one report at a time:

```json
{ "id": "p-…", "status": "building", "note": "split into 3 groups",
  "branch": "claude/…", "pr": { "number": 812, "url": "…", "base": "main", "stackedOn": 811, "state": "open" },
  "ci": { "state": "red", "url": "…" },
  "steps": [ { "id": "s-…", "status": "done", "result": "…", "files": ["a.py"] } ],
  "fixPr": { "number": 813, "url": "…", "touches": ["a.py"], "state": "open" },
  "merged": { "sha": "…", "at": "…" } }
```

Every field but `id` is optional. Build Studio checks each `status` against `contract.json` → `pipeline` (the moves only
the pipeline may make) and refuses anything else (409): the pipeline can never move a build backwards into `planned`,
and a person can never move one into a pipeline status.

| from | the pipeline may move it to |
| --- | --- |
| queued | splitting, building, failed |
| splitting | building, failed |
| building | testing, built, fix-pr, failed |
| testing | built, fix-pr, building, failed |
| fix-pr | testing, building, built, failed |
| built | landing, fix-pr, failed |
| landing | landed, fix-pr, built, failed |

Timestamps follow: the first `splitting` / `building` sets `startedAt`; `landed` / `failed` set `finishedAt`. Every move
is a line in the item's history (who, when, why).

## 2a. The brake: pause and cap

Build Studio holds the brake, not the pipeline (`model.control`, `contract.json` → `pipelineControl`):

- **Cap (builds at once).** At most `cap` builds are in the pipeline (any `pipeline`-stage status) at once. It is a
  Build Studio setting kept on the store: the Orchestrator's *Builds at once* picker beside the brake, `POST
  pipeline/cap` `{cap, why?}` (MCP `build-studio_pipeline-cap`), the console-control target
  `view:build-studio/setting:build-studio.builds-at-once` and action `build-studio.builds-at-once:<n>`, voice "set builds
  at once to 2". contract.json keeps only the default and the range: `cap` is 2 by default, from 1 to 5. The driver
  reads it on its next pass; lowering it never stops a running build, the queue just waits until enough finish. Every
  change is logged on the brake (`capLog`: who, when, from, to, why).
- **Step slots.** At most `stepSlots` step runs go at once in total across every build in the pipeline, both lanes
  (a step's jam-fix tries reuse its slot). A Build Studio setting kept on the store: the Orchestrator's *Step slots*
  picker under builds at once, `POST pipeline/step-slots` `{slots, why?}` (MCP `build-studio_pipeline-step-slots`), the
  console-control target `view:build-studio/setting:build-studio.step-slots` and action `build-studio.step-slots:<n>`,
  voice "set step slots to 6". contract.json keeps the default (6) and the range (1 to 12). A report that would start
  more step runs than there are free slots is refused (409); the pipeline checks first and the step waits its turn
  (Pipeline v1's `run_step` answers `slots`: no try used, never stuck). Lowering it never stops a running step. The
  brake's `stepSlots` = {total, used, free, over, slots: what is in each (build, lane, step) or empty, log}; the
  Orchestrator shows slots used of the total and each slot's build and step.
- **Step time cap.** A step run past `stepCap` minutes (default 30, 5 to 240; the Orchestrator's *Step time cap*
  picker next to step slots, `POST pipeline/step-cap` `{minutes, why?}`, voice "set the step time cap to 45") is marked
  over time (`overtime` on the step: since, asks, askedAt, nextAt, answer), logged on the build, and Brett gets a
  pop-up on his phone (popup@1 preset `step-cap`: the build, the step, how long it has run; *Kill it* / *Keep going*).
  It is **never stopped just for being over time**: no answer keeps it running; *Keep going* (`POST step-keep`,
  right-click, voice "let it run") asks again a cap later. *Kill it* (`POST step-kill`, the phone, right-click, voice
  "kill that step") sets the step's `kill` = {reason: asked | loop, what, by, at, via}. **The pipeline stops a step
  whose `kill` is set** (it is on the step in `running()` and listed by `build-studio@1.kills()` / `GET
  pipeline/kills`; an adapter with `kill_step({id, step, reason, what, by})` is also told at once) and reports it
  `failed`, so it takes its normal fix or retry path. Build Studio runs the clock's pass every minute (`POST
  pipeline/time-check` runs it now).
- **Loop check.** The only time a step is stopped on its own. A step report may carry `doing` (what it is doing
  now), `error` (the error it hit) and `progress` ({files, commits, sha}: new file changes or commits). The same
  `doing` `repeats` times in a row (default 5), the same `error` `errors` times (default 3), or a run that reports
  `progress` but shows none new for `stallMinutes` (default 60) is stuck in a loop: its `kill` is set (reason loop),
  it is marked `stuck` = {what it kept repeating, at}, logged, and Brett gets a phone pop-up (preset `loop-stopped`).
  A run that never reports `progress` can't be told and is never stopped for that. The limits are settings (`POST
  pipeline/loop-check` `{repeats?, errors?, stallMinutes?}`, the Orchestrator's Loop check pickers, voice "set loop
  repeats to 6"), every change logged.
- **Slots go in line order.** With two builds at once, the first build in line (an emergency send first, then the one
  that started first) gets step slots first; the second takes what is free. A later build's step starts only in a slot
  left over once every build ahead of it has started its due steps (`todo` steps of its current group that no
  same-files wait holds; a build being stopped keeps none). A report past that is refused (409, "the free step slots go
  to builds ahead in line first"); Pipeline v1 asks first (`build-studio@1.step_slots(id)` → `freeFor`, with `ahead` and
  `reserved`) and answers `slots` the same way. The first build never waits on a later one.
- **Never two step runs on the same file at once.** Steps that touch the same files run one after another, in order,
  across every build that lands (`model.step_waits`, `build-studio@1.step_waits(id, steps)`, contract.json →
  `pipelineControl.stepFiles`). A step that lists a file (or a folder holding it) waits while a step that meets it is
  running in any build (its own included), or is due now (running, or a todo step of its current group) in a build
  ahead of it (an emergency send first, then the one that started first), so a later build never jumps an earlier one.
  This covers what the build-level hold can't see: the splitter fills a step's files after its build has started. A
  start report for such a step is refused (409, `a step on the same files is running or due first`); Pipeline v1's
  `run_step` asks first and answers `files` (no try used, nothing reported, it starts on a later pass). A step that
  lists no files can't be told and is never held; a test build that never lands holds nothing.
- **Fix cap.** One build gets at most `fixCap` fix PRs (`fixCap` is 3, contract.json). A report carrying one more new
  `fixPr` is refused (409); the pipeline reports the build `failed` instead of trying forever. A fix attempt that ended
  with no PR (its run failed or changed nothing) is reported as a `fixPr` with no `number` and `state: "abandoned"`: it
  is its own entry and counts toward the cap.
- **The emergency lane.** An emergency send that finds every live slot full still starts right away: the live line has
  `pipelineControl.emergency.slots` (1, contract.json) extra slots past builds at once that only emergency sends may
  take (`model.take`). `pipeline/next` hands it out ahead of the waiting queue, its start report is accepted and the
  build carries `emergencyLane: true` until it is over (landed, failed or recalled), then the slot is free again. A
  plain build never takes it and a second emergency waits while it is taken. The brake shows `emergencySlots`,
  `emergencyActive`, `emergencyRoom` and `startable` (how many may start now, emergency lane included); the driver
  starts an emergency at the head even while a stuck build holds the line. Pause still stops it.
- **Two builds fighting over the same files.** With more than one build at once, two builds that edit the same files
  would race to main. A queued build that lists a file a build in the pipeline lists (its steps' `files` and its fix
  PRs' `touches`; any lane, only builds that land on main) is held: `pipeline/next` hands out the next queued build
  that touches none of them instead, and a later build touching a held build's files waits behind it, never jumps it.
  The held build keeps its place and is handed out the moment the build it waits on is over (landed, failed or
  recalled). A start report for it is refused (409). The brake shows `held` (each held build, what it waits on and
  which files) and `startable` counts only what may really start. Emergency sends and builds whose steps list no files
  are never held; if they clash anyway the merge-conflict fix below sorts it (contract.json →
  `pipelineControl.sameFiles`).
- **Pause.** `POST pipeline/pause` `{why?}` / `POST pipeline/resume` (voice "pause the pipeline" / "resume the pipeline");
  kept on the store with who, when and why, shown as `control` in `state` and `pipeline/next`.
- **Enforced, not asked.** `pipeline/next` (and `build-studio@1.next`) hands out nothing while paused and at most
  `cap` minus the builds already running; a report that **starts** a build (`queued` → `splitting` / `building`) is
  refused (409) while paused or full. Builds already started keep reporting, and giving up on a queued one (`failed`)
  is always allowed. `test.py` proves each line.

## 3. The rules the real pipeline must keep

1. **Parallel steps never touch the same file.** Steps are split into groups that run side by side; two steps that list
   the same file are never in one group, order is kept across groups, and a step that lists no files runs alone
   (`model.parallel_groups`, `build-studio@1.parallel_groups(id)`; tested in `test.py`). A listed folder (ending in `/`)
   meets every file inside it. **Before a build starts the splitter works out the actual files each step that lists no files will
   change** (Pipeline v1 `server/splitter.py`, ported from the old orchestrator's splitter: repo files the step's words
   name, read inside the plugins the step or plan names, then one quick model pass for the steps the words can't place,
   given the real file list of those plugins; never a whole folder, a new file a step creates counts as its own) and
   reports them with the `splitting` move as the step's `files` with `filesFrom: "splitter"` (a plan's own list is
   `filesFrom: "plan"`; a person editing a step's files makes them the plan's again). **Same folder is not a clash**:
   steps wait on each other only when they list the same file. **Wait-for-a-step**: the splitter also reports each
   step's `after`, the earlier steps whose work it needs (it names them, carries on from them, changes a file they
   change, or the model pass says it uses what they make, e.g. the fixer after the fix store); the groups put it after
   every group holding one of them. **The split log** (`build.split.lines`, also on the history line of the
   `building` move): each round, each step's files and where they came from, and why it runs where it does, then
   one line per step with the model it runs on and why (`step N model: …`, added by Build Studio; `build.split.models`).
   Steps that share nothing then run side by side, every step of the current group at once, one step slot each; a
   step it can't place still runs alone. Going beyond a splitter guess never fails a step (the result says so); going
   beyond a plan's own list does.
2. **A fix goes out as its own PR.** CI red on a build's PR → the pipeline opens a fix PR (report `fixPr`), the build
   moves to `fix-pr`, and the fix PR is listed on the build with its own number and state.
3. **Retest only what a fix touches.** Build Studio works out which steps a fix PR retests: the steps whose `files` meet
   the fix's `touches` (and any step with no files listed, since it can't tell) (`model.retest_steps`; shown on the fix
   PR as `retest`).
4. **Stacked PRs land through a merge queue.** A build's PR may be stacked on another (`pr.stackedOn`); the pipeline
   lands them in order through one merge queue (`landing`), and reports `merged` on each.
5. **Statuses only through reports.** The pipeline never writes the store itself; it reports, and Build Studio keeps the
   one status field.

## 4. How the live pipeline runs

The adapter is the Pipeline v1 plugin. Its pieces each run only when called (split, run a step, collect ended runs,
open the PR, read CI, fix run, fix PR, merge a green fix in, land the PR on main, give up). Its **driver** runs on the
VPS host from a cron line (every 2 minutes, under flock), because the hands (git worktrees, `gh`, headless Claude runs
with the host's logins) are there and not in the console container; it reads `pipeline/next`, `pipeline/running` and
`pipeline/groups`, reports through `pipeline/report`, and posts what each pass did to the plugin, so
`pipeline/status` (the Orchestrator's banner) shows the adapter, its state (`ready`, `working`, `stuck`, `paused`,
`off`) and the driver's last pass. **A crashed step never holds the line:** a step whose run crashed or failed re-runs
by itself in a fresh session (3 tries, the second and third on Fable with the failure and the last log tail; the try
is shown in the step's result), then a Fable fix run reads the failures and one more run follows; only then is the
step failed and the build reported `failed`, which frees the line for the next queued build. **A dead login is not a crash:** a run that ends on a sign-in failure uses no
try; the step runs again on the next account the routing allows for the same model, or the build waits (its status
says which account needs a sign-in), nothing behind it is failed, Brett is told once which account to sign in, and the
step runs again by itself when the account is back. Anything else that can't
move (CI silent, a PR that won't land) **holds the line** (the cap keeps the queue behind it); nothing is skipped.
Never silent: one alert per build and stuck reason, in the banner at once with what the driver is already doing, on
every channel once it is 15 minutes old, and by an axHub text or mail tool when the phone has been offline over 30
minutes. The brake above is unchanged and is the only thing that decides how
much runs. To install another pipeline instead: a plugin whose server part calls
`plugin_services.provide("build-pipeline@1", adapter, folder)` with `status() / accept(item) / recall(item)`, and that
reports through the route above.

## 5. The test lane

A second lane beside the live line (`contract.json` → `lanes`), so real builds can be tested through the real pipeline
while the live line is busy. Lanes never share a queue, a brake or a slot.

- **Sending.** `POST send` `{id, to: "queued", lane: "test"}` (voice "send X to the test lane") queues a plan in the
  test lane instead of the live queue. The item keeps `lane: "test"` while it is there; re-planning it takes it out.
- **Its own queue, pause and slot.** `GET pipeline/next?lane=test` and `GET pipeline/running?lane=test` (in process
  `build-studio@1.next(n, lane="test")`, `.running(lane="test")`, `.control(lane="test")`) read only the test lane; the
  live routes never list a test build. `POST pipeline/pause` / `pipeline/resume` with `{lane: "test"}` (voice "pause the
  test lane") pause it alone. Its cap is fixed in `contract.json` → `lanes.test.cap` (1), never the live Builds at once
  setting; its fix cap is `lanes.test.fixCap`.
- **Over at built.** A test build is over at `built` (`lanes.test.ends`): it stops holding the test lane's slot by
  itself, the next test build may start, and a report that would move it to `landing` is refused (409): a test build
  never lands on main. It can be re-planned from any of its ends.
- **The happy-path drill.** `POST send` `{id, to: "queued", lane: "test", land: true}` (voice "send X to the test lane
  and land it") marks it `testLand`: that one test build goes all the way like a live one (queued, split, steps, PR,
  CI green, merged into main, landed), in the test lane's own queue and slot, which it holds until it is landed or failed
  (`lanes.test.land.ends`). Pipeline v1's `land` refuses any other test build. Its run in the test log ends `landed`
  with the merge.
- **The pipeline.** Pipeline v1 works on the lane its caller names (`lane` in each route's body, `use_lane()` in
  process); its driver on the host runs the live pass, then a test-lane pass (`driver.drive(pv, lane="test")`), posted
  with `lane: "test"` and shown as `testLane` in the adapter's status. The test lane raises no stuck alerts; it only
  tells Brett how a run ended (one alert when a test build is reported failed or lands).
- **The unfixable-red-CI drill.** A test build whose CI stays red through every fix: each fix run becomes its own fix
  PR, each fix PR's CI is red, and past the test lane's fix cap (`lanes.test.fixCap`, 3) no fourth fix run starts: the
  build is reported failed with every attempt named and what is left for a look (its PR, fix PRs, branches and
  worktrees, nothing closed or deleted), the slot is free for the next test build, the test log ends `failed`, and
  Brett gets one alert saying so.
- **The merge-conflict drill.** A build whose PR conflicts with main because main moved while it ran (a test build
  sent with land: true, or any live build): CI goes green and it reaches built, but landing finds the PR `CONFLICTING`
  and, instead of holding the line, reports landing -> fix-pr with `ci.state: conflict`. The next fix run is a conflict
  fix: its own branch and worktree off the build's head with origin/main already merged in (the conflicts left in the
  files, the brief naming them and saying to keep both sides). Collect-fix refuses it (abandoned, nothing pushed, it
  counts toward the fix cap) when main is not merged in or a conflict marker is left, and the test guard skips what only
  takes main's side. Otherwise the merge is committed and goes out as its own fix PR stacked on the build's branch; once
  green it is merged in, CI runs at the merged head and the build lands. Nothing is force-pushed or rebased; past the
  fix cap the build is reported failed saying it still conflicts with main.
- **The GitHub-trouble drill.** GitHub trouble never fails a build and never forces anything. A refused push (a
  protected branch, a pre-receive hook), a gh call GitHub doesn't answer, a dead login or a spent rate limit: the piece
  answers failed with `github` = `refused | net | auth | rate | gh`, nothing is reported, the build holds the line under
  reason `github-<kind>` saying what is being done, and every pass tries again from where it stopped (a pushed branch
  pushes as a no-op; a PR GitHub made while the answer was lost is found with `gh pr list --head` and kept, never a
  second one). A CI run that never starts: no run for the head 10 minutes after the PR opened (or after the last
  dispatch) gets CI dispatched again, at most twice, each reported as `ci.state` `redispatched <n>` (so it is in the
  test log); after that it holds as `github-ci-none` (Actions off, the workflow disabled) and dispatches no more. A run
  that starts later is read as usual and the build moves on by itself.
- **The test log.** Every trip of a test build through the pipeline is one run, recorded in the axf-data table
  `build_studio_test_log` (key `plugins/build-studio/test-log/<build>-r<n>.json`, `build-studio-test-run@1`): who
  sent it and when, then an event for every report on it (each status move with from and to, every step result, the PR,
  every CI read, every fix PR, the merge, notes), and how it ended (`built`, `failed`, `landed` or `recalled`). The
  events are written in the same data-batch@1 write as the store document, so the log never misses or invents a move.
  `GET test-log?build=&state=&limit=` lists runs (newest first, no events); `GET test-log/{id}` is one run with every
  event (in process `build-studio@1.test_log()`, `.test_run(id)`).

## 6. What the drills found (Dec 17–18 2026)

Every failure the Pipeline v1 drills turned up, what happened, and the rule or check that now handles it. Each check
named here is a case in Pipeline v1's own `test.py` (pv1) or Build Studio's `test.py` (bs), both run by CI for these
plugins. Drills that found nothing broken say so; their check stays as a guard.

- **No test lane; a built test build kept its slot.** There was no test lane on main (the Dec 12 hand build that
  started one was shut down before it landed), and in that hand build a test build at `built` kept holding the lane's
  slot, so the next test build never started. Now: `contract.json` → `lanes.test` (own queue, pause, cap 1, fix cap),
  and a test build is over at `lanes.test.ends` (`built`), where it holds no slot and `land` refuses it. Check: pv1 6l
  ("the built test build frees the test lane's slot"), and the same line in every drill below.
- **Happy path: a test build could not land.** With the lane built, a test build was refused at `land`, so the
  start-to-finish drill could not reach main. Now: `land: true` marks it `testLand` (`lanes.test.land`); only that
  build lands, holding its slot until landed or failed. Check: pv1 6m (history in order, merged at the green head,
  worktree removed, slot free).
- **Parallel steps sharing a file: nothing broken.** `parallel_groups` already kept two steps that share a file out of
  one group. Check: bs, 2000 random plans plus a file listed twice in one step.
- **A step edits a file outside its list: nothing broken in the guard; it was not visible.** Every run of that step
  exits 0, and the step is still failed for the file (named) on every try, then the build fails with no PR. Before the
  test log, nothing recorded which file. Check: pv1 6n (exactly the jam fix's five runs, then failed, test log ends failed).
- **A run crashes halfway: the step result lost the reason.** A crashed run's result said only "exit N (crash)".
  Now the launcher's own end note is kept, the re-run (try 2, Fable) works on in the same worktree with the crash and log
  tail in its brief, and only then is the PR opened. Check: pv1 6o (exactly two runs, then built).
- **A run hangs with no output: it waited until the 'quiet' alert.** A silent run was only listed as stuck after
  `QUIET_MAX_S`; nothing stopped it. Now `jam.HANG_S` (15 min, counted from launch when it never wrote a word) stops
  its tmux session (`stop_run`, that run only) and reads it as exit `HUNG_EXIT` (124), so it takes the crash ladder.
  Never while paused, waiting for an account, or throttled. Check: pv1 hang cases ("hung 17 min: … re-run as try 2").
- **Red CI on a planted bug: nothing broken.** The fix run, stacked fix PR, merge into the build's branch and built
  all worked by the driver alone. Check: pv1 6p.
- **Unfixable red CI: the failure did not say what was left.** The fix-cap failure named no fix PR and nothing left
  for a look, and a test build's end raised no alert (the test lane raises no stuck alerts). Now past the fix cap (3 in
  the test lane) no fourth fix starts, the build is failed with every fix PR named and what is left for a look, the slot
  is freed, and one alert says how it ended. Check: pv1 6q ("Test lane: … failed", "fix cap reached").
- **A fix watered down a test to go green.** Nothing read a fix's change before it was pushed. Now the test guard
  (`fixer.weakened`) refuses a fix that deletes, moves or skips a test, removes assertions, raises or deletes a
  `*baseline*.json`, or tells CI to ignore failure; the attempt counts toward the cap, nothing is pushed, and the next
  brief says why. Check: pv1 "test guard drill".
- **Merge conflict with main: landing held the line for good.** `land` reported a conflicting PR landing → built and
  the build held the line; nothing fixed it. Now `land` reports landing → fix-pr with `ci.state: conflict`; the conflict fix runs with main
  already merged in, and collect-fix refuses it when main is not merged or a conflict marker is left. Nothing is
  force-pushed or rebased. Check: pv1 6r.
- **Claude account at its weekly limit: tries were burnt and the run spun.** A usage limit counted as a crash (three
  tries, a fix run, a re-run, failed step). Then the drill's own step failed three times as "exit 75 (crash)" although
  its work was done: its closing summary used the words "usage limit reached" / "out of credit", and the limit detector
  read the model's own words in the stream's `result` line as a real limit. Now a limit costs no try, benches the account
  until its real reset (marked once, within `USAGE_MARK_S`), never relaunches on that account within `USAGE_BACKOFF_S`,
  and sends one alert per account (its `notify.json`, type `limit`); `cliLines` in
  `framework/core/claude-limit-detect.mjs` drops a non-error result that repeats the model's last message. Checks: pv1
  6l-2 (switch, wait, no spin, one warning, resume) and `framework/spec/check-account-switch.mjs` (two new fixture
  cases: a clean summary with the words is not a limit; a synthetic limit after the model spoke still is).
- **GitHub trouble stalled builds.** A refused push or a gh timeout raised a bare RuntimeError: the build sat in
  `stuck` with the raw error and no kind or advice. A PR GitHub made while its answer was lost was not looked up, and a
  CI run that never started (dispatched once only) left check-ci waiting until `CI_MAX_S`. Now every one answers `github` = `refused | net | auth | rate | gh |
  ci-none`, holds the line under `github-<kind>` with what is being done, and retries from where it stopped (an
  existing PR is found, never opened twice; CI is dispatched again at most twice). Check: pv1 6s.
- **Pause mid-build and queue full: nothing broken.** At the cap nothing is taken and split-next says why; paused, a
  running step is collected but nothing new launches, and resume carries on. Check: pv1 6t (pause and queue-full).
- **Emergency send with every slot full: it waited.** An emergency had no slot past the cap. Now
  `pipelineControl.emergency.slots` (1) is a slot only emergency sends may take, handed out ahead of the queue, even
  while a stuck build holds the line. Check: pv1 6z, bs emergency cases.
- **Heavy VPS load: nothing slowed builds, and a slowed run would have been stopped as hung.** Now `throttle.check()`
  renices every pipeline run to the same value (10) under heavy load and back to 0 when it clears; while on, the hang
  stop and the 'quiet' alert are held. Nothing is killed or paused. Check: pv1 heavy-load throttle cases.
- **Two builds over the same files raced to main.** With two builds at once, a queued build touching a running build's
  files was handed out anyway. Now it is held (`pipelineControl.sameFiles`), the next non-clashing build goes past it,
  and its start report is refused (409). Check: bs `run_same_files`, pv1 5b.
- **Recall of a running build left things behind.** Recall only worked before a build started. Now `POST recall` on a
  running build asks for `stop`: the pipeline stops its runs, closes its open PRs, deletes its branches, worktrees and
  briefs, and only then reports it back to planned or pending. Never while landing. Check: bs recall/stop cases, pv1
  stop drill.
- **Bad input held the line.** A step with no brief, or a Sonnet / Haiku model, was refused by `run_step` on every
  pass (state `refused`, the build stuck); an empty plan was split into nothing and sat in the pipeline. Now the launcher refuses both before anything starts (no
  try used), the step and build are failed with the reason, and an empty plan is failed straight from the queue. Check:
  pv1 6y.
- **One environment gap, not a pipeline failure.** The full `ci-scope tests --run` sweep had 5 failures on this host
  (`deploy-helpers`, phone-connect `test.mts`, `token-control`, `check-chrome-interface-tab`, `wall-users`). None is in
  this build's files; they come from missing host tools (pip, jsdom, Node strip-types) or fail on clean main too. CI
  runs them in its own environment.
