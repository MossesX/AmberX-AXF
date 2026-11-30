# CI skip gate, the hold on main, the re-pull (ci-skip@1, main-hold@1) <!-- axf-plugin:gate -->

Build `ci-skip-gate`, Nov 28 2026. Three rules, all Brett's (voice, Nov 28 2026):

1. "a gate/rule (watchdog or lander gates) that decides when a build may merge without CI. Starting rules: docs-only
   changes, and a build whose only CI failure is on its last step (like PR 945). If main goes red after a skip, fix
   forward with a Fable session. Skips are decided case by case for now; rules can grow later."
2. "Main has to pass CI before anything else gets built or merged. After a CI skip, nothing new builds or lands until
   main is green again."
3. "Once main is patched, every open build and branch re-pulls (merges) main before it continues building or lands."

CI stays the rule. The gate names the few cases where a build may land without it; the hold and the re-pull are what
cover that bet on main.

## The flow

```
build complete ─▶ lander: one PR, main pulled in, CI
                     │
                     ├─ CI green ───────────────────────────────▶ merge (as always)
                     └─ no CI result / red ─▶ CI skip gate (never for a fix build or a build with a fix PR)
                           ├─ no rule matches ──────────────────▶ CI decides: red = a fix PR off main (below)
                           └─ a rule matches (ask) ─▶ Brett decides in the console, for this head
                                 ├─ deny ───────────────────────▶ CI decides
                                 └─ approve ─▶ merge without CI ─▶ HOLD on main (watching)
                                                   ├─ CI on main green ─▶ clear
                                                   └─ CI on main red ──▶ Fable fix-forward (only build let through)
                                                         └─ green on a new commit ─▶ patched
                                                               └─ every open build merges main ─▶ clear
```

### 1. The gate: may this build land without CI

- The lander never decides. It gathers the build (steps in order, PR, head), the files changed against main, each
  step's files and the CI runs on the head, and asks the engine (`evaluateCiSkip`). The answer is `skip`, `ask` or `no`.
- Starting rules:
  - `docs-only`: every changed file is docs (`*.md` and the like outside `.github/`, non-code files under `_claude/`
    or a `docs/` folder). One file of any other kind (code, schema, fixture, workflow, asset, unknown) ends it.
  - `last-step-only-failure`: the build has at least two steps, CI has finished for this head, every earlier step has
    a passed check of its own and no red run, and every red check fails only on files the last step changed and no
    earlier step changed. This is PR 945.
- Both rules are `ask`: skips are decided case by case. The build waits in `ci-skip-ask` until Brett answers with his
  own signed-in click in the console. The console token, sessions, agents, MCP, the CLI and voice are refused. A rule
  moved to `auto` in the settings decides by itself.
- A decision is one record (ci-skip-record@1) and holds for one head only: a new push needs a new decision.
- Whatever cannot be read counts against the skip: no changed files, no runs, a failure no file can be tied to, a rule
  that throws. Then CI decides, as always.
- Rules can grow: a new rule is a row in the registry (`CI_SKIP_RULES`) and an entry in the `ciSkip` settings.

### 2. The hold: main is green before anything else builds or lands

- The moment a skip merges, the lander records it (`main-hold.mjs skip <build> --pr <n> --sha <merge sha>`) and the
  hold is `watching`.
- While it holds (`watching`, `red`, `fixing`): the dispatcher starts no build and hands out no next step, the lander
  merges nothing. Both ask `main-hold.mjs blocks building|landing` (exit 0 = free, 4 = held). A step already running
  finishes; its branch cannot land. A held build keeps its place in the Queue.
- CI on main green on a commit that contains the skip: `clear`.
- Any red main holds, with or without a skip on record.

### 3. Fix forward, on Fable

- CI on main red: `tick` starts ONE fix-forward session on Fable through `deploy/claude-headless.sh` (it takes an
  agent slot), on branch `claude/fix-forward-<pr>-<attempt>` cut from main. Its brief names the red run, the skipped
  PR and the rule "fix forward, do not revert". It is the only build the hold lets start and land.
- The skip is never reverted.
- 3 attempts at most. After that no further session starts, the hold stays, and a systems check banner item asks for
  a hand. A green main from a hand's fix releases the hold like any other green.
- A green re-run of the same red commit (a flake) clears with no re-pull. Green on a new commit is a patch.

