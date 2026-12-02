# Fix sessions push to their PR's own branch

Build `fix-sessions-push-to-their-pr-s-own` (rebuild on fresh main, after PR 1061 / 1062).

## 1. Audit of fresh main (s1)

A fix build (fix-pr@1) has three parties that each need its branch name: the opener (cuts the branch and files the
record), the fix session (commits and pushes) and the lander (opens the PR and merges it). On main they did not agree.

| Site | What it does | Name it uses on main | Agrees? |
|---|---|---|---|
| `framework/core/fix-pr.mjs` `fixBranchOfId(id)` | the only named maker: branch from the fix build's **id** | `fix/<build>-<n>` (id `fix-<build>-<n>` with `fix-` → `fix/`) | the reference |
| `framework/core/landing-line.mjs:288` (`fixRequest`) | the line's request for a fix build | its own literal `` `fix/${slug}-${n}` `` | same string, second maker |
| `deploy/lander/fix-pr.mjs` `open` / `fixBuildRecord` / `cutFixBranch` | cuts the branch from main, stores it on the record (`branch`, step `branch`) and the link (`fixPrs[].branch`) | `fixBranchOfId(id)` → `fix/<build>-<n>` | yes |
| `deploy/lander/fix-session.mjs` (`defaultFixPrSession`, `fixPrBrief`) | worktree `-B <branch>` and the brief's `{{branch}}` | the opener's `o.branch` → `fix/<build>-<n>` | yes |
| `deploy/lander/fix-brief.md` | tells the session where to push | `git push {{remote}} HEAD:{{branch}}` → `fix/<build>-<n>` | yes |
| `deploy/claude-headless.sh` | builds no branch name; it calls `framework/cli/hand-build.mjs` (`start` / `exit`) | none of its own | n/a |
| `framework/cli/hand-build.mjs` `eligible` / `pushBranch` | recognises the fix session's worktree and pushes at exit | re-derives `fixBranchOfId(<session name>)` and compares; pushes the record's `branch` | yes, but derived again from the id instead of read from the record |
| **`deploy/lander/run.mjs` `merging-pr`** | **opens the fix build's PR** | **`lander/fix-<build>-<n>`** (`L.groupBranch(b.id)`): the fix branch is merged into a second branch and the PR's head is that copy | **no** |
| `deploy/lander/run.mjs` `prBranch`, `pr-pulling-main`, CI kick, merge | everything after the PR is open follows the PR's head ref | `lander/fix-<build>-<n>` | follows the wrong head |
| `apps/console-web/plugins/build-orchestrator` (`fix-prs`, status table) | reads `fixPrs[].branch` from the store; builds no name | `fix/<build>-<n>` (shown), while the PR is on `lander/fix-…` | shows a branch that is not the PR's |
| `build-orchestrator/pipeline*.mjs` dispatch | fix builds are hand builds: the dispatcher never starts them, builds no name | none | n/a |
| `framework/spec/LANDING-LINE.md` | contract text | `fix/<build>-<n>`; silent on the PR head | incomplete |

### What was wrong

The fix session pushes to `fix/<build>-<n>`. The lander then copies that branch into `lander/fix-<build>-<n>` and opens
the PR on the copy (`deploy/lander/test/fix-pr.test.mjs` pinned it: `gh.prs.get(2).head.ref === 'lander/fix-b-1'`).
So the PR's head is never the branch the session pushes to. Anything the session pushes after the copy (a session that
was started again, a second commit) stays on `fix/…` and never reaches the PR, CI or the merge; the record, the link and
the console all name a branch that is not the PR's.

Two smaller things: the name has two makers in core (`fixBranchOfId` and the literal in `landing-line.mjs`), and
`hand-build.mjs` derives it a third time from the session name.

### Steps

Not a no-op. s2: one function. s3: the lander opens the fix PR on the fix branch itself. s4: the session side reads the
record. s5: readers, contract and a guard. Note for s4: `deploy/claude-headless.sh` builds no fix branch name on main;
its hand-build hook (`framework/cli/hand-build.mjs`) is where the session's branch is checked and pushed, so that is
where the change goes.

## 2. What was wrong

A fix build's session pushed its fix to `fix/<build>-<n>`. Its PR was on a different branch, `lander/fix-<build>-<n>`:

- the orchestrator's dispatcher opened a draft PR for every started hand build on `lander/<id>` (`pipeline2.mjs`
  `prBranch`), holding only an empty start commit. For a fix build that is `lander/fix-<build>-<n>`;
- the lander then merged the fix branch into that copy (`combineSteps` into `L.groupBranch(b.id)`) and ran CI and the
  merge on the copy.

So the PR's head was never the branch the session pushes to. A later push (a session started again, a second commit)
stayed on `fix/…` and never reached the PR. Seen live on Dec 2 2026: PR 1062 was merged "from
lander/fix-pipeline-tighten-up-all-one-build-1" while its session had pushed to `fix/pipeline-tighten-up-all-one-build-1`.

Two more things found on the way, both fixed here because they sit on the same path:

- **The fix session's end was never recorded.** `deploy/claude-headless.sh` skipped its hand-build hooks for every
  session the lander starts, fix builds included, so a fix session that pushed and ended left its build at `building`.
  On Dec 2 the fix build for PR 1061 sat for 13 minutes until another session ticked it by hand. The hooks now run for
  fix builds (`AXF_FIX_BUILD`): a clean end pushes the fix branch and hands the build to the lander.
- **`node deploy/lander/fix-pr.mjs status|list` printed nothing and exited 13**: the CLI awaited its own import of
  `run.mjs`, which imports `fix-pr.mjs`. It now runs.

