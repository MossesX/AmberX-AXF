# Framework rule: every app draws its own drop-downs and pop-ups

Build pv1 / plan `p-39a5bba4`, step 3 (Opus, headless), branch `claude/pv1-p-39a5bba4`. Rules version d27-e5782169 (the framework's shipped defaults).

Brett, Dec 26 2026 (voice): "we're gonna make a rule on that, to make sure that any future builds will do this", and
"all Android apps should always draw their own drop downs."

## What changed

- **The rule** `own-dropdowns-and-popups` is in `framework/schemas/framework-rules.json`, on, applies to screens, apps
  and plugins. It sits in `rules` (the list `framework-rules.mjs check` and the write hook enforce) and is number 28 in
  the store's order, so every brief numbers it 28. Its text carries what it says, why, and how to fix it with a good and
  a bad example (briefs print only title and text); the same parts are also in its `why`, `fix`, `good`, `bad` fields.
  Brett's live rules store gets it the way every shipped rule arrives: `seed()` adds a shipped row it does not hold and
  leaves every row he changed as he left it.
- **The check** `rule-own-pickers` (`framework/core/rules-checks.mjs`, CI entry `framework/cli/ci-checks.d/rule-own-pickers.json`)
  reads web code and pages and Android code and layouts and names the file and line of each:
  - web: `<select>`, `<datalist>` (tags or `createElement`), native date / time / datetime-local / month / week inputs,
    `alert()`, `confirm()`, `prompt()` (a local function of that name, a method, `rt.confirm(…)` or `javascript:alert(…)`
    in a string are not the browser's);
  - Android: Spinner (code and layout XML), PopupMenu, ListPopupWindow, PopupWindow, AlertDialog (View, AppCompat,
    Material builder, Compose), DatePickerDialog / MaterialDatePicker, TimePickerDialog / MaterialTimePicker, Compose
    DropdownMenu / ExposedDropdownMenuBox, Compose `Dialog` and `Popup` (androidx.compose.ui.window), and other dialogs in
    a window of their own (android.app.Dialog, DialogFragment, BottomSheetDialog, ModalBottomSheet). Matched by where the
    file imports them from (or the full name), so our own `Spinner()` busy circle or a TalkBack class name in a string
    does not count. Permission questions, the file picker, the installer, the keyboard and the share sheet are never
    matched.
  - each finding says what to use instead, with a good and a bad line; a line that must keep a native one says why with
    `axf-own-pickers: allowed (<reason>)`, a test page `axf-own-pickers: allowed file (<reason>)` in its first lines.
  - follows the rule's state (On stops, Watch reports, Off does not run), like the other rule checks.
- **Shrink-only list:** what breaks the rule today is in `framework/schemas/rules-check-gaps.json` under
  `rule-own-pickers` (298 findings in 112 files). A new one, or one more in a listed file, fails; a fixed one fails until
  the list is lowered (`node framework/core/rules-checks.mjs gaps --shrink`). The list guard now lets a new check bring
  its first list (a check main has never named), and an emptied list keeps its key, so it can never be filled again.
- **Both sides have the piece to use.** Web: `Select` / `Dropdown`, `askYesNo`, `tellMessage`. Android:
  `AxfDropdown`, `AxfSelectField`, `AxfQuestion`, `AxfMessage`, `AxfDropdownView` were there; **new: `AxfQuestionView`**
  (a plain View yes-or-no question and message box for overlay windows, the twin of `AxfQuestion`, same
  `DropdownRules.questionButtons`, theme tokens only, Back / Escape / a tap beside it answer what the rules say).
- **Fixed in the framework because they broke the rule:** the framework's Android dialog host (`AxfDialogHost`) opened
  Compose's `Dialog` (a window of its own); it now draws in AxfRoot's layer with Back closing it. The web hub-skin
  override (`HubSkinLock.tsx`) and the settings library's confirm-on switch still call `confirm()`: only the old
  console shows them, so they stay as on main (rule 24) and are on the gaps list with the reason "old console, not
  worked on".
- `plugin-lifecycle` counts `rules-check-gaps.json` as a ratchet baseline (like the chrome and JSON-writes baselines):
  a plugin path on it only lowers a count.

## What breaks it today, per app (the list)

| Where | Web | Android | Total |
| --- | ---: | ---: | ---: |
| apps/console-web (old console, not changed: rule 24) | 144 | 0 | 144 |
| apps/walkthrough-studio | 25 | 0 | 25 |
| apps/text-threads | 23 | 0 | 23 |
| apps/xgallery-mockup | 23 | 0 | 23 |
| apps/axhub-web | 22 | 0 | 22 |
| apps/molly | 22 | 0 | 22 |
| apps/xgallery | 21 | 0 | 21 |
| apps/expenses | 5 | 0 | 5 |
| framework/android | 0 | 5 | 5 |
| apps/console-droid | 0 | 4 | 4 |
| apps/demo | 4 | 0 | 4 |
| **All** | **289** | **9** | **298** |

By kind: select 228, confirm 37, native date/time 17, alert-dialog 4, prompt 4, compose-popup 4, datalist 3, dialog 1.
Most web ones are in apps' baked framework copies (`src/axf/`) older than the drop-down library: a re-bake clears them.
The new console (`apps/devconsole`) and Phone Connect have none.

Left on the list, not fixed here (Android work is on hold; fixing the apps is not part of this step):
`framework/android` Compose `Popup` in Banner, Chrome, Menus (the context menu), Search, and `ModalBottomSheet` in
AppShell; `apps/console-droid` AlertDialogs in JsDialogs, Opens, Perms (Perms explains a permission before Android's own
question).

## How it was tested

- `node framework/core/rules-checks.test.mjs`: 135 passed. One example of every forbidden piece (web file, HTML page,
  Kotlin, Java, layout XML) fails on its own line; the framework's pieces, the permission question, file picker,
  installer, keyboard, share sheet, comments, tests, a local `confirm`, a method named `alert`, `javascript:alert(1)`
  pass; a marker without a reason lets nothing through; Off / Watch / On; the checkout itself passes.
- `node framework/spec/check-framework-rules.mjs` (47), `node framework/cli/framework-rules.mjs validate` (9 rules),
  `node framework/cli/framework-rules.mjs check` (every rule check for this change), rules-store and the new console's
  Rules plugin tests (28 framework rules now), `node framework/cli/ci-scope.mjs tests --run` (results below).
- Kotlin (`AxfQuestionView`, `AxfDialogHost`) is compiled by CI only (no JDK / Android SDK on the box).

### ci-scope results on the box

`node framework/cli/ci-scope.mjs tests --run`: 300 of 346 passed on the first run. The one real failure was the new
console's pipeline host test pinning 27 rules (`apps/devconsole/plugins/pipeline/test.py`); it now pins 28 and
`amberx-db-walls` passes in full (pipeline host 215 / 0, db-walls, no-disk-writes, e2e). The other 45 are this
machine only: `python` is not on the path (only `python3`), Node 20 has no `--experimental-strip-types`, pip is
locked (PEP 668), no docker, and another session's leftover `/tmp/sweep` stops `init-templates`. `token-control`
(old console) fails the same way on the commit before this step. Rerun green after the changes: rules-checks.test
135, check-framework-rules 47, rules-store 101, rules plugin 240, rules-brief 103, rules-book 74, check-dropdown 189,
check-theme, plugin-lifecycle, framework-rules check.

## Step 4: the three CI failures of PR #1282 (run 52187714853), fixed in one go

Rules version d27-e5782169 (the framework's shipped defaults).

1. **Build engine sweep:** `check-app-rules` had no app probe for `own-dropdowns-and-popups`. Kept from the first fix
   (`framework/cli/build-engine.mjs`, `framework/spec/check-app-rules.mjs`); passes.
2. **Gradle:** wrong Kotlin imports in `AxfDropdown.kt`, `AxfQuestion.kt`, `DropdownDemo.kt`. Kept from the first fix.
   Every new or changed Kotlin and Java file was read again against what it uses (`AxfButton` is in
   `ai.amberx.axf.ui.components` (Dispatch.kt), `Axf` / `AxfTheme` in `ui.theme`, `AxfSpacing.x(Int|Double)`, every
   `theme.colors` / `spacing` / `shapes` / `typography` member exists, `activity-compose` is an axf-ui dependency,
   webpick's source sets resolve from both apps). Nothing else found; CI is still the first compiler.
3. **Old console theme-swap:** the first fix changed `apps/console-web/scripts/theme-swap.mjs`. That is undone:
   `apps/console-web` is exactly as on main, and so are the framework's React pieces only the old console shows
   (`libs/settings` index + skinwhere, `libs/alerts`, `libs/mcp`, `libs/workspace`, `react/components/Forms.tsx`,
   `HubSkinLock.tsx`, `react/windows/WindowHost.tsx`, `spec/check-chrome-interface-tab.mts`). The new desktop draws no
   React, so none of them is the new console's. Their 21 findings are on the gaps list with the reason "old console,
   not worked on" (319 in all); anything new still fails. `check-dropdown` no longer asks for `SelectField` to draw the
   drop-down; the fix hints and the rule's words name `Select` / `Dropdown` only.

Found on the way and fixed: the webpick walk failed one run in two on the computer pass. The drop-down placed itself
again on every scroll in capture mode, its own list's scroll included; placing clears `max-height` to measure, which
can reset the list's scroll under the pointer, so a click (or Playwright's scroll-into-view) missed its option. Scrolls
from inside the panel are skipped now (`dropdown.mjs`, and the datalist box in `webpick.mjs`; bundle remade). Walk:
4 clean runs in 4 after, 1 in 3 before.

Proof on the box, on the final commit: `git diff --stat origin/main -- apps/console-web` empty; `rule-new-console-only`
and `rule-own-pickers` kept; `rules-checks.test` 135; `check-app-rules`; theme-swap on the old console built as CI builds
it (re-bake, ci-example plugin, `tsc --noEmit`, `vite build`) passes; `check-dropdown` 187, `check-webpick` 84,
`webpick-walk` 304, dropdown demo 110; X Gallery re-baked as CI does: `npm run typecheck` and `build` pass; the full
`init-templates` sweep (react-ts, next-ts build, web-fastapi-wall, android-compose, boilerplates) passes in its own
folder; `framework-rules check` 27 rule checks passed for 100 changed files. `ci-scope tests --run`: 679 passed, 53
did not run here: 26 need `python` (all 26 pass under `python3`), 14 need Node 22 (all 14 pass under Node 22,
the old console's Phone Connect test among them: 189), 7 need `jsdom` / `react` at the repo root (all 7 pass with
`framework/` installed: check-windows 387, check-chrome-interface-tab 296, ...), `init-templates` hit another
session's `/tmp/sweep` (passes in its own folder), webpick (the flake above, fixed), and machine-only: pip is locked
(axf-data-service, deploy-helpers), no Docker (axf-data-postgres). `token-control` (old console) fails the same two
cases on a clean checkout of main.
