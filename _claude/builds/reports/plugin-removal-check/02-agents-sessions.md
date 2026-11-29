# Plugin removal check, part 2: agents and sessions

Build `plugin-removal-check`, step s2. Report only: no code, plugin or data was changed.
Checked against `main` at `96e5dfb33` (Nov 28 2026) and the live VPS (`/opt/axf`, `/root/.claude`, `/projects`).

Plugins in this part: `agent-slots`, `session-checkin`, `claude-handoff`, `axhub-handoff`
(all under `apps/console-web/plugins/`).

## Verdicts

| Plugin | Verdict | What depends on it | What to move or do first |
|---|---|---|---|
| `agent-slots` (Agent cap) | **MOVE FIRST** | The cap itself does not: launchers, the dispatcher, the swarm, the reaper and CI all call `framework/cli/agent-slots.mjs` and `build-limit.mjs`, never the plugin. The plugin is the console's only screen for the queue and for most of the cap's settings. Outside users: capability `axf.agent-slots@1` (build-orchestrator priority tags, claude-session agent picker; both optional), five UI slots (Build queue screen, Builds page, activity banner, two Breakroom slots), the systems-check item `agent-slots-memory`, MCP commands `hard-limit` / `set-hard-limit`, one CI test that reads its source file, and the settings-sources registry wording. | 1. Queue panel (running + waiting, Move up, Cancel) and its routes `status`, `queue/{id}/up`, `queue/{id}/cancel` → `build-orchestrator` (it already owns dispatch and the Build queue screen is kept). 2. Service `axf.agent-slots@1` → provided by `build-orchestrator`. 3. Settings with no other screen (`maxHeavy`, memory floor, close-after, priority rules, slice CPU / memory, docker caps) → `gate`, VPS Configuration → Build cap, which already edits Builds at once and Emergency slots. 4. Health item `agent-slots-memory` → `systems-check` (or with the service in build-orchestrator). 5. Fix `ui-review/test.py:391` and `settings-sources.json` in the same PR. Keep `framework/cli/agent-slots.mjs`, `build-limit.mjs`, the `<agent-slots dir>` store and the `agent_slots` table: they are the engine, not the plugin. |
| `session-checkin` | **SAFE**, after one host step | Nothing kept imports it or calls its routes. But its hook is live on the VPS: `/root/.claude/settings.json` runs `checkin.mjs detect` at session start and `checkin.mjs end` at session end from `/opt/axf/apps/console-web/plugins/session-checkin/`. Delete the folder first and every Claude session on the VPS, headless builds included, gets two hook errors. Outside mentions: one CI step, one link in the terminal's nav, one help entry, one systems-check row. | Nothing to move. Before deleting: on the VPS as root run `node /opt/axf/apps/console-web/plugins/session-checkin/install.mjs --uninstall --target user` (same on any laptop that installed it), then remove `/root/.claude/session-checkin.json`. In the removal PR: drop `.github/workflows/android.yml:225-226`, the "Session browser" link at `console-terminal/web/nav.tsx:210`, the help entry `console.json:246`, and the `host-session-checkin` row (`deploy/console-doctor.sh:65-67,102`, `systems-check/server/checks.py:431`, `systems-check/test.py:248,487`). The plugin has no `uninstall.mjs` and no `lifecycle` block, so the uninstaller will not do any of this. Keep `sessions/archive/` and the `sessions` table: they belong to the session archive, not to this plugin. |
| `claude-handoff` | **SAFE** (remove together with `axhub-handoff`) | No import, capability or route is used by other code. Outside mentions are a context-menu item, the banner seed list, a help entry and two checks that name it. It is the only writer of the handoff kit `_claude/handoff/` and of the hub's run folder `_shared/_data/handoff/`. | Nothing to move. In the removal PR: remove the "Account handoff" item (`amber.json:94-99`) and its assertion (`check-design-package.mts:183`), take `claude-handoff` out of `KNOWN_BANNERS` (`lazyEngine.ts:56`), drop help entry `console.json:288`. Decide the kit: `_claude/handoff/` stays in the repo by design (uninstaller keeps it) and `install_steps.md:335-338` / `install_instructions.md:427,484,499` tell a new account to use it, but nothing will refresh it after removal. Either delete the kit and those doc lines, or keep it as a frozen snapshot. |
| `axhub-handoff` | **SAFE** (needs a test edit) | No capability, no server part, no data. One CI test reads its source files by folder name and fails without them. The hub-pages kit keeps handoff-only helpers that become dead code. | Nothing to move. In the removal PR: take `Handoff` / `axhub-handoff` out of `apps/console-web/src/hubPages/test.mjs:121,219,229,231` (and the handoff cases at 157-161, 194-210 if the helpers go too), and optionally delete the handoff helpers in `hubPages/core.ts:172-250`, the `handoff` routes in `core.ts:49-52,68-70` and `route.ts:23,52`. Remove it in the same build as `claude-handoff`: it only displays runs that `claude-handoff` produces. |

