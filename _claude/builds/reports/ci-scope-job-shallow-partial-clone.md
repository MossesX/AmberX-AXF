# CI scope job: shallow clone instead of full history (ci-scope-job-shallow-partial-clone) — Dec 3 2026

Found by the overnight check-in on Dec 2 2026. Built in four steps on Fable, one PR (the lander merges the steps).
This report was written in step s4, at the same time as steps s1 to s3. The workflow rows and the fallbacks were
checked against s1's pushed branch (`58026cde8`); the s2 and s3 rows describe what those steps were briefed to change.
Read the merged diff for the exact lines, and fill in the timing table from the PR's own run.

## The problem

`.github/workflows/android.yml` fetched the whole repo history twice before any real check ran.

| Where | What it did | What it cost |
|---|---|---|
| `CI scope (what changed)` job, checkout step (about line 60) | `actions/checkout` with `fetch-depth: 0` | 9.5 min on PR 1072, 15 min on PR 1073, for the checkout alone |
| `Build engine sweep (Node)` job, tracking-files step (about line 214) | `(git fetch -q --unshallow origin \|\| true) && git fetch origin main && check-tracking-files.mjs` | still running 18 min after the job started on PR 1073 |

Every other job waits on the scope job, so a one-file build could not clear CI in minutes.

## What changed

| Step | File | Change |
|---|---|---|
| s1 | `.github/workflows/android.yml`, scope job | `fetch-depth: 2` plus `filter: blob:none` instead of `fetch-depth: 0`. A new inline step fetches the base with `git fetch --no-tags --filter=blob:none --depth=1`, then deepens 50 commits at a time (20 rounds at most, 1000 commits) until `git merge-base` resolves. The job's outputs are unchanged. |
| s1 | `.github/workflows/android.yml`, sweep job | The `--unshallow` is gone from the tracking-files step. A new step before it does the same bounded fetch of main and the same capped deepen loop, and fails with a clear error at the cap. No `--unshallow` anywhere in the file. |
| s2 | `framework/cli/check-tracking-files.mjs` | Works on a shallow or partial clone. Takes the base from `AXF_CI_BASE` or an argument (default `origin/main`). Exit codes and output format unchanged. |
| s3 | `framework/cli/ci-scope.mjs` (+ `framework/spec/check-ci-scope.mjs`) | Takes base and head SHAs from env or args, diffs `<base>...<head>` when the merge base is there. Never unshallows, never fetches everything. |
| s4 | `framework/spec/check-ci-shallow-clone.mjs` (new) | The guard below. |

## The fallbacks

A shallow clone may run more checks than a full one. It must never run fewer.

1. Merge base found (the normal case): diff from the merge base to the head. Same list as a full clone.
2. Scope job, merge base not found within 20 rounds (a branch more than 1000 commits from main): a warning, and
   the scope answers "everything changed", so every check runs.
3. Sweep job, same case: the fetch step fails with "bring the branch up to date with main". It does not unshallow.
4. Push to main: the base is the commit before the push (`github.event.before`), fetched at depth 1, then deepened
   until it joins HEAD. If it never joins, a warning, and the two commits are compared as they are (two-dot diff).
   This list can hold extra files, so extra parts may run.
5. Diff cannot be read at all: the scope answers "everything changed" and every check runs.

## The guard: framework/spec/check-ci-shallow-clone.mjs

Plain Node and git, no install. `node framework/spec/check-ci-shallow-clone.mjs` does two things.

- **Workflow rules.** Reads `.github/workflows/android.yml` and fails, naming the line, when the
  `CI scope (what changed)` job has `fetch-depth: 0`, or when any step in the file fetches with `--unshallow`.
  Comments do not count. A scope job that cannot be found by name is a failure too, so the guard never passes on nothing.
- **Self-test.** Builds a throwaway origin in a temp dir (main with 12 commits, a 4-commit branch cut from the middle
  that adds, changes and deletes files, and a second head with main merged in). Clones it shallow (depth 2,
  `blob:none`), runs the bounded base fetch and the capped deepen loop, and checks that the changed-file list equals
  the list from a full clone, that the clone is still shallow afterwards, and that with the cap at zero the two-dot
  fallback still names every changed file.

Flags: `--lint-only`, `--self-test`, `--file <yml>`.

