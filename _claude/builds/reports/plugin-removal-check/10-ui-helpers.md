# Plugin removal check, step s10: UI helpers

Build `plugin-removal-check`, step s10. Report only: no code, plugin or data was changed.

Plugins audited: `basic-filter`, `status-styles`, `context-menu-designer` (all under `apps/console-web/plugins/`).

Searched: `framework/`, `apps/` (console-web `src`, `server`, `scripts` and every other plugin; axhub-web,
axhub-android, console, console-droid, molly, demo, expenses, phone-connect, voicevault, walkthrough-studio),
`deploy/`, `services/`, `.github/workflows/`, plus the saved state of the live console on this server
(`/opt/axf/.axf-console`, read only). Searched by folder name, plugin id, camel / snake case forms, and by each
contract the plugin offers (actions, slots, routes, asset ids, CSS marks, settings keys, env vars).

## Verdicts

| Plugin | Verdict | What depends on it | What to move |
|---|---|---|---|
| `basic-filter` | **SAFE** | No import, action call, route, MCP tool, CLI call, nav link, asset or table used by other code. It is switched off on the live console and has no saved data. Two CI baselines name the folder and fail when it is gone. | Nothing. In the removal commit: drop it from the two baselines and its README line. |
| `status-styles` | **KEEP** | The Orchestrator and Plan Studio 2 status badges and rows carry `data-status` marks that only this plugin's stylesheet draws: every status animation and still look on those screens comes from here. Neither screen has an animation of its own. Built Nov 21 2026 on Brett's request, on by default, loaded on every page. | Nothing if kept. If it must go anyway it is MOVE FIRST: the stylesheet generator, the two status-style assets, the settings tab and the five routes, into a framework library (two plugins use it, so not into either of them). That is the whole plugin. |
| `context-menu-designer` | **SAFE** | No import, action call, route, MCP tool or asset used by other code. It is switched off on the live console and has no saved designs, so no `ctxd-*` context menu exists to be in use. One CI baseline, one generated fixture and one help entry name it. | Nothing. In the removal commit: drop it from the baseline, regenerate the voice fixture, drop the help entry and its README line. |

## basic-filter: SAFE

What it ships (web only, no server part, `apps/console-web/plugins/basic-filter/hooks.mjs:2`):

- Action `basic-filter.open`, dialog `basic-filter`: `web/index.tsx:47`, `web/index.tsx:49-51`.
- A contribution to the framework slot `axf.dataset.toolbar` and to `plugin-switches.row`: `web/index.tsx:53-54`.
- A settings tab under Settings → Plugins and two app-menu entries: `web/index.tsx:56`, `web/menu.ts:7-8`.
- Three settings keys kept in the browser: `web/core.ts:167-169`. No data file, no table, no env var
  (`plugin.json` `lifecycle.env` is empty).

What other code uses:

- **Nothing calls it.** No file outside the folder imports from it, dispatches `basic-filter.open`, opens its dialog
  or reads `basic-filter.*` settings.
- **Grids do not need it.** The slot and the dataset registry are the framework's
  (`framework/libs/datagrid/datasets.ts:17`, `framework/libs/datagrid/index.tsx:239`). With no contributor the slot
  draws nothing. The only other users of dataset transforms set their own and never touch this plugin:
  `apps/console-web/plugins/axhub-approvals/web/Approvals.tsx:190`, `apps/axhub-web/src/views/Approvals.tsx:197`.
- **Plugin switches** owns the row slot (`apps/console-web/plugins/plugin-switches/web/index.tsx:28`) and works with
  no contributor.
- **Live console:** switched off (`/opt/axf/.axf-console/state.json` → `plugins.basic-filter: false`; read by
  `apps/console-web/server/main.py:1256`). No data folder exists under `/opt/axf/.axf-console/plugins/`.
- `deploy/`, `services/`, other apps: no reference.

Must change in the same commit as the removal (CI fails otherwise):

- `framework/spec/toolbar-page-baseline.json:4`: a listed plugin that is no longer missing a toolbar asset is a
  finding (`framework/cli/check-toolbars.mjs:162`).
- `framework/spec/token-manifest-baseline.json:6`: a listed name that is not a plugin folder is a problem
  (`framework/cli/token-registry.mjs:260`).

Harmless leftovers (text only, nothing reads them at run time):

- `apps/console-web/plugins/README.md:66`.
- `apps/console-web/plugins/feature-matrix/web/plain.ts:18`, `:76`: plain-language labels for an old build named
  `basic-filter`, not the plugin. `feature-matrix` is on the removal list itself.
- `framework/plan/pending.json:18987`: history of the build.

## status-styles: KEEP

What it ships:

- One generated stylesheet put in the document head on every page, plus the root attribute
  `data-status-animated`: `apps/console-web/plugins/status-styles/web/index.tsx:50-55`.
- The rule that picks what gets styled: any row holding a `data-status` mark, and the mark itself
  (`web/core.ts:146-149`).
- Two assets: `assets/status-style/library.json` (the presets) and `assets/status-style/default.json` (the shipped
  style of 27 statuses).
- Five routes under `/api/plugins/status-styles/` (`plugin.json` `commands.items`; `server/__init__.py`), a settings
  tab and one app-menu entry (`web/menu.ts:5`).
- Data folder `.axf-console/plugins/status-styles`, env var `AXF_STATUS_STYLES_DIR`. No Postgres table.

What other code uses:

