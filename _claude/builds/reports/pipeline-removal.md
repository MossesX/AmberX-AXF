# Pipeline removal (Dec 11 2026)

Hand build, outside the pipeline. Branch `claude/pipeline-removal`. Working log (every change, before and after):
`_claude/memory/docs/pipeline-removal-log.md`.

Brett said (verbatim, voice, Dec 11 2026):

> "Yeah, do that and then you do the rewrite. Just do whatever. Tell the VPS to do whatever it has to do to fix it. Just to, you know, put a power type, make a memory file with everything he does, update it. Read it every 20 minutes to make sure he stays on track. And just do everything he has to do until he, he gets the store fixed and the orchestrator is, is removed, the pipeline is or not the orchestrator, it doesn't have to be removed completely, but you know, make it ready to rebuild the pipeline from scratch."
>
> "I don't want you to make a plan yet. I just want you to get out the pipeline, get everything ready to go."
>
> "But what what's the what's to stop the pipeline from reinstalling? Like I don't understand how this is even happening. I want everything gone. I want I don't want anything to do with the pipeline. or any of that, dude. Like, I want it to start it from scratch. I don't want. I want the build store gone. I want everything fucking gone completely."

His last word wins: everything gone, no `_retired/` folder, no rebuild plan.

## What was removed

**The build store.** Everything in `_claude/builds/` except `reports/` (store, journal, origins, exports, profiles,
progress, help sources, build rules, do-not-build, brief template). `.gitignore` now ignores `_claude/builds/*` except
`reports/`. The data-store path map keeps one `_claude/builds/(.+)` route (the reports).

**Plugins (14, each through its own `uninstall.mjs --all`, plus the watchdog folder):** build-orchestrator,
build-profiles, builds-page, merge-queue-view, gate, agent-slots, agent-swarm, pipeline-autofixer, watchdog-status,
fixer-watch, crew-live, codebase-changes, shipped-features, status-styles; `apps/console-web/plugins/watchdog`.

**Framework:** 44 CLIs (`builds-store`, `builds-live`, `builds-reconcile`, `build-origin`, `build-id`, `pending`,
`build-queue`, `main-hold`, `main-repull`, `landing-line`, `reaper`, `profiles`, `agent-slots`, `agent-job`,
`crew-say`, `model-gate`, `model-triage`, `upgrade-policy`, `worktree-setup`, `shipped*`, `ui-predict`, …) and
`land-resolve.py`; 36 cores (`auto-lander`, `build-*`, `ci-skip`, `fix-pr`, `fixer-run`, `gate-rules`, `landing-line`,
`main-hold`, `model-switch`, `model-triage`, `pipeline-*`, `retry-ladder`, `rules-brief`, `shipped-manifest`,
`watchdog-rules`, …); the `job-type@1` asset type (engine, assets, schema, every app's copies); the pipeline specs
(BUILD-ID, BUILD-RULES, BUILDS, CI-SKIP, EXPECTED-STATE, GATE, LANDING-LINE, MAIN-HOLD, MODEL-TRIAGE, PIPELINE-2,
PIPELINE-AUTOFIX, WATCHDOG-RULES, AUTO-LANDER, …), their checks and fixtures; 21 generated JSON Schemas; the
`framework/plan` pipeline files (build queue, pending list, profiles, feature matrix) and `generated-files.json`.
`headless-context.mjs` keeps only what the session meter reads.

**Deploy:** `deploy/lander`, `watchdog`, `expected-state`, `build-limit` (+ installer), `pipeline-autofixer`,
`pipeline-status`, `pipeline-step-exit.*`, `gate-drill`, `build-id`, `claude-loop`, `axf-batch`, `cron`, `systemd`,
`verify`; the pipeline host-service workers and manifests; every pipeline cron and unit from `install-console.sh`;
the main-hold pull gate and the lander installer from `axf-deploy.sh`; `axf-task` loses builds-live/shipped/jobs.
`claude-headless.sh` is a lean launcher (own login, worker claim, GitHub key, axHub MCP, meter, account switch on a
limit, the one build account); no slots, build limit, dispatch or model gates, store hooks or expected-state.

**Console:** the Build queue and Pending views, build origin chips, the builds Home card, menu / toolbar / nav entries;
server routes and MCP tools for pending, build queue, profiles, build origin, build IDs, builds events and pipeline
status; the systems check's stuck-builds item and its queue-a-CI-fix autofix; UI Review's re-capture (it handed work to
the agent-job runner); the voice commands that drove the pipeline; Plan Studio 2.0 is a plain plan tree (no
send-to-build). Help packs, glossary terms and Home suggestions follow.

**axf-data:** the pipeline tables and views are dropped on connect (`RETIRE_SQL` in `services/axf-data/tables.py`:
builds, build_steps, build_notes, build_items, build_ids, agent_slots, ci_skips, main_hold, lander_stalls,
watchdog_build_reach, autofix_*, fixer_run_events, build_rules, rule_decisions, rule_decision_log, plan_profiles and
the ledger_* mirror; views build_journal, build_store, build_store_profiles). The `ci-skip` and `lander` namespaces
are gone; the root manifest no longer shares the pending list, build queue, build profiles, build rules or the
change log.

**CI:** `android.yml` runs on `main` and dispatched branches only (no `queue/**`), no merge-queue switch, no
pipeline checks, no build-profile envs; the Python smoke asserts the pipeline MCP tools are gone. Branch protection
(`deploy/branch-protection.mjs`) has no builds-live deploy key or lander app.

**Rules (no new ones):** `CLAUDE.md`, `_claude/rules/RULES.md` and `_claude/shared/rules/RULES.md` lose the
pipeline-only rules (pending list, build queue, build profiles, build IDs, one builds store, build origin, builds reach
main, queue clashes, only the lander merges; "every change through a PR" stays, without its builds-live exception).
`THREADS.md` loses the VPS-written Live build log and the pipeline build rows; `STATUS.md` has the removal entry.

## What stopped it coming back

1. **claude-sync** copied the hub's `/projects/amberx-axf/_claude/builds` (store, journal, build rules,
   orchestrator.json …) back into every checkout. The repo now ignores them; the hub copy is cleared on the VPS.
