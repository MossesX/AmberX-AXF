# Plugin removal check: can these 38 plugins go?

Build `plugin-removal-check`, main report (step s11). **Report only: no plugin, code, data or store was changed.**
Checked on main at `96e5dfb33` (Nov 28 2026).

## Result

| Verdict | Count | Plugins |
|---|---|---|
| **SAFE** | 23 | feature-matrix, session-checkin, feature-assist, claude-handoff, build-breaker, main-build-status, whats-shipped, theme-editor, skin-editor, skin-gallery, plugin-update, plugins-menu, changes-grid, demonstration-designer, fable-rebuilds, glossary-index, ref-links, md-studio, axhub-handoff, activity, basic-filter, project-wizard, context-menu-designer |
| **MOVE FIRST** | 12 | codebase-changes, agent-slots, ai-assistant, builds-page, merge-queue-view, shipped-features, notes-browser, notes-tasks, todo-manager, theme-manager, plugin-manager, molly-guide |
| **KEEP** | 3 | voice-notes, status-styles, snapshot-manager |

SAFE means no kept code depends on it. It does not mean "delete the folder and CI stays green": almost every removal
needs the same small list clean-up in the same PR (see "Shared clean-up"), and four of the SAFE ones need a step on
the VPS before the folder goes (see "Host steps first").

"Kept" means not on this list of 38. A dependent that is itself on the list is named but does not change a verdict.

## How this was checked

Two passes, and they agree on every row.

1. **Ten deep audits**, one per plugin group (steps s1 to s10 of this build). Each read the code, the callers and,
   where it matters, the live VPS state. Their fragments are in `_claude/builds/reports/plugin-removal-check/`.
   All ten sibling branches were reachable (`git fetch`, read only), so the verdicts and evidence in the table come
   from them. Commits read: s1 `f07d275b1`, s2 `a0ead693a`, s3 `d157e007b`, s4 `376a4e99a`, s5 `8d0acf475`,
   s6 `37802a1e9`, s7 `e33ecc8c6`, s8 `cbbc54a89`, s9 `43615c6b1`, s10 `a64a16360`.
2. **One repo-wide cross-check** for all 38 ids, run in this step (`git grep` over tracked files). For each id:
   the folder under `apps/console-web/plugins/`, its `plugin.json` (`requires`, `provides`, `lifecycle.dataDir`),
   every mention of the id outside its own folder split by area (`framework/`, console core, other plugins, other
   apps, `deploy/`, `services/`, `.github/workflows/`, `.claude/`, `services/axf-data/tables.py`,
   `framework/schemas/data-store-paths.json`, `CLAUDE.md` and the two rules files), its `axf-plugin:<id>` doc
   markers, and every capability name it provides. History and snapshot folders (`changes/`, `sessions/`,
   `_claude/builds/`, `_claude/handoff/`, `_claude/memory/`, the baked `apps/*/src/axf/` copies) were left out of the
   dependency counts: they name plugins but nothing runs from them.

The Source column says which fragment each row comes from. "Scan agrees" means the cross-check found no kept
dependent the fragment had missed; where the scan adds something, the row says so.

What the cross-check found that applies to the whole list:

- All 38 folders exist. 37 have a `plugin.json`. `notes-tasks` has none: it is a design and schema folder, not a plugin.
- `session-checkin` has no `lifecycle` block and no `uninstall.mjs`. The other 36 manifests each declare
  `lifecycle.dataDir` = `.axf-console/plugins/<folder>` and ship `uninstall.mjs`.
- Only two declare a `requires`: `theme-editor` (`service:axf.token-tree@1`, from `theme-manager`) and
  `snapshot-manager` (`service:axf.containers@1`, from the kept `container-access`).
- `.claude/settings.json` in the repo names none of the 38. The Claude Code hooks that do run plugin code
  (`session-checkin`, `activity`, `codebase-changes`) live in each user's `~/.claude/settings.json` on the VPS, which
  the repo cannot show; s1 and s2 read them on the host.
- `services/axf-data/tables.py` names three: `codebase_changes` (`:790`, `:798`, `:884`), `agent_slots`
  (`:763-768`, `:798`) and the `shipped-features` ledger mirror (`:921`). No other plugin on the list has a Postgres
  table.
- `framework/schemas/data-store-paths.json` names three: the `agent-slots` namespace (`:141`, the engine's store, it
  stays), `plugins:shipped-features/ledger.sqlite` (`:164`) and `plugins:glossary-index/index.json` (`:165`).
- `.github/workflows/android.yml` has a named step for eight: `session-checkin` (`:225-226`), `merge-queue-view`
  (`:221-222`), `shipped-features` (`:209-210`), `project-wizard` (`:227-228`), `ref-links` (`:235-236`, `:445`),
  `glossary-index` (`:237-238`), `demonstration-designer` (`:241-242`), `notes-tasks` (`:249-250`). The steps at
  `:90` (`check-feature-matrix.mjs`) and `:99`, `:175` (`check-agent-slots*.mjs`) test framework engines, not the
  plugins, and stay. Every other plugin test is found by glob (`:465-479`).

