# Console control (console-control@1)

Full API and voice control of the Dev Console: every screen, tab, setting, button, function and plugin, scrolling, and
any grid row or build step pulled into focus, all by address. Build
`full-api-and-voice-control-of-the-entire-console-every-tab-screen-setting-bu`, Nov 2026. The contract is
`framework/spec/CONSOLE-CONTROL.md`.

| Part | Where |
|---|---|
| Contract, schemas | `framework/spec/CONSOLE-CONTROL.md`, `framework/schemas/console-control.json`, `framework/schemas/json/console-control-*.schema.json` |
| Rules, pure (+ fixtures) | `framework/core/engines/console-control-rules.mjs` (addresses, commands, guards), `console-control-voice.mjs` (phrase → intent) |
| Target registry (browser) | `framework/react/controlTargets.ts`, `framework/react/scrollControl.ts` |
| Static inventory | `apps/console-web/scripts/control-inventory.mjs` → `apps/console-web/src/control/inventory.json` (views, nav, tabs, settings, functions, buttons, plugins) |
| Executor (browser) | `apps/console-web/src/control/executor.ts`: runs relay commands, highlights, answers with a state snapshot; `window.axfConsoleControl(cmd)` |
| Search | `apps/console-web/src/control/search.ts` (`addLoadedSource` for loaded rows, steps, review items, chat lines) |
| Palette | `apps/console-web/src/control/SearchPalette.tsx`: Ctrl+K, `console.control.search`, `?axf-cmd=search&q=` |
| Console actions | `apps/console-web/src/actions/console-control.ts` (`console.control.open/focus/scroll/search/state/press/set/plugin`), `voice-control.ts` |
| Server | `apps/console-web/server/console_control.py` (inventory, search, plugins, voice twin), `console_control_api.py` (REST, guards, audit, rate limit) |
| MCP | `console_control_targets`, `_state`, `_do`, `_search`, `_focus`, `_scroll`, `_plugin`, `_voice`, `_place`; `console_open` / `console_show` take an address |
| CLI | `axf console do|state|targets|search|focus|scroll|plugin enable|disable|voice|place … [--json]` (`framework/cli/console-control.mjs`) |
| Checks | `framework/cli/check-console-control.mjs` (ratchet `framework/spec/console-control-baseline.json`), `server/tests/test_console_control.py`, `scripts/console-control.e2e.mjs`, `scripts/console-control-parity.mjs` |
| UI driver (by what it says) | `framework/core/engines/ui-driver.ts` (pure), `framework/react/uiDriver.ts` (DOM), REST `/driver/{verb}`, MCP `console_find` … `console_elements`, CLI `axf console find|click|type|toggle|pick|menu|elements|resolve`; see **The UI driver** below |
| Reach walker + CI ratchet | `apps/console-web/scripts/reach-walk.mjs`, `framework/cli/check-console-reach.mjs` (baseline `framework/spec/console-reach-baseline.json`), `axf console reach`, MCP `console_reach`, REST `/reach`; see **Reach check** below |

## Addresses

Outermost first, `/`-joined: `view:settings`, `view:settings/tab:settings.tabs=plugins`, `setting:axf.help.mode`,
`button:console.settings`, `function:snapshots.delete`, `plugin:<id>`, `row:<build>`, `row:<build>/step:s3`. A short
address resolves to the full one. Framework controls (TabGroup, DataGrid, SettingsRegistry, toolbars, plugins)
register themselves; a hand-drawn element carries `data-axf-target="<kind>:<id>"`. A new view, tab row, toolbar,
setting, plugin or DataGrid without an address fails `check-console-control` in CI. Since Dec 8 2026 the check also counts
hand-drawn tabs, dialogs, data rows and fields: see **Coverage gaps** at the end.

Chrome instances (build fix-banner-settings-interface-tab): every tab group, toolbar, banner, nav, menu bar and context
menu's own settings are `setting:chrome.<type>.<id>.<field>` (+ `.asset`), derived in `ChromeContext.tsx`
(`chromeSettingTargets`, through `addDerivedTargets`): set writes `axf.chrome.<type>.<id>` exactly like its Settings →
Interface tab (`reset` / '' drops a field), open = `chrome.settings:<type>:<id>:interface`. CLI
`axf console chrome get|set|reset|open <type> <id> [key] [value]`.

