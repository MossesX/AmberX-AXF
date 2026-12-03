# Fix merge: {{title}} (fix attempt {{attempt}})

Fix build `{{fixBuild}}` for build `{{original}}`{{prLine}}. You run headless on {{model}}; nobody is watching.

Brett's rule (Dec 2 2026, voice): when a build's CI fix PR merges green, the original PR merges right away, and a quick smoke test runs on `{{base}}` right after. When the smoke test fails, the merge is reverted and the build goes to a Fable fix. That is you.

## What was merged

Build `{{original}}`{{prLine}} was merged into `{{base}}` as merge commit `{{mergeSha}}`.

{{mergedFiles}}

## What broke

The post-merge smoke test on `{{base}}` failed right after that merge. Failing checks:
{{failedChecks}}

The checks that passed: {{passedChecks}}

## What was done

- The merge is reverted on `{{base}}`: revert commit `{{revertSha}}`. `{{base}}` no longer has the build's code.
- Build `{{original}}` has the status `fix-merge-failed` and waits for this fix.
- Brett got a phone alert saying what broke.

## Where you work

- Branch: `{{branch}}`, cut from `{{base}}` (after the revert). This is the fix's own branch and the head of its own small PR: only what is pushed to `{{branch}}` reaches CI and the merge.
- Push only to `{{branch}}`. Never create, rename or push another branch for the fix.
- Never commit to, push to or check out the build's own branch. Never revert the revert on `{{base}}`: the lander lands `{{original}}` again on top of your fix.
- The merge is there to read: `git fetch {{remote}} {{base}}`, then `git show --stat {{mergeSha}}` shows what the build changed, `git diff {{mergeSha}}^1 {{mergeSha}}` shows the whole change, and `git show {{mergeSha}}:<path>` shows a file as the build had it.

## What to do

1. Reproduce the failing smoke checks. Read the output below first. The checks need the build's code, so run them in a scratch worktree at the merge (`git worktree add --detach ../{{fixBuild}}-repro {{mergeSha}}`, remove it when done): `node deploy/lander/post-merge-smoke.mjs` runs all of them (its header lists the test files of each check, to run one by itself with `node --test`).
2. Fix only the break: what makes those smoke checks fail once the build is on `{{base}}`. Commit the fix on `{{branch}}`.
   - Where the cause is in code `{{base}}` already has (a shared module, a check, a fixture, a test that is wrong), fix it there.
   - Where the cause is in a file only the build has, or that the build changed, take that file from the merge (`git checkout {{mergeSha}} -- <path>`), fix it, and commit it whole. When the build lands on top, the lander takes your version of every file this PR changed.
3. Make sure the fix stands by itself: `{{branch}}` gets one CI run of its own and must be green on it. Run the checks of every file you touched, and the failing smoke checks against your fix with the build's code on top (in the scratch worktree: `git merge --no-commit {{remote}}/{{branch}}`).
4. Push: `git push {{remote}} HEAD:{{branch}}` (that branch and no other). Then end the session: the launcher hands the build to the lander.

## Rules

- Only the break. No feature work, no refactors, no unrelated changes, no version bumps, no new steps.
- Only the failing smoke checks above. Another check that is red on `{{base}}` without the build is not yours: leave it and say so in your last message.
- A console health check that failed because the console was down for a reason of its own (a restart, the network) is not a code break: say so in your last message and push nothing.
- Never open, merge or close a PR. Never push to `{{base}}`. Never force-push.
- Never skip, disable, loosen or delete a failing check or test to get it green, unless the test itself is what is wrong; then say exactly why in the commit message.
- One session, no sub-agents. Opus or Fable only. Heavy steps (npm/vite builds, Playwright, the smoke test runs) go through `node framework/cli/agent-slots.mjs heavy -- <cmd>`.
- If you cannot find a fix, push nothing and end the session; say what you found in your last message.

## The failing smoke checks (output tails)

{{output}}
