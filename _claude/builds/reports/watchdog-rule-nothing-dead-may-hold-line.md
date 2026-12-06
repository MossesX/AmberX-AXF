# Watchdog rule: nothing dead may hold the line

Build `watchdog-rule-nothing-dead-may-hold-line`, 14 steps. Written by step s14 (tests and this report) on Dec 6 2026.

Brett, voice, Dec 5 2026 4:28 PM ET: "you need to fix it. Put a rule in the VPS in the watchdog so it doesn't happen again."

**How this was checked.** Each step is on its own branch; the lander merges them. Step s14 merged steps s1 to s12 into a
scratch checkout and ran the tests there. Step s13 (the console screen) had not pushed when this was written, so the
screen section below is from the build's contract, not from the screen itself. The scratch merge is not the lander's
merge: read "after" as "after steps s1 to s12 together".

## What happened Dec 4-5 2026

For about 24 hours all 6 slots were free and the dispatcher launched 0 builds every minute. Two things held the line and
nothing raised either.

1. **A failed build held the active place.** B-0007 (`watchdog-fix-unknown-started-axf-13`) failed at Running CI. Its
   fix had already landed in PR 1099, so its branch had no diff against main. The lander pushed a landing branch equal
   to main, GitHub closed PR 1100 at 0 commits, and the build could never go green. Every tick logged
   "active watchdog-fix-unknown-started-axf-13, launched 0".
2. **A step said building with no session.** B-0003 step s8's session ended Dec 4 4:20 PM ET (exit 129, hangup). The
   step stayed `building`. The overrun check kept answering "1 building step(s), 0 overrun(s)".

Also found:

- The build recovery watchdog's last host pass was dated Nov 30 2026.
- B-0003 answered "on hold: release it first" to retry and "not on hold" to release at the same time, so it could be
  neither retried nor released.

## Why each existing mechanism missed it, and what changed

| Mechanism | Why it missed | What changed | Step |
| --- | --- | --- | --- |
| Dispatcher | A build that failed while active kept the one active place for as long as it stayed failed (`holdsActive` in `framework/core/pipeline-status.mjs`). "One active build at a time" then made every other build wait. | A holder failed for 5 minutes (`AXF_PIPELINE_ASIDE_AFTER_MIN`), or out of attempts, gets `aside: { at, by, why }`. It keeps `failed`, the status it failed at and its fix flow, and no longer counts as holding the place (`isAside`, `holdsPlace`). The next Queue build starts on the same tick. The mark counts only for the failure it was written on. | s3 |
| Lander | It read "PR closed at 0 commits" as "closed without merging: needs Brett" and held the build. It never compared the branch with main. | The build's branches are compared with main before its PR is put together, before CI is read, when CI is red, when its PR is found closed, and on every failed or stopped build in the line. No diff: closed with the note "already landed: no diff against main", landed with the carrying PR as evidence, or archived with the same note when the store's done guard has no green merge to accept. No fix PR or fix session is started. | s4 |
| Overrun check | It only compared running time with the estimate, and skipped any step whose log had gone quiet. A dead session writes no log, so the step was skipped. | Every building step is probed for liveness (tmux session, claude process, a launch still waiting for a slot). None of them past the grace minutes: reported dead whatever its estimate. The line reads "N building, N overrun, N dead". Read-only; the watchdog pass does the reset. | s5 |
| Autofixer standing checks | "Launched 0 with free slots and a Queue" was never checked. `stuck-queued` only looked for status `queued`; a Pipeline 2.0 build waits in `split`, so it answered "0 queued" with 13 builds waiting. `stuck-building` judged the build as a whole, so any live session of the build covered a dead step. Nothing looked at the recovery watchdog's pass. | `dispatcher-idle` (new, critical): launched 0 for more than 10 ticks with a free slot and a Queue fails and names the blocking build. `stuck-building`: every building step judged by itself, 5 minute threshold. `recovery-watchdog` (new, high): the newest real pass older than two periods fails; the cron heartbeat is not accepted as a pass. All three name the Watchdog's dead-line stage as the fixer and carry no fix of their own. | s10 |
| Build recovery watchdog | Its cron never stopped, but a pass only happens when a watch is on, and none was. The session watch was switched off from the console on Nov 21. The rows watch is off. The stale watch, the last one on, was removed for good on Nov 30. From then every cron minute beat the heartbeat and ran nothing. It also had no rule for a failed or empty holder, and none for a single dead step. | The existing schedule installer (`deploy/watchdog/cron.mjs install`, run on every deploy) turns the watchdog and its session watch back on, and exits 1 when it cannot. The host pass now also runs any plugin's `watchdog.mjs` that exports a `WATCH`, which is how the dead-line stage runs inside the existing pass. No second watchdog. | s6, s8 |

