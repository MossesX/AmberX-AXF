# Plugin removal check, step 7: themes and skins

Build `plugin-removal-check`, step s7. Report only: no code, plugin or data was changed.

Audited: `theme-editor`, `theme-manager`, `skin-editor`, `skin-gallery` (all under `apps/console-web/plugins/`).
Checked on main at `96e5dfb33`, by reading the code and grepping the repo. Nothing was run in a browser.

## Verdicts

| Plugin | Verdict | What depends on it | What to move / do first |
|---|---|---|---|
| `theme-editor` | **SAFE** | Nothing outside its folder. It is a consumer only: it needs `axf.token-tree@1` from `theme-manager`. | Nothing to move. Remove it before or with `theme-manager` (its `test.mts` imports `theme-manager`'s roll engine). Drop its entry from `framework/spec/token-manifest-baseline.json` and regenerate the page-toolbar voice fixture, or CI fails. |
| `theme-manager` | **MOVE FIRST** | The framework's Settings → Appearance → Skin config sub-tab gets all its data from the capability `axf.skin-config@1`, which only this plugin provides. Also the only REST / MCP surface for the hub-wide skin, per-app colour theme, light/dark mode and skin coverage. | Move the skin-config service: `web/skinConfig.ts` (service + the `skin.config.*` actions) and the `/skin-config/*` routes. New home: console core (`apps/console-web/src` for the web service, `apps/console-web/server` for the routes). Decide whether the `/skins/*` routes are still wanted over REST / MCP; if so they move with it. Then the same CI clean-up as above plus one help entry. |
| `skin-editor` | **SAFE** | Nothing outside its folder calls it. | Nothing to move. Lost with it: the Token registry screen and the skin sandbox (the registry itself, its CLI and its CI check are framework and stay). One live session file is deleted with the data folder. |
| `skin-gallery` | **SAFE** | One soft dependency: the framework's Appearance panel uses its `axf.skin-switch@1` service when present and falls back to the runtime when absent. | Nothing to move. Remove `'skin-gallery'` from `KNOWN_BANNERS` in `apps/console-web/src/lazyEngine.ts` in the same change, or `lazy-loader-check` fails. Lost with it: the Skins screen, the banner chip, and skin switching per scope over REST / MCP / plugin CLI. |

### Read this before removing all four

Removing `theme-manager` and `skin-gallery` together leaves **no REST or MCP route for skins at all**. What still
works then: `framework/cli/skins.mjs` on the command line, the runtime's own `skin.*` console actions
(`framework/core/runtime.ts:3252-3279`) and Settings → Appearance. If AmberX voice or an MCP client is meant to keep
switching skins by scope (hub, one app, one screen, one plugin), keep one of the two, or move the routes to console
core first. The console server and its MCP server name no skin route of their own
(`apps/console-web/server/mcp_server.py`, `console_control.py`: only the "Get my skin only from axHub" setting
phrases, lines 524-587); every skin MCP tool today is a plugin command of one of these plugins.

## What was checked and what it found

### Imports of the plugin folders from outside

None. No file outside the four folders imports from them. The only cross-folder import is between two of the four:

- `apps/console-web/plugins/theme-editor/test.mts:14` loads `../theme-manager/web/rollEngine.ts`. CI runs every
  `plugins/*/test.mts` by glob (`.github/workflows/android.yml:475-479`), so removing `theme-manager` while
  `theme-editor` stays breaks CI.

The plugins import the framework, never the other way round: `skin-gallery/skin-gallery.mjs:25-26` and
`theme-manager/server/__init__.py:165` use `framework/cli/skins.mjs` and `framework/core/engines/skin-switch.mjs`.
`skins.mjs` names no plugin; its other users are `framework/cli/animations.mjs:23` and
`apps/console-web/plugins/token-control/lib/tokens.mjs:20`.

### Capability services

| Service | Provider | Consumer outside the provider | Result when the provider goes |
|---|---|---|---|
| `axf.skin-config@1` | `theme-manager/web/skinConfig.ts:31`, declared `theme-manager/plugin.json:18`, `web/index.tsx:42` | `framework/libs/settings/SkinConfigPanel.tsx:22,49-56`; the sub-tab is gated at `framework/libs/settings/index.tsx:491-492` and the row at `:701` | The Skin config sub-tab and row disappear. If opened anyway the panel shows "Nothing in this app provides the skin config… comes with the Theme manager plugin" (`SkinConfigPanel.tsx:125`). The allow / lock tree and "Make skin with AI" have no UI left; `skins.mjs config …` still works on the command line. **This is the piece to move.** |
| `axf.token-tree@1` | `theme-manager/web/index.tsx:44`, `plugin.json:17` | `theme-editor/web/model.ts:25-28`, `theme-editor/plugin.json:18-20` only | `theme-editor` shows "Needs the Theme manager" (`ThemeEditor.tsx:34`). No other consumer. |
| `axf.skin-switch@1` | `skin-gallery/web/index.tsx:18` | `framework/libs/settings/index.tsx:621-624`, used at `:639-644` and `:681` | Designed fallback: Use / Back to skin / Restore / Undo call the runtime directly, and the "Open Skins gallery" button is not drawn. Nothing breaks. |

### Routes

All four mount under `/api/plugins/<folder>/`. No code outside the folders calls any of them (grep for the folder
names and for `api/plugins/(theme|skin)` across `framework/`, `apps/`, `deploy/`, `services/`: no hits outside the
four folders, docs and history).

- `theme-manager`: `/themes`, `/presets` (own screen only, `web/ThemeManager.tsx:81,304,328,354`); `/skins/*`
  (`server/__init__.py:179-293`: list, coverage, covers, hub-wide skin, per-app follow / inherit / use / off / back /
  colour / mode / restore / undo), a thin wrapper over `framework/cli/skins.mjs` (`:165-176`). Its own web part does
  not call `/skins/*`; they exist for REST and MCP. `/skin-config/*` (`:305-399`) feeds the framework panel through
  the service above.
- `skin-gallery`: `/skins /apps /scopes /state /use /back /restore /undo /scope /open /settings`
  (`server/__init__.py:82-171`), each one running `skin-gallery.mjs`.
- `skin-editor`: `/registry*`, `/uis`, `/state`, `/sessions*`, `/skins*`, `/voice` (`server/__init__.py:96-639`).
- `theme-editor`: `/themes` only (`server/__init__.py:89-108`).

### MCP tools

There are no hand-written skin MCP tools. Each plugin declares `"commands": {"$axf": "plugin-commands@1", "auto": true}`,
so its routes become plugin commands (REST `/api/control/<folder>/<command>`, MCP `<folder>_<command>`, CLI
`axf <folder> <command>`). `skin-gallery` lists 12 commands and `skin-editor` 16 in their `plugin.json`. They vanish
with the plugin. Nothing in the repo calls them by name.

### CLI

- `framework/cli/skins.mjs` is framework and stays. It does not depend on any of the four.
- `apps/console-web/plugins/skin-gallery/skin-gallery.mjs` is the plugin's own CLI; nothing outside the folder runs
  it (only its own `server/__init__.py:33` and `test.py`).

### Nav links, menus, help

- Nav and app-menu entries are contributed by each plugin's own `web/index.tsx` / `web/menu.ts` and go with it.
  The shared assets do not name them (`apps/console-web/src/assets/nav-menu/`, `app-menu/`: no hits).
- One stale link after removal: `apps/console-web/src/assets/help/console.json:252` (`"target": "view:theme-manager"`).
  Remove that help entry with `theme-manager`.
- `apps/console-web/src/lazyEngine.ts:57` lists `'skin-gallery'` in `KNOWN_BANNERS`.
  `apps/console-web/scripts/lazy-loader-check.mts:86` fails on a name that no longer exists.

### Console actions (`skin.*`, `chrome.*`) and control@1 targets

- `skin-gallery/web/actions.ts:28-56` registers `skin.use`, `skin.back`, `skin.restore`, `skin.undo`, `skin.scope`,
  `skin.open`, `skin.setting`, `skin-gallery.focus`; `web/contextItems.ts:19` registers `skin.here`.
  The runtime registers its own `skin.use`, `skin.off`, `skin.restore`, `skin.undo`, `skin.inherit`, `skin.scope`,
  `skin.color`, `skin.mode` (`framework/core/runtime.ts:3252-3279`). Registration replaces by id
  (`framework/core/engines/actions.ts:47-50`), so while the plugin is loaded its versions win, and removing it hands
  those ids back to the runtime. `skin.back`, `skin.open`, `skin.here`, `skin.setting` exist only in the plugin; the
  only outside caller of any of them is the Appearance panel, behind the capability check
  (`framework/libs/settings/index.tsx:642,681`).
- Likely existing fault, not caused by removal: the app menu and the search toolbar fire `skin.use:next` /
  `skin.use:prev` (`apps/console-web/src/assets/app-menu/default-console-web-appmenu.json:520,528`,
  `assets/toolbar/console-search.json:66`). The runtime handles `next` / `prev` (`runtime.ts:986`); the plugin's
  handler treats the argument as a skin id (`actions.ts:28-32`). With the plugin loaded, Next skin / Previous skin
  probably answer "unknown skin". Read from code, not confirmed in a browser. Removing `skin-gallery` would fix it.
- `theme-manager/web/skinConfig.ts:35-43` registers `skin.config.open / allow / lock / ask / inherit / depth / reset /
  default / make`. They are named in the framework help (`framework/assets/help/framework.json:1701`) and move with
  the skin-config service.
- `theme-manager.open`, `theme-editor.open`, `skin-editor.open`, `skin-editor.pick`, `token-registry.open`: no
  caller outside the plugins.
- `chrome.*`: none of the four registers or depends on a `chrome.*` action. `theme-manager` only reuses the
  framework's `CHROME_PICK_DIALOG` (`web/ThemeManager.tsx:7,190`). `framework/react/components/ChromeContext.tsx:190`
  uses `skin.restore.ask`, which the settings library registers itself (`framework/libs/settings/index.tsx:1104`).
- control@1: no control target points at these plugins. `skin-editor` only reads the registry's control set
  (`server/__init__.py:325`).

### Settings and the Appearance panel

- `AppearancePanel` is framework code (`framework/libs/settings/index.tsx:626`) and is drawn on the framework's own
  Appearance tab (`:1201`). `theme-manager` only shows a second copy under Settings → Plugins → Themes
  (`web/index.tsx:55`). Nothing is lost there.
- Each plugin's Settings → Plugins sub-tab and its `settings` asset (`assets/settings/default-<folder>.json`) go
  with it. `skin-gallery` keeps four settings in its data folder (`skin-gallery.mjs:119`); `theme-editor` keeps two
  runtime settings (`web/index.tsx:28-31`). No outside reader.

### uiEditor clash logic

`framework/core/engines/plugins.ts:253-255` reports an info-level `ui-editor` conflict when more than one enabled
plugin edits the same kind. Today `theme` is claimed by all four plus `claude-handoff`, and `style` by `theme-editor`,
`skin-editor` and `claude-handoff`. The logic is generic and names no plugin. Removing these four only shortens the
conflict list; no code relies on the conflict being there.

### appearance@1 / app-look@1 documents

- All writes to the look documents go through `framework/cli/skins.mjs` or the runtime. The plugins hold no second
  copy (`skin-gallery/server/__init__.py:3-5`).
- `theme-manager`, `theme-editor` and `skin-editor` register themes and skins saved in their data folders as
  imported assets on start (`theme-manager/web/index.tsx:22-35`, `theme-editor/web/ThemeEditor.tsx:58`,
  `skin-editor/web/SkinEditor.tsx:157`), so a look document can name one of those ids. On this VPS there are none:
  `/opt/axf/.axf-console/plugins/` has no `theme-manager`, `theme-editor` or `skin-gallery` folder, and `skin-editor`
  holds one session and no exported skin. No look document can be pointing at a plugin-saved asset here.
- `framework/core/engines/token-registry.mjs:48` keeps the settings key `axf.skin-editor.vars`. That is a framework
  key named after the plugin, not a dependency on it; leave it.

### Data files and Postgres

- Data folders: `.axf-console/plugins/<folder>` for each (`plugin.json` `lifecycle.dataDir`). Live content on this
  VPS: only `skin-editor/current.json` and `skin-editor/sessions/view_build-orchestrator.json`.
- No plugin has a Postgres table of its own. The axf-data service mirrors every console plugin data folder into the
  namespace `plugins/<folder>` (`services/axf-data/compose.yaml:49`, `services/axf-data/main.py:12`). After removal
  the mirrored `plugins/skin-editor` rows are left behind; harmless, clean up if wanted.
- `framework/spec/fixtures/data-store-migration.json:242-243` lists `theme-manager` and `skin-gallery` as writers of
  the shared appearance document. That is a description in a fixture; both write through `skins.mjs`.

### Other apps, deploy, services

- axHub web: one placeholder string, `apps/axhub-web/src/views/Users.tsx:128` (`console.plugin.theme-manager`), and
  the same in `apps/console-web/plugins/axhub-users/web/Users.tsx:128`. Cosmetic.
- `apps/walkthrough-studio/src/studio/seed.ts:96`: a narration line that says "theme-manager". Cosmetic.
- `apps/expenses/…/accounts.decl.ts:151,302-316` and `peel.manifest.json:91`: a different product's own
  `theme-manager`, unrelated to this plugin.
- `deploy/` and `services/`: no reference to any of the four.
- The vendored framework copies under `apps/*/src/axf/` only repeat the framework lines above.

### CI checks

| Check | Depends on the plugins? | Evidence |
|---|---|---|
| `framework/spec/check-skin.mts`, `check-skin-coverage.mjs`, `check-skin-switch.mts`, `check-skin-config.mjs`, `check-skins-config-cli.mjs`, `check-look-migration.mts` | No | They test the framework engines and `skins.mjs`; no plugin folder is named (`.github/workflows/android.yml:348-362`). |
| `apps/console-web/scripts/theme-swap.mjs` | No | Drives Settings → Appearance by the framework's `settings-slot:*` anchors (`:42-80`); names no plugin. |
| `framework/spec/check-token-registry.mjs` | **Yes, clean-up needed** | `framework/spec/token-manifest-baseline.json:11` lists `theme-editor` and `theme-manager`; `framework/cli/token-registry.mjs:260` fails on a name that is no longer a plugin folder. |
| `apps/console-web/scripts/lazy-loader-check.mts` | **Yes, clean-up needed** | `:86` against `lazyEngine.ts:57` (`skin-gallery`). |
| `framework/spec/check-page-toolbar-voice.mts` | **Yes, regenerate** | `framework/spec/fixtures/page-toolbar-voice.json` holds 62 lines for these plugins' toolbars; rerun with `--write`. |
| `framework/spec/check-json-data-writes.mjs` | No | `json-data-writes.baseline.json:53-54` names `skin-editor` and `skin-gallery`; a removed plugin's line is allowed (`framework/cli/plugin-lifecycle.mjs:52-55`). |
| Plugin self-tests | No | Found by glob (`android.yml:465-479`), so they go with the folders. |
| `plugin-gear.e2e.mjs`, `check-console-commands.mts`, `check-builds-live.mjs`, and the tests of `plugins-menu`, `plugin-update`, `whats-shipped`, `fable-rebuilds`, `skin-gallery` | No | They use "theme-manager" / "theme-editor" as sample strings, not as a live folder. `plugin-gear.e2e.mjs:34` keeps a stale skip entry worth deleting. |

### Docs

Each plugin's lines in `CLAUDE.md`, `_claude/memory/STATUS.md` and `apps/console-web/plugins/README.md` are listed
in its `lifecycle.mentions`; `uninstall.mjs --all` removes them. `framework/spec/PORTING.md:173` and the notes in
`framework/plan/plan.json:4502,4528`, `framework/catalog/status.json:2350` and `tracker.json:497` mention
`skin-editor` in build history and can stay.

## Suggested order

1. `theme-editor` and `skin-editor`: remove any time (`uninstall.mjs --all`), with the baseline and fixture clean-up.
2. `theme-manager`: first move the skin-config service and routes to console core (and decide on `/skins/*`), then
   remove it and the help entry.
3. `skin-gallery`: remove with the `KNOWN_BANNERS` edit, once it is settled whether skins still need a REST / MCP
   surface (see "Read this before removing all four").
