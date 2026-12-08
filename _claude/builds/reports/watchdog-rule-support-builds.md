# Watchdog rule support builds (watchdog-rule-support-builds)

Built Dec 8 2026 as one Pipeline 2.0 build: 48 planning items from the Tighten Up Watchdog review (Brett, Dec 7 2026),
split into 40 steps on Fable and Opus, each on its own branch `claude/watchdog-rule-support-builds--sN`, landed by the
lander as one PR (#1162, `lander/watchdog-rule-support-builds`).

Brett, console, Dec 8 2026, 11:27 AM ET: "No, I- we need to get that rules that rules um thing going. The build for the
rules."

This report was written in step s40 while the other steps were still landing. What it says about them comes from their
pushed branches as of Dec 8 2026, 7:15 PM ET. At that time 38 of the other 39 step branches were pushed; s36 (context
menus) was not.

## The checks, run together

```
node framework/spec/check-watchdog-rule-support.mjs            every check that is present
node framework/spec/check-watchdog-rule-support.mjs --strict   missing checks, missing parts and open seams fail too
node framework/spec/check-watchdog-rule-support.mjs --list     what would run
node framework/spec/check-watchdog-rule-support.mjs --only ci-skip,features
node framework/spec/check-watchdog-rule-support.mjs --json
```

It runs the build's 15 checks one after the other and reports each as passed, failed or missing (the check or a file
it needs is not in the checkout). Then it lists 17 parts that have no check of their own as present or missing, and 11
seams between steps as closed, open or not here yet. Exit 0 when every check that is present passes; `--strict` also
fails on anything missing or open.

Result on a scratch merge of every pushed step branch (main at `51a343ede`, s1 to s35 and s37 to s39):

| Check | Step | Result |
|---|---|---|
| `check-watchdog-rules.mjs` | s3 | passed, 491 checks |
| `check-landing-line.mjs` | s9 | passed, 58 checks |
| `check-ci-skip.mjs` | s11 | passed, 168 checks |
| `check-ci-skip-flow.mjs` | s11 | passed, 101 checks |
| `check-lander-hooks.mjs` | s12 | passed, 25 checks |
| `check-completely-landed.mjs` | s13 | passed, 29 checks |
| `check-build-pipeline.mjs` | s6 | passed, 322 checks |
| `check-pipeline-policy.mjs` | s7 | passed, 100 checks |
| `check-emergency-builds.mjs` | s8 | passed, 21 checks |
| `check-features.mjs` | s19 | passed, 11 checks (1004 feature rows from the import) |
| `check-settings-store.mjs` | s26 | passed, 88 checks |
| `check-session-checkin.mjs` | s17 | passed, 174 checks |
| `check-agent-job.mjs` | s35 | passed, 38 checks |
| `check-rebuild-log.mjs` | s33 | passed, 32 checks |
| `check-builds-store.mjs` | s1 | passed, 90 checks |