Also fixed in s6, found in the same logs: from Nov 29 to Dec 4 the Pipeline 2.0 layer-2 pass ran past its 300 s limit
every minute, and layer 3 never alerted because systemd killed it (5 min start timeout) before it could count the
failed heal. The timeout is now 20 min.

## The rule

Lives in the Watchdog plugin (`apps/console-web/plugins/watchdog/`), as one stage of the existing host pass.

- **Dead holder** (`rules/dead-holder.mjs`, `checkDeadHolder`). The build that holds the active place, once it has held
  it past the threshold:
  - branch has no diff against main: closed as already landed (checked first: an empty failed build is landed, not
    broken);
  - failed: steps aside, keeps its failed status and fix flow.
- **Ghost step** (`rules/ghost-step.mjs`, `findGhostSteps`). A step marked `building` with no tmux session and no claude
  process past the threshold is failed where it stood, then set back to `ready` as its next attempt. Its dead session's
  build lock is released. The dispatcher relaunches it. The time estimate is never consulted.
- **The pass** (`dead-line-pass.mjs`, `runDeadLine`). Each clear sends one phone alert (`watchdog.dead-holder-cleared`,
  `watchdog.ghost-step-reset`) and adds one row to the cleared log. A builds store or session list that cannot be read
  clears nothing and sends `watchdog.dead-line-unreadable`, at most once an hour. The Pipeline Autofixer's builds and
  sessions are never touched.

## The hold's one source

`apps/console-web/plugins/build-orchestrator/build-hold.mjs` (s7). A build is on hold exactly when
`pipeline.heldAt` is set. Status, flow and any other mark play no part.

- B-0003's two answers came from two readers: retry read `pipeline.heldAt`; release read
  `status === 'queued' && pipeline.heldAt`. A build stopped while Building was held to one and not to the other.
- Retry, hold, release and `hold-state` in `orchestrator.mjs` now all read through `holdState`.
- A hold mark anywhere else on the record is folded into the one field on read (journalled as
  `orchestrator:hold-migrate`). Release clears the one field and every other mark in one write.

## Settings, API and screen

