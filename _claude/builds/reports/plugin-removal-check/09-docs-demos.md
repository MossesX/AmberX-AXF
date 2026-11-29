# Plugin removal check, step s9: docs and demos

Build `plugin-removal-check`, step s9. Report only: no code, plugin or data was changed.
Audited at main `96e5dfb33` (Nov 28 2026). Plugins: `demonstration-designer`, `molly-guide`, `glossary-index`,
`ref-links`, `md-studio` (all under `apps/console-web/plugins/`).

## Verdicts

| Plugin | Verdict | What depends on it | What to move / do first |
|---|---|---|---|
| `demonstration-designer` | **SAFE** | No import, route call, MCP call, action or nav link from outside its folder. Its capability `service:demonstrations@1` has one reader, `glossary-index` (found by capability, optional, also on this list). One tagged CI step runs its own test. | Nothing to move. Remove with the shared cleanup below. Live data is 32 kB (saved demos and pitch facts) and goes with the plugin. |
| `molly-guide` (Gizmo guide) | **MOVE FIRST** | The Gizmo and Molly agent add-ons in `agent-manager` (not on the removal list) answer "show me how" with `walkthrough@1` blocks, and their prompts say the console's walkthrough guide plays them. This plugin is that guide: the floating player, `POST /ask`, `GET /walkthroughs`, the `gizmo.*` / `molly.*` actions and Help → "Ask Gizmo to show me…". No other code plays a walkthrough once `glossary-index` and `demonstration-designer` (the only two other players) are gone. No file outside the folder imports it. | Move the `walkthrough@1` player (`web/walkthrough.ts` plus the window in `web/index.tsx`) and the `/ask` + `/walkthroughs` routes into `agent-manager`, which owns the Gizmo add-on. If Brett drops "Gizmo shows me" instead, it is SAFE once the walkthrough skill is taken out of the two add-ons and the two prompt texts below are reworded. |
| `glossary-index` | **SAFE**, with one rule to retire | No import, route call, MCP call, action or nav link from outside its folder; `service:glossary@1` has no reader. What names it: one tagged CI step (`test.mts` + `catalog.mjs --check`), the build rule id `glossary-catalog` in the framework's build-rules registry, the standing rule in `_claude/rules/RULES.md` (Nov 7: the orchestrator updates the catalog on every build), and `gate`'s `lifecycle.mentions` entry for `terms.json`. The `build-hook@1` listener is found by scanning manifests, so it stops by itself. | Nothing to move. Brett has to retire the Nov 7 catalog rule in the same build, and the `glossary-catalog` rule has to leave the build-rules registry (four files, below). Removing it also removes the only screens for demonstrations, books, clips and docs (Demonstration Designer view, Book Builder, the player): the four asset types and `demo-rules.mjs` stay valid in the framework but nothing produces or plays them. |
| `ref-links` | **SAFE** | The link drawing itself is framework code (`RefText`, `engines/refs.mjs`) and stays. The plugin only adds build, PR, plugin and agent targets through `addRefSource`, plus a settings tab. `RefText` is drawn by `codebase-changes` and `main-build-status`, both on the removal list. `service:ref-links@1` has no reader. Three tagged CI lines run its tests. | Nothing to move. If either `codebase-changes` or `main-build-status` is kept, their text still links screens, settings and plugins from the search index; only build, PR and agent mentions go back to plain text. |
| `md-studio` | **SAFE** | Nothing. No import, service, action, MCP call or nav link from outside. It is a reader of `axf.notes@1` (from `notes-browser`), never a provider. No CI line names it; its tests are found by glob. | Nothing to move. The Markdown files it edits (repo, hub, notes) are not its data and stay. |

No Postgres table exists for any of the five. `glossary_terms` and `glossary_changes` appear only as a planned mapping in
`framework/spec/DATA-INVENTORY.md:149`; no SQL in the repo creates them.

## Shared cleanup for any of the five

These are not dependencies, but CI fails after a removal until they are done.

- **Help ratchet.** `framework/spec/help-coverage.json` holds console-web `covered: 1198`, `written: 499`.
  `ratchetErrors` fails when either count falls (`framework/core/engines/help-rules.mjs:282-283`) and `--update` never
  lowers it (`framework/cli/help-coverage.mjs:9`), so the file has to be edited by hand. Help targets that go:
  demonstration-designer 79, glossary-index 84, md-studio 46, molly-guide 11, ref-links 6.
