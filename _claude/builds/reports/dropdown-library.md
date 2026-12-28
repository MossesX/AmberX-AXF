# Drop-down library (dropdown@1), Dec 27 2026

Brett, Dec 26 2026 (voice): "let's make a library for the drop downs", for every future web app as well as Android.
Build pv1, plan `p-39a5bba4`, Opus, headless. Branch `claude/pv1-p-39a5bba4`. Rules version d27-e5782169 (the
framework's shipped defaults).

## What landed

One library, two halves, one contract (`framework/spec/DROPDOWN.md`) and one set of shared cases
(`framework/spec/fixtures/dropdown.json`, written from the web rules by `framework/spec/gen-dropdown-fixture.mjs`).

| Part | Where |
| --- | --- |
| Web rules + DOM controller (plain JavaScript, no imports) | `framework/core/dropdown.mjs` (+ `dropdown.d.mts`) |
| React | `framework/react/components/Dropdown.tsx`: `Dropdown`, `Select` (a native `<select>`'s inputs, so a select moves over by its tag) |
| Under the components that exist | none since the CI fix (step 4): `SelectField` (`Forms.tsx`), the settings library's fields (`libs/settings/index.tsx`, `skinwhere.tsx`), `libs/mcp`, `libs/alerts`, `libs/workspace` and `react/windows/WindowHost.tsx` are shown only by the old console, so they stay as on main (rule 24) and are on the rule's gaps list |
| Library entry and its settings (Settings → Plugins → Drop-downs: search box from N choices, phone sheet on/off) | `framework/libs/dropdown/` (library.json lists the settings with key, name, kind, default, level) |
| Look | `fx-pick*` in `framework/ui/axf.css`, `--fx-*` tokens only (the old menu class `.fx-dropdown` is untouched) |
| AmberX desktop (new console) | served as `/dropdown.mjs` (host route, access table, image copy); `desk/pick.mjs` makes every desktop drop-down; all 5 desktop `<select>`s moved over (settings select, page toolbar select, page form select, skin preview specimen, rules compare); Back closes an open list first |
| Android rules | `axf-kernel` `ai.amberx.axf.kernel.dropdown.DropdownRules` + `DropdownConformanceTest` (replays the same fixture) |
| Android Compose | `axf-ui` `AxfDropdown`, `AxfDropdownMany`, `AxfDropdownHost` (the layer; `AxfRoot` puts one around every app), `AxfQuestion` / `AxfMessage`; `AxfSelectField` opens `AxfDropdown` instead of Compose's `DropdownMenu` (a window of its own, which fails in an overlay) |
| Android View (overlay windows) | `axf-ui` `AxfDropdownView` |
| Demo | web: `framework/libs/dropdown/demo/` walked by `framework/spec/dropdown-demo.mts`; Android: `ai.amberx.axf.ui.studio.DropdownDemo` |
| Templates | `react-ts` and `next-ts` install `dropdownLibrary`; `android-compose` gets the layer through `AxfRoot` |
| CI | `framework/cli/ci-checks.d/dropdown.json` → `node framework/spec/check-dropdown.mjs` (189 checks) |

What it does: single choice, many choices, search in long lists, groups, icons, hints, disabled choices, a None choice,
loading and empty states, an invalid field; the list is drawn inside the page or window it is in (web: the page's body
layer, placed from the visual viewport, so a scrolling box, the edge or the keyboard never cuts it off; Compose: the
host layer, or in place), and on a phone a long list opens as a sheet above the keyboard. Keyboard (arrows, Home/End,
PageUp/Down, Enter/Space, Escape, Tab, type-to-find), Back, a tap outside, screen readers (combobox / listbox / option,
expanded, selected, disabled, position), voice (`dropdownAt(address).say("…")`, React `target` = a console-control@1
target; on the desktop each drop-down carries the command a pick runs), light and dark. The yes-or-no question and the
message box (`askYesNo`, `tellMessage`; Compose `AxfQuestion`, `AxfMessage`) and the time and date pickers (`kind:
'time' | 'date'`) follow the same contract.

## Shots (demo page, starter skin)

| Phone | Computer |
| --- | --- |
| ![](dropdown-library/shots/phone-light-page.png) | ![](dropdown-library/shots/computer-light-one-open.png) |
| ![](dropdown-library/shots/phone-dark-groups-open.png) | ![](dropdown-library/shots/computer-light-groups-open.png) |
| ![](dropdown-library/shots/phone-dark-search-open.png) (long list = sheet, search) | ![](dropdown-library/shots/computer-light-scrollbox-open.png) (inside a scrolling box: flips above, not cut off) |
| ![](dropdown-library/shots/phone-light-many-open.png) (many choices, sheet with Done) | ![](dropdown-library/shots/computer-dark-many-open.png) |
| ![](dropdown-library/shots/phone-light-question.png) (yes-or-no question, safe answer focused) | ![](dropdown-library/shots/computer-dark-date-open.png) (date picker) |

## Tests

- `node framework/spec/check-dropdown.mjs`: 189 checks (fixture replay, no imports in the rules file, no `<select>` in
  SelectField / settings fields / the desktop's parts, no `DropdownMenu` in the Android field).
- `npx -y tsx framework/spec/dropdown-demo.mts`: 110 browser checks in Chromium, phone (390×844, touch) and computer
  (1280×860), light and dark: open/close, attributes, keyboard pick, Escape, tap outside, groups and disabled choice,
  sheet on phone vs list on computer, search and no-match, many choices, loading, empty, turned off, invalid, a list
  inside a scrolling box goes past the box's edge and stays whole on screen, time list, date pick, voice by address
  (and an unclear phrase answers an error), question (Escape = no) and message box, 44 px field on a phone, no page
  errors.
- `npx -y tsx apps/devconsole/server/host.test.ts`: 271 checks (incl. new: `/dropdown.mjs` is the framework's file, the
  image carries it, the desktop draws no `<select>` of its own); `node apps/devconsole/page-errors.test.mjs`: 38.
- Framework type check (`tsc -p framework/libs/tsconfig.json`): clean.
- Kotlin: `DropdownConformanceTest` (kernel) replays the fixture; no JDK on this host, so GitHub Actions compiles and runs
  it (`android.yml`).
- `ci-scope tests --run` and `framework-rules check`: see the results section below.

### CI's test list for this change (ci-scope, 344 tests)

The first full run: 293 of 344 passed. Each of the 51 red ones was run again, here and on main (69f9c90a1) side by
side, in pieces in the foreground:

| What | Count | Result |
| --- | --- | --- |
| Plugin `test.mts` files: host Node is 20, they need Node 22 (`--experimental-strip-types`) | 14 | all pass on Node 22, here and on main |
| Hub plugin `test.py` (need the console's node packages, esbuild) | 5 | all pass once the packages are linked, here and on main |
| Python tests and workflow plugin steps that need pip packages (the host's pip is locked, PEP 668) | 26 | 25 pass in a private venv; `console-server-test-wall-users` fails the same on main ("the page itself") |
| `init-templates` (`/tmp/sweep` held by another run; pip) | 1 | passes in a private folder with a venv: every template made, next-ts and web-fastapi-wall built, server self-test 29 |
| `axf-data-service`, `axf-data-postgres`, `deploy-helpers` (pip / Docker Postgres) | 3 | machine only; nothing this change touches |
| `step:token-control:161` (reads the hub's live build-studio grants) | 1 | same failures on main |
| `check-chrome-interface-tab` | 1 | **real, fixed**: it drove a native `<select>`, and the tab-row asset pick is now the framework drop-down. The check now opens the drop-down and taps another asset (giving the field the box a browser would, since jsdom lays nothing out and a list whose field can't be seen closes): 296 passed, 0 failed |

`node framework/cli/framework-rules.mjs check`: 25 rule checks passed for 62 changed files.

## The old console (apps/console-web): nothing touched, nothing changed

Rule 24 (Brett, Dec 27 2026: "We're working only on the new consoles. We're not fucking with anything in the old
console."). No file of the old console changed (`git diff --stat origin/main -- apps/console-web` is empty), and the
framework's React pieces only it shows are as on main too: `SelectField`, the settings library's fields and
confirm-on switch, `libs/mcp`, `libs/alerts`, `libs/workspace`, `HubSkinLock.tsx`, `WindowHost.tsx`. CI re-bakes the
framework into it, so it looks and acts exactly as before. The new desktop (apps/devconsole) draws no React; new apps
get `Dropdown` / `Select` from `framework/react` and `lib-dropdown` (both templates ship it).

Proof (step 4): a scratch copy with the framework re-baked as CI does passes `tsc --noEmit`, `vite build` and
`scripts/theme-swap.mjs` ("every colour, transparency and size follows the active themes and scale assets").

## Known gaps / notes

- Android is compiled only by CI here (no JDK on the box); the Compose and View halves were written without a compiler.
- The Library Manager is not built on AmberX yet: the library's settings are listed in its `library.json` and shown under
  Settings → Plugins → Drop-downs in React apps; its panel joins the Library Manager when that exists (placeholder
  `axf.dropdown.library-manager`).
- Lists draw every row (fine for hundreds; windowed drawing for many thousands is a placeholder, `axf.dropdown.virtual`).
- The desktop's drop-downs were checked by the host tests and the shared demo walk, not by a click-through on a running
  devconsole container (that needs the sandbox; rule 23's approval round shows it running).
- `apps/demo` and other apps with an older baked framework get it on their next re-bake.
- Rules version: d27-e5782169 (the framework's shipped defaults).
