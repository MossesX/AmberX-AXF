# Lander: a CI fail's fix goes out as its own PR (lander-ci-fail-fix-goes-out-own-pr)

Built Nov 30 2026 on Fable, branch `claude/lander-ci-fail-fix-goes-out-own-pr`, 17 steps (16 ticked; s14's upload to
UI Review is still owed, see "Open"). Contract: `framework/spec/LANDING-LINE.md`, `framework/spec/GATE.md`
(fixed-by-pr). Doc: `_claude/memory/docs/ci-skip-gate.md` ("Red CI"). <!-- axf-plugin:gate -->

## What Brett asked

Brett, Nov 30 2026 (voice): "a build runs CI once. If that CI fails, the lander does NOT push fixes onto the build own
branch and rerun CI there. Instead a fix session makes the fix as its own small PR (its own branch off main, only the
fix), runs CI once on that, and merges it by itself. Then the original build lands on top without another full rerun
of the failing cycle. A fix PR that fails gets another fix session, same way, until it works; never a hand fix, never
a skip." Also: show the fix PR linked to the original build in the orchestrator and Plan Studio, keep the rule of PR
1042 (no CI re-run on a real failure without a fix), install on the VPS on landing.

## What it does now

1. A build's one CI run is red. The lander pushes nothing onto the build's branch and never runs CI on it again.
2. It opens a fix build: its own record (`fixFor`), linked on the original (`fixPrs[]`), on branch `fix/<build>-<n>`
   cut from main. The fix build's ID comes from the one maker on the VPS (build-id@1), usually `fix-<build>-<n>`.
3. A fix session starts from `deploy/lander/fix-brief.md`: only the failing checks, on the fix branch, no feature work.
4. The fix build lands by itself, ahead of builds that have not started: one CI run, merged with its head pinned.
5. Red fix: its PR is closed, the fix build archived, attempt n+1 goes out off main. No cap. Attempts wait the
   lander's backoff. From the third attempt it is on the systems check.
6. Fix on main: main is merged into the original, CI is started once on the merged head, and only the checks that
   were red are read. Green: merged with the verdict `fixed-by-pr`. Red again: the next fix attempt.
7. A session that never starts, crashes or ends with nothing: the same attempt is started again after the backoff.

The fix session on the PR branch stays for two things only: a code conflict with main, and failing build rules.

## How each feature is reached