15 of 15 passed, 15 of 17 parts present (the two context menu files of s36 were missing), 11 seams open (listed under
[Seams still open](#seams-still-open)). On this step's own branch, cut from main, only `check-ci-skip-flow.mjs` and
`check-builds-store.mjs` are present; both pass and the other 13 report as missing.

The scratch merge was not clean: s21 edits `framework/assets/job-type/land-build.json` and s35 deletes it. The
deletion is the right side (landing is no longer a job type). Every other branch merged without a conflict.

Not run here: the plugin and deploy test suites each step ran for itself (Python server tests, the lander's test
folder, the launcher's shell tests), and the full CI sweep on the merged PR.

## Planning items: what was built and where

One row per planning item of the plan, in the plan's order. "Open" says what the item asked for that is not in the
branches.

| # | Planning item | Built in | What and where | Open |
|---|---|---|---|---|
| 1 | Rule 30: features table, remove Shipped features and the tracker, a viewer plugin | s2, s19, s20, s21 | Table `features` in `services/axf-data/tables.py`; features@1 in `framework/core/features.mjs`, CLI `framework/cli/features.mjs` (`list`, `get`, `set`, `import`, `import --verify`), spec `framework/spec/FEATURES.md`; plugin `apps/console-web/plugins/features-viewer/`; `framework/cli/tracker.mjs` and `tracker.json` deleted, the board is built on read by `framework/cli/feature-board.mjs` | Rows are not filed from the builds store by themselves yet (import and `set` only). The `shipped-features` plugin and its SQLite ledger are still there; only the Gate's fixer and the automatic manifest write were removed |
| 2 | New rules 1-6: the six watchdog rules | s3, s4 | watchdog-rules@1 in `framework/core/watchdog-rules.mjs`, spec `framework/spec/WATCHDOG-RULES.md`. The expected-state watchdog follows rules 1 and 4 in its own code | No watcher imports the core yet. Rule 3's separate heartbeat check is defined in the core and runs nowhere |
| 3 | New rule after 14: a queued build starts only when the previous one has completely landed | s5, s13 | Land gate in `apps/console-web/plugins/build-orchestrator/pipeline.mjs` (`landGate`, `completelyLanded`), test `test/land-gate.test.mjs` | The gate lets a build with no install result on record pass, and nothing writes the result yet (seam `install-check-hook`) |
| 4 | New rule after 14: a fix starts right away, lands first, the line holds; a failed fix stops and pings | s9, s10 | `deploy/lander/fix-pr.mjs` (`FIX_RULE`, `stopFailedFix`, `fixFailedAlert`), `deploy/lander/fix-brief.md`, `framework/spec/LANDING-LINE.md`, `deploy/lander/run.mjs` | Alert type `lander.fix-failed` is not declared in a notify.json |
| 5 | Rule 15: the auto-lander follows the fix rule | s10 | `deploy/lander/run.mjs`: one try, then stop, hold the line, one phone alert; `maxFixes` capped at 1 | |
| 6 | Rule 16: CI before landing on the build with its fix, no smoke test after the merge | s10 | `deploy/lander/run.mjs`: main merged into the build after the fix, every required check read on that head; the post-merge smoke test and its revert removed | The plan said "only the parts that changed"; the run reads every required check |
| 7 | Rule 17: no automatic CI skips, only Brett skips | s11 | `framework/core/ci-skip.mjs` (`decide` is always `ask`, `skipRequest`, `requestAllows`), `deploy/lander/ci-skip.mjs`, route file `apps/console-web/plugins/gate/server/ci_skip_route.py` (`POST …/gate/ci-skip/<build>`, action `gate.ci-skip`), `framework/spec/CI-SKIP.md` | The gate's routes module does not include the route file yet. The right-click Skip CI is in s36, not pushed. The fix-forward when main is red is still pinned to Fable (`framework/core/main-hold.mjs`) |
| 8 | Rule 20: every screen and element is voice-controllable | s37 | `framework/cli/check-console-control.mjs` counts every view, tab, dialog, row and field; exemptions need a written reason; ratchet `framework/spec/console-control-baseline.json`; today's gaps per plugin in `_claude/memory/docs/console-control.md` | The check and the ratchet only: the gaps it lists are not closed |
| 9 | Rules 22, 23, 31: one enforced session start, writes blocked until checked in | s16, s17, s15 | session-start@1 in `apps/console-web/plugins/claude-session/server/` (`bundle.py`, `builds.mjs`), spec `framework/spec/SESSION-START.md`; hook `.claude/hooks/session-checkin.mjs` registered in `.claude/settings.json` | Enforced by the console plugin and a Claude Code hook on this repo, not by axHub as the plan words it |
| 10 | Rule 25: new fields in the builds store | s1 | `framework/plan/builds-store-core.mjs`, `framework/schemas/builds.json`, CLI `builds-store.mjs migrate-fields [--dry]`; store version 3 | The migration has not been run on the live store |
| 11 | Rule 27: Approve and Deny by tap or Brett's own voice | s18 | `apps/console-web/plugins/approvals-banner/` (`POST decide` with `via: voice` and the heard words, his signed-in hub session only; `web/relay.ts`) | |
| 12 | Rule 32: the launcher forces the heavy lock | s14 | `deploy/claude-headless.sh`: the slot is taken at launch, shims for npm, pnpm, yarn, npx, vite, vitest, playwright and docker put heavy calls under `agent-slots.mjs heavy`; test `deploy/test/claude-headless-launcher.test.sh` | |
| 13 | Rule 33: one account or multi account | s23, s24 | `deploy/claude-workers.mjs` (`route`, `claim`, `status`, `mode`); `apps/console-web/plugins/claude-accounts/` (`web/mode.tsx`, `GET` / `POST mode`, owner only) | UI Review pending |
| 14 | Rule 35: the launcher hands every build its GitHub key | s14 | `deploy/claude-headless.sh`: a GitHub App installation token from `framework/cli/github-token.mjs` as `GH_TOKEN` / `GITHUB_TOKEN`; inherited personal tokens dropped | With no token from the broker the session starts without a key (a warning in the log), it is not refused |
| 15 | Rule 36: model triage settings and a config screen with tree and grid | s25 | New plugin `apps/console-web/plugins/model-triage-settings/` (automatic or manual, tree and grid, REST, MCP `model_triage_settings_*`, CLI `triage.mjs`) | Opus or Fable only (the standing model rule), where the plan asks for every available model in manual triage. Folder is `model-triage-settings` because `model-triage` is a tab id of the gate plugin. UI Review pending |
| 16 | Rule 39: loading the rules joins the session start | s16 | The session-start bundle carries the rules to load; the go pass is not touched | |
| 17 | Rule decision log on the rule screen | s28, s30 | `apps/console-web/plugins/rule-decisions/` server route `log`, `web/log/` (`RuleDecisionLog.tsx`, `LogPanel.tsx`) | |
| 18 | A grid that lists every rule | s28, s29 | `seed/decisions.json` (all 84 rules, the two new rules, the new-fields item), `web/grid/` | UI Review pending |
| 19 | Expanding a row shows the decision and everything behind it | s29 | `web/grid/` | UI Review pending |
| 20 | Each rule lists its conflicts and why one was kept | s28, s29 | Seed fields per conflict; shown in the expanded row | |
| 21 | Every rule has an entry, kept or not | s28 | `seed/decisions.json` | |
| 22 | Rows styled by decision type and who decided | s29 | `web/grid/`, theme tokens only | UI Review pending |
| 23 | Who decided is marked on every entry | s28 | Seed: Brett for 1-39, the new items and 65; Amber for 40-84 | |
| 24 | On the rule screen, filled with the decisions already made | s28, s29, s30 | Seed filled from the Plan Studio plan tighten-up-watchdog; data keys `plugins/rule-decisions/decisions.json` and `log.jsonl` | |
| 25 | A regular log for now, default look, shaped for the log library | s30 | `web/log/LogPanel.tsx`; the guess at the library's shape is noted in the plugin README | |
| 26 | Rules 41, 67: one UI Review shots rule | s32 | `deploy/ui-review-shots.mjs` (captures and submits missing shots, checks the submitted screens are in the live console), test `deploy/test-ui-review-shots.mjs` | Nothing on the VPS starts the job yet |
| 27 | Rules 44, 49: recording and the banner entry join the session start | s16 | The session-start bundle starts the recording and creates the in-progress banner entry | |
| 28 | Rule 46: protect main, scan for secrets | s38 | `.github/workflows/secret-scan.yml`, `.github/secret-scan-allow.txt`, `deploy/github/protect-main.mjs` | Protection is not applied (see [Main protection](#main-protection-not-decided)). No workflow calls the scan yet |
| 29 | Rule 47: one phone app delivers every push | s34 | `apps/console-web/plugins/phone-connect/`: no fallback to another app, delivery recorded per push, `undelivered.json`, systems check item `phone-connect-delivery` with Retry, `axf phone undelivered` | The plan item still asks Brett to confirm Phone Connect is the app. UI Review pending |
| 30 | Rule 51: rebuild shots to UI Review, rebuild log from the builds store | s33 | `framework/cli/rebuild-shots.mjs --rebuild <build>`, `framework/cli/rebuild-log.mjs` (`rows`, `write`, `check`, `print`) | |
| 31 | Rule 57: agent jobs are builds store records | s35 | `framework/cli/agent-job.mjs` (`kind: agent-job`, `jobType`, agent, cost), job-type@1 `changesCode`, `land-build` deleted | |
| 32 | Rule 59: the catalog reads the features table, never writes to main | s22 | `apps/console-web/plugins/glossary-index/` (`catalog.mjs`, `build-hooks.mjs`) | Falls back to the catalog files while the table is empty |
| 33 | Rule 60: trim the pipeline rule; dispatcher waits; the launch switch only queues builds Brett ordered | s5, s6, s39 | Land gate (s5), `queueAsk` (s6), the rule text in `_claude/rules/RULES.md` (s39) | The orchestrator does not call `queueAsk` yet |
| 34 | Rules 61, 62: one headless rule, one brief | s15, s14, s39 | headless-brief@1 in `deploy/headless-brief.mjs` (`<build> [--step sN] [--out] [--json]`), `_claude/builds/BRIEF-TEMPLATE.md`; the launcher uses it when the file exists | |
| 35 | Rule 64: hold a PR with unmerged step groups | s12 | step-groups@1 in `framework/core/step-groups.mjs`, hook `deploy/lander/hooks/step-groups.mjs` (pre-land) | |
| 36 | Rules 70, 68: install checks; completely landed = merged and installed | s13 | completely-landed@1 in `framework/core/completely-landed.mjs`, `deploy/lander/hooks/install-check.mjs` (post-merge; CLI `<build> [--wait] [--target] [--no-fix] [--dry-run]`) | The lander's hook loader does not load this file (seam `install-check-hook`) |
| 37 | Rules 71, 1, 63: one doer clears stale slots; the dispatcher uses the live count | s4, s5 | `framework/cli/agent-slots.mjs clear-stale --by watchdog` and `live`; the dispatcher's used / cap / free are the live count | `reap` and `sweep` still answer for the launcher and the reaper cron |
| 38 | Rules 72, 33, 82: named account first, 30-minute recheck, the watchdog follows the account mode | s23, s4 | `deploy/claude-workers.mjs`; `deploy/expected-state/watchdog-core.mjs` reads `accounts.mode` | |
| 39 | Rule 73: the queue action records who asked | s6 | queue-ask@1: `queueAsk()` in `framework/core/build-pipeline.mjs` | Not called by the orchestrator's queue action or by the fill round's own take from Pending |
| 40 | Rule 74: emergency builds | s8 | emergency-builds@1 in `framework/core/emergency-builds.mjs`; `apps/console-web/plugins/build-orchestrator/emergency.mjs` (send, clear, slots, startHold, stop, pass, status) | The dispatcher still follows the older `framework/cli/emergency-builds.mjs`, not the new module |
| 41 | Rules 79, 83, 84: one retry setting, one alert setting, no fillSlots | s7, s4, s5 | `pipeline.retries` and `pipeline.alerts` in the claude-settings registry; reader `framework/core/pipeline-policy.mjs`; `builds.fillSlots` removed | The watchdog and the dispatcher read the two keys with their own readers, not through `pipeline-policy.mjs` |
| 42 | Rules 1, 4, 76: the expected-state watchdog checks slot and log before a stop, no fix builds for unknown sessions | s4 | `deploy/expected-state/` (`watchdog-core.mjs`, `watchdog.mjs`, `cause-core.mjs`), `framework/spec/EXPECTED-STATE.md` | The console's watchdog FYI switch now gets a refusal when switched off and should be removed |
| 43 | Rule 65: alert at once when main moves under a PR | s12 | `deploy/lander/hooks/main-moved.mjs` (tick; `check <build>` standalone) | Alert type `lander.main-moved` is not declared in a notify.json |
| 44 | One settings store | s2, s26, s27 | settings-store@1 in `framework/core/settings-store.mjs`, spec `framework/spec/SETTINGS-STORE.md`; `apps/console-web/server/settings_store.py`, `routes_settings_store.py` (`/api/settings-store`), capability `axf.settings-store@1`, boot sweep | Not mounted in the console's `main.py`; no plugin declares settings for it yet; no plugin has migrated |
| 45 | Every setting tied to a rule shows on the rule screen | s30 | `apps/console-web/plugins/rule-decisions/web/settings/RuleSettings.tsx` | Shows its empty state until the settings store is mounted and filled |
| 46 | New context menus for the Build orchestrator and Plan Studio | s36 | Not pushed when this report was written | The whole item |
| 47 | Submenus where they make sense | s36 | Not pushed when this report was written | The whole item |
| 48 | Build rules store into Postgres | s2, s31 | Table `build_rules`; store IO through `framework/core/data-files.mjs` under key `plugins/gate/build-rules/store.json`; `apps/console-web/plugins/gate/build-rules-store.mjs` (`status`, `plan`, `copy`, `verify`) | Copy and cutover not run (see [Migrations](#migrations-still-to-cut-over)) |

## Contracts and field names shared between steps

**Builds store record (builds@1, store version 3; s1).** Written and read by more than one step, so the names are
fixed here:

| Field | Written by | Read by |
|---|---|---|
| `kind`: `build` \| `epic` \| `fix` \| `emergency` \| `agent-job` | the store (s1), emergency module (s8), `agent-job.mjs` (s35) | dispatcher (s5), emergency rule (s8) |
| `jobType` | `agent-job.mjs` (s35) | the builds store, cost reports |
| `queuedBy`, `queuedSaid`, `queuedAt` | `queueAsk()` returns the patch (s6); the caller writes it | whoever shows or audits the queue; `queuedSaid` lives only while queued |
| `landed.mergedAt` | the lander on merge; the install check (s13) | land gate (s5), `completelyLanded` (s13), `isCompletelyLanded` (s1) |
| `landed.installedAt`, `landed.installOk` | install check (s13) only | land gate (s5): next build starts only on `installOk === true`; an absent value on a build merged before the gate passes |
| `rebuild` `{ of, shots }` | `rebuild-shots.mjs` (s33) | `rebuild-log.mjs` (s33) |
| `cost` `{ predictedUsd, actualUsd }`, `startedAt`, `finishedAt`, `changedBy`, `waitingOn` | launcher, splitter, `agent-job.mjs` | reports |
| step: `lastSeenAt`, `tries`, `lastFailure`, `cost` | the running session, the launcher | the watchdog |

"Completely landed" has three implementations that must stay the same: `completelyLanded` in
`framework/core/completely-landed.mjs`, `isCompletelyLanded` in `framework/plan/builds-store-core.mjs`, and
`completelyLanded` in the orchestrator's `pipeline.mjs`. All three mean `landed.mergedAt` set and
`landed.installOk === true`.

**Claude settings document (the claude-settings plugin).** One document, read by several doers:

| Key | Values | Defined in | Read by |
|---|---|---|---|
| `accounts.mode` | `one` \| `multi`, default `multi` | claude-accounts plugin writes it (s24) | `deploy/claude-workers.mjs` (s23), expected-state watchdog (s4) |
| `accounts.account` | the account Brett picked for one-account mode; mirrored to `buildAccount` in workers.json | s24 | s23 |
| `pipeline.retries` | 0 to 10, default 3, only the owner raises it | claude-settings registry (s7) | dispatcher (s5), expected-state watchdog (s4), `pipeline-policy.mjs` (s7) |
| `pipeline.alerts` | `batched` \| `each`, no off; the watchdog also accepts minutes or `{ fyi, batchMin }` | s7 | watchdog (s4), `pipeline-policy.mjs` (s7) |
| `builds.fillSlots` | removed; a caller that still sets it is answered `ignored` | s7 | nobody |

**Lander hooks folder (hooks@1; s10).** `deploy/lander/hooks/*.mjs`, each exporting `{ id, stage, run(ctx) }` as named
exports or as the default export; `stage` is `pre-land`, `post-merge` or `tick`; answering `{ hold: true, reason }`
holds the build. A file that fails to load, names no id or throws holds nothing. A missing or empty folder changes
nothing. Contract in `deploy/lander/hooks/README.md`. Hooks in the folder: `step-groups` (pre-land, s12), `main-moved`
(tick, s12), `install-check` (post-merge, s13).

**Data-store namespaces (s2).** `features`, `settings-store`, `plugins/gate/build-rules`,
`plugins/rule-decisions/decisions`, `plugins/rule-decisions/log`; tables `features`, `settings_store`, `build_rules`,
`rule_decisions`, `rule_decision_log`. Every namespace starts in local mode.

**Other names fixed by this build.** Console action `gate.ci-skip` (person only; s11, used by the s36 menu). Session
check-in marker: env `AXF_SESSION_CHECKIN`, `checkin.json` in the session's state dir, or the launcher's
`AXF_AGENT_BOOKED` (s16, s17, s14). Launcher exports `AXF_HEAVY_WRAPPER`, `AXF_HEAVY_SLOTS`, `AXF_HEAVY_SESSION`
(s14). Capabilities `axf.settings-store@1` (s27), `axf.rule-decisions@1` (s28), `axf.claude-sessions@1` (s16). Alert
types `lander.fix-failed` (s9), `lander.main-moved` (s12), `phone-connect.undelivered` (s34).

## Seams still open

Every step stayed inside its own files, so several joins between steps were left for a later change. The check lists
them; each is one small edit.

| Seam | Steps | What is missing | Effect until it is closed |
|---|---|---|---|
| `install-check-hook` | s10, s13 | `install-check.mjs` exports `hook` and `run`, but the loader takes `{ id, stage, run }` as named or default exports, so the file is left out with "it exports no id" | Nothing writes `landed.installOk`. The land gate lets builds through (no result on record passes), so the line does not jam, but "completely landed" is not enforced. Fix: `export default { ...hook, run }` in the hook file |
| `settings-store-mounted` | s27 | `routes_settings_store.mount(app, auth, PLUGINS_DIR, folder=…, log=log)` after `load_plugins()` in the console's `main.py` | `/api/settings-store` does not answer; the rule settings panel shows its empty state |
| `ci-skip-route` | s11 | the gate plugin's routes module includes `ci_skip_route.py`'s router | No way to ask for a CI skip: with automatic skips gone, nothing skips CI at all |
| `queue-ask-callers` | s6 | the orchestrator's queue action and auto-queue call `queueAsk()` and write its patch | Who asked is not recorded; a build filed by the watchdog or the lander is not refused at the queue |
| `watchdog-rules-watchers` | s3 | a watcher imports `watchdog-rules.mjs` (`gate()` before it acts) | The six rules are a tested core that nothing consults; the expected-state watchdog carries rules 1 and 4 in its own code |
| `emergency-rule-dispatcher` | s8 | the dispatcher calls `emergency.mjs` `startHold` / `pass` | Emergency builds run on the older path (`framework/cli/emergency-builds.mjs`) |
| `pipeline-policy-readers` | s7 | the watchdog and the dispatcher read through `pipeline-policy.mjs` | Works today (both read the same two keys); three readers to keep in step instead of one |
| `lander-notify-types` | s9, s12 | `lander.fix-failed` and `lander.main-moved` in the orchestrator's notify.json | The alerts go through the alert hub without a declared type |
| `secret-scan-called` | s38 | `android.yml` or the lander's CI dispatch calls `secret-scan.yml` | The scan runs on main and `queue/**` pushes and by hand, not as part of a PR's required checks |
| `ui-review-shots-scheduled` | s32 | a timer or the lander's post-merge stage starts `deploy/ui-review-shots.mjs` | The job runs only by hand |
| `checks-in-ci` | s40 | the CI workflow runs the new checks (only `check-agent-job.mjs` is listed) | Nine new checks and this script run only by hand. One line closes it: `node framework/spec/check-watchdog-rule-support.mjs` |

## Migrations still to cut over

Nothing in this build changes a live store or a data-store mode. Each of these waits for a deliberate run:

| What | State | To cut over |
|---|---|---|
| Builds store fields (s1) | Code reads and keeps the fields; store version 3. Not run on the live store | `node framework/cli/builds-store.mjs migrate-fields --dry`, then without `--dry`. An older checkout must not write the store after this |
| Features table (s19) | Namespace `features` in local mode; rows only after the import | `node framework/cli/features.mjs import --apply`, then `import --verify`; then the namespace to shadow and cutover through data-mode |
| Settings store (s26, s27) | Contract and server written; not mounted; no plugin registered | Mount it, add `settings` to each plugin's `plugin.json`, then `migrate(plugin, found)` per plugin as `framework/spec/SETTINGS-STORE.md` (Migration) lays out |
| Build rules store (s31) | IO goes through the data layer; the file stays where it is; the key follows its namespace's mode | `node apps/console-web/plugins/gate/build-rules-store.mjs status`, `plan`, `copy`, `verify`; cutover through data-mode. The host token needs the grant named in `framework/spec/BUILD-RULES.md`. `history.jsonl` and `runs.jsonl` stay local files |
| Rule decisions (s28) | Seeded into the plugin's data keys on first read; namespaces in local mode | Shadow and cutover through data-mode like any plugin namespace |
| Retry and alert settings (s7) | Old per-watcher keys are folded in on read | `node apps/console-web/plugins/claude-settings/claude-settings.mjs migrate` drops the retired keys |
| Shipped features (s21) | Manifests in `_claude/builds/shipped/` are a read-only archive; the `shipped-features` plugin and its SQLite ledger remain | Remove the plugin once the features import is verified on the VPS |
| Rebuild log (s33) | `_claude/memory/docs/rebuilds/LOG.md` regenerated once; hand-written rows kept below a marker | `node framework/cli/rebuild-log.mjs write` wherever the log is refreshed |

## UI Review items waiting

All pending in UI Review, group names as submitted:

| Item | Step | Group | Options |
|---|---|---|---|
| Claude accounts: account mode (one account / multi account) | s24 | watchdog-rule-support-builds - Dec 8 6:00 PM | 3 (switch, two-way choice, cards) |
| Model triage: automatic / manual and the tree + grid config screen (rule 36) | s25 | watchdog-rule-support-builds - Dec 8 6:22 PM | 3 (split, picker, grouped) |
| Rule decisions grid: one row per rule, decision and conflicts on expand | s29 | watchdog-rule-support-builds - Dec 8 6:47 PM | 3 layouts |
| Features viewer: grid with search and status filter | s20 | watchdog-rule-support-builds - Dec 8 11:06 PM | 3 toolbar options |
| Phone Connect: pushes that did not reach the phone, with Retry | s34 | watchdog-rule-support-builds - Dec 8 11:50 PM | single option |

Not submitted: the context menus (s36, not pushed), and the rule decision log and rule settings panels (s30), whose
step did not call for a review item.

## Main protection: not decided

Planning item 28 is Amber's suggestion; Brett has not decided it. `deploy/github/protect-main.mjs` prints the plan by
default and changes nothing. With `--apply --yes` it applies the branch-protection ruleset plus restrict-updates, with
the lander's GitHub App and the deploy keys as the only bypass, so builds-live status commits keep landing. It refuses
without the app id or the builds-live deploy key. It has to fit rule 7's switch and Brett's one-merge override, which
is why it waits for him. The steps are in the script's header. The secret scan workflow is separate and does not need
the decision.

## Known gaps

- **Android twins.** No Kotlin work in this build. The deferred twins are recorded in `framework/spec/PORTING.md`
  under "Deferred: the watchdog rule support cores (Dec 8 2026)": watchdog-rules@1, queue-ask@1, pipeline-policy@1,
  emergency-builds@1, step-groups@1, completely-landed@1, features@1, settings-store@1, and the changes to ci-skip@1
  and builds@1. job-type@1 `changesCode` and the Android console's `tracker.json` asset copy are recorded by s35 and
  s21. step-groups@1, completely-landed@1, pipeline-policy@1 and features@1 have no fixture file to replay yet.
- **Context menus (items 46, 47).** s36 was not pushed when this was written.
- **Open seams.** The eleven above. The first three change behaviour: no install result is written, the settings
  store does not answer, and nobody can ask for a CI skip.
- **Plan items built narrower than worded.** Item 1 (no automatic filing of features, Shipped features plugin not
  removed), item 2 (heartbeat check not running), item 6 (all required checks, not only the changed parts), item 7
  (fix-forward still pinned to Fable), item 9 (enforced by the console and a hook, not axHub), item 15 (Opus or Fable
  only).
- **Needs Brett.** Item 28, main protection. Item 29, confirming Phone Connect is the one phone app.
- **A test that was already red.** `deploy/claude-workers.test.mjs`, "first worker, then the next one after its
  limit", fails on main and was left as it is by s23.
- **Merge.** s21 and s35 clash on `framework/assets/job-type/land-build.json`; the file is deleted.

## Choices made in this step

- A missing check is reported, not failed, unless `--strict` is given: the script has to be useful on any branch of
  the build and on main before the build lands.
- The script also lists parts and seams. The step asked for the checks; the seams are there because every step was
  written without seeing the others, and the joins between them are where this build is unfinished.
- The script is not added to the CI workflow: that file belongs to other steps.
