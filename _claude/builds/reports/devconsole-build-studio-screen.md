# Build Studio's screen on the new console (build pv1 / plan `p-4143c48d`, step `s-c4755eb1`)

Dec 26 2026, Fable, headless. Step: "Build Studio's screen on the new console: a nav menu, plans, the orchestrator
with slot badges, testing, archive and settings."

## What changed

Pressing **Build Studio** in the Dev Console no longer says the console is still being built: it shows Build
Studio's own page. Two parts:

1. **The shell draws a plugin's own page, for every plugin** (not just this one). A plugin ships no code that runs
   in a browser; it answers `<plugin id>.screen` with a **page@1** document and the console's page draws it with the
   framework's controls and the look in force.
2. **Build Studio's screen**, built on the plugin's commands: a nav bar with drop-downs (no tabs), Plans, the
   Orchestrator with the step slots as badges, Testing with the Fix Library, the Archive and Settings.

| Part | Where |
| --- | --- |
| page@1: the page of any plugin as data (blocks, actions, status animations, `pageProblems`, `pageActions`) | `framework/core/engines/page.ts`, test `page.test.ts` |
| Which plugin's page shows in an app's window (the nav entry run last, by a tap, voice or REST) | `framework/core/amberx-apps.ts` (`page`, `AppView.page`, the nav entry marked `current`), `framework/core/amberx-shell.ts` (`shell.ran`) |
| The host hands the page to the port, checked first | `apps/devconsole/server/host.ts` (`appScreens`) |
| The port draws it: nav bar with drop-downs, toolbars, status badges with a ticker, grids whose rows open, forms, dialogs | `apps/devconsole/main.mjs` (`drawPage`), `framework/ui/axf.css` (`fx-page*`, `fx-pagenav*`, `fx-statusbadge*`, `fx-pagegrid*`, `[data-fx-anim]`) |
| The assets a skin reads: the plugin page, its dialog, its badges; Build Studio's page and its seven dialogs | `framework/core/engines/console-assets.mjs` |
| Build Studio's screen and its own commands | `apps/devconsole/plugins/build-studio/screen.ts` |
| The Fix Library | `apps/devconsole/plugins/build-studio/fixes.ts`, PIPELINE.md §7 |
| Tests | `plugins/build-studio/screen.test.ts` (265 checks), `framework/core/engines/page.test.ts` (61), click-through step 16 (`apps/devconsole/clickthrough.test.mjs`) |

Nothing of the old console was edited. Its screen was read to list its features (below).

## Brett's decisions, Dec 18 2026, and where each is

| Decision | Done | Proof |
| --- | --- | --- |
| A nav menu laid out like a toolbar with drop-down submenus instead of tabs | Plans, Orchestrator, Testing, Archive, Settings; each group drops its pages down | `desktop-light-02-nav-drop-down.png`; test "it is drop-downs, not tabs" |
| The step slots as badges in one row, each saying free or scrolling what it is doing | One badge per slot; a free one says free, a busy one scrolls the step, the build, the model and how long | `desktop-dark-04-orchestrator.png`; tests "one badge each, in one row", "a busy slot scrolls" |
| With the animations for building, CI, merging and landing | Building sweeps, CI runs stripes, a fix runs them backwards in amber, merging sweeps green with a glow, a build that just landed lights up once; all stop under reduced motion and the word stays | tests "building / CI / merging / landing has its animation"; break-it "reduced motion" |
| Tapping a badge opens a dialog with all slots in a grid, the tapped row open, in focus and flashing | Yes; the keyboard lands on that row | `desktop-light-05-slots-dialog.png`, `phone-light-05-slots-dialog.png`; test + click-through 16 |
| Tapping a row shows everything about it | The build, the step, lane, model, since when, steps done, files, what the pipeline says, what it said last; Open the build, Stop this step (asked first), Let it keep going | test "a tap on a row shows everything about it" |
| The builds-at-once cap lives in settings, not on the main screen | It is a setting of the plugin (with step slots, the queue limit, the step time cap, the loop check): Settings → Build Studio settings | `desktop-light-15-settings-page.png`; test "builds at once is not on the main screen" |
| Testing has the Fix Library in it | Testing → Fix Library: add, change in place, search, remove with Undo; a fix run reads it (`pipeline.fixes`) | `desktop-light-08-fix-library.png`; tests |
| Plans made, edited, sorted, filtered, sent, recalled and archived by tap | Each one is a press on the page (and the same command by voice, REST and MCP) | `desktop-light-03-plan-open.png`; tests in "plans" |

## The old screen, feature by feature

The list is in `plugins/build-studio/README.md` ("The old screen, feature by feature") and held by `screen.test.ts`
(the block "no feature of the old screen is missing": 25 lines, all ticked).

Two things are different on purpose, and one is left out:

- **The Rules tab** is the Rules app's now (the framework's one rules store), as the port step said.
- **The brake's numbers** are changed on the settings page, not on the Orchestrator (his decision above).
- **Left out: the Customize menu** (the picker of quick settings shown inside right-click menus). Every plan and
  build menu still ends with **Settings** (Build Studio settings, Columns…, Pipeline and brake). Say so if he wants
  the picker back.

## Rule 19, line by line