Run on Dec 3 2026 in this step's worktree (cut from main, before s1):

```
$ node framework/spec/check-ci-shallow-clone.mjs
FAIL .github/workflows/android.yml:60: the 'CI scope (what changed)' job checks out the whole history (fetch-depth: 0); use a shallow clone plus a bounded base fetch
FAIL .github/workflows/android.yml:214: a step fetches with --unshallow (the whole history); fetch the base with a bounded depth instead
check-ci-shallow-clone: 2 failure(s)

$ node framework/spec/check-ci-shallow-clone.mjs --self-test
check-ci-shallow-clone: ok (26 checks)
```

**This guard is red against main alone. That is expected.** It passes only once step s1's workflow change is merged
into the same PR. Run against the workflow file on s1's pushed branch (`58026cde8`), it passes:

```
$ node framework/spec/check-ci-shallow-clone.mjs --file <android.yml from s1>
check-ci-shallow-clone: ok (27 checks)
```

**The guard is not wired into CI.** This step does not own the workflow file, and s1 did not add it. Wiring it is
a one-line follow-up in the `cheap` job of `.github/workflows/android.yml`, next to `check-ci-scope.mjs`:

```yaml
      - run: node framework/spec/check-ci-shallow-clone.mjs         # no full-history checkout in the scope job, no --unshallow anywhere; shallow list equals the full-clone list
```

Until that line exists, nothing stops a later edit from putting `fetch-depth: 0` back.

## How to verify: this build's own PR is the tiny-PR proof

1. On the merged branch, run `node framework/spec/check-ci-shallow-clone.mjs`. Expect `ok`.
2. Open the PR's `Framework CI` run. The `CI scope (what changed)` job finishes in under 1 minute.
3. Open the `Build engine sweep (Node)` job log and search for `unshallow`. Expect no match.
4. Check the scope job's outputs against the PR's files: the workflow changed, so `framework` and the workflow-driven
   parts are `true`. Compare with `node framework/cli/ci-scope.mjs` run on a full local clone of the same branch.
5. Fill in the table.

| Measure | Before (PR 1072) | Before (PR 1073) | After (this build's PR) |
|---|---|---|---|
| Scope job, checkout step | 9.5 min | 15 min | _read from the run_ |
| Scope job, total | _not recorded_ | _not recorded_ | _read from the run_ (target: under 1 min) |
| Sweep job, tracking-files step | _not recorded_ | still running at 18 min into the job | _read from the run_ |
| `unshallow` in the sweep log | yes | yes | _read from the run_ (target: none) |
| Deepen rounds needed (scope / sweep) | n/a | n/a | _read from the run_ |
| Which diff was used (merge-base / two-dot / everything) | merge-base | merge-base | _read from the run_ |

## Known gaps

- **No measured "after" numbers yet.** The table above is empty until the PR's run exists. Nothing in this build has
  timed the new checkout on GitHub's runners.
- **The self-test uses a local `file://` origin of 16 commits.** It proves the list is right, not that the fetch is
  fast on the real repo.
- **The guard's own deepen loop is a copy of the idea, not of s1's code.** It deepens 2 commits at a time for 10
  rounds; the workflow deepens 50 at a time. If the workflow's inline shell has a bug, this self-test does not see it.
  Only the PR's run does.
- **A branch more than 1000 commits from main hits the deepen cap.** The scope job then runs everything and the sweep
  job fails until the branch is brought up to date. The lander merges main in before its run, so this should be rare.
  Not measured.
- **The `light` job still has `fetch-depth: 0`** (about line 93). It never runs (no `pull_request` trigger; it is kept
  because main's ruleset names it), so it costs nothing today. The guard only checks the scope job for `fetch-depth: 0`
  and would not flag it if that job came back.
- **The guard reads one workflow file** (`android.yml`). Other workflows under `.github/workflows/` are not checked
  unless passed with `--file`.
- **The guard matches the scope job by its display name.** A rename fails the guard with a message saying so; the
  constant `SCOPE_JOB` then needs the new name.
- **The merged-branch-heads lookup on push to main** (`ci-scope.mjs`, the lander's green-run check) walks
  `--first-parent` from `github.event.before`. With depth 2 that commit may be missing; whether s1/s3 fetch it is to be
  confirmed on the first push to main after this lands. If it is missing, the parts run again on main (slower, safe).
