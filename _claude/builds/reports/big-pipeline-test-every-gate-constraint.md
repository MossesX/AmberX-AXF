# Tiny pipeline test: a nothing build that hits every gate (`big-pipeline-test-every-gate-constraint`)

Brett (Dec 2 2026, voice): the big test must be tiny, a nothing build that runs in minutes. Each step writes one small
text file, one step plants a CI failure, and the pipeline's own gates do the rest. Pipeline 2.0, 7 steps, Fable.
This report is step s7. It was written on branch `claude/big-pipeline-test-every-gate-constraint--s7`, cut from main
at `7e09f21f7`.

## Preconditions

| Precondition | State when s7 ran (Dec 2 2026) | How it was read |
|---|---|---|
| `pipeline-2-only-old-dispatcher-can-no` (B-3484) landed | Yes: PR #1065, merge `c4d13b292` on main | `git log` |
| B-3484 installed | Yes: `/opt/axf` is at `7e09f21f7`, which contains `c4d13b292` | `git -C /opt/axf merge-base --is-ancestor` |
| `ci-run-only-what-changed-no-second-run` (B-3248) landed | Yes: PR #1072, merge `bf4750c26` on main | `git log` |
| B-3248 installed | Yes: `/opt/axf` at `7e09f21f7` contains `bf4750c26` | `git -C /opt/axf merge-base --is-ancestor` |
| Main is green | Yes: `Main is green.`, state `clear` | `node framework/cli/main-hold.mjs status` |

"Installed" here means the commit is in the `/opt/axf` checkout. Whether every running service was restarted on it was
not checked from this step.

## Expected shape of the build

| Part | Path | Notes |
|---|---|---|
| Five text files | `_claude/pipeline-test/file-1.txt` to `file-5.txt` | One small file per step, each step its own file |
| One planted CI failure | `_claude/pipeline-test/planted-failure/` | Planted on purpose by its own step; left broken by the build |
| This report | `_claude/builds/reports/big-pipeline-test-every-gate-constraint.md` | Step s7 |

This worktree does not contain the other steps' files: `_claude/pipeline-test/` does not exist here (0 tracked files).
The steps run at the same time on their own branches and the lander merges them into one PR. Nothing under
`_claude/pipeline-test/` was created, changed or fixed by this step.

## Checks run on this worktree

Quick existing checks that touch `_claude/` and the pipeline, run at `7e09f21f7` plus this report. They cover this
worktree only, not the other steps' files and not the planted failure.

| Check | Result |
|---|---|
| `node framework/cli/check-tracking-files.mjs` | Pass (exit 0): no tracking files changed on this branch |
| `node framework/spec/check-build-steps.mjs` | Pass (exit 0): 44 checks |
| `node framework/spec/check-no-pipeline-status-file.mjs` | Pass (exit 0): no status file, no new mention, no tracked runtime `.json` under `_claude/builds` over 2 MB. Note: 4 files name it less than the baseline allows (baseline could be lowered) |
| `node framework/spec/check-ci-scope.mjs` | Pass (exit 0): 23 checks |
| `node framework/spec/check-build-id.mjs` | Pass (exit 0): 22 checks |
| `node framework/spec/check-build-pipeline-fill.mjs` | Pass (exit 0): 38 checks |
| `node framework/cli/pending.mjs --check-steps` | Exit 0 with warnings (it warns, never fails): 6 other open builds break the small-steps rule, e.g. `fast-stale-check-page-load-build-store`, `start-build-hand-dispatcher-off-right`. Not this build |
| `node framework/cli/main-hold.mjs status` | `Main is green.`, state `clear` |

Not run: the full CI suite, any heavy step (npm / vite builds, Playwright), and anything against the planted failure.

## Gates to observe

These happen after the steps exit, so this step cannot record them. Result fields are empty until someone observes
the run.

| # | Gate | Expected | Result | Evidence (PR, run, log line) |
|---|---|---|---|---|
| 1 | Split spreads the steps | The steps run over all free slots at the same time | | |
| 2 | No file collisions | Every step touches only its own file; no step is held for a clash, no merge conflict | | |
| 3 | Planted failure is handed off | The lander hands the red check to Fable as its own fix PR | | |
| 4 | Fix PR merges | The fix PR goes green and the lander merges it | | |
| 5 | Original merges right after | The lander merges the original build's PR after the fix | | |
| 6 | No second CI run | No second CI run on the original before its merge, and none on main after it | | |

## Driven from outside by the overnight check-in

A build cannot do these to itself. The overnight check-in drives them and records the results in its memory file;
the fields here stay empty until they are copied over.

- [ ] A bad build ID is rejected at split. Result: ______ · Evidence: ______
- [ ] A missing build ID is rejected at split. Result: ______ · Evidence: ______
- [ ] A second queued build waits while this one is active. Result: ______ · Evidence: ______
