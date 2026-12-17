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

- **Cap (builds at once).** At most `cap` builds are in the pipeline (any `pipeline`-stage status) at once. It is a
  Build Studio setting kept on the store: the Orchestrator's *Builds at once* picker beside the brake, `POST
  pipeline/cap` `{cap, why?}` (MCP `build-studio_pipeline-cap`), the console-control target
  `view:build-studio/setting:build-studio.builds-at-once` and action `build-studio.builds-at-once:<n>`, voice "set builds
  at once to 2". contract.json keeps only the default and the range: `cap` is 2 by default, from 1 to 5. The driver
  reads it on its next pass; lowering it never stops a running build, the queue just waits until enough finish. Every
  change is logged on the brake (`capLog`: who, when, from, to, why).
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