## Evidence

Paths are from the repo root. Synced framework copies under `apps/*/src/axf/` repeat `framework/` and are not listed.
Change-log records (`changes/`), session records (`sessions/`), `_claude/` notes and generated fixtures
(`framework/spec/fixtures/page-toolbar-voice.json`, `data-store-migration.json`) mention these plugins as history or
regenerate; nothing reads them as a dependency.

### agent-slots

What the plugin is: a console view. Its own header says so: `apps/console-web/plugins/agent-slots/hooks.mjs:2-4`
("The plugin keeps nothing in its data folder: the cap's store belongs to framework/cli/agent-slots.mjs, which the VPS
launcher uses with or without this plugin"). Every route shells out to the CLI
(`agent-slots/server/__init__.py:52-54`, `174-176`).

The engine, which stays whatever happens to the plugin:

- `deploy/claude-headless.sh:153-154` calls `framework/cli/agent-slots.mjs` directly.
- `apps/console-web/plugins/agent-swarm/swarm.mjs:39` imports `withSlot` from `framework/cli/agent-slots.mjs`.
- `apps/console-web/plugins/build-orchestrator/pipeline2.mjs:163,491` reads the cap and tells steps to use
  `agent-slots.mjs heavy`.
- `framework/cli/build-priority.mjs:23`, `builds-reconcile.mjs:44`, `reaper.mjs:458,479,511`, `stale-facts.mjs:161`
  import the CLI module.
- CI: `.github/workflows/android.yml:99` (`framework/spec/check-agent-slots.mjs`) and `:175`
  (`check-agent-slots-data.mjs`) test the CLI, not the plugin.
- Postgres: table `agent_slots`, `services/axf-data/tables.py:766-768`, tested at `services/axf-data/test_pg.py:339-344`.
  Written by the CLI (`framework/cli/agent-slots.mjs:30,299`). Not plugin data.
- Data files: `<agent-slots dir>` (`/projects/amberx-axf/_data/agent-slots`, `framework/cli/build-limit.mjs:59-60`).
  The plugin's own `dataDir` (`.axf-console/plugins/agent-slots`) is unused and does not exist on the VPS.

What other code takes from the plugin:

| Piece | Consumer | Without the plugin |
|---|---|---|
| Capability `axf.agent-slots@1` (`agent-slots/server/__init__.py:221-232`) | `build-orchestrator/server/__init__.py:149` (priority tag: what is waiting on a build); declared optional at `build-orchestrator/plugin.json:24` | Priority tags lose the "waiting for a slot" rows; no error (`:155-157` skips a missing service or one that fails) |
| same | `claude-session/server/__init__.py:40,329-333`; optional at `claude-session/plugin.json:23` | The agent picker shows no slot state; no error |
| Slot `build.queue.top` (`agent-slots/web/index.tsx:302`) | `apps/console-web/src/views/BuildManager.tsx:148,178` (core Build queue screen) | The real queue (running, waiting, Move up, Cancel) disappears from the Build queue screen |
| Slot `builds.top` (`index.tsx:301`) | `builds-page/web/ui.tsx:256` (builds-page is also on the removal list) | Same panel gone from the Builds page |
| Slot `activity.summary` (`index.tsx:300`) | `activity/web/index.tsx:381` (activity is also on the removal list) | "slots 4/6 · 2 queued" chip gone |
| Slot `swarm.settings.desks` (`index.tsx:305`) | `agent-swarm/web/index.tsx:13-14` | Falls back to "No agent cap installed" text, which would be wrong: the cap still applies |
| Slot `swarm.agent.status` (`index.tsx:306`) | `agent-swarm/web/cards.tsx:99` | No "Waiting for a desk" chip |
| Routes `GET/PUT settings` (`server/__init__.py:130-151`) | Only this plugin's panel | No screen left for `maxHeavy`, `minFreeGb`, `closeFinishedAfterSec`, `priorityRules`, guard and swap warnings. CLI only: `node framework/cli/agent-slots.mjs set` |
| Routes `GET/PUT hard-limit` (`server/__init__.py:194-218`) | This plugin's panel; MCP / voice commands `hard-limit`, `set-hard-limit` (`agent-slots/plugin.json:44-98`); home card `agent-slots/assets/card/home.json:15-19` | `maxBuilds` and `emergencySlots` stay editable in `gate` (`gate/server/routes.py:596-603`, `gate/web/BuildCapTab.tsx:65`). Slice and docker caps (`cpuQuotaPct`, `memoryMaxGb`, `dockerCpus`…) lose their only screen |
| Health item `agent-slots-memory` on `axf.health@1` (`server/__init__.py:103-120`) | systems-check banner | The memory-guard / swap / enforcer-not-reporting warning is gone |
| App menu "Agent cap and queue" (`agent-slots/web/menu.ts:8`) | Builds menu | Entry gone with the plugin; nothing else links to it |

Checks and registries that name the plugin:

- `apps/console-web/plugins/ui-review/test.py:391-393` reads `agent-slots/web/index.tsx` and fails if the file is gone.
- `framework/schemas/settings-sources.json:16,18,22` list the plugin's screen and API as where Builds at once is edited
  and read; `:91-97` (`sameName.oneStore`, `plugin:agent-slots`) covers the plugin's `SETTING_KEYS` allow-list
  (checked by `framework/cli/check-settings-sources.mjs:63-66`). Update both when the routes move.
- `framework/spec/token-manifest-baseline.json:5`, `apps/console-web/plugins/README.md:69`, `CLAUDE.md:129`: lists and
  doc lines to tidy.

Why MOVE FIRST and not SAFE: nothing crashes, but the kept Build queue screen loses its queue, and Brett loses the only
screen for heavy-step and memory settings and for cancelling a waiting run.

### session-checkin

Live hook on the VPS (this is the one thing that breaks):

- `/root/.claude/settings.json:50`: SessionStart (`matcher: startup`) runs
  `node "/opt/axf/apps/console-web/plugins/session-checkin/checkin.mjs" detect --config "/root/.claude/session-checkin.json"`.
- `/root/.claude/settings.json:139`: SessionEnd runs the same script with `end`.
- Config file present: `/root/.claude/session-checkin.json`.
- The repo's own `.claude/settings.json` does not carry the hook (it only runs `builds-live.mjs` and
  `builds-reconcile.mjs`), and `/opt/axf/.claude/settings*.json` have no match. So only the user target is installed.
