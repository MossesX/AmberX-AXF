# Plugin removal check, step 5: shipped-features, whats-shipped, fable-rebuilds, snapshot-manager

Report only. No plugin, code or data was changed. Checked on main at `96e5dfb33` (Nov 28 2026).

Every path is relative to the repo root. `P/` stands for `apps/console-web/plugins/`.

## Verdicts

| Plugin | Verdict | What depends on it | What to move or edit first |
|---|---|---|---|
| `shipped-features` | **MOVE FIRST** | 1. The host service `shipped-features` runs plugin code on every pass (`axf-task shipped-sync` → `P/shipped-features/ledger/ledger.mjs sync`). With the folder gone the pass errors and never reaches its second task, `shipped-landed`. 2. `src/lazyEngine.ts` names the folder in `KNOWN_BANNERS`; `lazy-loader-check.mts` fails CI when a listed plugin no longer exists. 3. Plan Studio 2.0 (kept) opens "Shipped feature" links with the action `shipped-features.show:<ref>`. 4. The data store mirrors its SQLite ledger into Postgres (`ledger_*`, 12 tables) and three places name the file. 5. The build rule `shipped-features` names the folder in its text. 6. It is the only reader of the feature ledger: Brett's sortable list of features with live dates, plus the search / manifests / ship / link commands on MCP, voice and axHub, go with it. | 1. Host service: drop the `shipped-sync` task and keep `shipped-landed` (framework code) under a service that no longer points at the plugin: `deploy/host-services/services/shipped-features.json`, `workers/shipped-features.mjs`, `bin/axf-task`, then regenerate `sudoers.d/axf-host` and the host-service schemas. 2. Remove the name from `KNOWN_BANNERS`. 3. Point Plan Studio's `shipped` link at its own shipped panel (`P/plan-studio-2/web/shipped.tsx`) or drop the link type. 4. Decide what happens to the 371 MB ledger and the `ledger_*` tables (archive or drop), then remove the `ledger` mirror entries. 5. Reword the build rule in the build-rules store. Nothing to move for the rule itself: the fixer, `framework/cli/shipped.mjs` and the manifests in `_claude/builds/shipped/` are outside the plugin and keep working. |
| `whats-shipped` | **SAFE** (one line to edit in the same PR) | Nothing imports it, calls its routes or uses its actions. Only `src/lazyEngine.ts` names the folder in `KNOWN_BANNERS`, which the same CI check enforces. | Remove the name from `KNOWN_BANNERS` and regenerate `framework/spec/fixtures/page-toolbar-voice.json` (`--write`) in the removal PR. 508 KB of cache data, no Postgres table yet. |
| `fable-rebuilds` | **SAFE** | Nothing kept depends on it. Already switched off on the live console, keeps no data, and build rule `no-fable-rebuilds` says not to park Fable rebuilds at all. One menu item in `build-breaker` (itself on the removal list) and one help entry point at it. | Nothing to move. Tidy in the removal PR: the help entry (`help-src/console.py` and the generated `console.json`) and the `build-breaker` menu line if that plugin stays. The pending list and the rebuild reports belong to the framework and stay. |
| `snapshot-manager` | **KEEP** | It is the only provider of `axf.snapshots@1`. Container access (not on the removal list) refuses every approved change and every undo without it; Agent manager's container tools fall back to read only. | If it must go: move the snapshot service (`server/snapshots.py`, its routes and the Snapshots settings tab) into `container-access`, which is its only writer, before removing the folder. |

`node framework/cli/plugin-lifecycle.mjs check <folder>` reports all four as clean. That check allows data-store maps, fixtures, deploy and history files by design, so it does not catch the host service, the `KNOWN_BANNERS` list or the Plan Studio link below.

## shipped-features: evidence

What it is: the feature ledger grid (view `shipped-features`, settings tab, tab "Shipped"), a build-hook listener, 13 commands, a SQLite ledger in `.axf-console/plugins/shipped-features` (`P/shipped-features/plugin.json:13-43`). Enabled on the live console (default on), 371 MB of data.

**Host service (breaks if the folder goes)**
- `deploy/host-services/bin/axf-task:20` runs `node apps/console-web/plugins/shipped-features/ledger/ledger.mjs sync`.
- `deploy/host-services/services/shipped-features.json:3-12` service id, unit `axf-shipped-features.service`, `"plugin": "shipped-features"`, sudo tasks `shipped-sync` and `shipped-landed`.
- `deploy/host-services/workers/shipped-features.mjs:28-32` a failed sync returns before `shipped-landed` runs.
- `deploy/host-services/bin/axf-task:21` `shipped-landed` is `framework/cli/shipped.mjs landed` (framework code, stays).
- `deploy/host-services/sudoers.d/axf-host:28,37,48,61,79-81` generated from the manifests.
- `deploy/install-host-services.sh:64` Node 22 warning for this service.
- Lists that name the service id: `framework/core/host-services.mjs:69`, `framework/schemas/host-service.json:113`, `framework/schemas/host-service-mode.json:173`, `P/host-services/plugin.json:272` (and seven command descriptions, lines 51-247), `P/host-services/notify.json:20`, `P/systems-check/server/host_health.py:157`, `framework/spec/HOST-SERVICES.md:303`.
- Not lost: the orchestrator's own tick also ships landed builds (`P/build-orchestrator/pipeline.mjs:115`, `:1993-1995`).

