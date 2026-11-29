# Plugin removal, part 1: the safe plugins

Build `plugin-removal-part-1-safe-plugins-no`, final report (step s6). Nov 29 2026.
Source: the plugin removal check (`_claude/builds/reports/plugin-removal-check.md`, PR 959), "Order for the removals".

## Result

- **18 plugins removed.** The console goes from 82 plugins to 64.
- **The combined branch passes the CI sweep**, with the exceptions listed under "Test output" (none caused by a removal).
- **The console typecheck and Vite build pass** on the combined branch. Steps s1 to s5 could not run them; this step did.
- **No live data was wiped.** Everything is backed up under `/root/backups/plugin-removal-part-1/`. Five small leftovers
  on the VPS can be deleted after this build deploys (see "Data").
- **Five SAFE plugins are left for part 2**, each waiting on one of Brett's decisions.

## Plugins removed

| Step | Plugin | Check row | How |
|---|---|---|---|
| s1 | `build-breaker` | 8 | uninstaller `--all` |
| s2 | `changes-grid` | 24 | uninstaller `--all` |
| s2 | `feature-matrix` | 1 | uninstaller `--all` |
| s2 | `fable-rebuilds` | 26 | uninstaller `--all` |
| s3 | `feature-assist` | 6 | uninstaller `--all` |
| s3 | `basic-filter` | 34 | uninstaller `--all` |
| s3 | `context-menu-designer` | 38 | uninstaller `--all` (after fixing an unescaped quote in its uninstall hook) |
| s3 | `plugin-update` | 22 | uninstaller `--all` |
| s3 | `plugins-menu` | 23 | uninstaller `--all` |
| s4 | `project-wizard` | 37 | uninstaller `--all` |
| s4 | `main-build-status` | 10 | uninstaller `--all` |
| s4 | `whats-shipped` | 13 | uninstaller `--all` |
| s5 | `theme-editor` | 17 | uninstaller `--all` |
| s5 | `skin-editor` | 19 | uninstaller `--all` |
| s5 | `md-studio` | 30 | uninstaller `--all` |
| s5 | `ref-links` | 29 | uninstaller `--all` |
| s5 | `demonstration-designer` | 25 | uninstaller `--all` |
| s5 | `session-checkin` | 2 | by hand (it has no uninstaller) |

Every one has an entry on the Do Not Build list (`_claude/builds/do-not-build/<folder>.json`, 18 entries).
`node framework/cli/plugin-lifecycle.mjs check <folder> --after-uninstall` reports all 18 clean.

## What was cleaned

Shared clean-up, done in the same commit as each removal:

- **`KNOWN_BANNERS`** (`apps/console-web/src/lazyEngine.ts`): `plugins-menu`, `main-build-status` and `whats-shipped`
  dropped. `lazy-loader-check.mts` now uses a plugin that still exists as its sample banner.
- **Token manifest baseline** (`framework/spec/token-manifest-baseline.json`): every removed folder dropped.
- **Toolbar voice fixture** (`framework/spec/fixtures/page-toolbar-voice.json`): regenerated after each step and once
  more for the combined branch. It now holds 138 buttons on 33 toolbars (182 before the build).
- **Help**: the `view:<plugin>` entries dropped from `apps/console-web/src/assets/help/console.json` and its source
  (`build-breaker`, `plugin-update`, `context-menu-designer`, `project-wizard`, `session-checkin`). 25 controls in kept
  code had help only through a removed plugin's pack; each got its own entry, so coverage stays at the ratchet.
- **Other baselines**: `json-data-writes`, `pipeline-status-file`, `toolbar-page` and the chrome baseline no longer name
  removed files.
- **CI** (`.github/workflows/android.yml`): the named steps for the removed plugins are gone (uninstaller for the marked
  lines, by hand for Session check-in).
- **Docs**: plugins README, `STATUS.md`, `THREADS.md`, `sessions/README.md`, `DATA-INVENTORY`, `DATA-STORE`,
  `DESIGN-LANGUAGE`, `HOST-SERVICES`, `BUILDS`, `PORTING.md` (the two embed@1 prefixes noted as inert).