## REST (`/api/console-control`)

`GET /targets?under&kinds&source=auto|console|inventory` · `GET /state[?address]` · `POST /do {verb, address, value,
confirm, options, to}` · `GET|POST /search` · `POST /focus` · `POST /scroll {scroll:{dir, amount}}` ·
`POST /plugins/{id}/enable|disable {force}` · `POST /voice {text}`.

- Commands go to the open console over the console-commands relay (the Follow Amber channel). With none open the
  answer is `code: unavailable`, "no console open", with `openUrl`. Search, list and targets fall back to the
  static inventory.
- Settings and plugin toggles that need no browser run server-side (`source: server`). A plugin toggle reports
  `effects` (what loses a feature, what stops working); core plugins refuse with `reason: core`, and a plugin another
  needs refuses with `neededBy` unless `force`.
- Guards: deciding presses (approve, deny) and owner-only Claude settings are refused (`personOnly`); destructive
  presses answer `confirmation_required` until sent with `confirm`; one audit line per command; rate limit 120 reads
  and 20 writes per caller per 10 s. Each answer carries `policy.tag` (`allow` for reads and navigation, `veto` for
  writes, `confirm`, `person`), which is sent to axHub.

## Answers

Every answer is `{ $axf, ok, verb, address?, …, state }`, where `state` is the live snapshot `{screen, screenLabel,
tabs, scroll, focused, focusedRow, dialog?, targets}`. `state <address>` adds that target's own fields (`value`,
`disabled`, `can`, `onScreen`) and keeps them under `state.target`. `focus` on a screen or tab opens it.

## Voice (AmberX)

"scroll down", "go to the top", "open plugins settings", "find dark mode", "show step 3 of <build>",
"disable plugin <name>", "press <button>", "set font scale to 1.2". Words are resolved by the console search, the
command runs with the REST guards, and `say` is the line spoken back.

## Parity

REST, MCP, CLI and voice are one code path (`console_control_api.command` / `voice`): the MCP runner calls it
in-process inside the console, or over REST from a local clone; the CLI calls REST. `console-control-parity.mjs`
proves it: the same 14 commands through all four give the same answer, the same command at the console and the
same state.

## Page toolbars (Nov 17 2026, build rebuild-every-toolbar-page-specific)

A toolbar drawn from a page toolbar asset (page-toolbar@1) is `toolbar:<settings id>` (`gate.auto-lander`), its buttons
`toolbar:<settings id>/button:<id>`. `state` reads the look and every button (enabled, visible, pressed, badge, action, inMore);
`press` runs a button through the same engine the click uses; a destructive button needs `confirm`. Shortcuts on every
transport: REST `GET /api/console-control/toolbars`, `GET …/toolbars/<id>`, `POST …/toolbars/<id>/press {button}`; MCP
`console_control_toolbar`; control@1 `console.toolbars`; CLI `axf console toolbar list|get|press`; voice "press <button> on
the <x> toolbar", "what's on the <x> toolbar".

## Saved place (Nov 24 2026, build fix-refreshing-console-jumps-back)

The console keeps its place per browser tab (`apps/console-web/src/place/placeState.ts`, sessionStorage
`axf:console:place@1`): the view, the open tab of every tab row, selections and scroll offsets, all keyed by
console-control addresses, so a reload, a pull-down refresh or a pushed `console.refresh` comes back where Brett was.
`src/place/placeApi.ts` puts it on the API as one target, `panel:console-place`:

- `state` (read only) adds `saved` (what the store holds now: it follows him as he moves), `loaded` (what this page
  load found saved, i.e. where he was before the last reload; null when nothing was), `now` (what is on screen: view,
  tabs, focused row, scroll) and `restoring` (a restore still waiting for tab rows or rows to render).
- `press` puts the place back: opens the view, switches its tab rows, selects its rows, reapplies its scroll offsets,
  and answers `result: {from, view, tabs, selection, scroll}`. It puts back `loaded` when there is one, else `saved`;
  the value `loaded` or `saved` picks one. No place yet, or a view that can't open here: `unavailable`. It stops the
  moment he scrolls, taps or types. It only moves the screen, so its policy is navigation (`allow`, never a veto).
