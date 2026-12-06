# Why the jam went unseen: report

Build `why-jam-went-unseen-watchdog-blind`, Pipeline 2.0, 8 steps. Written Dec 6 2026 3:15 AM ET by step s8.

Brett, Dec 5 2026 4:37 PM ET: "You're not addressing the underlying problems." "I didn't know the watchdog wasn't running."

## Result

Five things were broken at once and none of them reached the phone. All five have a fix in this build, each with a
test, and one new check holds the fixes together.

- The pipeline watchdog now reads every open build on every pass, and a failed build in the active place is itself an issue.
- The overnight check-in may run again: one list of standing sessions, read by the gate and by both watchdogs.
- The audits pass again, and a failed audit now says what failed.
- The recovery watchdog was kept for the one job layer 2 does not do, and it is switched back on.
- Every watcher that stops is a red systems check item with an auto-fix and one phone push.

Nothing here is live until the build lands and the VPS redeploys. The "after" lines below come from the merged code
of the steps (run on the VPS against a trial merge), not from the live crons. Until then the live state is still the
"before" state: on Dec 6 3:10 AM ET the audits still log `verify:exit 1` and `claude-loop.service` is still failed.

Times are ET. Log lines are quoted as written (the logs are in UTC).

## Cause 1: the pipeline watchdog was blind behind the active build

**Found.** Layer 2 (cron `axf-watchdog-l2`, every minute) skipped a failed build in one of the lander's statuses and
treated every build behind it as waiting its turn. While failed build B-0007 held the active place it logged 1,358
passes in a row with nothing found, from Dec 4 5:51 PM to Dec 5 4:28 PM, about 22.6 hours. Five builds sat at split
the whole time.

**Changed** (s1). `pipeline-watchdog.mjs` in the build orchestrator plugin is a new line pass, run by
`deploy/watchdog/layer2.mjs` on every pass. It reads every open build and checks the holder of the active place:
failed, dead (every step left has used up its attempts) or stale is an issue, and so is every build stuck at split
behind it, and every failed build nothing has moved for an hour. A failed holder steps aside; a dead one is failed,
then steps aside. The log line now says how many builds were read.

**Before** (`/var/log/axf-watchdog-l2.log`):

```
2026-12-05T21:27:03.909Z 0 issue(s), 0 action(s)
2026-12-05T21:28:03.858Z 0 issue(s), 0 action(s)
2026-12-05T21:32:08.632Z 5 issue(s), 5 action(s)
  Watchdog: build stuck at split (633 min past budget): re-ran the transition (1), the tick exited 1.
  Watchdog: build stuck at split (1448 min past budget): re-ran the transition (1).
```

**After.** The line is now `<time> N build(s) scanned, N issue(s), N action(s)`. On the same jam as a fixture (a
failed holder and 5 builds at split) the line pass reports all 6 in one pass: `holder-failed:B-0007` and five
`waiting-blocked`. Its one move is `step-aside:B-0007`, "5 waiting build(s) move on". Test:
`test-pipeline-watchdog.mjs`, 10 tests, run in CI through `deploy/watchdog/line.test.mjs`.

**Phone.** One alert per issue the first time it is seen, key `watchdog:line:<kind>:<build>` (for example
`watchdog:line:holder-failed:B-0007`), notify type `watchdog.line`. The alert hub is the only memory: it clears when
the issue is over and alerts again if it comes back.

## Cause 2: the overnight check-in was refused on every run

**Found.** The build ID session gate from PR 1099 had no list of sessions that belong to no build. The session
watchdog had its own private list with the check-in on it; the gate had none. So the launcher refused the check-in
every 30 minutes, 66 times from Dec 4 5:56 PM to Dec 6 2:58 AM, and the session that repairs the pipeline never ran.