| Line | How it is met | Proof |
| --- | --- | --- |
| 1. Complete | Every press on the page is a registered command; a press that cannot run now says why when it is pressed | test "every press is a registered command" in every section |
| 2. Every state | Nothing yet, nothing found, the queue full, paused, the old Build Studio driving (shown, not changed), a page that could not be put together, the shell away (the page keeps what it shows), very long text | tests "a list says what to do when it is empty", "refused in plain words"; break-it "a 300-letter word" |
| 3. Phone, laptop, very wide; light and dark; every shipped theme | Two columns and sideways-scrolling bars on a phone; a readable width in the middle at 2560; all ten preset skins checked light and dark | `phone-*.png`, `desktop-*.png`; break-it "very wide", "every skin, light and dark: ok" |
| 4. A word as well as a colour, contrast, 44 px, keyboard, voice, screen reader | Every status is a word in a chip; contrast measured at WCAG AA in ten skins; every control on a phone at least 44 px; arrow keys on the nav bar and in menus, Escape gives the keyboard back, Tab stays inside a dialog; every command has spoken phrases; roles and labels on the nav, menus, grids, dialogs | break-it pass; click-through 16 |
| 5. Fast | 150 plans: the page loads in 0.9 s and a tap opens a row in 76 ms (local); a reading that brought nothing new draws nothing, so nothing jumps | break-it "150 plans" |
| 6. Safe | Remove has Undo (plans, steps, fixes); stop a build, stop a step, take an app off, delete from the archive and the driver switch ask first; what is typed stays until the shell took it | tests; break-it "what is typed is still there" |
| 7. Words | Plain and the same everywhere (plan, build, step, queue, pending) | read through |
| 8. Settings page, help, tests, uninstall | The plugin's settings page is the shell's, from `plugin.json`; README and PIPELINE.md updated; tests above; uninstall leaves nothing | test "uninstalling the app removes the plugin, its page, its commands and every row it saved" |
| 9. A second, separate review that tries to break it | A break-it pass on the running screens (keyboard only, double presses, a 300-letter word, 150 plans, reduced motion, 2560 wide, contrast in every skin) found five things, all fixed before this report: arrow keys skipped ticked menu items; status animations kept moving under reduced motion; a status chip and a filter that is on read just under AA (4.1 to 4.4) in light skins; saying "build studio" with its settings page open left the settings on top. Compared with Linear and GitHub Actions: rows open in place instead of a drawer, and the filter bar is one line on a phone | the fixes are in `axf.css`, `main.mjs` and `amberx-apps.ts` |

## Tests

| Test | Result |
| --- | --- |
| `apps/devconsole/plugins/build-studio/screen.test.ts` (new) | 265 passed |
| `framework/core/engines/page.test.ts` (new) | 61 passed |
| `build-studio.test.ts`, `contract.test.ts`, `store.test.ts`, `driver.test.ts` | 102, 447, 89, 48 passed |
| `apps/devconsole/server/host.test.ts`, `amberx-shell.test.ts`, `amberx-apps.test.ts` | 245, 216, 64 passed |
| The other new-console tests the change reaches (sandbox and rules plugins, settings pages, e2e, the plugin contract, no disk writes, edit mode, app settings, page errors, the asset map and its rules) | all pass |
| `node framework/cli/framework-rules.mjs check` | 25 of 25 rule checks pass |
| `node framework/cli/ci-scope.mjs tests --run` (everything CI runs for this change: 320 checks) | 262 pass here. The other 58 cannot run on this build box: no `python` command (26), Node 20 has no `--experimental-strip-types` (13), `react` / `jsdom` / `esbuild` not installed in this worktree (12), pip and Docker not usable (3), a temp folder left by another run (1), one old-console test that fails the same way on an untouched checkout (`plugins/token-control/test.mjs`, below), and the asset-map list, which this build then fixed and re-ran (pass) |
| Click-through step 16 (runs on the VPS after a deploy) | its checks were run against a local copy of the console at 1440 x 900 and 412 x 915, light and dark: all pass |

## Screens

`_claude/builds/reports/devconsole-build-studio-screen/`: `<desktop|phone>-<light|dark>-NN-<name>.png` for plans, the
nav drop-down, a plan open, the orchestrator, the slots dialog, a build open, the queue, the Fix Library, the archive,
the pipeline and brake, by app, the model dialog and the test runs (dark: plans, the orchestrator, the slots dialog and a build open); plus the Queue full pop-up, the settings page, a
paused pipeline and the screen in a window that is not maximized.

## What Brett should know

- **The driver is still off on the live console.** Until he switches it over, the screen shows what the old Build
  Studio holds and every press that would change the builds says why it cannot. The Fix Library works now.
- **Phone Connect** reads the shell's commands and their phrases live, so the new commands answer by voice from the
  phone. Its own app code is outside this step's file list, so no new Phone Connect version was shipped here.
- **UI Review** was not used: it is a plugin of the old console, and this build may not write there. The sandbox is
  where he approves it.
- **A bug in a finished part, not touched here** (old console, so this build may not change it): `apps/console-web/plugins/token-control/test.mjs` fails two tests ("planner: plans add" and "pass all") on main as well as on this branch.
- **The Sandbox plugin has no page yet.** Pressing its nav entry now says so by its own name and points at the menu.