2. **The root manifest's shared data** listed `pending.json`, `build-queue.json`, `profiles.json`, `build-rules/`
   and `changes/`, so claude-sync pulled `framework/plan/profiles.json` back. They are off the list.
3. **Installers and hooks:** `install-console.sh`, `axf-deploy.sh`, `axf-task`, the SessionStart builds hook and the
   session check-in's autofixer pass no longer install or start anything of the pipeline.
4. **Host services:** the registry and cut-over tiers list only the services that exist.

## What broke along the way, and what was done

- The hand wipe of `build_items` (before this build) also deleted Plan Studio 2.0's plans, which had lived as rows of
  that table since Nov 29. Recovered from the backup into `/root/axf-archive/plan-tree-fresh-dec-4-20261211.json`
  (100 plans) and `plan-tree-default-20261211.json` (272); the fresh one is restored on the VPS after the merge.
- My mistake: `node framework/cli/project-seed.mjs --help` has no help flag and seeded the test-sandbox project. Undone
  at once: 7 Plan Studio items and the registry entry removed (copies of both files as they were in
  `/root/axf-archive/*.before-undo-20261211`); the project's older hub folder was not touched.
- The lean launcher at first dropped the account switch on a limit and the one build account (worker-accounts
  features, not the pipeline). Both are back; the workers test passes (100).
- Renaming the "Light PR checks" CI job was checked against GitHub first: `main` has no protection and no rulesets.
- The VPS shell sets `AXF_ACCOUNT_SWITCHES=0` and `AXF_CLAUDE_ACCOUNT`; two launcher tests fail under them and pass
  without (CI does not set them).

## Left as it is, on purpose

- History: `_claude/builds/reports/`, `_claude/memory/decisions.md`, dated handoffs and session notes, the rebuild and
  harvest reports, the Claude handoff kit snapshot (`_claude/handoff/`, regenerated by its plugin), `changes/` and
  `sessions/` on the hub. They describe what happened; nothing reads them to run anything.
- The axf-data host token is still named `orchestrator` (`conf/env/orchestrator.env` → `host.env`): every VPS CLI
  uses it, and renaming it would break the live host env.
- `claude-session` books work on `axf.crew@1`, which only the Agent swarm provided: with no crew plugin it shows an
  empty crew and refuses bookings (503), as it was built to.
- `axf-doctor` and `axf-maintenance` crons are not the pipeline and stay installed.

## Went with the gate plugin (not pipeline, flagged for Brett)

The gate plugin ("VPS Configuration") also hosted four screens that are not the pipeline: the axHub approval-rules
editor, the console's veto-pass tab, the axHub timed passes and the Go pass page. They went with it. axHub's own web app
still has its Go pass page and token-control still has its pass view; the approval-rules editor and the passes tab
would need a small plugin of their own if Brett wants them back in the console.

## Tests

Every single-line check of `android.yml`'s cheap, light, engine and console jobs, the console web/Python block, every
plugin `test.py` / `test.mjs` / `test.mts` / `toolbar.test.mjs`, the axf-data tests on a throwaway Postgres, the
deploy tests, the console typecheck and production build, and the server smoke (52 plugins load with no error, 91 MCP
tools, none of the pipeline's) were run locally before the PR. The only local failures were the VPS's own environment
(the `python` alias, `AXF_CLAUDE_ACCOUNT` / `CLAUDE_CONFIG_DIR` / `AXF_ACCOUNT_SWITCHES` set in its shell, untracked
hub-sync files, `framework/node_modules` that CI installs); each passes without it. CI then runs once on the branch.

## Landing and the VPS

PR #1171, CI run 48829271546 green on every job (two earlier runs were red and fixed forward: a plugin-index check and
a wall test still pointing at the pending list, a dry-run drill copying a deleted core). Merged as `b1a6087e5`.

On the VPS (every step and its backup in the log; scripts in `/root/axf-archive/`):
- `/opt/axf` on main; `_claude/builds` there and on the hub hold only reports; the hub's pipeline data is gone.
- Crons: `axf-console` (and `axf-doctor`, `axf-maintenance`, which are not the pipeline) are back; the pipeline crons
  and units, the shipped-features host service and the build slice are deleted; `daemon-reload` done.
- axf-data runs the merged code: every pipeline table and view is dropped; the old store's `builds` namespace is
  exported and deleted (reports kept). Plugin data folders of the removed plugins are archived and deleted.
- Plan Studio shows the recovered fresh-dec-4 plans (100). The Nov 29 tree (190 plans) and the default-profile set
  (272) are kept in `/root/axf-archive/` if Brett wants them imported.
- 10-minute watch: nothing came back.

## Needs Brett

- The console screens that went with the gate plugin (approval rules, veto passes tab, hub passes, Go pass): say if
  you want them back as their own plugin.
- `claude-sync` holds files where the hub and the repo differ (THREADS.md, old build files, a few shared notes and
  rules): the repo copy is the one this removal wants; you pick, one tap each.
- Plan Studio: keep the fresh-dec-4 plans, or import the older sets from the archive.
