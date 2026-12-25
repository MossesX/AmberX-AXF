# Build Studio (amberx-plugin@1, Dev Console)

Plans, the orchestrator and the pipeline hook in **one plugin** of the Dev Console app, brought over from the old
console's Build Studio. Everything it does is a command of the shell: it runs the same way by a tap (the app's nav
and menus), by voice from the phone, by REST (`POST /api/shell/run`) and by MCP.

| Part | Where |
| --- | --- |
| What it adds to the shell: nav entry, commands and their phrases, settings, tables, events | `plugin.json` |
| The commands | `index.ts` |
| Statuses and who may move them, the brake's defaults and ranges, types, apps, the splitter's word lists | `contract.ts` |
| Model: plans, steps, undo, send / recall, the queue, the brake, pipeline reports, model assignment, the archive row | `model.ts` |
| The app list | `apps.ts` |
| The pipeline's side: hello, briefs, what a build carries when it is handed over | `pipeline.ts`, [PIPELINE.md](PIPELINE.md) |
| The orchestrator's default order and its date and time column | `orchorder.ts` |
| Where it is kept: rows in Postgres on axHub, one write whole or not at all | `store.ts`, `rows.ts` |
| Who drives the builds: the old Build Studio or this one, never both | `driver.ts` |
| Reading the old Build Studio's plans, queue, history and archive into this one | `importer.ts`, `relay.ts` (the carrier, run outside the plugin) |
| Tests | `build-studio.test.ts` (what it does), `contract.test.ts` (the plugin contract), `store.test.ts` (the store), `driver.test.ts` (one driver) |

```bash
npx -y tsx apps/devconsole/plugins/build-studio/build-studio.test.ts
npx -y tsx apps/devconsole/plugins/build-studio/contract.test.ts
npx -y tsx apps/devconsole/plugins/build-studio/store.test.ts
npx -y tsx apps/devconsole/plugins/build-studio/driver.test.ts
```

## The driver starts off

Builds are running in the old console. Until the driver is switched over, this Build Studio **shows** what the old
one holds (the same plans, queue, history and archive, read from it by the relay) and **changes nothing**: every
change is refused and says where to make it, and a pipeline here is handed nothing. "Switch the driver over" (asked
twice) hands the driver to this one, once the old pipeline is off; a build in progress carries on from where it was.
"Hand the driver back" undoes it. The whole of it is section 6 of [PIPELINE.md](PIPELINE.md).

## What is where

- **Plans.** A new plan is always **planned**. It has a title, notes, steps, a type (fix, feature, new app), an app,
  a priority and, when picked by hand, a model. Type and app are worked out from the title and the files the steps
  name when they are not said. A removed plan or step comes back with undo.
- **Statuses.** planned → pending or straight → queued; pending → queued; anything not started comes back (recall);
  a failed build is re-planned. splitting, building, testing, built, fix-pr, landing, landed and failed are set only
  by the pipeline's reports ([PIPELINE.md](PIPELINE.md)).
- **The orchestrator.** The builds in the order they run (building, testing, merging, queued, pending), the queue and
  its order (emergency sends first), the brake, the step slots and what is in each, the test lane.
- **The brake.** Pause and resume, and five numbers: builds at once, step slots, the queue limit, the step time cap
  and the loop check's limits. The numbers are **settings of the plugin** (so "build studio settings" lists them with
  the rest); each has its own command ("set builds at once to 3"), and every change is logged with who and why.
- **Models.** Fable or Opus for every step, never Sonnet or Haiku: the step's pick by hand, else the build's, else the
  splitter's own pick from the word lists.
- **The archive.** An archived plan or step is a row of its own table and never read with the live plans. It comes
  back only when asked (always as a planned plan). Deleting one for good asks first: the first ask says what would
  go, the second within 30 seconds deletes it.
- **The app list.** The apps a plan can be built in: seeded with the framework, the Dev Console and Media Drop; a
  "new app" plan adds its app.

## Commands

Local ids; the shell registers each as `build-studio.<id>`. `*` in a phrase takes the words that follow.