**Changed** (s2, s3, s8).
- One list: `framework/schemas/standing-sessions.json` (standing-sessions@1) with four entries: `claude-loop`,
  `pipeline-autofixer`, `pipeline-autofixer-runs`, `tmux-keepalive`. One reader: `framework/core/standing-sessions.mjs`.
- The gate (`deploy/expected-state/expected-state.mjs check`, asked by `deploy/claude-headless.sh`) and the 20-minute
  session watchdog (`watchdog-core.mjs`) both ask the reader. Their private lists are gone.
- s8 found one more private list the other steps had left: layer 2's `NEVER_TOUCH_SESSION` pattern in
  `deploy/watchdog/core.mjs`. It now asks the reader too. A new standing session is one entry in the list, nothing else.
- The check-in's runner (`deploy/claude-loop/run.sh`) treats a refusal or any failed launch as a failure it reports,
  and `claude-loop.service` has `OnFailure=claude-loop-failed.service`. `run.sh status` prints the last run as JSON.

**Before** (`journalctl -u claude-loop.service`):

```
Dec 06 07:58:04 env[3162881]: run.sh: the launcher exited 3: refused: session axf-claude-loop--rhonda: may NOT run (no build has the ID "claude-loop"). …
Dec 06 07:58:04 systemd[1]: claude-loop.service: Failed with result 'exit-code'.
```

**After** (the merged gate, asked the same question):

```
session axf-claude-loop--rhonda: may run (a standing session: claude-loop (axf-claude-loop--<agent>))      exit 0
session axf-claude-loop-fix--rhonda: may NOT run (no build has the ID "claude-loop-fix")                   exit 3
```

**Phone.** Key `claude-loop-failed`: one alert the first time a run fails, with the launcher's last line as the
reason, cleared by the next good run (test: two failed runs in a row, exactly one alert). A failed or silent unit is
also systems check item `check-in-service`, key `system:check-in-service` (see cause 5).

## Cause 3: the audits failed on every run

**Found.** The audits (cron `axf-watchdog-audits`, :17 and :47) run `builds-store.mjs verify`. Verify compared the
old Pending lists and queues with the store and failed on 332 old Pending items and 54 queue ids. The live store was
started empty on Dec 4 and was never meant to hold them. The log has said `verify:exit 1` on 157 rounds since
Dec 1 7:17 AM, and the line never said what failed.

**Changed** (s2). The "nothing from the old files is missing" rule now holds only for a store that carries the
migration (`migratedAt`); a store started empty is not compared. The audit log line carries the reason, and the
audit alert went from a warning to an error.

**Before** (`/var/log/axf-watchdog-audits.log`):

```
2026-12-05T21:17:02.225Z ran verify:exit 1 model-gate:ok build-origin:ok
```

**After** (`node framework/cli/builds-store.mjs verify` on the merged code, live store, exit 0):

```
ok: the store is a valid builds@1 (26 records); started empty, never migrated: the old Pending lists and queues are not compared with it; journal: 13 part(s) on the hub match the pointer; …
```

The audit line is then `ran verify:ok model-gate:ok build-origin:ok`. A failure that does happen reads
`verify:exit 1 (✗ <first failing line> (+N more failing))`.

**Phone.** Key `watchdog:audit:<audit>` (for example `watchdog:audit:verify`), once per new failure, with the reason.
A failed or missing audit round also turns systems check item `session-watchdog` red, key `system:session-watchdog`.

## Cause 4: the recovery watchdog logged no pass for five days

**Found** (s4). The cron fired every minute the whole time. A pass only happened when a watch was on and due, and
none was: the sessions watch had been off since Nov 21, the rows watch was switched off through the console API on
Nov 29 9:48 PM, and the last one running (stale) was removed on Nov 30. The cron printed a line only when a watch
ran, so it ran, did nothing, logged nothing and alerted nobody. Last pass Nov 30 6:01 AM, next one the hand run on
Dec 5 3:33 PM.