**Console core names the folder**
- `apps/console-web/src/lazyEngine.ts:57` `KNOWN_BANNERS` includes `shipped-features`.
- `apps/console-web/scripts/lazy-loader-check.mts:86` fails with "KNOWN_BANNERS names a plugin that no longer exists".

**A kept screen links to it**
- `P/plan-studio-2/web/api.ts:152` `case 'shipped': return \`shipped-features.show:${l.ref}\``. The action is registered only in `P/shipped-features/web/index.tsx:23`. Without it the link opens nothing.
- Plan Studio does not read the ledger: it takes the manifest straight from the framework contract (`P/plan-studio-2/shipped.mjs:17`).

**Build rule (the gate) — the rule survives, its text needs a rewrite**
- `_claude/builds/build-rules/seed.json:1036-1044` rule `shipped-features`, check `fixer:shipped-features`, text names `apps/console-web/plugins/shipped-features`.
- `P/gate/fixers/shipped-features.mjs:14-23` the fixer only calls `framework/cli/shipped.mjs` and `framework/cli/shipped-files.mjs`; it is marked `axf-not-plugin:shipped-features` and imports nothing from the plugin.
- Fixer id in the framework lists: `framework/core/build-rules.mjs:41`, `framework/schemas/build-rules.json:48`, `framework/cli/build-rules-migrate.mjs:98`, `framework/spec/BUILD-RULES.md:85`.
- `framework/cli/shipped.mjs:30-36` imports only framework modules; manifests are written to `_claude/builds/shipped/<build>.json`.

**Build hooks**
- `P/shipped-features/plugin.json:29` `"buildHooks": "ledger/hook.mjs"`. Listeners are discovered from manifests (`framework/cli/build-hooks.mjs:52-58`), so nothing names this one. Removing it only stops ledger writes.
- `framework/cli/builds-live.mjs:458-461` drops events in the console outbox "its Shipped features sync delivers"; the outbox is drained by `ledger.mjs sync` (`P/shipped-features/ledger/ledger.mjs:39`). Check that another listener drains it once the sync is gone.

**Data and Postgres**
- `services/axf-data/tables.py:921` `DEFAULT_MIRROR = 'plugins/shipped-features/ledger.sqlite=ledger,…'`.
- `framework/cli/data.mjs:25` and `P/data-store/server/routes.py:140-141` map the word `ledger` to the same file; `P/data-store/plugin.json:142` describes it.
- `framework/schemas/data-store-paths.json:164` path map entry.
- `framework/spec/DATA-INVENTORY.md:144` "`ledger.sqlite` 207 MB → `ledger_*` mirror (exists, 12 tables)".
- Tests that use the path as sample data only: `services/axf-data/test_pg.py:500-572`, `services/axf-data/test_store.py:315-319`, `framework/spec/check-builds-store-data.mjs:239-251`, `framework/spec/check-data-store.mjs:59,292-295`, `framework/spec/check-data-store-migration.mjs:83`.

**CI**
- `.github/workflows/android.yml:209-210` runs `P/shipped-features/test.mjs`; both lines carry the `axf-plugin:shipped-features` marker, so `uninstall --all` strips them.
- `framework/spec/check-feature-ledger.mjs:20-21` tests the framework contract only, no plugin import. It stays green.
- `framework/spec/fixtures/page-toolbar-voice.json:855-872` lists its three toolbar buttons; regenerate with `--write`.

**No dependents found for:** its routes (`/api/plugins/shipped-features/*`), `shipped-features.open` / `.sync`, the `?shipped=` deep link, notify types (none), control@1 targets beyond its own toolbar, other apps (`apps/axhub-web/src` has only the baked framework copy).

## whats-shipped: evidence

What it is: the "What's new" banner widget and panel, built from merged PRs, the builds store, reports and the changes log (`P/whats-shipped/plugin.json:8-16`). Enabled on the live console, 508 KB of cache.

