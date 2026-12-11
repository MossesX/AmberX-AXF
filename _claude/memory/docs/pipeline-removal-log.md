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
