# Plugin removal check, step s1: the change log group

Report only. No code, plugin or data was changed. Checked on main at `13a1ca1f9` (Nov 28 2026).

Plugins in this step: `codebase-changes`, `changes-grid`, `activity`.

Searched: `framework/`, `apps/console-web/` (src, server, other plugins, scripts), `deploy/`, `services/`,
`apps/phone-connect` and the other apps, `.github/workflows`, `.claude/settings.json`, `CLAUDE.md`, `_claude/rules`,
`_claude/shared/rules`, plus the live VPS state that the repo cannot show (`~/.claude/settings.json` of each user,
`/opt/axf/.axf-console/plugins`, `/projects/amberx-axf/_data/changes`).

## Verdicts

| Plugin | Verdict | What depends on it | What to move / do first |
|---|---|---|---|
| `codebase-changes` | **MOVE FIRST** | The screen, banner and settings tab: nothing kept. The change log underneath (the `changes.mjs` CLI, `changes-core.mjs`, the Claude Code hooks, the `axf.changes@1` service) is used by kept code: the systems check (Stuck builds check and its fix, the Auto fix record, the Claude fix hand-over), the build reconciler that runs at every session start, the build orchestrator's "console sees builds" probe and its watchdog log, one CI check that imports `changes.mjs`, four standing rules, the banner-cleanup job brief, and the `codebase_changes` Postgres table that nothing else fills. | 1. Move the log engine (`changes.mjs`, `changes-core.mjs`, `backfill.mjs`, `schema/change-log.schema.json`, their tests) to the framework: `framework/cli/changes.mjs` + `framework/core/changes-core.mjs`. 2. Move the `axf.changes@1` service (`server/__init__.py` `Service`, `server/store.py`) to a kept home: the build orchestrator's server part is the natural owner (it already reads the same folder). 3. Re-point the Claude Code hooks for root, axfbuild and dev at the new path before the folder goes. 4. Then the UI (web/, assets/, help.json) is safe to delete. Data (`changes/`, the hub folder, the table) stays. |
| `changes-grid` | **SAFE** | Nothing kept. It stores nothing, provides no service, has no CLI, no hook, no table. Outside its folder it is named only by a menu item in `build-breaker` (also on the removal list), one help entry, one README line and three generated lists. | Nothing to move. Same PR as the delete: drop the help entry, the README line and the baseline entry, regenerate the toolbar voice fixture (list below). |
| `activity` | **SAFE** (with losses, and three host steps first) | No kept code calls it: nobody outside its folder uses `axf.activity@1`, its routes, its CLI or its data. The only slot user is `agent-slots` (also on the removal list). Other plugins feed it through their own `activity()` method and do not need it. | Nothing to move. Before the folder goes: remove its Claude Code hooks for root, axfbuild and dev (uninstall only cleans the user who runs it). Same PR: take it out of `KNOWN_BANNERS` and the token baseline (both fail CI when stale), drop the two lines in `deploy/claude-headless.sh`. What is lost is listed below; Brett should read that list before approving. |

Order matters: `activity`'s own test loads the `codebase-changes` server by folder path, and its close button moves items
to the Codebase changes banner. Remove `activity` before, or together with, the `codebase-changes` UI.

## codebase-changes: evidence

Kept code that needs the log (each one is a reason for MOVE FIRST):