## 3. Before and after, per site

| Site | Before | After |
|---|---|---|
| Name maker | `fixBranchOfId(id)` in core, plus a second literal in `landing-line.mjs` | one: `fixBranchName(build, attempt)` / `fixBranchName(fixBuildId)` in `framework/core/fix-pr.mjs`, exported by `deploy/lander/fix-pr.mjs` |
| Opener (`fix-pr.mjs open`) | cuts `fix/<build>-<n>`, stores it on the record | same branch, named by `fixBranchName`; `branchOf` reads the record |
| Fix session worktree and push | `fix/<build>-<n>` | same; the launcher refuses a fix launch on any other branch, and the exit hook pushes the record's branch |
| Brief (`fix-brief.md`) | names the branch | names it as the PR's head and says to push only there |
| Orchestrator draft PR (`pipeline2.mjs`) | `lander/fix-<build>-<n>` with a start commit | the fix branch itself, opened once the fix is pushed; no start commit on a fix branch |
| Lander PR (`run.mjs merging-pr`) | `lander/fix-<build>-<n>` (a merged copy) | the fix branch itself; a fix branch missing on the remote is an infra failure, never a second branch |
| Fix build opened before this change | n/a | its old PR on the `lander/…` copy is closed and the copy deleted when the lander opens the real one |
| `fix-prs` view (REST, MCP, CLI, voice) | the link's branch (not the PR's) | the fix build's record branch, which is the PR's head |
| Guard | none | `check-landing-line.mjs` fails on a fix branch literal outside `fix-pr.mjs` |

Baked framework copies (`apps/*/src/axf/core`) still carry the old `fixBranchOfId`; CI and the image build re-bake
from `framework/`, and nothing reads the baked export. They follow at the next re-bake (`rebake.mjs` reports
console-web as "edited", so it was not re-baked here).

## 4. Tests and checks (Dec 2 2026)

```
node --test deploy/lander/test/*.test.mjs                 229 tests, 229 pass
  fix-branch.test.mjs (new)                               3 tests, 3 pass
node framework/spec/check-landing-line.mjs                44 checks passed (3 new: fix-branch@1)
node framework/spec/check-build-id-makers.mjs             pass (6 rules)
node framework/spec/check-json-data-writes.mjs            pass (209 writes, none new)
node framework/spec/check-builds-store.mjs                79 checks passed
node framework/spec/check-done-means-merged.mjs           417/417
node framework/spec/check-headless-context.mjs            38 checks
bash -n deploy/claude-headless.sh                         ok
bash deploy/test/claude-headless-brief.test.sh            17 passed
build-orchestrator: p2-sync 79/79, p2-hand-budget 61, pipeline 71
```

`fix-branch.test.mjs`: a bare origin and a clone, a build whose CI is red, the real lander tick on the real builds
store (a file), the real fix-session launch (worktree, brief) and hand-build hooks, a fake `claude` in
`HOME/.local/bin` that commits and runs the push line the brief gives it, and a fake GitHub that records each PR's
head. It asserts the PR's head is the fix branch, that head holds the session's commit, main holds it after the
merge, and that the opener, the record, the link, the session, the launcher hook, the orchestrator and the CLI all
give the same name. A second test pushes again while the PR is open and reads the push on the PR's head, and sees an
old PR on a `lander/…` copy closed. A third runs the real launcher on a wrong branch: it exits 2 before anything starts.

Not run here: the launcher end to end inside tmux with a fix build. The launcher does not hand the test's store path
to the tmux session, so its exit hook would write to this VPS's real store. The test runs the same hooks in the same
order without tmux instead.

## 5. API reach

No new screen. The fix branch is read the same four ways as the fix chain, plus one CLI verb:

| What | REST | MCP | CLI | Voice | Deep link |
|---|---|---|---|---|---|
| A fix build's branch | `branch` of each attempt in `GET /api/plugins/build-orchestrator/fix-prs/<build>` | `build_orchestrator_fix_prs` | `node deploy/lander/fix-pr.mjs branch <fix build>` · `… branch <build> --attempt <n>` (`--json`: `fix-branch@1`) · `node deploy/lander/fix-pr.mjs status <build>` · `orchestrator.mjs fix-prs <id>` | `build.fixPrs` | `row:<build>/fix-pr:<n>` |

## 6. Choices made without asking

- The pure function lives in `framework/core/fix-pr.mjs` (core cannot import from `deploy/`) and
  `deploy/lander/fix-pr.mjs` exports it, so the landing line and the lander share one maker.
- `fixBranchName` also takes the fix build's own id. The maker's id is not always `fix-<build>-<n>` (it gave
  `fix-pipeline-tighten-up-all-one-build-1` for `pipeline-tighten-up-all-in-one-build`), and the branch has always
  followed the id. Existing records keep their branch: a record's branch is read, never named again.
- `deploy/claude-headless.sh` built no fix branch name on main, so s4's change is a check (the worktree must be on the
  record's branch) and the hooks in `framework/cli/hand-build.mjs`.
- The orchestrator opens no draft PR for a fix build until the fix is pushed: GitHub refuses a PR with no commits, and
  a start commit on the fix branch would make the session's push fail.

## 7. Known gaps

- Baked framework copies, as above.
- The fix build in flight when this lands (`console-clear-stale-approval-dialog-flag` attempt 1, PR 1060 on a
  `lander/…` copy) is handled by the lander's migration path: PR 1060 is closed and a new PR is opened on its `fix/…`
  branch when that fix build reaches the lander.
