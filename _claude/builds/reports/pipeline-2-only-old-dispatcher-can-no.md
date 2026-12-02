# Pipeline 2 only: the old dispatcher can no longer launch a build (pipeline-2-only-old-dispatcher-can-no)

Built Dec 2 2026. This report is written by step s4 (tests and report, Fable, branch
`claude/pipeline-2-only-old-dispatcher-can-no--s4`). The change to `pipeline.mjs` is made by another step of the same
build in its own worktree; s4 did not edit `pipeline.mjs`.

## Why
Brett, Dec 2 2026: "Pipeline 2 is the only thing that may launch a build." Found that day: a build filed with
`pipeline.mjs request` (which files through `orchestrator.mjs act add`) got no `flow`, so it ran on the builds@1
dispatcher in `apps/console-web/plugins/build-orchestrator/pipeline.mjs` `tick()`. That path has no one-at-a-time lock:
its plan showed two launches at once. The test below reproduces exactly that on main (see "Test results").

## What changed
- **The contract (implemented in `pipeline.mjs` by the parallel step):** every new or queued build is
  `flow: "pipeline-2"`; the old launch path refuses; a builds@1 build that is already running finishes, and nothing
  else ever starts on the old path.
- **New test** `apps/console-web/plugins/build-orchestrator/test/pipeline-2-only.test.mjs` (the plugin's tests live in
  `test/`, not `tests/`, and run as plain `node <file>`; the brief said to follow the plugin). Five cases, each on its
  own scratch host (temp store, fake accounts with two free workers, a launcher that only records what it is asked to
  start, a splitter that never calls Claude). Every case runs even when an earlier one fails; exit 1 when any failed.
- **New gate drill case** `legacy-launch` in
  `apps/console-web/plugins/build-orchestrator/test/pipeline-2-only.gates.mjs`. The drill's gate list is in
  `deploy/gate-drill/drill.mjs`, outside this step's files, so the case joins through the drill's own seam
  (`AXF_GATE_DRILL_EXTRA`, `loadExtra`). The same file holds the scratch host (`rig()`) the test shares.

## The contract strings
| What | Value |
|---|---|
| Flow of every new or queued build | `flow: "pipeline-2"` (`P2.FLOW`, `framework/core/pipeline-status.mjs`) |
| The old launch function called directly (`launch()` in `pipeline.mjs`) | returns `{ ok: false, reason: "legacy-dispatcher-retired" }`, no throw, no session |
| Two queued builds with no flow, after one `tick()` | launcher never called; both `flow: "pipeline-2"`, `status: "queued"` |
| A builds@1 build with `status: "running"` and a session | untouched by `tick()`: same status, session, account, run count |
| Gate drill case id | `legacy-launch` |

What the test asserts, case by case:
1. `pipeline.mjs request`, `pipeline.mjs request --queue` and `orchestrator.mjs act add` each file a build with
   `flow: "pipeline-2"`.
2. Two flowless queued builds, two free worker accounts, one `pipeline.mjs tick`: zero launcher calls (never two at
   once), `launched` and `plan.launches` empty, both builds `pipeline-2` and still `queued`; a second tick starts no
   build session on the old path either.
3. `launch(build, { account, model })` answers `{ ok: false, reason: "legacy-dispatcher-retired" }`, the launcher is
   never called, the build is still queued.
4. A flowless build planted as `running` with a session: after `tick()` it is still running on the same session,
   account, run count and launch time; no run ended, no failure or retry recorded, no relaunch, no stop note.
5. The drill case `legacy-launch` is CAUGHT and the drill exits 0.

## Test results as actually run
Run in the s4 worktree, cut from main at `50fcea344`, **without** the `pipeline.mjs` change (it is in a parallel
worktree and had not been pushed when s4 ran). The test fails here, as expected: it is written against the contract.
It has not been run against the merged code; that run is the proof and is still owed after the lander merges the steps.

