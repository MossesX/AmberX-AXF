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
- **Never the Tester lane.** `tester` is a person's lane apart from the live queue (Send to Tester; `GET tester`,
  `build-studio@1.tester()`). `pipeline/next` and `next()` never offer it, contract.json gives the pipeline no move into
  or out of it, it doesn't count against the brake's cap, and a queued build sent there is recalled from the adapter
  (`adapter.recall`). A person sends it on to `queued` when it should build for real.
- **Running builds.** `build-studio@1.running()` (in process), or `GET pipeline/running` (REST, each build with its
  `groups`, plus the brake): the builds already in the pipeline (`splitting` … `landing`) in the same shape, with every
  step's `status` and `result`, so an adapter reads a running build's steps and briefs without touching the store.
  `GET pipeline/groups?id=` = `build-studio@1.parallel_groups(id)`. A pipeline whose hands run on another host (the
  driver) reads these instead of the in-process capability.
- **The build.** One item: `{ id, title, notes, priority, model, scopes, rules, steps: [{ id, title, text, model, files, brief }], … }`.
  Steps carry the `files` they are expected to touch (filled in by the planner or by the pipeline's splitter). `rules` and
  every step's `brief` are the **rules part** (below).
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

- **Cap.** At most `cap` builds are in the pipeline (any `pipeline`-stage status) at once. `cap` is 1. It lives in
  contract.json, so raising it is a reviewed change in a PR, never a tool call.
- **Fix cap.** One build gets at most `fixCap` fix PRs (`fixCap` is 3, contract.json). A report carrying one more new
  `fixPr` is refused (409); the pipeline reports the build `failed` instead of trying forever. A fix attempt that ended
  with no PR (its run failed or changed nothing) is reported as a `fixPr` with no `number` and `state: "abandoned"`: it
  is its own entry and counts toward the cap.
- **Pause.** `POST pipeline/pause` `{why?}` / `POST pipeline/resume` (voice "pause the pipeline" / "resume the pipeline");
  kept on the store with who, when and why, shown as `control` in `state` and `pipeline/next`.
- **Enforced, not asked.** `pipeline/next` (and `build-studio@1.next`) hands out nothing while paused and at most
  `cap` minus the builds already running; a report that **starts** a build (`queued` → `splitting` / `building`) is
  refused (409) while paused or full. Builds already started keep reporting, and giving up on a queued one (`failed`)
  is always allowed. `test.py` proves each line.

## 2b. The Tester lane's own status and moves

The Tester lane has its own status, `tester` (contract.json → `statuses`, stage `tester`, `by: "studio"`,
`notStarted`). It is **not** `testing`: `testing` is the pipeline's status while CI runs on a build's PR, moved only by
pipeline reports; `tester` is a person's lane where a build waits apart from the live queue and nothing builds. Only a
person moves a build into or out of it (contract.json → `studio`):

| a person moves | to |
| --- | --- |
| `planned`, `pending`, `queued` | `tester` |
| `tester` | `queued`, `pending`, `planned` |

contract.json → `pipeline` has no row from `tester` and names it in no row, so a report that starts, moves or fails a
tester build is refused (409), and a person can never move a build from `tester` into a pipeline status (`testing`
included). A queued build sent to the lane is recalled from the adapter; `tester` → `queued` puts it at the back of the
live queue like any other send (an emergency send, at the front). The lane keeps the order builds were sent to it.

### Live builds and Tester runs never share a queue or slots

- **Two queues.** The live pipeline reads `queued` only (`pipeline/next`, `next()`); a Tester run reads the lane only
  (`build-studio@1.tester_next(n)`: lane builds due a run, in the order sent). Neither ever hands out the other's. A
  build is due once per send to the lane: no run going and none started since it was sent there, so a run that ended
  (passed or failed) is never started again by itself; for another run a person sends it out of the lane and back.
- **Two slot pools.** The live cap (`cap`) counts pipeline-stage builds only; the Tester lane has its own slots,
  `testerCap` (contract.json → `pipelineControl`, 1), shown as `control.tester` `{cap, active, room}` and `GET tester` →
  `slots`. A Tester run never takes a live slot and a live build never takes a tester slot; the brake's pause stops the
  live pipeline only.
- **Tester run reports.** `build-studio@1.tester_report({id, state, note?})`, `state` = `running` | `passed` | `failed`
  | `stopped`, kept on the build as `build.tester`. Only a build in the lane; `running` is refused (409) when that build
  already has a run going or every tester slot is taken; the others end the run and free its slot. It never moves the
  status.
- **One build, one lane at a time.** While a build has a Tester run going it can't be sent on (to `queued` or anywhere),
  recalled, removed or archived (409), so no build ever holds a tester slot and a live one or sits in both queues.

### 2c. What a Tester run may do, and what it never does

A running Tester run (its build in the lane with `build.tester.state` = `running`) may, for its own build only:

- **Add, edit and remove rules**, always saying why and which test caused it: `POST pipeline/tester-rule`
  (`build-studio@1.tester_rule`) `{build, op: add | edit | remove, why, test, rule?, title?, text?, appliesTo?, on?,
  patch?}`. Without `why` and `test`, or with no run going on that build, it is refused (400 / 409). The rule keeps
  `cause` `{by: tester, op, build, test, why, at}` and its `why` gains the line; a removed rule keeps it in the undo
  list, so `rule-undo` brings it back. The build's history names every change.
- **Add CI checks**: a step may add new check files (`framework/spec/check-*`, `framework/cli/check-*`, a plugin's or
  app's new test file) and add jobs or steps to `.github/workflows/*.yml` beyond its files list (pipeline-v1's Tester
  files check).
- **Launch fix builds**: `POST pipeline/tester-fix` (`build-studio@1.tester_fix`) `{build, title, steps, why, test,
  notes?}` makes a new plan tagged `tester-fix` with `fixOf` `{build, test, why, at}` and puts it at the back of the
  Tester lane, never the live queue (a person sends it on). At most `testerFixCap` (contract.json → `pipelineControl`,
  3) per run; the run lists them as `build.tester.fixes`.
- **Open PRs**: a passed run's branch goes up as a PR against main; its report carries `{pr, prUrl}`, kept as
  `build.tester.pr`. A Tester run never merges or lands a PR, and never moves the build's status.

**Who runs it.** Build Studio → Orchestrator → *Tester agent* assigns an agent (and a model, fable or opus) to the
Tester: `POST tester-agent` `{agent?, model?}`, read back as `control.testerAgent`, `GET tester` and `pipeline/tester` →
`agent` (`{agent, model, by, at, default, runsAs, runsModel}`). Empty for now: no agent, and the model is
`testerModel` (contract.json → `pipelineControl`, opus).

It **never weakens or deletes a test**: pipeline-v1 fails any Tester step whose diff deletes a test or check file,
leaves a test file with fewer checks (assert / check / expect lines) than it had, or takes lines out of a CI workflow.
A rule change is never a way round a test either: a rule says what builds must do, a test checks it.

### 2d. The record of every Tester run

Every Tester run is recorded on its build as `build.testerRuns` (newest last, the last 20 kept), one record per run:
`run` (1, 2, …), `state` and `note`, `startedAt` / `endedAt` / `seconds`, `agent` (who ran it and on which model),
`test` (what the run tests: the build's title unless a report names it) and `planted` / `plantedSteps` (what was planted
in the pipeline: the lane build's steps with their files, plus what the run says it planted), `pipeline` (what the
pipeline did, one line each), `moves` (status moves: the run's own state and each step's, in order, with
`statusAtStart` / `statusAtEnd` for the build), `logs` (its run logs), `pr`, `ci`, `rules` (rule changes it made, with the
test that caused each), `fixes` (fix builds it launched) and `cost` (`usd` added up over the step runs it paid for).

- `POST pipeline/tester-report` starts a record on `running` and closes it on an end; a report may carry the fields
  below too.
- `POST pipeline/tester-log` (`build-studio@1.tester_log`) `{id, test?, planted?, did?, logs?, steps? [{id, status,
  result?}], ci? {state, url?, note?}, cost? {usd}}` adds to the newest record without changing its state: the run going
  now, or the last one that ended (CI and cost often come after the end). Refused (409) when the build never had a run.
- `GET tester-runs?build=&limit=` (`build-studio@1.tester_runs`) lists the records, newest first.

Pipeline v1 logs each step's start and end (run name and log, result, the launcher's `costUsd`), and the PR's CI
dispatch, as it goes.

