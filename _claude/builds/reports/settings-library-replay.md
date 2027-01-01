# Settings interface library, the one-long-page layout and the Replay interface

Build p-e33c2e88, step s-679d5717. Jan 1 2027. Rules version d28-b55a7c63 (the framework's shipped defaults).

## What is there now

- **The library**: `framework/libs/settings/library.json` (`ai.amberx.axf.settings`, library@1, with every field the
  skins library is listed with). It lists the settings interfaces it offers (`interfaces`), the layouts the validator
  knows (`layouts`) and its parts. It has no settings of its own and says why (`settingsNone`); plan p-d7ffb158 makes
  libraries able to list them.
- **The new layout, the long page** (settings-long-page@1), in `framework/core/engines/settings-iface-rules.mjs`
  (+ `.d.mts`): one long page, a search bar on top, every section a collapsible container. All of what it does is
  there as data in, data out: `longPageIndex` (who owns each setting, what is a hook, which sections are linked),
  the moves (`longPageOpenTab`, `longPageToggle`, `longPageHook`, `longPageSelect`, `longPageCloseTab`,
  `longPageSearch`, `longPageSub`) and `longPageView` (what a port draws).
- **The validator**: `ifacePageErrors` knows the three layouts of the asset type and the long page, and refuses any
  other layout, any look nobody draws, a long page with a level bar or without its search bar, and any extra field
  on the page (a "Where it opens" included). `check-settings-iface.mjs` runs it over every settings asset in the repo.
- **The drawing**: `LongPageSettings` in `framework/libs/settings/iface.tsx`. It only draws `longPageView` and sends
  every press to one of the moves. How it looks is one entry of `LONG_PAGE_LOOKS` per style (pills: tab-group asset
  `pills` for the tabs on top, `segmented` for the one bar of sub tabs inside a section). A later look is one more
  entry and one more name in `LONG_PAGE_STYLES`; nothing of the behaviour changes. Its CSS is layout and the skin's
  tokens only.
- **The page**: `SettingsView` in `framework/libs/settings/index.tsx` draws the long page when the active settings
  asset asks for it, and the tabs or the list exactly as before for every other asset (the old code is now
  `ClassicSettingsView`, unchanged). An app supplies nothing new: its tabs are the sections, its sub-tabs the sub
  tabs, its groups' settings the rows, its panels come under them.
- **Replay**: `framework/assets/settings/replay.json`, tagged `amberx-only` so it is not baked into the older apps.
- **The registration**: `framework/core/amberx-settings.ts` re-exports `SETTINGS_INTERFACES` / `settingsInterface`,
  adds `settingsInterfaceOf` (an app names its interface in its manifest, `settingsInterface`), puts `interface` on
  the app's settings screen when it names one, and `longPageSections` hands the screen's sections to the long page.
- **Commands** (voice, REST, MCP, CLI): `settings.long.open`, `.toggle`, `.hook`, `.show`, `.close`, `.sub`,
  `.search`; every button is also a framework control with its own address.

## Three things that are not as the step's text said

1. **The asset id is `replay`, not `agent-x`.** The asset validator refuses a file whose name is not its id
   (`File name should be "agent-x.json"`), and the step lists the file as `replay.json`. The file name was kept; the
   mock-up's name is an alias: `settingsInterface('agent-x')` gives Replay, and an app may name either.
2. **The long page is `data.page.layout`, not `data.layout`.** The three layouts are an enum in
   `framework/schemas/asset-types.json`, which is not one of this step's files (changing it also changes the
   generated schema, the engine `settingsui.ts` and fixtures). So a long page keeps `data.layout: "list"` (what a
   page that does not know the long page draws) and says `data.page = { layout: "long-page", style: "pills" }`.
   The validator refuses `long-page` in `data.layout` with a line that says where it goes.
3. **The mock-up could not be opened** from this headless run (the claude.ai artifact needs a permission this run
   does not have). The look was built from the step's words: tabs are pills on top, sub tabs are one bar inside the
   section. It needs Brett's eye against the Agent X (pills) artboard.

## Not in this step

- The new desktop (`apps/devconsole`) does not draw the long page yet: its page code is not one of this step's
  files. The shell side is ready for it (`interface` on the screen, `longPageSections`, the rules). The Desktop
  interface is the next step.
- The devconsole image copies only `framework/libs/skins`, so `amberx-settings.ts` takes the interface list from
  the rules file, not from the library's folder; the check holds the two lists together.
- Kotlin twin: deferred (Android on hold). `framework/spec/PORTING.md` is not one of this step's files; the line is
  in the step's notes.
