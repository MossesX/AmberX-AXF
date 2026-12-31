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
| The screen: a page@1 document (the nav bar with drop-downs, every section, the slot badges, the dialogs) and its own commands. The short file that puts the pieces in `screen/` together (`createScreen`) and exports everything it always did | `screen.ts` |
| What every piece of the screen uses: the page's address and asset, the sections, filters, columns, the saved view and what is open, the small drawing helpers (chips, actions, cuts) and `ScreenDeps` | `screen/shared.ts` |
| The nav bar with its drop-downs, and the notes under it | `screen/nav.ts` |
| A plan's and a build's right-click menu, its Send and Recall items | `screen/plan-menu.ts` |
| A plan opened in place: its row, its editor, its facts and steps | `screen/plan-detail.ts` |
| The steps grid and the new step line | `screen/steps.ts` |
| Plans, By app and the App list | `screen/plans.ts` |
| The Orchestrator: the slot badges, the builds (and the test lane), the queue | `screen/orchestrator.ts` |
| Testing: the test runs and the Fix Library | `screen/testing.ts` |
| The Archive | `screen/archive.ts` |
| Settings: who drives the builds, the pipeline and brake | `screen/settings.ts` |
| The dialogs and pop-ups: slots, models, queue full, new step, move step, columns, pause | `screen/dialogs.ts` |
| The screen's own commands (go, filter, sort, search, slots, dialog, the Fix Library…) and `after`, what a command does to the screen once it ran | `screen/commands.ts` |
| The Fix Library | `fixes.ts` |
| What steps changed beyond their forecast, for the next split of a similar step | `forecast.ts` |
| What a waiting step waits for, in one plain line on its row and by voice ("Waits for step 2: both change apps/devconsole/desk/dock.mjs"; that step's work; a step that lists no files and runs alone) | `waitLines` in `model.ts`, drawn in `screen/steps.ts` |
| Where it is kept: rows in Postgres on axHub, one write whole or not at all | `store.ts`, `rows.ts` |
| Who drives the builds: the old Build Studio or this one, never both | `driver.ts` |
| Reading the old Build Studio's plans, queue, history, archive, test runs, undo list and fix library into this one | `importer.ts`, `relay.ts` (the carrier, run outside the plugin), `deploy/build-studio-copy.mjs` (backup, copy, compare, timer) |
| Tests | `build-studio.test.ts` (what it does), `contract.test.ts` (the plugin contract), `store.test.ts` (the store), `driver.test.ts` (one driver), `screen.test.ts` (the screen, and the shell drawing a plugin's page; runs every screen test file below, each check once) |
| The screen's tests, one file per piece (each runs by itself too): the shared setup and the one order the checks run in | `screen/test-setup.ts` |
| The checks of each piece | `screen/plans.test.ts`, `screen/plan-detail.test.ts`, `screen/steps.test.ts`, `screen/plan-menu.test.ts`, `screen/orchestrator.test.ts`, `screen/testing.test.ts`, `screen/archive.test.ts`, `screen/settings.test.ts`, `screen/dialogs.test.ts` |
| The byte-for-byte proof of a screen change that must draw the same: draws every page on fixed data (`write` prints them, `compare` reads them back from stdin); not a registered check, and no golden file is kept | `screen-pages.proof.ts` |

```bash
npx -y tsx apps/devconsole/plugins/build-studio/build-studio.test.ts
npx -y tsx apps/devconsole/plugins/build-studio/contract.test.ts
npx -y tsx apps/devconsole/plugins/build-studio/store.test.ts
npx -y tsx apps/devconsole/plugins/build-studio/driver.test.ts
npx -y tsx apps/devconsole/plugins/build-studio/screen.test.ts
```

## The screen

Pressing **Build Studio** in the Dev Console's nav (or saying "build studio") shows its page in the app's window. The
plugin ships no code that runs in a browser: the shell asks it for the page (`build-studio.screen`, with the window's
size) and draws what it answers, a **page@1** document (`framework/core/engines/page.ts`), with the framework's
controls and the look in force. Every press on the page is one of the commands below with its arguments, so a tap,
voice, REST and MCP do the same thing.

- **Navigation: a bar with drop-downs, not tabs** (Brett, Dec 18 2026). **Plans** (Plans, By app, App list, New
  plan), **Orchestrator** (Builds, Queue, Step slots, Pause or Resume, Check the step times), **Testing** (Test
  lane, Test runs, Fix Library), **Archive**, **Settings** (Build Studio settings, Who drives the builds, Pipeline and
  brake, Read again from axHub). Each group says where he is and carries a count.
- **Plans.** The new plan line (name, type, app), filters by status, type and app that combine, a search, the grid
  (sorted by a tap on a column; My order brings his own order back). A plan opens in place: its editor (name, notes,
  type, app, priority, model, kind of build; each field saved when it is left), its steps as rows that open (the step,
  what to do, its files, its model), the new step line, and Send / Recall / Model assignment / Copy as text / Archive
  / Remove. A row's menu (its ⋯, a right-click, a hold-down) holds only what works on it, in groups.
- **Orchestrator.** The step slots as **badges in one row**: a free one says free; a busy one scrolls what it is
  doing across the badge and animates as its build's status (building, CI, a fix, merging, landed). A tap on a
  badge opens the **slots dialog**: every slot in a grid, the tapped row open, in focus and flashing; a tap on a row
  shows everything about that run (the build, the step, lane, model, since when, files, what it said last) with Open
  the build, Stop this step and Let it keep going. Under the badges: the builds in the order they run, each row
  opening to its facts, steps and what happened; the queue with its moves; pause (asks why) and resume.
- **Builds at once is not on the main screen**: it is a setting, with step slots, the queue limit, the step time cap
  and the loop check (Settings → Build Studio settings, the page the shell makes from `plugin.json`). The Pipeline
  and brake page reads the numbers and every change to them.
- **Testing.** The test lane and its pause, the test runs (a run opens to what happened in it), and the **Fix
  Library**: failures seen before, each with what fixes it; added on one line, changed in place, searched, removed
  with Undo. A fix run of the pipeline reads it first ([PIPELINE.md](PIPELINE.md) §7).
- **Archive.** Search, filter by kind and source, open a row read-only; bring it back as a plan, pending or queued;
  copy as text; delete for good (asked first).
- **Queue full.** A tap that finds the queue full gets a small pop-up: the limit, Raise and queue, Cancel.
- **While the old Build Studio drives**, the page says so at the top and every press that would change the builds
  says why it cannot (it is never a silent grey button). The Fix Library and the filters are this one's own.
- **Every state**: nothing yet, nothing found, the shell away (the page keeps what it shows and says so), a page that
  could not be put together (the window says what happened and offers Try again). On a phone the grids are two
  columns, the bars scroll sideways and the dialogs fill the width.
- **Kept on axHub**: the filters and the sort (the `view` part of the document) and the Fix Library (`fixes`). What is
  open (a plan, a step, a dialog, the page he is on) belongs to the running screen and starts fresh after a restart.
- **Who asked.** A command with no `by` (a tap, voice) shows what it is about on the screen: "show the archive" goes
  there, "show plan X" opens it. One that names who asked (`by`: a pipeline, an agent over REST) never moves it.

### The old screen, feature by feature

| Old screen | Here |
| --- | --- |
| Tabs: Plans, Orchestrator, Archive, Rules | A nav bar with drop-downs (the Rules tab is the Rules app's now) |
| Plans grid, three-line rows, sort by column, dates | Plans grid: name with a line under it, status, steps, model, changed; sorted by a tap on a column |
| Status toggles; Type and App toggles that combine; Clear | The filter bar (`filter`, `filter.clear`) |
| New plan row with Type and App pickers | The new plan line (`plan.add`) |
| Plan editor: title, notes, priority, model, type, app, kind of build | The opened plan's editor (`plan.edit`) |
| Steps: add above, below, at the end; edit inline; done; reorder; move to another plan; remove with undo | The steps grid, the new step line, the step menu, two small dialogs (`step.*`, `dialog`) |
| Steps as expandable rows, Expand all / Collapse all | `step.show`, `steps.expand`, `steps.collapse` |
| Send to pending, queued, emergency, test lane; recall | The plan's Send and Recall (`pend`, `queue`, `emergency`, `test-lane`, `recall`) |
| Copy, move in the list, remove with undo, archive, reload, Copy as text | The plan menu (`plan.duplicate`, `plan.move`, `plan.remove`, `undo`, `archive.add`, `plan.text`), Settings → Read again |
| By app, an app opening to its plans, Add feature | Plans → By app (`by-app`, `app.show`, `go` with a draft) |
| The app list | Plans → App list (`app.add`, `app.edit`, `app.remove`) |
| Model assignment dialog | The Model assignment dialog (`models`, `model.set`) |
| Orchestrator grid with status filters, live timer, PR, dates; a row's steps; the detail drawer | The builds grid; a row opens to its facts, steps and what happened |
| Pipeline banner (adapter, state), pause / resume | The Orchestrator's first line, the paused note, Pause (asks why) / Resume |
| Queue order (front, back, earlier, later) | Orchestrator → Queue and the build menu (`queue.move`) |
| Slot badges and the slots dialog | The badges row and the slots dialog (`slots`, `slot.show`) |
| Stop a build; stop or keep a running step | `recall` (asked first), `step.kill` (asked first), `step.keep` |
| Queue full pop-up, Raise and queue | The Queue full pop-up |
| Brake numbers on the Orchestrator and in the menu's Settings submenu | Settings (the plugin's settings page); read on Pipeline and brake |
| Archive: search, source and kind filters, open read-only, unarchive, send, delete forever, copy | Archive (`archive`, `archive.show`, `archive.restore` with `to`, `archive.delete`) |
| Test lane, test log | Testing → Test lane, Test runs |
| Status animations (another plugin's) | The framework's status animations (page@1 `anim`: building, ci, fixing, merging, landed, running) |
| Right-click menus with only the target's actions | Every row's menu |
| Show / hide columns of the grids | Settings → Columns… (`column.show`, `column.hide`; kept on axHub, so every device shows the same) |
| The Settings submenu of every right-click menu (links to the settings screens) | Every plan and build menu ends with Settings: Build Studio settings, Columns…, Pipeline and brake |
| Customize menu: the quick-settings picker of that submenu | Not brought over: the brake's numbers are changed on the settings page (Brett, Dec 18 2026: the cap lives in settings) |

`screen.test.ts` holds this list (the block "no feature of the old screen is missing").

## The driver starts off

Builds are running in the old console. Until the driver is switched over, this Build Studio **shows** what the old
one holds (the same plans, queue, history and archive, read from it by the relay) and **changes nothing**: every
change is refused and says where to make it, and a pipeline here is handed nothing. "Switch the driver over" (asked
twice) hands the driver to this one, once the old pipeline is off; a build in progress carries on from where it was.
"Hand the driver back" undoes it. The whole of it is section 6 of [PIPELINE.md](PIPELINE.md).

## Bringing the store over

The old Build Studio's rows stay where they are, in the data container's Postgres, and are **only ever read**: they
are the way back. Everything it holds is copied into this one's own tables by the relay (`relay.ts`, run on the VPS
by `deploy/build-studio-copy.mjs`): every plan and build with its steps, queue place, history, PR, CI and fix PRs;
every archived row; every test run; the brake; the app list; the **undo list**; and the old pipeline's **fix
library**, whose entries become entries of the Fix Library here, once each.

- **Read from the rows, not the screen.** The relay reads the old store through the data service (`--from-data`), so
  it works with the old console stopped and gets the undo list whole. The old console is asked only what its
  pipeline is doing.
- **Messages that fit.** The relay keeps every message under 56 KB, which fits the console on either limit (1 MB a
  message on `/api/shell/run` since Dec 30 2026, 64 KB before); the real store is 2.2 MB, one landed build alone
  is 1.7 MB, the archive 34 MB. So the plans that are missing or changed go a few at a time, the archive a page at a
  time, and anything bigger than one message in pieces this Build Studio puts together (`importer.ts`). The last
  message names every plan with its mark, so the copy is whole or not at all. A Build Studio from before this is
  sent nothing (it says which readings it takes: `driver` → `reads`).
- **Nothing lost, nothing twice.** A plan, an archived row and a test run are each one row under their own id, here
  as there; reading the same thing twice changes nothing. `compare` reads every row back whole and compares it
  field by field with the old row, and the host script counts the rows in Postgres on both sides besides.
- **Kept fresh until the switch.** A timer (every 5 minutes, `/etc/cron.d/<console>-build-studio-copy`) makes a quick
  reading: what changed is sent, an archived row that is here already is not read again. Once this Build Studio
  drives, the timer removes itself: from then on there is one store in use, this one.
- **A backup first.** `build-studio-copy.mjs copy` dumps the old tables and this console's rows before it sends
  anything (`/root/hub/data/amberx-axf/backups/build-studio-copy-<console>-<time>/`).
- **Whose row it is.** Every row of every table is an object, and the field `owner` at its top is kept free
  (`rows.ts` → `OWNER_FIELD`). A store made for an owner writes that user's id on every row it puts and takes it off
  as it reads, so user accounts add it without moving a row or renaming a field.

```
node deploy/build-studio-copy.mjs check | backup | copy | compare | tick | install | uninstall   [--to sandbox|live]
```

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
  model the pipeline's splitter picked for the step while splitting; the word lists are only the fallback when the
  splitter could not answer. The step rows and the split log say who picked.
- **The plan and the build steps (Dec 29 2026).** A plan's own steps stay as they were written. The pipeline's
  splitter makes the build steps from the whole plan (`pipeline.report` → `design`); they are kept beside the plan's
  steps (`buildSteps` on the row, each with `covers`: the planning steps it does the work of) and are what runs:
  groups, slots, waits, kill, keep going, fix retests, counts (`runSteps` in `model.ts`). An open build shows
  **Build steps** first, then **The plan's own steps** (each with the build steps that do its work, its state read
  from them), the line "The splitter made 5 build steps from the plan's 3 steps. 3 start at once" and the
  **Split log**; its row says "5 build steps from 3, 3 start at once". A recall or a stop drops the build steps: the
  plan is back as it was. A failed build keeps them to show what failed until it is re-planned; what is edited is
  the plan. A build with no build steps runs its plan's own steps, as before.
- **The archive.** An archived plan or step is a row of its own table and never read with the live plans. It comes
  back only when asked (always as a planned plan). Deleting one for good asks first: the first ask says what would
  go, the second within 30 seconds deletes it.
- **The app list.** The apps a plan can be built in: seeded with the framework, the Dev Console and Media Drop; a
  "new app" plan adds its app.

## Commands

Local ids; the shell registers each as `build-studio.<id>`. `*` in a phrase takes the words that follow.

| Group | Commands | Say |
| --- | --- | --- |
| Plans | `open`, `plans`, `plan`, `plan.add`, `plan.edit`, `plan.type`, `plan.app`, `plan.priority`, `plan.remove`, `plan.duplicate`, `plan.move`, `plan.text`, `undo`, `by-app` | "build studio", "show the plans", "new plan fix the crash", "rename plan X to Y", "set the type of X to fix", "remove plan X", "undo the last removal", "copy plan X as text" |
| Steps | `step.add`, `step.edit`, `step.remove`, `step.move`, `step.done`, `step.show`, `steps.expand`, `steps.collapse`, `models`, `model.set` | "add step write the tests to X", "rename step 2 of X to Y", "move step 2 of X up", "mark step 1 of X done", "show step 3 of X", "expand the steps of X", "set the model of step 3 of X to fable" |
| The page | `screen`, `go`, `filter`, `filter.clear`, `sort`, `search`, `column.show`, `column.hide`, `dialog`, `dialog.close` | "go to build studio the fix library", "filter the plans by fixes", "clear the plan filters", "sort the plans by status", "search build studio archive for banner", "close the build studio dialog" |
| Queue | `queue`, `pend`, `emergency`, `test-lane`, `recall`, `queue.show`, `queue.move`, `queue-limit` | "queue plan X", "send plan X to pending", "rush plan X", "recall plan X", "stop build X", "move build X to the front", "set the queue limit to 30" |
| Orchestrator | `orchestrator`, `brake`, `pause`, `resume`, `builds-at-once`, `step-slots`, `step-cap`, `loop-check`, `step.kill`, `step.keep`, `time-check`, `slots`, `slot.show` | "show the orchestrator", "pause the pipeline because main is red", "set builds at once to 3", "kill step 2 of X", "keep step 2 of X going", "show the slots", "show slot 3" |
| Testing | `test-lane.pause`, `test-lane.resume`, `test-log`, `test-log.run`, `fix-library`, `fix.show`, `fix.add`, `fix.edit`, `fix.remove`, `fix.undo` | "send plan X to the test lane", "show the test log", "show the fix library", "find a fix for tracker", "new fix CI red on the tracker", "remove fix X", "undo the fix removal" |
| Archive | `archive`, `archive.show`, `archive.add`, `archive.restore`, `archive.delete`, `archive.more` | "archive plan X because it is done", "show the archive", "unarchive X", "delete archived X" (twice) |
| Apps | `apps`, `app.add`, `app.edit`, `app.remove`, `app.show`, `app.open` | "show the app list", "add app expenses", "show app media drop" |
| Driver | `driver`, `driver.take`, `driver.release`, `driver.sync`, `driver.export` ("what does a hand back carry") | "who drives the builds", "switch the driver over" (twice), "hand the driver back" (twice) |
| Pipeline | `pipeline.status`, `pipeline.hello`, `pipeline.next`, `pipeline.running`, `pipeline.groups`, `pipeline.slots`, `pipeline.waits`, `pipeline.kills`, `pipeline.report`, `pipeline.fixes`, `statuses`, `reload` | "pipeline status", "what is in the pipeline", "show the step slots" |

Through axHub (the service `devconsole`) each command is a tool, `build-studio_<id>` with dots as underscores; what it
does (`effect`) and what it takes (`takes`) are in `plugin.json`. Reads run at once, changes are veto calls,
`archive.delete`, `driver.take` and `driver.release` are approved one by one; `pipeline.hello`, `pipeline.report`,
`driver.sync` and `screen` are the host's and are never tools. While the old Build Studio drives, every answer says so
(`inCharge`) and a change names the service to use instead (`../../README.md` → Reached through axHub).

A command that needs words (a plan's name) is run by voice or with arguments; the app's menu lists only the ones a
press can run. Every answer carries `said`: what happened, in plain words.

By REST a command takes arguments instead of words, for example `plan.add` `{ title, notes?, steps?, type?, app?,
priority?, model? }`, `step.add` `{ id, title, text?, files?, before?, after? }`, `queue` `{ id, emergency?, lane?,
land?, limit? }`, `recall` `{ id, to?, why? }`, `plans` `{ status?, type?, app?, q? }`, `archive` `{ q?, kind?,
limit?, offset? }`, `archive.restore` `{ id, to?: pending | queued, emergency? }`, `fix.add` `{ title, fails?, fix?, app? }`,
`go` `{ to }` (a page of the screen), `slots` `{ slot? }`. `by` says who asked; a command with `by` never moves the
screen. `queue` and `emergency` with `ask: true` (what a tap sends) answer `{ full: true }` and bring the Queue full
pop-up up instead of refusing.

## Events

`plan.added`, `plan.changed`, `plan.removed`, `build.queued`, `build.recalled`, `build.stop.asked`, `build.status`,
`build.resplit`, `step.kill`, `step.overtime`, `step.stuck`, `pipeline.paused`, `pipeline.resumed`,
`archive.changed`, `limit.changed`, `driver.changed`. Everyone hears them as `build-studio.<event>`.

## Not brought over in this step

- **The Customize menu** of the old screen's right-click menus (the picker of quick settings shown in the menu):
  the brake's numbers are changed on the plugin's settings page, one tap from the nav and from every row's menu.
- **The Rules tab.** Build Studio keeps no rules any more: they are in the framework's one rules store, and a
  pipeline hands them in when it asks for builds ([PIPELINE.md](PIPELINE.md)).
- **Phone pop-ups are the Phone Connect plugin's** (`../phone-connect/`): it hears `step.overtime`, `step.stuck` and
  `build.status` and sends each to the phone. Build Studio itself only tells the events.
- **A pipeline.** Pipeline v1 still drives the old console, and the driver here is off. After the switch, queued
  builds wait until a pipeline says hello here.
