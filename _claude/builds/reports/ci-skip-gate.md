# CI skip gate (ci-skip-gate): Nov 28 2026

Brett's ask (voice, Nov 28 2026), three rules:

1. "A gate/rule (watchdog or lander gates) that decides when a build may merge without CI. Starting rules: docs-only
   changes, and a build whose only CI failure is on its last step (like PR 945). If main goes red after a skip, fix
   forward with a Fable session. Skips are decided case by case for now; rules can grow later."
2. "Main has to pass CI before anything else gets built or merged. After a CI skip, nothing new builds or lands until
   main is green again."
3. "Once main is patched, every open build and branch re-pulls (merges) main before it continues building or lands."

Pipeline 2.0 build `ci-skip-gate`, 13 steps, one branch per step (`claude/ci-skip-gate--s<n>`), landed by the lander
as one PR. This report is step s12 (tests and report). Step s13 (CI runs only in the lander's pre-merge pass) was
still running when this was written and is not covered here.

## What was built, per step

| Step | Part | Where | What it does |
|---|---|---|---|
| s1 | Engine `ci-skip@1` | `framework/core/ci-skip.mjs`, spec `framework/spec/CI-SKIP.md`, fixture `fixtures/ci-skip.json`, `check-ci-skip.mjs` | Pure. `evaluateCiSkip({ build, changedFiles, stepFiles, ciRuns, settings })` → `{ verdict: skip / ask / no, rule, reasons }`. The rule registry (`CI_SKIP_RULES`, open: a rule is one more row), `classifyFile`, the skip record (`normSkipRecord`, `recordAllows`). |
| s2 | Engine `main-hold@1` | `framework/core/main-hold.mjs`, spec `framework/spec/MAIN-HOLD.md`, fixture `fixtures/main-hold.json`, `check-main-hold.mjs` | Pure. One record says whether main is trusted: `clear → watching → red → fixing → patched → clear`. `mayBuild` / `mayLand`, `fixForwardPlan`, `needsRepull`, `markRepulled`, `settle`. |
| s3 | Storage | `services/axf-data/tables.py` (`ci_skips`, `main_hold`), `framework/schemas/data-store-paths.json`, `data-store.mjs` | data-store@1 namespace `ci-skip`: keys `ci-skip/skips/<id>.json` and `ci-skip/main-hold.json`. No JSON data file in the repo. |
| s4 | Settings | `framework/core/gate-rules.mjs`, `schemas/gate-rules.json`, `gate-rule-set.schema.json`, `GATE.md` | The gate rule set (gate-rules@1) carries a `ciSkip` section; a rule set saved before it existed gets the defaults on read. |
| s5 | Hold driver | `framework/cli/main-hold.mjs`, `check-main-hold-cli.mjs` | Owns the one state document, GitHub, the clock and the fix-forward session: `status`, `skip`, `tick`, `blocks building / landing`, `repull-needed`, `repulled`. Exit 0 = free, 4 = held / owed. |
| s6 | Lander | `deploy/lander/ci-skip.mjs`, `deploy/lander/run.mjs`, `test/ci-skip.test.mjs` | Every tick: the hold ticks first; while main is held only the fix-forward build lands. CI not green → the gate is asked: `skip` merges pinned to the head without waiting, `ask` waits in `ci-skip-ask` for a decision. After a skip merge: `main-hold skip`. A build that owes the re-pull gets main merged before it lands. |
| s7 | Dispatcher | `apps/console-web/plugins/build-orchestrator/pipeline.mjs`, `pipeline2.mjs`, `test/main-hold.test.mjs` | Before a Queue build starts: `main-hold.mjs blocks building --build <id>`. Held: it waits with `held: main is red after a CI skip`, one note per build, no idle alert. |
| s8 | Re-pull | `framework/cli/main-repull.mjs`, `deploy/claude-headless.sh`, `check-main-repull.mjs` | Before a session starts or resumes on a build branch: `apply <build>` merges `origin/main` when owed and reports `repulled`. A conflict is left in progress (exit 5) and opens the session's brief. |
| s9 | Gate plugin, server | `apps/console-web/plugins/gate/server/ci_skip.py`, `routes.py`, `notify.json` | Routes for the hold and the skip records, `ci-skip/decide` (personOnly: Brett's signed-in click), systems-check items (a skip waiting for a decision, main held, needs a hand), notifications. |
| s10 | Gate plugin, screen | `apps/console-web/plugins/gate/web/CiSkipTab.tsx`, `ciSkipState.ts`, help and option assets | Builds → VPS Configuration → CI skip: the hold on main, the skip records, the rule switches. |
| s11 | Rules for Claude | `CLAUDE.md`, `_claude/rules/RULES.md`, `_claude/shared/rules/RULES.md`, `_claude/memory/docs/ci-skip-gate.md`, `decisions.md` | Brett's three rules in the rule files, the reference doc. |
| s12 | Tests and report | `framework/spec/check-ci-skip-flow.mjs`, `.github/workflows/android.yml`, this file | The end-to-end check, five checks registered in CI, the results below. |

## Contracts

### ci-skip@1 (`framework/spec/CI-SKIP.md`)

- Verdicts: `skip` (a matching rule decides by itself), `ask` (a rule matches, a person decides), `no` (CI decides, as
  always). A rule only says "this build qualifies", never that it is safe. Whatever cannot be read counts against the
  skip.
- Rules, in order: `docs-only` (every changed file is docs: `*.md` and friends outside `.github/`, `_claude/**`, docs
  folders; one code, schema, asset or workflow file and it is `no`) and `last-step-only-failure` (CI finished, every
  failure traced to a file only the last step changed, every earlier step has a passed check: the PR 945 shape).
- Skip record `ci-skip-record@1`: `{ id, build, pr, rule, verdict, decidedBy, at, headSha, mainSha, reasons }`, one
  per build and head. A decision holds for one head only: a new head needs a new decision.
- A matching `auto` rule wins over a matching `ask` rule; otherwise the first match in registry order.

### main-hold@1 (`framework/spec/MAIN-HOLD.md`)

| State | Means | Builds / lands | Fix-forward wanted |
|---|---|---|---|
| `clear` | main is green, nothing owed | yes | no |
| `watching` | a CI skip merged, CI on main has not answered | no | no |
| `red` | CI on main failed | no | yes, until the attempts run out |
| `fixing` | a fix-forward session is on it | no (its own build: yes) | no |
| `patched` | green again after red, the re-pull is owed | yes, after the build merged main | no |

- Record: `{ $axf, state, since, skip: { build, pr, mergeSha }, redSha, fix: { session, build, startedAt, attempts },
  patchedSha, repull: { requiredSince, done[] } }`. The driver's document adds `ci` (the run last read) and `history`.
- A run on a commit that does not contain the skip merge proves nothing (`covers: false`). Green while watching →
  clear with no re-pull. Green after red → patched. A green re-run of the red commit itself clears without a re-pull.
- The attempt is put on record before the launch, so two ticks never start two sessions.
- Re-pull not owed by: the fix-forward build, a build already marked, a build on the patched commit, a closed build, a
  build with no branch yet, a branch cut after the patch.

## Settings and defaults

Gate rule set, section `ciSkip` (Builds → VPS Configuration → CI skip; stored in the gate plugin's `rules.json`):

| Setting | Default | Notes |
|---|---|---|
| `enabled` | `true` | Off: the gate answers `no` for every build. |
| `rules.docs-only.decide` | `ask` | `auto` lets the rule decide by itself. |
| `rules.last-step-only-failure.decide` | `ask` | Same. |
| `rules.<id>.on` | `true` | Only an explicit `false` switches a rule off. |
| `holdMainUntilGreen` | `true` | See known gaps: stored and shown, the driver always holds. |
| `fixForwardModel` | `Fable` (or `Opus`) | See known gaps: the driver always launches Fable. |
| `repullAfterPatch` | `true` | See known gaps: the re-pull is always on. |

Driver constants (`framework/cli/main-hold.mjs`): 3 fix-forward attempts per hold, then `needsHand`; a session gone
with no exit on record counts as crashed after 20 min; a session that ended cleanly gets 180 min from its start for
its fix to land and CI to answer; history capped at 200 entries. Switches for a host: `AXF_LANDER_CI_SKIP=off`,
`AXF_LANDER_MAIN_HOLD=off`, `AXF_PIPELINE_MAIN_HOLD=off`, `AXF_MAIN_REPULL=off`, `AXF_MAIN_HOLD_WATCH=always` (any red
main holds, not only after a skip).

## Tests and results

### The flow check (this step)

`node framework/spec/check-ci-skip-flow.mjs [--strict]`: one story through the real lander tick, the real engines,
the real driver CLI (as the lander and the dispatcher call it), the real dispatcher pass and the real re-pull CLI.
Fakes only at the edges: a bare git origin in a scratch folder, a fake GitHub, an in-memory builds store for the
lander, a scratch builds store for the dispatcher, CI on main read from a file, a launcher script that only writes
down what it was asked to start. `AXF_DATA_DIR=off`; no network, no model, nothing written to the checkout or the hub.

1. Docs-only skip: with `docs-only` set to `auto` in the rule set, a docs build lands while CI is still running; the
   record is `skip` by `rule`; the hold is `watching`.
2. The hold blocks: the lander touches no build, the dispatcher starts none; a stale green run changes nothing; green
   on the skip merge → `clear`, no re-pull, both go on.
3. The PR 945 shape: CI red, failure traced to the last step's file → `ask`. The build waits in `ci-skip-ask`; nothing
   is merged, re-run, judged or asked twice; an approval for another head does not count; Brett's approval for this
   head lands it pinned to that head, and the hold starts again.
4. Main red: one fix-forward launch on `claude-fable-5-2` at urgent priority, its brief naming the red run, the
   skipped build and "fix forward, do not revert". Five more ticks: still one launch. Only the fix-forward build gets
   through `blocks building` and `blocks landing`; the lander lands it while every other build waits.
5. Main green on the fix → `patched`. The lander's waiting build gets main merged and lands with the patched commit
   in its head; a session's worktree is merged by `main-repull apply` and recorded; a queued build with no branch
   owes nothing; when none owes the merge → `clear`. One fix-forward launch in the whole story, two skip records.

A part that is not in the checkout is skipped with its file name and what it is; `--strict` (how CI runs it) turns
any skip into a failure, so the whole story always runs on main.

| Where | Result |
|---|---|
| This step's worktree (cut from main, no other step merged) | exit 0, 0 checks, 5 sections skipped, each naming the missing file |
| Same, `--strict` | exit 1, as intended |
| All eleven finished step branches (s1 to s11) merged in a scratch tree, `--strict` | **ok, 97 checks**, about 9 s |

### Checks run on the merged tree (s1 to s11 plus this step)

| Check | Result |
|---|---|
| `check-ci-skip.mjs` | ok, 119/119 |
| `check-main-hold.mjs` | ok, 9606/9606 |
| `check-main-hold-cli.mjs` | ok, 18 |
| `check-main-repull.mjs` | ok, 9 |
| `check-ci-skip-flow.mjs --strict` | ok, 97 |
| `check-gate-rules.mjs` | ok, 43 (38 on main before this build) |
| `check-json-data-writes.mjs` | ok: 217 direct JSON writes in 116 files, none new (4 files below the baseline) |
| `check-data-store.mjs` | ok, 68 |
| `check-no-pipeline-status-file.mjs` | ok |
| `check-settings-sources.mjs` (spec and cli) | **red before this step, ok after** (20/20), see below |
| `check-ci-scope.mjs` | ok, 10 |
| `deploy/lander/test/ci-skip.test.mjs` | ok |
| `build-orchestrator/test/main-hold.test.mjs` | ok, 13/13 |
| `gate/test.py`, `gate/test.mjs` | ok, 71 and 26 |
| `builds-store.mjs verify` | **red, also on main**, see below |

The other `node …` steps of the workflow (93 in all) were run on the merged tree as well. Six failed, and the same
six fail the same way on plain main inside a build session on the VPS (they read the session's own dispatch token
and Claude account, and `check-build-hook.mjs` runs out of memory there): `pipeline.test.mjs`, `claude-login.test.mjs`,
`claude-token-save.test.mjs`, `claude-workers.test.mjs`, `check-agent-slots.mjs`, `check-build-hook.mjs`. Not caused
by this build; CI on the PR is the answer for those.

### Two findings

- **`check-settings-sources` went red with the steps merged** (it passes on each step alone): the key name `rules` is
  kept in `deploy/lander` (the lander's fallback defaults, s6) and `framework/core` (the rule set's defaults, s4).
  They are one file, the gate rule set. Recorded as `sameName.oneStore` in `framework/schemas/settings-sources.json`
  with the reason. That file is outside this step's list; no other step touches it, and without the entry the build's
  one PR fails CI.
- **`builds-store.mjs verify` fails on main**: 4 errors, none from this build. Steps that name a step their build does
  not have: `pipeline-fixes-drop-7-mb-status-file` s15 → `s18`, `autonomous-fixer-watch-page-live-console` s6 →
  `s22` (each reported twice, as a store error and as a dependency error). Left alone: the builds store is not a PR
  branch's to change.

### CI

`.github/workflows/android.yml`, the spec checks step, after `check-gate-rules.mjs`: `check-ci-skip.mjs`,
`check-main-hold.mjs`, `check-main-hold-cli.mjs`, `check-main-repull.mjs`, `check-ci-skip-flow.mjs --strict`.

## Known gaps

- **Nothing closes the re-pull by itself.** `settle` (patched → clear) exists in the engine and the driver, but no
  command and no caller: not the driver's `tick`, the lander, the dispatcher or the watchdog. After a patch the hold
  stays `patched`: nothing is blocked and every build merges main once, but the record never returns to `clear` and
  the Systems check keeps saying a re-pull is owed. The flow check calls the driver's `settle` directly. Wanted: a
  `settle` command fed with the open builds from the store, called from the lander's tick.
- **A build that already has the active place keeps taking steps during a hold.** The dispatcher asks the hold only
  before a build starts; the engine's `blocksBuilding` reads "no new build and no next step". Brett's words are
  "nothing new builds", so this follows them, but the two files disagree and one should be made to say what the
  other does.
- **Three settings are stored and shown but not read.** `holdMainUntilGreen`, `fixForwardModel` and
  `repullAfterPatch` are validated, saved and drawn on the CI skip tab; the driver holds always, launches Fable
  always and the re-pull is always on. Changing them changes nothing yet.
- **Kotlin twin deferred.** No Kotlin port of `ci-skip@1` or `main-hold@1` (Android port on hold, Brett, Oct 21 2026).
  `framework/spec/PORTING.md` says so inside the gate-rules row only; the two engines have no row of their own yet.
- **Rules are decided case by case.** Both starting rules default to `ask`: every skip needs Brett's click until a
  rule is set to `auto`. There are two rules; a new one is one more row in `CI_SKIP_RULES` plus its id under
  `ciSkip.rules`.
- **Failures are traced by file path in the job log.** CI runs once per PR, so the lander reads the one run per step
  from the changed-file paths the failing log names. A failure whose log names no changed path cannot be tied to a
  step and never qualifies for `last-step-only-failure`.
- **The fix-forward was not run for real.** Every test uses a launcher that starts nothing. The first real red main
  after a skip is the first real launch through `deploy/claude-headless.sh`.
- **Step s13** (no CI trigger when a build or step finishes) is not covered by this report or by the flow check.