- Remover: `apps/console-web/plugins/session-checkin/install.mjs:10` (`--uninstall [--target local|shared|user]`); it
  only touches entries containing `session-checkin/checkin.mjs` (`install.mjs:21-22`).

Outside references:

- `.github/workflows/android.yml:225-226`: CI step `node apps/console-web/plugins/session-checkin/test.mjs`. It has no
  `# axf-plugin:` marker (the neighbours at `:222`, `:227-228` do), so an uninstall will not strip it and CI fails.
- `apps/console-web/plugins/console-terminal/web/nav.tsx:210`: "Session browser" button, `rt.navigate('session-checkin')`.
  Would open a view that no longer exists.
- `apps/console-web/src/assets/help/console.json:246`: help entry for `view:session-checkin`.
- `deploy/console-doctor.sh:65-67,102`, `apps/console-web/plugins/systems-check/server/checks.py:431`,
  `apps/console-web/plugins/systems-check/test.py:248,487`: the `host-session-checkin` row. It reports ok whether the
  hook is installed or not, so it is harmless, but it points at "Settings → Plugins → Session check-in".
- `sessions/README.md:3-4,10`, `apps/console-web/plugins/README.md:14`, `framework/plan/plan.json:23501`,
  `framework/spec/DESIGN-LANGUAGE.md:150`, `framework/spec/token-manifest-baseline.json:11`,
  `framework/spec/json-data-writes.baseline.json:51-52`: docs and ratchet lists to tidy.
- No capability service (`session-checkin/plugin.json`: `provides` is a view and a settings tab only), no notify type,
  no MCP-exposed route (`session-checkin/server/__init__.py:4`).

Data:

- Its records are `session-log@1` files at `sessions/<yyyy>/<mm>/<id>.json` (`session-checkin/lib.mjs:304-311,338-345`).
  The repo has none (`sessions/` holds only `archive/`, `archive-inbox/` and one note); only the plugin reads them.
- The `sessions` and `session_messages` tables are the session archive (`session-archive@1`), matched on
  `^archive/.+\.json$` (`services/axf-data/tables.py:788-789`). Different writer, different files. Keep.
- `framework/spec/fixtures/data-store-migration.json:381` lists `session-checkin` as one writer of the hub's
  `_data/sessions/` folder; the other two writers stay, so the folder stays.
- `baseline/pricing.json` is a fallback copy; the shared file is `framework/schemas/model-pricing.json`
  (`session-checkin/server/__init__.py:29-30`). Nothing outside reads the plugin's copy.

Lifecycle gap: no `uninstall.mjs` in the folder and no `lifecycle` block in `plugin.json`, so
`plugin-lifecycle.mjs uninstall --all` has no doc lines or data dir to work from. Remove by hand.

