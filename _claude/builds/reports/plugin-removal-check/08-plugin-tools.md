# Plugin removal check, step 8: plugin tools

Build `plugin-removal-check`, step s8. Report only: no code, plugin or data was changed.

Audited: `plugin-manager`, `plugin-update`, `plugins-menu`, `project-wizard` (all under `apps/console-web/plugins/`).

Searched: `framework/`, `apps/` (every app, console server and web shell), `deploy/`, `services/`, `.github/workflows/`, the four CLIs named in the brief, fixtures and baselines. `deploy/` and `services/` have no reference to any of the four.

## Verdicts

| Plugin | Verdict | What depends on it | What to move |
|---|---|---|---|
| `plugin-manager` | **MOVE FIRST** | 1. The console's plugin lazy loader (kept, core) reads and reports its config through this plugin's `/lazy` routes, and the only screen that changes that config is this plugin's "Lazy loader" settings panel. 2. The generic Settings → Plugins → `<plugin>` tab (used by 16 plugins) reads its info, dependencies and logs from this plugin's `/inventory` and `/logs` routes. 3. It holds the only Python port of the `plugin-inventory@1` engine and the only Python replay of the shared fixture. 4. It is the only screen for catalog publish and remove. | 1. Lazy loader store, routes and settings panel → console core (`apps/console-web/server` + `apps/console-web/src`, panel under Settings → Plugins). 2. `server/engine.py` + `server/inventory.py` and the `/inventory`, `/logs`, `/records` routes → console server core, with the fixture replay moved to a server test. 3. Decide whether catalog publish / remove needs a screen (Settings → Plugins) or stays REST/CLI only. |
| `plugin-update` | **SAFE** | Nothing kept imports it, calls it or reads its data. Web only: no server part, no routes, no data files. The Replace/swap flow itself lives in the console server and the CLI and stays. | Nothing. Cost: the Replace confirm dialog and "Rebuild with `<model>`" lose their only screen (still reachable by REST and CLI). |
| `plugins-menu` | **SAFE** | Nothing kept imports it or calls its routes. One line in the shell's banner seed list names it. Only other caller is `ai-assistant` (also on the removal list). | Nothing. Clean up one line in `lazyEngine.ts`. Cost: the archive-location installer (folder / https / other console sources with saved credentials) and the right-click Plugins submenu go with it; saved archive credentials are deleted with its data folder. |
| `project-wizard` | **SAFE** | Nothing kept imports it. `wake-listener` (kept) has a voice phrase "create a new project" that calls its `/run` route; it drops out by itself at runtime, but `wake-listener/test.mjs` asserts it exists. | Nothing. Fix `wake-listener/test.mjs` and drop the phrasebook entry in the same removal build. Cost: no screen for making a project (the CLIs it wraps stay). |

No Postgres table is owned by any of the four. No capability service (`service:*`) is provided by any of the four. None is exposed on the console MCP server except through `plugin-commands@1` auto commands, and nothing outside calls those.

## Checks run

- `node framework/cli/plugin-lifecycle.mjs check <folder>`: all four report `clean` (no unmarked reference outside the folder that the lifecycle check counts).
- Nothing outside imports a file from any of the four folders. All four import only shell and framework modules (`@console/axf/*`, `@console/plugins`, `@console/api`, `@console/pluginLifecycle`, `@console/emptyState`).
- The shared Install & uninstall panel is shell code (`apps/console-web/src/pluginLifecycle.tsx`), imported by these plugins, not owned by them. It stays.

## plugin-manager: MOVE FIRST

### Hard dependencies (kept code calls it by folder)

| Evidence | What it is |
|---|---|
| `apps/console-web/src/pluginLoader.tsx:508` | Shell posts the live lazy table to `/api/plugins/plugin-manager/lazy/report`. |
| `apps/console-web/src/pluginLoader.tsx:515` | Shell pulls the stored lazy config from `/api/plugins/plugin-manager/lazy`. Falls back to the cached config when the route is gone (`:512`, `:519`), so nothing crashes, but the config can no longer be read or changed. |
| `apps/console-web/src/App.tsx:179` | Shell calls `loader.pullConfig()` on start and on every tab focus. |
| `apps/console-web/plugins/plugin-manager/server/__init__.py:114-145` | The `/lazy`, `/lazy/plugin/{folder}`, `/lazy/reset`, `/lazy/report` routes. |
| `apps/console-web/plugins/plugin-manager/server/lazy.py:105-106` | Data files `lazy.json` and `lazy-report.json` in `.axf-console/plugins/plugin-manager/`. |
| `apps/console-web/plugins/plugin-manager/web/index.tsx:85` | The "Lazy loader" settings panel: the only screen for this config. |
| `apps/console-web/src/lazyEngine.ts:43` | `CORE_PLUGINS` names `plugin-manager` (default mode `open`). |
| `apps/console-web/plugins/plugin-manager/plugin.json:4` | `lazy.core` declaration that `lazy.py:17-27` reads. |
| `apps/console-web/scripts/lazy-loader-check.mts:74` | Loads `plugins/plugin-manager/server/lazy.py` to prove the Python and TypeScript normalizers agree; `:27`, `:37`, `:101` name the folder; `:87-88` requires `CORE_PLUGINS` to match the declared core plugins. Not wired into CI, but it fails after removal until updated. |
| `framework/schemas/settings-sources.json:99-104` | `oneStore` rule pairing `plugin:plugin-manager` with `apps/console-web/src` for the lazy defaults. |