- **Toolbar voice inventory.** `framework/spec/fixtures/page-toolbar-voice.json` carries 30 lines for
  demonstration-designer, 15 for glossary-index, 12 for md-studio. The check compares it to the shipped toolbar assets
  (`framework/spec/check-page-toolbar-voice.mts:77`); regenerate with `--write`.
- **Token manifest baseline.** All five are in the `exempt` list (`framework/spec/token-manifest-baseline.json:8-11`).
  A listed folder that is no longer a plugin is a failure (`framework/cli/token-registry.mjs:260`).
- **Count baselines** (stale entries are tolerated, lower them anyway): `framework/spec/json-data-writes.baseline.json:29-30`
  (demonstration-designer), `:35-37` (glossary-index), `:40` (molly-guide);
  `framework/spec/chrome-baseline.json:10-11` (md-studio); `framework/spec/pipeline-status-file.baseline.json:11`
  (glossary-index `terms.json`).
- **Tagged lines.** `plugin-lifecycle.mjs uninstall --code` strips every line tagged `axf-plugin:<folder>` in the files a
  plugin lists in `lifecycle.mentions` (`framework/cli/plugin-lifecycle.mjs:191-200`). That covers the CI lines below and
  the lines in `_claude/memory/STATUS.md`, `_claude/THREADS.md`, `_claude/rules/RULES.md` and
  `apps/console-web/plugins/README.md`.
- **Plugin tests.** `test.py`, `test.mts` and `toolbar.test.mjs` are found by glob
  (`.github/workflows/android.yml:465-475`), so those need no edit.

## Evidence

### demonstration-designer

- Manifest: provides `view:demonstration-designer`, `settings-tab:demonstration-designer`, `service:demonstrations@1`;
  data in `.axf-console/plugins/demonstration-designer`; env `AXF_DEMO_DESIGNER_DIR`, `AXF_FFMPEG`
  (`apps/console-web/plugins/demonstration-designer/plugin.json`).
- Only reader of `service:demonstrations@1`: `apps/console-web/plugins/glossary-index/catalog.mjs:283-295` (scans
  manifests for the capability, never the folder name).
- Outbound only: it imports the framework engine (`demonstration-designer/demos.mjs:29`) and reads the optional
  `axf.speech@1` service (`demonstration-designer/server/__init__.py:306`, `:327`).
- CI: `.github/workflows/android.yml:241-242` (tagged `axf-plugin:demonstration-designer`).
- Nav: its own menu entries only, Plugins → Demonstration Designer and Help → "Pitch a demo…"
  (`demonstration-designer/web/menu.ts`). The `demo-designer` view id belongs to `glossary-index`
  (`glossary-index/web/index.tsx:315`), not to this plugin.
- Docs: `apps/console-web/plugins/README.md:78`; `framework/spec/DATA-INVENTORY.md:159`.
- Searched for and not found outside the folder: `demonstration_designer` MCP tool calls, `pitch.*` actions,
  `?axf-demo=` links, `/api/plugins/demonstration-designer`, `nav:demonstration-designer`.

### molly-guide

- Manifest: provides `tab:molly.walkthrough`, `settings-tab:molly-guide`; data in `.axf-console/plugins/molly-guide`
  (one file, `walkthroughs.json`, 8 kB live).
- Server: `POST /ask` and `GET /walkthroughs` (`molly-guide/server/__init__.py:103`, `:108`); it asks Gizmo through
  `axf.agents@1` (`:115`).
- Web: registers `gizmo.ask`, `gizmo.replay`, `gizmo.next`, `gizmo.prev`, `gizmo.close` and the `molly.*` aliases
  (`molly-guide/web/index.tsx:226-233`); Help → "Ask Gizmo to show me…" and "Replay the last walkthrough"
  (`molly-guide/web/menu.ts`).
