# Pipeline v1 drills: final report (Dec 18 2026)

Build `p-94d3f100`, branch `claude/pv1-p-94d3f100`. Every way a build can go wrong was run through Pipeline v1 in a
new test lane. Each failure found was fixed and now has a check. The full write-up of each drill is in
`apps/console-web/plugins/build-studio/PIPELINE.md` §5 (the test lane) and §6 (what the drills found).

## In one line

Pipeline v1 now has a test lane with its own log, and it survives crashes, hangs, red CI, watered-down tests,
merge conflicts, Claude usage limits, GitHub trouble, heavy load, same-file clashes, recalls and bad input without
spinning or leaving anything behind. Tests: Pipeline v1 436 checks and Build Studio 593 checks, all passing.

## Every drill, pass or fail

| # | Drill | What broke | Fixed by | Check |
|---|-------|------------|----------|-------|
| 1 | Test lane + test log | No test lane on main; in the old hand build a built test build kept its slot | `lanes.test` in contract.json (own queue, pause, cap 1, fix cap 3); over at `built`; table `build_studio_test_log` | pv1 6l |
| 2 | Happy path to main | A test build could not land | `land: true` → `testLand`, lands like a live build | pv1 6m |
| 3 | Parallel steps share a file | Nothing broken | n/a | bs, 2000 random plans |
| 4 | Step edits a file outside its list | Guard worked; which file broke it was not recorded | Test log names it; step fails, build fails, no PR | pv1 6n |
| 5 | Run crashes halfway | Result lost the reason | Launcher's end note kept; try 2 (Fable) reruns in the same worktree with the log tail | pv1 6o |
| 6 | Run hangs silently | Waited for the 'quiet' alert, never stopped | `jam.HANG_S` (15 min) stops that run's tmux session, exit 124, crash ladder | pv1 hang cases |
| 7 | Red CI on a planted bug | Nothing broken | n/a | pv1 6p |
| 8 | Red CI that can't be fixed | Failure named nothing left; no alert | Past fix cap 3: failed with every fix PR named, slot freed, one alert | pv1 6q |
| 9 | Fix waters down a test | Nothing read the fix before push | `fixer.weakened` refuses deleted/skipped tests, fewer asserts, raised baselines, CI ignore | pv1 test guard drill |
| 10 | Merge conflict with main | Landing held the line for good | landing → fix-pr `conflict`; conflict fix with main merged in; no force-push or rebase | pv1 6r |
| 11 | Claude account at its limit | Limit counted as a crash and burnt tries; the limit detector also read the model's own words "usage limit reached" as a real limit | No try used, account benched until reset, one alert per account; `cliLines` drops a result that repeats the model's message | pv1 6l-2, check-account-switch (2 new fixtures) |
| 12 | GitHub trouble | Bare RuntimeError, build stuck with no reason; lost PR not found; CI dispatched once | `github` = refused/net/auth/rate/gh/ci-none, retries where it stopped, finds existing PR, redispatch CI at most twice | pv1 6s |
| 13 | Pause mid-build, queue full | Nothing broken | n/a | pv1 6t |
| 14 | Emergency with every slot full | It waited | 1 emergency slot (`pipelineControl.emergency`) | pv1 6z, bs emergency cases |
| 15 | Heavy VPS load | Nothing slowed builds; slow runs would have been killed as hung | `throttle.py` renices every run to 10 under load and back; hang stop paused meanwhile | pv1 throttle cases |
| 16 | Two builds, same files | Raced to main | Clashing build held (`pipelineControl.sameFiles`); start report refused (409) | bs `run_same_files`, pv1 5b |
| 17 | Recall a running build | Recall worked only before start | `POST recall` asks `stop`; pipeline stops runs, closes PRs, deletes branches/worktrees/briefs, then reports back | bs recall/stop, pv1 stop drill |
| 18 | Bad input | Missing brief / Sonnet / Haiku stuck the line; empty plan sat in the pipeline | Refused before start (no try used), build failed with the reason; empty plan failed from the queue | pv1 6y |

## Tests run for this final step

`node framework/cli/ci-scope.mjs tests --run <changed files>` (exactly what CI runs for these 23 files): **219 of 267
passed** on this host. Every one of the 48 failures is the host's setup, not this build:

- **No `python` command (only `python3`): 26 tests.** Rerun with `python3`, 25 pass. `test_wall_users.py` fails the
  same way on clean main.
- **Node 20 here, CI uses 22 (`--experimental-strip-types`): 11 plugin `test.mts` files.**
- **No jsdom / react on this host: 9 `framework/spec/check-*.mts` checks.**
- **pip blocked by PEP 668: `axf-data-service`, `deploy-helpers`.** The axf-data tests run directly: `test_store.py`
  and `test_history_small.py` both pass, and `axf-data-postgres` passed in the sweep.
- **`init-templates`:** a leftover `/tmp/sweep` from an earlier run.
- **`token-control`:** the same 2 cases fail on clean main.

The tests for this build's own files all pass: `plugin:pipeline-v1:test.py` (436 checks), `plugin:build-studio:test.py`
(593 checks), `check-account-switch` (518 checks), `deploy-account-switch-test`, `axf-data-postgres` and
`console-server-test-data-store`.

`node framework/cli/framework-rules.mjs check`: all 25 rule checks pass.

## Rules and contracts added, edited or removed

- **Rules files (`_claude/rules`, `_claude/shared/rules`, Build Studio's Rules):** none added, edited or removed.
- **Contracts added** (`build-studio/contract.json`): `pipelineControl.emergency` (1 slot), `pipelineControl.sameFiles`,
  `pipelineControl.stop` (to planned or pending, never while landing), `lanes` (live + test: cap 1, fix cap 3, ends,
  `land`) and `testLog` (states, event kinds).
- **Data:** new axf-data table `build_studio_test_log` (`build-studio-test-run@1`), one row per test run.
- **Notifications** (`pipeline-v1/notify.json`): `pipeline-v1.test` (a test-lane build ended) and `pipeline-v1.limit`
  (a Claude account hit its usage limit, once per account).
- **Routes:** Pipeline v1 `POST /stop`; Build Studio `POST recall` now also works on running builds, plus
  `GET test-log`, `GET test-log/{id}`, and `lane` on `pipeline/next`, `pipeline/running`, pause and resume.
- **Framework:** `framework/core/claude-limit-detect.mjs` no longer reads the model's own summary as a usage limit, and
  `framework/spec/fixtures/account-switch.json` has 2 new cases.
- **Removed:** nothing.

## Known gaps

- The 48 host-only failures above run in CI's own environment. This host would need Node 22, a `python` alias,
  jsdom and a pip venv to run them locally.
- The drills ran through the test lane with scripted GitHub and Claude stand-ins in `test.py`. The first real
  `land: true` test build on the VPS is the live proof.