### claude-handoff

Nothing outside the folder imports it, calls `/api/plugins/claude-handoff/…` or uses a capability: its `provides` are
views, a banner, a settings tab and actions (`claude-handoff/plugin.json:14-25`), and its server registers no service.

Outside references:

- `apps/console-web/src/assets/context-menu/amber.json:94-99`: Amber's context menu item "Account handoff",
  action `claude-handoff.open`. The action would no longer exist.
- `framework/spec/check-design-package.mts:183`: asserts the amber menu contains `claude-handoff.open`. Remove the item
  and the assertion together.
- `apps/console-web/src/lazyEngine.ts:56`: `KNOWN_BANNERS` seed list.
- `apps/console-web/src/assets/help/console.json:288`: help entry for `view:claude-handoff`.
- `framework/spec/check-ashes.mts:26-63` and the comment at `framework/libs/ashes/core.ts:90-91` use the name as sample
  data in a self-contained test. No dependency; no change needed.
- `framework/spec/chrome-baseline.json:6`, `json-data-writes.baseline.json:22-23`, `token-manifest-baseline.json:7`,
  `DESIGN-LANGUAGE.md:147,151`, `apps/console-web/plugins/README.md:49`: ratchets and doc lines. The uninstaller knows
  the two ratchet files (`framework/cli/plugin-lifecycle.mjs:52-55`).
- Notify type `claude.handoff` (`claude-handoff/notify.json`): declared inside the folder, matched on source
  `claude-handoff`; no other code sends or reads it.
- No CI workflow step names it. No host hook: `/root/.claude/settings.json` has no handoff entry
  (`hooks.mjs` would remove one on uninstall).

Data:

- `.axf-console/plugins/claude-handoff/` on the VPS (exists): the plugin's own data dir, removed by its uninstaller.
- `_claude/handoff/` in the repo: the published kit. `plugin.json` `lifecycle.keeps` and `uninstall.mjs:5` say it stays
  on purpose; `framework/cli/plugin-lifecycle.mjs:49` treats it as a generated snapshot.
  `install_steps.md:335-338` and `install_instructions.md:427,484,499` send a new account to it.
- `/projects/_shared/_data/handoff/` (`index.json`, `runs/`): written by `claude-handoff/server/results.py:61-65`, read
  by the hub and shown by `axhub-handoff`. Stays on disk; nothing writes it after removal.
- Postgres: none. `handoff_runs` and `handoff_machines` are planned names only
  (`framework/spec/DATA-INVENTORY.md:153,182,192`); `services/axf-data/tables.py` has no such table.

### axhub-handoff

Web only: `plugin.json` has `"scopes": []`, there is no `server/`, and `install.mjs:2` says it keeps no data. Its pages
call the hub through the console's relay (`axhub-handoff/web/Handoff.tsx:27,60,76,174,214`, `/auth/api/handoff…`).

Outside references:

- `apps/console-web/src/hubPages/test.mjs:121` (`PLUGIN_OF.Handoff`), `:219-223` (reads `axhub-handoff/web/Handoff.tsx`),
  `:229` (reads `axhub-handoff/web/index.tsx`), `:231` (expects the `axhub-handoff` nav item). Run in CI at
  `.github/workflows/android.yml:407`. Fails on a missing file.
- `apps/console-web/src/hubPages/route.ts:17,33-38`: page names map to `axhub-<page>` by rule, and `go()` shows a
  "plugin isn't installed" toast when the view is missing. So old `#/handoff` links degrade cleanly, no code names the
  folder.
- Handoff-only helpers left behind in the kept kit: `apps/console-web/src/hubPages/core.ts:172-250`
  (`bashCommand`, `clipboardFor`, `sessionsFor`, `handoffGauges`, `stepGroups`), tested at `hubPages/test.mjs:194-210`.
  Only `axhub-handoff/web/Handoff.tsx:10` imports them.
- `apps/console-web/scripts/apps-nav-shots.mjs:28`, `axhub-pages-shots.mjs:30`: a `can.handoff` flag in fake sessions.
  Harmless.
- `apps/axhub-web/ARCHIVED.md:12`, `apps/console-web/plugins/README.md:63`, `framework/catalog/status.json:2476`: docs.
- No action, capability or link from another plugin reaches `axhub-handoff.open`.

## Not covered here

- The other 34 plugins on the list (other steps of this build).
- I did not run the CI suite against a tree with the folders removed; the failing checks above come from reading the
  tests. A removal build should still run the full check set, since generic checks (menu reach, lazy loader, glossary
  coverage, plugin lifecycle) walk every plugin folder.
- Laptops and other machines may carry the session check-in hook in their own `~/.claude/settings.json`; only the VPS
  was checked.