- The dependency: the agent add-ons promise this player.
  - `apps/console-web/plugins/agent-manager/addons/gizmo/addon.json:29`, `:89`, `:408` ("the console's walkthrough
    guide plays them in a floating window").
  - `apps/console-web/plugins/agent-manager/addons/molly/addon.json:28`, `:84` (skill `molly.walkthrough`), `:87`,
    `:406`.
  - `apps/console-web/plugins/agent-manager/test.py:122` asserts `walkthrough@1` is in Molly's system prompt.
- Other walkthrough players, both on this list: `glossary-index/web/player.tsx:98` and the Demonstration Designer stage
  (`demonstration-designer/server/__init__.py:198`). No player exists in `framework/` or `apps/console-web/src`.
- Text that names the plugin (reword, not code): `framework/assets/job-type/amberx-walkthrough.json:44`,
  `apps/console-web/plugins/agent-swarm/agents/skills/walkthroughs.md:8`,
  `apps/console-web/plugins/agent-swarm/agents/notes/rhonda.md:1`, `framework/spec/PORTING.md:339-343`,
  `apps/console-web/plugins/glossary-index/terms.json:19`.
- Walkthrough tooling: `apps/walkthrough-studio` has no reference to this plugin. Nothing in `services/`, `deploy/`,
  `apps/molly/src` or `apps/axhub-web/src` calls `/api/plugins/molly-guide`; the plugin's own header says AmberX reaches
  Gizmo through `/ask`, but no caller is in this repo.
- CI: no named line; tests run by glob.

### glossary-index

- Manifest: provides `view:glossary-index`, `view:demo-designer`, `view:book-builder`, two dialogs,
  `tab:glossary-index.player`, `settings-tab:glossary-index`, `service:glossary@1`; `buildHooks: build-hooks.mjs`
  (`glossary-index/plugin.json:494`); data in `.axf-console/plugins/glossary-index` (live: `catalog.json` +
  `changes.json`, 2.7 MB); env `AXF_GLOSSARY_DIR`.
- CI: `.github/workflows/android.yml:237-238` runs `test.mts` and `catalog.mjs --check` (tagged
  `axf-plugin:glossary-index`). `coverage.json` (`generic: 384`) is read only by `catalog.mjs` inside the folder.
- Build hook: listeners are discovered from each `plugin.json` (`framework/cli/build-hooks.mjs:52-58`); nothing names
  this one. `glossary-index/build-hooks.mjs` only calls its own `writeCatalog`.
- Build rule `glossary-catalog` in the framework registry:
  - `framework/core/build-rules.mjs:40` (fixer id list)
  - `framework/schemas/build-rules.json:42`
  - `framework/cli/build-rules-migrate.mjs:98` (`check: 'store:glossary-catalog', autofix: 'glossary-catalog'`)
  - `framework/spec/BUILD-RULES.md:41`, `:85`
  - No fixer file implements it (`apps/console-web/plugins/gate/fixers/` has none) and the runner treats the check as
    "runs in its own place" (`apps/console-web/plugins/gate/build-rules-runner.mjs:41`, `:52-59`), so today it is a
    name with no runner. It still has to leave the registry, the schema, the mirrored `apps/*/src/axf` copies and the
    regenerated fixtures.
- Standing rule: `_claude/rules/RULES.md:52` (tagged `axf-plugin:glossary-index`): the orchestrator updates the
  glossary, index and catalog on every build. Removing the plugin ends that rule; this needs Brett's word.
- `gate` lists `apps/console-web/plugins/glossary-index/terms.json` in its `lifecycle.mentions`
  (`apps/console-web/plugins/gate/plugin.json:48`); drop the entry. A missing mention file is skipped, not a failure
  (`framework/cli/plugin-lifecycle.mjs:195`).
- Asset types and engine (stay in the framework, used without the plugin):
  - `framework/core/engines/demo-rules.mjs` is imported by `framework/core/validate.ts:18`,
    `framework/cli/build-engine.mjs:20`, `framework/core/types.ts:699-702`, `framework/core/index.ts:35`.
  - `framework/spec/check-demo.mts` (CI `.github/workflows/android.yml:376`) reads only framework files; it uses the
    strings `glossary-index-demos` and `view:glossary-index` as fixture values (`:75`, `:93`, `:155`, `:161`) and passes
    without the plugin.
  - Runtime callers of the generator and planners are only `glossary-index/demos.mjs:28`, `glossary-index/docs.mjs:30`
    and `demonstration-designer/demos.mjs:29`.
- Starter assets only this plugin reads (`glossary-index/demos.mjs:61`): `framework/assets/demonstration/what-is-an-asset.json`,
  `framework/assets/book/getting-started.json` (its item `plugin:glossary-index` at `:18` becomes a dead entry id),
  `framework/assets/docs/getting-started-docs.json`. They stay valid assets with no screen.
- Walkthrough tooling: the plugin calls out to `framework/cli/agent-job.mjs amberx-walkthrough`
  (`glossary-index/demos.mjs:210`); nothing calls back in.
- Data store: `framework/schemas/data-store-paths.json:165` uses `plugins:glossary-index/index.json` as an example
  path only (no code reads it); `framework/spec/DATA-INVENTORY.md:149` is the planned table mapping.
- Other text: `apps/console-web/scripts/status-table-shots.mjs:51` (a sample row label).
- Searched for and not found outside the folder: `glossary@1` readers, `/api/plugins/glossary-index`, `glossary_index`
  MCP calls, `demo.generate` / `book.open` action use, `nav:glossary-index`, `nav:demo-designer`, `nav:book-builder`,
  help stubs in `framework/assets/help`.

### ref-links

- Manifest: provides `settings-tab:ref-links`, `service:ref-links@1`; keeps no data (`ref-links/hooks.mjs`).
- Framework side that stays: `framework/react/components/RefText.tsx` (installs the context menu and the `refs.open`,
  `refs.window`, `refs.review`, `refs.build` actions itself, `:106-123`) and `framework/core/engines/refs.mjs`;
  CI `.github/workflows/android.yml:139` (`check-refs.mjs`) reads framework fixtures only.
- What the plugin adds: `addRefSource('ref-links.server', …)` fed from its own `/targets` route
  (`ref-links/web/index.tsx:26-33`). It is the only caller of `addRefSource` in the repo.
- `RefText` users outside the plugin:
  - `apps/console-web/plugins/codebase-changes/web/ui.tsx:3`, `:88`, `:96`, `:131`, `:197`, `:238`
  - `apps/console-web/plugins/main-build-status/web/index.tsx:20`, `:107`
  - Both import it from the framework, not from this plugin.
- `service:ref-links@1`: read only by its own test (`ref-links/server/test_ref_links.py:101`).
- Outbound only: `console-commands@1`, `axf.agents@1`, `ui-review@1` (`ref-links/server/__init__.py:57`, `:72`, `:84`).
- CI: `.github/workflows/android.yml:235-236` and `:445` (a hard-coded test path inside a multi-line step; all three
  tagged `axf-plugin:ref-links`, so the uninstaller strips them).
- Docs: `framework/spec/DATA-STORE.md:433`. The `banner-ref-links` hits in `framework/spec/fixtures/refs.json` are a
  build id used as sample text, not the plugin.

### md-studio

- Manifest: provides `view:md-studio`, `settings-tab:md-studio`; optional `service:axf.notes@1`; data in
  `.axf-console/plugins/md-studio` (kept versions only; no folder on the live VPS yet); env `AXF_ROOT`,
  `AXHUB_PROJECTS_DIR`, `AXF_MD_STUDIO_DATA_DIR`.
- Outbound only: `plugin_services.get("axf.notes@1")` (`md-studio/server/__init__.py:30`).
- Outside mentions, none of them a dependency:
  - `apps/console-web/plugins/notes-browser/test.py:118-119` uses the string `console:md-studio` as a sample author.
  - `framework/spec/check-builds-live.mjs:204`, `:210`, `:221`, `framework/spec/gen-fixtures.mts:230` and
    `framework/spec/fixtures/control.json:181`, `:1110` use `md-studio` as a sample build / plan id.
  - `framework/spec/fixtures/data-store-migration.json:201` lists it as a writer of notes; `framework/spec/BUILDS.md:244`
    mentions it in prose.
- CI: no named line; `test.py`, `test.mts`, `toolbar.test.mjs` run by glob.
- Searched for and not found outside the folder: `md-studio.open` / `.edit` / `.context` action use, `md_studio` MCP
  calls, `/api/plugins/md-studio`, `nav:md-studio`.

## How this was checked

`git grep` for each folder name, capability id, route prefix, MCP tool prefix, action id, env var and table name across
the repo, leaving out the plugin's own folder, history folders (`changes/`, `sessions/`, `_claude/`) and the mirrored
framework copies (`apps/*/src/axf`, `apps/phone-connect/.../axf`), which repeat `framework/` line for line. Live data
sizes were read from `/opt/axf/.axf-console/plugins/`. No test or build was run; nothing was executed against the
plugins.
