# Plugin removal check, step s4: build views

Report only. No code, data or plugin was changed. Audited at `96e5dfb33` (main, Nov 28 2026).
Plugins: `build-breaker`, `builds-page`, `main-build-status`, `merge-queue-view` (all under `apps/console-web/plugins/`).

## Verdicts

| Plugin | Verdict | What depends on it (outside its folder) | What to move / do first |
|---|---|---|---|
| `build-breaker` | **SAFE** | Nothing kept. Only list entries and generated files name it: token baseline, one help entry, one voice fixture, its README line. Already switched off on the live console. | Nothing to move. In the removal PR: drop it from `token-manifest-baseline.json` (CI fails otherwise), drop the `view:build-breaker` help entry, regenerate `page-toolbar-voice.json`. The 390-ask history (`data/asks.jsonl`) goes with the folder: archive it first if Brett wants it. |
| `builds-page` | **MOVE FIRST** (three small pieces) | (1) The framework's Home card suggestions read its `progress` command by folder name; "Build progress" has no other candidate. (2) `ref-links` opens builds with its `builds.open` action. (3) `agent-slots` puts its queue panel in its `builds.top` slot. Plus list entries: `KNOWN_BANNERS`, token baseline. Already switched off on the live console, so all three are dead there today. | (1) `progress` read → build-orchestrator; repoint `CARD_SUGGESTIONS` in `framework/core/engines/card-rules.mjs`, then regenerate `framework/spec/fixtures/card.json` and the four app mirrors. (2) `ref-links/refs.mjs:49` → `build-orchestrator.open` (only if `ref-links` is kept). (3) `builds.top` has no other host: `agent-slots` keeps its `build.queue.top` slot (only matters if `agent-slots` is kept). Then drop it from `KNOWN_BANNERS` and the token baseline. |
| `main-build-status` | **SAFE** | Nothing kept. List entries only: `KNOWN_BANNERS`, token baseline, its README and STATUS lines. Red CI on main is covered separately by the systems check (`ci-main`, with its own GitHub probe and auto-fix). Switched on live. | Nothing to move. In the removal PR: drop it from `KNOWN_BANNERS` and the token baseline (both fail CI otherwise). Brett loses the banner dot; red main still raises the systems-check banner item. |
| `merge-queue-view` | **MOVE FIRST** | It owns `view:merge-queue`. The build orchestrator navigates to that view (Merge queue tab, deep link, `build-orchestrator.merge-queue` action) and its `builds.merge-queue` slot is rendered only by this plugin. Two screenshot scripts open `view:merge-queue`. The glossary term "Merge queue" links to `plugin:merge-queue-view`. One named CI step. | The view registration, nav item and Builds menu entry → build-orchestrator, which already owns the table (`StatusTable mode="queue"`); it can render the table directly and the slot goes away. Relink the glossary term to `plugin:build-orchestrator`. The fallback grid, `GET /queue` and `queue.mjs` can be dropped: the rows come from `deploy/lander/lander-core.mjs queueRows`, which stays. Brett asked to keep the merge queue (Nov 18 2026), so the view has to survive the move. |

Not dependencies, checked and cleared for all four:

- **deploy/lander/**: no import or call into any of the four. `merge-queue-view` imports *from* the lander (`queue.mjs:14`), not the reverse. `deploy/lander/run.mjs:857,915` call their own `queueRows`.
- **framework/cli builds-*.mjs**: no reference. `builds-page@1` in `framework/cli/builds-store.mjs:826,838`, `apps/console-web/server/data_store.py:735,757`, `mcp_server.py:162` and `build-orchestrator/server/paging.py:6,58` is the name of a paging frame, not the plugin.
- **landing-line and gate-rules checks** (`framework/spec/check-landing-line.mjs`, `plugins/gate`): no reference. The gate reads `service:axf.merge-queue@1` (the old lander data), which `gate` itself provides (`gate/plugin.json:25`); `merge-queue-view` declares `@2` and registers no service in code.
- **systems-check health items**: none of the four registers or is read by a health@1 check.
- **MCP tools**: none on the console MCP (`builds-page/server/__init__.py:6`, `build-breaker/server/__init__.py:1-2`). Their plugin-commands entries are generated from each `plugin.json` and disappear with the folder.
- **Notify types**: none.
- **Postgres tables**: none of their own. The builds store tables belong to `framework/cli/builds-store.mjs` and stay (`builds-page/hooks.mjs:1`).
- **Other apps** (`axhub-web`, `axhub-android`, `console`, `console-droid`, `phone-connect`, `molly`, `walkthrough-studio`), `services/`, `deploy/`: no reference beyond the mirrored `card-rules.mjs` copies listed below.
- **CI**: plugin `test.py` and `toolbar.test.mjs` are found by glob (`.github/workflows/android.yml:465-474`), so removal does not break them. The one named step is `merge-queue-view` (below).

## Evidence

### build-breaker

Provides `view:build-breaker`, `settings-tab:build-breaker`, action `build-breaker.open`, a `builds.toolbar` button, and the "Build" item on every context menu (`web/index.tsx:21-29`). Route `GET /asks` (`server/__init__.py:24`). CLI `asks.mjs`.

| Kind | Where | Note |
|---|---|---|
| Token baseline | `framework/spec/token-manifest-baseline.json:6` | `framework/cli/token-registry.mjs:261` fails on an exempt entry with no folder. Must be dropped in the same PR. |
| Help entry | `apps/console-web/src/assets/help/console.json:157`, source `_claude/builds/help-src/console.py:32` | Target `view:build-breaker` becomes dead. |
| Voice fixture | `framework/spec/fixtures/page-toolbar-voice.json:50-74` | Generated from its toolbar asset; regenerate. |
| Doc line | `apps/console-web/plugins/README.md:42` | Marked; `uninstall.mjs --all` removes it. |
| `builds.toolbar` slot | hosts: `build-orchestrator/web/ui.tsx:65`, `src/views/BuildManager.tsx:189`, `src/views/Pending.tsx:85` | It only contributes a button; the hosts do not need it. |
| Actions / view | `build-breaker.open`, `nav:build-breaker` | No caller outside the folder. |
| CLI `asks.mjs` | only `_claude/THREADS.md:597` (a note to sessions) | No script or rule calls it. |
| Data | `data/asks.jsonl` (seed, in the folder); `.axf-console/plugins/build-breaker` | No live data folder on the VPS. |
| Live state | `/opt/axf/.axf-console/state.json` → `plugins.build-breaker: false` | Already off. |

Inside it, `web/buildMenu.ts:15-30` lists other plugins' views and actions (feature-matrix, codebase-changes, changes-grid, fable-rebuilds, merge-queue, main-build-status). That list leaves with it and blocks nothing.

### builds-page

Provides `view:builds`, `settings-tab:builds-page`, the "% building" banner counter (`builds.pct`, asset `builds-progress`), actions `builds.open` and `builds.view`, slot host `builds.top`. Routes `state`, `progress`, `ops`, `draft`, `apply`, `discard`, `propose`, `divide`, `rename-profile` (`server/__init__.py:70-111`). CLI `builds.mjs`.

| Kind | Where | Note |
|---|---|---|
| **Framework names the folder** | `framework/core/engines/card-rules.mjs:418,422` | `CARD_SUGGESTIONS`: "Builds running" tries `builds-page/progress` first, then `build-orchestrator/state` (line 419). "Build progress" has only the `builds-page` candidate, so that suggestion disappears. A Home card already made from it would show no data. |
| Mirrors of the above | `apps/{console-web,axhub-web,molly,walkthrough-studio}/src/axf/core/engines/card-rules.mjs:418,422` | Regenerated copies. |
| Fixture / spec | `framework/spec/fixtures/card.json:311-353`, `framework/spec/check-card.mjs:31,49,66,80,116` | The check uses its own fake registry, so it keeps passing; the fixture must be regenerated after the candidates change. |
| Action `builds.open` | `apps/console-web/plugins/ref-links/refs.mjs:49` | Every build ref target focuses through this action. `ref-links` is itself on the removal list. |
| Slot `builds.top` | filled by `apps/console-web/plugins/agent-slots/web/index.tsx:302`; hosted only at `builds-page/web/ui.tsx:256` | `agent-slots` is on the removal list and also fills `build.queue.top`. |
| Banner seed | `apps/console-web/src/lazyEngine.ts:55` | `apps/console-web/scripts/lazy-loader-check.mts:86` fails on a name with no folder. |
| Token baseline | `framework/spec/token-manifest-baseline.json:6` | Same rule as above (`token-registry.mjs:261`). |
| Test data only | `framework/spec/toolbar-actions-cases.ts:36,68,76,77,111`, `framework/spec/check-toolbar-actions.mts:102`, `fixtures/toolbar-actions.json:4272-4764` | Marked `axf-not-plugin` (test data): no change needed. `plugins/follow-amber/test.py:46,142,203,227` uses `builds.open` in a fake map. |
| Docs | `_claude/builds/README.md:46`, `_claude/THREADS.md:219`, `_claude/memory/STATUS.md:183` (marked); `framework/spec/BUILDS.md:6`, `framework/spec/fixtures/data-store-migration.json:47,111` (unmarked text) | The two unmarked mentions need a hand edit. |
| CLI `builds.mjs` | no caller outside the folder | Its logic is in `framework/plan/builds-store-core.mjs` and `framework/cli/builds-store.mjs` (`builds.mjs:17-20`), which stay. |
| Data | `.axf-console/plugins/builds-page` | No live data folder. Drafts live in the builds store. |
| Live state | `state.json` → `plugins.builds-page: false` | Already off. |

Feature that leaves with it and has no other screen: the Steps view (drag to reorder, divide, harvest / split, draft until Apply).

### main-build-status

Provides the banner status dot (`status/main-build`), `settings-tab:main-build-status`, actions `main-build-status.open | .github | .check` (`web/index.tsx:213-215`). Routes `GET /status`, `GET|PUT /config` (`server/__init__.py:198-209`).

| Kind | Where | Note |
|---|---|---|
| Banner seed | `apps/console-web/src/lazyEngine.ts:57` | `lazy-loader-check.mts:86` fails on a name with no folder. |
| Token baseline | `framework/spec/token-manifest-baseline.json:9` | `token-registry.mjs:261`. |
| Action caller | `apps/console-web/plugins/build-breaker/web/buildMenu.ts:29` | In `build-breaker`, also leaving; the entry hides itself when the action is missing (`buildMenu.ts:34`). |
| Docs | `apps/console-web/plugins/README.md:33`, `_claude/memory/STATUS.md:106` (marked); `framework/spec/DESIGN-LANGUAGE.md:148` (a dated Oct 27 snapshot, leave as is) | |
| Health | none. `systems-check/server/healthchecks.py:233-241` registers `ci-main` with its own probe (`probes.py:132`) and auto-fix | Independent of this plugin. |
| Imports | it uses `axf_server.github`, `axf_server.storage`, `console_context` (`server/__init__.py:24-26`) | Framework code, stays. |
| Data / setting | `.axf-console/plugins/main-build-status/config.json`, env `AXF_MAIN_BUILD_STATUS_DIR` | No live data folder (default watch list in use). |
| Live state | `state.json` → `plugins.main-build-status: true`; its commands sit in the generated `console-commands/catalog-owner.json` | Regenerated after removal. |

`widget-check.mjs` here is run by its own `test.py` only; the `widget-check.mjs` hits elsewhere belong to `alerts-bell`.

### merge-queue-view

Provides `view:merge-queue`, `settings-tab:merge-queue`, nav and Builds menu entry (`web/index.tsx:133-136`, `web/menu.ts:7`), control target `panel:merge-queue` (`web/index.tsx:71`), route `GET /queue` (`server/__init__.py:36`), CLI `queue.mjs`. Declares `service:axf.merge-queue@2` (`plugin.json`) but registers no service in code. No data.

| Kind | Where | Note |
|---|---|---|
| **Kept screen navigates to its view** | `apps/console-web/plugins/build-orchestrator/web/index.tsx:127` (deep link), `:149` (action `build-orchestrator.merge-queue`), tab `web/ui.tsx:42` | With the plugin gone these navigate to a view nobody registers. |
| **Kept slot only it renders** | `build-orchestrator/web/index.tsx:271-273` fills `builds.merge-queue`; rendered at `merge-queue-view/web/index.tsx:115,123` | The orchestrator's queue table would have no page. |
| Optional capability | `build-orchestrator/plugin.json:25` (`optional: service:axf.merge-queue@2`) | Optional and unread in code; drop the line when the view moves. |
| Screenshot scripts | `apps/console-web/scripts/status-table-shots.mjs:68` (opens `view:merge-queue`), `apps/console-web/scripts/auto-lander-shots.mjs:72,99,105` (stubs `/api/plugins/merge-queue-view/queue`, opens the view) | Keep working once the orchestrator owns the view; the stubbed route lines are marked and removed by uninstall. |
| Glossary | `apps/console-web/plugins/glossary-index/terms.json:26` (`related: plugin:merge-queue-view`) | Relink to `plugin:build-orchestrator` (the same fix as `_claude/builds/reports/fix-main-ci-p2.md:29` after push-banner). |
| CI | `.github/workflows/android.yml:221-222` | Named step, marked; removed by `uninstall.mjs --all`. |
| Context menu | `build-breaker/web/buildMenu.ts:28` (`nav:merge-queue`) | In `build-breaker`, also leaving. |
| Docs | `apps/console-web/plugins/README.md:38` (marked); `framework/catalog/status.json:2452` (a build note, text only) | |
| Lander | `deploy/lander/lander-core.mjs:563-567` (`queueRows`), `deploy/lander/run.mjs:34` | The plugin reads these; they do not read the plugin. |
| Token manifest | `plugin.json` `tokens.uses: ["--fx-space"]` | Not in the baseline; nothing to drop. |
| Live state | no entry in `state.json` (on by default); no data folder | |

## Order for the removal build

1. `merge-queue-view`: move the view, nav and menu entry into build-orchestrator, relink the glossary term, then remove.
2. `builds-page`: repoint the two card suggestions (and `ref-links` if kept), regenerate the card fixture and mirrors, then remove with its `KNOWN_BANNERS` and baseline entries.
3. `build-breaker`, `main-build-status`: remove directly, with their baseline, `KNOWN_BANNERS` and help entries in the same PR.

Each removal: `node apps/console-web/plugins/<folder>/uninstall.mjs --all`, then `node framework/cli/plugin-lifecycle.mjs check <folder> --after-uninstall`, `node framework/cli/token-registry.mjs check`, `lazy-loader-check.mts`, `menu-reach.mts`, and `node apps/console-web/plugins/glossary-index/catalog.mjs --check`.