### Soft dependencies (found by capability, degrade to empty)

| Evidence | What it is |
|---|---|
| `apps/console-web/src/PluginDefaultSettingsTab.tsx:27` | Finds the plugin by `view:plugin-manager`. |
| `apps/console-web/src/PluginDefaultSettingsTab.tsx:30-38` | Reads `/inventory` for version, built-with model, dependencies and dependents. Returns null without it. |
| `apps/console-web/src/PluginDefaultSettingsTab.tsx:40-47` | Reads `/logs/<folder>` for recent log lines. Returns an empty list without it. |
| `apps/console-web/src/PluginDefaultSettingsTab.tsx:92` | "Open in Plugin Manager" button, hidden when the action is missing. |
| `apps/console-web/src/App.tsx:156` | Applies that default tab to every plugin; 16 plugin manifests declare `settingsTab`. |

The on/off switch on that tab uses the console's own route and keeps working. The info, dependency and log blocks go blank.

### plugin-inventory@1 engine and fixture

| Evidence | What it is |
|---|---|
| `framework/core/engines/plugins.ts:5-6` | Reference engine; names the Python copy in this plugin as one of three ports. |
| `apps/console-web/plugins/plugin-manager/server/engine.py:1-11` | The Python port. Nothing outside the plugin imports it. |
| `apps/console-web/plugins/plugin-manager/test.py:198-199` | The only Python replay of `framework/spec/fixtures/plugin-inventory.json`. |
| `framework/spec/check-plugin-inventory.mts:17` | TypeScript replay of the same fixture (CI, `.github/workflows/android.yml:417`). Unaffected. |
| `framework/spec/gen-fixtures.mts:1320` | Fixture generator. Unaffected. |

Removing the plugin does not break the TypeScript engine, the fixture, the Kotlin port or CI. It does delete the Python port and its fixture replay, which the Settings → Plugins tab needs server-side.

### Guarded links (already fall back to Settings → Plugins)

- `apps/console-web/src/consoleSearch.ts:65`
- `apps/console-web/src/menuLibrary.tsx:199-203`, `:235`
- `framework/libs/settings/index.tsx:369`, `:374`, `:387` (baked copies in `apps/*/src/axf/libs/settings/index.tsx`)
- `apps/console-web/plugins/plugins-menu/web/index.tsx:82-83`

### Unguarded links in other plugins (all three are on the removal list)

- `apps/console-web/plugins/ref-links/refs.mjs:64`: every plugin reference focuses `plugin-manager.open:<folder>`. If `ref-links` is kept, add the same fallback.
- `apps/console-web/plugins/fable-rebuilds/web/index.tsx:37` (control target `plugin-manager.row`) and `web/ui.tsx:77`; `fable-rebuilds/test.py:43-47` expects a `plugin-manager` rebuild item.
- `apps/console-web/plugins/ai-assistant/web/voicemic.tsx:13`: `plugin-manager.install`.

### Strings that stay valid without the plugin

- `framework/core/engines/embed.ts:181`, `framework/spec/check-embed.mts:231-262`, `framework/spec/gen-fixtures.mts:442`, `:452`, `:500`, `framework/spec/fixtures/embed-takes.json`, `framework/spec/fixtures/refs.json:127`, `:320`: action and view ids as plain values in the embed and refs engines. The Android Plugin Manager uses the same ids.
- `framework/android/axf-devtools/.../PluginManagerModule.kt:43`, `framework/android/lib-settings/.../SettingsScreen.kt:132`, `apps/console/app/src/main/kotlin/app/MainActivity.kt:46`: a separate Android module (capability `axf.plugin-manager`). Not this plugin.
- `apps/expenses/src/plugins/plugin-manager/`: the Expenses app's own plugin of the same name (`framework/cli/plugin-lifecycle.mjs:171` already excludes it). Not this plugin.

