# DATA-INVENTORY — every JSON/JSONL data file and file-backed namespace, and its Postgres table

Status: inventory, Phase 1 step s1 of the move of all data to Postgres (Opus, Nov 18 2026). The build pipeline and its store were removed on Dec 11 2026.
Rule it serves (Brett, Nov 18 2026): "I don't want any data stored in JSON period. Everything needs to be a Postgres
table." Steps s2–s4 move the rows below; s5 writes the rule into CLAUDE.md and DATA-STORE.md and adds the CI check.

Taken live on the VPS on Nov 18 2026 from: the live checkout `/opt/axf` (`_claude/`, `framework/plan`, `.axf-console/`),
axHub's volume `/projects/*/_data` and `/projects/_shared`, and the `axfdata` database in `axf-data-db` (postgres:16).

## Where things stand

- `axf-data` runs on Postgres (`axf-data-db`). Its engine is in **shadow** mode since Nov 17 (`engine.json`:
  `mode: shadow`, 1 760 drift entries, last Nov 18 18:07). Every client still writes its files first; axf-data gets a
  copy. Nothing is cut over.

- **s4.2 done (Nov 19 2026, Opus, build `postgres-part-b-plan-plan-studio-catalog`)**: `tables.py` version 3 adds
  `ItemsTable` (a document whose lists are rows of one table keyed `(ns, path, list, pos)`, `rid` = the item's key,
  `value` for scalar lists, the rest of the item in `extra`, the head in `store_heads`; only changed rows are rewritten)
  and `MediaTable` (bytes in `blobs`, one metadata row). New tables: `plan_items` (plan.json and every profile copy),
  `plan_profiles`, `plan_projects` (`framework/plan/projects.json`), `projects` (every `project.manifest.json`),
  `plan_media`, `planner_history` (one row per saved version), `planner_categories`, `planner_lists` (deleted,
  catalog-seen, blueprints), `planner_tree` (Plan Studio 2, now mapped `plan-studio-2/* → planner/v2/*`), view
  `planner_shipped` over the journal. Keys written before a table existed move in on connect (`PgStore._backfill`,
  byte-equal check per key, report in `GET /v1/_meta/tables` → `backfill`). Copy / check / cut:
  `node framework/cli/data-tables.mjs status|backfill|cutover plan`.
  Live Nov 19 2026 01:54 UTC: axf-data redeployed, backfill moved 301 keys (0 failed), 9 files axf-data lacked or held
  stale were written, every table equals the files (plan_items 1 023, planner_history 893, planner_lists 388,
  planner_categories 92, projects 22, planner_items 10, plan_media 9, plan_profiles 2, planner_tree 2, plan_projects 1),
  and **`planner` is in cutover**. The `console` keys (plan.json, profiles, projects, media, manifests) stay on files
  until the console runs code with key-level modes (it started before #848): then
  `data-tables.mjs cutover plan --apply --keys`.

- **s4.3 done (Nov 19 2026, Opus)**: `catalog_features` (status.json and profile copies; `ItemsTable` reads the map
  document `id → feature` as rows, rid = the feature id), `catalog_libraries`, `project_rules` (rules + known keys);
  view `tracker` over `catalog_features`. `tracker.json` is generated (tracker.mjs), mapped `to: null` and no longer
  stored; its old axf-data copy was dropped at the cut. Live 02:05 UTC: 466 / 23 / 39 rows equal the files
  (`data-tables.mjs cutover catalog --apply`). The three `console` keys flip with the plan keys (`--keys`, same reason).

- **s4.6 tables done (Nov 19 2026, Opus)**: `sessions` (one row per archived session, `HeadItemsTable`: the head is a row
  of its own table) + `session_messages` (one row per prompt), `codebase_changes` (one row per change-log@1 entry).
  The backfill now runs in a background thread, one key per transaction under the store lock (7 641 keys moved in
  5.5 min with the API answering; 0 failed). Live 02:25 UTC: 1 726 hub files axf-data lacked or held stale were
  written; 7 124 / 8 057 / 2 252 rows equal the files. **Not cut over**: the change log
  (the old change-log writer) and the session archiver write the hub files directly; in
  cutover they would write files nobody reads. `data-tables.mjs cutover sessions` refuses the flip (`flipBlocked`)
  until they go through `framework/core/data-files.mjs`; until then `backfill sessions --apply` keeps axf-data current.

Row counts below are live `keys` rows in axf-data (not deleted); sizes are the stored bodies.

## Legend

- **Owner**: the plugin or module that defines the data's shape.
- **Writer**: what writes it today (file first, axf-data shadow copy second).
- **Target**: the Postgres table it lands in. `(new)` = table to create. `(exists)` = already shredded by `tables.py`.
- **Step**: s2/s3 = builds (Fable / Opus), s4.x = one namespace per sub-step in the order listed in "Order for s4".
- **Stays a file**: source in the repo (asset@1 assets, schemas, plugin.json, docs), binary media, git worktrees,
  secrets. These are not data and keep their place; binary media goes to `blobs` (bytea) with a metadata row.

## 2. Shared plan data — root manifest `data.shared` (repo copy + hub `_data/<same path>`)

| Source | Size | Owner | Writer | Target | Step |
|---|---|---|---|---|---|
| `framework/plan/plan.json` | 520 kB | plan@1 | `framework/cli/plan.mjs`, build-priority.mjs | `plan_items` (new) | s4.2 |
| `framework/plan/profiles.json`, `projects.json` | 4 kB each | profiles.mjs | profiles.mjs | `plan_profiles`, `projects` (new) | s4.2 |
| `framework/plan/media/` | 1.1 MB | plan media | plan.mjs | `blobs` + `plan_media` metadata rows | s4.2 |
| `framework/catalog/status.json` | 64 kB | feature catalog | tracker.mjs, `framework/core/catalog.ts` | `catalog_features` (new) | s4.3 |
| `framework/catalog/libraries.json` | 60 kB | libraries index | plugins.mjs | `catalog_libraries` (new) | s4.3 |
| `tracker.json` (repo + hub `_data/tracker.json`) | 160 kB | tracker.mjs | tracker.mjs, engine-rpc.mjs | none: generated view over `catalog_features` | s4.3 |
| `framework/schemas/project-rules.json` | 8 kB | project rules | console Build rules | `project_rules` (new) | s4.3 |
| `sessions/` (repo) + hub `_data/sessions/archive`, `archive-inbox` | 4.2 MB repo; 5 703 records | session@1 | claude-sync, chat archiver | `sessions` (new), `session_messages` (new) | s4.6 |
| hub `_data/plan-studio/**` (history, plans, projects, categories, deleted, blueprints, catalog-seen) + `shipped-log.jsonl` | 275 files, 7.4 MB | none (archive: the plugin was removed Nov 21 2026, its 8 plans moved into the Plan Studio 2.0 tree) | none | `planner_items` (exists, plans only); `planner_history`, `planner_categories`, `planner_shipped` (new) | s4.2 |
| hub `_data/plan-studio-2/tree.json` | 570 kB | plan-studio-2 | plan-studio-2 server, `tree.mjs`, `plans.mjs` (plans@1) | `planner_tree` (new) | s4.2 |
| hub `_data/framework/{catalog,plan,schemas}` | 14 MB | persist.mjs | persist.mjs (hub copies of the above) | goes away: same rows as above | s4.1–s4.3 |
| hub `_data/project.manifest.json`, `/projects/<p>/_data/project.manifest.json` (21 projects) | ~0.5–1.5 kB each | project wizard | console projects | `projects` (new; one row per project) | s4.2 |

## 3. Console state — `/opt/axf/.axf-console/` (dirname of `AXF_STATE`)

| Source | Size | Owner | Writer | Target | Step |
|---|---|---|---|---|---|
| `state.json` | 80 kB | console server | `apps/console-web/server/main.py` | `console_state` (new; key/value rows per setting) | s4.4 |
| `deploys/log.jsonl` | 100 kB | console deploy | console server | `console_deploys` (new) | s4.4 |
| `alerts.json`, `alerts-seen.json`, `alerts-run.json` | 400 kB | systems-check / alerts | console server | `alerts`, `alerts_seen` (new) | s4.4 |
| `host-check.json`, `nightly.json`, `update-status.json` | < 4 kB each | console server | console server | `console_state` | s4.4 |
| `main-gate/`, `console-control/`, `previews/`, `wall`, `github-app/`, `app-apks/` | < 100 kB each | console | console server | `console_state` (or one table each if they have rows) | s4.4 |
| `data-store/` (local file backend, mode.json) | 5 MB | data-store@1 | `framework/core/data-store.mjs` | goes away at cut-over (`to: null` already) | s3 |
| `migration/` | 1.5 GB | data-migrate.mjs | data-migrate.mjs | goes away after verify (migration staging) | s5 |
| `plugin-backups/` | 78 MB | plugin-manager | plugin-lifecycle | stays (tar archives) → `blobs` later | — |
| `secrets.env`, `env`, `alerts-vapid.pem`, `wall-secret`, `expenses-api-token`, `android-signing/` | | deploy | deploy | stays: secrets never go in the data DB | — |

## 4. Plugin data dirs — `.axf-console/plugins/<folder>/` (plugin-lifecycle@1 `dataDir`, 23 GB, 370 k files)

One table family per plugin, named `<folder>_<thing>` (dashes → underscores). Small single-object config files
(`settings.json`, `config.json`, `state.json` under 1 kB) go to one shared `plugin_settings` table
(`plugin, key, value jsonb, rev, at, by`) instead of a table each. Audit `*.jsonl` go to one `plugin_audit` table
(`plugin, at, by, action, detail jsonb`). Step s4.5 unless noted.

| Folder | Files (axf-data keys) | Target |
|---|---|---|
| chat-viewer | `chats.db` SQLite (1.2 GB) + `tts/*` 3 434 blobs (310 MB) | `chats` mirror becomes the source (drop SQLite); tts audio → `blobs` + `chat_tts` rows |
| ui-review | `items.json` 553 kB, `option-assets/*` 130, `predictions/*` 7, `screenshots/`, `shots/` (1 984 blobs, 267 MB) | `ui_review_items` (exists); `ui_review_option_assets`, `ui_review_predictions` (new); images → `blobs` + rows |
| agent-manager | `agents, personas, skills, tools, runs, hub-runs, lingo, training, workflows, addons(.json)`, `memory/*` 2 MB | `agent_defs`, `agent_personas`, `agent_skills`, `agent_tools`, `agent_runs`, `agent_memory`, `agent_workflows` |
| ai-assistant | `conversations/*` 32, `sessions/*` 31, `usage.json`, `config.json` | `assistant_conversations`, `assistant_messages`, `assistant_usage`; config → `plugin_settings` |
| activity | `reports/*` 72, `hooks/*`, `seen/dismissed/continued.json` | `activity_reports`, `activity_seen` |
| systems-check | `health-state.json` 111 kB, `whatsnew/*` 200, `routine.json`, `whatsnew-seen.json`, `settings.json` | `health_checks`, `whatsnew_items`, `whatsnew_seen`; settings → `plugin_settings` |
| glossary-index | `catalog.json` 2.2 MB, `changes.json`, `clip`, `demonstration` | `glossary_terms`, `glossary_changes` |
| maintenance | `plans/*`, `snapshot.json`, `profile-cleanup`, `held.json`, `state.json` | `maintenance_plans`, `maintenance_held`; state → `plugin_settings` |
| claude-accounts | `workers.json`, `worker-state.json`, `orgs.json`, `seen.json` | `worker_accounts` (new; the worker accounts Brett named), `worker_orgs` |
| claude-handoff | `last-assembly.json`, `preview/*`, `session.json/.md`, `machines`, `state.json` | `handoff_runs`, `handoff_machines`; hub `_shared/_data/handoff/` (61 files) joins `handoff_runs` |
| console-terminal | `feeds.json`, `sessions.jsonl`, `settings.json`, `ssh/` | `terminal_feeds`, `terminal_sessions`; ssh keys stay (secrets) |
| console-commands, plugin-commands, token-control | `catalog-owner.json` 121 kB, `audit.jsonl` (404 kB, 520 kB), `passes.json`, `salt` | `command_catalog`, `token_passes`, `plugin_audit`; `salt` stays (secret) |
| container-access, claude-settings, approvals-banner, gate | `audit.jsonl`, `batches`, `relay.jsonl`, `history.jsonl` 1.1 MB, `behind.json` | `plugin_audit`, `container_batches`, `approval_relay`, `gate_history` |
| phone-connect | `devices/*`, `pairings/*`, `commands/*`, `log.jsonl`, `aliases.json`, `recorder` | `phone_devices`, `phone_pairings`, `phone_commands`, `phone_log`, `phone_aliases` |
| todo-manager | `store.json`, `projects/*` | `todo_items`, `todo_projects` |
| rule-decisions | `decisions/<id>.json` (one rule or item the Tighten Up Watchdog review decided on; namespace `plugins/rule-decisions/decisions`, starts in `local` mode) | `rule_decisions` (exists, `tables.py`: one row per decision, keyed by id) <!-- axf-plugin:rule-decisions --> |
| rule-decisions | `log/<id>.json` (one entry of the rule decision log; namespace `plugins/rule-decisions/log`, starts in `local` mode) | `rule_decision_log` (exists, `tables.py`: one row per entry, keyed by id) <!-- axf-plugin:rule-decisions --> |
| molly, molly-guide, plan-studio (local), snapshot-manager, brand-library, follow-amber, agent-voice, wake-listener, claude-badge, claude-session, output-recorder, plugin-manager, github-app, auto-browser, ai-keys | each < 15 kB | `plugin_settings` rows, except `snapshot_manager` snaps → `snapshots` and `ai-keys/keys.json` / `auto-browser/host-token` (secrets: stay out of the DB, move to env / axHub keys) |

## 5. Hub console data — `/projects/amberx-axf/_data/` (namespace `console/*`)

| Source | Size | Owner | Writer | Target | Step |
|---|---|---|---|---|---|
| `accounts/switches/<id>.json` (account-switch@1: one account switch or wait per file; new, no files before the tables) | new | Claude accounts | `deploy/claude-workers.mjs switch` through `framework/core/data-files.mjs` | `account_switches` (one row per switch, keyed by id; namespace `accounts`, key `accounts/switches/<id>.json`) | watchdog-switches-accounts-when-credits s2 |
| `features/<id>.json` (features@1: one feature per key; new, the catalog `status.json`, `tracker.json` and the Shipped features manifests are imported into it) | new | features | `framework/cli/features.mjs` through data-store@1 | `features` (one row per feature, keyed by id; namespace `features`, key `features/<id>.json`, starts in `local` mode) | watchdog-rule-support-builds s2 |
| `settings-store/<plugin>/<id>.json` (settings-store@1: one setting or switch per key; new, today's per-plugin settings migrate into it) | new | the one settings store | the console server (`/api/settings-store`) through data-store@1 | `settings_store` (one row per setting, keyed by plugin and id; namespace `settings-store`, key `settings-store/<plugin>/<id>.json`, starts in `local` mode) | watchdog-rule-support-builds s2 |
| `auto-lander/` (`state.json`, `control.json`, `service.json`, `attempts/`) | 13 files, 188 kB | auto-lander | build-engine.mjs, reaper.mjs | `lander_attempts`, `lander_state` | s4.1 |
| `agents/`, `companion/`, `walkthrough/`, `listeners/devices` | < 20 kB each | console | console server | `agents`, `companion_chats`, `walkthrough_voice`, `listener_devices` | s4.4 |
| `amberx-notes/items`, `lists` | 108 kB | amberx-notes | AmberX app via console | `amberx_notes`, `amberx_note_lists` | s4.4 |
| `home-cards/` | 8 kB | console home | `apps/console-web/server/main.py` | `home_cards` | s4.4 |
| `token-log/2026/*` | 24 kB | token-control | console server | `token_log` | s4.4 |
| `chat-viewer/audio` | 2.3 MB | chat-viewer | chat-viewer server | `blobs` + `chat_audio` | s4.5 |
| `control/inventory.json` | 348 kB | console-control@1 | console server | `control_targets`, `control_tabs` (exist, 0 rows: not yet written through) | s4.4 |
| `.axf-console/`, `.legacy-copied` | 104 kB | data-migrate | data-migrate | goes away | s5 |

## 6. Shared hub data — `/projects/_shared/`

| Source | Size | Owner | Writer | Target | Step |
|---|---|---|---|---|---|
| `_data/settings/**` (`appearance.json`, `apps/*`, `looks/*`) | 8 files | hub-settings@1 | console Settings, AmberX | `settings` (exists, 9 rows) — becomes the source | s4.4 |
| `_data/claude/settings.json`, `views.json` | 12 kB | claude-settings | console | `settings` | s4.4 |
| `_data/handoff/index.json`, `runs/*` | 61 files, 924 kB | claude-handoff | handoff.mjs | `handoff_runs` | s4.5 |
| `_data/notifications/inbox/*` | 4 | notifications | console, AmberX push | `notifications` | s4.4 |
| `_data/app-catalog/catalog.json` | small + 694 MB apks | app catalog | release scripts | `app_catalog` rows; apks stay files | s4.4 |
| `_data/dns/log.md`, `quick-docs.md` | | docs | sessions | stay: Markdown documents (→ `notes`) |
| `_claude/notes/**`, `memory/`, `rules/`, `instructions/`, `project-notes/` | 40 files | notes | Notes plugin, claude-sync | `notes` (exists, 40 rows) — becomes the source; repo `_claude/` copies are synced docs |

## 7. Repo `_claude/` outside builds

| Source | Owner | Target |
|---|---|---|
| `_claude/handoff/*.json`, `handoff/context/*.json`, `handoff/sources/*.json`, `handoff/user/console/*.json` | claude-handoff | `handoff_runs` (s4.5); the repo copies go away |
| `_claude/memory/docs/**/shots/*.json`, `ui-review/*/*.json` (≈ 25 shot manifests) | ui-review screenshots | `ui_review_items` / shot rows (s4.5); the png stay docs |
| `_claude/memory`, `rules`, `instructions`, `plans`, `persona.md`, `THREADS.md` (Markdown) | sessions | stay: documents, not data |

## 8. Other projects — `/projects/<name>/_data/`

Every other project (20) holds only `project.manifest.json` → `projects` table (s4.2). No other data today; the
catch-all rule `^<project>/_data/(.+)$ → console/projects/{1}/{2}` stays until a project adds data, which then gets a
table through the same rule.

## Order for s4 (one namespace per sub-step, each: create table, backfill, verify counts + manifest hash, cut over)

2. **s4.2** plan, plan-studio, profiles, projects, plan media.
3. **s4.3** catalog status, libraries, project rules; tracker.json becomes a generated view.
4. **s4.4** console state, settings, alerts, notifications, home cards, token log, notes, control inventory, app catalog.
5. **s4.5** plugin data dirs (largest folders first: chat-viewer SQLite → `chats`,
   ui-review), then the small ones into `plugin_settings` / `plugin_audit`.
6. **s4.6** sessions, codebase changes (largest row counts, append-only, least contended).

s4 is ~2–3 h of work as listed; the orchestrator should split it into one step per line above (each ≤ 30 min).

## X Gallery tables (Dec 5 2026, Fable, build `x-gallery-photo-video-gallery-app-2` s2)

Namespace `xgallery` (registered in `framework/schemas/data-store.json`; its keys are listed under `remoteOnly` in
`framework/schemas/data-store-paths.json`, because no file is ever mapped to them). The gallery at xgallery.amberxai.com
is rows from its first write: no JSON file holds a photo, an album, a post, a comment, a like or a share link
(no-json-data@1). New tables only, nothing was migrated. The bytes of a photo or video and its thumbnail are blobs in
the same namespace (`xgallery/files/<mediaId>/<name>`); a media row names them in `blob` and `thumb`.

| Key under `xgallery/` | Table | Shape | Columns (the rest of each item stays in `extra`) |
|---|---|---|---|
| `media/<id>.json` | `xg_media` | RecordTable, one row per photo or video | id, kind (photo, video), blob, thumb, width, height, duration (seconds, videos), caption, created_at |
| `albums/<id>.json` | `xg_albums` | RecordTable, one row per album | id, title, cover (a media id), private, created_at |
| `album-items/<albumId>/<mediaId>.json` | `xg_album_items` | RecordTable, one row per photo or video in an album | album_id, media_id, position |
| `posts/<id>.json` | `xg_posts` | RecordTable, one row per post of the main feed | id, text, created_at |
| `post-media/<postId>/<mediaId>.json` | `xg_post_media` | RecordTable, one row per photo or video on a post | post_id, media_id, position |
| `comments/<id>.json` | `xg_comments` | RecordTable, one row per visitor comment | id, target_type (media, post), target_id, name, text, visitor_id, hidden, created_at |
| `likes/<targetType>/<targetId>/<visitorId>.json` | `xg_likes` | RecordTable, one row per like | target_type (media, post), target_id, visitor_id |
| `shares/<id>.json` | `xg_shares` | RecordTable, one row per private link to an album | id, album_id, token, password_hash (NULL when the link has no password; never the password), revoked, created_at |

JSON keys are camelCase (`createdAt`, `albumId`, `mediaId`, `postId`, `targetType`, `targetId`, `visitorId`,
`passwordHash`); the columns are their snake_case twins.

Indexes: unique `id` on `xg_media`, `xg_albums`, `xg_posts`, `xg_comments` and `xg_shares`; unique
`xg_album_items (album_id, media_id)` and `xg_post_media (post_id, media_id)`; unique
`xg_likes (target_type, target_id, visitor_id)` (a visitor likes a target once: a second key with the same three is
refused); unique `xg_shares (token)` (a link opens one album); and for the reads `xg_media (kind, created_at)` (photos
only, videos only), `xg_albums (private, created_at)`, `xg_album_items (album_id, position)` and `(media_id)`,
`xg_posts (created_at)`, `xg_post_media (post_id, position)` and `(media_id)`,
`xg_comments (target_type, target_id, created_at)`, `xg_shares (album_id)`.
Test: `services/axf-data/test_pg.py` → `test_xgallery_tables`.

## Not data (stays where it is)

Asset@1 assets, `framework/schemas/*.json` (contracts), `plugin.json` manifests, `project.manifest.json` in the repo,
`framework/spec/fixtures/*.json` (test fixtures), `package.json` / lockfiles, docs and reports (Markdown, png), git
worktrees, plugin backups (tar), APKs, and every secret (`secrets.env`, tokens, salts, ssh keys, VAPID and signing
keys). Secrets in particular never move into `axfdata`.

## Findings to act on

- axf-data has been in shadow mode for 36 h with 1 760 drift entries; s2/s3 must read the drift log for `builds/*`
  before the cut-over so no write is lost.
- `control_targets` / `control_tabs` exist with 0 rows: the console still only writes the JSON file.
