# Plugin removal check, step s6: notes-browser, notes-tasks, todo-manager, voice-notes

Report only. No code, plugin or data was changed. Audited at `96e5dfb33` (main, Nov 28 2026).

Scope searched: `framework/`, `apps/console-web/` (server, src, scripts, every other plugin), `deploy/`, `services/`,
`apps/phone-connect`, `apps/voicevault`, the other apps, `.github/workflows/`. History folders (`changes/`, `sessions/`,
`_claude/builds/`, `_claude/handoff/`) and the baked framework copies (`apps/*/src/axf/`) name these plugins but are
snapshots, not dependencies.

## Verdicts

| Plugin | Verdict | What depends on it | What to move |
|---|---|---|---|
| notes-browser | **MOVE FIRST** | 1. `framework/cli/project_seed_stores.py` loads the plugin's `server/store.py` by path to write the test project's notes. 2. MD Studio's Notes scope reads and saves through the capability `axf.notes@1`, which only this plugin provides (optional there: the scope hides). 3. Plan Studio 2.0 note links open `nav:notes`, this plugin's page. 4. Home's "Recent notes" card suggestion reads its `notes` command (drops out on its own). | `server/store.py` (`NotesStore`) and the `axf.notes@1` provider → the console server, next to `data_store.py` (`apps/console-web/server/notes_store.py`), so project-seed and MD Studio keep working. Then repoint or drop Plan Studio's `nav:notes` link. The notes themselves stay on the hub. |
| notes-tasks | **MOVE FIRST** (SAFE if the one-item-type notes and tasks build is cancelled) | Not a plugin: no `plugin.json`, no web or server code, nothing imports it. It is a design and schema folder. CI runs its `test.mjs` by path, and `framework/spec/PORTING.md` plus the open thread (PR #545, "next: engine step per DESIGN.md") point at its `DESIGN.md` and schema as the design of the replacement for todo-manager and the AmberX notes store. | `DESIGN.md` → `framework/spec/NOTES-TASKS.md`; `schema/notes-tasks.schema.json` → `framework/schemas/`; `test.mjs` → `framework/spec/check-notes-tasks-schema.mjs`; update the CI step and the PORTING.md row to the new paths. If the build is cancelled: delete the folder and CI lines 249-250 together. |
| todo-manager | **MOVE FIRST** | 1. `framework/cli/project-seed.mjs` and `project_seed_stores.py` load the plugin's `server/model.py` by path and write into its data folder; without it the whole seed run fails, not only the to-do part. 2. Plan Studio 2.0 to-do links (its default link type) open `todo-manager.open`. 3. Its `store.json` is the source the notes-tasks design imports (`importTodoStore`); the default uninstall deletes it. | `server/model.py` (todo-store@1 `Store`) → `framework/python/axf_server/todo_store.py`, or cut the to-do step out of project-seed. Export or copy `.axf-console/plugins/todo-manager/` (`store.json`, `projects/*`) before any uninstall. Repoint or drop Plan Studio's to-do link. |
| voice-notes | **KEEP** | Voice Vault (Android, built and tested in CI) is the listener for this plugin's setup: it reads `settings/voice-notes.json` and the `voice-notes/lists` table on axHub and can only show them. This plugin is the only place the triggers, lists and questions are edited, and the only console page that lists the saved notes. No code outside the folder imports it. | Nothing if kept. To remove it anyway: first give the setup editor a new home (Voice Vault's own Voice notes screen, or a console Settings tab) or retire the voice notes feature in Voice Vault. The hub data stays either way. |

## Checked for all four and found nothing

- **`deploy/`, `services/`, `apps/phone-connect`, `apps/console`, `apps/console-droid`, `apps/axhub-android`,
  `apps/expenses`, `apps/demo`, `apps/console-web/server`**: no reference to any of the four folders, their routes,
  `AXF_TODO_DIR` or their data.
- **Web imports**: no file outside a plugin's folder imports from it. The console finds plugins by glob
  (`apps/console-web/src/plugins.ts:64`, `apps/console-web/server/main.py:1343`), so a missing folder is not a build error.
- **Routes** (`/api/plugins/notes-browser/*`, `/api/plugins/todo-manager/*`): only each plugin's own web code calls
  them. voice-notes has no server part.
- **MCP tools, CLI, control@1 targets**: the three real plugins only declare `commands: { auto: true }`, so their
  commands exist only while the folder does; no catalog file in the repo lists them. The control@1 targets
  `amberx.items` and `amberx.lists` (notes, to-dos, tasks by voice) belong to token-control
  (`apps/console-web/plugins/token-control/lib/amberx-core.gen.mjs:1-5`), not to any of these four. The `voice-notes`
  string in `framework/schemas/control.json:2228`, `framework/core/engines/control-rules.mjs:113` and
  `framework/spec/CONTROL.md:60` is the name of a protected AmberX system list, not this plugin.
