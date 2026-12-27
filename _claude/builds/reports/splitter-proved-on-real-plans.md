# The splitter, proved on three real plans (Dec 27 2026)

Build p-5e602cfa, step "Prove it on the real plans: the skins and the deal tracker".
Rules version: d27-e5782169 (the framework's shipped defaults).

## The short answer

| Plan | Rounds before | Rounds after | Side by side after |
| --- | --- | --- | --- |
| Skins (p-ccf05508), 4 steps | 4 | 3 | steps 2 and 3 |
| Deal tracker (p-e30a258d), 9 steps | 9 | 9 | none |
| Desktop build (p-912962bd), 9 steps, on the code as it was | 9 | 9 | none |
| The same desktop plan on today's code (the desktop in parts) | 9 | 7 | steps 1 and 2; steps 3 and 6 |

**Two of the three plans still go one step at a time, and that is the right answer for them.** The deal tracker is a
new app: every step adds to the same few files of one new plugin (its commands, its screen, its list of parts). The
desktop build's nine steps really did all change the same files: no two of its steps were free of each other (table
below). Only the skins plan has two steps that are truly apart (the Skin Manager and the fifteen new skins), and they
now run side by side. Nothing was pushed together to make the numbers better.

What makes the difference from here is not the splitter but how a plan is cut and how the code is laid out: the
desktop plan on today's code, where the desktop's one big file is in parts, comes out at 7 rounds, not 9.

The real plans were only read (`GET` of each plan, saved as a file). None was changed, started or split again: the
dry run reads a file and reports to nobody (`apps/devconsole/plugins/pipeline/dry_split.py`).

## What the dry run found, and what was fixed

The first dry runs gave wrong answers. Three faults in the new splitter, each fixed the same way in both copies
(`apps/devconsole/plugins/pipeline/host/splitter.py`, `apps/console-web/plugins/pipeline-v1/server/splitter.py`):

1. **A step whose words named any file skipped the model pass.** The skins plan says "never a rule for one skin in
   desktop.css": that one mention became the step's whole forecast. Result: "Prove the skins" was put in round 1,
   beside the steps it has to prove; on the desktop plan steps 1, 2 and 3 were put side by side with one or two files
   each, where each really changed `main.mjs`. Now the model pass is asked for every step whose files the splitter
   itself has to say; the words' files are kept and the model's are added.
2. **The model was shown screenshots, not code.** Its list of repo files was cut to 600 "likeliest by the steps'
   words", and for the skins plan nearly all 600 were pictures from old build reports whose paths hold the words
   "skins", "desktop", "phone". The desktop's own files were not in it, so the model could name two files a step.
   Now: no pictures, archives, lock files or builds' reports; the small places a plan works in go in whole; a big
   one (`framework/`) is cut by the steps' words; 1,500 files in all.
3. **Files in a folder the build itself makes were dropped.** For the deal tracker the model named
   `apps/devconsole/plugins/deals/model.ts` and the like; the folder does not exist yet, so all of them were thrown
   out and six of nine steps were left with no file. Now a new file in a new folder inside the repo's own folders is
   kept.

Also: **"Prove it …" waits for every step before it**, by its words, whether or not the model pass answers. And the
model is told to count the files a step changes along the way (the test beside a file, the file that serves the
screen, a file an earlier step creates).

One fault in the new Build Studio, found by the made-up build: **a test build that was over (built) was still handed
to the pipeline as running**, so every pass tried to land it, was refused, and called the test lane stuck. The old
Build Studio leaves it out; the new one now does too (`pipeline.running` uses `activeIn`).

## The three plans, before and after

"Before" is the code as it was on main before this build (commit 0475536), run on the same copies with the same tool.
"After" is this branch with the real model pass (one call a plan, on the VPS). For the desktop build "before" is
also what really happened: its history in Build Studio says 9 rounds, one step each.