**Kept or retired: kept, cut down to one job.**
- Sessions watch: retired. Layer 2 covers it. It only watched builds@1 sessions, Pipeline 2.0 builds are excluded
  from it, and it ran over 0 builds every minute.
- Rows watch: kept. It clears rows left on a list after their PR merged or their build was dropped (UI Review items,
  queue lists, the merge queue). Layer 2 does not do this. A dry run on Dec 5 found 33 stale UI Review rows of 43.

So there are not two watchdogs watching the same thing: layer 2 has every build and session, the recovery cron has
rows only.

**Changed** (s4). `deploy/install-console.sh` switches the watchdog and its rows watch on when either is off. The
cron prints a pass line every minute whether or not a watch ran, so an empty log can only mean the cron is dead.

**Before** (`/var/log/axf-build-watchdog.log`; nothing between these two lines):

```
watchdog pass 2026-11-30T11:01:02.059Z · 1 watch(es) ran · 0 caught
watchdog pass 2026-12-05T20:33:01.850Z · 1 watch(es) ran · 0 caught
```

and today, running but still not doing its one job:

```
watchdog pass 2026-12-06T07:59:01.648Z · 1 watch(es) ran · 0 caught
  ✓ sessions: 0 caught of 0 watched · 1509 ms
  – rows: this watch is off
```

**After** (line format of the merged `watchdog.mjs`): one `watchdog pass <time> · 1 watch(es) ran · N caught` line
every minute with `✓ rows: …` under it; a pass where the watch is off or failing adds `· rows OFF (phone told)`.

**Phone.** Key `watchdog:pass:<watch>:<kind>` (for example `watchdog:pass:rows:off`): one alert on the first pass in
which the watch is skipped or fails, no repeat while it lasts, again only after a clean run. No pass in the cron's
period is systems check item `recovery-watchdog`, key `system:recovery-watchdog`.

**Deploy note.** The first pass with rows on cleans the 33 stale UI Review rows and sends the usual "Watchdog
cleaned" FYI.

## Cause 5: all of it stayed silent

**Found.** Each watcher reported only through its own log. Nothing watched the watchers.

**Changed** (s7, plus the alerts in causes 1 to 4). Four health@1 checks in the systems check, each a red banner
item with since-when, an auto-fix sent as a veto call, and one push per red spell. They run every minute, not only
on the 15-minute pass. Each reads the watcher's own trace; a trace that cannot be read counts as failing.

| Systems check item | Red when | Auto-fix | Alert key |
|---|---|---|---|
| `watchdog-l2-pass` | layer 2 logged no pass in 5 minutes | run one pass | `system:watchdog-l2-pass` |
| `session-watchdog` | session watchdog or audits: no pass in 45 minutes, or the last audit failed | run a pass and the audits | `system:session-watchdog` |
| `check-in-service` | `claude-loop.service` failed, or last run over 45 minutes ago | `systemctl reset-failed` + start | `system:check-in-service` |
| `recovery-watchdog` | cron installed, no pass in its period | run one pass | `system:recovery-watchdog` |

### Everything that now alerts the phone

| What is seen | Key | Sent by |
|---|---|---|
| Failed, dead or stale build in the active place; build stuck behind it; failed build nobody moved for an hour | `watchdog:line:<kind>:<build>` | layer 2 |
| Check-in run failed or refused | `claude-loop-failed` | the check-in's runner |
| An audit failed | `watchdog:audit:<audit>` | the audits |
| Recovery watch skipped or failing | `watchdog:pass:<watch>:<kind>` | recovery cron |
| A watcher stopped passing | `system:watchdog-l2-pass`, `system:session-watchdog`, `system:check-in-service`, `system:recovery-watchdog` | systems check |
| A build standing still, read from the store by the console itself | `watchdog-status:stuck:<build>:<status>` | Watchdog status plugin |

All go through the alert hub's one-alert-per-key rule and are declared in each owner's `notify.json`, so the
Notifications panel controls them (notify-control test: 133 checks passed).

