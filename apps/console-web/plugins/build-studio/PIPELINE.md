# The pipeline contract (build-pipeline@1)

Build Studio owns the plans, the queue and the one status field. A pipeline is **one adapter** that takes builds from
the queue and reports back. It is wired now and **not built**: until a plugin provides `build-pipeline@1`, a stub
answers (`server/pipeline.py` `StubAdapter`), queued builds show "Waiting for pipeline" and nothing starts. The real
pipeline later is one adapter swap; nothing in Build Studio changes.

Typed interfaces: Python `server/pipeline.py` (`PipelineAdapter` Protocol), TypeScript `web/pipeline.ts`. Statuses and
who may move them: `contract.json` (one file both sides read).

**Locked by a test:** `test.py` (in CI) fails when the table in section 2 differs from `contract.json` → `pipeline`, when
`StepStatus` in `web/pipeline.ts` differs from `stepStatuses`, or when a build or step the server hands over carries a
field `QueuedBuild` / `PipelineStep` doesn't declare (or the other way round). Change all of them together.

## 1. What the pipeline takes

- **The queue.** `GET /api/plugins/build-studio/pipeline/next?limit=n` (or `build-studio@1.next(n)` in process): queued
  builds in the order to take them. **Emergency sends first**, then the order they were queued in (`queueRank`; a person
  can move a build earlier or later). Only `queued` builds are offered.
- **Running builds.** `build-studio@1.running()` (in process): the builds already in the pipeline (`splitting` …
  `landing`) in the same shape, with every step's `status` and `result`, so an adapter reads a running build's steps
  and briefs without touching the store.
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
  `pipeline.for_pipeline(item, doc)` hands it a copy with both fields (the store's item is never changed). The stub
  adapter answers with the rule ids it got (kept on `build.pipeline.rules`), so the hookup is visible before the real
  pipeline exists.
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

- **Two lanes of slots.** Regular builds use the regular slots: at most `cap` of them in the pipeline (any
  `pipeline`-stage status) at once; `cap` is 1 by default (contract.json). An **emergency** build (sent with
  `emergency`) runs in its **own lane, outside the regular slots**: it starts right away even when every regular slot
  is full, up to `emergencyCap` emergency builds at once (`emergencyCap` is 3 by default). `pipeline/next` hands out
  emergency builds up to the emergency lane's room, then regular ones up to the regular room, each with its `lane`.
- **Slot counts are live settings.** `POST slots {regular?, emergency?}` (the Throttle tab, voice "regular slots 2" /
  "emergency slots 1") changes them within contract.json → `slotLimits`, kept on the store's `control`. Lowering is
  anyone's; **raising is Brett's own click** in the console (a command, MCP or voice gets 403). Running builds are never
  stopped: fewer slots only means nothing new starts.
- **The load governor.** Every headless run starts in its lane's slot cgroup (`deploy/build-throttle.mjs`, host service
  `build-throttle`): one parent `axfbuilds.slice` with a CPU cap and a memory cap (memory.high: slows, never kills),
  the emergency lane weighted to most of the power while it has work. Throttle tab: `GET throttle`,
  `GET throttle/live`, `POST throttle-set {enabled?, cpuPct?, memoryPct?, emergencyShare?}` (raising a cap or turning it
  off is Brett's own click).
- **Fix cap.** One build gets at most `fixCap` fix PRs (`fixCap` is 3, contract.json). A report carrying one more new
  `fixPr` is refused (409); the pipeline reports the build `failed` instead of trying forever. A fix attempt that ended
  with no PR (its run failed or changed nothing) is reported as a `fixPr` with no `number` and `state: "abandoned"`: it
  is its own entry and counts toward the cap.
- **Pause.** `POST pipeline/pause` `{why?}` / `POST pipeline/resume` (voice "pause the pipeline" / "resume the pipeline");
  kept on the store with who, when and why, shown as `control` in `state` and `pipeline/next`.
- **Enforced, not asked.** `pipeline/next` (and `build-studio@1.next`) hands out nothing while paused (both lanes) and at
  most each lane's slots minus the builds already running in it; a report that **starts** a build (`queued` →
  `splitting` / `building`) is refused (409) while paused or while its lane is full. Builds already started keep reporting, and giving up on a queued one (`failed`)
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

## 4. What is deliberately not built yet

No runner, dispatcher, lander, merge queue, cron, timer, watchdog or host service exists. `build-studio@1` and the
report route are the whole surface a pipeline needs (the rules come with every build it takes). The first real adapter is the Pipeline v1 plugin (off by default): so far its splitter (it takes
the head of the queue when the brake allows, asks `parallel_groups` and reports `queued` → `splitting` → `building` with
the groups), step launch and finish, the PR and CI watch, and fix runs with their own stacked fix PRs, each only on a
call; its `built` stays false until merging a green fix into the build's branch and the lander exist. To install a pipeline: a plugin whose server part calls
`plugin_services.provide("build-pipeline@1", adapter, folder)` with `status() / accept(item) / recall(item)`, and that
reports through the route above.
