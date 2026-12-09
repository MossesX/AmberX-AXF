# Fix CI: {{title}} (fix attempt {{attempt}})

Fix build `{{fixBuild}}` for build `{{original}}`{{prLine}}. You run headless on {{model}}; nobody is watching.

Brett's rule (Nov 30 2026, verbatim): "{{said}}"

Rule 15 (Dec 7 2026) replaces the last sentence of that rule. A fix starts right away, lands before its build while the line holds, and gets ONE attempt: this session is it. A fix that fails is not followed by another one: `{{original}}` is marked `failed` with the reason and Brett's phone is pinged once.

## What failed

Build `{{original}}` ran CI once and it was red on `{{failedHead}}`.

Failing checks:
{{failedChecks}}

{{why}}
{{earlier}}
## Where you work

- Branch: `{{branch}}`, cut from `{{base}}`. Worktree: `{{worktree}}`. This is the fix's own branch and the head of its own small PR: the lander opens the PR on exactly this branch, so only what is pushed to `{{branch}}` reaches CI and the merge.
- Push only to `{{branch}}`. Never create, rename or push another branch for the fix (no `lander/…`, no `claude/…`, no second `fix/…`). `node deploy/lander/fix-pr.mjs branch {{fixBuild}}` prints the branch if you need to check it.
- Never commit to, push to or check out `{{originalBranch}}` (the build's own branch). The lander pushes nothing onto it either.
- The failed head is there to read, never to merge: `git fetch {{remote}} {{failedHead}}`, then `git diff {{remote}}/{{base}}...{{failedHead}} --stat` shows what the build changes, and `git show {{failedHead}}:<path>` shows a file as the build has it.

## What to do

1. Reproduce the failing checks. Read the log below first; run the same check locally, against the failed head when the failure needs the build's code (a scratch worktree: `git worktree add --detach ../{{fixBuild}}-repro {{failedHead}}`, remove it when done).
2. Fix only what makes those checks red. Commit the fix on `{{branch}}`.
   - Where the cause is in code `{{base}}` already has (a shared module, a check, a fixture, a generated file, a test that is wrong), fix it there.
   - Where the cause is in a file only the build has, or that the build changed, take that file from the failed head (`git checkout {{failedHead}} -- <path>`), fix it, and commit it whole. When the build lands on top, the lander takes your version of every file this PR changed.
3. Make sure the fix stands by itself: the checks that were red pass on `{{branch}}` as it is, because this PR gets one CI run of its own and must be green on it. There is no second fix after a red run, so run them, and the checks of every file you touched, before you push.
4. Push: `git push {{remote}} HEAD:{{branch}}` (that branch and no other). Then end the session: the launcher hands the build to the lander.

## Rules

- Only the fix. No feature work, no refactors, no unrelated changes, no version bumps, no new steps.
- Only the failing checks above. Another check that is red on `{{base}}` is not yours: leave it and say so in your last message.
- Never open, merge or close a PR. Never push to `{{base}}`. Never force-push. The lander opens this branch's PR, runs CI on it once and merges it ahead of `{{original}}`, which keeps its place in the line meanwhile; then `{{original}}` lands on top.
- Never skip, disable, loosen or delete a failing check or test to get it green, unless the test itself is what is wrong; then say exactly why in the commit message.
- One attempt (rule 15). If this fix's CI run is red, the lander closes this PR and stops: no further fix is opened, `{{original}}` is marked `failed` with the reason and Brett gets one phone alert. There is no fix by hand and no skip.
- One session, no sub-agents. Opus or Fable only. Heavy steps (npm/vite builds, Playwright) go through `node framework/cli/agent-slots.mjs heavy -- <cmd>`.
- If you cannot find a fix, push nothing and end the session; say what you found in your last message, in one plain line first: it is the reason Brett reads. A fix that ends with nothing has failed: `{{original}}` stops the same way.

## The failing log (tail)

```
{{log}}
```