| Dependent (kept) | What it uses | Evidence | Without the plugin |
|---|---|---|---|
| Systems check: Stuck builds | `axf.changes@1` `summaries()` | `apps/console-web/plugins/systems-check/server/healthchecks.py:244`, `:247` | The check is not registered (`when` is false). Stuck builds are no longer flagged. |
| Systems check: Mark them stalled | `axf.changes@1` `summaries()`, `abandon()` | `apps/console-web/plugins/systems-check/server/healthchecks.py:326`, wired at `server/__init__.py:70` | Raises "the Codebase changes plugin isn't installed". |
| Systems check: Auto fix record | `axf.changes@1` `open()` | `apps/console-web/plugins/systems-check/server/__init__.py:192` | Auto fixes run but leave no record. |
| Systems check: Claude fix hand-over | `axf.changes@1`, and tells the session to run `changes.mjs step\|result` | `apps/console-web/plugins/systems-check/server/claudefix.py:25`, `:64`, `:75`, `:120`, `:137`; `server/__init__.py:441` | Hand-overs lose their entry id; the brief names a command that no longer exists. |
| Build reconciler (runs at every session start) | Reads the hub `changes/<yyyy>/<mm>/*.json` heartbeats to know which builds are alive | `framework/cli/builds-reconcile.mjs:111-120`, `:129`; `framework/plan/builds-reconcile-core.mjs:171-184`; hook in `.claude/settings.json:8` | The files stay but stop being written, so one of three "this build is alive" signals goes quiet. tmux sessions and agent slots still count. |
| Build orchestrator: "console sees builds" probe | Reads the same folder directly | `apps/console-web/plugins/build-orchestrator/server/__init__.py:382-404`, `:417` | The probe never sees a running build again, so it can never go red. |
| Build orchestrator watchdog log | Finds the provider of `axf.changes@1`, runs its `changes.mjs open / result / close` | `apps/console-web/plugins/build-orchestrator/watchdog/log.mjs:98-108` | Skips cleanly ("no plugin provides service:axf.changes@1"). Watchdog clean-ups are no longer logged. |
| CI: builds store on data-store | `import('../../apps/console-web/plugins/codebase-changes/changes.mjs')`, `dataStoreBackend` | `framework/spec/check-builds-store-data.mjs:257`; run at `.github/workflows/android.yml:174` | CI fails on main. The framework names a plugin folder here, which the plugin rules forbid: the move fixes that too. |
| Postgres `codebase_changes` | The only writer of the `changes` namespace is `changes-core.mjs` `ChangeStore.put` | `services/axf-data/tables.py:790`, `:798`, `:884`; `framework/cli/data-tables.mjs:108`, `:117`, `:121-123`; `framework/spec/DATA-INVENTORY.md:55-59`, `:110`; `framework/schemas/data-store-paths.json:138` | The table and its 1 900+ rows stay, frozen. The `sessions` set's cut is already blocked on this writer moving to `framework/core/data-files.mjs` (`data-tables.mjs:123`), which is the same move. |
| Standing rules | "every request gets an entry", "log every Claude change", "build stats before you build", "report every build to axHub" all name `changes.mjs` | `_claude/rules/RULES.md:27`, `:31`, `:32`; `_claude/shared/rules/RULES.md:24` | The rules order a command that is gone. Either the CLI moves, or Brett retires the four rules. |
| Headless rule picker | `COVERED_TAGS` names the folder | `framework/core/headless-context.mjs:190`; `framework/spec/check-headless-context.mjs:48`, `:70` | Harmless string, but it is the framework naming a plugin folder; drop it with the move. |
| Home card "Codebase changes" | card candidate `{ plugin: 'codebase-changes', command: 'entries' }` | `framework/core/engines/card-rules.mjs:445-446` (copied into each app's `src/axf/core/engines/card-rules.mjs`) | The card has no candidate and stops being offered. Drop the card or point it at the new owner. |
| Banner cleanup job (console and AmberX app) | Brief tells the agent to close ghosts with `changes.mjs result …` | `framework/assets/job-type/banner-cleanup.json:32`; `apps/phone-connect/app/src/main/assets/axf/assets/job-type/banner-cleanup.json:32`; `apps/console-web/plugins/agent-swarm/agents/skills/banner-janitor.md:10`, `:12`; `agents/notes/joey.md:1` | Brief names a command that is gone. |
| Machine setup | Installs the hooks from the plugin folder | `deploy/claude-pick.sh:111-112` (guarded by `-f`, tagged); `install_steps.md:307` (tagged) | Skips quietly; new machines stop reporting. |

Live host state (not in the repo):

- `/root/.claude/settings.json` runs `node "/opt/axf/apps/console-web/plugins/codebase-changes/changes.mjs" hook` on
  UserPromptSubmit, PreToolUse, SubagentStop, Notification, Stop and SessionEnd. `/home/axfbuild/.claude/settings.json`
  and `/home/dev/.claude/settings.json` carry the same six lines each. The plugin's uninstall
  (`apps/console-web/plugins/codebase-changes/hooks.mjs:19`) only cleans the user who runs it. Deleting the folder first
  leaves 18 hook lines that fail on every prompt and every tool call in every session.
- `/root/.axf-changes` (queue, sessions, last) is the hook's local state; uninstall keeps it when entries are queued.
- The plugin's `lifecycle.dataDir` (`.axf-console/plugins/codebase-changes`) does not exist on the VPS: it holds nothing.
- Permanent data, kept whatever happens: `/projects/amberx-axf/_data/changes` on axHub, the repo's `changes/` snapshot
  (929 files), the `codebase_changes` table. `plugin.json:44-46` already says uninstall never deletes it.

Named outside the folder, no dependency (clean up in the removal PR):

- Service consumers on the removal list themselves: `changes-grid` (`server/__init__.py:21`), `feature-matrix`
  (`server/__init__.py:32`, `plugin.json:22`), `activity` (`server/complete.py:50`, `plugin.json:19`). All look the
  service up at request time and cope without it.
- Direct readers of the data folder on the removal list: `whats-shipped/server/__init__.py:307-311`,
  `claude-handoff/handoff.mjs:167-170`. They read files, not the plugin.
- Menu action `codebase-changes.open`: `apps/console-web/plugins/build-breaker/web/buildMenu.ts:24` (removal list).
- `apps/console-web/src/lazyEngine.ts:56` `KNOWN_BANNERS`: `apps/console-web/scripts/lazy-loader-check.mts:86` fails
  when it names a plugin that no longer exists.
- `framework/spec/token-manifest-baseline.json:7`: `framework/cli/token-registry.mjs:260` reports "not a plugin
  folder; drop it" (CI, `.github/workflows/android.yml:350`).
- `framework/spec/json-data-writes.baseline.json:25`: a ratchet count, tolerated by `framework/cli/plugin-lifecycle.mjs:52-55`.
- Help entries: `apps/console-web/src/assets/help/console.json:361` (`banner:codebase-changes`), `:944`.
- Generated: `framework/spec/fixtures/page-toolbar-voice.json` (12 lines, regenerate),
  `framework/spec/fixtures/data-store-migration.json:396` (a writer label).
- Docs: `apps/console-web/plugins/README.md:48` (tagged), `framework/spec/DESIGN-LANGUAGE.md:147`, `:152`,
  `framework/spec/HOST-SERVICES.md:337`, `install_instructions.md:497`, `apps/console-web/scripts/menu-reach.mts:113` (comment).
- `activity/test.py:348-349` loads `codebase-changes/server` by path: the activity test fails if this folder goes first.
- Not found anywhere outside the folder: imports of its `web/` code, calls to `/api/plugins/codebase-changes/…`, MCP
  tool use, control@1 targets, notify types, `.github/workflows` lines, `CLAUDE.md` lines.

## changes-grid: evidence

- Server: two read-only routes over `axf.changes@1`, "Nothing is stored"
  (`apps/console-web/plugins/changes-grid/server/__init__.py:1-10`, `:21`). No capability service provided
  (`plugin.json:12-15`), no CLI, no Claude Code hook, no notify.json, no table, no env.
- Data folder `.axf-console/plugins/changes-grid` does not exist on the VPS.
- Named outside the folder:
  - `apps/console-web/plugins/build-breaker/web/buildMenu.ts:25` menu action `changes-grid.open` (removal list).
  - `apps/console-web/plugins/feature-matrix/test.mjs:22` only asserts it is *not* imported.
  - `apps/console-web/src/assets/help/console.json:282` help entry `view:changes-grid`: delete.
  - `apps/console-web/plugins/README.md:39`: delete.
  - `framework/spec/token-manifest-baseline.json:6`: delete (CI fails on a stale name, `token-registry.mjs:260`).
  - `framework/spec/fixtures/page-toolbar-voice.json:169-179`: regenerate (`framework/spec/check-page-toolbar-voice.mts`,
    CI `.github/workflows/android.yml:333`).
  - `framework/spec/fixtures/data-store-migration.json:397` (writer label), `framework/spec/DESIGN-LANGUAGE.md:147`,
    `_claude/THREADS.md:839`: text only.
- Nav: its own entry under Plan (`web/index.tsx:173`). Nothing else links to the view.

## activity: evidence

Nothing kept calls it:

- `axf.activity@1` (`report`, `finish`, `items`, `register_source`): no caller outside
  `apps/console-web/plugins/activity/` in `framework/`, `apps/`, `deploy/` or `services/`.
- Routes `/api/plugins/activity/…`: no caller outside the folder. Not on the console MCP (`server/__init__.py:1`).
- CLI `activity.mjs`: called only by `deploy/claude-headless.sh:399-400` (`hooks ensure`, guarded by `-f` and
  `|| true`, tagged `axf-plugin:activity`) and by the installed hooks. `framework/spec/check-headless-context.mjs:49`,
  `:55` use the string as sample data only.
- Slot `activity.summary`: only `apps/console-web/plugins/agent-slots/web/index.tsx:301` (removal list).
- Feeders do not depend on it: `codebase-changes/server/__init__.py:295` and `systems-check/server/__init__.py:74`
  expose their own `activity()` method, which the banner reads by itself.
- Its systems check items (`activity-hooks`, `activity-github`, `server/health.py:1-12`) register themselves and go
  with it.
- No Postgres table. No entry in `framework/schemas/data-store-paths.json`.
- `'activity'` in `framework/spec/check-banner-hide.mts`, `check-banner-strip.mts`, `plugin-manager/server/test_lazy.py`
  and the `phone-connect` settings tab is a plain sample id or an unrelated tab (marked `axf-not-plugin:activity`).

Must change in the removal PR (CI fails otherwise):

- `apps/console-web/src/lazyEngine.ts:55` `KNOWN_BANNERS` (`lazy-loader-check.mts:86`).
- `framework/spec/token-manifest-baseline.json:5` (`token-registry.mjs:260`).
- `deploy/claude-headless.sh:24`, `:397-400`: drop the hook lines.
- Tolerated: `framework/spec/json-data-writes.baseline.json:6-7`.

Host steps before the folder goes:

- Hooks: `/root/.claude/settings.json` runs `activity.mjs hook` on UserPromptSubmit, PreToolUse, PostToolUse,
  Notification, Stop and SessionEnd; axfbuild and dev carry the same six each. Run
  `activity.mjs hooks remove` for all three users first; uninstall (`hooks.mjs:15-17`) only cleans the caller.
- Data: `/opt/axf/.axf-console/plugins/activity` (`reports/`, `hooks/`, `continued.json`, `dismissed.json`,
  `seen.json`). Nothing else reads it. Side finding: `hooks/` holds 313 leftover `root.json.<pid>.tmp` files, a leak in
  the hook's atomic write. It goes away with the plugin.

What Brett loses (no code breaks, but nothing kept replaces these):

- The only banner that shows work in progress from every source at once: GitHub Actions runs, the console's own
  update (`.axf-console/update-status.json`, still written by `deploy/install-console.sh:252-257`, read only by
  `activity/server/feed.py:616-617`), assistant replies, VPS Auto fix jobs, Claude Code sessions.
- The phone push and chime when a long task finishes: notify types `activity.done` and `activity.chime`
  (`apps/console-web/plugins/activity/notify.json`). No other plugin sends them.
- The parked "Update the Android framework" hold (`apps/console-web/plugins/activity/holds.json`,
  `hold:android-framework-update`). The pending build itself stays in the builds store; only the On hold line and its
  Continue button go.
- The "Claude Code hooks stopped reporting" and "GitHub Actions read failing" systems check items.

## Choices made

- `codebase-changes` is MOVE FIRST, not KEEP: no kept screen needs its UI, only its log engine, hooks and service. If
  Brett would rather retire the change log altogether, that is a bigger call than this check: four standing rules, the
  Stuck builds check and the `codebase_changes` table go with it, and the kept callers listed above need their
  change-log code removed in the same build.
- `activity` is SAFE by the brief's test (nothing kept depends on it). The losses above are a product decision, not a
  dependency.
- "Kept" means not on the 38-plugin removal list. Dependents that are themselves on the list (`feature-matrix`,
  `build-breaker`, `agent-slots`, `claude-handoff`, `whats-shipped`) are named but do not change a verdict; if any of
  them ends up KEEP in another step, the `axf.changes@1` move covers it.
