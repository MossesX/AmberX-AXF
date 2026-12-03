# Lander: merge the original right after its fix lands, smoke test, revert on break

Build `lander-merge-the-original-right--6tgq` (Pipeline 2.0, 11 steps). Brett, Dec 2 2026 ~5 AM (voice).
Report written by step s11 on Dec 3 2026, from the step branches that were pushed at that time (s1 to s8). Steps s9
and s10 had not pushed yet: what they add is listed under "Known gaps" as not verified here.

## The rule

When a build's CI fix PR merges green, the lander merges the original PR right away, with no second CI run on it.
Only when something else landed on main in between is the original checked for a clash first. Right after the merge a
quick smoke test runs on main on the VPS. If it fails, the merge is reverted on main, the build gets the status
`fix-merge-failed`, it is handed to a Fable fix build, and one phone alert says what broke and what was done. If it
passes, the build carries on to install as usual.

## What changed

| Step | Where | What |
| --- | --- | --- |
| s1 | `framework/core/build-pipeline.mjs`, `pipeline-status.mjs`, `framework/plan/builds-store-core.mjs`, `framework/cli/builds-store.mjs`, schemas | The builds@1 status `fix-merge-failed` and its record `fixMergeFailure` (`{ at, mergeSha, revertSha, failed[], fixBuild }`). Entered from a landing status or `landed` only, with the merge commit and its revert on record. Leaves to `build-complete` (Pipeline 2.0) or `queued` once the named fix build landed. The store refuses any other move (`fixMergeMove`, `enforceFixMerge`). Shown as an Errors row. |
| s2 | `deploy/lander/merge-after-fix.mjs` | `decideMergeAfterFix` (pure: `merge-now`, `clash-check` or `wait`) and `clashCheck` (one `git merge-tree --write-tree`, in memory: nothing checked out, written or pushed; an unreadable merge counts as a clash). |
| s3 | `deploy/lander/post-merge-smoke.mjs` | `runPostMergeSmoke`: the lander tests, the pipeline tests, the account-switch tests (each under the heavy lock, every notification off, own timeout) and the console's `/api/health`. Also a CLI: `node deploy/lander/post-merge-smoke.mjs [--json]`. |
| s4 | `deploy/lander/revert-merge.mjs`, `fix-merge-brief.md` | `revertMergeOnMain` (`git revert -m 1` in a temporary worktree, pushed as a plain fast-forward, made again when main moved under the push, never forced; an earlier revert of the same merge is found, not repeated) and `handToFableFix` (asks the one build ID maker for the id, files a Fable-pinned fix build with `fixFor`, links it on the original, writes its brief; an existing fix build for the same merge is taken). |
| s5 | `deploy/lander/fix-merge-alert.mjs`, build orchestrator `notify.json`, systems check | `alertFixMergeFailed`: one alert through the console's alert hub (type `lander.fix-merge-failed`, key `lander:fix-merge-failed:<build>:<revert sha>`), never throws. A systems check banner item stays up while a build sits in the status. |
| s6 | `deploy/lander/run.mjs`, `fix-pr.mjs` | The wiring in the lander's tick. `greenMerge` reads "the fix PR merged green" from the fix build's merge record. Every stage is recorded on the build (`landing.afterFix`: merging, smoke-running, smoke-passed or smoke-failed, reverted, handed, fix-merge-failed, returned) before the next starts, so a second tick repeats nothing. When the fix build lands the original returns to `build-complete` and lands on top. |
| s7 | `framework/core/landing-line.mjs`, schema, `LANDING-LINE.md`, fixtures | landing-line@1 shows the direct merge, the smoke test and `fix-merge-failed`. |
| s8 | `framework/schemas/gate-rules.json`, `GATE.md`, fixtures | gate-rules@1: the `fixed-by-pr` verdict merges right after the green fix, a `post-merge-smoke` rule, the `fix-merge-failed` outcome. |
| s11 | `deploy/lander/test-merge-after-fix-flow.mjs`, `.github/workflows/android.yml`, this report | The end-to-end flow test, the CI lines for it and for the four module tests. |

## Before and after: the PR 1064 / fix PR 1068 night

Before (what happened on Dec 2 2026): PR 1064's one CI run was red. The lander opened fix PR 1068, which ran CI green
and merged. PR 1064 then did not merge: main was pulled into its branch and a second full CI run was started on it,
and it sat waiting for that run although the fix that answered its red run was already on main, green.

After:

- Fix PR 1068 merges green and nothing else is on main since its base: `decideMergeAfterFix` answers `merge-now` and
  PR 1064 merges on the same tick. CI runs started on the original: 0.
- Something else landed on main in between: one in-memory `clashCheck`. Clean: PR 1064 merges, still 0 CI runs.
  Clash: nothing merges, the original goes the checked way (main pulled in, one CI run on the result), as before.
- Right after the merge the smoke test runs on main. Pass: install continues. Fail: the merge is reverted on main
  (history kept, the fix PR stays), the build is `fix-merge-failed`, one Fable fix build is filed through the ID maker,
  one phone alert goes out. The second CI run is replaced by the smoke test (minutes on the VPS, under the heavy lock)
  and a revert when it fails.