Settings (plugin data folder, `settings.json`; schema in the plugin's `settings.json`):

| Key | Default | Meaning |
| --- | --- | --- |
| `watchdog.deadLine.enabled` | on | The rule runs each pass. |
| `watchdog.deadLine.deadHolderMinutes` | 5 | How long a failed or empty build may hold the active place. |
| `watchdog.deadLine.ghostStepMinutes` | 5 | How long a step may say building with no live session. |
| `watchdog.deadLine.alert` | on | One phone alert per clear. Off: it still clears and logs. |

API (s12), under `/api/plugins/watchdog/`:

- `GET dead-line`: the rule now, the last host pass, the active build and whether it is dead, ghost steps.
- `GET dead-line/cleared`: the cleared log, newest first, paged.
- `POST dead-line/run`: one pass now, the same one the host runs.
- `PUT dead-line/settings`: the switch, thresholds and alert.

Systems check (s11): `watchdog.host-pass-fresh` (red when the last real host pass is older than two periods, with an
auto fix that reinstalls the schedules) and `watchdog.dead-line` (amber while something dead still holds the line, red
past 15 minutes).

CLI: `node apps/console-web/plugins/watchdog/watchdog.mjs run | scan | status | cleared | settings | set <key>=<value>`.

Screen (s13): Settings → Plugins → Watchdog, tab "dead-line" (alerts link to
`#/settings/plugins/watchdog?tab=dead-line`). Not seen by this step; see known gaps.

## Tests

New: `apps/console-web/plugins/watchdog/test/dead-line.test.mjs`, in the CI list
(`.github/workflows/android.yml`). It plants each case on a scratch builds store with a throwaway git repo, a fake
launcher, fake tmux / claude listings and a fake notify sink.

| Case | Shown |
| --- | --- |
| 1. B-0007: failed, branch has no diff | One host pass closes it as landed (PR 1099 as evidence), the place is free, one alert, the next build starts. |
| 2. Failed with a diff | Inside the threshold it waits. Past it, it steps aside and stays failed; the next queued build is launched. |
| 3. B-0003 s8: building, no session, 25 min into a 6 hr estimate | Reset to `ready` (attempt 2), lock released, one alert, the dispatcher relaunches it. |
| 4. Live step, healthy build | Store byte for byte unchanged, no alert, no log row. |
| 5. Unreadable store or tmux listing | Nothing cleared, one alert, no repeat inside the hour, the store not written over. |
| 6. Leftover hold mark | Retry and release agree; release clears every mark; retry then goes through. |

**Before** (main, without this build): the rule, the pass and the hold module do not exist, so the test skips every
case and says which module is missing (0 checks, 4 skips, exit 0). In the merged checkout the "planted" checks run
before each pass and record the state as it stood on Dec 4-5: the dispatcher answers "active b-0007" and launches 0,
and by its estimate the dead step has 0 overruns.

**After** (steps s1 to s12 merged in a scratch checkout): **58 of 61 checks pass, 3 fail.** All 3 are the settings
case and have one cause, listed first under known gaps. With that one line fixed in the scratch checkout, 61 of 61
pass.

The other steps' tests, same scratch checkout, all pass:

| Test | Result |
| --- | --- |
| `watchdog/rules/dead-holder.test.mjs` | 4 pass |
| `watchdog/rules/ghost-step.test.mjs` | 5 pass |
| `build-orchestrator/build-hold.test.mjs` | 44 pass |
| `build-orchestrator/overrun-check.test.mjs` | 10 pass |
| `build-orchestrator/pipeline.test.mjs` | 53 pass |
| `build-orchestrator/test/watchdogs.test.mjs` | 9 pass |
| `build-orchestrator/test/p2-status-contract.test.mjs` | exit 0 |
| `pipeline-autofixer/probes.test.mjs` | 15 pass |
| `deploy/lander/empty-diff.test.mjs` | 6 pass |
| `deploy/watchdog/watchdog.test.mjs` | 8 pass |
| `watchdog/server/test_dead_line_routes.py` | 21 pass |

Not run by this step: the full CI list, the theme / controls / toolbar checks, and anything of s13.

## Known gaps

1. **Stored settings never reach the pass. This fails CI.** `dead-line-pass.mjs` `inspect()` calls `normSettings` on
   what `deps.readSettings()` returns, which is already normalised (short keys). The second call finds none of the
   `watchdog.deadLine.*` keys and returns the defaults. Effect: the rule cannot be switched off, the thresholds stay at
   5 minutes and the alert switch does nothing, from the screen, the API or the CLI. Fix: in `inspect()` use the
   settings as read, or make `normSettings` accept the short keys. The 3 failing checks are under "settings: off is
   off". The file belongs to step s8, so s14 did not change it.
2. **Systems check reads the wrong cleared log.** `server/health.py` reads `cleared.jsonl`; the pass writes
   `dead-line-cleared.jsonl` (the API reads the right one). The `watchdog.dead-line` item will never see a clear.
3. **Steps s11 and s12 both created `watchdog/server/__init__.py`** and conflict on merge. The resolution used in the
   scratch checkout: import `health`, import `router` from `dead_line_routes`, call `health.ensure()`.
4. **Threshold ranges differ.** The settings schema and the API accept 1 to 120 minutes; the CLI and the pass accept
   0 to 1440.
5. **Two things can make a failed build step aside**: the dispatcher's own round (s3, 5 minutes) and the watchdog's
   dead holder. When the dispatcher gets there first the watchdog sees no holder, so the phone alert for that case may
   not be sent. Not tested here; the test's failed build is cleared by the watchdog.
6. **`landed.alreadyLanded` is not kept by the builds store.** The pass writes it; the store's normaliser drops it. The
   PR, the commit and the note "already landed: no diff against main" are kept.
7. **The console container cannot see the host's sessions.** A "Run now" from the console judges no ghost steps; only
   the host's cron pass resets them.
8. **Baked app copies of `pipeline-status.mjs` were not rebaked** (noted by s3).
9. **Case 3 is a Pipeline 2.0 build**: its build stays `building` with the step back at `ready`, which is how it
   rejoins the dispatcher's line. The older builds@1 path (step to `pending`, build to `queued`) has no test here.
10. **The screen (s13) was not on its branch when this was written.** Its shots and UI Review entry are not covered by
    this report.