| Group | Commands | Say |
| --- | --- | --- |
| Plans | `open`, `plans`, `plan`, `plan.add`, `plan.edit`, `plan.type`, `plan.app`, `plan.priority`, `plan.remove`, `plan.duplicate`, `plan.move`, `undo`, `by-app` | "build studio", "show the plans", "new plan fix the crash", "rename plan X to Y", "set the type of X to fix", "remove plan X", "undo the last removal" |
| Steps | `step.add`, `step.edit`, `step.remove`, `step.move`, `step.done`, `models`, `model.set` | "add step write the tests to X", "rename step 2 of X to Y", "move step 2 of X up", "mark step 1 of X done", "set the model of step 3 of X to fable" |
| Queue | `queue`, `pend`, `emergency`, `test-lane`, `recall`, `queue.show`, `queue.move`, `queue-limit` | "queue plan X", "send plan X to pending", "rush plan X", "recall plan X", "stop build X", "move build X to the front", "set the queue limit to 30" |
| Orchestrator | `orchestrator`, `brake`, `pause`, `resume`, `builds-at-once`, `step-slots`, `step-cap`, `loop-check`, `step.kill`, `step.keep`, `time-check` | "show the orchestrator", "pause the pipeline because main is red", "set builds at once to 3", "kill step 2 of X", "keep step 2 of X going" |
| Testing | `test-lane.pause`, `test-lane.resume`, `test-log`, `test-log.run` | "send plan X to the test lane", "show the test log" |
| Archive | `archive`, `archive.show`, `archive.add`, `archive.restore`, `archive.delete` | "archive plan X because it is done", "show the archive", "unarchive X", "delete archived X" (twice) |
| Apps | `apps`, `app.add`, `app.edit`, `app.remove` | "show the app list", "add app expenses" |
| Driver | `driver`, `driver.take`, `driver.release`, `driver.sync` | "who drives the builds", "switch the driver over" (twice), "hand the driver back" (twice) |
| Pipeline | `pipeline.status`, `pipeline.hello`, `pipeline.next`, `pipeline.running`, `pipeline.groups`, `pipeline.slots`, `pipeline.waits`, `pipeline.kills`, `pipeline.report`, `statuses`, `reload` | "pipeline status", "what is in the pipeline", "show the step slots" |

A command that needs words (a plan's name) is run by voice or with arguments; the app's menu lists only the ones a
press can run. Every answer carries `said`: what happened, in plain words.

By REST a command takes arguments instead of words, for example `plan.add` `{ title, notes?, steps?, type?, app?,
priority?, model? }`, `step.add` `{ id, title, text?, files?, before?, after? }`, `queue` `{ id, emergency?, lane?,
land?, limit? }`, `recall` `{ id, to?, why? }`, `plans` `{ status?, type?, app?, q? }`, `archive` `{ q?, kind?,
limit?, offset? }`. `by` says who asked.

## Events

`plan.added`, `plan.changed`, `plan.removed`, `build.queued`, `build.recalled`, `build.stop.asked`, `build.status`,
`build.resplit`, `step.kill`, `step.overtime`, `step.stuck`, `pipeline.paused`, `pipeline.resumed`,
`archive.changed`, `limit.changed`, `driver.changed`. Everyone hears them as `build-studio.<event>`.

## Not brought over in this step

- **The screen.** The shell does not draw a plugin's own page yet (an app's window says so until it does), so Build
  Studio is its commands, the app's nav entry and its menus. The page (the nav menu in place of tabs, the step slots
  as badges, the Testing section) is its own step of this build.
- **The Rules tab.** Build Studio keeps no rules any more: they are in the framework's one rules store, and a
  pipeline hands them in when it asks for builds ([PIPELINE.md](PIPELINE.md)).
- **Telling the old Build Studio what moved here**, after a hand-back: the answer lists it (`export.changed`), and
  the old console is not changed by this plugin or its relay. Until that is done there, a reading from the old one
  puts its own copy of those builds back here.
- **The undo list** of the old Build Studio: its read-only answers give only its size, so removals made there before
  the switch are not undone here.
- **Phone pop-ups** for a step over its time cap or stuck in a loop: the new console has no notification channel
  yet, so these are events (`step.overtime`, `step.stuck`) and answers to "check the step times".
- **A pipeline.** Pipeline v1 still drives the old console, and the driver here is off. After the switch, queued
  builds wait until a pipeline says hello here.