Paths in the tables are shortened: `devconsole/` is `apps/devconsole/`, `plugins/` is `apps/devconsole/plugins/`,
`core/` is `framework/core/`, `fw/` is `framework/`.

### Skins (p-ccf05508)

Skins: the whole desktop changes, a Skin Manager and fifteen new skins. 4 steps; queued; never built.

| | Rounds | Side by side | How |
| --- | --- | --- | --- |
| Before | 4: [1] → [2] → [3] → [4] | none | every step listed the same folders (`apps/devconsole/`, `framework/`, `_claude/` …), and a folder counted as a file both change |
| After | 3: [1] → [2, 3] → [4] | steps 2 and 3 | the model pass named each step's files from 1500 of 3316 code files in the plan's folders |

| Step | Round before | Round after | Files forecast (after) | Why it waits (after) |
| --- | --- | --- | --- | --- |
| 1. A skin changes the whole desktop and every app on it: icons, title bar | 1 | 1 | 40: `devconsole/desktop.css`, `devconsole/desk/windows.css`, `devconsole/desk/dock.css`, `devconsole/desk/icons.css`, `devconsole/desk/menu.css` +35 more | Starts at once |
| 2. The Skin Manager, a desktop plugin: see every skin, try it on, use it | 2 | 2 | 14: `core/amberx-skins.ts`, `plugins/skins/plugin.json`, `plugins/skins/index.ts`, `plugins/skins/screen.ts`, `plugins/skins/skins.test.ts` +9 more | Waits for step 1: it needs that step's work |
| 3. Fifteen new skins: ten professional, five funny, every one driven by t | 3 | 2 | 22: `devconsole/desktop.css`, `fw/assets/skin/graphite.json`, `fw/assets/skin/boardroom.json`, `fw/assets/skin/steel.json`, `fw/assets/skin/glass.json` +17 more | Waits for step 1: both change apps/devconsole/desktop.css and 3 more |
| 4. Prove the skins on a phone and a computer, and leave nothing half done | 4 | 3 | 7: `deploy/dryrun/devconsole.sh`, `fw/cli/framework-rules.mjs`, `devconsole/clickthrough.test.mjs`, `deploy/devconsole-desktop.drill.ts`, `plugins/skins/skins.test.ts` +2 more | Waits for step 3: both change framework/core/engines/skin-layout.test.mjs |

Before, every waiting step waited for the step before it: both listed the same folders. Every file of every step, and the split log, before and after: `_claude/builds/reports/splitter-proved-on-real-plans/before-skins.txt`, `_claude/builds/reports/splitter-proved-on-real-plans/after-skins.txt`.

### Deal tracker (p-e30a258d)

Deals: James's deal tracker, with every view, menus, drag and drop and full voice. 9 steps; queued; never built.

| | Rounds | Side by side | How |
| --- | --- | --- | --- |
| Before | 9: [1] → [2] → [3] → [4] → [5] → [6] → [7] → [8] → [9] | none | every step listed the same folders (`apps/devconsole/`, `framework/`, `_claude/` …), and a folder counted as a file both change |
| After | 9: [1] → [2] → [3] → [4] → [5] → [6] → [7] → [8] → [9] | none | the model pass named each step's files from 1500 of 3090 code files in the plan's folders |

