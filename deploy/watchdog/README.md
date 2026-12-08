# Pipeline 2.0 watchdog (pipeline-watchdog@2)

Three layers keep the pipeline moving with no human (Brett, Nov 18–19 2026: "absolutely no human intervention, ever").

This is the one watchdog for Pipeline 2.0 builds. It has no status rules of its own: the flows, who holds the active
place (`holdsActive`), the attempt ceiling, the step cap and every status change (`transition`) come from the contract,
`framework/core/pipeline-status.mjs`. The older watchdogs in the build orchestrator plugin (the builds@1 recovery
watchdog and the stale-row cleaner) skip Pipeline 2.0 builds.

| Layer | What | Schedule | File |
|---|---|---|---|
| 1 | The orchestrator tick does the normal work | cron `axf-orchestrator-tick`, every minute | the build orchestrator's `orchestrator.mjs tick` |
| 2 | Finds stuck work and fixes it | cron `axf-watchdog-l2`, every minute | `layer2.mjs run` (decisions: `core.mjs`) |
| 3 | Keeps layers 1 and 2 alive; alerts only when it can't heal | systemd `axf-watchdog-l3.timer`, every 2 min | `layer3.mjs run` |
| – | Store audits: `builds-store.mjs verify`, `model-gate.mjs audit`, `build-origin.mjs missing` | cron `axf-watchdog-audits`, :17 and :47 | `audits.mjs run` |

`cron.mjs install` writes every schedule (called by `deploy/install-console.sh` and the orchestrator plugin's installer)
and removes the retired `axf-pipeline`, `axf-auto-land` and `axf-watchdog` crons, so a deploy never brings them back.

`cron.mjs install` also turns the recovery watchdog's pass back on when its switches are off (the watchdog itself and
its session watch): its cron fired every minute from Nov 30 to Dec 5 2026 with every watch off or removed, so no pass
ran. `cron.mjs recovery` says whether the pass is on (exit 1 when it is off).

## Layer 2: what it fixes

| Found | Fix |
|---|---|
| A build or step status past its time budget (`BUILD_BUDGET_MIN`, `STEP_BUDGET_MIN`) | Re-run the transition (the tick with `--build <id>`), up to `nudges` times, then mark it `failed` |
| A `building` step whose tmux session is gone after a clean exit (exit 0 in its session-end event; its exit call was lost) | `completed`, on the attempt it ran on; its build lock is released |
| A `building` step whose tmux session is gone | `failed` at `building`, its build lock released, then relaunched through `ready` as attempt N+1 |
| A `building` step whose log shows a usage limit or no credit, its session gone or silent, and the launcher did not switch it (account-switch@1) | The launcher's switch, made here (`account-switch.mjs switchJob`, by `watchdog`): the next account with the SAME model, the switch record written, session killed, `failed` as "<account> hit its usage limit" pinned to the new account, relaunched without using an attempt. No account with the model: the step waits (its waiting record). No switch possible: the old path (account marked out, attempt N+1). The Pipeline Autofixer's session is never touched |
| A step waiting for an account (account-switch@1) | Left alone. The retry pass (every pass) resumes every waiting job whose retry time passed once an account with its model is free: the record says resumed on <account>; a build step goes back out pinned to it |
| A `building` step past twice its estimate (the 15 minute cap when it has none) with a silent log | Session killed, `failed`, relaunched |
| A `failed` build or step under `maxAttempts` | Retried forward: back into the status it failed in (`failedFrom`), attempt N+1 |
| An Opus step that used up its attempts in its slot | Raised to Fable once, as a reset: a fresh attempt count, the reason in its log |
| Attempts used up (the lander's builds too) | Stays `failed`, ONE alert to Brett. Only a reset moves it on: `orchestrator.mjs retry <build>` |
| A build not marked landed whose every step branch is already in `origin/main` (the squash merge of its PR, a merge the lander resolved, a deleted branch by its noted commits) | `landed`, with the merging PR and the merge commit: the rule "keep landed", `framework/cli/watchdog-keep-landed.mjs` (`scan` shows its verdicts). The store's guards still judge the write; a refusal is logged, never forced |
| The lander saying the same line for a build 5 passes in a row with no change of head, PR or status (90 passes for a line that says work is under way: CI is running, a fix session works) | A stall (lander-stall@1, `lander-stall.mjs`; its `scan` shows what it sees): the row `lander/stalls/<build>.json` is written through the data store, one lander pass is run for the build (`run.mjs tick --only`), ONE alert goes to the phone (`watchdog.lander-stall`) and a note onto the build. The row follows the stall and is cleared when the lander moves on; a row cleared by hand re-arms the rule |

| A build the pipeline summary shows that pipeline_build can't open by its ID or archive can't find (its own lookup, `pipeline.mjs show`, as a dry run: nothing is archived), or a summary activeCount that differs from the Active tab (read twice) | A finding (build-reach@1, `watches/build-reach.mjs`, every `buildReachEveryMin` = 10 min; `scan` shows it, `check` exits 1 on one): one row per finding in `console/watchdog/build-reach/<id>.json` (table `watchdog_build_reach`) through data-store@1, ONE alert to the phone (`watchdog.build-reach`) when it opens, the systems check item `build-reach` while it is open. It clears when a pass finds the row reachable or the build gone from the summary, and alerts again if it returns. An unreadable store stops nothing: the checks still land in the action log and one alert says so per outage. Found Dec 8 2026: B-3522, a row tagged profile 'all', showed as active for four days and nothing could open or archive it |

Waiting is not stuck: a `split` build has no time budget at all while any build holds the active place, and a build
that failed while active still holds it (the contract's `holdsActive`; Nov 21 2026: four builds were failed and given up
on while they only waited behind a failed build). A `ready` step waits for a slot unless its build is the active one.
Two kinds of build are left alone on purpose: a hand build (`hand` on the record) until it reaches `build-complete`
(its session is started, and started again, by hand), and a build stopped at a budget cap (`budgetStop`) until the cap
allows it again.
`maxAttempts` may be lowered in the settings, never raised above the contract's ceiling (5).

Every action is a note on the build (`by: watchdog`) and a line in `<pipeline dir>/watchdog2/actions.jsonl`.

## Layer 3: what it heals

The cron daemon (restart), the schedules (reinstall), a stale layer-2 heartbeat (kill a hung pass, run one), a stale
orchestrator tick (kill a hung tick, run one). After three failed heals in a row: one alert with the exact steps,
re-sent at most every 6 hours. Layer 2 restarts the layer-3 timer when its heartbeat is over 10 minutes old.

## Audits

One at a time, `nice -n 19` + `ionice -c3`, skipped while an agent-slots heavy step runs or the load is over 0.7 per
core, and only from the main checkout (never a build worktree). The build rules that used to run them before every
dispatch (`one-builds-store`, `model-upgrade-approval`, `fable-auto-upgrade`, `build-origin-verbatim`) now name a
`watchdog:<audit>` checker; `audits.mjs handoff` makes that edit on the live rules store.

## Commands

```
node deploy/watchdog/layer2.mjs scan | run | status | settings | set key=value…
node deploy/watchdog/layer3.mjs check | run
node deploy/watchdog/audits.mjs run [--force] | status | handoff
node deploy/watchdog/cron.mjs install [--dir /opt/axf] | status | recovery | print | remove
node deploy/watchdog/lander-stall.mjs scan [--json]
node deploy/watchdog/watches/build-reach.mjs scan | check [--batch n] [--json]   (every row: 7+ min with ~100 open builds)
node --test deploy/watchdog/*.test.mjs
```
