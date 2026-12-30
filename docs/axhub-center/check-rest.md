# axHub centre: check of the rest of what Brett asked for (report only)

Brett, Dec 29 2026: axHub is the central server. All data, all settings and all databases are on axHub or reachable
through axHub. axHub does not go through anything to get anywhere. The console container is only UI.

This step checks five points against the code on `claude/pv1-p-4e1ab339-step-s-424f56cc` (Dec 30 2026, base
`2b8a72455`). Nothing was changed except this file and the step's notes file. Companion report:
`docs/axhub-center/audit-stores.md` (every store and how axHub reaches it).

Rules version: d28-b55a7c63 (the framework's shipped defaults).

## Tests run (real output)

| Test | Output | Result |
| --- | --- | --- |
| `npx -y tsx framework/core/amberx-plugin-contract.test.ts` | `amberx-plugin-contract: 118 passed, 0 failed (12 rules, 8 plugin folder(s) checked)` | pass |
| `npx -y tsx framework/core/amberx-plugin-loader.test.ts` | `amberx-plugin-loader: 125 passed, 0 failed` | pass |
| `npx -y tsx framework/core/amberx-apps.test.ts` | `✓ amberx-app@1: 88 checks` | pass |
| `npx -y tsx framework/core/amberx-no-disk-writes.test.ts` | `amberx-no-disk-writes: 149 passed, 0 failed (25 files read, 78 statements sent)` | pass |
| `node framework/core/storage-guard.test.mjs` | `storage-guard: ok (41 checks, 298 files read; still local: 41 uses in 12 files)` | pass (baseline) |
| `node framework/core/storage-guard.test.mjs --strict` | 41 findings, e.g. `✗ framework/libs/workspace/store.ts:66: keeps data in browser storage; …` | **fail** (exit 1) |
| `node framework/cli/check-theme.mjs` | `✓ theme-conformant — 1363 file(s) checked, 380 tokens known` (`frozen code: 286 finding(s) held at the baseline`) | pass (baseline) |
| `node framework/cli/check-controls.mjs` | `✓ controls — every plugin and library button is a framework control` | pass |
| `node framework/spec/check-skin-coverage.mjs` | `check-skin-coverage: 54 types · slot 30 · parts 14 · reference 3 · bundle 4 · none 3 · uncovered 0` | pass |

The passing tests hold only what they read. Gaps in what they read are findings below (3.6, 3.7).

## 1. Plugins are plugins

All eight folders in `apps/devconsole/plugins` (build-studio, phone-connect, pipeline, rules, sandbox, skins, users,
xgallery) have a `plugin.json` that passes `checkPlugins` (contract test above), and all load through
`createPluginLoader` (`apps/devconsole/server/main.ts:189`; app plugins through the registry, the rest at
`main.ts:246-250`). Under amberx-plugin@1 there is no `install.mjs` / `uninstall.mjs`: install, turn off and uninstall
are the loader's (`framework/core/amberx-plugin-loader.ts:68-78`, `uninstall` at `:370`, `leftovers` for rule `gone`).
No plugin is loaded by hand. What is wired by hand is the back end the plugins sit on, and names of plugins inside the
host and the framework:

| # | What | Where | Why it is not what Brett asked for |
| --- | --- | --- | --- |
| 1.1 | The rules store's commands (`amberx.rules.*`) are added to the shell by hand in the host; the Rules plugin is only the screen on top | `apps/devconsole/server/main.ts:179-184` | A back end of a plugin's feature lives in the console process and is wired in code, not through the plugin contract |
| 1.2 | The accounts, users and people commands are added by hand; the Users plugin is only the screen on top | `main.ts:166-168`, `:298`, `:302-320` | Same as 1.1; the Users plugin cannot be removed with its back end |
| 1.3 | The host names the `users` plugin by id to give it the users section on its settings page | `main.ts:215` (`app.id === 'devconsole' \|\| app.id === 'users'`) | The host knows a plugin by name; contract rule `alone` / `talk` says any plugin can be missing and is reached only by commands |
| 1.4 | The host names a plugin's command by its full id | `main.ts:271` (`sendBuild: 'sandbox.approve'`) | Same as 1.3 (it answers `not_available` if Sandbox is gone, but the name is hard-wired) |
| 1.5 | The framework names the `skins` plugin as the Skin Manager app and opens it by name | `framework/core/amberx-skin-library.ts:55` (`SKIN_MANAGER_APP = 'skins'`), `framework/core/amberx-skins.ts:679` (`amberx.open {app:'skins'}`), dock button `framework/core/amberx-desktop.ts:407` | The framework may not name a plugin folder; a skin manager plugin of another name would not be found |
| 1.6 | The Pipeline plugin's real work is Python on the VPS host (`drive.py`, `host/*.py`, cron `/etc/cron.d/devconsole-pipeline`), outside the loader, and it reaches Build Studio by `docker exec` into the console container | `apps/devconsole/plugins/pipeline/README.md:13-14`, `apps/devconsole/plugins/pipeline/host/door.py:1-12` | Half the plugin is not loaded, turned off or uninstalled by the loader; and its data is reached through the console container, not through axHub |

## 2. Apps are apps

The app registry (`framework/core/amberx-apps.ts`, made at `main.ts:219`) holds one app: `devconsole`
(`apps/devconsole/app.manifest.json`), with the plugins `sandbox` and `build-studio`. The app itself has no icon
(`"desktop": false`) and is only a holder for those two plugins.

| # | What | Where | Why it is not what Brett asked for |
| --- | --- | --- | --- |
| 2.1 | Six plugins stand on the desktop as apps of their own but are not in the app registry: `phone-connect`, `pipeline`, `rules`, `skins`, `users`, `xgallery` (no `app` in their `plugin.json`) | loaded at `main.ts:246-250` (`standaloneFolders`, `apps/devconsole/server/plugins.ts:33-35`); listed as `kind: 'plugin'` at `main.ts:234-237` | They look and act like apps (own icon, own window) but are plugins; `apps.apps()` does not list them. Phone Connect in particular is an app (it has a phone side) built in as a plugin |
| 2.2 | The Dev Console is an app that is nothing but two plugins, with no screen and no desktop icon; it opens by voice only | `apps/devconsole/app.manifest.json` (`plugins: [sandbox, build-studio]`, `desktop: false`) | An app built in as a bag of plugins; the line between app and plugin is drawn by whether a manifest names an `app`, not by what the thing is |

Correct: no app is shipped as a plugin folder with an `app.manifest.json`, and no plugin folder carries an app
manifest. The registry restores the installed list from Postgres (`main.ts:241`).

## 3. Data is in Postgres

The new console's server keeps its data in Postgres (`openDatabase`, `main.ts:65-80`; every store goes through
`createAmberxDb`), and nothing in `apps/devconsole` (server, desk script, plugin code) calls a file write or browser
storage (grep for `writeFile*`, `appendFile*`, `createWriteStream`, `copyFile*`, `localStorage`, `sessionStorage`,
`indexedDB`, `caches.open`, `document.cookie =` found none outside tests and test scripts). `amberx-db-standin.ts` is
used only by tests and by ci-checks path lists (`framework/cli/ci-checks.mjs:815-823`), never by `main.ts`.
What is not Postgres:

| # | What | Where | Why it is not what Brett asked for |
| --- | --- | --- | --- |
| 3.1 | The framework's file modes of the data layer still write files (journals, atomic writes, etags, blobs) | `framework/core/data-files.mjs:210, 227, 284, 380, 433, 436, 447, 449, 461`; `framework/core/data-store.mjs:383, 394, 396` | Data on disk; held by the `STILL_LOCAL` baseline, `--strict` fails |
| 3.2 | Framework runtime and settings keep values in browser storage | `framework/core/runtime.ts:195, 203, 975, 980`; `framework/core/settings.ts:251, 261` | Settings in the browser. The new console's page does not use them, but every app baking the framework does |
| 3.3 | Framework libraries keep data in browser storage | `framework/libs/alerts/index.tsx:63, 64, 66, 79`; `alerts/alerts-sw.js:12` (Cache API); `apiclient/client.ts:37, 39`; `approvals/details.ts:310, 320`; `docstore/index.ts:45, 47, 50, 53, 55, 157` (localStorage + indexedDB); `hubstore/index.ts:245, 247`; `mcp/host.ts:111, 112`; `workspace/store.ts:59, 66` | Data and settings kept on the device, not on axHub (all 41 uses are in the storage-guard `--strict` output) |
| 3.4 | The pipeline host reads the headless runs' end lines from a JSONL file on disk | `apps/devconsole/plugins/pipeline/host/launcher.py:380` (`/var/tmp/axf-headless/events.jsonl`, written by `deploy/claude-headless.sh`) | A run journal is data, kept as a file, not a Postgres table; axHub cannot read it |
| 3.5 | The pipeline host writes its own files into the worktrees and the git folder | `host/launcher.py:56` (`pv1-*.log`, `pv1-*.jsonl`), `:278` (brief file), `:308` (`info/exclude`); `host/prci.py:160, 173, 216, 283` (PR body files); `host/together.py:180, 310, 314, 458`; `host/splitter.py:492` | Mostly build workspace (git files, briefs, PR bodies), which is not data; but the `pv1-*.jsonl` run logs are data on disk |
| 3.6 | State kept only in memory, shared by everyone the shell serves | `apps/devconsole/plugins/rules/index.ts:244` (`ticked`: which rules are ticked); `apps/devconsole/plugins/pipeline/index.ts:72`, `proof.ts:149`, `switchover.ts:134` (`armed`: ask-first windows, 30 s) | Not saved anywhere; a restart forgets it, and it is one value for all people, not per person. Small (the code calls `ticked` "not data"), but it is not Postgres |
| 3.7 | No guard reads the console's own server, plugins or the pipeline's Python | `framework/core/storage-guard.test.mjs:45` (`SCOPE = framework/(core\|libs\|react)`); `amberx-no-disk-writes.test.ts` reads 25 framework files | A disk write added to `apps/devconsole/server`, a plugin or `pipeline/host/*.py` would pass both tests; only the json-data check (`framework/spec/check-json-data-writes.mjs`) reaches Python |