| Step | Round before | Round after | Files forecast (after) | Why it waits (after) |
| --- | --- | --- | --- | --- |
| 1. The deal tracker is an app on the AmberX desktop, in James's own accou | 1 | 1 | 1: `project.manifest.json` | Starts at once |
| 2. The deals themselves: stages, people, papers, notes and a history of e | 2 | 2 | 10: `plugins/deals/model.ts`, `plugins/deals/store.ts`, `plugins/deals/commands.ts`, `plugins/deals/people.ts`, `plugins/deals/papers.ts` +5 more | Waits for step 1: it needs that step's work |
| 3. Deadlines that work themselves out for Connecticut and Rhode Island, c | 3 | 3 | 6: `plugins/deals/dates.ts`, `plugins/deals/templates.ts`, `plugins/deals/reminders.ts`, `plugins/deals/dates.test.ts`, `plugins/deals/commands.ts` +1 more | Waits for step 2: both change apps/devconsole/plugins/deals/commands.ts and 1 more |
| 4. The money: commission, splits, what he takes home, goals and a seller' | 4 | 4 | 5: `plugins/deals/money.ts`, `plugins/deals/calculators.ts`, `plugins/deals/money.test.ts`, `plugins/deals/commands.ts`, `plugins/deals/settings.ts` | Waits for step 3: both change apps/devconsole/plugins/deals/commands.ts and 1 more |
| 5. The screens: Today, Board, List, Calendar, Money and People, and a dea | 5 | 5 | 7: `plugins/deals/screen.ts`, `plugins/deals/views.ts`, `plugins/deals/deal-page.ts`, `plugins/deals/deals.css`, `plugins/deals/screen.test.ts` +2 more | Waits for step 4: it needs that step's work |
| 6. Powerful menus right where you press, and drag and drop | 6 | 6 | 8: `plugins/deals/menus.ts`, `plugins/deals/drag.ts`, `plugins/deals/menus.test.ts`, `plugins/deals/screen.ts`, `plugins/deals/views.ts` +3 more | Waits for step 5: both change apps/devconsole/plugins/deals/deal-page.ts and 3 more |
| 7. Fully voice controlled: everything the app does, by talking, with answ | 7 | 7 | 7: `plugins/deals/voice.ts`, `plugins/deals/voice.test.ts`, `plugins/deals/screen.ts`, `plugins/deals/settings.ts`, `plugins/deals/plugin.json` +2 more | Waits for step 6: both change apps/devconsole/plugins/deals/commands.ts and 2 more |
| 8. API and command line for everything the app does, and a page a client  | 8 | 8 | 13: `plugins/deals/api.ts`, `plugins/deals/keys.ts`, `plugins/deals/follow.ts`, `plugins/deals/cli.mjs`, `plugins/deals/api.test.ts` +8 more | Waits for step 7: both change apps/devconsole/plugins/deals/commands.ts and 1 more |
| 9. Prove it: a broker's whole week in it, by tap, drag, voice, API and co | 9 | 9 | 27: `deploy/dryrun/devconsole.sh`, `fw/cli/framework-rules.mjs`, `deploy/devconsole-deals.drill.ts`, `_claude/memory/docs/deals.md`, `plugins/deals/README.md` +22 more | Waits for step 8: both change apps/devconsole/plugins/deals/README.md and 7 more |

Before, every waiting step waited for the step before it: both listed the same folders. Every file of every step, and the split log, before and after: `_claude/builds/reports/splitter-proved-on-real-plans/before-deals.txt`, `_claude/builds/reports/splitter-proved-on-real-plans/after-deals.txt`.

### Desktop build (p-912962bd)

The desktop, tightened up: Desktop settings, hold menus, windows, wallpaper, triple tap and tips. 9 steps; landed Dec 27 2026, PR #1275.

| | Rounds | Side by side | How |
| --- | --- | --- | --- |
| Before | 9: [1] → [2] → [3] → [4] → [5] → [6] → [7] → [8] → [9] | none | every step listed the same folders (`apps/devconsole/`, `framework/`, `_claude/` …), and a folder counted as a file both change |
| After | 9: [1] → [2] → [3] → [4] → [5] → [6] → [7] → [8] → [9] | none | the model pass named each step's files from 1500 of 3199 code files in the plan's folders |