```
$ node apps/console-web/plugins/build-orchestrator/test/pipeline-2-only.test.mjs
1. a build filed through request / act add is a Pipeline 2.0 build
  ✗ pipeline.mjs request: filed-by-request has flow "pipeline-2": got "", want "pipeline-2"
  ✗ pipeline.mjs request --queue: filed-by-request-and-queued has flow "pipeline-2": got "", want "pipeline-2"
  ✗ orchestrator.mjs act add: filed-by-act-add has flow "pipeline-2": got "", want "pipeline-2"
  ✗ no filed build is left without the flow: got ["filed-by-request","filed-by-request-and-queued","filed-by-act-add"], want []
2. two queued builds with no flow: the old dispatcher tick starts nothing
  ✓ planted: two builds in the Queue with no flow, two free worker accounts
  ✗ the launcher was never called (zero spawns): got ["old-one","old-two"], want []
  ✗ never two at once (2 launcher call(s) in one tick)
  ✗ the tick reports no launch: got ["old-one","old-two"], want []
  ✗ the tick plans no launch: got ["old-one","old-two"], want []
  ✓ the fill round starts no step session
  ✗ old-one is flow "pipeline-2" and still queued: got ["","running"], want ["pipeline-2","queued"]
  ✗ old-two is flow "pipeline-2" and still queued: got ["","running"], want ["pipeline-2","queued"]
  ✗ a second tick: the old path still starts no build session: got ["old-one","old-two"], want []
3. the old launch function, called directly, refuses
  ✓ launch() answers instead of throwing
  ✗ launch() answers { ok: false, reason: "legacy-dispatcher-retired" }: got {}, want {"ok":false,"reason":"legacy-dispatcher-retired"}
  ✗ the answer names no session
  ✗ the launcher was never called: got ["direct"], want []
  ✓ the build is still queued
4. a builds@1 build that is already running is left to finish
  ✓ planted: a running build with no flow and a live session
  ✓ it is still running after the tick
  ✓ the same session, account, run count and launch time: not relaunched
  ✓ the tick ended no run
  ✓ no failure recorded, no retry started
  ✓ the tick reports no launch
  ✓ the launcher was not asked to start it again
  ✓ no stop or kill note on its record
     (after the tick: flow "", status running, launcher calls: [])
5. the gate drill case: a flowless build filed by act add is refused by the old path
  ✓ the drill ran the gate legacy-launch
  ✗ CAUGHT: MISSED: the old dispatcher tick started drill-legacy-launch (1 launcher call(s)); filed with flow "none", planted with flow "none"; the build is now running
  ✗ the drill exits 0: got 1, want 0
FAIL pipeline-2-only: 13/29
exit=1
```

The drill case on its own, same worktree:

```
$ AXF_GATE_DRILL_EXTRA=apps/console-web/plugins/build-orchestrator/test/pipeline-2-only.gates.mjs node deploy/gate-drill/drill.mjs run --gate legacy-launch
MISSED  legacy-launch      Pipeline 2 only: the old dispatcher starts no build
        the old dispatcher tick started drill-legacy-launch (1 launcher call(s)); filed with flow "none", planted with flow "none"; the build is now running

0/1 caught, 1 missed (sandbox: the live store was not touched)
exit=1
```

Reading it:
- 13 of 29 checks pass, 16 fail. Cases 1, 2, 3 and 5 fail; case 4 passes in full.
- Case 2 is the Dec 2 fault reproduced on main: one tick called the launcher for `old-one` and `old-two` together.
- Every failing check is one the contract is meant to turn. None fails for a reason of the test's own (the planted
  state checks and the drill run itself pass).
- No other suite was run by this step. No existing test file was changed.

## Legacy running-build behaviour
A builds@1 build that is already `running` is left alone: `tick()` does not end it, stop it, relaunch it or write a
note on it. Case 4 passes on main today, so after the merge it guards against a regression (a retirement that
sweeps up running builds). The test deliberately does not assert the running build's `flow`: the brief only moves new
and queued builds to `pipeline-2`. In this worktree it stays flowless (`flow ""`, printed by the test).

Limit of that proof: the scratch host runs with tmux off, so "not killed" is shown by the record (status, session, run
count, no ended run, no note), not by watching a real tmux session survive.

## Open points for whoever reads the merged run
- **Not wired into CI or the nightly drill.** `.github/workflows/android.yml` (where the plugin's tests are listed)
  and `deploy/gate-drill/drill.mjs` / its systemd unit are outside this step's files. Until someone adds the test
  line to the workflow and `AXF_GATE_DRILL_EXTRA` (or a `GATES` row) to the drill, both run only by hand.
- **"Still queued" is asserted literally** (`status: "queued"`), as the brief states it. `queued` is not a
  pipeline-2@1 status (`BUILD_FLOW` starts `pending`, `splitting`, `split`). If the `pipeline.mjs` step moves the
  migrated builds to a Pipeline 2.0 status instead, those two checks in case 2 fail and the brief or the test needs a
  decision.
- **Zero launcher calls in case 2 covers every path in that tick**, the Pipeline 2.0 pass included. If the merged code
  lets Pipeline 2.0 start one of the migrated builds in the same tick, the "zero spawns" check fails although the old
  path did nothing; the tick's own `launched` / `plan.launches` checks are the ones specific to the old path.
- **The drill case strips `flow` after `act add`** to plant the Dec 2 state. If the merged store refuses to drop the
  flow, the case still passes as long as the tick starts nothing and the direct launch answers
  `legacy-dispatcher-retired`; its detail line says which flow it was planted with.

## Deferred Android / Kotlin gap
No new Android or Kotlin work in this build. The dispatcher and the builds store are VPS-only (Node); Android reads
build statuses and writes none, so there is no Kotlin twin of the retired launch path or of the flow migration.
Deferred gaps are recorded in `framework/spec/PORTING.md` (the pipeline-2@1 status contract is already there under
"Deferred: pipeline-2@1 status contract"). Step s4 changed no reference engine in `framework/core` and added no entry
of its own; whether another step of this build added one was not visible from this worktree.