- The same restore is the action `console.place.restore` (`function:console.place.restore`: palette, menus,
  `axf console action console.place.restore`); the drivers below press the panel, which answers what was put back.

| Driver | Read | Restore |
|---|---|---|
| REST | `GET /api/console-control/place` | `POST /api/console-control/place/restore {from?, reason?, to?}` |
| MCP | `console_control_place` | `console_control_place {restore: true, source?}` |
| CLI | `axf console place [get]` | `axf console place restore [--from loaded|saved]` |
| Voice | | "put me back", "back to where I was", "take me back to where I left off", "restore my place", "where was I" → "Back where you were." |

All four send the console the same command (`state` / `press` on `panel:console-place`, built by
`console_control.place_command`); `test_place` in `server/tests/test_console_control.py` holds them to it. The phrases
are `PLACE_RESTORE_RE` in `framework/core/engines/console-control-voice.mjs` and its Python twin.

## The UI driver (ui-driver@1, Nov 30 2026, build whole-console-drivable-by-voice)

Anything visible in the console is drivable by what it says, with no address needed: the page, every banner, toolbars,
dialogs, menus, popovers and toasts. Contract: `framework/spec/CONSOLE-CONTROL.md` → *The UI driver*. Pure engine
`framework/core/engines/ui-driver.ts` (fixture `framework/spec/fixtures/ui-driver.json`), DOM half
`framework/react/uiDriver.ts`. An element with an address (`data-axf-target`, a framework control) is driven through that
address, so both ways agree.

| Verb | Does | Voice | MCP | CLI | REST |
|---|---|---|---|---|---|
| find | list matches, best first (`ref`, `can`, `drivable`) | "find <x>" | `console_find` | `axf console find "<x>" [--in dialog] [--role button]` | `POST /driver/find` |
| click | press it like a person | "press <x>", "press <x> on the <y> toolbar" | `console_click` | `axf console click "<x>" [--in …] [--nth n] [--confirm]` | `POST /driver/click` |
| type | put text in a field | "type hello in search" | `console_type` | `axf console type "<field>" "<text>" [--submit]` | `POST /driver/type` |
| toggle | switch / checkbox on, off, other way | "turn dark mode on" | `console_toggle` | `axf console toggle "<switch>" [on\|off]` | `POST /driver/toggle` |
| pick | an option of a select, radio group, tab row, menu | "pick Opus in model" | `console_pick` | `axf console pick "<select>" "<option>"` | `POST /driver/pick` |
| scroll | the pane it is in, or bring it into view | "scroll down" | `console_scroll` | `axf console scroll …` | `POST /driver/scroll` |
| open-menu | its popup or context menu | "open the menu on builds", "right-click builds" | `console_menu` | `axf console menu "<x>" [--context]` | `POST /driver/open-menu` |
| elements | what can be pressed now | "what can I press here" | `console_elements` | `axf console elements [--in …]` | `GET /driver/elements` |

Narrowing: `in` (a scope or its label: "dialog", "toolbar", "systems check"), `role`, `nth`, `target`, or a `ref` from the
last `find`. An ambiguous name answers `ambiguous` with the candidates and what tells them apart; nothing is guessed.

Limits: only what is rendered now (open the screen first; `offscreen` elements are scrolled in); an element behind a modal
dialog is out of reach; approve / deny, owner-only settings, secret and password fields are never driven (`guard`);
a destructive click answers `confirmation_required` with a token until it is sent again with `confirm`; one console must be
open (otherwise `unavailable` with `openUrl`); rate limits are console-control's.

## Reach check (Nov 30 2026, build whole-console-drivable-by-voice)

`apps/console-web/scripts/reach-walk.mjs` serves the built console with a mocked backend, opens every screen, tab, settings
sub-tab and plugin screen through the executor, then looks up every element on each by its own name through the driver's
`find` (the call voice and MCP make). Menus, banner expanders and dialogs are opened once per walk and checked the same way.
Findings: **unreachable** (the driver does not find it), **unlabeled** (nothing to say), **outranked** (its name lands on
something else first), **ambiguous** (its name lands on several), plus screens that did not open. Report:
`apps/console-web/.reach-walk/report.json` + `.md`.

