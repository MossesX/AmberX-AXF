# orchestrator-api-rule-in-every-brief-plan-studio (retry 1, Nov 30 2026)

Brett (Nov 12): every brief carries "everything comes with an API"; every build gets a stepped plan in Plan Studio,
and Plan Studio stays in sync with future builds.

## Where each part stands

- **API rule in every brief**: on main already. The text is `API_RULE` (`build-orchestrator/web/orchestrator-core.mjs`),
  delivered through the build rules store (rule `api-everything`, brief block `api`). It is in the phase brief, the
  step brief (`pipeline.mjs stepBriefFor`) and the split prompt (`pipeline-core.mjs`).
- **Gap fixed in this PR**: once every step of a build was ticked, `brief()` returned just "Build … is complete." and
  dropped the Look and API lines. Sessions started then (the retry ladder landing a build, a CI fix) got no API rule.
  The completed brief now keeps both lines. The test is in `pipeline.test.mjs`.
- **Plan Studio stepped plans, in sync**: PR #396 built this for Plan Studio 1.0 (`build-mirror@1`, every build copied
  into a plan). It was closed without merging, and Plan Studio 1.0 was removed (`644dfa4d7`). Brett, Nov 16: "I don't
  want anything synced with Plan Studio, I want it all cleared out." Plan Studio 2.0 is built on that. The tree starts
  empty, nothing is copied into it, and a plan sent to the orchestrator reads its build's steps and statuses from the
  builds store on every read. Its `build-hook.mjs` brings the plan in line on each store change. So any plan that
  becomes a build stays in sync with it. Copying every build into Plan Studio would undo Brett's later call, so that
  was not rebuilt.

## Not done here

- `build-orchestrator/test.mjs` "repo store: orchestrator builds are valid" fails on main too. It reads the repo's
  synced `_claude/builds/store.json` snapshot, so the failure is not from this change.
