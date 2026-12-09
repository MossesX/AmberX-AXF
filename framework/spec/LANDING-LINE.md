# LANDING-LINE — landing-line@1 and the fix-PR flow

Status: contract since Nov 14 2026 (build `replace-merge-queue-one-time-landing`; Brett: "We gotta get rid of that
merge tier and start landing them one at a time"). The fix-PR flow was added Nov 30 2026 (build
`lander-ci-fail-fix-goes-out-own-pr`). The merge right after the fix, the smoke test on main and `fix-merge-failed`
were added Dec 2 2026 (build `lander-merge-the-original-right--6tgq`). Reference engine:
`framework/core/landing-line.mjs` (pure: no IO, no git, no model). Registry: `framework/schemas/landing-line.json`.
Fixtures: `framework/spec/fixtures/landing-line-migrate.json`, `fixtures/landing-line-fix-pr.json` and
`fixtures/landing-line-merge-after-fix.json` (`spec/check-landing-line.mjs`); the one-attempt fix rule (rule 15, Dec 7
2026) has `fixtures/landing-line.json`. Runner on the VPS: `deploy/lander/run.mjs`
(lander@1), which keeps the same rules on the builds store. Kotlin twin deferred (PORTING.md).

## The line

One ordered line of finished builds / PRs. They land one after the other, each on the main it will sit on. Exactly one
entry is in flight; nothing is stacked on it.

```
waiting → merging-main → regenerating → checking → landing → landed
              │               │            │          └→ merging-main   (main moved under it: once more)
              └→ fix-filed    └→ fix-filed ├→ checking     (cancelled / superseded / stale run: not a result)
                 (conflict)                └→ fix-pending  (failure / timed_out: red, see "Red CI" below)
any live state → paused (by hand) → waiting (resume);  any live state → skipped (by hand, out of the line)
fix-filed → waiting when the conflict fix lands on the branch (new head)
```

A cancelled, superseded or stale CI run is never a verdict: a result is only success (green) or failure / timed_out
(red). Everything else re-runs on the same head and is logged as a retry on the attempt.

## Red CI: the fix goes out as its own PR

Brett, Nov 30 2026 (voice): "a build runs CI once. If that CI fails, the lander does NOT push fixes onto the build own
branch and rerun CI there. Instead a fix session makes the fix as its own small PR (its own branch off main, only the
fix), runs CI once on that, and merges it by itself. Then the original build lands on top without another full rerun
of the failing cycle. A fix PR that fails gets another fix session, same way, until it works; never a hand fix, never
a skip."

**Rule 15 (Dec 7 2026) replaces the last sentence of that rule:** a fix starts right away, lands before its build
while the line holds, and gets ONE attempt. A fix that fails is not followed by another: the build is marked `failed`
with the reason and Brett's phone is pinged once. See "One attempt (rule 15)" below.

**The one exception (Dec 1 2026): branch-only files.** When every file the failing log names exists only on the
build's branch and not on main, a fix PR off main cannot touch them. The fix then goes on the build's own branch (a fix
session there, under the fix budget `maxFixes`), and the build records why: `fixOnBranch { at, reason, files, head }`.
A log that names no file, or names one file main has too, gets the normal fix PR. A fix build never gets a fix on its
own branch. (`failingFiles`, `fixPlace` in `deploy/lander/lander-core.mjs`; tests `deploy/lander/test/fix-on-branch.test.mjs`.)

**Fix sessions are checked in tmux on every pass (Dec 1 2026).** A fix build whose session is gone from tmux is marked
ended and started again once, at once (a second death waits for the backoff); it never counts as busy, and a fix build
with a live session never gets a second one (`defaultFixAlive`, tests `deploy/lander/test/fix-alive.test.mjs`).

**An archived fix build is never started again (Dec 1 2026).** Archived means over (cancelled by hand, or its
session ended with nothing to land). Its attempt closes on the original's link (`ci-red`) and its worktree goes. Under
rule 15 that is a failed fix: no other build goes out for it, the original stops. `fix-pr.mjs open` refuses an archived
fix build.

**A PR fetch that fails is transient (Dec 1 2026).** When the PR head cannot be fetched right before the merge,
nothing merges blind, no failure is recorded and no landing attempt is used: the build stays at `merging-main` and
the next pass fetches again. It can never stop a build.