### To regenerate or tidy in the removal build

- `framework/spec/fixtures/page-toolbar-voice.json` (entries from `:764`): regenerate with `npx -y tsx framework/spec/check-page-toolbar-voice.mts --write`.
- `framework/spec/chrome-baseline.json:13-14`, `framework/spec/json-data-writes.baseline.json:47`: ratchet entries; the uninstaller drops them (`framework/cli/plugin-lifecycle.mjs:52-55`).
- `framework/spec/token-manifest-baseline.json:10`: exempt-list entry.
- `apps/console-web/src/assets/help/console.json:227`, `:1112`, `:1272`: help entries for the view, the "Open in Plugin Manager" button and the screen tour.
- `framework/spec/DATA-INVENTORY.md:128`, `:159`: `plugin-backups/` (written by plugin-lifecycle, stays) and the planned `plugin_settings` rows for this plugin. No table exists for it today.

## plugin-update: SAFE

| Evidence | What it is |
|---|---|
| `apps/console-web/plugins/plugin-update/plugin.json:13-17` | Provides a view, a settings tab and one action. No `scopes`, no server folder. |
| `apps/console-web/plugins/plugin-update/web/index.tsx:82` | Update calls `POST /api/plugin-catalog/install` (console server). |
| `apps/console-web/plugins/plugin-update/web/index.tsx:93` | Replace calls `POST /api/plugin-catalog/swap` (console server). |
| `apps/console-web/plugins/plugin-update/web/index.tsx:104` | Rebuild calls `POST /api/pending` (console server). |
| `apps/console-web/server/main.py:1569`, `:1607` | The install and swap routes: shell-owned, stay. |
| `apps/console-web/server/test_plugin_catalog.py:60-61` | Swap route test (CI, `.github/workflows/android.yml:433`): does not touch the plugin. |
| `framework/cli/plugin-catalog.mjs:39`, `:448` | CLI `swap`: stays. |
| `framework/core/engines/embed.ts:181` | `plugin-update.` prefix as a plain value in the embed lock list. Harmless. |
| `apps/console-web/src/assets/help/console.json:234` | Help entry for `view:plugin-update`: delete with the plugin. |
| `framework/spec/token-manifest-baseline.json:10` | Exempt-list entry: delete with the plugin. |
| `framework/spec/PORTING.md:103` | Porting note naming the prefix: update with the plugin. |

No outside caller of its actions, no control@1 target, no data file. `plugins-menu` has a second replace path (`plugins-menu/server/__init__.py:554`, `replace` flag on `/install`); if both go, Replace has no screen and runs from REST or `plugin-catalog.mjs swap` only.

## plugins-menu: SAFE

| Evidence | What it is |
|---|---|
| `apps/console-web/plugins/plugins-menu/server/__init__.py:414-618` | Routes `/archives`, `/browse`, `/item`, `/install`, `/config`. No caller outside the plugin. |
| `apps/console-web/plugins/plugins-menu/server/__init__.py:96`, `:106`, `:121`, `:126`, `:622` | Data: `archives.json` (archive credentials, 0600) and `config.json` in its data folder; env `AXF_PLUGINS_MENU_DIR`. No reader outside the plugin. |
| `apps/console-web/src/lazyEngine.ts:56` | `KNOWN_BANNERS` names `plugins-menu`. Remove the entry; `apps/console-web/scripts/lazy-loader-check.mts:86` fails on a name with no folder (not wired into CI). |
| `apps/console-web/plugins/ai-assistant/web/voicemic.tsx:12` | `plugins-menu.install` action. `ai-assistant` is on the removal list. |
| `framework/core/engines/embed.ts:181` | `plugins-menu.` prefix as a plain value. Harmless. |
| `framework/spec/check-settings-open.mts:45` | `plugins-menu:settings` used as a sample dialog id string. Harmless. |
| `framework/spec/chrome-baseline.json:15` | Ratchet entry; the uninstaller drops it. |
| `framework/spec/fixtures/page-toolbar-voice.json` | Toolbar entries: regenerate with `--write`. |
| `framework/spec/token-manifest-baseline.json:10`, `framework/spec/PORTING.md:103` | Exempt-list entry and porting note: tidy with the plugin. |
| `apps/console-web/plugins/feature-matrix/test-fixtures/tracker-builds.json` | Test data in a plugin on the removal list. |