| Feature | REST | MCP | CLI | Voice | Deep link |
| --- | --- | --- | --- | --- | --- |
| A build's fix PRs (chain, state, PR links) | `GET /api/plugins/build-orchestrator/fix-prs/<build>` | `build_orchestrator_fix_prs` | `orchestrator.mjs fix-prs <id>` · `axf build-orchestrator fix-prs --build <id>` · `node deploy/lander/fix-pr.mjs status <build>` | `build.fixPrs` ("fix PRs of …") | `row:<build>/fix-pr:<n>` (address `row:<build>/step:fix-pr-<n>`) | <!-- axf-plugin:build-orchestrator -->
| Open a build's fix PR on its row | console action `build-orchestrator.fix-prs:<build>[/<n>]` (POST console action) | `build_orchestrator_action_fix_prs` | `axf build-orchestrator action-fix-prs --args <build>/<n>` | `build.fixPrs` | `console_show row:<build>/fix-pr:<n>` | <!-- axf-plugin:build-orchestrator -->
| How a row shows its fix PRs (chip, chain, dot) | console action `build-orchestrator.fix-pr-layout:<look>` | `build_orchestrator_action_fix_pr_layout` | `axf build-orchestrator action-fix-pr-layout --args <look>` | "show fix PRs as chain" (the same action) | `function:build-orchestrator.fix-pr-layout` | <!-- axf-plugin:build-orchestrator -->
| A plan's fix PRs (Plan Studio 2.0) | `GET /api/plugins/plan-studio-2/fix-prs/<item>` | `plan_studio_2_fix_prs` | `tree.mjs fix-prs <item>` · `axf plan-studio-2 fix-prs --plan_id <item>` | `plan.fixPrs` ("fix PRs of the … plan") | `action:plan-studio-2.fix-prs:<item>` | <!-- axf-plugin:plan-studio-2 -->
| The landing line with every fix chain | `GET /api/plugins/merge-queue-view/queue` (rows carry `fixPrs`, `fixState`, `fixFor`) | `merge_queue_view_queue` | `node framework/cli/landing-line.mjs status` · `node deploy/lander/run.mjs line` · `queue.mjs` | "open the merge queue" | `view:merge-queue` | <!-- axf-plugin:merge-queue-view -->
| Every fix chain | lander status (`fixChains`): `GET /api/plugins/gate/auto-lander` | `gate_auto_lander_status` | `node deploy/lander/fix-pr.mjs list [--open]` · `node framework/cli/landing-line.mjs fixes` | "lander status" | `view:gate/tab:gate.tabs=auto-lander` | <!-- axf-plugin:gate -->
| Start the next fix attempt now (skip the backoff) | `POST /api/plugins/gate/auto-lander/retry/<build>` (the systems check item's Fix) | `gate_auto_lander_retry` | `node deploy/lander/run.mjs retry <build>` | "retry <build>" | systems check item `gate-auto-lander` | <!-- axf-plugin:gate -->

Every read answers the same record (`fix-prs@1`). Nothing in the UI changes a fix PR: the lander writes those records.

## Where it lives

| Part | File |
| --- | --- |
| The records and names (pure) | `framework/core/fix-pr.mjs` (+ `.d.mts`) |
| The line's states and transitions (pure) | `framework/core/landing-line.mjs`, `framework/schemas/landing-line.json`, fixture `landing-line-fix-pr.json` |
| The gate verdict `fixed-by-pr` | `framework/core/gate-rules.mjs`, fixture `gate-rules.json` |
| builds@1: `fixFor`, `fixPrs[]`, `landing.onFix` | `framework/plan/builds-store-core.mjs`, `framework/core/pipeline-status.mjs`, `framework/schemas/builds.json` |
| The lander: open, sync, status, list | `deploy/lander/fix-pr.mjs` |
| The lander: the flow | `deploy/lander/run.mjs`, `lander-core.mjs` (`mayRunCi`, the line order), `ci-skip.mjs` (`fixedByVerdict`), `git.mjs` (the fix's version wins) |
| The fix session | `deploy/lander/fix-brief.md`, `deploy/lander/fix-session.mjs` |
| Install on landing | `framework/deploy/axf-deploy.sh` `axf_lander_install` (run by `deploy/install-console.sh`) |
| Orchestrator UI and API | `apps/console-web/plugins/build-orchestrator/` (`web/StatusTable.tsx`, `web/status-table-core.mjs`, `orchestrator.mjs`, `server/__init__.py`) | <!-- axf-plugin:build-orchestrator -->
| Plan Studio 2.0 | `apps/console-web/plugins/plan-studio-2/` (`web/build-panel.tsx`, `web/live-core.mjs`, `tree.mjs`) | <!-- axf-plugin:plan-studio-2 -->
| Merge queue view, line CLI | `apps/console-web/plugins/merge-queue-view/`, `framework/cli/landing-line.mjs` | <!-- axf-plugin:merge-queue-view -->
| Systems check | `apps/console-web/plugins/gate/server/auto_lander_health.py` (fix chains at the third attempt) | <!-- axf-plugin:gate -->

## Checks run (all green on the merged tree)

`check-landing-line` (41), `check-gate-rules` (46), `check-builds-store` (76), `check-pipeline-status` (273),
`check-pipeline-2`, `check-ci-skip`, `check-ci-skip-flow`, `check-main-hold`, `check-done-means-merged`,
`check-auto-lander`, `check-build-id`, `check-build-id-makers`, `check-theme`, `check-controls`, `check-toolbars`,
`check-console-control`, the lander tests (205, of which `fix-pr.test.mjs` 19 and one store-contract test through the
real normaliser and guards), the expected-state tests (43), the plugin-commands runner and registry check, and the
tests of the orchestrator, Plan Studio 2.0, the gate's lander routes and the merge queue view. The console builds
(`tsc --noEmit` and `vite build`) in a scratch worktree re-baked the way CI does it.

## Choices made (nobody was asked)

- **Code that only the build has.** A fix off main cannot edit a file main does not have. The brief tells the session
  to take such a file from the failed head, fix it and commit it whole; when main is merged into the build, a file the
  fix PR changed takes the fix's version. Any other conflict is a conflict fix on the branch, as before.
- **"Only the checks that were red".** The CI workflow has no per-check dispatch, so the original's one run on the
  merged head starts whole. The lander reads only the red checks, merges as soon as they are green and cancels what
  still runs. It never starts a second run on that head.
- **No cap, but not hot.** Attempts and restarts wait the lander's backoff (2, 4, 8 … 30 minutes).
  `node deploy/lander/run.mjs retry <build>` (the systems check's Fix) makes the next one due now.
- **The deep link.** `fix-pr` is not an address kind in console-control@1. `row:<build>/fix-pr:<n>` is read as
  `row:<build>/step:fix-pr-<n>` by the console and its control API. No new kind was added.
- **A fix build that fails any other way** (build rules, a clash with main, out of tries) is closed the same way as a
  red one: nothing is ever fixed on a fix's branch.
- **The store's status line.** A build that waits for its fix PR says so ("Fix PR open", "Fix pending", "Fix landed")
  and names the fix build it waits for. Its status stays `failed` in the contract.

## Taken in from main while it was built

Two rules of the same day landed on main first and the flow follows them:

- **build-id@1** (one build ID, made on the VPS). The lander makes no ID. It asks the one maker for every fix
  build's ID (`requestBuildIdSync`, words `Fix <build> <n>`); the fix build gets its plan in Plan Studio with it.
- **The VPS watchdog keeps no allowed list.** Steps s6 and s15 asked for `expected-state.mjs launch --why` per fix
  session and a standing `axf-fix-*` entry. Both commands are retired on main (code `retired`), so neither is done:
  a fix session is named after its fix build and belongs to that open build.

## Open

- **s14: the UI Review item is not uploaded.** The three looks (chip, chain, dot) ship as badge assets in
  `apps/console-web/plugins/build-orchestrator/assets/badge/fix-pr-chip-*.json` and the pictures (real screens,
  desktop and phone) are in `_claude/builds/reports/shots/lander-ci-fail-fix-goes-out-own-pr/`. `review.mjs submit
  --console` needs `AXF_CONSOLE_URL` and `AXF_TOKEN`; this session had neither, so the item exists nowhere Brett can
  see it. From a shell that has the console env:

  ```
  D=_claude/builds/reports/shots/lander-ci-fail-fix-goes-out-own-pr
  node apps/console-web/plugins/ui-review/review.mjs submit --name "Fix PR chip on a build row and card, and on its plan" \
    --app console-web --screen build-orchestrator --group "Lander CI fail fix goes out as its own PR" --kind plugin \
    --build lander-ci-fail-fix-goes-out-own-pr --step s14 --branch claude/lander-ci-fail-fix-goes-out-own-pr \
    --shots $D/fix-pr-plan-studio-desktop.png,$D/fix-pr-plan-studio-phone.png --choices $D/choices.json --console
  ```

  Then tick s14. Until then the build is not complete and does not land.
- **`claude-sync sync` was not run** from the build worktree (it has never synced: the edited rule files would be
  held as conflicts and unrelated files moved). The host's hub-sync service syncs the VPS checkout every 5 minutes,
  so the hub gets the new rule with the landing.
- **Not exercised on the live VPS.** The flow is tested end to end against a real git remote and a faked GitHub and
  session launcher. The real pieces it has not run with: `deploy/claude-headless.sh` starting a fix session, the
  one maker being asked by the lander, and a real red CI. The first red CI after landing is the live test.
- **Kotlin twins** of `fix-pr.mjs` and the new landing-line states are deferred gaps (`framework/spec/PORTING.md`).
- **Seen, not caused by this build:** `node apps/console-web/plugins/build-orchestrator/test.mjs` fails on main as
  well (its "repo store" case finds no orchestrator builds in the repo snapshot); `axf validate` reports the same 20
  errors on main; the store's `normLanding` does not keep `landing.ciSkip` or `landing.repulled`, which the lander
  writes for the CI skip gate (they survive only in the in-memory test store). <!-- axf-plugin:build-orchestrator -->