Dependents fixed along the way:

- `wake-listener`: the "create a new project" phrase is gone; tests, help and docs use the "file a build" wizard.
- `ai-assistant`: the stand-in mic no longer offers the `plugins-menu` installer (and the `agent-voice` README).
- `console-terminal`: the Session browser link in the sessions nav, with its help entry, CSS rule and README line.
- `systems-check` and `deploy/console-doctor.sh`: the `host-session-checkin` row; the `install-console.sh` tip.
- The plan feature `x.console.sessions` is dropped.

Host step done on the VPS (s1): the `session-checkin` hooks were removed from root's `~/.claude/settings.json` and its
config file deleted. The `codebase-changes`, `activity` and `shipped-features` hooks were not touched.

Fixed in this final step (left behind by the merges of the step branches):

- `_claude/memory/STATUS.md`: the entries for `basic-filter`, `feature-matrix` and `fable-rebuilds` had come back
  through a merge. Removed; `plugin-lifecycle check --after-uninstall` is clean for all 18 again.
- Two help packs carried an empty entry from a conflict resolution (`fcc2098f5`).
- The toolbar voice fixture was regenerated for the combined removals (`c6da27aae`).
- `framework/spec/json-data-writes.baseline.json`: locked in the four files that dropped below the baseline.
- `apps/walkthrough-studio/src/studio/seed.ts`: the walkthrough pieces for `fable-rebuilds`, `main-build-status`,
  `project-wizard` and `session-checkin` dropped (s3 had dropped the `feature-assist` one). The studio test passes
  (38 of 38) and its typecheck is clean.

Kept on purpose (they share a name with a removed plugin but are not the plugin):

- `framework/plan/feature-matrix-*`, `check-feature-matrix.mjs` and its fixture (the feature-matrix@1 contract), the
  matrices files, and the build rule `no-fable-rebuilds`.
- Framework `RefText` and `engines/refs.mjs` (ref@1).
- The token registry engine, CLI and check, including the `axf.skin-editor.vars` setting key and the
  `skin-editor-voice@1` frame name.
- Framework assets `status/shipped` and `counter/shipped` (the banner pack).
- `sessions/` (the archive) and `_claude/memory/docs/session-checkin.md`, reworded as a record.
- `_claude/handoff` and `claude-handoff`'s demo plan still name `session-checkin`: that is decision 5.
- Test fixtures that use a removed plugin's name as sample text (`check-builds-live.mjs`, `check-feature-ledger.mjs`,
  `notes-browser/test.py`, `gen-fixtures.mts`).

## Data

Nothing was wiped. The running console still has the plugins until this build deploys, so each step backed the data
up and left it in place.

| Backup | Holds |
|---|---|
| `/root/backups/plugin-removal-part-1/s1-20261129-142219` | `build-breaker` folder (with its ask history), root's Claude settings before the hook removal, `session-checkin.json` |
| `/root/backups/plugin-removal-part-1/s2-20261129-142530` | `changes-grid`, `feature-matrix`, `fable-rebuilds` folders, the feature-matrix docs and shots, live `feature-matrix` data (96 kB) |
| `/root/backups/plugin-removal-part-1/s3-20261129-142651` | the five s3 plugin folders (none had stored data on the live console) |
| `/root/backups/plugin-removal-part-1/s4-20261129-142528` | the three s4 plugin folders, live `whats-shipped` cache (532 kB), `project-wizard.json` |
| `/root/backups/plugin-removal-part-1/s5-20261129-143256` | the six s5 plugin folders, live `skin-editor` (16 kB) and `demonstration-designer` (32 kB) data |

Safe to delete on the VPS **after this build is deployed** (all backed up above):

```
rm -rf /opt/axf/.axf-console/plugins/whats-shipped
rm -rf /opt/axf/.axf-console/plugins/skin-editor
rm -rf /opt/axf/.axf-console/plugins/demonstration-designer
rm -f  /opt/axf/.axf-console/project-wizard.json
```

## Test output

Run on the combined branch (s1 to s5 merged, plus main), with the build session's environment cleared so the checks
see what CI sees. The host runs Node 20; CI runs Node 22, so anything that failed on the host was run again in the
`node:22` container.