It depends on `plugin-manager` only by capability with a fallback (`web/index.tsx:82-83`), so the removal order of the two does not matter.

What goes with it: the installer over archive locations other than axHub (folder, https server, another console), the saved credentials for them, the right-click Plugins submenu (Install, Settings, Manage, Enable, Disable) and the settings browser dialog. Uninstall with `--data` deletes `archives.json`; a backup tar is written to `.axf-console/plugin-backups/` unless `--no-backup` is passed.

## project-wizard: SAFE

| Evidence | What it is |
|---|---|
| `apps/console-web/plugins/wake-listener/catalog.mjs:68-74` | Phrasebook entry `project-wizard/run` ("create a new project named …"). |
| `apps/console-web/plugins/wake-listener/catalog.mjs:12-14` | An entry whose plugin is not installed yields no voice command, so runtime degrades cleanly. |
| `apps/console-web/plugins/wake-listener/test.mjs:108`, `:117`, `:119`, `:158`, `:172` | Asserts the entry exists in the catalog built from the live registry. Fails after removal. Not run by CI. |
| `apps/console-web/plugins/wake-listener/test.py:65-66`, `:133`, `:272` | Uses the id in hand-written test data. Keeps passing. |
| `apps/console-web/plugins/wake-listener/plugin.json:328`, `server/claude_tools.py:38` | The id as an example in a title and a docstring. |
| `.github/workflows/android.yml:227-228` | CI step running `project-wizard/test.mjs`. Both lines carry `# axf-plugin:project-wizard`; the uninstaller removes them. |
| `apps/console-web/plugins/project-wizard/wizard.mjs:32`, `:220-221`, `:594` | The wizard imports `framework/cli/github.mjs`, `claude-project.mjs`, `build-engine.mjs` and `project.mjs`. The dependency runs one way: none of those CLIs reference the wizard. |
| `apps/console-web/plugins/project-wizard/wizard.mjs:87-88` | Data: `.axf-console/plugins/project-wizard/projects.json` and the legacy `.axf-console/project-wizard.json`; env `AXF_WIZARD_STORE`, `AXF_WIZARD_WORKSPACE`, `AXF_WIZARD_ROOTS`. No reader outside the plugin. |
| `framework/spec/DATA-INVENTORY.md:123` | Lists the legacy `project-wizard.json` for a planned move to `console_state`. Drop the row with the plugin. |
| `framework/spec/json-data-writes.baseline.json:48` | Ratchet entry; the uninstaller drops it. |
| `apps/console-web/src/assets/help/console.json:240` | Help entry for `view:project-wizard`: delete with the plugin. |
| `framework/spec/token-manifest-baseline.json:11` | Exempt-list entry: delete with the plugin. |
| `apps/console-web/src/axf/plan/pending.json:472` | A parked plan item that cites the wizard's `AXF_WIZARD_ROOTS` rule as a design reference. No code link. |

`project-switcher` (kept) has no reference to the wizard or its project list.

What goes with it: the only screen for creating a Claude project (new AXF app, GitHub repo, folder) and the voice command for it. `framework/cli/claude-project.mjs` and `framework/cli/project.mjs` keep working from the command line.

## CLIs named in the brief

| CLI | Reference to the four plugins |
|---|---|
| `framework/cli/plugin-instances.mjs` | None. |
| `framework/cli/plugin-lifecycle.mjs` | One comment (`:171`) about the Expenses app's own plugin-manager. No dependency. |
| `framework/cli/project.mjs` | None. Imported by the wizard (`wizard.mjs:594`). |
| `framework/cli/claude-project.mjs` | None. Imported by the wizard (`wizard.mjs:220`). |

## CI

Plugin self-tests are found by glob (`.github/workflows/android.yml:465-479`), so removing any of the four folders does not break those steps. The only hard-coded step is the project-wizard one at `:227-228`, which is marked for the uninstaller. `check-plugin-inventory.mts` (`:417`), `check-embed.mts` (`:403`) and `test_plugin_catalog.py` (`:433`) do not read any of the four folders.

## Suggested order

1. Move the lazy loader store, routes and panel out of `plugin-manager` into the console core, and update `lazyEngine.ts`, `lazy-loader-check.mts` and `settings-sources.json`.
2. Move the inventory and log routes (with `engine.py` and `inventory.py`) into the console server and point `PluginDefaultSettingsTab.tsx` at them.
3. Remove `plugin-update`, `plugins-menu` and `project-wizard` in any order, with the tidy-ups listed above.
4. Remove `plugin-manager` last, then regenerate `page-toolbar-voice.json`.
