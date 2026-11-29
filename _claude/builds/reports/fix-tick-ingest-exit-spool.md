# fix-tick-ingest-exit-spool: the cron's tick now ingests spooled step exits

Build `fix-tick-ingest-exit-spool` (Pipeline 2.0, 1 step). Follow-up to PR 956 (`fix-step-exit-lock-jam`). Report
written by step s1, Nov 29 2026.

## Result

- The dispatcher's cron tick (`orchestrator.mjs tick` → `pipeline.mjs tick()`) now reads
  `/run/axf-pipeline-exits/*.json` at the start of every round. Spool files no longer pile up.
- The todo PR 956 s5 left in `step-exit-lock.test.mjs` is gone. Four real tests replace it.
- `step-exit-lock.test.mjs`: 13 pass, 0 fail, 0 skipped, 0 todo.
- `orchestrator.mjs` is unchanged: `tick()` is the single call site.

## Cause

PR 956 s1 put `ingestExitSpool()` in the `pipeline.mjs tick` command handler only. The cron does not run that command:
it runs `orchestrator.mjs tick`, which imports pipeline.mjs and calls the exported `tick()` in-process. So the cron
never reached the ingest. Spooled steps were still completed by the session-end sweep, but their files stayed.

## The change

All in `apps/console-web/plugins/build-orchestrator/pipeline.mjs`:

1. `tick()` starts with the ingest, before anything else (the reaper check, `loadState()`, intake, the session-end
   sweep, the Pipeline 2.0 pass):

   ```js
   let exits = [];
   try { exits = ingestExitSpool({ env }); } catch (e) { logLine({ event: 'exit-spool-failed', error: str(e?.message, 300) }); }
   ```

2. `tick()` returns what it ingested as `exits` (one row per spool file: recorded, already recorded, deferred or
   rejected).
3. The `pipeline.mjs tick` command handler no longer calls `ingestExitSpool()` itself. It reads `r.exits` from
   `tick()`, so its output (`spooled exits: …` and the `exits` field under `--json`) is the same as before and the
   spool is read once per round, not twice.
4. The header comment on the spool now says every tick ingests it, not only the tick command.

### Call site chosen: `tick()` in pipeline.mjs

- One call covers every way a round starts: the cron (`orchestrator.mjs tick`), `pipeline.mjs tick`, a fill round
  (`fillRun`) and the builds@1 exit path that runs a round.