The rules, in order:

1. A build runs CI once. Red is red: no re-run of CI on the build's branch, and no fix commit on it.
2. The lander opens a **fix build**: its own record (`fixFor` names the original), its own branch `fix/<build>-<n>` cut
   from `origin/main`, carrying only the fix for the failing checks. No feature work. Its build ID is not made by the
   lander (build-id@1, `BUILD-ID.md`): the lander asks the one maker on the VPS with the words `Fix <build> <n>`
   (`fixBuildTitle`), which usually answers `fix-<build>-<n>`; the branch is named after the id it got
   (`fixBranchName`, see "One branch per fix build"), and the fix build has its plan in Plan Studio like every build.
   **One branch per fix build** (fix-branch@1, Dec 2 2026): the name has one maker, `fixBranchName(build, attempt)`
   in `framework/core/fix-pr.mjs`, exported by `deploy/lander/fix-pr.mjs` (`fixBranchName(fixBuildId)` gives the same
   branch from the fix build's own id; shell callers read it with `node deploy/lander/fix-pr.mjs branch <fix build>`
   or `branch <build> --attempt <n>`). It is stored on the fix build's record (`branch`) when the build is opened, and
   from then on the record is read, never named again. The three parties hold that one name:
   - the opener cuts it from `origin/main` (`cutFixBranch`);
   - the fix session's worktree is on it and pushes only to it (`deploy/claude-headless.sh` refuses a fix launch on any
     other branch; `framework/cli/hand-build.mjs` pushes the record's branch at a clean end);
   - the fix build's PR has it as its head: the lander (`run.mjs` `merging-pr`) and the orchestrator's draft PR
     (`pipeline2.mjs` `prBranch`) open the PR on the fix branch itself, never on a `lander/…` copy, and no start commit
     is ever put on it.
   No other file builds a fix branch string; `check-landing-line.mjs` fails on one. End to end:
   `deploy/lander/test/fix-branch.test.mjs` (CI runs it with the lander's tests, `node --test 'deploy/lander/test/*.test.mjs'`).
3. The fix build lands by itself, ahead of its original in the line: one CI run, merged with its head pinned.
4. A fix whose CI run is red is closed, and that is the end of it (rule 15, "One attempt" below; until Dec 7 2026
   attempt `n + 1` was opened the same way, with no cap). The original is marked `failed` with the reason and Brett's
   phone is pinged once. There is no skip and no hand fix: nothing but a landed fix, or Brett sending the build again
   (`lander retry <build>`), moves the original on.
5. Once a fix PR has merged green, the original PR is merged right away, on top of it, with **no second CI run**
   (Dec 2 2026, see "Merged right after its fix" below; it replaces the scoped re-run of the red checks). The green
   fix PR is the verdict; the landing carries the gate verdict `fixed-by-pr` (GATE.md). Only when something else
   landed on main in between is a clash check run first.
6. The rule of PR 1042 stays, and is stricter: CI is never run again on a build whose one run was red. Not on the
   head that was red, and not on top of its fix either. The one way back to a CI run is a new head after a failed fix
   merge (rule 7): a head with no verdict yet gets its one run. An infra error with no test output (a cancelled,
   timed-out or never-started runner) is still re-dispatched once per head: it is not a verdict.
7. Right after that merge a quick smoke test runs on main. Passed: the build is landed and goes on to install as
   usual. Failed: the merge is reverted on main, the build is `fix-merge-failed`, a Fable fix gets it and Brett gets
   a phone alert that says what broke and what was done.

### One attempt (rule 15, Dec 7 2026)

Decided in the Tighten Up Watchdog review. Held by the fix maker, `deploy/lander/fix-pr.mjs` (`FIX_RULE`), and said to
the fix session in `deploy/lander/fix-brief.md`. Fixture: `fixtures/landing-line.json` (`landing-line-fix-rule@1`),
replayed by `check-landing-line.mjs`.

| Part | What holds it |
| --- | --- |
| A fix starts right away | `open` answers `startNow: true`: the fix build is filed, its branch is cut and its session starts in the same pass, with no backoff before it (a red CI is the one failure whose retry is due at once). |
| It lands before its build while the line holds | The original keeps its place and its fix goes in right ahead of it: `holdsLine(builds)` lists the originals the line holds for (newest link `fix-pending` or `fix-open`), `landsBefore(fixBuild)` names the build a fix lands before. |
| ONE attempt | `FIX_ATTEMPTS` is 1. `spentFix(build, { builds, head })` is the failed fix (newest link `ci-red`) once it is used; `open` then opens nothing and answers `{ ok: false, spent: true }`. No attempt `n + 1` is ever chained. |
| A failed fix stops | `stopFailedFix` (`failFix` awaits the alert) writes one change, `stopChange`: the build is `failed`, `failure.retry: hold`, `failure.needsBrett`, `failure.stopped` = the reason in one line (which fix, its PR, why it failed), `failure.fixFailed { at, attempt, build, pr, why, alert: { at } }`. `open` does it by itself when it meets a used attempt, so a caller that only asks for a fix still stops the build. |
| One ping | `fixFailedAlert`: one alert through the console's alert hub (`POST /api/alerts`, the sender of `fix-merge-alert.mjs`), notify type `lander.fix-failed`, source `pipeline`, key `lander:fix-failed:<build>:<attempt>`, with what broke and what was done. The once-marker (`fixFailed.alert`) is written with the stop, before anything is sent; a second call changes nothing and sends nothing. `AXF_LANDER_NOTIFY=off` sends nothing. |

What counts as a failed fix: its one CI run was red, it could not land, or it ended (was archived) with nothing to
land. A session that died is not a failed fix: the same attempt is started again.

The way on is Brett's: `lander retry <build>` releases the stop like any other. One attempt is per red head: a build
that was sent again and goes red on a new head gets its one fix for that head (`spentFix` compares the head the failed
fix was for); a head that is not known counts as the same one.

Not yet on rule 15: the reference engine `framework/core/landing-line.mjs` still answers a red fix entry with link
`n + 1` and a new request on the original (the transitions below, and `landing-line-fix-pr.json`, describe that), and
`run.mjs` still frees the slot while a fix is on its way. A host on rule 15 files no second request: the fix maker
refuses it and stops the build. The engine and the runner follow in their own steps of build
`watchdog-rule-support-builds`; `lander.fix-failed` also has to be declared in the build orchestrator's `notify.json`.

A code conflict while merging main is not this flow: it has no red check to fix off main. It stays `fix-filed` and is
resolved on the branch.

### States

| State | Held by | Meaning |
| --- | --- | --- |
| `ci-red` | a fix entry (terminal), a fix link | The one CI run was red. An original entry never rests here: the same transition files the fix and it is `fix-pending`. A fix entry whose run is red leaves the line as `ci-red` (history); its link on the original says `ci-red`. |
| `fix-pending` | the original, a fix link | A fix build is filed (`fix/<build>-<n>` off main); its session is working. The slot is free: the line moves on. |
| `fix-open` | the original, a fix link | The fix build finished and is in the line, right ahead of its original: its PR is open and gets its one CI run. |
| `fix-landed` | the original, a fix link | The fix is on main. The original takes the slot next. |
| `landing-on-fix` | the original (in flight) | Main (with the fix) is merged into the original's branch; only the checks that were red are read on the merged head. |

| `merged-after-fix` | the original (in flight, on main) | Its PR is merged on main, right after its fix, with no CI run. `afterFix` carries the merge commit. The smoke test has not started. |
| `smoke-running` | the original (in flight, on main) | The smoke test runs on main, on the merge commit. |
| `smoke-passed` | the original (in flight, on main) | Every smoke check passed. `landed` retires it; install goes on as usual. |
| `fix-merge-failed` | the original | The smoke test failed and the merge was reverted on main. `fixMerge` carries the merge sha, the revert sha and the failed checks; `fix` is the request for a Fable fix. The slot is free: the line moves on. |

`fix-pending`, `fix-open`, `fix-landed`, `landing-on-fix`, `merged-after-fix`, `smoke-running`, `smoke-passed` and
`fix-merge-failed` are live states. `landing-on-fix`, `merged-after-fix`, `smoke-running` and `smoke-passed` hold the
slot. The last three are `ON_MAIN`: the merge is on main, so no hand pauses, skips or removes the entry; only the
smoke test moves it on. `ci-red` is terminal (history only).

### Transitions

```
original:  checking ──check red──▶ fix-pending ──(fix entry added)──▶ fix-open ──(fix landed)──▶ fix-landed
                                       ▲                                 │                          │ start
                                       └────────(fix red: attempt n+1)───┘                          ▼
                                                                                             landing-on-fix
                                              (main moved: clash check first; a clash → fix-filed) │ merged-after-fix
                                                                                                    ▼
                         waiting ◀──rejoin (new head)── fix-merge-failed ◀──failed── smoke-running ◀── merged-after-fix
                                                                                         │ passed
                                                                                         ▼
                                                                                    smoke-passed → landed
fix entry: (add, ahead of its original) waiting → merging-main → regenerating → checking ─┬ green → landing → landed
                                                                                          └ red   → ci-red (history)
```

| From | Event | To | What happens |
| --- | --- | --- | --- |
| `checking` (an original) | `check`, red | `fix-pending` | The attempt closes `red` with step `ci-red`. Fix link `n` is appended (`state: fix-pending`, `failedHead`, `failedChecks`) and the entry's `fix` is the request the host files (`fixRequest`: id `fix-<build>-<n>`, branch `fix/<build>-<n>`, base `main`, priority `P0`). The slot is free. |
| `fix-pending` | `add` of an entry with `fixFor` | `fix-open` | The fix entry goes in right ahead of its original (never ahead of the one in flight). The link takes its PR and `state: fix-open`. |
| `checking` (a fix entry) | `check`, red | `ci-red` (fix entry, history) and `fix-pending` (original) | The fix entry leaves the line. Its link says `ci-red`; link `n + 1` is appended, a new request is on the original. No fix is filed on the fix's own branch. |
| `landing` (a fix entry) | `landed` | `landed` (fix entry) and `fix-landed` (original) | The link says `fix-landed` with the merge sha. |
| `fix-landed` | `start` | `landing-on-fix` | Takes the slot; a new attempt opens with `onFix: n`. `next()` offers a `fix-landed` entry like a waiting one. |
| `landing-on-fix` | `check`, `land` | refused | No second CI run after a green fix: nothing a run says there is read. |
| `landing-on-fix` | `main-moved` | `landing-on-fix` | Main is recorded; same attempt. The merge now owes a clash check. |
| `landing-on-fix` | `merged-main` | `landing-on-fix` | The clash check merged main into the branch: the merged head is recorded. |
| `landing-on-fix` | `conflict` | `fix-filed` | The clash check found a clash with what landed in between: a conflict fix on the branch, as always. |
| `landing-on-fix` | `merged-after-fix` `{ sha, mainSha?, clash? }` | `merged-after-fix` | The original's PR is on main as `sha`. Refused without `clash: 'clean'` when main is not the fix's merge commit (`afterFixMerge`). `afterFix` is written; `ci` is `{ verdict: green, by: fixed-by-pr, rerun: false }`. |
| `landing-on-fix` | `land-rejected` | `landing-on-fix` | GitHub refused the merge: a new attempt, main taken as moved (the clash check runs unless the event that follows names a main that is still the fix). Never a CI run. |
| `merged-after-fix` | `smoke-running` `{ checks? }` | `smoke-running` | `smoke` is `{ state: running, checks, on: <merge sha>, startedAt }`. `checks` defaults to `SMOKE_CHECKS`. |
| `smoke-running` | `smoke-passed` | `smoke-passed` | `smoke.state: passed`. |
| `smoke-passed` | `landed` | `landed` (history) | Landed on the merge commit of `merged-after-fix`. The attempt closes `landed`. |
| `smoke-running` | `fix-merge-failed` `{ failedChecks, revertSha, why? }` | `fix-merge-failed` | Both fields are required. The attempt closes `reverted` (merge sha, revert sha, failing). `fixMerge`, `fix` (kind `smoke`, model `Fable`), `outcome` (kind `smoke`) and `needsLook` are written; `ci` and `afterFix` go. The slot is free. |
| `fix-merge-failed` | `rejoin` `{ head }` | `waiting` | The fix for the smoke failure is on the branch: a new head. It goes through the full cycle and gets its one CI run on that head. `fixMerge` stays on the entry. |
| `fix-merge-failed` | `start`, `check`, `land`, `merged-after-fix` | refused | Nothing but its fix moves it on. |
| `fix-pending`, `fix-open`, `fix-landed` | `rejoin`, `land`, `check` | refused | No hand fix and no skip: a new head pushed onto the branch, or a merge without a landed fix, is not a way on. |
| `merged-after-fix`, `smoke-running`, `smoke-passed` | `pause`, `skip`, `remove` | refused | The merge is on main: the smoke test decides. |
| every other live state of the flow | `pause`, `resume`, `move`, `remove`, `skip` | as for every entry | Taking an entry out of the line by hand stays possible (it lands nothing). `resume` goes back to the state it was paused from (`fix-merge-failed` included). |

`redo` guard (rule 6): `mayCheck(entry, head)` answers `{ ok, why }`. It is `ok` for a head that has had no verdict
yet. For an entry with a red verdict it refuses every head: the red one, and, once the fix has landed, any other (the
entry merges with no second run). It is `ok` again only for a new head after a failed fix merge and its `rejoin`. The
runner asks it before it starts a CI run.

### Merged right after its fix (Dec 2 2026)

Brett, Dec 2 2026 (voice): "when a build's CI fix PR merges green, merge the original PR right away. No second CI run
on it. Only if something else landed on main in between, check for a clash first. Right after that merge, run a quick
smoke test on main. If it fails: revert the merge on main, give the build a new status 'fix-merge-failed', hand it to
a Fable fix, and push a phone alert saying what broke and what was done. If it passes, carry on to install as usual."
It happened by hand that night: PR 1064 was merged after its fix PR 1068 without another CI run.

**The merge.** `afterFixMerge(entry, { mainSha })` answers `{ ok, ci, clashCheck, why }`:

| Answer | When |
| --- | --- |
| `ok: false` | The newest fix link is not `fix-landed`. Nothing merges before a fix is on main. |
| `ci: false` | Always. The green fix PR is the verdict; there is no second CI run. |
| `clashCheck: false` | `mainSha` is the fix's merge commit (`fixes[n].sha`): nothing landed in between. Merge right away. |
| `clashCheck: true` | Main moved since the fix landed, or one of the two commits is not known (not known is not "has not moved"). The runner checks for a clash first: clean → `merged-after-fix` with `clash: 'clean'`; a clash → `conflict` (a conflict fix on the branch). Still no CI run. |

**The smoke test.** It runs on main on the VPS, on the merge commit, right after the merge. `SMOKE_CHECKS` names what
it runs: `lander`, `pipeline` and `account-switch` (the three test sets) and `console-health`. It is quick by
design: it is not CI and never stands in for it. The entry holds the slot until it ends, so nothing lands on top of a
merge that may be reverted.

**Failed.** The runner reverts the merge on main first, then sends `fix-merge-failed` with the failed checks and the
revert commit. The engine records it and hands back the fix request (`smokeFixRequest`: kind `smoke`, model `Fable`,
priority `P0`, on the build's own branch, since the build is off main again and there is nothing on main to fix; id
`fix-<build>-smoke-<merge sha>`, one per merge). `fixMergeReason` gives the plain words for the status, the fix build
and the phone alert: what broke (the failed checks) and what was done (the merge reverted, as which commit, a Fable
fix has it). `needsLook` is set: the host raises the alert. The build's status `fix-merge-failed` is shown in the
orchestrator, on the Pipeline screen and in the API.

### Records

Entry (landing-entry@1) additions:

| Field | On | Shape |
| --- | --- | --- |
| `fixes` | the original | `[{ n, build, branch, pr, state, at, failedHead, failedChecks, runUrl, sha? }]`, oldest first. `state` is one of `fix-pending`, `fix-open`, `ci-red`, `fix-landed`. |
| `fixFor` | a fix entry | `{ entry, build, attempt, failedHead, failedChecks }`: the original's entry id and build id, the attempt number. |
| `fix` | the original, while `fix-pending` | the request the host files (kind `ci`: `attempt`, `base: main`, `branch: fix/<build>-<n>`). |
| `ci.by` | an entry merged on a fix | `fixed-by-pr`; `ci.fix` is the fix PR, `ci.checks` the checks it was for, `ci.rerun` is `false`. |
| `afterFix` | the original, while on main | `{ fix, pr, fixSha, mainSha, mainMoved, clash, mergeSha, at }`: the fix attempt and its PR, main right before the merge, `clash` `not-needed` (main had not moved) or `clean`, the merge commit. |
| `smoke` | the original, from `smoke-running` | `{ state, checks, on, startedAt, endedAt?, failed? }`; `state` is `running`, `passed` or `failed`. |
| `fixMerge` | the original, from `fix-merge-failed` on | `{ mergeSha, revertSha, failedChecks, at, fix, pr, head }`: all three of merge sha, revert sha and failed checks are required. Kept after the rejoin. |
| `fix` (kind `smoke`) | the original, while `fix-merge-failed` | `{ id, kind: smoke, model: Fable, branch: <the build's branch>, priority: P0, failing, mergeSha, revertSha, text, ask }` |
| `mainMoved` | the original, while `landing-on-fix` | `true` after `main-moved` or `land-rejected`: the merge owes a clash check. |
| `needsLook` | the original | `true` from the third fix attempt on (`FIX_BANNER_AFTER`): the host raises a systems check banner item. The chain goes on. |

Builds store (builds@1), written by the lander:

| Field | On | Shape |
| --- | --- | --- |
| `fixFor` | the fix build | `{ build, attempt, failedHead, failedChecks }` |
| `fixPrs` | the original build | `[{ build, pr, branch, attempt, state, at }]`, oldest first, same states as the links above |

### The VPS runner (lander@1) on the same rules

`deploy/lander/run.mjs` works on the builds store, one build at a time. The flow above maps to:

| Line state | Builds store |
| --- | --- |
| `fix-pending` | original: `failed` in `running-ci`, `failure.kind: ci-red`, `failure.retry: fix-pr`, newest `fixPrs[]` link `fix-pending`; the fix build is `building`, a hand build whose session is named after it (`axf-<fix build id>--<agent>`: the VPS watchdog reads the builds store, so the session belongs to the fix build's open record and needs no entry anywhere) |
| `fix-open` | the fix build is at `build-complete` or in a landing phase; the merge line puts it right ahead of its original |
| `ci-red` (a fix) | the fix build is closed (`failed`, stopped, `failure.stopped: fix attempt n was red`), its PR closed; no other attempt is opened (rule 15): the original is `failed`, `failure.retry: hold`, `failure.stopped` and `failure.fixFailed` carry the reason, one phone alert |
| `fix-landed` | the fix build is `landed`; the original's link says `fix-landed` |
| `landing-on-fix` | original: its PR is merged right after the fix build lands, with no CI dispatch; a clash check (main merged in, `main-repull.mjs apply`) only when main is no longer the fix's merge commit |
| `merged-after-fix`, `smoke-running`, `smoke-passed` | original: merged on main with the verdict `fixed-by-pr`, the smoke test running or passed; then `landed` and install as usual |
| `fix-merge-failed` | original: status `fix-merge-failed` with the merge sha, the revert sha and the failed checks; a Fable fix build is filed for it and a phone alert is pushed |

The runner's side of the last three rows lands with the same build (`lander-merge-the-original-right--6tgq`); the
engine and the fixture above are the contract it is held to.

## The lander's settings (lander-settings@1, Dec 1 2026)

One true source: the lander's own settings file on the VPS (`<lander data dir>/config.json`) on top of the values
the repo ships (`deploy/lander/config.json`). One writer: `deploy/lander/settings.mjs`. The lander reads them on
every tick, so a change is live within a minute.

Settings, the size cap first: `sizeCapLines`, `enabled`, `flakyReruns`, `maxAttempts`, `maxFixes`, `ciTimeoutMin`,
`fixTimeoutMin`, `backoffBaseMin` / `backoffFactor` / `backoffMaxMin`, `requiredChecks`, then `ciNoneKickMin`,
`notifyAfterAttempts`, `fixStartTries`, `cleanup`, `workflow`, `mergeMethod`.

Every value is checked before anything is saved. A value out of range is refused with the reason (never clamped),
and one bad value in a patch saves nothing of it.

| | Read | Change |
|---|---|---|
| CLI | `node deploy/lander/settings.mjs get [key]` · `keys` | `… set key=value…` · `reset key…` (also `run.mjs set`) |
| REST (the gate plugin's API) | `GET auto-lander/settings` | `POST auto-lander/settings {key: value, …}` |
| MCP (plugin commands) | `auto-lander-settings` | `auto-lander-settings-set` |
| Voice (AmberX) | "what is the lander's size cap" | "set the lander size cap to 3000" |

Findable and drivable (H2): every setting is in the console's search and Settings search ("lander", "size cap") and is
a console-control target, `setting:lander.<key>`, on the lander card of the Pipeline screen's Services view
(`view:pipeline/tab:pipeline.view=services/panel:service.lander/setting:lander.sizeCapLines`). `open` lands on the
card; `state` and `set` go through the console service `axf.lander-settings@1` to the same writer (REST
`/api/console-control`, the `console_control_*` MCP tools, `axf console set …`, voice). The list is declared in the
build orchestrator's `control-settings.json` and appended last to the control inventory.

These are the routes the pending builds `auto-lander-settings-log-placeholder` and
`auto-lander-status-tab-rest-mcp-settings` planned; both were merged into build
`pipeline-tighten-up-all-in-one-build`.

## One surface, four transports

| What | REST | MCP | CLI | Voice | Deep link |
| --- | --- | --- | --- | --- | --- |
| The line (fix chain under each original) | `GET /api/plugins/merge-queue/landing` | `merge_queue_landing` (plugin-commands@1) | `node framework/cli/landing-line.mjs status`, `node deploy/lander/run.mjs line` | `merge-queue.landing` ("what is landing") | `view:merge-queue` | <!-- axf-plugin:merge-queue -->
| A build's fix PRs | `GET /api/plugins/build-orchestrator/fix-prs/<build>` | `build_orchestrator_fix_prs` (read), `build_orchestrator_action_fix_prs` (opens it) | `orchestrator.mjs fix-prs <id>`, `axf build-orchestrator fix-prs --build <id>`, `node deploy/lander/fix-pr.mjs status <id>` | `build.fixPrs` ("fix PRs of …") | `row:<build>/fix-pr:<n>` | <!-- axf-plugin:build-orchestrator -->
| A fix build's branch (fix-branch@1) | the `branch` of each attempt in `GET /api/plugins/build-orchestrator/fix-prs/<build>` | `build_orchestrator_fix_prs` (each attempt's `branch`) | `node deploy/lander/fix-pr.mjs branch <fix build>`, `… branch <build> --attempt <n>` (`--json`: `fix-branch@1`), `orchestrator.mjs fix-prs <id>` | `build.fixPrs` (reads the same record) | `row:<build>/fix-pr:<n>` | <!-- axf-plugin:build-orchestrator -->
| A plan item's fix PRs | `GET /api/plugins/plan-studio-2/fix-prs/<item>` | `plan_studio_2_fix_prs` (read), `plan_studio_2_action_fix_prs` (opens it) | `tree.mjs fix-prs <item>`, `axf plan-studio-2 fix-prs --plan_id <item>` | `plan.fixPrs` ("fix PRs of the … plan") | `action:plan-studio-2.fix-prs:<item>` (the plan comes forward); each link carries the orchestrator's `row:<build>/fix-pr:<n>` | <!-- axf-plugin:plan-studio-2 -->

Every transport answers with the same record (`fix-prs@1`: `{ build, fixFor, fixPrs, chain, state, label, needsLook }`).

`row:<build>/fix-pr:<n>` is the deep link everybody writes. In console-control@1 a fix attempt is a row of the build's
own, like a step: its address is `row:<build>/step:fix-pr-<n>` (`fixPrAddress`). The console and its API take the deep
link and read it as that address (`fixPrAddressOf`), so `console_show row:<build>/fix-pr:2` focuses the second fix
attempt on the build's card. No new address kind was added.