## Test results as run

Run on Dec 3 2026 on the VPS (node v20.20.2, git 2.43.0) in a scratch worktree: main at `e339f5369` with the step
branches s1 to s8 and this step merged in (all merges clean). On this step's branch alone the module files are not
there, so the new CI lines only pass once the lander has combined the steps.

| Command | Result |
| --- | --- |
| `node deploy/lander/test-merge-after-fix-flow.mjs` | 8 of 8 pass |
| `node --test deploy/lander/merge-after-fix.test.mjs deploy/lander/post-merge-smoke.test.mjs deploy/lander/revert-merge.test.mjs deploy/lander/fix-merge-alert.test.mjs` | 47 of 47 pass |
| `node --test deploy/lander/test/*.test.mjs` (heavy lock; s1 to s6 merged) | 229 of 229 pass |
| `node --test deploy/lander/test/ci-triggers.test.mjs` (with the workflow change) | 8 of 8 pass |
| `node framework/spec/check-ci-scope.mjs` | 30 checks passed |
| `node framework/spec/check-ci-shallow-clone.mjs` | ok, 27 checks |
| `node framework/spec/check-build-pipeline.mjs` | 205 of 205 |
| `node framework/spec/check-builds-store.mjs` | 82 checks passed |

Not run here: the s7 and s8 spec checks (`check-landing-line.mjs`, `check-gate-rules.mjs`), the plugin tests of s5, and
the whole CI workflow. CI on the combined PR runs them.

The flow test's cases (real git in a temp folder; fakes for GitHub, the builds store, the smoke commands, console
health, the brief writer and the alert sender; the pure build ID maker over the store's ids):

1. Fix green, nothing in between: the original merges with zero CI runs and no clash check, smoke passes, install runs.
2. Main moved, no clash: one `merge-tree`, the original merges on top, zero CI runs.
3. Main moved, clash: the file is named, nothing merges, main and the checkout are untouched, no smoke test; a second
   tick tries nothing again.
4. Fix not merged, or merged without green CI: wait.
5. Smoke fails: main is the revert (the build's files gone, the fix PR's file kept, one push, never forced), the smoke
   test passes on the reverted main, status `fix-merge-failed` with its record through the real status rule, one fix
   build (`fix-skins-1`, Fable, `fixFor` set, linked, brief names merge, revert and output), one alert with what broke
   and what was done, no install. A second tick: no merge, smoke run, push, id, brief or alert, the store unchanged.
6. A tick that died after the merge and runs the stages again: the same revert is found, the same fix build is taken,
   the maker is not asked twice, the alert carries the same key.
7. The status is refused without the merge and its revert on record.
8. Console health down counts as a smoke failure: reverted, alerted with the health line.

CI: two steps added to `.github/workflows/android.yml` next to the lander step (same `axf-plugin:gate` scope): the
four module tests in one `node --test` call, and the flow test.

## Known gaps

- The flow test drives the modules through its own small driver, not through `run.mjs`'s tick. It proves the modules
  fit together by their agreed exports and that each is safe to call twice. The real tick's ordering and its
  `landing.afterFix` record are s6's to cover: s6 added no test file of its own, and the existing 229 lander tests pass
  with it but run with the direct merge switched off under test (`UNDER_TEST` → the checked way only). A test of the
  real tick with the six functions injected is the main thing still missing.
- "Zero CI runs" is asserted against the fake GitHub in the flow test. Nothing here checks it against GitHub itself:
  the first real fix PR that merges green is the live proof. Watch the lander log for that build.
- The smoke test has not been run for real on the VPS main checkout in this step (only its fakes). Its three test runs
  take the heavy lock, so on a busy night they wait for a slot before the revert decision.
- A revert that clashes with newer main (someone changed the same lines after the merge) throws: main stays broken and
  the lander reports it; nothing is forced. This needs a person or the fix build.
- An alert the console does not take is not retried by `alertFixMergeFailed` (the systems check item still shows the
  build). In the dead-tick case two sends go out with the same key; one alert relies on the hub keeping one per key.
- Steps s9 and s10 (the orchestrator, the Pipeline screen and the API showing `fix-merge-failed`) had not pushed when
  this was written: not merged into the test tree, not verified, not described above. If they change the UI they owe a
  UI Review submit.
- The GitHub merge the lander makes is a merge commit. A squash merge is reverted too (covered by s4's test), not by
  the flow test.

## Deferred Android twin

No Kotlin work in this build. `framework/spec/PORTING.md` records the gaps (s1: "Deferred: fix-merge-failed status
(Dec 3 2026)"; s7 adds the landing-line line): `FIX_MERGE_FAILED`, `fixMergeMove`, `enforceFixMerge`,
`normFixMergeFailure`, `fixBuildLanded`, `revertedOffMain` in `framework/core/build-pipeline.mjs`, the
`pipeline-status.mjs` transitions and label, and landing-line@1's new stages have no Kotlin twin. The Android app
reads the status and its line from the console API, so it shows a `fix-merge-failed` build with the server's label; it
has no local rule for the status. The lander modules under `deploy/lander/` are VPS-only and have no twin by design.