| Step | Round before | Round after | Files forecast (after) | Why it waits (after) |
| --- | --- | --- | --- | --- |
| 1. No Dev Console icon on the desktop: its plugins each have their own | 1 | 1 | 9: `plugins/build-studio/plugin.json`, `.github/workflows/sandbox-e2e.yml`, `plugins/sandbox/plugin.json`, `plugins/sandbox/index.ts`, `plugins/sandbox/sandbox.test.ts` +4 more | Starts at once |
| 2. The desktop's Settings list: Appearance in its own box at the top, the | 2 | 2 | 5: `core/settings-page.ts`, `core/amberx-desktop.ts`, `core/settings-page.test.ts`, `devconsole/main.mjs`, `devconsole/clickthrough.test.mjs` | Waits for step 1: both change apps/devconsole/clickthrough.test.mjs and 3 more |
| 3. The desktop gets a context menu: right-click or hold on an empty spot | 3 | 3 | 3: `devconsole/main.mjs`, `devconsole/desktop.css`, `devconsole/clickthrough.test.mjs` | Waits for step 2: both change apps/devconsole/clickthrough.test.mjs and 1 more |
| 4. Hold down on the bottom bar to set it up: icons, size, behavior, anima | 4 | 4 | 4: `devconsole/main.mjs`, `devconsole/desktop.css`, `devconsole/clickthrough.test.mjs`, `core/amberx-desktop.ts` | Waits for step 3: both change apps/devconsole/clickthrough.test.mjs and 2 more |
| 5. Windows and icons: close and minimize in the corner, sizes you can cha | 5 | 5 | 4: `devconsole/main.mjs`, `devconsole/desktop.css`, `devconsole/clickthrough.test.mjs`, `core/amberx-desktop.ts` | Waits for step 4: both change apps/devconsole/clickthrough.test.mjs and 3 more |
| 6. On the desktop, no app or plugin shows an Appearance section: the look | 6 | 6 | 11: `core/amberx-settings.ts`, `core/settings-page.ts`, `fw/schemas/framework-rules.json`, `devconsole/server/host.test.ts`, `devconsole/server/files-store.test.ts` +6 more | Waits for step 5: both change apps/devconsole/clickthrough.test.mjs |
| 7. Triple tap an empty spot to leave the desktop, with Back as the other  | 7 | 7 | 9: `devconsole/main.mjs`, `devconsole/clickthrough.test.mjs`, `core/amberx-desktop.ts`, `core/engines/console-commands.mjs`, `apps/console-droid/app/src/main/java/ai/amberx/consoleapp/NativeBridge.java` +4 more | Waits for step 6: both change apps/devconsole/clickthrough.test.mjs |
| 8. Tips when the desktop opens, with a switch in everybody's settings | 8 | 8 | 5: `devconsole/main.mjs`, `devconsole/desktop.css`, `devconsole/clickthrough.test.mjs`, `core/amberx-desktop.ts`, `core/engines/console-commands.mjs` | Waits for step 7: both change apps/devconsole/clickthrough.test.mjs and 3 more |
| 9. Prove it on a phone and a computer | 9 | 9 | 7: `deploy/dryrun/devconsole.sh`, `fw/cli/framework-rules.mjs`, `devconsole/main.mjs`, `devconsole/desktop.css`, `devconsole/clickthrough.test.mjs` +2 more | Waits for step 8: both change apps/devconsole/clickthrough.test.mjs and 3 more |

Before, every waiting step waited for the step before it: both listed the same folders. Every file of every step, and the split log, before and after: `_claude/builds/reports/splitter-proved-on-real-plans/before-desktop.txt`, `_claude/builds/reports/splitter-proved-on-real-plans/after-desktop.txt`.

### The desktop plan on today's code

The same nine steps, asked against this branch, where `main.mjs` and `desktop.css` are parts in
`apps/devconsole/desk/`: 7 rounds, [1, 2] → [3, 6] → [4] → [5] → [7] → [8] → [9]. Steps 1 and 2, and 3 and 6, are
forecast on different files. Steps 4, 5, 7 and 8 still wait: each changes the start file `main.mjs` and the same
settings part. Every file: `_claude/builds/reports/splitter-proved-on-real-plans/after-desktop-todays-tree.txt`.

