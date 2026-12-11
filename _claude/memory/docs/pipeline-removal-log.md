# Pipeline removal log

Brett's memory-file rule: a line before every change (time UTC, what, why), the result after it. Re-read every 20 minutes and before every commit.

## NEEDS BRETT
(nothing yet)

## Goals (from the brief)
1. Delete the build store from the repo (keep `_claude/builds/reports/` only).
2. Delete the pipeline (orchestrator plugin, merge queue, gate, agent swarm/job, lander, watchdog, expected-state, build-limit, autofixer, host-services workers, units, crons, Postgres build tables, CI checks/specs).
3. Nothing can reinstall it (install scripts, headless launcher, host-services, hooks).
4. Console still builds, starts and loads.
5. Rules: drop every line that only exists for the pipeline. No new rules.
6. CI green; one PR; merge; VPS cleanup; 10-minute watch.

## Log
- 2026-12-11T14:28:41Z start: branch claude/pipeline-removal at 68d64616b. Untracked hub-sync output (sessions/, changes/, _claude/builds tmp files) is not mine and will not be committed.
- 2026-12-11T14:29:36Z uninstall --all --no-backup for pipeline plugins: build-orchestrator build-profiles builds-page merge-queue-view gate agent-slots agent-swarm pipeline-autofixer watchdog-status fixer-watch crew-live codebase-changes shipped-features status-styles (+ delete plugins/watchdog rules folder). Why: goal 2.
- 2026-12-11T14:30:24Z result: 14 plugins uninstalled (uninstall --all stripped marked lines in ~70 files, reviewed later). Next: delete pipeline CLIs/cores/specs/deploy dirs. Why: goals 1-3.
- 2026-12-11T14:30:39Z git rm pipeline CLIs (44) + cores (36); now deploy dirs lander watchdog expected-state build-limit install-build-limit.sh pipeline-autofixer pipeline-status pipeline-step-exit* gate-drill build-id claude-loop axf-batch cron systemd(lander) verify/build-reach-live, host-services workers/services for pipeline. Why: goals 2-3.
- 2026-12-11T14:31:15Z re-read log; on track (goals 1-3 in progress). Commit 1: plugins + CLIs + cores + deploy dirs removed.
- 2026-12-11T14:31:23Z git rm _claude/builds/* except reports/, framework/plan pipeline cores+exports (build-queue*, builds-*, pending*, feature-matrix*, profiles.json) + console src/axf/plan copies. Why: goal 1.
- 2026-12-11T14:31:43Z git rm pipeline specs (BUILD-ID BUILD-PARALLEL BUILD-RULES BUILDS CI-SKIP DONE-MEANS-MERGED EXPECTED-STATE FIXER-RUN GATE LANDING-LINE LIVE-DEMO MAIN-HOLD MODEL-TRIAGE PIPELINE-2 PIPELINE-AUTOFIX WATCHDOG-RULES AUTO-LANDER) and their check-*.mjs. Why: goal 2.
- 2026-12-11T14:32:16Z git rm pipeline fixtures + schemas, job-type@1 (asset type, engine, assets, fixture), swarm-chat/vibe engines; keep swarm-rules (agent avatars/cards use it) and deploy-log/headless-context (used by installers/launcher). Edit build-engine.mjs schema writer. Why: goal 2.
- 2026-12-11T14:35:58Z rewrote deploy/claude-headless.sh as a lean launcher (1082 → ~230 lines: no slots, build limit, model/dispatch gates, store hooks, expected-state, re-pull, hand builds); removed its pipeline tests (deploy/test), headless-brief, headless-context; claude-workers no longer reads the store; android.yml: dropped 70+ pipeline CI steps. Why: goals 2-3, 6.
- 2026-12-11T14:36:21Z git rm framework/cli/ui-predict.mjs + check (predicted looks for a launched build: pipeline), BuildOrigin/PriorityTag react components. Why: goal 2.
- 2026-12-11T14:39:54Z FOUND: the hand wipe of build_items (13:47-14:18) also deleted Plan Studio 2.0's plans: since the Nov 29 cut-over the plan tree lived as rows of that table (250 plan rows; profiles default + fresh-dec-4). The hub's plan-studio-2/tree.json is the stale Nov 29 file. Rebuilt both trees from /root/axf-archive/builds-tables-20261211.sql.gz (script /tmp/planrec/rec.py, joinTree logic): /root/axf-archive/plan-tree-fresh-dec-4-20261211.json (100 plans, 354 items) and plan-tree-default-20261211.json (272 plans, 1332 items). Plan Studio now reads tree.json only (no table): after merge put fresh-dec-4 in place as tree.json (old file kept). Why: plans are not the pipeline; Brett keeps them.
- 2026-12-11T14:42:42Z re-read log; on track. Done since: store files gone from _claude/builds (reports kept), framework/plan pipeline cores gone, persist.mjs without build profiles, projects keep their own active pick, check-model-policy/projects trimmed, Plan Studio 2.0 is a plain tree again (no send to orchestrator, no live builds, no shipped manifests; its test passes). Commit 2.
- 2026-12-11T14:43:13Z console: removing views BuildManager (Build queue) + Pending, buildOrigin.tsx; TokenDialog moves into dialogs.tsx; Home card builds.summary goes. Why: goal 4.
- 2026-12-11T14:55:07Z re-read log; on track. Done since last commit: console views Build queue/Pending gone, src/axf/plan gone, console typechecks; server routes (pending, build-queue, profiles, build-origin, build-id, builds events, pipeline status) + MCP pipeline tools gone; control@1 planner.builds gone (fixtures regenerated, check-control 410 ok); maintenance profile clean-up gone (71 ok); claude-settings builds/pipeline/verification/headless groups gone (93+43 ok); notify-control build types gone (128 ok); alerts pending source gone. Commit 3.
- 2026-12-11T14:58:12Z re-read log; on track. Since commit 3: pipeline shot/e2e scripts gone, Activity holds + builds_store read gone (136 ok), claude-session start bundle has no builds (119 ok, stand-in crew in its test since the crew lived in the deleted Agent swarm), systems check loses fix-merge / lander-stall / build-reach items (227 ok), nightly deploy no longer posts to the crew chat. Left on purpose: systems-check claudefix (off by default; it now answers 'orchestrator is off'). Commit 4.
- 2026-12-11T15:08:10Z re-read log; on track. axf-data: pipeline tables out of the registry (builds, build_steps, build_notes, build_items, build_ids, agent_slots, ci_skips, main_hold, lander_stalls, watchdog_build_reach, autofix_*, fixer_run_events, build_rules, rule_decisions*, ledger_* mirror) and views build_journal/build_store/build_store_profiles; RETIRE_SQL drops them on connect (TABLES_VERSION 5); MCP build tools gone; tests rewritten on settings rows: test_store ok, test_pg ok on a scratch postgres:16, test_history_small ok. settings-sources registry reduced to accounts.onOff + host-services/hubsync scopes; checks 65/65 + py 5. Commit 5.