### 4. The re-pull: everything merges the patched main

- Once main is patched, every open build and branch owes a merge of main before its next step starts or it lands.
  Not owed by: the fix-forward itself, closed builds, builds queued with no branch yet, branches cut after the patch,
  and builds that already merged it.
- `deploy/claude-headless.sh` runs `main-repull.mjs apply <build>` before it starts or resumes a session on a build
  branch. The lander holds a build that still owes the merge.
- Conflicts: the merge is left in progress in the worktree, the build gets a note, and the session's brief starts with
  "Resolve the merge of main first." The session resolves and commits it before anything else; the next `apply`
  records it.
- When no open build owes the merge, the hold settles from `patched` to `clear`.

## Red CI: the fix goes out as its own PR (fix-pr@1, Nov 30 2026)

Brett, Nov 30 2026 (voice): "a build runs CI once. If that CI fails, the lander does NOT push fixes onto the build own
branch and rerun CI there. Instead a fix session makes the fix as its own small PR (its own branch off main, only the
fix), runs CI once on that, and merges it by itself. Then the original build lands on top without another full rerun
of the failing cycle. A fix PR that fails gets another fix session, same way, until it works; never a hand fix, never
a skip."

```
build's one CI run red ─▶ fix build (id from the one maker, usually fix-<build>-<n>; branch fix/<build>-<n> off main)
        │                       ├─ its session ends with commits ─▶ lands by itself: one CI run, merged, head pinned
        │                       │        ├─ green ─▶ fix on main ─▶ main merged into the original
        │                       │        │                              └─ only the checks that were red are read
        │                       │        │                                   ├─ green ─▶ merged (fixed-by-pr)
        │                       │        │                                   └─ red   ─▶ fix attempt n + 1
        │                       │        └─ red ───▶ its PR closed, attempt n + 1 off main (no cap)
        │                       └─ no session / nothing to land ─▶ the same attempt is started again (backoff)
        └─ nothing is pushed onto the build's branch; CI is not run on it again
```

- No CI re-run on a real failure (PR 1042) stays: `L.mayRunCi` allows a run on a red build only on the head main was
  merged into after its fix landed. An infra error with no test output is still re-dispatched once per head.
- No skip: the CI skip gate answers `no` for a fix build and for a build with a fix PR, and the lander does not ask it.
- No hand fix: a commit pushed onto the red build's branch starts no CI and lands nothing.
- The chain has no cap. Attempts and restarts wait the lander's backoff. From the third attempt the chain is on the
  lander status (`fixChains`) and the systems check item of the lander; Fix there starts the next attempt now.
- A file both the fix PR and the build changed takes the fix's version when main is merged into the build.
- The fix build is a hand build (`hand`): the dispatcher never starts it. Its build ID comes from the one maker on the
  VPS (build-id@1; the lander asks with `Fix <build> <n>`, the answer is usually `fix-<build>-<n>`), and its session is
  named after it (`axf-<fix build id>--<agent>`), so the VPS watchdog sees it belongs to an open build.
- States a build shows: Fix pending, Fix PR open, Fix landed, Landing on the fix (`ci-red` is a fix attempt that was red).

| Read it | How |
| --- | --- |
| A build's fix PRs | `node deploy/lander/fix-pr.mjs status <build>` · `orchestrator.mjs fix-prs <id>` · `GET /api/plugins/build-orchestrator/fix-prs/<build>` · MCP `build_orchestrator_fix_prs` · voice `build.fixPrs` · deep link `row:<build>/fix-pr:<n>` | <!-- axf-plugin:build-orchestrator -->
| A plan's fix PRs | `tree.mjs fix-prs <item>` · `GET /api/plugins/plan-studio-2/fix-prs/<item>` · MCP `plan_studio_2_fix_prs` · voice `plan.fixPrs` | <!-- axf-plugin:plan-studio-2 -->
| The line with every chain | `node framework/cli/landing-line.mjs status` · `node deploy/lander/run.mjs line` · the Merge queue view |
| Every chain | `node deploy/lander/fix-pr.mjs list [--open]` |

