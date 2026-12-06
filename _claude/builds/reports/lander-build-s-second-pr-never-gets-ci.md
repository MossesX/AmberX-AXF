# Lander: a build's second PR never gets CI after a fix landed

Build `lander-build-s-second-pr-never-gets-ci`, six steps, one PR. This is the report of step s6 (tests and report).

## Root cause

X Gallery, Dec 5 2026. The build was over the 20,000-line size cap in force on the VPS, so the lander landed it as
several PRs. CI was red on the first (PR #1103), fix PR #1104 landed, #1103 merged on top of it (`fixed-by-pr`). The
leftover PR #1105 (steps s21, s22) then sat forever on one line:

    fix attempt 1 is on main, and main is not merged into the build yet: CI runs on the merged head only

Two facts made that loop:

1. `mayRunCi` (`deploy/lander/lander-core.mjs`) decided per build, from one record: `landing.onFix`, the head main was
   merged into after the fix. It allowed CI only when `landing.onFix.attempt` was the last fix attempt and
   `landing.onFix.head` was set.
2. That record belongs to the PR the fix was made for. The merge of #1103 uses it up (`run.mjs`, the `merging-main`
   write: `onFix: null`), while the fix link on the build stays `fix-landed`. When the lander opened #1105 and merged
   main into it, nothing wrote an `onFix` for that PR.

So for #1105 the rule saw "a fix is on main" and "no record of main merged in", on every pass. It read the record,
never the branch: updating the branch on GitHub (0 behind main) changed nothing. No CI run was ever started on #1105.
A build that lands as one PR never hits this, which is why it took a size-split build to show it.

## What changed

| Step | Where | What |
| --- | --- | --- |
| s1 | `deploy/lander/lander-core.mjs` | `mayRunCi(build, pr, facts)` decides per PR. CI may run when the PR's own `onFix { attempt, head, at }` (`landing.prs[]`) names the last fix attempt and a head, or the build-level `landing.onFix` does for a one-PR build, or the caller read from git that the PR's head holds main (`facts.branchContainsMain === true`). New pure helper `recordOnFix(landing, prNumber, { attempt, head })`. `sizeCapLines` 0 or absent is no cap: one group, one PR. Default is now 0. |
| s2 | `deploy/lander/run.mjs` | Every merge of main into any PR of a build after a fix landed writes that PR's `onFix` (first PR, leftover PRs, re-pulls) and logs `onFix recorded for PR #n, attempt a, head h`. Before asking the rule it reads `branchContainsMain` from git and passes it in, so a PR already up to date with main is backfilled and its CI starts on the next pass. |
| s3 | `framework/core/gate-rules.mjs`, its check, fixture and schemas | The gate rule set's `sizeCapLines` defaults to 0 (no cap). The setting stays. A stored rule set still on the old default moves to 0; a value set by hand stays. |
| s4 | build-orchestrator server, `framework/cli/landing-line.mjs` | Read-only `GET /api/plugins/build-orchestrator/landing/<build>/prs` and `landing-line.mjs status <build> --prs`: per PR its head, state, `onFix`, last fix attempt, whether the fix is on main, and `ciHeld { held, why }`. |
| s5 | build-orchestrator web | One row per PR of a build on the landing line, with `onFix recorded` / `onFix missing`, the hold reason, and a chip when a PR has waited on that line for more than 3 passes. |
| s6 | `deploy/lander/test-second-pr-onfix.mjs`, `.github/workflows/android.yml`, this report | The test below, as its own step in the CI sweep next to the other lander flow tests (two new lines, nothing else in the workflow changed). |

## The size cap decision

Brett, voice, Dec 5 2026, 8:50 PM ET: "The whole shit's supposed to merge as one".

Decision: no size cap by default. `sizeCapLines` 0 (or absent) means one PR for the build, whatever its size. The
setting is kept, so a cap can be turned back on; a cap that is set still splits as before.

### Still open: the cap files in force are not changed by this build

The new default only applies where no file sets a cap, and two files still do:

- `deploy/lander/config.json` in the repo: `"sizeCapLines": 4000`.
- `/opt/axf/.axf-console/lander/config.json` on the VPS: `"sizeCapLines": 20000` (the cap X Gallery hit).

