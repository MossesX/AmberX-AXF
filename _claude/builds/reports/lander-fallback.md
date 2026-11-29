# Lander fallback: combine step branches and land through a fresh PR

Build `lander-fallback` (Pipeline 2.0, 8 steps). Report written by step s8, Nov 29 2026.

Brett, Nov 28 2026: "make the landing fallback a permanent part of the pipeline's lander, not just the autofixer."

## What it does

When every step of a build is done and the regular lander path still has not landed it, the lander lands it another
way, by itself:

1. **Combine.** `land/<build>` is cut from the current `origin/main` in a worktree of its own, and every step branch
   `claude/<build>--sN` is merged into it in step order, each with its own merge commit.
2. **Conflict.** A merge that stops on conflicts is handed to a fix session in that worktree. The combine holds the
   session to its word (no unmerged file left, the merge commit really holds the step) before it goes on. A conflict
   nobody resolved is aborted and the run stops there: nothing is pushed.
3. **Fresh PR.** The branch is pushed (`--force-with-lease`, the branch is the fallback's own), a PR is opened against
   main (an open one is reused), CI runs **once**, and the PR is merged pinned to the tested head. A red run is never
   re-run. When the CI skip gate (ci-skip@1) lets the head through, nothing runs and the PR merges without CI; the main
   hold (main-hold@1) then starts with the merge and the skip record is closed. The gate is asked, never decided here.
4. **Landed.** The build is marked `landed` through the lander's own seam to the builds store, with the same merge
   evidence the regular path writes (done-means-merged@1), every step moved to `in-pr` on that PR. A landed build no
   longer holds the active place.
5. **Logged.** Every stage outcome is recorded on the build and in the pipeline log, and shown on the build.

Waiting is not failing: a held main, and a CI skip a person has not answered yet, stop the run without a failed
attempt; the next call goes on with the branch already combined.

## When it triggers

Only after the regular path has failed. `shouldFallback({ build, failedTries, landerPr, lastError, now })` answers
`{ fallback, reason }` and is true only when all of this holds:

- every step of the build is done (`completed`, `in-pr`, `done`, `landed` or `merged`), and the build is not landed,
  deleted or archived;
- the regular path has failed at least **N = 3** times (`LANDER_FALLBACK_AFTER`); the count is the landing run's own
  (`landing.attempt`), and a tick that leaves the picked build sitting at `build-complete` counts as a failed try;
- one of the three reasons is there:

| Reason | Meaning | How it is read |
| --- | --- | --- |
| `empty-lander-pr` | the lander PR holds only the empty "started" commit | the PR's `changedFiles` is 0, or its commits are all "started" commits |
| `main-gate-refused` | the main gate refused a direct push | the regular path's last error (GH006, protected branch, pre-receive declined, "main gate") |
| `stuck-finished` | the build is finished and never moved to landing | at `build-complete` for more than 15 minutes |

When false, `reason` says why not: `not-a-build`, `already-landed`, `steps-not-done`, `regular-path-still-trying`,
`no-fallback-reason`.

In the lander's tick (`run.mjs`) the regular path always goes first. The fallback is asked before a build is worked
on, and again right after a try of it failed. One fallback run a tick; a build the fallback took is left alone by the
regular path in that tick. Builds that share one PR (merge together) never fall back on their own. A fallback that
throws is logged and the tick goes on.

## Module map and contracts

| Step | File | What it holds |
| --- | --- | --- |
| s1 | `deploy/lander/lander-fallback-combine.mjs` | `combineStepBranches`, `removeCombineWorktree`, `listStepBranches` |
| s2 | `deploy/lander/lander-fallback-conflict.mjs` | `resolveConflict` (the fix session). **Not on any branch yet, see "Left open".** |
| s3 | `deploy/lander/lander-fallback-pr.mjs` | `landViaFreshPr` |
| s4 | `deploy/lander/lander-fallback-log.mjs` | `recordAttempt`, `listAttempts`, `readFallback` |
| s5 | `deploy/lander/lander-fallback.mjs` | `shouldFallback`, `runLanderFallback`, `markLandedInStore`, the settings |
| s6 | `deploy/lander/run.mjs` | the tick asks `shouldFallback` and calls `runLanderFallback` |
| s7 | `apps/console-web/plugins/builds-page/web/fallback-core.mjs`, `ui.tsx` | the "Landing fallback" section and the row badge |
| s8 | `apps/console-web/server/builds/lander-fallback.e2e.test.js`, this report | the end-to-end test |

Each module has its own test beside the lander's (`deploy/lander/test/lander-fallback*.test.mjs`, `run.test.mjs`) or
the plugin's (`builds-page/fallback.test.mjs`).

Contracts, as the modules state them:

- `runLanderFallback({ build, reason, deps })` → `{ ok, landed, attempt, branch, prNumber?, prUrl?, error?, busy?,
  capped?, waiting? }`. Never throws. `waiting` is `main-held` or `ci-skip-ask`. Every part can be handed in through
  `deps`; whatever is left out is the sibling module, imported when first needed.
- `deps.combineStepBranches({ buildId, repoDir, stepBranches, onConflict })` → `{ ok, branch, worktree, merged,
  skipped, conflicts: [{ stepBranch, files, resolved, sessionId }], error? }`.
- `deps.resolveConflict({ buildId, worktree, branch, stepBranch, files })` → `{ resolved, sessionId?, error? }`.
  Resolved means the files are fixed in the worktree, staged or already committed.
- `deps.landViaFreshPr({ buildId, branch, worktree, title, build, … })` → `{ ok, prNumber, prUrl, ci: 'passed' |
  'skipped' | 'failed' | '', merged, head, mergeSha, ciSkip, holdStarted, actions, error? }`. Never throws.
- `deps.recordAttempt(buildId, attempt, options)` → `{ ok, attempt, landerFallback, logged, why? }`;
  `deps.listAttempts(buildId, options)` → `[attempt]`. Neither throws.
- `deps.markLanded({ buildId, build, pr, at })` → `{ ok, error? }`. The default is `markLandedInStore`: the merge is
  written first, then `landed`, so a refused `landed` can be tried again without merging twice. A PR the fallback
  already merged with the build still unlanded only owes the mark on the next run.

## How attempts are logged and shown

Every stage outcome of a run is one attempt:

```
{ n, at, reason, stage, ok, branch, prNumber?, prUrl?, ci?, conflicts?, error? }
stage: combine | conflict | push | pr | ci | merge | landed
```

- **On the build:** `landerFallback: { attempts, lastAt, landed }` on the build's own record in the builds store,
  written through the store's build update (one lock, journalled). The latest 50 are kept; `n` keeps counting.
  `landed` turns true with the first `{ stage: 'landed', ok: true }` and stays true. No schema change: builds@1 does
  not name the field and the store keeps it.
- **In the pipeline log:** one line per attempt in `<pipeline dir>/log.jsonl`, event `lander-fallback`. The log is a
  courtesy: a line that cannot be written does not fail the record.
- **On the Builds page:** a "Landing fallback" section on the build detail (hidden when there are no attempts),
  newest attempt first, with reason, stage, result, PR, CI and conflict files, and a badge on the build row:
  "landed by fallback" once an attempt landed it, "fallback failed" when the latest attempt failed.
- **In the tick:** the lander's tick result carries `fallback: { build, reason, ok, landed, waiting, capped, busy,
  prNumber, error }`, its actions say what happened, and a landing is said in the crew chat.

A landed run reads `combine, push, pr, ci, merge, landed` (with `conflict` first when a fix session resolved one). A
run stops at its first failed stage, so one failed record is one failed run.

## Settings

| Setting | Default | Where |
| --- | --- | --- |
| `LANDER_FALLBACK_AFTER` (env; also `AXF_LANDER_FALLBACK_AFTER`) | 3 | failed tries of the regular path before the fallback may start; a whole number from 1, anything else is the default |
| `MAX_FALLBACK_ATTEMPTS` (constant) | 3 | failed fallback runs a build gets; after that a run answers `capped`, does nothing, and the regular path goes on. It needs a hand |
| `STUCK_FINISHED_MIN` (constant) | 15 | minutes at `build-complete` before `stuck-finished` |
| `AXF_LANDER_FALLBACK=off` (env) | on | switches the fallback off in the lander's tick |
| `MAX_ATTEMPTS` (constant, the log) | 50 | attempts kept on the build |

## Test results, as run

Run on the VPS, Nov 29 2026, Node v20.20.2 (CI runs Node 22). The lander suite is run as CI runs it
(`node --test deploy/lander/test/*.test.mjs`).

**This worktree (`claude/lander-fallback--s8`, main plus the two files of this step):**

| Suite | Tests | Pass | Fail | Skipped |
| --- | --- | --- | --- | --- |
| `deploy/lander/test/*.test.mjs` (existing) | 122 | 122 | 0 | 0 |
| `apps/console-web/plugins/builds-page/*.test.mjs` (existing) | 1 | 1 | 0 | 0 |
| `lander-fallback.e2e.test.js` (new) | 8 | 0 | 0 | 8 |

The e2e suite skips here as designed, with the message "lander fallback e2e skipped: lander-fallback,
lander-fallback-combine, lander-fallback-pr, lander-fallback-log not in this worktree (the sibling steps of the
lander-fallback build land in the same PR)".

**Scratch checkout (main plus the files of s1 `8151f173d`, s3 `04178dea0`, s4 `5fb553679`, s5 `30c465bd1`,
s6 `b877bb491`, s7 `fc1cb8c5b` and this step; thrown away after the run, nothing of it is committed):**

| Suite | Tests | Pass | Fail | Skipped |
| --- | --- | --- | --- | --- |
| `deploy/lander/test/*.test.mjs` | 181 | 181 | 0 | 0 |
| of which `lander-fallback.test.mjs` | 16 | 16 | 0 | 0 |
| of which `lander-fallback-combine.test.mjs` | 9 | 9 | 0 | 0 |
| of which `lander-fallback-pr.test.mjs` | 13 | 13 | 0 | 0 |
| of which `lander-fallback-log.test.mjs` | 15 | 15 | 0 | 0 |
| of which `run.test.mjs` (with the s6 wiring) | 20 | 20 | 0 | 0 |
| `apps/console-web/plugins/builds-page/*.test.mjs` | 9 | 9 | 0 | 0 |
| `lander-fallback.e2e.test.js` (new) | 8 | 8 | 0 | 0 |

The scratch checkout took each sibling's own files, not a merge of the branches, so it does not prove the step
branches merge cleanly with each other.

### What the end-to-end test covers

`apps/console-web/server/builds/lander-fallback.e2e.test.js` drives `shouldFallback` and
`runLanderFallback({ build, reason, deps })`. Real: git (a bare `origin` whose main refuses a direct push through a
pre-receive hook, a working clone, two or three `claude/b1--sN` branches) and the combine, fresh-PR and attempt-log
modules. Stubbed: GitHub and CI, the CI skip gate, the main hold, the fix session, the builds store (in memory).

1. The regular path fails 3 times (three real refused pushes to main), the fallback stays off before the third, each
   of the three reasons starts it after, `LANDER_FALLBACK_AFTER=5` holds it back; then it lands: files on main, one
   PR, CI started once, build `landed` with the merge evidence, steps `in-pr`, six attempts on the build and six lines
   in the pipeline log, and the active place is free (`holdsActive` false, no active build, nothing in the lander's line).
2. Two steps conflict on one file; the stubbed fix session resolves it in the combine worktree; the build lands with
   the resolved file on main and the conflict files on the attempt.
3. A conflict the fix session cannot resolve: one failed `conflict` attempt, nothing pushed, main untouched.
4. CI fails: the build stays at `build-complete` and keeps the active place, the PR stays open and unmerged, the
   failed `ci` attempt is on the build and in the pipeline log; three failed runs reach the cap, the fourth does
   nothing; CI was started once across all of them and the PR was reused.
5. CI skipped when the gate lets the head through: no CI run, merged, main hold started, skip record closed,
   attempts say `skipped`.
6. A CI skip nobody answered: the run waits with no failed attempt and nothing merged; after approval the next call
   lands through the same branch and PR without combining or running CI again.
7. A held main: nothing is combined, no attempt recorded.
8. The Builds page core reads the record the fallback wrote: "fallback failed" after the red run, "landed by
   fallback" after the next run lands.

## Skipped and left open

- **s2, the conflict fix session, is not there.** `claude/lander-fallback--s2` has no commit and is not on origin, so
  `deploy/lander/lander-fallback-conflict.mjs` does not exist on any branch. Without it the fallback still works for
  builds whose steps merge cleanly; a conflict ends the run with a failed `conflict` attempt ("no fix session was
  started") and after three of those the build needs a hand. The end-to-end test stubs the fix session, so it does not
  cover the real one. The module has to land before point 2 of the build ("on a conflict, start a fix session") is true
  in production.
- **The e2e test is in no CI job.** CI runs `deploy/lander/test/*.test.mjs`; nothing runs
  `apps/console-web/server/builds/`. This step may touch two files only, so the workflow was not changed. Until a job
  runs it, it runs by hand: `node --test apps/console-web/server/builds/lander-fallback.e2e.test.js`. Moving it to
  `deploy/lander/test/lander-fallback.e2e.test.mjs` would put it in CI with no workflow change.
- **Where the test looks for the modules.** The step brief names `./lander-fallback` beside the test; the sibling
  steps put the modules in `deploy/lander/`. The test looks beside itself first and then in `deploy/lander`, so it
  runs either way.
- **Not tested end to end:** the lander's tick calling the fallback against real git (s6's `run.test.mjs` covers the
  wiring with the fallback stubbed), the real builds store behind the attempt log and the landed write (in-memory
  store here; s4 and s5 test their seams), real GitHub and Actions, and the React section on the Builds page (the
  pure core is tested, no browser run).
- **Run on Node 20 only.** Node 20 does not expand a quoted glob in `node --test`; the suites above were run with the
  shell expanding it. CI uses Node 22.
- **A capped build has no banner.** After three failed fallback runs the build stops with "needs a hand" in the tick's
  actions and "fallback failed" on its row; no systems check banner item is raised for it by this build.
- **One run at a time per build is per process.** The in-flight and waiting sets live in the lander's process; a
  restart forgets a waiting run, and the next call combines again (the PR stage keeps a branch on origin that already
  holds the same tree, so its CI run and skip decision still count).