`framework/cli/check-console-reach.mjs` is the CI ratchet (web job, after the theme swap): each count may not go over
`framework/spec/console-reach-baseline.json` (3% tolerance: walks are timed). Lower it after a fix with
`--write-baseline` (it refuses to raise it without `--force`).

| Driver | Last walk vs baseline | Walk now |
|---|---|---|
| CLI | `axf console reach --report apps/console-web/.reach-walk/report.json` | `axf console reach [--only <address prefix>] [--limit n]` |
| MCP | `console_reach` | `console_reach {walk: true, only?, limit?}` |
| REST | `GET /api/console-control/reach` | `POST /api/console-control/reach {only?, limit?, deep?}` |
| Voice | "check console reach", "is everything reachable by voice" | |

Fixing a finding: give an unlabeled control an `aria-label` (or a wrapping `<label>`); for a name repeated per row, put the
row in the label (`Move <step> up`, `<plugin> settings`), or `data-axf-target` when it is a real target. A full walk takes
about 15 minutes; `--only view:settings` walks one part (never compared with the baseline).

## Coverage gaps (Dec 8 2026, build watchdog-rule-support-builds, rule 20)

Every screen and UI element is voice-controllable: every view, tab, dialog, button, grid row and setting needs a
console-control address with a sayable label. `framework/cli/check-console-control.mjs` counts what has none and CI
fails when a count goes over `framework/spec/console-control-baseline.json` (totals only, lowered with `--update`, never
raised). Contract: `framework/spec/CONSOLE-CONTROL.md` → *Coverage*.

- Clean today (baseline 0): views, nav, tab rows, registry settings, plugins, toolbars, DataGrids, unspoken labels,
  exemptions without a reason.
- Open today: 337 hand-drawn buttons, 2 hand-drawn tabs, 19 hand-drawn dialogs, 43 hand-drawn data rows and 1298 fields
  outside the settings registry (1699 in all). These are still drivable by what they say through the UI driver; they
  have no address, so they are not in search, `targets`, or the static inventory.
- No exemption without a reason: `data-axf-control-exempt="<three words or more>"` on the element. None exist yet.
- The big number is `fields`. Framework `Switch`, `Checkbox`, `TextField` and `SelectField` do not register themselves
  the way `Button` does; teaching them to (`framework/react/components/Forms.tsx`, a `setting:` address from an id or
  the label slug) clears most of it in one framework change, with no plugin edit. The check will then need to read
  those four as addressed, the way it reads `Button`.
- Fix order after that: dialogs (`data-axf-target="panel:<id>"` or the framework dialog host), data rows (a `DataGrid`
  with an id, or `data-axf-target="row:<id>"`), then hand-drawn buttons (a framework `Button`, or `data-axf-target`).

Refresh this table: `node framework/cli/check-console-control.mjs --gaps`. One owner's lines:
`--where <count> --owner plugin:<folder>`.