## The table

| # | Plugin | Verdict | What depends on it | What to move / do first | Source |
|---|---|---|---|---|---|
| 1 | `feature-matrix` | **SAFE** | Nothing kept. The contract and Apply engine it uses live in `framework/plan/` and stay (CI `android.yml:90` and the orchestrator test replay the framework fixture, not the plugin). One nav link in `build-breaker` (on the list). | Nothing to move. Do not delete `framework/plan/feature-matrix-*`, `check-feature-matrix.mjs` or its fixture with it. Drop the help entry (`console.json:163`), regenerate the toolbar voice fixture. | [s3](plugin-removal-check/03-ai-features.md). Scan agrees. |
| 2 | `session-checkin` | **SAFE**, after one host step | No import or route call from kept code. Its hook is live on the VPS: root's `~/.claude/settings.json` runs `checkin.mjs detect` / `end` from the plugin folder at every session start and end, headless builds included. Outside mentions: one CI step, one nav link in `console-terminal`, one help entry, one systems-check row. | Nothing to move. First, on the VPS as root: `node /opt/axf/apps/console-web/plugins/session-checkin/install.mjs --uninstall --target user`, then remove `/root/.claude/session-checkin.json`. Same PR: `android.yml:225-226`, `console-terminal/web/nav.tsx:210`, help `console.json:246`, the `host-session-checkin` row (`deploy/console-doctor.sh:65-67,102`, `systems-check/server/checks.py:431`, `systems-check/test.py:248,487`). No `uninstall.mjs`: all of this is by hand. Keep `sessions/archive/` and the `sessions` table. | [s2](plugin-removal-check/02-agents-sessions.md). Scan agrees. |
| 3 | `codebase-changes` | **MOVE FIRST** | The screen, banner and settings tab: nothing kept. The change log under them is used by kept code: `systems-check` (Stuck builds check and fix, Auto fix record, Claude fix hand-over), the build reconciler at every session start, `build-orchestrator` (the "console sees builds" probe, watchdog log), one CI check that imports `changes.mjs`, `deploy/claude-pick.sh:111`, four standing rules, and the `codebase_changes` table that nothing else fills. Capability `axf.changes@1` is read by `systems-check` and `build-orchestrator` (kept). | 1. Log engine (`changes.mjs`, `changes-core.mjs`, `backfill.mjs`, `schema/change-log.schema.json`, tests) → `framework/cli/changes.mjs` + `framework/core/changes-core.mjs`. 2. `axf.changes@1` service (`server/__init__.py` `Service`, `server/store.py`) → `build-orchestrator` server part. 3. Re-point the Claude Code hooks for root, axfbuild and dev at the new path. 4. Then the UI is safe to delete. Data (`changes/`, the hub folder, the table) stays. | [s1](plugin-removal-check/01-change-log.md). Scan agrees. |
| 4 | `agent-slots` | **MOVE FIRST** | The cap itself does not depend on the plugin: launchers, dispatcher, swarm, reaper and CI call `framework/cli/agent-slots.mjs` and `build-limit.mjs`. The plugin is the console's only screen for the queue and most cap settings. Kept users: capability `axf.agent-slots@1` (`build-orchestrator` priority tags, `claude-session` agent picker, both optional), the Build queue screen slot, two Breakroom slots, systems-check item `agent-slots-memory`, MCP commands `hard-limit` / `set-hard-limit`, `ui-review/test.py:391`, `framework/schemas/settings-sources.json`. | 1. Queue panel and routes `status`, `queue/{id}/up`, `queue/{id}/cancel` → `build-orchestrator`. 2. Service `axf.agent-slots@1` → `build-orchestrator`. 3. Settings with no other screen (`maxHeavy`, memory floor, close-after, priority rules, slice CPU / memory, docker caps) → `gate`, VPS Configuration → Build cap. 4. Health item → `systems-check`. 5. Fix `ui-review/test.py:391` and `settings-sources.json` in the same PR. Keep `framework/cli/agent-slots.mjs`, `build-limit.mjs`, the store and the `agent_slots` table: they are the engine. | [s2](plugin-removal-check/02-agents-sessions.md). Scan agrees (most of its 140 outside mentions are the framework CLI of the same name). |
| 5 | `ai-assistant` | **MOVE FIRST** | Only provider of the model service `axf.llm@1`. Five kept plugins call it: `systems-check` (Claude credits check, AI connection test, fix tasks, routine, what's new, key help), `claude-badge`, `wake-listener` (Claude voice mode), `maintenance` (deep mode), `agent-manager` (has a fallback). Also: action `ai-assistant.open` is called by `agent-voice` and the console context menu (`amber.json:107-111`); `systems-check` opens its settings tab by name and its self-test asserts the folder (`test.py:80,87`); `KNOWN_BANNERS`. | `axf.llm@1` provider (`LlmService`, the provider-profile store with stored keys, usage counting, the Providers / setup wizard panels) → `ai-keys`, with `config.json` migrated. Then fix the named references. The chat itself (page, dialog, conversations, live sessions, hub-user chat) has no kept consumer and can go; `axf.live-sessions@1` is read only by `activity` (on the list). | [s3](plugin-removal-check/03-ai-features.md). Scan agrees. |
| 6 | `feature-assist` | **SAFE** | Nothing. It fills two Plan view slots that render empty without it. It is a consumer of `axf.llm@1` and `axf.snapshots@1`, never a provider. | Nothing to move. Remove before or with `ai-assistant`. | [s3](plugin-removal-check/03-ai-features.md). Scan agrees. |
| 7 | `claude-handoff` | **SAFE** (remove with `axhub-handoff`) | No import, capability or route used by other code. Outside: the "Account handoff" context-menu item, `KNOWN_BANNERS`, a help entry, two checks that name it. It is the only writer of the handoff kit `_claude/handoff/` and the hub run folder. | Nothing to move. Same PR: `amber.json:94-99` and its assertion `check-design-package.mts:183`, `lazyEngine.ts:56`, help `console.json:288`. Decide the kit: `_claude/handoff/` and the lines in `install_steps.md:335-338` / `install_instructions.md:427,484,499` either go, or stay as a frozen snapshot nothing refreshes. | [s2](plugin-removal-check/02-agents-sessions.md). Scan agrees. |
| 8 | `build-breaker` | **SAFE** | Nothing kept. Only list entries name it. Already switched off on the live console. Its Build menu links to `feature-matrix`, `changes-grid` and `fable-rebuilds` (all on the list), and its ask history names 21 of the others as data only. | Nothing to move. Same PR: token baseline, help `console.json:157`, regenerate the toolbar voice fixture. The 390-ask history (`data/asks.jsonl`) goes with the folder: archive it first if Brett wants it. | [s4](plugin-removal-check/04-build-views.md). Scan agrees. |
| 9 | `builds-page` | **MOVE FIRST** (small) | (1) The framework's Home card suggestions read its `progress` command by folder name (`framework/core/engines/card-rules.mjs`); "Build progress" has no other candidate. (2) `ref-links` opens builds with its `builds.open` action. (3) `agent-slots` puts its queue panel in its `builds.top` slot. Plus `KNOWN_BANNERS` and the token baseline. Already switched off live. (`builds-page@1` in `builds-store.mjs`, `data_store.py`, `mcp_server.py` is a paging frame name, not the plugin.) | (1) `progress` read → `build-orchestrator`; repoint `CARD_SUGGESTIONS`, regenerate `framework/spec/fixtures/card.json` and the four app mirrors. (2) and (3) only matter if `ref-links` / `agent-slots` are kept; both are on this list, so with them gone only (1) is left. | [s4](plugin-removal-check/04-build-views.md). Scan agrees. |
| 10 | `main-build-status` | **SAFE** | Nothing kept. `KNOWN_BANNERS`, token baseline, README and STATUS lines. Red CI on main is covered separately by the systems check (`ci-main`). Switched on live. | Nothing to move. Same PR: `KNOWN_BANNERS`, token baseline. Brett loses the banner dot; red main still raises the systems-check item. | [s4](plugin-removal-check/04-build-views.md). Scan agrees. |
| 11 | `merge-queue-view` | **MOVE FIRST** | It owns `view:merge-queue`. `build-orchestrator` navigates to it (Merge queue tab, deep link, `build-orchestrator.merge-queue` action) and its `builds.merge-queue` slot is drawn only by this plugin. Two screenshot scripts open the view (`auto-lander-shots.mjs:72,99`). One named CI step. The glossary term "Merge queue" links to it. Brett asked to keep the merge queue (Nov 18 2026). | View registration, nav item and Builds menu entry → `build-orchestrator`, which already owns the table (`StatusTable mode="queue"`). The fallback grid, `GET /queue` and `queue.mjs` can be dropped (rows come from `deploy/lander/lander-core.mjs queueRows`, which stays). Drop `android.yml:221-222`. The glossary relink is only needed if `glossary-index` stays. | [s4](plugin-removal-check/04-build-views.md). Scan agrees. |
| 12 | `shipped-features` | **MOVE FIRST** | 1. Host service `shipped-features` runs plugin code on every pass (`deploy/host-services/bin/axf-task:20` → `ledger/ledger.mjs sync`); with the folder gone the pass errors and never reaches its second task `shipped-landed`. 2. `KNOWN_BANNERS`. 3. Plan Studio 2.0 opens "Shipped feature" links with `shipped-features.show:<ref>` (`plan-studio-2/web/api.ts:152`). 4. The data store mirrors its SQLite ledger into Postgres (`ledger_*`, 12 tables; `tables.py:921`, `data-store-paths.json:164`, `data-store/server/routes.py:141`). 5. Build rule `shipped-features` names the folder. 6. Named CI step `android.yml:209-210`. | 1. Drop the `shipped-sync` task, keep `shipped-landed` under a service that no longer points at the plugin (`services/shipped-features.json`, `workers/shipped-features.mjs`, `bin/axf-task`; regenerate `sudoers.d/axf-host` and the host-service schemas). 2. `KNOWN_BANNERS`. 3. Point Plan Studio's link at its own shipped panel or drop the link type. 4. Decide the 371 MB ledger and the `ledger_*` tables (archive or drop), then remove the mirror entries. 5. Reword the build rule. The fixer `gate/fixers/shipped-features.mjs`, `framework/cli/shipped.mjs` and `_claude/builds/shipped/` are not the plugin and stay. | [s5](plugin-removal-check/05-shipped-snapshots.md). Scan agrees. |
| 13 | `whats-shipped` | **SAFE** | Nothing imports it, calls its routes or uses its actions. `KNOWN_BANNERS` names it, and `scripts/lazy-loader-check.mts:37-43` uses the name as test data. | Nothing to move. Same PR: `KNOWN_BANNERS`, regenerate the toolbar voice fixture. 508 KB of cache data, no table. | [s5](plugin-removal-check/05-shipped-snapshots.md). Scan agrees. |
| 14 | `notes-browser` | **MOVE FIRST** | 1. `framework/cli/project_seed_stores.py` loads its `server/store.py` by path. 2. `axf.notes@1` (only provider) is read by MD Studio (on the list, optional there). 3. Plan Studio 2.0 note links open `nav:notes`. 4. Home's "Recent notes" card suggestion reads its `notes` command (drops out on its own). | `server/store.py` (`NotesStore`) and the `axf.notes@1` provider → `apps/console-web/server/notes_store.py`. Repoint or drop Plan Studio's `nav:notes` link. The notes stay on the hub. With `md-studio` also removed, point 2 goes away but 1 and 3 still hold. | [s6](plugin-removal-check/06-notes-tasks.md). Scan agrees. |
| 15 | `notes-tasks` | **MOVE FIRST** (SAFE if the one-item-type notes and tasks build is cancelled) | Not a plugin (no `plugin.json`, no web or server code). CI runs its `test.mjs` by path (`android.yml:249-250`); `framework/spec/PORTING.md` and the open thread (PR #545) point at its `DESIGN.md` and schema as the design that replaces `todo-manager` and the AmberX notes store. | `DESIGN.md` → `framework/spec/NOTES-TASKS.md`; `schema/notes-tasks.schema.json` → `framework/schemas/`; `test.mjs` → `framework/spec/check-notes-tasks-schema.mjs`; update the CI step and the PORTING.md row. If the build is cancelled: delete the folder and the two CI lines together. | [s6](plugin-removal-check/06-notes-tasks.md). Scan agrees. |
| 16 | `todo-manager` | **MOVE FIRST** | 1. `framework/cli/project-seed.mjs` and `project_seed_stores.py` load its `server/model.py` by path and write into its data folder; without it the whole seed run fails. 2. Plan Studio 2.0 to-do links (its default link type) open `todo-manager.open`. 3. Its `store.json` is what the notes-tasks design imports; the default uninstall deletes it. | `server/model.py` (todo-store@1 `Store`) → `framework/python/axf_server/todo_store.py`, or cut the to-do step out of project-seed. Export `.axf-console/plugins/todo-manager/` (`store.json`, `projects/*`) before any uninstall. Repoint or drop Plan Studio's to-do link. | [s6](plugin-removal-check/06-notes-tasks.md). Scan agrees. |
| 17 | `theme-editor` | **SAFE** | Nothing outside its folder. Consumer only: needs `axf.token-tree@1` from `theme-manager`. | Nothing to move. Remove before or with `theme-manager` (its `test.mts` imports that plugin's roll engine). Token baseline, toolbar voice fixture. | [s7](plugin-removal-check/07-themes-skins.md). Scan agrees. |
| 18 | `theme-manager` | **MOVE FIRST** | The framework's Settings → Appearance → Skin config sub-tab gets all its data from `axf.skin-config@1` (`framework/libs/settings/SkinConfigPanel.tsx`), which only this plugin provides. Also the only REST / MCP surface for the hub-wide skin, per-app colour theme, light/dark mode and skin coverage. | Skin-config service: `web/skinConfig.ts` (service + `skin.config.*` actions) → `apps/console-web/src`; `/skin-config/*` routes → `apps/console-web/server`. Decide whether `/skins/*` is still wanted over REST / MCP; if so it moves too. Help entry `console.json:252`. | [s7](plugin-removal-check/07-themes-skins.md). Scan agrees. |
| 19 | `skin-editor` | **SAFE** | Nothing outside its folder calls it. The token registry, its CLI and CI check are framework and stay. | Nothing to move. Lost: the Token registry screen and the skin sandbox. One live session file goes with the data folder. | [s7](plugin-removal-check/07-themes-skins.md). Scan agrees. |
| 20 | `skin-gallery` | **SAFE** | One soft dependency: the framework's Appearance panel uses its `axf.skin-switch@1` when present and falls back to the runtime when absent. | Nothing to move. Same PR: `KNOWN_BANNERS`. Lost: the Skins screen, the banner chip, skin switching per scope over REST / MCP. Removing it together with `theme-manager` leaves no REST or MCP route for skins at all: settle that first. | [s7](plugin-removal-check/07-themes-skins.md). Scan agrees. |
| 21 | `plugin-manager` | **MOVE FIRST** | 1. The console's plugin lazy loader (core) reads and reports its config through this plugin's `/lazy` routes, and the only screen for that config is here (`App.tsx:179`, `lazy-loader-check.mts:74` loads `server/lazy.py`). 2. The generic Settings → Plugins → `<plugin>` tab (16 plugins) reads info, dependencies and logs from its `/inventory` and `/logs` routes. 3. The only Python port of the `plugin-inventory@1` engine and fixture replay. 4. The only screen for catalog publish and remove. Standing rule `_claude/rules/RULES.md:17` names it. | 1. Lazy loader store, routes and settings panel → console core (`apps/console-web/server` + `src`, panel under Settings → Plugins). 2. `server/engine.py` + `server/inventory.py` and the `/inventory`, `/logs`, `/records` routes → console server core, fixture replay as a server test. 3. Decide whether catalog publish / remove needs a screen. Update `lazyEngine.ts`, `lazy-loader-check.mts`, `settings-sources.json`, the rule. | [s8](plugin-removal-check/08-plugin-tools.md). Scan agrees. |
| 22 | `plugin-update` | **SAFE** | Nothing kept. Web only: no server part, routes or data. The Replace / swap flow lives in the console server and CLI and stays. | Nothing. Help `console.json:234`. Cost: the Replace confirm dialog and "Rebuild with `<model>`" lose their only screen (still on REST and CLI). | [s8](plugin-removal-check/08-plugin-tools.md). Scan agrees. |
| 23 | `plugins-menu` | **SAFE** | Nothing kept imports it or calls its routes. `KNOWN_BANNERS` names it. Only other caller is `ai-assistant` (on the list); `agent-voice` mentions it in a README only. | Nothing. `lazyEngine.ts:56`. Cost: the archive-location installer and the right-click Plugins submenu; saved archive credentials go with its data folder. | [s8](plugin-removal-check/08-plugin-tools.md). Scan agrees. |
| 24 | `changes-grid` | **SAFE** | Nothing kept. Stores nothing, provides no service, no CLI, hook or table. Named by a `build-breaker` menu item, one help entry, one README line, three generated lists. | Nothing to move. Same PR: help `console.json:282`, README line, token baseline, toolbar voice fixture. | [s1](plugin-removal-check/01-change-log.md). Scan agrees. |
| 25 | `demonstration-designer` | **SAFE** | No import, route, MCP call, action or nav link from outside. `service:demonstrations@1` has one reader, `glossary-index` (optional, on the list). One named CI step (`android.yml:241-242`). | Nothing to move. Shared clean-up. Live data is 32 kB (saved demos, pitch facts) and goes with it. | [s9](plugin-removal-check/09-docs-demos.md). Scan agrees. |
| 26 | `fable-rebuilds` | **SAFE** | Nothing kept. Already switched off live, keeps no data, and build rule `no-fable-rebuilds` says not to park Fable rebuilds. One `build-breaker` menu item and one help entry. | Nothing to move. Help entry (`help-src/console.py` and generated `console.json:300`). The pending list and rebuild reports are framework and stay. | [s5](plugin-removal-check/05-shipped-snapshots.md). Scan agrees. |
| 27 | `molly-guide` | **MOVE FIRST** | The Gizmo and Molly agent add-ons in `agent-manager` (kept) answer "show me how" with `walkthrough@1` blocks and their prompts say the console's walkthrough guide plays them. This plugin is that guide (floating player, `POST /ask`, `GET /walkthroughs`, `gizmo.*` / `molly.*` actions, Help → "Ask Gizmo to show me…"). Once `glossary-index` and `demonstration-designer` are gone nothing else plays a walkthrough. The job type `framework/assets/job-type/amberx-walkthrough.json:44` and two `agent-swarm` notes name it in prose. | `walkthrough@1` player (`web/walkthrough.ts` + the window in `web/index.tsx`) and the `/ask` + `/walkthroughs` routes → `agent-manager`. If Brett drops "Gizmo shows me": SAFE once the walkthrough skill is out of the two add-ons and the prompt texts are reworded. | [s9](plugin-removal-check/09-docs-demos.md). Scan agrees. |
| 28 | `glossary-index` | **SAFE**, with one rule to retire | No import, route, MCP call, action or nav link from outside; `service:glossary@1` has no reader. Named by: one CI step (`android.yml:237-238`, `test.mts` + `catalog.mjs --check`), build rule `glossary-catalog`, the standing rule `_claude/rules/RULES.md:52` (Nov 7: the orchestrator updates the catalog on every build), `gate/plugin.json:48` (`terms.json`), `framework/assets/book/getting-started.json:18` (`plugin:glossary-index`), `data-store-paths.json:165` (an example key). | Nothing to move. Brett retires the Nov 7 catalog rule in the same build; `glossary-catalog` leaves the build-rules registry (four files, see the fragment). It also removes the only screens for demonstrations, books, clips and docs (Demonstration Designer view, Book Builder, the player). | [s9](plugin-removal-check/09-docs-demos.md). Scan agrees. |
| 29 | `ref-links` | **SAFE** | The link drawing is framework (`RefText`, `engines/refs.mjs`) and stays. The plugin only adds build, PR, plugin and agent targets plus a settings tab. `RefText` is drawn by `codebase-changes` and `main-build-status` (both on the list). `service:ref-links@1` has no reader. Three CI lines (`android.yml:235-236`, `:445`). | Nothing to move. Drop the three CI lines. | [s9](plugin-removal-check/09-docs-demos.md). Scan agrees. |
| 30 | `md-studio` | **SAFE** | Nothing. A reader of `axf.notes@1`, never a provider. No CI line names it. | Nothing to move. The Markdown files it edits are not its data and stay. | [s9](plugin-removal-check/09-docs-demos.md). Scan agrees. |
| 31 | `voice-notes` | **KEEP** | Voice Vault (Android, built and tested in CI) is the listener for this plugin's setup: it reads `settings/voice-notes.json` and the `voice-notes/lists` table on axHub and can only show them. This plugin is the only place the triggers, lists and questions are edited, and the only console page that lists the saved notes. | Nothing if kept. To remove anyway: first give the setup editor a new home (Voice Vault's own screen, or a console Settings tab) or retire voice notes in Voice Vault. Hub data stays either way. | [s6](plugin-removal-check/06-notes-tasks.md). Scan agrees (13 mentions in `apps/voicevault`). |
| 32 | `axhub-handoff` | **SAFE** (needs a test edit) | No capability, server part or data. One CI test reads its source by folder name: `apps/console-web/src/hubPages/test.mjs:121,219,229,231`. | Nothing to move. Same PR: take it out of that test; optionally delete the handoff-only helpers in `hubPages/core.ts:172-250` and the `handoff` routes. Remove with `claude-handoff`: it only shows runs that plugin produces. | [s2](plugin-removal-check/02-agents-sessions.md). Scan agrees. |
| 33 | `activity` | **SAFE** (with losses, and host steps first) | No kept code calls it: nobody outside uses `axf.activity@1`, its routes, CLI or data. Its only slot user is `agent-slots` (on the list). Other plugins feed it through their own `activity()` method and do not need it. `deploy/claude-headless.sh:399-400` calls `activity.mjs hooks ensure` (guarded by a file test, so it skips when the file is gone). | Nothing to move. First remove its Claude Code hooks for root, axfbuild and dev (uninstall cleans only the user who runs it). Same PR: `KNOWN_BANNERS`, token baseline, the two `claude-headless.sh` lines. Brett should read the loss list in the fragment before approving. | [s1](plugin-removal-check/01-change-log.md). Scan agrees (its 250+ outside mentions are the ordinary word "activity", mostly Android). |
| 34 | `basic-filter` | **SAFE** | No import, action, route, MCP tool, CLI call, nav link, asset or table used by other code. Switched off live, no saved data. Two CI baselines name the folder. | Nothing. Same PR: `token-manifest-baseline.json`, `toolbar-page-baseline.json`, README line. | [s10](plugin-removal-check/10-ui-helpers.md). Scan agrees. |
| 35 | `status-styles` | **KEEP** | The Orchestrator and Plan Studio 2 status badges and rows carry `data-status` marks that only this plugin's stylesheet draws: every status animation and still look on those screens comes from here. Built Nov 21 2026 on Brett's request, on by default, loaded on every page (`lazyEngine.ts:60`). | Nothing if kept. If it must go it is MOVE FIRST: the stylesheet generator, the two status-style assets, the settings tab and five routes → a framework library. That is the whole plugin. | [s10](plugin-removal-check/10-ui-helpers.md). Scan agrees. |
| 36 | `snapshot-manager` | **KEEP** | Only provider of `axf.snapshots@1`. `container-access` (kept) refuses every approved change and every undo without it; `agent-manager`'s container tools fall back to read only. | If it must go: `server/snapshots.py`, its routes and the Snapshots settings tab → `container-access`, its only writer. | [s5](plugin-removal-check/05-shipped-snapshots.md). Scan agrees. |
| 37 | `project-wizard` | **SAFE** | Nothing kept imports it. `wake-listener` (kept) has a voice phrase "create a new project" that calls its `/run` route; it drops out at runtime, but `wake-listener/test.mjs` asserts it exists. Named CI step `android.yml:227-228`. | Nothing. Same PR: fix `wake-listener/test.mjs`, drop the phrasebook entry, the CI step and help `console.json:240`. Cost: no screen for making a project (the CLIs stay). | [s8](plugin-removal-check/08-plugin-tools.md). Scan agrees. |
| 38 | `context-menu-designer` | **SAFE** | No import, action, route, MCP tool or asset used by other code. Switched off live, no saved designs. One CI baseline, one generated fixture, one help entry. | Nothing. Same PR: token baseline, toolbar voice fixture, help `console.json:294`, README line. | [s10](plugin-removal-check/10-ui-helpers.md). Scan agrees. |

## Order for the removals

Decisions Brett has to make before anything moves:

1. The three KEEP verdicts: `voice-notes`, `status-styles`, `snapshot-manager` stay unless Brett accepts the cost in their rows.
2. `notes-tasks`: is the one-item-type notes and tasks build still going ahead? Yes = move the design into the framework. No = delete.
3. `molly-guide`: keep "Gizmo shows me" (move the player into `agent-manager`) or drop it.
4. Skins over REST / MCP: with `theme-manager` and `skin-gallery` both gone there is none.
5. `claude-handoff`: delete the handoff kit and its install-doc lines, or freeze it.
6. `shipped-features`: archive or drop the 371 MB ledger and the 12 `ledger_*` tables.
7. `glossary-index`: retire the Nov 7 "orchestrator updates the catalog on every build" rule.
8. `activity`: accept the losses listed in the s1 fragment.

Then, in this order:

1. **Host steps first** (on the VPS, before any folder goes): remove the `session-checkin` hooks (root), the
   `activity` hooks (root, axfbuild, dev). Leave the `codebase-changes` hooks and the `shipped-features` host
   service until their move builds (steps 4 and 5 below).
2. **`build-breaker` first.** Its Build menu links to `feature-matrix`, `changes-grid` and `fable-rebuilds`; with
   it gone those three leave no dead menu item behind.
3. **The SAFE ones with nothing to wait for**, any order, one PR each or batched: `changes-grid`, `feature-matrix`,
   `feature-assist`, `fable-rebuilds`, `basic-filter`, `context-menu-designer`, `plugin-update`, `plugins-menu`,
   `project-wizard`, `main-build-status`, `whats-shipped`, `skin-editor`, `theme-editor`, `md-studio`, `ref-links`,
   `demonstration-designer`, `session-checkin`, `claude-handoff` + `axhub-handoff` together, `activity`.
   Ordering inside this group that matters:
   - `activity` before (or with) the `codebase-changes` UI: its test loads the `codebase-changes` server by path.
   - `theme-editor` before `theme-manager`; `feature-assist` before `ai-assistant`.
   - `md-studio` before `notes-browser`, `ref-links` before `builds-page`: each removes one reason from the later move.
4. **The MOVE FIRST ones**, each as a move build, then the removal:
   - `merge-queue-view` → view into `build-orchestrator`.
   - `builds-page` → card suggestion to `build-orchestrator`.
   - `agent-slots` → queue panel and service into `build-orchestrator`, settings into `gate`.
   - `codebase-changes` → log engine into the framework, service into `build-orchestrator`, hooks re-pointed.
   - `ai-assistant` → `axf.llm@1` into `ai-keys`; confirm the Claude badge, systems check and voice Claude mode against the new provider before deleting.
   - `shipped-features` → host service cut over, Plan Studio link, ledger decision.
   - `notes-browser`, `todo-manager` → stores out of the plugin folders so `project-seed` keeps working; export the to-do store first.
   - `notes-tasks` → per decision 2.
   - `theme-manager` → skin-config into console core; then `skin-gallery` once decision 4 is made.
   - `molly-guide` → per decision 3.
5. **`glossary-index` near the end.** Every earlier removal runs its `catalog.mjs --check` in CI and regenerates
   the catalog; remove it (with the rule retired) after the others, and only after decision 3, since it holds one
   of the three walkthrough players.
6. **`plugin-manager` last.** The Settings → Plugins tab of every other plugin reads from its routes, and its
   move (lazy loader, inventory and log routes into console core) is the largest.

## Shared clean-up (every removal PR)

The uninstaller (`node apps/console-web/plugins/<folder>/uninstall.mjs --all`) removes the folder, its data folder
and the doc lines marked `axf-plugin:<folder>` in the files the plugin lists under `lifecycle.mentions`. It does not
do these, and CI fails until they are done:

- **`KNOWN_BANNERS`** in `apps/console-web/src/lazyEngine.ts:54-61`: ten of the SAFE / MOVE FIRST plugins are
  named there (`activity`, `ai-assistant`, `builds-page`, `claude-handoff`, `codebase-changes`, `plugins-menu`,
  `skin-gallery`, `main-build-status`, `whats-shipped`, `shipped-features`), plus `status-styles` (KEEP). `scripts/lazy-loader-check.mts` fails on a name whose plugin no longer exists.
- **Token manifest baseline** `framework/spec/token-manifest-baseline.json`: a listed folder that is no longer a
  plugin is a failure (`framework/cli/token-registry.mjs:260`).
- **Toolbar voice fixture** `framework/spec/fixtures/page-toolbar-voice.json`: regenerate with
  `npx -y tsx framework/spec/check-page-toolbar-voice.mts --write`.
- **Help ratchet** `framework/spec/help-coverage.json`: the counts only go down by a hand edit
  (`framework/cli/help-coverage.mjs:9`); also the per-view help entries in `apps/console-web/src/assets/help/console.json`.
- **Home card suggestions** `framework/core/engines/card-rules.mjs` (`builds-page`, `codebase-changes`,
  `notes-browser`, `ai-assistant`): edit, then regenerate `framework/spec/fixtures/card.json` and the app mirrors.
- **Named CI steps** in `.github/workflows/android.yml` for the eight plugins listed under "How this was checked".
- After each: `node framework/cli/plugin-lifecycle.mjs check <folder> --after-uninstall`,
  `node framework/cli/token-registry.mjs check`, `lazy-loader-check.mts`, `menu-reach.mts`,
  `node apps/console-web/plugins/glossary-index/catalog.mjs --check` (while that plugin exists).

Gaps in the tooling the audits found: `plugin-lifecycle.mjs check` reports `notes-browser`, `todo-manager`,
`shipped-features` and others as clean because it allows deploy, data-store maps and unmarked loader lines by design.
It does not catch the `project_seed_stores.py:47,68` loaders, the `shipped-features` host service, `KNOWN_BANNERS`
or the Plan Studio links. A removal build cannot rely on the uninstaller alone.

## Rules and docs that name a plugin and need editing

| File | Lines | Plugin | What to do |
|---|---|---|---|
| `_claude/rules/RULES.md` | 17 | `plugin-manager` | Reword: the rule says the console's plugin manager is this plugin. |
| `_claude/rules/RULES.md` | 27, 31, 32 | `codebase-changes` | Keep the rules (the change log stays); re-point the paths at the framework CLI after the move. |
| `_claude/shared/rules/RULES.md` | 24 | `codebase-changes` | Same: path of `changes.mjs`. |
| `_claude/rules/RULES.md` | 46, 47 | `theme-manager` | The two skins rules name the plugin; reword after the skin-config move. |
| `_claude/rules/RULES.md` | 52 | `glossary-index` | Retire (Brett's Nov 7 catalog rule). |
| `CLAUDE.md` | 129, 136 (and one marked line) | `agent-slots` | The rules are about the cap (framework CLI) and stay; reword where they name the plugin's screen or service. |
| Build-rules store (`_claude/builds/build-rules/seed.json` and its registry copies) | | `codebase-changes`, `agent-slots`, `shipped-features`, `glossary-index` | Reword `shipped-features`; remove `glossary-catalog`; re-point the change-log and agent-cap rules. |
| `install_steps.md`, `install_instructions.md` | 335-338; 427, 484, 499 | `claude-handoff` (and one `codebase-changes` marker in `install_steps.md`) | Per decision 5. |
| `apps/console-web/plugins/README.md` | one marked line each | 24 of the 38 | Removed by the uninstaller. |
| `_claude/memory/STATUS.md`, `_claude/THREADS.md` | marked lines | most of the 38 | Removed by the uninstaller. |
| `_claude/memory/docs/` | `feature-matrix.md`, `rebuilds/feature-matrix-plugin.md`, `codebase-changes.md`, `build-reporting.md`, `rebuilds/plugin-manager.md` | `feature-matrix`, `codebase-changes`, `plugin-manager` | Marked lines go with the uninstaller; delete or archive the plugin-only docs. |
| `framework/spec/ASSISTANT.md`, `LIVE-SESSIONS.md` | marked lines | `ai-assistant` | Update to name the new `axf.llm@1` provider. |
| `framework/spec/PORTING.md` | the rows that name them (`molly-guide`: 339-341) | `shipped-features`, `whats-shipped`, `notes-tasks`, `plugin-update`, `plugins-menu`, `molly-guide` | Drop or re-point rows. |
| `framework/assets/book/getting-started.json` | 18 | `glossary-index` | Drop the `plugin:glossary-index` item (and the baked copy in `apps/phone-connect`). |
| `framework/assets/job-type/amberx-walkthrough.json` | 44 | `molly-guide` | Reword the brief (and the baked copy in `apps/phone-connect`). |
| `apps/console-web/plugins/agent-swarm/agents/notes/rhonda.md`, `agents/skills/walkthroughs.md` | 1; 8 | `molly-guide` | Reword. |

## Limits of this check

- Nothing was removed on a trial tree and the CI suite was not run against one. The failing checks named above come
  from reading the tests. Each removal build should run the full check set.
- The live host state (hooks, switched-off plugins, data sizes) was read by the deep audits, on the VPS only.
  Laptops that installed the `session-checkin` or `activity` hooks carry them in their own `~/.claude/settings.json`.
- The repo-wide scan matches ids as whole words in tracked files. It cannot see a plugin reached only through a
  capability lookup at runtime under another name; the ten deep audits covered those by reading each contract
  (actions, slots, routes, asset ids, settings keys).