### The forecast is not the same twice

The deal tracker was asked twice. The first answer (before the model was told to count the files a step changes
along the way) gave 7 rounds, with steps 3 and 4, and 5 and 8, side by side (`_claude/builds/reports/splitter-proved-on-real-plans/after-deals-first-answer.txt`).
The second gave 9. A model's guess at the files of an app that does not exist yet moves from one asking to the next.
The careful answer is the one kept.

## The desktop build: the forecast against what its steps really changed

What each step really changed is what Build Studio kept when the step finished, checked against the commits of
PR #1275 in each step's time (they agree but for two files in step 1). Status, notes and report files are left out of
both sides. The forecast is the "after" above, made against the code as it was before the build (commit cfc7b49).

| Step | Forecast | Really changed | Forecast right | Forecast but not changed | Changed but not forecast (first four) |
| --- | --- | --- | --- | --- | --- |
| 1. No Dev Console icon on the desktop: its plugins each have th | 9 | 23 | 8 | 1 | `devconsole/README.md`, `devconsole/app.manifest.json`, `plugins/build-studio/screen.test.ts`, `plugins/sandbox/screen.ts` +11 more |
| 2. The desktop's Settings list: Appearance in its own box at th | 5 | 13 | 4 | 1 | `devconsole/desktop.css`, `devconsole/server/host.ts`, `devconsole/server/main.ts`, `devconsole/server/user-desks.ts` +5 more |
| 3. The desktop gets a context menu: right-click or hold on an e | 3 | 8 | 2 | 1 | `devconsole/README.md`, `devconsole/index.html`, `devconsole/server/host.ts`, `core/desktop-settings.test.ts` +2 more |
| 4. Hold down on the bottom bar to set it up: icons, size, behav | 4 | 23 | 3 | 1 | `devconsole/README.md`, `devconsole/index.html`, `plugins/build-studio/plugin.json`, `plugins/rules/plugin.json` +16 more |
| 5. Windows and icons: close and minimize in the corner, sizes y | 4 | 14 | 2 | 2 | `devconsole/README.md`, `devconsole/server/host.ts`, `devconsole/server/walls-proof.test.ts`, `fw/cli/ci-checks.mjs` +8 more |
| 6. On the desktop, no app or plugin shows an Appearance section | 11 | 27 | 11 | 0 | `devconsole/README.md`, `devconsole/server/desktop-icons.test.ts`, `devconsole/server/dock-windows.test.ts`, `devconsole/server/host.ts` +12 more |
| 7. Triple tap an empty spot to leave the desktop, with Back as  | 9 | 21 | 4 | 5 | `apps/console-droid/README.md`, `apps/console-droid/app/build.gradle`, `apps/console-droid/app/src/main/java/ai/amberx/consoleapp/Leave.java`, `apps/console-droid/app/src/main/java/ai/amberx/consoleapp/LeaveRules.java` +13 more |
| 8. Tips when the desktop opens, with a switch in everybody's se | 5 | 24 | 3 | 2 | `devconsole/README.md`, `plugins/phone-connect/README.md`, `plugins/phone-connect/plugin.json`, `devconsole/server/host.ts` +17 more |
| 9. Prove it on a phone and a computer | 7 | 19 | 3 | 4 | `devconsole/README.md`, `deploy/devconsole-desktop.drill.ts`, `core/amberx-settings.ts`, `core/desktop-dock.test.ts` +12 more |
| **All nine** | **57** | **172** | **40** | **17** | |

- **The forecast named 40 of the 172 files the steps changed (23 in 100).** Of the 57 files it named, 40 were right.
- **No two of the nine steps were free of each other**: every pair really changed at least one file in common. So
  nine rounds, one step each, was the true shape of this plan. The splitter's first try at it (fault 1 and 2 above)
  put steps 3 and 6 side by side; they really shared five files.
