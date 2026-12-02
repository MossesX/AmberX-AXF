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