## The new API and screen

New console plugin **Watchdog status** (s5 server and CLI, s6 screen), under Builds.

- `GET /api/plugins/watchdog-status/status` answers watchdog-status@1:
  `{ at, watchers: [{ id, label, every, lastPassAt, lastResult: ok | failed | never, lastLine, issues, actions, stale, staleAfterMin, state, source }], standingSessions: [{ id, pattern, running }], stuck: [{ build, status, minutes, why }] }`.
  Watcher ids: `pipeline-layer2`, `session-watchdog`, `audit`, `recovery`, `claude-loop`. A watcher that cannot be
  read is `never` and stale, never an error.
- `POST /api/plugins/watchdog-status/run/<watcher>` runs one pass now. Needs `confirm: true`; without it the answer
  is 428 `confirm_required`.
- MCP tools `watchdog_status_status` and `watchdog_status_run`. CLI `axf watchdog-status status` and
  `axf watchdog-status run --watcher <id> --yes`. On the host: `node apps/console-web/plugins/watchdog-status/status.mjs`.
- Screen: one row per watcher (last pass as time ago, result chip, issues and actions, last log line, Run now with
  confirm), the standing sessions and whether each is running, and the stuck builds with a link to each build row.
  Stale or failed watchers sort first.

The reader run against the live VPS on Dec 6 3:10 AM, before any of the fixes are deployed, shows what Brett could
not see on Dec 5:

```
  Pipeline watchdog (layer 2)    ok     1 min ago   2026-12-06T08:10:06.243Z 0 issue(s), 0 action(s)
  Session watchdog               ok     0 min ago   flagged a jump in store axf-data:builds/store.json: 25 builds where the file expects 1086 (±25)
x Watchdog audits                failed 24 min ago  2026-12-06T07:47:01.846Z ran verify:exit 1 model-gate:ok build-origin:ok
  Recovery watchdog              ok     1 min ago   watchdog pass 2026-12-06T08:10:03.053Z · 1 watch(es) ran · 0 caught
x Overnight check-in             failed 13 min ago  run.sh: the launcher exited 3: refused: session axf-claude-loop--rhonda: may NOT run (no build has the ID "claude-loop"). …
Standing sessions: claude-loop not running · pipeline-autofixer not running · pipeline-autofixer-runs not running · tmux-keepalive running
Stuck: watchdog-rule-nothing-dead-may-hold-line at failed for 132 min
```

## The check that holds it together

`node framework/spec/check-watchdog-coverage.mjs`, in CI's check list. It fails when:

1. the layer 2 test stops covering a failed build holding the active place, fails, or is no longer run by CI (the
   jam is also replayed on a store of the check's own making: 6 issues in one pass, alerted once each);
2. `standing-sessions.json` loses `claude-loop`, or the gate or the session watchdog stops reading the list (the gate
   is asked for real: the check-in may start, a look-alike gets exit 3);
3. a watcher id of watchdog-status@1 has no systems check health check that reads that watcher's own trace, with an
   auto-fix and a notify type that pushes, and is not recorded as retired. A new watcher with no row fails;
4. any file keeps a second allowed-sessions list: another standing-sessions document, a constant that holds session
   names, or the session names of two standing entries side by side in code.

Each rule was tried against a break made on purpose (7 breaks, 7 failures, clean tree passes). A part whose files
are not in the tree is skipped and says so; `--strict` fails on a skip.

## Sweep

Run Dec 6 2026 on the VPS on a trial merge of this branch with steps s1 to s5 and s7 as pushed, plus the s6 screen
files as they stood in its worktree (s6 was not pushed yet).

| Check | Result |
|---|---|
| `node framework/cli/builds-store.mjs verify` | ok, exit 0 (on main today: exit 1, the cause 3 failure) |
| `node framework/spec/check-builds-store.mjs` | 83 checks passed |
| `node framework/spec/check-build-id-makers.mjs` | ok, 2444 files, 6 rules |
| `node framework/spec/check-json-data-writes.mjs` | ok, 209 direct writes in 109 files, none new |
| `node framework/cli/check-theme.mjs` | ok, 1474 files (286 old findings held at the baseline) |
| `node framework/cli/check-controls.mjs` | ok |
| `node framework/cli/check-console-control.mjs` | ok |
| `node framework/cli/check-toolbars.mjs` | ok, 598 files |
| `node framework/cli/plugin-lifecycle.mjs check watchdog-status` | clean |
| `plugin-lifecycle.mjs check` for the Pipeline Autofixer, systems check, build orchestrator | clean (the first was red before the fix below) |
| `python3 apps/console-web/plugins/notify-control/test.py` | 133 checks passed |
| `node framework/spec/check-standing-sessions.mjs` | 8 checks passed |
| `node framework/spec/check-watchdog-coverage.mjs --strict` | 5 parts hold |
| `node framework/spec/check-ci-scope.mjs` | 30 checks passed |
| `node --test deploy/watchdog/*.test.mjs` | 51 of 51 |
| `node --test deploy/expected-state/watchdog.test.mjs` | 21 of 21 |
| watchdog-status `status.test.mjs` | 13 of 13 |
| systems check `test.py` | 269 checks passed |
| `deploy/claude-loop/loop.test.mjs`, `test-failure.sh` | 15 of 15, 28 checks passed |

Two things the sweep caught in the merged build, both fixed in this step:

- **CI would have gone red.** The new standing sessions list named a plugin folder as the owner of two entries. The
  plugin lifecycle check counts that as a stale reference, and CI runs it for every plugin. The owner is now
  `deploy/pipeline-autofixer`, the folder that starts those sessions.
- **A third private list.** Layer 2's `NEVER_TOUCH_SESSION` (see cause 2).

To make those two fixes this step's branch carries the pushed s1 and s2 branches merged in, and edits two files
outside its own list: `framework/schemas/standing-sessions.json` (two lines) and `deploy/watchdog/core.mjs` (one
constant and one import).

## Known gaps

- **Not live yet.** Everything above lands with the build and the VPS redeploy. Until then the check-in stays
  refused and the audits stay red.
- **The screen was not verified here.** Step s6 had not pushed when this report was written. Its files passed the
  theme, controls, console control and toolbar checks in the trial merge; its UI Review shots and final state are
  not covered by this report.
- **The session watchdog is flagging a store jump on every pass**: "25 builds where the file expects 1086 (±25)".
  The expected-state file still carries the build count from before the store was started again on Dec 4. Not one of
  the five causes and not changed by this build; it needs the expected count brought to today's store.
- **The live verify failure started Dec 1, the store restart was Dec 4.** The fix makes verify pass on today's
  store. What verify failed on between Dec 1 and Dec 4 was not looked into.
- **Recovery watchdog leftovers** (s4, outside its files): `watchdog/sessions.mjs` and its settings are still on
  disk, marked as not part of the pass, because layer 2's installer still reads `sessions.enabled`. The Watchdog
  settings screen still describes session recovery.
- **`claude-loop.service` stays failed until its next good run.** After the deploy the next timer run clears it, or
  the `check-in-service` auto-fix does.
- **Systems check reads the host through a snapshot.** The console's container has no `/var/log`, cron or systemd,
  so it reads the pipeline-status snapshot the VPS writes. If that writer stops, all four items go red (a stale
  snapshot counts as failing). That is on purpose, but one dead writer will read as four stopped watchdogs.
- **The watchdog-status stuck alert keeps its memory in the console process.** After a restart the alert hub's
  one-alert-per-key rule is what stops a second push for a build that is still stuck.
- **No Android twin.** The standing sessions reader is VPS-side only; nothing was ported.