`run.mjs readConfig` lays the repo file over the defaults, then the VPS file over that. Checked against s1's core:
`normConfig({})` gives 0, `normConfig({ sizeCapLines: 4000 })` gives 4000, `normConfig({ sizeCapLines: 20000 })`
gives 20000. So after this build lands the lander still splits a build over 20,000 lines. Neither file is in any
step's file list of this build, so I left both alone. The live file in particular must not be set to 0 before the new
core is deployed: the core on main clamps 0 up to 50 lines, which would split every build into tiny PRs.

To finish the decision, after this build is deployed:

1. Set `"sizeCapLines": 0` in `deploy/lander/config.json` (a one-line build).
2. On the VPS: `node deploy/lander/settings.mjs reset sizeCapLines`. That removes the 20,000 from the VPS file, and
   the lander then reads the repo file. (`settings.mjs set sizeCapLines=0` is refused today: its range starts at 50.)

Until both are done, a split build is safe (this build fixes the stall) but it is not one PR.

## The test

`deploy/lander/test-second-pr-onfix.mjs` drives the lander core with fakes: git and GitHub are one commit graph in
memory (branches, PRs, check runs, workflow dispatches), the builds store is a Map whose status writes must pass the
core's own `canMove`, the fix session is one commit on `fix/<build>-1`. Its `pass()` makes the calls in the order
`run.mjs` does and asks the core for every decision (the line, the groups, the CI read, the failure and its retry,
whether CI may run). After every pass it asserts that no build has stopped for Brett.

1. The contract: `recordOnFix` writes one PR's `onFix { attempt, head, at }`, leaves the record it was given alone,
   and writes nothing for the other PR.
2. The Dec 5 flow: a 25,000-line build under a 20,000-line cap lands as PR #1103 and #1105. CI is red on #1103, fix
   build `fix-gallery-1` lands as #1104, #1103 merges on top (`fixed-by-pr`), main is merged into #1105, its
   `onFix { attempt: 1, head }` is recorded, `mayRunCi` allows CI on every pass, CI is green and the build lands.
   Four CI runs in all, one on #1105, on the merged head. No pass answers "main is not merged into the build yet".
3. Backfill: #1105 was updated on GitHub, nothing is recorded for it. Asked from the record alone the rule still
   holds it (the Dec 5 answer); with `facts.branchContainsMain: true` CI runs on that head, the record is filled in,
   and the build lands with one CI run on #1105.
4. Still held: #1105 does not hold main. The rule holds it for `branchContainsMain` false, absent, `'true'` and `1`,
   and a build-level record naming #1103's head opens nothing for it. Three passes that cannot merge main start no CI
   run and record nothing. The next pass that can merge does, records the head, and CI runs on it.
5. `sizeCapLines` 0, and no setting at all: the 25,000-line build lands as one PR with one CI run. A cap of 20,000
   still gives two PRs.

## Test results

Before, on main's core (`node deploy/lander/test-second-pr-onfix.mjs`): 0 of 5 pass.

- Test 1: `recordOnFix` is not exported.
- Tests 2 to 4: `stalled after 60 passes: gallery: no CI run started`. The rule on main takes a head, not a PR, and
  never allows the run.
- Test 5: `the setting reads as no cap (0): 50`. Main clamps 0 up to a 50-line cap.

After, with s1's committed core (`4cb25a7d0`) in place of main's: 5 of 5 pass.

Not run: the test against the six steps merged together. The steps were built at the same time on their own
branches, and the lander merges them into one PR; its CI is the first run of this test on the combined code. The test
goes through the core only, so s1 is the step it depends on. `run.mjs` (s2) is covered by its own tests in
`deploy/lander/test`, not by this file.

| Check | Before (main) | After |
| --- | --- | --- |
| `node deploy/lander/test-second-pr-onfix.mjs` | 0 / 5 | 5 / 5 (s1's core) |
| `node framework/spec/check-landing-line.mjs` | 51 checks passed | 51 checks passed (this branch, and s1's) |
| `node framework/spec/check-gate-rules.mjs` | 56 checks passed | 56 on this branch; 59 on s3's branch, which adds the size cap checks |
| `node --test deploy/lander/test/*.test.mjs` | 229 / 229 | 229 / 229 on s1's branch |
| `node --test deploy/lander/test-stale-main.mjs` | 5 / 5 | 5 / 5 on s1's branch |

The lander suite was run here with the shell expanding the glob: this machine has Node 20, and the workflow's quoted
glob needs the Node 22 that CI pins.