- **Notify types**: none declared by any of the four.
- **Nav links**: each plugin adds its own menu entries from its own `web/menu.ts`; no host nav asset names them.
  Voice Vault's `voice-notes` nav entry (`apps/voicevault/app/src/main/assets/axf/assets/nav-menu/voice-nav.json:32-35`)
  is its own native screen.
- **Postgres tables** (`services/axf-data/tables.py`): no table belongs to any of the four. The `notes` table
  (`tables.py:483-511`, registered at `:762` and `:793`) holds the hub's `_shared/_claude/notes/**` and
  `_shared/_claude/{memory,rules,instructions,project-notes}/**` files (`framework/schemas/data-store-paths.json:81-94`);
  axHub memory writes and claude-sync also write it (`framework/spec/DATA-INVENTORY.md:186`). It stays whatever happens
  to notes-browser. `todo_items` / `todo_projects` are only a planned mapping (`framework/spec/DATA-INVENTORY.md:158`);
  there is no such table. Voice notes data has no table and no path rule: it lives on axHub's data server
  (`amberx-axf` project, `settings/voice-notes.json`, `voice-notes/`).
- **Other tests that only use the names as sample strings** (they do not read the folders, nothing to do):
  `framework/spec/check-card.mjs:52`, `framework/spec/check-plugintheme.mts:13`, `framework/spec/check-banner-hide.mts:114`,
  `framework/spec/check-build-rules.mjs:63` and `fixtures/build-rules.json:164`, `framework/spec/check-build-id.mjs:30-64`,
  `apps/console-web/plugins/plugin-update/test.mts:12-33`, `apps/console-web/plugins/context-menu-designer/test.mts:89-103`,
  `apps/console-web/plugins/plugin-manager/server/test_lazy.py:33-34`, `apps/console-web/plugins/md-studio/test.py:97`
  (it registers its own stand-in for `axf.notes@1`).
- **Per-plugin tests in CI** (`test.py`, `toolbar.test.mjs`, `test.mts`) are found by glob
  (`.github/workflows/android.yml:465-479`), so they disappear with the folder. `notes-tasks/test.mjs` is the exception
  (below).

## Evidence

### notes-browser

| What | Where |
|---|---|
| Framework CLI loads the plugin's store by path (unmarked line, hard dependency) | `framework/cli/project_seed_stores.py:68` (`_load(..., PLUGINS / "notes-browser" / "server" / "store.py")`), used by `seed_notes` `:67-79`; called from `framework/cli/project-seed.mjs:302-309` |
| Capability it provides | `apps/console-web/plugins/notes-browser/plugin.json` (`service:axf.notes@1`), `server/__init__.py:95-122` |
| MD Studio consumes it (optional) | `apps/console-web/plugins/md-studio/plugin.json:22-24`, `server/__init__.py:30`, `server/store.py:114-118, 261, 291, 428-441` |
| Plan Studio 2.0 note link opens its page | `apps/console-web/plugins/plan-studio-2/web/api.ts:151` (`'nav:notes'`) |
| Home card suggestion (only offered while the plugin is registered) | `framework/core/engines/card-rules.mjs:439-441` |
| Data: notes are hub files, not plugin data; uninstall leaves them | `apps/console-web/plugins/notes-browser/hooks.mjs:5-8`; path map `framework/schemas/data-store-paths.json:81-90`; writers list `framework/spec/fixtures/data-store-migration.json:199-216` |
| CI files that must change in the removal PR | `framework/spec/token-manifest-baseline.json:9` (a listed folder that is not a plugin fails `framework/cli/token-registry.mjs:258`, run at `android.yml:350`); `framework/spec/fixtures/page-toolbar-voice.json:610-…` (`notes`, `notes.note` buttons; regenerate with `check-page-toolbar-voice.mts --write`, compared at `:77`, run at `android.yml:333`) |
| Harmless leftovers | `framework/spec/chrome-baseline.json:12` (ratchet, only shrinks); `framework/catalog/status.json:2422`; `_claude/shared/notes/INDEX.md:6` |

Note: MD Studio is also on the removal list. If both go, nothing in the console shows or edits the notes vault; the
notes stay on the hub (axHub memory). The framework's project-seed dependency remains either way.

### notes-tasks