- `apps/console-web/src/lazyEngine.ts:57` `KNOWN_BANNERS` includes `whats-shipped`; `apps/console-web/scripts/lazy-loader-check.mts:86` fails if it is left there.
- `apps/console-web/scripts/lazy-loader-check.mts:37,42-43` uses the name as test strings only.
- `framework/spec/fixtures/page-toolbar-voice.json:1184-1201` its three toolbar buttons; regenerate.
- `framework/spec/DATA-INVENTORY.md:150` planned tables `shipped_feed`, `shipped_pr_files`; neither exists in `services/axf-data/tables.py`.
- `framework/assets/status/shipped.json` is a framework asset the widget uses; it stays and nothing else reads it.
- Its server reads only framework modules (`P/whats-shipped/server/__init__.py:37-39`); it does not use the shipped-features ledger.
- No importer, route caller, action caller, capability service, build hook, host service or CI line outside the folder. Doc lines in `apps/console-web/plugins/README.md:35` and `framework/spec/PORTING.md:151` are in its `lifecycle.mentions`.

## fable-rebuilds: evidence

What it is: a view of pending items parked for Fable, with chips in Plan features and Pending rows (`P/fable-rebuilds/plugin.json:8-10`). State on the live console: `false` (off). No data folder exists.

- `P/build-breaker/web/buildMenu.ts:26` menu item with action `fable-rebuilds.open` (build-breaker is on the removal list).
- `apps/console-web/src/assets/help/console.json:300` and `_claude/builds/help-src/console.py:54` help entry for `view:fable-rebuilds`.
- `_claude/builds/build-rules/seed.json:1791-1793` rule `no-fable-rebuilds`: "Don't add Fable rebuild items to any list". This is a rule id, not a link to the plugin, and it is the reason the plugin is obsolete.
- `framework/cli/build-rules-migrate.mjs:89` the same rule id.
- `P/fable-rebuilds/hooks.mjs:1-2` "keeps no data of its own"; it reads `framework/plan/pending.json` and `_claude/memory/docs/rebuilds/` (49 files), both framework-owned.
- The slots `plan.feature` and `pending.item` and the context targets it adds to are hosted by other plugins; it only contributes (`P/fable-rebuilds/web/index.tsx:36-66`). No pending item carries `"source": "fable-rebuilds"`.
- `framework/spec/token-manifest-baseline.json:8` and `framework/spec/DESIGN-LANGUAGE.md:148` are shrink-only lists; a leftover name does not fail CI.

## snapshot-manager: evidence

What it is: snapshots of container files before every approved change, restore, retention; provides `service:axf.snapshots@1` (`P/snapshot-manager/plugin.json:10-11`, `P/snapshot-manager/server/__init__.py:23`). Enabled on the live console; 8 KB of data (settings only, no snapshots stored today).

**Kept plugins that need the service**
- `P/container-access/server/service.py:460-462` approving a batch: "Snapshot Manager isn't installed or enabled, so nothing is written".
- `P/container-access/server/service.py:563-567` undo calls `snaps.restore(...)`; refused without the service.
- `P/container-access/server/__init__.py:51` and `P/container-access/web/panels.tsx:35` status line.
- `P/container-access/plugin.json:12` declares it optional, but every write path requires it.
- `P/agent-manager/server/containers.py:78,121-122` write tools answer "Not applied: Snapshot Manager isn't installed".
- `P/agent-manager/server/engine.py:40-46` agents become read only; `P/agent-manager/web/settings.tsx:138`, `web/views.tsx:53` show it.
- `P/agent-manager/plugin.json:22` optional service.
- `P/feature-assist/server/__init__.py:91`, `web/ui.tsx:161,239` (feature-assist is on the removal list).
- `P/snapshot-manager/uninstall.mjs:7` says the same: "Without it, Container access refuses every change batch".

**Tests**
- `P/container-access/test.py:430-439` finds the real provider by capability and skips that block when none exists, so CI stays green; the write path would then be covered by fakes only.
- `P/agent-manager/test.py:360,402` uses a fake provider.

**Not related**
- `services/axf-data/pg.py:102,626-655` and `store.py:196` are the data store's own namespace snapshots (`data-manifest@1`); they share the word only.
- `framework/spec/DATA-INVENTORY.md:159` plans a `snapshots` table for its data; it does not exist yet.
- `framework/spec/json-data-writes.baseline.json:55` and `framework/spec/token-manifest-baseline.json:11` are shrink-only baselines.

## What was checked

Imports, capability services, routes, MCP commands, CLI calls, nav and menu links, actions, context targets, slots, settings, notify types, data files and Postgres tables, searched by folder name, snake-case name, route prefix, action prefix, service id, contract id and env var across `framework/`, `apps/` (console, axHub, Molly, Walkthrough Studio), `deploy/`, `services/axf-data`, `.github/workflows` and `_claude/builds/build-rules`. History files (`changes/`, `sessions/`, `_claude/builds/shipped/`, `_claude/memory/`) and the baked framework copies under `apps/*/src/axf` were excluded as non-dependencies. Live state and data sizes were read from `/opt/axf/.axf-console` on the VPS.

Not checked: the AmberX Android app source (not in this repo) and whether the build-hook outbox has another drainer in host mode (flagged above).