## 3. The rules the real pipeline must keep

1. **Parallel steps never touch the same file.** Steps are split into groups that run side by side; two steps that list
   the same file are never in one group, order is kept across groups, and a step that lists no files runs alone
   (`model.parallel_groups`, `build-studio@1.parallel_groups(id)`; tested in `test.py`).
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
`off`) and the driver's last pass. A build that can't move **holds the line** (the cap keeps the queue behind it) and
Brett gets one alert for it; nothing is skipped. The brake above is unchanged and is the only thing that decides how
much runs.

**Tester runs on the live pipeline.** The same driver pass runs the Tester lane after the live builds, apart from them:
it reads `pipeline/tester` (`lane` with rules, briefs and groups; `next` = what the lane's own slots allow) and reports
through `pipeline/tester-report` (`running`, then `passed` or `failed`), never through `pipeline/report`. Each run gets
its own worktree and branch (`claude/pv1t-<id>`, fresh off main every run), its own run names and step marks, and builds
the steps with the same groups, briefs, model policy and files check (2c: it may add CI checks, never weaken or delete a
test); a passed run may open a PR (2c), it never merges or lands, and
the build stays in the lane until a person sends it on. The live pause, cap and stuck line don't hold it, and a Tester
run never holds the live line. Brett gets one alert when a run ends (passed or failed). To install another pipeline instead: a plugin whose server part calls
`plugin_services.provide("build-pipeline@1", adapter, folder)` with `status() / accept(item) / recall(item)`, and that
reports through the route above.
