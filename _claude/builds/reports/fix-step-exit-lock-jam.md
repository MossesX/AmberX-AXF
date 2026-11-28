# fix-step-exit-lock-jam: step exits no longer jam the pipeline lock

Build `fix-step-exit-lock-jam` (Pipeline 2.0, 5 steps). Report written by step s5, Nov 28 2026.

## Result

- Step exits now hold the dispatcher's lock for one small store write, not for 2+ minutes.
- A busy lock can no longer mark a finished step failed: the exit retries, then spools, and always exits 0.
- The full tick announces itself and step exits stand back for it.
- Tests: 9 pass, 0 fail, 1 todo against all five steps merged locally. In the s5 worktree alone all 10 skip (the
  other steps' code is not there).
- **One open gap, found by the tests:** the cron's tick does not ingest the spool yet. Details under
  [Open gap](#open-gap-the-cron-tick-does-not-ingest-the-spool). It does not bring the jam back, but it should be
  closed before the spool is relied on.

## Cause

1. **Exits held the lock for 2+ minutes.** On the VPS every step exit ran
   `flock -w 900 /run/axf-pipeline.lock node pipeline.mjs exit`. Inside the lock it did everything: the store write,
   then many `data-call.mjs` calls to axf-data and `docker exec` curl calls to the console (alerts, crew messages,
   PR and link updates, shipped manifests), and a full pass.
2. **Exits queued behind each other.** With 6 to 10 exits waiting, each holding the lock 2+ minutes, the ones at the
   back waited longer than 900 s. `flock` then exited 1.
3. **The timeout recorded false failures.** A step whose exit never got recorded was failed as "session gone" by the
   next pass and relaunched, even though it had finished and pushed. `pipeline-autofixer` s10 was redone 5 times this
   way and then gave up.
4. **The tick starved.** The full dispatcher tick waited with `flock -w 120` and kept losing to the queue of exits. It
   has not completed since **12:52 PM ET, Nov 28**, so finished builds never moved to landing.

## What each step changed

| Step | Files | Change |
|---|---|---|
| s1 | `apps/console-web/plugins/build-orchestrator/pipeline.mjs` | Split step exit in two. `exit-record` does one idempotent store write of the step's result and nothing else. `exit-post` does the slow part (build lock release, log line, build-complete, crew message, console update) with no lock; its failures are logged and never change the result. `exit` stays as an alias: record, then post, no lock, and a record that can't be written is spooled. Added the done rule (`exitDecision`, `stepPushed`) and the spool reader (`ingestExitSpool`), called from the `pipeline.mjs tick` command. |
| s2 | `deploy/pipeline-step-exit.sh` (new), `deploy/claude-headless.sh`, `deploy/pipeline-step-exit.test.mjs` (new) | The new step-exit launcher. `claude-headless.sh` calls it instead of `pipeline.mjs exit`. It locks only around `exit-record` (`flock -w 20`, up to 6 tries, jittered backoff), stands back 1-3 s when the tick is waiting, spools on timeout, always exits 0, then starts `exit-post` detached. |
| s3 | `apps/console-web/plugins/build-orchestrator/orchestrator.mjs` | The full tick (`orchestrator.mjs tick`, the cron's command) writes the tick-waiting flag before it waits for the lock, waits 300 s instead of 120 s, drops the flag as soon as it holds the lock and on every exit path, logs one timestamped line with the lock holder's pid on a timeout and exits non-zero, then runs `overrun-check.mjs` outside the lock. |
| s4 | `overrun-check.mjs`, `overrun-check.test.mjs` (new, next to `pipeline.mjs`) | Flags on the build any step the splitter sized at 30 min or less that has run past 45 min with an active log (mtime within 5 min). Once per step. Never fails or kills the step, takes no lock. |
| s5 | `step-exit-lock.test.mjs` (new, next to `pipeline.mjs`), this report | The contract tests below. |

## The lock and spool contract

**Lock: `/run/axf-pipeline.lock`** (`AXF_PIPELINE_LOCK`).

- A step exit holds it only around `node pipeline.mjs exit-record <args>`: one store write.
- `exit-record` is idempotent. A second run exits 0 and writes nothing. It exits 1 only when the result could not be
  written; the launcher then spools.
- `exit-post` never runs under the lock. Its exit code is ignored.
- The launcher waits `flock -w 20`, up to 6 tries (`AXF_EXIT_LOCK_WAIT`, `AXF_EXIT_LOCK_TRIES`). Worst case is about
  two and a half minutes of waiting, then a spool file. Never a non-zero exit.

**Done rule.**

- A session that ends cleanly (exit 0, no limit hit) is `completed`. Anything else is `failed`.
- A result is written once. A late or repeated exit does not overwrite it.
- One correction: a step that was failed in its slot for the same session, whose branch has a pushed commit that main
  lacks, is completed by its late clean exit. Without a pushed commit the failure stands.
- A lock timeout or an `exit-post` error never records a failure and never triggers a relaunch.

**Spool: `/run/axf-pipeline-exits/`** (launcher: `AXF_PIPELINE_EXIT_SPOOL`; pipeline.mjs: `AXF_PIPELINE_EXITS`).

- One file per exit that could not be recorded: `<build>-<step>-<ms>.json`, written whole then renamed.
- Content: `{ build, args: [<the exit-record args>], why, at, ... }`.
- `ingestExitSpool` records each file oldest first, deletes it, and starts its `exit-post` detached. A file whose
  store write fails stays for the next run. A file that can never be used is renamed `.rejected` after two minutes.

**Tick fairness: `/run/axf-pipeline.tick-waiting`** (launcher: `AXF_PIPELINE_TICK_WAITING`; tick: `AXF_TICK_WAITING_FILE`).

- The full tick writes it before waiting for the lock and refreshes it every minute while it waits.
- A step exit that sees the flag under 180 s old sleeps 1-3 s before each lock attempt.
- The tick removes it the moment it holds the lock, and on every way out.

## Test results

Run on the build VPS, node v20.20.2, Nov 28 2026.

### Against all five steps merged (9 pass, 0 fail, 1 todo)

The s1 to s4 branches were merged into a scratch worktree off main (local only, never pushed) and the suite run there
three times, same result each time, about 25 s per run:

`node --test apps/console-web/plugins/build-orchestrator/step-exit-lock.test.mjs`

| # | Test | Result |
|---|---|---|
| | Contract paths line up across the launcher, pipeline.mjs and the tick (lock, spool, flag defaults) | pass |
| 1 | 10 concurrent step exits all record within 60 s, 10 results in the store, none failed | pass: all 10 recorded in 2.2 to 3.2 s across the three runs, nothing spooled |
| 2 | Lock held longer than every retry: exit 0, one spooled result, step not failed; ingest then records it and deletes the file | pass |
| 3 | A clean exit counts as done even when exit-post fails (exit-post replaced by one that always dies) | pass |
| 3b | The real `exit-post` exits 0 and leaves the result alone with the console unreachable and its log folder unwritable | pass |
| 3c | Done rule: failed-in-slot step with a pushed commit is completed by its late clean exit; without a push it stays failed; exit 1 is still failed | pass |
| 4 | With the tick-waiting flag present, the tick gets the lock before 5 queued exits; a stale flag holds nobody back | pass: exits stood back 1.3 to 1.6 s |
| 4b | The real `orchestrator.mjs tick` raises the flag while it waits, exits non-zero on a lock timeout, and drops the flag | pass |
| 5 | `exit-record` run twice writes one result (also: two at the same moment, and a late exit 1) | pass |
| | The tick the cron runs ingests the spooled exits | **todo, assertion fails** (see below) |

Tests 1, 2, 3 and 4 drive the real `deploy/pipeline-step-exit.sh` and the real `pipeline.mjs` on a scratch store, lock
and spool. Test 4 uses a stand-in for the tick's lock wait (flag up, `flock -w 300`, flag down inside the lock): a
real full tick on a scratch store would launch and sweep things. Test 4b covers the real tick's flag handling.

The other steps' own suites were run in the same merged tree: `deploy/pipeline-step-exit.test.mjs` and
`overrun-check.test.mjs`, 11 tests, 11 pass.

### In the s5 worktree as committed (10 skipped)

This worktree is cut from main and has none of the other steps' code, so every test skips and names what is missing:

- 8 tests: "pipeline.mjs has no `exit-record` command here (step s1 of fix-step-exit-lock-jam is not in this tree)",
  most also naming `deploy/pipeline-step-exit.sh` (s2) or the spool ingest (s1).
- 1 test (4b): "orchestrator.mjs tick has no tick-waiting flag here (step s3 ...)".
- 1 test (the todo): "pipeline.mjs has no spool ingest (ingestExitSpool) here (step s1 ...)".

Result: 0 pass, 0 fail, 10 skipped. The skips lift on their own once the lander merges the steps.

## Open gap: the cron tick does not ingest the spool

- The cron runs `orchestrator.mjs tick`. That calls the `tick()` function in pipeline.mjs in-process.
- s1 put `ingestExitSpool()` in the `pipeline.mjs tick` command only, not in `tick()`. So the cron never reads
  `/run/axf-pipeline-exits/`.
- What still works: the pass's own sweep (`sweepEnded` in pipeline2.mjs) reads the session-end event once the session
  is gone and completes a cleanly ended step. So a spooled exit is normally still recorded as completed, and the jam
  is still fixed.
- What does not: spool files are never deleted and pile up; the spooled exit's `exit-post` is never started by the
  tick; and a step the sweep failed because its session-end event was missing is never corrected by its spooled exit.
- Fix (small, one line in either file): call `ingestExitSpool()` at the start of `tick()` in pipeline.mjs, or in
  `orchestrator.mjs tick` before `pl.tick()`. Then remove the `todo` from the last test in
  `step-exit-lock.test.mjs`; it passes as soon as either file makes the call.
- Not fixed here: s5 creates new files only, and both files belong to other steps of this build.

Smaller note: the spool path override has two names (`AXF_PIPELINE_EXIT_SPOOL` in the launcher and
`claude-headless.sh`, `AXF_PIPELINE_EXITS` in pipeline.mjs). The defaults agree (`/run/axf-pipeline-exits`), so
production is unaffected; anyone overriding one must set both.

## Post-merge VPS checks

Run these on the VPS after the build lands and deploys.

1. **A tick completes.**
   - `orchestrator-tick.json` in the pipeline folder (`$AXF_PIPELINE_DIR`, else `/projects/amberx-axf/_data/pipeline`,
     else `~/.axf/pipeline`): `at` is within the last 2 minutes and keeps moving. The last completed tick before the
     fix was 12:52 PM ET Nov 28.
   - `/run/axf-pipeline.tick-waiting` is absent between ticks.
   - No "lock ... not acquired within 300 s" line in the tick's log.
2. **Finished builds move to landing.** Builds whose steps are all completed leave Building for build-complete and
   the lander picks them up: `node apps/console-web/plugins/build-orchestrator/pipeline.mjs status`. The backlog from
   the afternoon of Nov 28 should drain within a few ticks.
3. **pipeline-autofixer s10 is not relaunched.** `node apps/console-web/plugins/build-orchestrator/pipeline.mjs show pipeline-autofixer`:
   s10 holds its result, its attempt count stops rising, and no new `axf-pipeline-autofixer--s10` tmux session
   appears. If it is still marked failed with its commit pushed, that is the false failure from before the fix:
   retry it once by hand.
4. **Exits are short.** In `/var/log/axf-pipeline.log`, step exits log "recorded (try 1)" within seconds. "lock busy
   after 20s" should be rare and "spooled for the tick" rarer.
5. **Watch the spool.** `ls /run/axf-pipeline-exits/` should stay empty. Until the open gap above is closed, any file
   there is not ingested by the cron: run `node apps/console-web/plugins/build-orchestrator/pipeline.mjs tick` once by
   hand to ingest it.
6. **No step exit still uses the old path.** `pgrep -af 'flock -w 900'` returns nothing once sessions started before
   the deploy have ended.