- **Kept screens mark their statuses for it.** These marks do nothing without the plugin:
  - Orchestrator: `apps/console-web/plugins/build-orchestrator/web/StatusTable.tsx:67`, `:72`;
    `apps/console-web/plugins/build-orchestrator/web/attempts.tsx:53`.
  - Plan Studio 2: `apps/console-web/plugins/plan-studio-2/web/live.tsx:38` (comment at `:35` names status styles and
    badge packs as the reader), `web/build-panel.tsx:89`, `:128`, `web/ui.tsx:178`. Its test pins the mark:
    `apps/console-web/plugins/plan-studio-2/live.test.mjs:272`.
  - Also marked, but on the removal list themselves: `apps/console-web/plugins/merge-queue-view/web/index.tsx:80`,
    `:92`; `apps/console-web/plugins/builds-page/web/ui.tsx:282`.
- **No screen has a replacement.** The Orchestrator and Plan Studio 2 stylesheets contain no `@keyframes` and no
  `animation` rule. Remove the plugin and every "being worked on" row on those two screens stops moving; badges fall
  back to their plain tone.
- **The console loader names it** so the stylesheet is there on a first visit:
  `apps/console-web/src/lazyEngine.ts:60`. The loader's test fails when a listed folder is gone
  (`apps/console-web/scripts/lazy-loader-check.mts:86`).
- **Feature tracker:** `cx.statusstyles`, status built (`framework/catalog/status.json:2478`,
  `framework/catalog/catalog.json:2720-2722`).
- **Live console:** on (no entry in `state.json`, so `enabledByDefault: true` applies). No data folder yet, so the
  shipped styles are in use and nothing of Brett's would be lost.
- No import of its code, no call to its routes, no use of its assets by path anywhere outside the folder.
  `deploy/`, `services/`, other apps: no reference. The token it reads, `--fx-anim-sweep-dur`, is the framework's
  (`framework/core/engines/behavior.ts:85`).

Why KEEP and not SAFE: nothing breaks in the build, but two kept screens lose a feature that was asked for eight days
ago and that nothing else provides.

Why KEEP and not MOVE FIRST: the piece the kept screens use is the plugin's core (generator `web/core.ts`, both
assets, the painter in `web/index.tsx`), and its settings tab and routes are how the styles are picked. Moving it
means rebuilding the same plugin somewhere else. If Brett still wants the folder gone, the home is a framework
library, because two plugins read it and plugins may not reach into each other; `lazyEngine.ts:60`, the tracker entry
and `apps/console-web/plugins/README.md:32` change in that commit.

## context-menu-designer: SAFE

What it ships:

- View `context-menu-designer`, a nav link under Design, two app-menu entries and three actions
  (`context-menu-designer.open`, `.actions`, `.filter`): `apps/console-web/plugins/context-menu-designer/web/index.tsx:25-27`,
  `:35`, `:47`; `web/menu.ts:7-8`.
- One context-menu contribution on the `default` target, "Design this menu…": `web/index.tsx:48-50`.
- Every saved menu registered as a context-menu asset `ctxd-<id>` and one live stylesheet: `web/store.ts:27-46`.
- Toolbar asset `context-menu-actions` (`assets/toolbar/context-menu-actions.json`) with its test
  (`toolbar.test.mjs`).
- Routes under `/api/plugins/context-menu-designer/`, data file `designs.json` in its data folder, env var
  `AXF_CONTEXT_MENU_DESIGNER_DIR` (`server/__init__.py:39-44`). No Postgres table.

What other code uses:

- **Nothing calls it.** No file outside the folder imports from it, dispatches its actions, navigates to its view or
  calls its routes. The `default` context menu keeps every other item; only "Design this menu…" leaves.
- **No designed menu is in use.** It is switched off on the live console (`/opt/axf/.axf-console/state.json` →
  `plugins.context-menu-designer: false`), so no `ctxd-*` asset is registered there today, and it has no data folder
  under `/opt/axf/.axf-console/plugins/`: no saved menus or chunks to lose. `ctxd-` appears nowhere in the saved
  state.
- **Planned reuse that was never built:** `_claude/builds/reports/toolbar-tap-confirm.md:162` suggested other
  dialogs reuse its action picker. No code does.
- `deploy/`, `services/`, other apps: no reference.

Must change in the same commit as the removal (CI fails otherwise):

- `framework/spec/token-manifest-baseline.json:8` (`framework/cli/token-registry.mjs:260`).
- `framework/spec/fixtures/page-toolbar-voice.json:357-362`: the inventory must match the toolbar assets that ship.
  Regenerate with `npx -y tsx framework/spec/check-page-toolbar-voice.mts --write`.

Harmless leftovers, worth cleaning in the same commit:

- Help entry for a screen that no longer exists: `apps/console-web/src/assets/help/console.json:294-297`, generated
  from `_claude/builds/help-src/console.py:53`. The help check is a coverage ratchet and does not fail on it.
- `apps/console-web/plugins/README.md:71`.
- `framework/spec/DESIGN-LANGUAGE.md:148`: a dated list of what was installed on Oct 27 2026. History, leave it.
- `framework/plan/pending.json:25811`: history of the build.

## Notes for the removal build

- CI finds plugin tests by glob (`.github/workflows/android.yml:465-479`), so deleting a folder with its `test.mts`,
  `test.py` and `toolbar.test.mjs` does not break a named step. No workflow names any of the three.
- Each plugin has `uninstall.mjs`; `--all` removes the folder, its data folder and its marked doc lines
  (`lifecycle.mentions` in each `plugin.json`). The baselines and the fixture above are not doc lines and need the
  manual edit.
- Limit of this check: which context menu a browser has picked is kept per browser, not on the server. With the
  designer switched off no `ctxd-*` menu can be shown today, so a stale pick cannot be relied on by anyone.