## 4. The console container holds only UI

It does not. `apps/devconsole/server/main.ts` runs all of these inside the console container. The audit's list is
confirmed, with line numbers corrected to the line that makes each piece (the audit's number was often the comment
above it):

| Piece | Audit said | Actual line | Note |
| --- | --- | --- | --- |
| File store (amberx-files@1) | 117 | 117 (`createAmberxFiles`), relay 122, commands 135-136, sweep timers 139-141 | correct; the relay streams every file's bytes through the console (`main.ts:326`) |
| Accounts | 166 | 166 (`createAccounts`), commands 168 | correct |
| Rules store | 179 | 179 (`createRulesStore`), rules book 180, commands 181, seed 184 | correct |
| App registry | 196 | 219 (`createAppRegistry`); 196 is only `let registry` | corrected |
| Settings | 210 | 210 (`createAppSettings`), settings pages 223 (`createSettingsPages`) | correct; pages added |
| Skins | 277 | 279 (`createSkinLibrary` + `createSharedSkins` 281), 283 (`createSkinPreview`), adopt 284; 277 is a comment | corrected |
| Screen edits | 257 | 263 (`createAppEdit`), settle 286-288; 257 is a comment | corrected |
| Landing | 264 | 268 (`createEditLand`); 264 is a comment | corrected |
| Page error log | 150 | 151 (`shell.extend(pageErrorCommands())`); 150 is a comment | corrected |
| axHub's way in at /mcp | 289 | 291 (`createHubService`); 289 is a comment | corrected |

Also run inside the console and missing from the audit's list:

| # | What | Where |
| --- | --- | --- |
| 4.1 | Database schema migration on every start (makes the schemas and roles of every app and plugin) | `main.ts:76` (`createAmberxDb({ sql }).migrate()`) |
| 4.2 | The owner account lookup, every minute | `main.ts:160-165` |
| 4.3 | The host's own commands | `main.ts:148` |
| 4.4 | The plugin loader, which runs every plugin's back-end code (Build Studio, Pipeline, Phone Connect timers) in the console process | `main.ts:189`, `:246-250` |
| 4.5 | Tips policy (a row of the console's own) | `main.ts:204` |
| 4.6 | A whole shell per signed-in user (user desks), with its own stores | `main.ts:206` (`createUserHost`), users policy 207 |
| 4.7 | The owner's account hands: add, pause, limit, remove; calls axHub's users API with Brett's session | `main.ts:302-320` (`createPeople`, `createHubUsers` 304) |
| 4.8 | The request host itself: shell commands, voice, look CSS, fonts, health (`/api/shell`, `/api/shell/run`, `/api/shell/voice`, `/look.css`, `/axf.css`, `/fonts/`) | `main.ts:322`, `apps/devconsole/server/host.ts:584-745` |

Why it is not what Brett asked for: every row above is back end (stores, commands, timers, migrations, a file relay,
an MCP server), so the console container is not only UI. axHub reaches this data through the console (`/mcp` at
`main.ts:291`, and the pipeline through `docker exec devconsole`, finding 1.6), which is axHub going through something
to get somewhere.

## 5. Every look uses tokens

The console's look code is close to clean. Scanned: `apps/devconsole/desktop.css`, `desk/*.css`, `desk/*.mjs`,
`main.mjs`, `dropdown.mjs`, `page-parts.mjs`, `page-errors.mjs`, every plugin's `screen.ts` and `index.ts`
(61 files), and the four token engines. No hex, `rgb()` / `hsl()` or named colour, no font name, no `var()` fallback,
no fixed `color-mix` percentage and no hard-coded size in px / rem / em was found in the console's look code, except:

| # | What | Where | Why it is not what Brett asked for |
| --- | --- | --- | --- |
| 5.1 | Pill radius written as `999px` | `apps/devconsole/desk/dock.css:78, 99, 155`; `desk/skin.css:24`; `desk/windows.css:67` | A size by hand instead of a radius token (the old console allowed fixed pill radii; rule 2 of the new rules has no such exception) |
| 5.2 | Stacking order as bare numbers | `desk/dock.css:140` (55), `:145` (56); `desk/menu.css:9` (2); `desk/phone.css:59` (80); `desk/skin.css:28` (95); `desk/widgets.css:15` (1), `:50` (2); `desk/windows.css:4` (50), `:6` (57) | Layer values by hand; no z-index tokens exist, so a skin cannot change them, and the numbers must be kept in step by hand across five files |
| 5.3 | Compiled CSS floors a row height at `1.2em` | `framework/core/engines/looktokens.ts:206, 209` (`--fx-row-h:max(1.2em, …)`) | A size by hand in the engine's output, not from a token |
| 5.4 | Compiled CSS writes font stacks by hand for "System" and "Serif" | `framework/core/engines/looktokens.ts:218` (`system-ui, sans-serif`, `serif`) | Fonts by hand; the theme's display and mono fonts are tokens, these two are not |
| 5.5 | Component token defaults in px | `framework/core/engines/component-tokens.mjs:125` (`indicatorSize` `2px`), `:146` (`radiusPills` `999px`), `:150` (`radiusChips` `999px`) | Defaults of token definitions (the token file itself is exempt), but they are lengths by hand rather than a style token (`border-w`, `radius.*`) like the others in the same file |
| 5.6 | The theme check passes on a baseline | `framework/spec/conform-baseline.json` (286 findings held, `check-theme.mjs` output above) | Old frozen code still has hand-written values; the baseline only comes down |

Not findings: `desk/menus.mjs:5`, `desk/panes.mjs:5`, `desk/window-place.mjs:5` set `left` / `top` / `width` /
`height` in px from the pointer or a saved window place (positions, not look values). `opacity: 1` on hover in
`desk/windows.css:113-118` resets a token-driven opacity. `token-registry.mjs` and `control-tokens.mjs` hold no hand
values (the one hex at `token-registry.mjs:918` is in a comment).

## What is right

- All 8 new-console plugins pass the contract (118 checks, 12 rules) and load only through the plugin loader; install,
  turn off and uninstall are the loader's, with `leftovers` checked (125 loader checks pass).
- Plugin screens are data only: no styles, classes or sizes in any `screen.ts`; the desktop draws them.
- The app registry passes its 88 checks; installed apps are a row in Postgres, not a file.
- Nothing in `apps/devconsole` writes a file or uses browser storage; every store goes through `createAmberxDb` to
  Postgres (149 no-disk-writes checks pass); the stand-in database is used by tests only.
- The console's CSS and script use `--fx-*` tokens throughout (spacing, radii, borders, colours, opacity mixes,
  motion); `check-theme`, `check-controls` and `check-skin-coverage` pass, with 0 uncovered asset types.
