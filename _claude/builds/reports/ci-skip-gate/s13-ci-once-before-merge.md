# ci-skip-gate s13: CI runs once, in the lander's pre-merge pass

Brett, Nov 28 2026 (voice): CI never runs right after a build finishes. The order is build done → wait its turn to
land → pull the latest main into the branch right before merging → run CI once → merge.

## What started CI when a build or step finished

One trigger: `pull_request` in `.github/workflows/android.yml`. It fired when a PR was opened and on every push to a
PR branch, so:

- a hand build's session opening its own PR started a full run at once, long before its turn in the merge line;
- the lander's own landing paid twice: one run when it put the steps on `lander/<build>`, and a second when it pushed
  the merge of main a moment later (the first was cancelled or wasted);
- the dispatcher's draft PR dodged it only with a `[skip ci]` commit.

Nothing else did: step branches (`claude/**`) and lander branches have no push trigger, the dispatcher and the watchdog
never start a run, and the other workflows (deploy, boilerplate shots, rebuild shots) are not build CI.

## What changed

- `.github/workflows/android.yml`: the `pull_request` trigger is gone. The workflow runs on a push to main (or an old
  `queue/**` branch) and on `workflow_dispatch`. The kernel-failure report finds the branch's open PR by name instead
  of reading the pull request event. The `light` job stays, never running: main's ruleset lists it as a required check
  (`deploy/branch-protection.mjs`), and a skipped job keeps that rule satisfied.
- `deploy/lander/lander-core.mjs`, `deploy/lander/config.json`: `ciNoneKickMin` 10 → 0. The lander used to wait ten
  minutes for a pull request run to show up before starting one itself; now it is the only starter, so it starts the
  run in the same pass that pulled main in. Still once per head. The setting stays for anyone who wants a delay.
- `deploy/lander/run.mjs` (pr-pulling-main): a build's own PR whose head has no CI gets main pulled in first, so the
  one run is on the code that merges. A PR that CI already ran on is still taken as it is (the Nov 24 merge rule: no
  second run).
- `framework/cli/ci-scope.mjs`: header only (when the workflow runs; the light mode is no longer reached from CI).

Not changed: the merge rule after CI (a green head merges as it is; main moving while CI ran is no reason for a second
run), re-runs of failed jobs, fix sessions, and the push-to-main run that tells the main hold whether main is green.

## Tests

`deploy/lander/test/ci-triggers.test.mjs` (new, 8 tests; runs with the lander's tests in CI):

- every workflow in `.github/workflows`: no `pull_request`, `pull_request_target`, `workflow_run`, `check_suite`,
  `check_run`, `status` or `create` trigger, and no push trigger that matches `claude/**` or `lander/**`;
- the lander's workflow has exactly two ways in: push to `main` / `queue/**`, and `workflow_dispatch`;
- `ciNoneKickMin` is 0 in the defaults and in the committed config, and a zero wait is due in the same pass;
- a finished build: PR, then main, then one dispatched run on the head that holds the latest main, no second run
  while it waits, merged on that head;
- a build's own PR with no CI: main goes in first, one run, landed; with CI already on it: as it is, no run started;
- a fix pushed to the PR is a new head: one run on it.

Results in this worktree: `node --test deploy/lander/test/` 105 of 105 pass; `node framework/spec/check-ci-scope.mjs`
10 checks pass; `node deploy/branch-protection.test.mjs` 15 pass. A trial merge of this branch with steps s1, s2, s4,
s5, s6, s7 and s8 (s6 also edits `deploy/lander/run.mjs`) merged without a conflict and passed all 123 lander tests.
Not run here: the workflow itself on GitHub (it changes only once this lands on main).

## Worth knowing

- A PR opened by hand outside a build gets no CI until the lander takes it or someone runs the workflow on its branch
  (Actions → Android framework + console → Run workflow).
- With the CI skip gate (s6) merged in, the gate is asked in running-ci before the lander starts CI, so a build the
  gate lets through on a head with no CI should start no run at all. That path is read from s6's code, not tested here.
