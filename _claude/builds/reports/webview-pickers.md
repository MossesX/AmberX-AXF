# Drop-down menus open and work in the overlay (webpick@1), Dec 27 2026

Brett, Dec 26 2026 (voice): "none of the drop-down menus work, just like the other thing". Build pv1, plan
`p-39a5bba4` (second step, after the drop-down library), Opus, headless. Branch `claude/pv1-p-39a5bba4`. Rules version
d27-e5782169 (the framework's shipped defaults).

## The cause

Both apps' overlay WebViews have no activity behind them: Phone Connect's bubble panel and pop-up cards
(`ConsoleOverlay.webView`, application context, overlay windows) and the console app's floating full screen
(`WebHost`, whose context wrapper points at the overlay service while the overlay shows the pages). Android's WebView
opens a page's `<select>` list, its date / time pickers and a `<datalist>`'s suggestions as dialogs or popups of its
own, which need an activity, so in those windows a tap did nothing. Same root as the page questions (`JsDialogs`).

**Not watched on a phone:** this host has no device or emulator, so the failure was read from the code and Chromium's
behaviour, not reproduced on Brett's S26. What fails, and now opens:

| Where | Before | Now |
| --- | --- | --- |
| Phone Connect bubble panel: every `<select>`, date / time / datetime-local / month / week field, datalist | nothing | the framework's drop-down in the page |
| Phone Connect pop-up cards: the same | nothing | the same |
| Console app floating full screen (desktop or old console): the same | nothing (the desktop's own dropdown@1 lists already worked) | the same; Back closes an open list first |
| Menus a page draws itself | worked | still work (walked) |
| Console app's ordinary screen (activity) | the phone's own list | unchanged: the stand-in is off |

## What changed

| Part | Where |
| --- | --- |
| The stand-in, built on dropdown@1 (one copy) | `framework/core/webpick.mjs` |
| The script both apps inject (dropdown.mjs + webpick.mjs + the fx-pick CSS, one classic script) | `framework/android/webpick/assets/axf-webpick.js`, made by `framework/cli/webpick-bundle.mjs` |
| Shared Android glue (plain Java, both apps compile the same files) | `framework/android/webpick/java/ai/amberx/axf/webpick/{WebPick,WebPickRules}.java`, test `framework/android/webpick/test/.../WebPickRulesTest.java` |
| Phone Connect (new CI build; version name stays 0.4.1, see below) | `build.gradle.kts` takes the shared folder; `OverlayWebPanel` + `PopupOverlay` inject it in `onPageFinished` (no typing in those windows); folding the panel closes an open list |
| Console app 0.4.1 | `build.gradle` takes the shared folder; `WebHost` injects it in every tab and switches it on `attach`/`detach` (activity = off, overlay = on); `Leave.back` asks it first |
| Drop-down library | `dropdown.mjs`: `onClose` option; a long list now opens scrolled to the current choice (it opened at the top); library entry lists the WebView half |
| Contract | `framework/spec/WEBPICK.md` |
| CI | `framework/cli/ci-checks.d/webpick.json`: `check-webpick.mjs` + `webpick-walk.mts` |

How it behaves: drawn in the page in the page's `--fx-*` theme, over everything; under or over the control, never cut
off, a sheet on a phone for long lists, scrolls, opens on the current choice, current choice marked, groups headed,
disabled shown and never picked, 44 px rows on touch; closed by a pick, a tap outside, a second tap on the control,
Escape or Back; the page gets `input` then `change` exactly once, through the value setter frameworks listen behind;
focus back on the control. Older pages without the drop-down's stylesheet get the bundle's copy through the CSSOM,
which a strict CSP does not drop.

## Pictures (the walk page, starter skin; the WebView's own picker would show nothing here)

| Phone | Computer |
| --- | --- |
| ![](webview-pickers/shots/phone-dark-fruit-open-old.png) select with a group and a disabled choice (older page, strict CSP) | ![](webview-pickers/shots/computer-light-fruit-open.png) |
| ![](webview-pickers/shots/phone-light-long-open.png) long list: sheet, search, opened on the current choice | ![](webview-pickers/shots/computer-dark-date-open-old.png) date field (older page) |
| ![](webview-pickers/shots/phone-light-date-open.png) date field | |
| ![](webview-pickers/shots/phone-dark-datalist-open.png) datalist suggestions, the field keeps the keyboard | |

## Tests

- `node framework/spec/check-webpick.mjs`: 84 checks (rules, bundle current and installs once as a plain script, both
  apps take the one copy and wire it).
- `npx -y tsx framework/spec/webpick-walk.mts`: 304 checks in Chromium, phone (touch) and computer, light and dark,
  current page and an older page under a strict CSP: off = nothing taken (ordinary screen); on = every control above,
  events, focus, Back, tap outside, second tap, Enter / Escape, disabled choice, search, no search without typing, the
  page's own menu, switching off.
- `node framework/spec/check-dropdown.mjs`: 189 (unchanged count, still green after the `onClose` / scroll change).
- `WebPickRulesTest` (JUnit): runs in both apps' `testDebugUnitTest` in CI (no JDK on this host, so CI compiles it and
  the Java/Kotlin edits).
- `node framework/cli/framework-rules.mjs check`: 25 rule checks passed.
- `node framework/cli/ci-scope.mjs tests --run` (CI's list for this change, 345): 299 passed. The 46 red ones:

| What | Count | Result |
| --- | --- | --- |
| Old-console plugin `test.mts` files: this host's Node is 20, they need 22 (`--experimental-strip-types`) | 14 | machine only, same as on main; nothing they test changed |
| Python tests and workflow plugin steps that need pip packages (the host's pip is locked, PEP 668), `deploy-helpers`, `axf-data-service`, `axf-data-postgres` (Docker) | 29 | machine only, same as on main |
| `step:token-control:161` (reads the hub's live grants) | 1 | same as on main |
| `init-templates` (`/tmp/sweep` held by another run) | 1 | run in a private folder: all four templates made (react-ts bakes `core/webpick.mjs`), next-ts and web-fastapi-wall built, every boilerplate made, android-compose valid (608 assets) |
| `plugin:phone-connect:test.py` (old console) | 1 | **real, fixed:** it pins Phone Connect's version name and my first cut bumped it to 0.4.2; put back to 0.4.1 (above), now 594 passed |

## Known gaps

- Not seen on Brett's phone yet: needs the CI APKs installed (console app 0.4.1, Phone Connect's next CI build).
- Phone Connect's version name stays 0.4.1: the old console's phone-connect service pins the name
  (`apps/console-web/plugins/phone-connect/server/service.py` `APP_VERSION`, checked by its `test_server.py`), and rule 24
  keeps this build out of the old console. Every CI build still installs over the last (the build number is the run
  number). Bumping the name needs the old console's pin moved, or the pin moved to the new console.
- Phone Connect's overlay windows take no keys, so Back cannot close a list there (a tap outside or folding does), and
  long lists have no search box there.
- Datalist: if a phone's WebView does show its own suggestion popup in an overlay window, both could show; Chromium
  needs an activity for it, so it should not.