| Owner | rawButtons | rawTabs | dialogs | rawRows | fields | total |
|---|---:|---:|---:|---:|---:|---:|
| `console` | 73 | 0 | 0 | 8 | 124 | 205 |
| `framework` | 61 | 0 | 4 | 5 | 74 | 144 |
| `lib:settings` | 2 | 0 | 0 | 1 | 29 | 32 |
| `lib:alerts` | 3 | 0 | 0 | 1 | 9 | 13 |
| `lib:mcp` | 0 | 0 | 0 | 2 | 10 | 12 |
| `lib:workspace` | 3 | 1 | 0 | 0 | 8 | 12 |
| `lib:plugintheme` | 0 | 0 | 0 | 0 | 10 | 10 |
| `lib:ashes` | 3 | 0 | 0 | 1 | 4 | 8 |
| `lib:hubsync` | 0 | 0 | 0 | 0 | 6 | 6 |
| `lib:approvals` | 4 | 0 | 1 | 0 | 0 | 5 |
| `lib:tree` | 3 | 0 | 0 | 0 | 1 | 4 |
| `lib:apiclient` | 0 | 0 | 0 | 0 | 1 | 1 |
| `lib:datagrid` | 1 | 0 | 0 | 0 | 0 | 1 |
| `lib:hubstatus` | 1 | 0 | 0 | 0 | 0 | 1 |
| `lib:toolbars` | 0 | 0 | 0 | 0 | 1 | 1 |
| `plugin:agent-manager` | 19 | 0 | 0 | 0 | 87 | 106 | <!-- axf-plugin:agent-manager -->
| `plugin:console-terminal` | 53 | 1 | 5 | 0 | 42 | 101 | <!-- axf-plugin:console-terminal -->
| `plugin:glossary-index` | 13 | 0 | 0 | 0 | 65 | 78 | <!-- axf-plugin:glossary-index -->
| `plugin:ai-assistant` | 12 | 0 | 2 | 3 | 57 | 74 | <!-- axf-plugin:ai-assistant -->
| `plugin:gate` | 0 | 0 | 1 | 2 | 65 | 68 | <!-- axf-plugin:gate -->
| `plugin:build-orchestrator` | 0 | 0 | 0 | 0 | 63 | 63 | <!-- axf-plugin:build-orchestrator -->
| `plugin:todo-manager` | 4 | 0 | 0 | 1 | 44 | 49 | <!-- axf-plugin:todo-manager -->
| `plugin:agent-voice` | 3 | 0 | 0 | 0 | 45 | 48 | <!-- axf-plugin:agent-voice -->
| `plugin:ui-review` | 9 | 0 | 2 | 1 | 32 | 44 | <!-- axf-plugin:ui-review -->
| `plugin:agent-swarm` | 3 | 0 | 0 | 2 | 33 | 38 | <!-- axf-plugin:agent-swarm -->
| `plugin:claude-handoff` | 6 | 0 | 0 | 0 | 32 | 38 | <!-- axf-plugin:claude-handoff -->
| `plugin:claude-accounts` | 0 | 0 | 0 | 0 | 36 | 36 | <!-- axf-plugin:claude-accounts -->
| `plugin:plan-studio-2` | 0 | 0 | 0 | 1 | 33 | 34 | <!-- axf-plugin:plan-studio-2 -->
| `plugin:notify-control` | 0 | 0 | 0 | 0 | 32 | 32 | <!-- axf-plugin:notify-control -->
| `plugin:voice-notes` | 1 | 0 | 0 | 0 | 31 | 32 | <!-- axf-plugin:voice-notes -->
| `plugin:build-profiles` | 1 | 0 | 0 | 0 | 30 | 31 | <!-- axf-plugin:build-profiles -->
| `plugin:chat-viewer` | 0 | 0 | 0 | 0 | 25 | 25 | <!-- axf-plugin:chat-viewer -->
| `plugin:theme-manager` | 7 | 0 | 0 | 0 | 16 | 23 | <!-- axf-plugin:theme-manager -->
| `plugin:plugin-manager` | 7 | 0 | 1 | 2 | 11 | 21 | <!-- axf-plugin:plugin-manager -->
| `plugin:activity` | 6 | 0 | 0 | 0 | 13 | 19 | <!-- axf-plugin:activity -->
| `plugin:systems-check` | 12 | 0 | 0 | 0 | 7 | 19 | <!-- axf-plugin:systems-check -->
| `plugin:axhub-approvals` | 0 | 0 | 0 | 5 | 12 | 17 | <!-- axf-plugin:axhub-approvals -->
| `plugin:ai-keys` | 1 | 0 | 0 | 0 | 15 | 16 | <!-- axf-plugin:ai-keys -->
| `plugin:token-control` | 0 | 0 | 0 | 3 | 13 | 16 | <!-- axf-plugin:token-control -->
| `plugin:codebase-changes` | 7 | 0 | 0 | 1 | 7 | 15 | <!-- axf-plugin:codebase-changes -->
| `plugin:status-styles` | 0 | 0 | 0 | 0 | 14 | 14 | <!-- axf-plugin:status-styles -->
| `plugin:axhub-users` | 0 | 0 | 0 | 0 | 12 | 12 | <!-- axf-plugin:axhub-users -->
| `plugin:builds-page` | 1 | 0 | 1 | 0 | 10 | 12 | <!-- axf-plugin:builds-page -->
| `plugin:claude-settings` | 0 | 0 | 0 | 0 | 12 | 12 | <!-- axf-plugin:claude-settings -->
| `plugin:phone-connect` | 0 | 0 | 0 | 0 | 11 | 11 | <!-- axf-plugin:phone-connect -->
| `plugin:wake-listener` | 0 | 0 | 0 | 1 | 10 | 11 | <!-- axf-plugin:wake-listener -->
| `plugin:container-access` | 1 | 0 | 0 | 0 | 9 | 10 | <!-- axf-plugin:container-access -->
| `plugin:snapshot-manager` | 2 | 0 | 0 | 0 | 8 | 10 | <!-- axf-plugin:snapshot-manager -->
| `plugin:project-switcher` | 0 | 0 | 0 | 0 | 9 | 9 | <!-- axf-plugin:project-switcher -->
| `plugin:shipped-features` | 2 | 0 | 0 | 0 | 7 | 9 | <!-- axf-plugin:shipped-features -->
| `plugin:skin-gallery` | 0 | 0 | 0 | 0 | 8 | 8 | <!-- axf-plugin:skin-gallery -->
| `plugin:approvals-banner` | 5 | 0 | 0 | 0 | 2 | 7 | <!-- axf-plugin:approvals-banner -->
| `plugin:brand-library` | 0 | 0 | 0 | 0 | 7 | 7 | <!-- axf-plugin:brand-library -->
| `plugin:claude-session` | 1 | 0 | 0 | 0 | 6 | 7 | <!-- axf-plugin:claude-session -->
| `plugin:notes-browser` | 2 | 0 | 0 | 0 | 5 | 7 | <!-- axf-plugin:notes-browser -->
| `plugin:axhub-account` | 0 | 0 | 0 | 1 | 5 | 6 | <!-- axf-plugin:axhub-account -->
| `plugin:text-threads` | 0 | 0 | 0 | 0 | 6 | 6 | <!-- axf-plugin:text-threads -->
| `plugin:amberx-listeners` | 0 | 0 | 0 | 0 | 5 | 5 | <!-- axf-plugin:amberx-listeners -->
| `plugin:crew-live` | 3 | 0 | 0 | 0 | 1 | 4 | <!-- axf-plugin:crew-live -->
| `plugin:pipeline-autofixer` | 1 | 0 | 0 | 0 | 3 | 4 | <!-- axf-plugin:pipeline-autofixer -->
| `plugin:plugin-commands` | 0 | 0 | 0 | 0 | 4 | 4 | <!-- axf-plugin:plugin-commands -->
| `plugin:agent-slots` | 0 | 0 | 0 | 0 | 3 | 3 | <!-- axf-plugin:agent-slots -->
| `plugin:axhub-handoff` | 0 | 0 | 0 | 2 | 1 | 3 | <!-- axf-plugin:axhub-handoff -->
| `plugin:console-commands` | 0 | 0 | 0 | 0 | 3 | 3 | <!-- axf-plugin:console-commands -->
| `plugin:data-store` | 0 | 0 | 0 | 0 | 3 | 3 | <!-- axf-plugin:data-store -->
| `plugin:fixer-watch` | 1 | 0 | 0 | 0 | 2 | 3 | <!-- axf-plugin:fixer-watch -->
| `plugin:maintenance` | 0 | 0 | 0 | 0 | 2 | 2 | <!-- axf-plugin:maintenance -->
| `plugin:molly-guide` | 0 | 0 | 0 | 0 | 2 | 2 | <!-- axf-plugin:molly-guide -->
| `plugin:output-recorder` | 0 | 0 | 0 | 0 | 2 | 2 | <!-- axf-plugin:output-recorder -->
| `plugin:plugin-switches` | 0 | 0 | 1 | 0 | 1 | 2 | <!-- axf-plugin:plugin-switches -->
| `plugin:claude-badge` | 0 | 0 | 1 | 0 | 0 | 1 | <!-- axf-plugin:claude-badge -->
| `plugin:github-app` | 0 | 0 | 0 | 0 | 1 | 1 | <!-- axf-plugin:github-app -->
| `plugin:host-services` | 0 | 0 | 0 | 0 | 1 | 1 | <!-- axf-plugin:host-services -->
| **all** | 337 | 2 | 19 | 43 | 1298 | 1699 |