- `tick()` passes its own `env` to the ingest, so a caller's scratch environment is honoured.
- `orchestrator.mjs tick --build <id>` (the layer-2 watchdog's nudge) calls `pipeline2.mjs advance()` for one build
  and does not go through `tick()`. It does not ingest. That is on purpose: it is a one-build nudge, and the full
  tick comes round every minute.

### The three properties asked for

- **Before lock and state evaluation.** The ingest is the first statement of `tick()`. In the cron path the process
  already holds the dispatcher's lock when `tick()` runs (orchestrator.mjs re-execs under `flock` first), so the
  records are written inside the lock and before the pass reads any state. A step whose exit was spooled is therefore
  completed before the sweep could fail it as "session gone".
- **Idempotent.** `recordExit` writes a result once: a second copy of the same exit answers `already recorded` and
  writes nothing. A recorded file is deleted, so the next tick has nothing to do.
- **A failure never aborts the tick.** `ingestExitSpool` already returns `[]` for a spool that is missing or not a
  directory, skips a file that is not JSON (and renames it `.rejected` once it is two minutes old), renames a file for
  an unknown build or step to `.rejected`, and leaves a file whose record cannot be written now for the next tick.
  Anything it still throws is caught in `tick()`, logged as `exit-spool-failed`, and the round carries on.

## Tests

`apps/console-web/plugins/build-orchestrator/step-exit-lock.test.mjs`: the todo is removed and replaced with four
tests. The first three run the real cron command (`node orchestrator.mjs tick --json`, under `flock`) against a
scratch store, lock and spool, with a launcher and splitter that do nothing and no Claude logins.

| Test | What it proves |
| --- | --- |
| the tick the cron runs ingests a spooled exit, deletes its file and completes the step; a second tick is a no-op | The fix itself, through the cron path. The step is `completed` with one log entry and was never failed. The second tick reports `exits: []` and leaves the step's `rev` untouched. |
| the same exit spooled twice is recorded once | A second copy of an ingested exit is answered `already recorded`, nothing is written, both files are gone. |
| a spool that is missing or holds a malformed file never aborts the cron tick | No spool directory: exit 0. Spool path is a file: exit 0. Old bad JSON and an unknown build are renamed `.rejected`, fresh bad JSON waits, the good exit beside them is still recorded. |
| tick() is the one call site of the spool ingest | Source check: `tick()` calls it before `loadState()`, pipeline.mjs has the definition and one call, orchestrator.mjs has none. |

The first test was checked against the bug: with the call taken out of `tick()` it fails
(`not ok 10 … the tick reports the exit it ingested`). Put back, it passes.

### Output

`node --test apps/console-web/plugins/build-orchestrator/step-exit-lock.test.mjs`

```
ok 1 - the contract paths: the lock, the spool and the tick-waiting flag line up across the launcher, pipeline.mjs and the tick
ok 2 - (1) 10 concurrent step exits all record within 60 s: 10 results in the store, none failed
ok 3 - (2) a lock held longer than every retry: exit code 0 and a spooled result, never a failed step; the tick ingests it
ok 4 - (3) a clean exit counts as done even when exit-post fails
ok 5 - (3b) the real exit-post exits 0 and leaves the recorded result alone, with the console unreachable
ok 6 - (3c) the done rule: a step failed in its slot is completed by its late clean exit when its commit is pushed, and only then
ok 7 - (4) with the tick-waiting flag present, the tick gets the lock before the queued exits
ok 8 - (4b) the real full tick raises the flag before it waits for the lock and drops it on a timeout
ok 9 - (5) exit-record run twice writes one result
ok 10 - the tick the cron runs (orchestrator.mjs tick) ingests a spooled exit, deletes its file and completes the step; a second tick is a no-op
ok 11 - the same exit spooled twice is recorded once (ingest is idempotent across ticks)
ok 12 - a spool that is missing or holds a malformed file never aborts the cron tick
ok 13 - tick() is the one call site of the spool ingest
# tests 13
# pass 13
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 34472.662188
```

Related suites:

| Command | Result |
| --- | --- |
| `env -i PATH="$PATH" HOME="$HOME" node apps/console-web/plugins/build-orchestrator/pipeline.test.mjs` | `pipeline: 70 checks passed` (exit 0) |
| `node --test deploy/pipeline-step-exit.test.mjs apps/console-web/plugins/build-orchestrator/overrun-check.test.mjs` | `# tests 11`, `# pass 11`, `# fail 0` |
| `node framework/spec/check-pipeline-2.mjs` | `ok pipeline-2@1: 96/96` |
| `node framework/spec/check-build-pipeline.mjs` | `build-pipeline: 154/154 checks passed` |
| `node framework/spec/check-pipeline-status.mjs` | `pipeline-status: 273 checks passed` |

`pipeline.test.mjs` was run with a clean environment on purpose. Run plainly from inside a dispatched step session
it fails at "e2e one way to start builds" (`refused: alpha was not dispatched by the orchestrator (no token on
file)`), with or without this change: the test copies `process.env`, so the session's own `AXF_DISPATCH_TOKEN` and
`AXF_BUILD_ID` reach the gate under test. It fails the same way on unmodified main from this session and passes with
the session's variables removed.

## Left open

1. **`pipeline.test.mjs` is not hermetic inside a step session.** It inherits `AXF_DISPATCH_TOKEN`, `AXF_BUILD_ID`,
   `AXF_PIPELINE_LOCKED` and the rest from a dispatched session and fails one e2e case there. Not caused by this build
   and outside this step's files. Fix: have its `env` drop the session's `AXF_*` variables before adding its own.
2. **Rounds outside the dispatcher's lock also ingest now.** `fillRun` (on the host) calls `tick()` without taking
   the lock, as it did before for everything else a round does. The ingest is safe there: `exit-record` is built to
   be correct with or without the lock, and two ingests of one file record it once. Noted, no action needed.
3. **`tick --build <id>` does not ingest** (see the call site section). If the layer-2 nudge should also drain the
   spool, that is one more call in `orchestrator.mjs`; the every-minute full tick makes it unnecessary today.
4. **Two names for the spool path** (`AXF_PIPELINE_EXIT_SPOOL` in the launcher, `AXF_PIPELINE_EXITS` in
   pipeline.mjs), carried over from PR 956. The defaults agree (`/run/axf-pipeline-exits`); an override must set both.
5. **Files already in the spool on the VPS** are picked up by the first cron tick after this lands. Ones for steps
   the sweep has since completed are answered `already recorded` and deleted. After that
   `ls /run/axf-pipeline-exits/` should stay empty apart from any `.rejected` files, which are kept for a person to
   look at and are never retried.
