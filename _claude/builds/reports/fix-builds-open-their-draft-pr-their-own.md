# Fix builds open their draft PR on their own fix branch (fix-builds-open-their-draft-pr-their-own) — Dec 2 2026

Brett's standing overnight rule (Nov 30 2026): "Fix problems yourself; never leave something broken. Never fix CI
failures by hand: hand them to a fix session or fix build."

Branch `claude/fix-builds-open-their-draft-pr-their-own`, PR #1057. Steps s1–s2 on Opus, s3 on Fable.

## What was broken

The orchestrator opened every build's draft PR on `lander/<id>`. A fix build is different: the lander cuts its branch
`fix/<build>-<n>` off main (`deploy/lander/fix-pr.mjs`) and the fix session pushes there. The draft PR on
`lander/fix-<build>-<n>` therefore never received the fix commits, and the lander's `ownPr()` looked at a branch
without a PR. Fix builds could not land by themselves, which is the whole point of handing red CI to them.

## What changed

| Part | Where | What it does |
|---|---|---|
| PR branch | `apps/console-web/plugins/build-orchestrator/pipeline2.mjs` `prBranch()` | A build with `fixFor` and its own branch (not `lander/…`) gets its PR on that branch. Every other build stays on `lander/<id>`; a fix build without a branch falls back to `lander/<id>`. |
| No start commit on a fix branch | same file, `seedsStartCommit()`, `openDraftPr()` | The empty `[skip ci]` start commit is only pushed to `lander/<id>`. A missing fix branch is never recreated at main (the session's push must stay a fast-forward); the PR is opened on a later try (`DRAFT_PR_RETRY_MS`, 5 min). |
| Plain reason for an empty branch | `openDraftPr()` | GitHub's 422 "No commits between" becomes "no commits ahead of main yet: the PR is opened once the first one is pushed" and is retried. |
| Tests | `test/p2-sync.test.mjs` | `prBranch` for a build, a build with its own branch, a fix build with and without a branch; `seedsStartCommit`; `openDraftPr` + `readyDraftPr` ask the PR command for `fix/alpha-1`. |

## Tests

Run on the branch after merging main (Dec 2 2026):

- `node test/p2-sync.test.mjs` 87/87
- `node test/p2-flow.test.mjs` 56/56
- `node test/p2-actions.test.mjs` 41 passed
- `node test/p2-status-contract.test.mjs` 53/53
- `node framework/spec/check-done-means-merged.mjs` 417/417

## API and UI

No UI, setting or action was added or changed: this is the orchestrator's own PR step. Its existing switches are
unchanged (`AXF_P2_DRAFT_PR=off`, `AXF_P2_DRAFT_PR_CMD` for tests). The PR a fix build gets shows where every build's
PR shows (build record `pr`, Builds page, `orchestrator.mjs`, MCP).

## Not done / notes

- Not verified against a live red-CI fix build on the VPS: the next fix build the lander opens is the live check. Its
  build notes should read "Draft PR #N" with head `fix/<build>-<n>`.
- No Android or Kotlin twin: the orchestrator is console-side only.