**Engine sweep** (every single-line step of the "Build engine sweep" job, 135 commands): **134 pass, 1 fails**.

- 128 pass on the host. 6 more pass under Node 22 (`check-agent-slots`, `deploy/watchdog/*.test.mjs`,
  `claude-login.test.mjs`, `check-build-hook`, `shipped-features/test.mjs`, `deploy/lander/test/*.test.mjs`): on the
  host they need Node 22 features (`node --test` globs, `node:sqlite`), more heap, or hit the VPS launch gate.
- **Fails: `deploy/claude-workers.test.mjs`** ("cost and runs per account"). It fails the same way on the untouched
  main checkout (`e322679be`), and this build changes nothing it reads. Not from a removal; left alone.
- Plugin lifecycle: every kept plugin with a lifecycle passes `check`; all 18 removed pass `check --after-uninstall`.

**Console job**:

- Re-bake + `npm ci` + `tsc --noEmit` + `vite build`, with the template plugin installed as CI does: **pass**.
- The web / Python test block (128 commands): **128 pass**.
- Plugin `test.py` self-tests: 46 of 47 pass. `shipped-features/test.py` needs Node 22 and the Python packages on one
  machine (`node:sqlite`); its Node half (`test.mjs`) passes under Node 22.
- Plugin `toolbar.test.mjs` (23): pass. Plugin `test.mts` (11, Node 22): pass.

The checks the brief names:

| Check | Result |
|---|---|
| `scripts/lazy-loader-check.mts` | 13 checks passed |
| `framework/cli/token-registry.mjs check` / `check-token-registry.mjs` | 326 tokens registered, 299 read, manifests and fixture current |
| `check-page-toolbar-voice.mts` | 138 buttons on 33 toolbars reach the same button by voice, REST, MCP, CLI and control@1 |
| `check-page-toolbars.mts` | 33 page toolbars wired, drawn and reachable |
| `framework/cli/help-coverage.mjs --check` | at or above the ratchet |
| `check-help.mts` / `check-help-mode.mts` | 253 / 43 checks |
| `scripts/menu-reach.mts` | 409 checks, 66 pages and the items of 31 toolbars reachable |
| `glossary-index/catalog.mjs --check` | complete, 3829 entries |
| `check-plugin-catalog.mjs` / `plugins.mjs --check` | 58 passed / ok |
| `check-plugin-commands.mjs` | 59 checks, 64 console plugins |
| `check-plugin-pages.mjs`, `check-plugin-settings.mjs` | 50 page heads in 64 plugins; 10 checks |
| `check-theme`, `check-controls`, `check-toolbars`, `check-chrome-assets` | pass |
| Orchestrator: `pipeline.test.mjs`, `fill-slots`, `test-watchdog` and the `p2-*` tests | 70, 11, 15 checks; all pass |

Not run here (nothing in them names a removed plugin):

- The Android / Gradle job.
- The Playwright "Theme swap" step and the Python API smoke.
- The axf-data Postgres tests and the template / boilerplate init step of the engine sweep.

## Landing branch (steps s2 to s6 in one PR)

Build `land-plugin-removal-part-1-now-steps-2-6`. The lander's per-step PRs (991 and the others) each conflicted with
main in the shared lists, so the step branches were merged in order onto one branch cut from main (`12268e6b3`).
Step s2 was already on main; s3, s4, s5 and s6 each needed conflicts resolved.

How each shared file was resolved:

- `framework/spec/fixtures/page-toolbar-voice.json`: regenerated after every merge with
  `check-page-toolbar-voice.mts --write` (138 phrases on 33 toolbars at the end).
- `framework/spec/token-manifest-baseline.json`: the exempt list has no writer in the token registry CLI, so it was
  resolved as "a folder stays only if both sides kept it" and then checked against the plugin folders
  (every name left is a folder that exists) and with `token-registry.mjs check`.
- `apps/console-web/src/assets/help/console.json`: **not** regenerated from `_claude/builds/help-src/console.py`.
  The source is stale: on main it no longer reproduces the committed pack (it still carries the Build manager
  entries and lacks later ones), so regenerating would have undone newer help text. Both files had the removed
  `view:<plugin>` entries dropped by hand instead. Bringing the source back in line with the pack is separate work.