- The files nearly every step changed, and the forecast mostly missed: `framework/core/settings-page.ts` (9 steps),
  `apps/devconsole/README.md` (8), `apps/devconsole/main.mjs` (8), `framework/core/desktop-settings.ts` (8, a file
  step 2 made), `framework/cli/ci-checks.mjs` (7), `apps/devconsole/server/host.ts` (7). Two of these are already
  dealt with in this build: `ci-checks.mjs` takes a file per check (`ci-checks.d/`), and `main.mjs` is in parts.
- So the forecast is a guess that is right about where a step mostly works and misses the files it touches along the
  way. What covers the misses is the merge when steps come in (a step that runs side by side has a worktree of its
  own; a real clash keeps the first and runs the other again) and the files kept from each build for the next split
  of a like step. Both lists: `_claude/builds/reports/splitter-proved-on-real-plans/desktop-forecast-vs-real.json`.

## The made-up build in the test lane

It is section 9b of `apps/devconsole/plugins/pipeline/test.py`: the real pipeline code of this branch and the real
Build Studio, in a console started for the test, with a scratch repo that has its own origin. Stood in for: the
headless Claude runs (a script that makes each step's change) and `gh` (a script that keeps what it was asked). It
could not be run on the live pipeline: the code that catches a clash is on this branch, not on the VPS yet, and this
step may not press the switch.

Four steps, "edit a.py", "edit b.py", "edit c.py", "edit d.py". The fourth also changes `a.py` without saying so.

| What was asked | What happened | Check |
| --- | --- | --- |
| The three run at once | all four steps were running at the same time, each in a worktree of its own (`<build>-step-<step>`), before any had ended | passed |
| The clash is caught | "Clash in a.py: step 4 runs again on top of step 1, which finished first and is kept." Step 1 was not run again; step 4 ran again under its own run name and is in | passed |
| All the work in one pull request | one branch, one `pr create`; it changes `a.py`, `b.py`, `c.py`, `d.py`; `a.py` holds step 1's line and step 4's | passed |
| Nothing lands on main | CI green, the build is over at built; main is the commit it was; no merge was asked | passed |
| The test lane is free afterwards | not stuck, the build is no longer handed to the pipeline (the fault above) | passed |

## Build Studio: a waiting step says what it waits for

On the step's row, under its name, before the model and the file count, and in the open step under "Waiting":

- `Waits for step 1: both change apps/devconsole/desktop.css and 3 more`
- `Waits for step 2: it needs that step's work`
- `Waits for step 3: this step lists no files, so it runs alone` (and, on the step behind such a step, `that step lists no files, so it runs alone`)
- `Waits for step 1: both work in plugins/p/` when one of the two lists the folder

It names the nearest unfinished step that holds it, never one that is done. Steps that are due, running or done say
nothing. "Show step 2 of …" says the same line by voice. `waitLines` in `apps/devconsole/plugins/build-studio/model.ts`
(one function, also what the dry run prints), drawn in `screen.ts`. No new command, setting or table.

It is the new console's Build Studio only. The old console's was not changed (rule 24), so until the switch the line
does not show on the old screen. It was not sent to UI Review: UI Review is part of the old console; the line is
seen in the sandbox with the rest of the build (rule 23).

## Checks run

Run on the VPS from this branch, before finishing.

| What | Result |
| --- | --- |
| The new pipeline, end to end: `python3 apps/devconsole/plugins/pipeline/test.py` (real Build Studio, real host code; the made-up test-lane build is section 9b) | 198 passed, 0 failed |
| Pipeline v1's own: `python3 apps/console-web/plugins/pipeline-v1/test.py` | all ok |
| Build Studio (new): contract 455, store 129, driver 48, build-studio 118, screen 267; the pipeline plugin 122 | all passed |
| Both splitter copies on the same three plans with the same model answers | the same files, dependencies and rounds |
| The three real plans read again at the end | each exactly as it was (same status, same steps, same last change) |
| The type check of `framework/core` the way X Gallery bakes it (a copy of `apps/xgallery`, the framework baked in again, `npm ci`, `tsc --noEmit`) | passed |
| The next-ts template: `axf init … --template next-ts`, `npm install`, `npm run build` | built |
| `bash deploy/dryrun/devconsole.sh` as `axfbuild` (not root, cannot write /root), in a clean copy | passed |
| The db walls check (`apps/devconsole/server/db-walls.test.ts`) as `axfbuild`, against a throwaway Postgres | 100 passed, 0 failed |
| `node framework/cli/framework-rules.mjs check` | 20 rule checks passed for 102 changed files |
| `node framework/cli/ci-scope.mjs tests --run` (what CI runs for this change: 247 checks, every new-console and framework-core check in it) | 205 passed here; the 42 others are below |

The 42 that did not pass on this box, each looked at:

- **2, red by design:** `rule-new-console-only` and the line about it in `rules-checks-test`. Rule 24's check fails any
  change under `apps/console-web/`, and this build was told to change `apps/console-web/plugins/pipeline-v1/` because
  Pipeline v1 still runs the builds. Same as the earlier steps of this build.
- **14, need Node 22:** the plugins' `test.mts` files run with `node --experimental-strip-types`; this box has Node
  20. All are old-console plugins this build does not touch. CI has Node 22.
- **22, need a `python` command:** this box only has `python3`. Run again with `python` pointed at `python3`: 21
  pass. The one left, `apps/console-web/server/test_wall_users.py` ("the page itself"), fails the same way on the
  commit before the desktop build, and this build changes nothing under `apps/console-web/server`.
- **`deploy-helpers`:** its `pip install` is refused on this box. Its other lines run by hand (bash -n, shellcheck,
  `framework/deploy/test.sh`): 96 checks passed.
- **`init-templates`:** stopped at once on a `/tmp/sweep` folder another run left on Dec 26. The next-ts part was
  run on its own (above). The other templates were not run here.
- **`check-chrome-interface-tab`:** needs the `jsdom` package, which is not installed here.
- **`token-control/test.mjs`:** 3 checks fail, as on main before this build; nothing in it was changed.

## Not clean

- **Rule 24's check is red on this build, by design** (above). Brett decides: land it with that one check red, or
  drop the Pipeline v1 half. Until the switch, Pipeline v1 is the copy that runs the builds, so dropping it means the
  fixes here do nothing yet.
- **The forecast is still a guess.** 23 in 100 of the files really changed, on the one build it could be measured
  on. Steps put side by side on it can still meet in a file; the merge catches that and runs one again, which costs
  a run. The splitter cannot do better without reading the code; a plan cut so its steps work in different places
  does.
- **One more model call a build.** Every build whose steps list folders now asks the model once at its split (about
  one to two minutes, a prompt of some 90,000 characters), and once for a queued build before it is taken. Before, a
  build whose steps each named a file in their words asked nothing.
- **When the model pass can't answer** (off, timed out, a bad answer), the files a step's words name stand, as
  before this step, and such steps may be put side by side on a thin forecast. "Prove it" still waits. The split log
  says the pass was not used.
- **The made-up build did not use real Claude runs or GitHub.** The pipeline, Build Studio, git, the worktrees, the
  merge and the clash handling were real; the runs and `gh` were stood in. A real one can be sent to the test lane
  once this build is live.
- **The wait line is in the new console only**, and has a test but no picture in this report. It is seen in the
  sandbox with the build.
- **Not run here:** 14 old-console plugin tests that need Node 22, `check-chrome-interface-tab`, the templates other
  than next-ts, the Android build. CI runs them.
- **Old console tests that fail on main too:** `token-control/test.mjs` (3 checks), `server/test_wall_users.py`.
  Not from this build, not fixed here (rule 24).
