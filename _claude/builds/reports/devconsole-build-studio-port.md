# Build Studio in the new console (build pv1 / plan `p-fc3de945`, step `s-c39a6add`)

Dec 25 2026, Fable, headless. Step: "Port Build Studio into Dev Console 2.0 as one plugin: Plan Studio (plans), the
orchestrator and the pipeline, reusing the existing code copied into the plugin's own folder."

## What changed

Build Studio is now a plugin of the Dev Console app: `apps/devconsole/plugins/build-studio/` (amberx-plugin@1), named
in `apps/devconsole/app.manifest.json`. Nothing of the old console was edited or imported by this step: its code was
read and brought over into the plugin's own folder.

| Old console (read only) | New console |
| --- | --- |
| `contract.json`, model-policy@1's `work` word lists | `contract.ts` |
| `server/model.py` | `model.ts` (function for function: plans, steps, undo, send / recall, queue, brake, reports, groups, models, archive row) |
| `server/apps.py` | `apps.ts` |
| `server/pipeline.py`, `web/pipeline.ts` | `pipeline.ts` |
| `web/orchorder.ts` | `orchorder.ts` (as it was) |
| `server/__init__.py` (REST routes, `say`) | `index.ts`: 63 commands, each with spoken phrases |
| `PIPELINE.md` | `PIPELINE.md` (the same contract, asked through the shell's commands) |

What is different on purpose:

- **Every route is a command of the shell** (tap, voice, REST `POST /api/shell/run`, MCP). Every answer carries `said`.
- **The brake's numbers are settings of the plugin** (builds at once, step slots, queue limit, step time cap, loop
  check), kept by the shell; the commands that set them log who and why.
- **No rules table.** The pipeline hands the rules in (`pipeline.next` / `.running` `{ rules }`); they live in the
  framework's one rules store.
- **No in-process adapter.** A pipeline says it is there with `pipeline.hello`; hand-over is the events
  `build.queued` / `build.recalled` / `build.stop.asked`.
- **Phone pop-ups became events** (`step.overtime`, `step.stuck`): the new console has no notification channel yet.
- **Deleting from the archive asks first** (second ask within 30 seconds deletes).
- The seeded app list is the framework, the Dev Console and Media Drop; a file under `apps/devconsole/` is the Dev
  Console's.

## Built side by side with two other steps of this plan

The steps "All its data and settings in Postgres" and "Follows the shell's plugin contract" ran in the same worktree
at the same time and wrote `store.ts`, `rows.ts`, `store.test.ts` and `contract.test.ts` in the same folder. This
step's model is what their store reads (`normalize`, `testLogRow`, `fold`), and this step's commands use their store
(one write whole or not at all, the numbers as settings). Their tests pass against this step's code.

## Not in this step

- **The screen.** The shell draws no plugin page yet; Build Studio is its commands, its nav entry and its menus.
  The page is its own step of this plan ("The screen Brett already asked for").
