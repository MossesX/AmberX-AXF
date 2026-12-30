# axHub as the centre: every store of the new console and how axHub reaches it

Audit, Dec 30 2026 (build p-4e1ab339, step s-f4949f71). Changes nothing: no code, setting, row or container was
touched. Rules version: d28-b55a7c63 (the framework's shipped defaults).

## How it was read

- **Code:** `apps/devconsole/server/{main,plugins,files,hub-service}.ts`, `framework/core/amberx-{db,mcp,settings,skins,files,apps}.ts`,
  `amberx-db-schema.sql`, `rules-store.ts`, the store names in `rules-book.ts`, `amberx-accounts.ts`, `amberx-people.ts`,
  `amberx-desktop.ts`, `desktop-*.ts`, `amberx-skin-library.ts`, `amberx-edit*.ts`, `amberx-users.ts`, every
  `apps/devconsole/plugins/*/plugin.json`, and `deploy/axhub/*.downstream.json`.
- **Real rows:** read-only (`SET default_transaction_read_only = on`, `SELECT` and `count(*)` only) in Postgres
  database `amberx` in container `axf-data-db`, as its superuser (which sees every user's rows, past row-level security).
  Only names and counts were read, never a value. Counts are exact `count(*)`, taken Dec 30 2026.
- **Containers:** `docker inspect` (mounts, networks, names of env variables only), the console's start log, and
  name lookups from inside axHub's container (`axhub-james`).
- **axHub's own list:** read-only from axHub's SQLite (`services` table, `mode=ro`). Calling `list_services` was not
  allowed in this session, so the Dec 29 list of 7 connections was **not re-read live**; see below.
- No secret, token or database address is in this report.

## How the pieces sit (checked)

- `devconsole` (the console): read-only root file system, **no volume**, on networks `axf-data` and `coolify`. It holds
  `AMBERX_DATABASE_URL` (Postgres `amberx`), `AMBERX_FILES_URL` (the file service) and `AMBERX_MCP_TOKEN` (axHub's door).
  Confirmed: no data is kept in the console container.
- `axf-data-db` (Postgres 16): databases `amberx` (130 MB, the new console), `amberx_sandbox` (110 MB, the sandbox),
  `axfdata` (18 GB, the old console's data-store@1, 51 tables) and `postgres`. Only on network `axf-data`.
- `devconsole-files` (file service, amberx-files@1): bytes in bind `/var/lib/devconsole-files` → `/data`. Only on
  network `axf-data`. **0 files** on disk today.
- `axhub-james` (axHub): only on network `coolify`. From inside it, `axf-data`, `axf-data-db` and `devconsole-files`
  **do not resolve**; `devconsole` and `axf-console` do. So axHub can reach no database and no file store directly
  today, only the two consoles' `/mcp` doors.
- axHub's `services` table holds one stored row (`amberx`, the phone). The other connections (`axf-console`,
  `devconsole`, `github`, `hostinger`, `vps`, built-in `axhub`) are not rows there; they come from axHub's own
  configuration, which this audit did not open. `axf-data` is in neither: `deploy/axhub/axf-data.downstream.json`
  (12 tools, `http://axf-data:7700/mcp`, network `axf-data`) is written in the repo but **not registered**, and could
  not work as written anyway, because axHub's container is not on that network.
- What the console offers axHub at `/mcp` (start log, Dec 29 23:28): 387 tools from owners `amberx` (the shell,
  which carries `amberx.rules.*`, accounts, page errors, files), `build-studio`, `phone-connect`, `pipeline`, `users`.
  Not offered: `rules` (plugin), `skins`, `sandbox`, `xgallery`. The live image does not load X Gallery yet (merged
  after it was built). The repo's `devconsole.downstream.json` lists 159 tools: it is behind the live door.

How the tables are made (amberx-db@1): one schema and one role per owner, `ax_<owner>` with `/` → `$` and `-` → `_`
(`plugins/build-studio` → `ax_plugins$build_studio`), each with `amberx_settings` (key/value), `amberx_rows`
(`tbl`, `id`, `data`), `amberx_docs` (`name`, `data`), `amberx_changes`, `amberx_files`, `amberx_file_grants`, all with
`user_id` and row-level security. The register is `amberx_admin.owners` (10 owners today).

## The table

Store id = `<schema>/<table>/<tbl, doc or key>`; the later step that links axHub to each store keeps these ids.
"Through the console" = only via `devconsole` `/mcp` (shell commands). Rows = exact count, all owned by 1 user id
(the owner account) unless said.

| Store id | Plugin or app | What is kept | Where | How axHub reaches it today | Real rows read | Right? |
|---|---|---|---|---|---|---|
| `ax_plugins$build_studio/amberx_rows/items` | Build Studio | data: plans and builds | Postgres `amberx` | through the console (`build-studio_*`) | yes, 73 | right place; not direct |
| `ax_plugins$build_studio/amberx_rows/archive` | Build Studio | data: archived plans and builds | Postgres `amberx` | through the console | yes, 2014 | right place; not direct |
| `ax_plugins$build_studio/amberx_rows/state` | Build Studio | data: Build Studio state (driver, brake, …) | Postgres `amberx` | through the console | yes, 12 | right place; not direct |
| `ax_plugins$build_studio/amberx_rows/test-log` | Build Studio | data: test lane runs | Postgres `amberx` | through the console | yes, 0 (declared, empty) | right place; not direct |
| `ax_plugins$build_studio/amberx_settings` | Build Studio | settings (`buildsAtOnce` saved; 6 more at default) | Postgres `amberx` | through the console | yes, 1 | right place; not direct |
| `ax_plugins$pipeline/amberx_rows/{state,passes,alerts,switchover,proof}` | Pipeline | data: switch, passes, alerts, switch-over, proof | Postgres `amberx` | through the console (`pipeline_*`) | yes, 1 + 2 + 15 + 1 + 1 = 20 | right place; not direct |
| `ax_plugins$pipeline/amberx_docs/settings-page.json` | Pipeline | settings: its settings page state | Postgres `amberx` | through the console | yes, 1 | right place; not direct |
| `ax_plugins$pipeline/amberx_settings` | Pipeline | settings (6 declared, all at default) | Postgres `amberx` | through the console | yes, 0 | right place; not direct |
| `ax_plugins$phone_connect/amberx_rows/{notices,state}` | Phone Connect | data: notices for the phone, carrier check-in | Postgres `amberx` | through the console (`phone-connect_*`) | yes, 14 + 1 = 15 | right place; not direct |
| `ax_plugins$phone_connect/amberx_settings` | Phone Connect | settings (`approval`, `overtime` saved) | Postgres `amberx` | through the console | yes, 2 | right place; not direct |
| `ax_apps$phone_connect/amberx_settings` | Phone Connect (as a desktop app) | settings: level (`level`) | Postgres `amberx` | through the console | yes, 1 | right place; not direct; split from the plugin's own schema |
| `ax_plugins$sandbox/amberx_rows/{requests,reviews,gate}` | Sandbox | data: resets, builds waiting, main protection | Postgres `amberx` | **not at all** (Sandbox offers no tool; approve/deny are Brett's) | yes, 2 + 0 + 1 = 3 | right place; no read path for axHub |
| `ax_plugins$sandbox/amberx_settings` | Sandbox | settings (`branch`, `keep`, at default) | Postgres `amberx` | not at all | yes, 0 | right place; no read path |
| `ax_framework$rules/amberx_rows/rules` | Rules store (rules-store@1) | data: the framework rules, his changes kept | Postgres `amberx` | through the console (`amberx.rules.*`) | yes, 59 | right place; not direct |
| `ax_framework$rules/amberx_rows/{history,results,proposals,plans}` | Rules book (rules-book@1) | data: history, check results, proposals, parked plans | Postgres `amberx` | through the console | yes, 5 + 0 + 0 + 0 = 5 | right place; not direct |
| `ax_framework$rules/amberx_settings/{rev,historySeq}` | Rules store | data counters (kept as settings) | Postgres `amberx` | through the console | yes, 2 | right place; not direct |
| `ax_plugins$rules/amberx_rows/{views,layout,drafts}` | Rules (plugin, the screen) | data: saved views, layout, unsaved drafts | Postgres `amberx` | **not at all** (rules plugin not offered) | yes, 0 | right place; no read path |
| `ax_plugins$rules/amberx_settings` | Rules (plugin) | settings (`rowHeight` saved) | Postgres `amberx` | not at all | yes, 1 | right place; no read path |
| `ax_plugins$amberx_shell/amberx_rows/accounts` | Shell: accounts (amberx-accounts@1) | data: stable id per hub account | Postgres `amberx` | through the console | yes, 13 | right place; not direct |
| `ax_plugins$amberx_shell/amberx_rows/people` | Shell / Users (amberx-people@1) | data: paused, limits per account | Postgres `amberx` | through the console (`users_*`) | yes, 1 | right place; not direct |
| `ax_plugins$amberx_shell/amberx_rows/page-errors` | Shell: page error log (amberx-page-errors@1) | data: one row per page error | Postgres `amberx` | through the console | yes, 16 | right place; not direct |
| `ax_plugins$amberx_shell/amberx_rows/skin-picks` | Shell / Skins (amberx-skin-preview@1) | data: logged skin picks | Postgres `amberx` | through the console (shell only; `skins` not offered) | yes, 21 | right place; not direct |
| `ax_plugins$amberx_shell/amberx_rows/{skin-copies,skin-offers,landings}` | Skin library, edit landing | data: his skin copies, offers, landings asked | Postgres `amberx` | through the console | yes, 0 (none made yet) | right place; not direct |
| `ax_plugins$amberx_shell/amberx_docs/appearance.json` | Shell: look (amberx-look@1, "axHub's appearance document") | settings: the skin in force | Postgres `amberx` | through the console | yes, 1 | **not right**: called axHub's appearance document, but axHub cannot read it |
| `ax_plugins$amberx_shell/amberx_docs/apps.json` | App registry (amberx-apps.ts) | settings: which apps are installed | Postgres `amberx` | through the console | yes, 1 | right place; not direct |
| `ax_plugins$amberx_shell/amberx_docs/{desktop.json,dock.json,desk-look.json,desk-widgets.json,desktop-settings.json,desk-tips.json}` | Desktop (amberx-desktop, desktop-*) | settings: desktop, dock, look, widgets, desktop settings, tips | Postgres `amberx` | through the console | yes, 6 (1 each) | right place; not direct |
| `ax_plugins$amberx_shell/amberx_docs/{users.json,desk-tips-users.json,skin-library.json,skin-shared.json,skin-landed.json,dock-prefs.json,desk-leave.json}` | Users policy, skin library, desktop | settings | Postgres `amberx` | through the console | yes, 0 (none saved yet: defaults in force) | right place; not direct |
| `ax_apps$devconsole/amberx_rows/changes` | Dev Console: edit mode (amberx-edit@1) | data: logged screen edits | Postgres `amberx` | through the console | yes, 24 | right place; not direct |
| `ax_apps$devconsole/amberx_docs/assets.json` | Dev Console: edit mode | data: the edited assets | Postgres `amberx` | through the console | yes, 0 | right place; not direct |
| `ax_apps$devconsole/amberx_settings` | Dev Console: settings page (amberx-settings.ts) | settings (`level`, `levelBar`) | Postgres `amberx` | through the console | yes, 2 | right place; not direct |
| `ax_apps$users/amberx_settings` | Users (as a desktop app) | settings (`level`) | Postgres `amberx` | through the console | yes, 1 | right place; not direct |
| `ax_plugins$users/*` | Users (plugin) | settings (5 declared) | **no schema yet** | through the console (`users_*` read the shell's rows) | yes, none: owner not registered | right (nothing saved yet); its data is the shell's `accounts`/`people` |
| `ax_plugins$skins/*` | Skins (plugin) | settings (3 declared), no data | **no schema yet** | not at all (`skins` not offered) | yes, none: owner not registered | right (nothing saved yet); no read path |
| `ax_plugins$xgallery/amberx_files` + `amberx_file_grants` | X Gallery (plugin) | files: photo and video records | **no schema yet** | not at all (not loaded in the live image, not offered) | yes, none: owner not registered | not live yet |
| `ax_plugins$xgallery/amberx_settings` | X Gallery (plugin) | settings (5 declared) | no schema yet | not at all | yes, none | not live yet |
| `<every owner>/amberx_files` + `amberx_file_grants` | File store (amberx-files@1), records | files: one record per file, grants | Postgres `amberx` (in each owner's schema) | through the console (files commands; bytes via `/api/files/` relay) | yes, 0 in all 10 owners | right place; not direct |
| `devconsole-files:/data` | File store, bytes | files: the bytes | bind `/var/lib/devconsole-files` on the VPS | **not at all** (axHub not on network `axf-data`) | yes, 0 files on disk | **not right**: a file kept on the VPS disk, not on axHub; no path from axHub |
| `<every owner>/amberx_changes` | Every owner | data: change log of settings | Postgres `amberx` | through the console | yes, 0 in all 10 | right place; not used yet |
| `amberx_admin/{meta,owners,backups,statements}` | amberx-db@1 itself | data: schema version 5, owner register, backups, statement log | Postgres `amberx` | not at all | yes, 4 + 10 + 0 + 30 | right place; no read path |
| `amberx_backup/{amberx_docs,amberx_settings,amberx_rows,amberx_schema}` | amberx-db@1 version 1 tables | data: the v1 tables, kept until 2027-01-07 | Postgres `amberx` | not at all | yes, 3 + 2 + 0 + 1 | right (drops after 2027-01-07) |
| `amberx_sandbox/*` | The sandbox (sandbox.amberxai.com) | a test copy: 7 owners, same layout | Postgres `amberx_sandbox` | not at all (sandbox has no axHub token, by design) | owners only (7) | right (test copy) |
| `build-studio:relay` (no store) | Build Studio hand-over relay (`relay.ts`) | reads old console rows, writes through `/api/shell/run` | memory only | n/a | n/a | right (keeps nothing) |
| `devconsole:image` (no store) | Console host (`files.ts`) | page, look assets, app and plugin manifests, landed tweaks | read-only image | n/a (code, not data) | n/a | right: nothing here is data or a setting |

### Other apps found (listed only; not connected, stopped or changed)

| Store id | App | What is kept | Where | How axHub reaches it today | Real rows read | Right? |
|---|---|---|---|---|---|---|
| `axfdata/*` | Old console (axf-console), data-store@1 | its data (51 tables, 18 GB) | Postgres `axfdata` in `axf-data-db` | through the old console only; `axf-data` downstream not registered | table count only | not part of the new console |
| `text-threads-db/*` | Text Threads | its data | own Postgres `text-threads-db`, bind `/root/hub/data/text-threads-db`; files bind `/root/hub/data/text-threads` | not at all (own network `text-threads-internal`) | table count only (6) | not on axHub |
| `xgallery_xgallery_data:/data` | X Gallery (old app, `xgallery-app`, `xgallery-panel`) | `gallery.db` (SQLite), `media/`, `activity/`, `ai-workspace/` (563 MB) | Docker volume `xgallery_xgallery_data` | not at all | names and size only | not on axHub |
| `amberx-studio-data:/data` | AmberX Studio and Expenses (`amberx-studio`, `amberx-expenses`, one shared volume) | their data | Docker volume `amberx-studio-data` | not at all | not read | not on axHub |
| `molly` | Molly | static site (nginx), no volume | image only | n/a | n/a | nothing kept |

## What is right

- No data, setting or credential is in the console container: read-only root, no volume; it all lives in Postgres
  `amberx` (and file bytes in the file service).
- Every app and plugin of the new console keeps its rows in its own schema and role (`ax_<owner>`), with per-user
  row-level security; 10 owners, 2 295 real rows (settings, rows and docs), all on the owner account.
- Credentials are not kept in the console: accounts are axHub's, the console keeps only a stable id per hub account.
- The sandbox has its own database (`amberx_sandbox`) and no axHub token.
- Version-1 tables were moved with counts checked and are kept until 2027-01-07.

## What is not right

- **axHub reaches no store directly.** Its container (`axhub-james`) is only on network `coolify`; Postgres
  (`axf-data-db`), the data service (`axf-data`) and the file service (`devconsole-files`) are only on `axf-data` and do
  not resolve from axHub. Everything in the table goes through the console's back end (`main.ts`: file store line 117,
  accounts 166, rules store 179, app registry 196/219, settings 210, skin library and preview 279/283, edit and landing
  263/268, page error log 151, the `/mcp` door 291), so with the console down axHub reaches none of it.
- **Some stores have no path at all from axHub**, even through the console: Sandbox, Rules plugin, Skins, X Gallery
  (their owners offer no tool), `amberx_admin`, and the file bytes.
- **The "axHub appearance document" (`appearance.json`) is the console's row**, read only through the console.
- **File bytes are a bind folder on the VPS disk** (`/var/lib/devconsole-files`), not in axHub's Postgres; empty today.
- **`deploy/axhub/axf-data.downstream.json` is not registered on axHub**, and as written it could not work (axHub is
  not on network `axf-data`). It also points at the old console's data, not the new one's `amberx` database.
- **`deploy/axhub/devconsole.downstream.json` is behind the live door** (159 tools listed, 387 offered).
- **The live console image is older than main** (X Gallery not loaded), so X Gallery's stores do not exist yet.
- Phone Connect and Users keep settings in two owners each (`ax_plugins$…` and `ax_apps$…`, the second for the
  desktop app's level).
- Not checked live: axHub's own list of 7 connections (`list_services` was not allowed in this session; its
  `services` table holds only `amberx`, the rest come from configuration not opened here).
- Other apps (Text Threads, old X Gallery, AmberX Studio and Expenses) keep their own databases and volumes, none on
  axHub.