- `console-web-drafts.json`, `build-profiles/help.json`: both sides added entries; all of them kept, no duplicate targets.
- `console.py`, `plugins/README.md`, `android.yml`, `json-data-writes.baseline.json`, `lazyEngine.ts`: every removal
  from both sides kept.

Checks on the landing branch (session environment cleared, `AXF_BUILD_PROFILE=all`):

- All 18 plugin folders are gone (the 17 of steps s2 to s5 plus `build-breaker`); `plugin-lifecycle check
  --after-uninstall` is clean for all 18, and the lifecycle loop passes for the 63 kept plugins with a lifecycle.
- Engine sweep, every single-line step (137 commands): 131 pass on the host (Node 20), 5 more pass in the `node:22`
  container (`deploy/watchdog`, `claude-login.test.mjs`, `check-build-hook`, `shipped-features/test.mjs`,
  `deploy/lander/test`). **1 fails: `deploy/claude-workers.test.mjs`** ("cost and runs per account"), the same
  failure this report already records on untouched main; nothing it reads is changed here.
- Console job: re-bake + `npm ci` + typecheck + Vite build with the template plugin installed: pass. Web / Python
  block, plugin `test.py`, `toolbar.test.mjs` and `test.mts` (212 commands): 211 pass; `shipped-features/test.py`
  needs Node 22 and the Python packages on one machine, and its Node half passes under Node 22.
- Named checks: `lazy-loader-check.mts` 13 checks, token registry 326 registered / 299 read, toolbar voice 138 buttons
  on 33 toolbars, `help-coverage --check`, `check-help`, `check-help-mode`, `menu-reach`, `plugins.mjs --check`,
  `check-theme`, `check-controls`, `check-toolbars`, `check-chrome-assets`: all pass.
- Not run: the Android / Gradle job, the Playwright theme swap, the Python API smoke, the axf-data Postgres tests and
  the template / boilerplate init step.

## Left for part 2

SAFE plugins not removed, each waiting on a decision from the check report:

| Plugin | Waits on |
|---|---|
| `claude-handoff`, `axhub-handoff` | Decision 5: delete the handoff kit and its install-doc lines, or freeze it. |
| `activity` | Decision 8: accept the losses listed in the s1 fragment. Its hooks (root, axfbuild, dev) come off first. |
| `skin-gallery` | Decision 4: skins over REST / MCP (with `theme-manager` and `skin-gallery` both gone there is none). |
| `glossary-index` | Decision 7: retire the Nov 7 "orchestrator updates the catalog on every build" rule. Goes near the end, and after decision 3. |

The decisions list (Brett):

1. The three KEEP verdicts: `voice-notes`, `status-styles`, `snapshot-manager` stay unless Brett accepts the cost.
2. `notes-tasks`: is the one-item-type notes and tasks build still going ahead? Yes = move the design into the framework. No = delete.
3. `molly-guide`: keep "Gizmo shows me" (move the player into `agent-manager`) or drop it.
4. Skins over REST / MCP once `theme-manager` and `skin-gallery` are gone.
5. `claude-handoff`: delete the handoff kit and its install-doc lines, or freeze it.
6. `shipped-features`: archive or drop the 371 MB ledger and the 12 `ledger_*` tables.
7. `glossary-index`: retire the Nov 7 catalog rule.
8. `activity`: accept the losses.

MOVE FIRST plugins (each needs a move build, then the removal): `merge-queue-view`, `builds-page`, `agent-slots`,
`codebase-changes`, `ai-assistant`, `shipped-features`, `notes-browser`, `todo-manager`, `notes-tasks` (decision 2),
`theme-manager`, `molly-guide` (decision 3). `plugin-manager` goes last.

What part 1 unblocks: `theme-editor` is gone before `theme-manager`, `feature-assist` before `ai-assistant`,
`md-studio` before `notes-browser`, and `ref-links` before `builds-page`, so each of those later moves has one
reason fewer to wait.