- No app uses Replay yet, so no shipped screen changes.

## How it was tested

`node framework/spec/check-settings-iface.mjs`: 146 checks (30 before). In CI already (`check-settings-iface`, always on).

| Asked | Shown by |
| --- | --- |
| The validator knows the new layout and refuses any other | `ifacePageErrors` / `ifaceLayoutOf` over the four known, seven bad layouts, a bad look, a bad field; every settings asset in the repo |
| One long page with search | every section on the page in the app's order; search finds a setting on a sub tab and in a folded section, by name or words; no match says so; clearing puts the page back |
| A title opens the section as a tab of the same window, expanded and in focus | `longPageOpenTab`: one tab per section, expanded even when folded, focus on it; a second click goes to the same tab |
| The arrow only opens or closes in place | `longPageToggle`: only that section's open flag moves; no tab, no focus, with or without tabs open |
| A setting owned by another section is a hook, never edited in place | every setting is a `setting` row in exactly one section; the drawing never calls the control for a hook |
| The hook opens the owning section's tab with that setting in focus | `longPageHook`: the owner's tab, the sub tab that holds it, focus on the key |
| The tab header shows which tabs are linked | `view.header.linked`, both ways, with which are open |
| No level bar, no Where it opens | nothing in the view, the state, the asset, the drawing code or the page |
| The library lists what it offers | library.json ≡ the registered list ≡ the asset files ≡ a look that is drawn |
| The shell | an app that names Replay gets `interface` on its screen; one that names none keeps the default page |

A walk in a real browser (Chromium, the built page, a stand-in app with four sections, sub tabs and a setting listed
twice) at 1280 and 390 wide, light and dark: 24 checks each, all pass, no page errors, nothing spills sideways. It
covered the same list by mouse, by keyboard and by command (`settings.long.*`). The harness is not in the repo.

Also run: `axf validate --framework` (671 assets), `shared-assets check --all`, `check-theme`, `check-controls`,
`check-chrome-assets`, `check-toolbars`, `check-console-control`, `amberx-settings.test.ts` (97), a type check of the
old console re-baked with this framework (no error in any file of this step).

`node framework/cli/ci-scope.mjs tests --run` (everything, since shared framework files changed): 299 of 364 passed on
the first run. Two reds were this step's and are fixed: the actions were named `settings.page.*`, which
`check-settings-open` keeps for a retired action (now `settings.long.*`), and a Clear button in the search bar had no
help entry (help coverage; the button is gone, Escape clears the search). The other reds are not this step's:

- this machine: no `python` command (27), no `jsdom` / `react` / `esbuild` installed (13), pip refused
  (`axf-data-service`, `deploy-helpers`), a Postgres container of that name already running, `/tmp/sweep` not empty
  (`init-templates`), old-console plugin `test.mts` files that need a newer Node (14);
- other steps' files in this worktree: `apps/devconsole/desk/tab-name.mjs:88-89` writes `--fx-*` itself
  (`skins-library`, `desktop-titlebar`, `devconsole-host`), `framework/cli/ci-checks.d/devconsole-every-app-plugin.json`
  (`plugin-lifecycle`), `amberx-plugin-contract.test.ts:190` (`check-settings-open`, its only line left), and
  `asset-map-e2e` (two skins, meadow and folio, no longer differ in layout). None of them names a file of this step.

`node framework/cli/framework-rules.mjs check`: 26 of 27 rule checks pass; the one red is that same `plugin-lifecycle` line.

## Pictures

| | |
| --- | --- |
| ![](settings-library-replay/shots/wide-light-1-page.png) The long page | ![](settings-library-replay/shots/wide-light-3-tab.png) A section as a tab, sub tabs in one bar |
| ![](settings-library-replay/shots/wide-light-4-hook-tab.png) After a hook: the owner's tab, the setting in focus, Linked in the header | ![](settings-library-replay/shots/wide-dark-4-hook-tab.png) Dark |
| ![](settings-library-replay/shots/phone-light-2-search.png) Phone: search | ![](settings-library-replay/shots/phone-light-4-hook-tab.png) Phone: after a hook |
| ![](settings-library-replay/shots/phone-dark-3-tab.png) Phone, dark: a tab | ![](settings-library-replay/shots/phone-dark-4-hook-tab.png) Phone, dark: after a hook |

## Known gaps

- On a phone the tabs on top are as tall as the tab-group asset makes them (25 px in the stand-in app, which wears
  an old look); the page's own buttons are held to 2.75 × the font size. The tab height is the tab-group asset's.
- Which tabs are open is kept in the running page only, like the shell's windows; it is not saved.