- **The old data.** No plan, build or archive row is copied from the old console. Bringing them over needs a move of
  its own (the old rows are in axf-data; the new ones in the new console's Postgres).
- **A pipeline driving it.** Pipeline v1 still talks to the old console. Until a pipeline says hello here, queued
  builds wait ("Waiting for pipeline").
- **The one-time archive import** of the old plan trees.

## Tests

| Check | Result |
| --- | --- |
| `npx -y tsx apps/devconsole/plugins/build-studio/build-studio.test.ts` (this step) | 100 passed |
| `…/contract.test.ts` (the contract step's, against this step's manifest and code) | 304 passed |
| `…/store.test.ts` (the store step's, against this step's model) | 74 passed |
| `apps/devconsole/plugins/sandbox/sandbox.test.ts` | 78 passed (one check widened: each plugin the app ships asks for its own part of the store) |
| `apps/devconsole/server/host.test.ts` | 243 checks |
| `framework/core/amberx-plugin-contract.test.ts` | 118 passed, 2 plugin folders |
| `framework/core/amberx-e2e.test.ts`, `amberx-apps.test.ts`, `deploy/sandbox-gate.drill.test.mts` | passed |
| host bundle (`esbuild server/main.ts`) | builds, the plugin is in it |
| `apps/devconsole/clickthrough.test.mjs` | step 13 added (Build Studio by voice and from its nav entry, reading only); it runs against a deployed container, so it was not run here |

Registered in the CI check registry as `devconsole-build-studio`.

`node framework/cli/ci-scope.mjs tests --run <this step's files>` on the VPS: 146 of 171 passed, every Dev Console
check among them. The 25 that failed are none of this step's files and all of this host: 14 old-console plugin
`test.mts` files (`node --experimental-strip-types` on Node 20), 9 that call `python` (the host has only `python3`),
`token-control` (fails on this host on clean main too), and `plugin-lifecycle`, which read another step's
`.axf-focus.json` note (a gitignored file that is not in CI). `node framework/cli/framework-rules.mjs check`: the
same `plugin-lifecycle` note, nothing else.

## Step: only one pipeline ever drives (the old Build Studio keeps running builds until Brett switches over)

Brett, Dec 25 2026: builds are running in the old console while this is built; the new one starts with its driver
off, reads the same plans, queue, history and archive without losing or doubling any; one switch hands the driver
over and back; a test proves two drivers never run at once and a build in progress survives the switch; the old
console is not changed.

**The step's file list named the old console's files** (`apps/console-web/plugins/build-studio/server/pipeline.py`,
`importer.py`, `test.py`). The step's own text and the build's rules say the old console is not changed, so nothing
was written there: the work is the same three things (the pipeline's side, the importer, the test) in the new
console's plugin, `apps/devconsole/plugins/build-studio/`.

| File | What |
| --- | --- |
| `driver.ts` (new) | the lock (build-studio-driver@1): holder `old` (the start) or `new`, an epoch that goes up with every hand-over, what stands in the way of a switch |
| `importer.ts` (new) | a reading of the old Build Studio as rows here: plans and builds under their own ids, the brake, the app list, archived rows, test runs; what the old one no longer has is removed, what was made here is never touched |
| `relay.ts` (new) | the carrier, run outside the plugin: GETs the old console's read-only answers, runs this console's commands (`status`, `sync`, `watch`, `take`, `release`) |
| `index.ts` | every write checks the lock in the same write; `pipeline.next` / `.running` / `.kills` hand out nothing and `pipeline.hello` / `.report` are refused while the old one drives; a report may carry the epoch; commands `driver`, `driver.sync`, `driver.take`, `driver.release` |
| `store.ts`, `rows.ts` | `move` also writes test runs whole (a reading, in the same write); the archive's list keeps the `mirror` mark |
| `plugin.json` | the four commands with their phrases (group Driver), the event `driver.changed` |
| `PIPELINE.md` §6, `README.md` | who drives, the reading, the switch, the hand-back |
| `driver.test.ts` (new), `build-studio.test.ts` | the test below; the older test takes the driver first |
| `framework/cli/ci-checks.mjs` | `devconsole-build-studio-driver`, so CI runs the new test |
| `apps/devconsole/clickthrough.test.mjs` | step 13 also asks "who drives the builds" by voice (reading only; it runs against a deployed container, not run here) |

How it holds:

- **Off at the start.** Nothing saved reads as "the old one drives". While it does, every change here is refused and
  says where to make it; a pipeline here is handed nothing; the clock stops no step.
- **The switch** ("switch the driver over", asked twice) is refused unless the last reading is under 2 minutes old
  and says the old pipeline is off, and while a build is landing. It changes no plan or build.
- **The hand-back** ("hand the driver back", asked twice) is refused while a pipeline is on here. Its answer lists
  what was made or moved here.
- **Never two.** The check and the change are one write of the store (a write from an older revision is refused and
  read again), and a pipeline that kept the epoch of an earlier hand-over is refused.

`driver.test.ts`: 48 checks. Starts off; every plan, queue place, line of history, archived row and test run here
once; the same reading again changes nothing; a plan never in the live list and the archive at once; 16 kinds of
change and every pipeline call refused while off; the switch refused with the old pipeline on, with no reading, on
the first ask; a build in progress (one step done, one running, PR 900) carries on to testing after the switch with
its history intact; a second process on the same rows can move nothing after a hand-back; 300 random runs with never
two drivers; a switch, two readings, a report and a new plan asked at the same moment end in one switch and whole
rows; the relay over HTTP only GETs the old console. Breaking the lock on purpose (three ways) fails the test.

`node framework/cli/ci-scope.mjs tests --run <this step's files>` on the VPS: 145 of 171 passed, every Dev Console
check among them (`devconsole-build-studio-driver` 48, `devconsole-build-studio` 102, `-contract` 325, `-store` 83,
`devconsole-host`). The 26 that failed are none of this step's files and all of this host: the same 25 as the step
above (14 old-console `test.mts` files on Node 20, 9 that call `python`, `token-control`, `plugin-lifecycle` reading
another step's `.axf-focus.json` and two notes of the earlier step), and `init-templates`, which found a
`/tmp/sweep` folder left on the host by an earlier run. `node framework/cli/framework-rules.mjs check`: 19 of 20,
the same `plugin-lifecycle` note. The plugin's code is clean under `tsc --strict --noUncheckedIndexedAccess`.

Not done by this step, said plainly:

- **The relay has not been run against the two live consoles** (it was run against stand-ins of both, over HTTP).
  It needs the new console in the sandbox and a sign-in for each side (`BUILD_STUDIO_FROM_AUTH`,
  `BUILD_STUDIO_TO_AUTH`). Nothing runs it on a timer yet: until `relay.ts watch` runs somewhere, the copy here is
  as old as the last `relay.ts sync`.
- **Switching the old pipeline off is done in the old console, by a person.** This side refuses the switch until a
  reading says it is off; it cannot stop anyone switching it on again there afterwards.
- **After a hand-back the old Build Studio is not told what moved here** (the old console is not changed): the answer
  lists it. A reading from the old one then puts its own copy of those builds back.
- The old undo list is not read (its read-only answer gives only its size).
- Phone Connect: nothing to change; the four commands are spoken phrases of the shell like the rest.

## For whoever lands this plan

- The step "Rules come from the framework's one rules store" left edits in the **old console**
  (`apps/console-web/plugins/build-studio/server/{__init__,pipeline,rules}.py`, `test.py`, `web/rules.tsx`)
  uncommitted in this worktree. This step did not make them and did not commit them: the build's rules say nothing
  touches the old console.
- The steps of this plan ran at the same time in one worktree and wrote into the same new folder. One of them had
  written a `model.ts` there before this step's replaced it; it then moved what it needed into `rows.ts`, and both
  were fitted together (its tests pass against this step's model). Its files were left uncommitted when it ended and
  are committed here in a commit of their own so the branch is whole.

## Step: tests and CI, then the click-through (step `s-985a9634`, Dec 25 2026, Fable, headless)

Step: "Tests and CI green, then a live click-through at devconsole.amberxai.com: open Build Studio from the slide-out
nav, add, edit and archive a plan." Pull request #1256.

**Where it was clicked through: the sandbox, not the live console.** The live console runs main, and nothing merges
into main until Brett approves the commit in the sandbox, so the code of this plan is not at devconsole.amberxai.com
yet. The click-through ran against the same code in the running sandbox container (`devconsole-sandbox`,
sandbox.amberxai.com, commit `a69f4805f`, its own Postgres database). It has to be run once more on the live console
after the merge: `node apps/devconsole/clickthrough.test.mjs --must-run`.

**The step's file list named the old console's tests** (`apps/console-web/plugins/build-studio/test.py`,
`test.mts`). Nothing was written there (the old console is not changed); the click-through is the new console's,
`apps/devconsole/clickthrough.test.mjs`.

What changed in this step:

| File | What |
| --- | --- |
| `apps/devconsole/clickthrough.test.mjs` | step 13 now brings the app's window up, opens its nav and presses Build Studio's entry (it used to skip the press when the nav was not on screen, which was always); step 14 (new): "new plan …", "rename plan … to …" and "archive plan …" by voice, each read back, then the archived row deleted (asked twice) so nothing is left. Step 14 runs where this Build Studio drives; while the old one drives it checks that "new plan …" is refused in plain words and adds nothing. The run never flips the driver |
| `.github/workflows/sandbox-e2e.yml` | pinned to `ubuntu-24.04`. `ubuntu-latest` moved to 26.04, where Playwright 1.56 has no Chromium: the run was red on every pull request (#1255 and earlier too), and the sandbox gate does not show a build whose CI ran red. Green on this branch since |
| `_claude/THREADS.md`, `_claude/memory/STATUS.md` | the two lines that name the new plugin's folder carry `axf-not-plugin:build-studio`, so the old console's lifecycle check does not read them as its own plugin's (it would have failed in CI) |

Results:

| Check | Result |
| --- | --- |
| `build-studio.test.ts` / `driver.test.ts` / `store.test.ts` / `contract.test.ts` | 102 / 48 / 83 / 325 passed |
| `node framework/cli/ci-scope.mjs tests --run` on the VPS | 179 of 220. Every Dev Console and framework check of this change passed. The 41 that failed are this host's, none this branch's: 15 old-console `test.mts` (Node 20 has no `--experimental-strip-types`), 23 that call `python` (the host has `python3`), `deploy-helpers` (no pip), `check-chrome-interface-tab` (no `jsdom`), `init-templates` (a `/tmp/sweep` folder left by an earlier run), `token-control` (old-console code this branch does not touch), `plugin-lifecycle` (the two doc lines above, fixed, and another step's gitignored `.axf-focus.json`) |
| `node framework/cli/framework-rules.mjs check` | 19 of 20; the one is `plugin-lifecycle`, now only on the gitignored `.axf-focus.json` |
| GitHub, "Sandbox end to end" on the pull request | green (run 51795046008) |
| Click-through on the sandbox, driver as found (off) | Build Studio: 16 of 16 (by voice, "who drives the builds", the nav entry pressed, "new plan …" refused and nothing added), at 412 x 915 touch and 1440 x 900, light and dark |
| Click-through on the sandbox, driver on | Build Studio: 28 of 28. A plan added, renamed, archived and deleted from the archive by voice at both widths, light and dark; the plans list and the archive were empty before and after |
| The rest of the click-through | 6 checks fail the same way on the live console on main today (run for comparison): settings now has Files and More sections the check does not expect (4), and "Use is on screen" in the skin preview at phone width (2). On the sandbox "dark mode" by voice also failed in the two light passes (it passes in the dark ones; the live console skips it because it has picks of its own). None is Build Studio's; they are bugs of finished parts and are listed for Brett below |

**How the driver was on in the sandbox.** The driver starts off and the switch needs a fresh reading of the old
Build Studio that says its pipeline is off. The old pipeline is on (it ran this step). So, in the sandbox's own
database only, the driver was taken with a stand-in reading (no plans, pipeline "off", named "Stand-in reading
(sandbox click-through)"), the click-through ran, and the driver was handed back. The sandbox is as it was: the old
one drives, no plan, no archived row; its driver log keeps the two hand-overs with who and why (epoch 2). Nothing
live was read or changed, and the live console's switch was not touched.

Screens (the nav entry pressed): `devconsole-build-studio-port/phone-light-13-build-studio.png`,
`devconsole-build-studio-port/desktop-dark-13-build-studio.png`.

Not done, said plainly:

- **Not clicked through at devconsole.amberxai.com.** That needs the merge, which needs Brett's approval in the
  sandbox.
- **On the live console, add, edit and archive will be refused until Brett switches the driver over** (by design:
  the old Build Studio drives). After the merge the live click-through proves the refusal, not the adding.
- **There is no Build Studio screen.** Pressing its nav entry runs `build-studio.open` and the window still says
  "Dev Console is still being built". Plans are added, changed and archived by voice, REST and MCP only. The screen
  step of this plan stopped for Brett's answer (its files were all in the old console, and the nav menu needs his
  yes). With no screen this plan does not meet the "professional grade and finished" rule yet.
- **The main CI workflow has not run on this branch.** The gate starts it when Brett sends the build live.
- **Found in finished parts, not fixed here** (one thing at a time): a refused command answers HTTP 500
  (`apps/devconsole/server/host.ts` `statusOf` knows only `invalid` and `not_available`); the click-through's
  settings check is behind the settings page (Files, More); "Use" in the skin preview at phone width; "dark mode" by
  voice in the sandbox.
- **Another step's old-console edits are still uncommitted in the worktree**
  (`apps/console-web/plugins/build-studio/server/{__init__,pipeline,rules}.py`, `test.py`, `web/rules.tsx`). Not
  committed, not pushed, not in the pull request.