Parts: `deploy/lander/fix-pr.mjs` (open, sync, status, list), `deploy/lander/fix-brief.md` (the session's brief),
`deploy/lander/fix-session.mjs` (its launch), `deploy/lander/ci-skip.mjs` (`fixedByVerdict`), `framework/core/fix-pr.mjs`
(the records). Spec: `framework/spec/LANDING-LINE.md`, `GATE.md` (fixed-by-pr). Tests: `deploy/lander/test/fix-pr.test.mjs`.

## Commands

| Command | What it does |
| --- | --- |
| `node framework/cli/main-hold.mjs status [--json]` | The hold in one line (JSON: the whole record, `needsHand` included). |
| `node framework/cli/main-hold.mjs tick [--json]` | Reads CI on main, moves the hold, starts the fix-forward when main is red and no session is on it. |
| `node framework/cli/main-hold.mjs blocks building\|landing [--build <id>]` | Exit 0 = free, 4 = held; the reason is printed. |
| `node framework/cli/main-hold.mjs skip <build> --pr <n> --sha <merge sha>` | A build landed without CI: the hold starts. The lander's call. |
| `node framework/cli/main-hold.mjs repull-needed <build>` | Exit 4 = this build merges main first. |
| `node framework/cli/main-hold.mjs repulled <build>` | Records that the build merged the patched main. |
| `node framework/cli/main-repull.mjs check <build> [--worktree <dir>] [--step <id>]` | Exit 0 = nothing owed, 4 = the merge is owed. |
| `node framework/cli/main-repull.mjs apply <build> [--worktree <dir>] [--step <id>]` | Fetches and merges `origin/main` when owed, then records it. Exit 5 = conflicts, left for the session; 1 = could not be tried. |

A session reads `status` and waits. `skip`, `repulled` and the hold's state file are the pipeline's: a session never
starts, clears or edits a hold, and never approves a skip.

Switches (host environment): `AXF_LANDER_CI_SKIP=off` (no gate), `AXF_LANDER_MAIN_HOLD=off` (no hold at the lander),
`AXF_PIPELINE_MAIN_HOLD=off` (no hold at the dispatcher), `AXF_MAIN_REPULL=off` (no re-pull at launch),
`AXF_MAIN_HOLD_WATCH=always` (`tick` reads CI on main with no hold on as well).

## Where things live

| Part | File |
| --- | --- |
| Skip decision engine (pure) | `framework/core/ci-skip.mjs` |
| Hold engine (pure) | `framework/core/main-hold.mjs` |
| Hold driver (state, GitHub, the fix-forward session) | `framework/cli/main-hold.mjs` |
| Re-pull | `framework/cli/main-repull.mjs`, called by `deploy/claude-headless.sh` |
| Lander side (inputs, records, the hold calls) | `deploy/lander/ci-skip.mjs`, `deploy/lander/run.mjs` |
| Dispatcher side (no new build during a hold) | the build orchestrator's `pipeline.mjs` <!-- axf-plugin:build-orchestrator --> |
| Console (records, the hold, Brett's decision, systems check, alerts) | the gate plugin's `server/ci_skip.py` |
| Settings | `ciSkip` in the gate rule set (gate-rule-set@1): `enabled`, `rules.<id>.decide`, `holdMainUntilGreen`, `fixForwardModel`, `repullAfterPatch` |
| Data | `<projects>/amberx-axf/_data/ci-skip/main-hold.json` (the hold), `…/ci-skip/skips/<id>.json` (the records) |

Console API (under `/api/plugins/gate`): `GET ci-skip/skips`, `GET ci-skip/hold`, `GET ci-skip/rules`,
`POST ci-skip/decide {id, decision: approve|deny}` (a person only). Systems check items: `gate-ci-skip-main` (red
while main is red after a skip) and `gate-ci-skip-waiting` (amber while a skip waits for Brett).

## Specs

| Contract | Spec | Check |
| --- | --- | --- |
| ci-skip@1, ci-skip-record@1 | `framework/spec/CI-SKIP.md` | `node framework/spec/check-ci-skip.mjs` |
| main-hold@1 | `framework/spec/MAIN-HOLD.md` | `node framework/spec/check-main-hold.mjs`, `check-main-hold-cli.mjs`, `check-main-repull.mjs` |
| gate-rule-set@1 `ciSkip` section | `framework/spec/GATE.md` | `node framework/spec/check-gate-rules.mjs` |

Kotlin twins of both engines are deferred gaps (no new Android or Kotlin work).