| What | Where |
|---|---|
| Folder holds only a design, a schema and a schema test | `apps/console-web/plugins/notes-tasks/DESIGN.md`, `schema/notes-tasks.schema.json`, `test.mjs` |
| The lifecycle tool does not see it as a plugin | `node framework/cli/plugin-lifecycle.mjs uninstall notes-tasks --all --dry-run` → "plugin code already gone", 0 mentions |
| CI runs its test by path (deleting the folder alone turns main red) | `.github/workflows/android.yml:249-250` |
| Still the reference for planned work | `framework/spec/PORTING.md:40`; `_claude/THREADS.md:94` (PR #545 open, next: engine step) |
| Nothing reads the schema at run time | no reference to `notes-tasks@1` or `notes-tasks.schema.json` outside the folder, PORTING.md and build history |

### todo-manager

| What | Where |
|---|---|
| Framework CLI loads the plugin's model by path (unmarked line, hard dependency) | `framework/cli/project_seed_stores.py:47`, used by `seed_todos` `:43-64` |
| Framework CLI writes into the plugin's data folder; fails when it is gone | `framework/cli/project-seed.mjs:53-55` (`fail('the to-do manager plugin is not installed …')`), reached from `seedStores` `:303`, status `:357`, purge `:386` |
| Plan Studio 2.0 to-do links | `apps/console-web/plugins/plan-studio-2/web/api.ts:149` (`'todo-manager.open'`), link form defaults to to-do at `web/ui.tsx:392-396` |
| Data: one store per project in the plugin's data folder; uninstall removes it | `apps/console-web/plugins/todo-manager/server/__init__.py:39-40`, `hooks.mjs:6` ("removing the Todo manager data (every list and entry)"); inventory `framework/spec/DATA-INVENTORY.md:158` |
| Planned import of that store | `framework/spec/PORTING.md:40` ("the todo-store@1 import mapping") |
| CI files that must change in the removal PR | `framework/spec/token-manifest-baseline.json:12`; `framework/spec/fixtures/page-toolbar-voice.json:1051-1096` (`todo-manager`, `todo-manager.selection` buttons) |
| Harmless leftovers | `apps/console-web/src/assets/help/console.json:258` and `_claude/builds/help-src/console.py:46` (help entry for a screen that is gone); `framework/spec/DESIGN-LANGUAGE.md:150` |

### voice-notes

| What | Where |
|---|---|
| Where the plugin keeps everything (axHub, shared with the listener) | `apps/console-web/plugins/voice-notes/web/core.ts:15-19`, `uninstall.mjs` header, `hooks.mjs:5` |
| Voice Vault reads the same files | `apps/voicevault/app/src/main/kotlin/ai/amberx/axf/voicevault/notes/NotesModel.kt:19-20`, `NotesHub.kt:33-37, 87-119`, `NotesData.kt:9-10` |
| Voice Vault cannot edit the setup; it sends the user to this plugin | `apps/voicevault/app/src/main/kotlin/ai/amberx/axf/voicevault/views/VoiceNotesView.kt:35-36, 50, 56, 81`; `apps/voicevault/README.md:27` |
| Voice Vault is built and tested in CI | `.github/workflows/android.yml:584-586` (its `NotesRulesTest` mirrors the plugin's `core-check.mts`: `apps/voicevault/app/src/test/kotlin/ai/amberx/axf/voicevault/notes/NotesRulesTest.kt:11`) |
| AmberX notes project the same hub folder as a read-only list (no dependency on the plugin code) | `apps/console-web/plugins/token-control/lib/amberx-core.gen.mjs:634-635` |
| If removed anyway, CI files that must change | `framework/spec/token-manifest-baseline.json:12`; help entry `apps/console-web/src/assets/help/console.json:264` |

## Gaps in the removal tooling this audit found

- `node framework/cli/plugin-lifecycle.mjs check <folder>` reports notes-browser, todo-manager and voice-notes as
  "clean", and `uninstall --all --dry-run` would strip only the marked comment lines in `project_seed_stores.py` and
  `project-seed.mjs`. The two loader lines (`project_seed_stores.py:47` and `:68`) carry no marker and would be left
  pointing at deleted files, so `project-seed.mjs seed` would fail. A removal build cannot rely on the uninstaller
  alone for these two plugins.
- The uninstaller does not edit `framework/spec/token-manifest-baseline.json` or regenerate
  `framework/spec/fixtures/page-toolbar-voice.json`; both are compared in CI and need a manual update in the same PR.
- Not run here (heavy or out of scope for a report step): `help-coverage.mjs --check` and
  `glossary-index/catalog.mjs --check` after a trial removal. Both are rebuilt from the registries, so they are
  expected to need a regenerate step, not a code change; a removal build should confirm.
