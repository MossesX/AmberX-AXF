# Lander loops on "main is not merged into the build yet" after a failed fetch: build report

Build `lander-loops-main-not-merged-build-yet` (Pipeline 2.0), 8 steps. Report written by step s3 on Dec 6 2026, while
steps s6, s7 and s8 were still running; what it says about the other steps is from their branches as pushed at
10:00 AM UTC.

## What happened

Dec 5 2026, 8:14 to 8:28 PM ET, X Gallery (B-0006). Fix PR #1104 landed and X Gallery's PR #1103 merged at 8:14 PM.
The lander opened PR #1105 for the last two steps and logged "main merged into PR #1105 (60d0a8f2b)"; the same pass
logged "PR #1103: fetch failed". The merge had used the main the checkout still had. From 8:16 PM every pass said
"fix attempt 1 is on main, and main is not merged into the build yet: CI runs on the merged head only" and merged
nothing: the branch stayed 4 ahead and 37 behind. The build kept the active place, so nothing else was launched and
all six slots sat free. Nothing noticed.

The same line is in the lander's log for another build on Dec 4 (`x-gallery-mockup-at-demo-amberxai-com`, ten minutes
apart): it was not the first time.

## What was built

| Step | What | Where |
|---|---|---|
| s1 | The lander fetches main and proves it (local `origin/main` is what `git ls-remote` names) before every merge of main; a failed fetch merges and records nothing and the pass tries again ("fetch failed, attempt N"). In the branch that printed the line, main is merged that pass when git says it is not in the head | `deploy/lander/fetch-main.mjs`, `deploy/lander/run.mjs` |
| s2 | The `lander` data-store namespace and the `lander_stalls` table (one row per key `lander/stalls/<id>.json`) | `services/axf-data/tables.py`, `framework/schemas/data-store-paths.json` |
| s3 | The watchdog's stall rule, the phone alert type, the tests, this report | `deploy/watchdog/lander-stall.mjs`, one hook line in `deploy/watchdog/layer2.mjs`, `notify.json` of the build orchestrator, `deploy/lander/test-stale-main.mjs`, `deploy/watchdog/test-lander-stall.mjs` |
| s4 | API: list, one build, clear | `server/lander_stalls.py` of the build orchestrator |
| s5 | CLI: `status`, `list`, `clear` | `framework/cli/lander-stall.mjs` |
| s6 | Console: the Lander stall panel | the build orchestrator's `web/` |
| s7 | UI Review options for the panel | the build orchestrator's `assets/` |
| s8 | Systems check `lander-stall` | the systems check plugin |

## The stall rule (s3)

A pass is the one summary line the lander prints per tick (`<time> <build> <status> <line>[ ERROR …]`, in
`/var/log/axf-lander.log`); without a log, its service record. The watchdog remembers each pass with the build's PR and
head as they were when it saw it.

- **Stall:** the same line 5 passes in a row for a build, with the same head sha, PR and status. `detectStall(passes, { n = 5 })` is pure.
- **Not a stall at 5:** a line that says work is under way ("CI is running", "fix session … works on", "waits for an
  account", "failed, attempt N: …"). Those count after 90 passes. The lander's log has "CI is running" up to 259 times in
  a row for one build; at 5 this alert would fire on every CI run.
- **Never:** "stopped, needs Brett": that build already had its own alert.
- **Not judged:** a build whose last pass is over 10 minutes old (a lander that stopped is another rule's catch).

On a stall the runner, called once per layer-2 pass:

1. writes the row `lander/stalls/<build>.json` through `framework/core/data-files.mjs`:
   `{ $axf: 'lander-stall@1', id, build, line, passes, since, lastSeenAt, state: 'stalled' | 'cleared', action, alertedAt, clearedBy, clearedAt }`;
2. acts: one lander pass for that build (`run.mjs tick --only <build>`, the watchdog's existing lander nudge). With s1
   that pass fetches main again and merges it when the build is behind. The result is the row's `action`;
3. sends one alert to the phone (`watchdog.lander-stall`, high priority, key `watchdog:lander-stall:<build>:<since>`),
   adds a note to the build and a line to the watchdog's action log.

While the stall lasts the row's `passes` and `lastSeenAt` follow and nothing is sent again. When the line, head, PR or
status changes, or the build lands, the row is cleared (`clearedBy: watchdog`). A row cleared by hand re-arms the rule:
only passes after `clearedAt` count, so 5 more are a new stall with a new alert.

Settings, in the watchdog's own settings file (`layer2.mjs set`): `landerStall` (false = off), `landerStallPasses`,
`landerStallWorkingPasses`, `landerStallFreshMin`. `node deploy/watchdog/lander-stall.mjs scan` shows what the rule
sees and changes nothing.

Run read-only against the live host on Dec 6 2026, 9:38 AM UTC, the rule found a real stall that nothing had flagged:
`watchdog-rule-nothing-dead-may-hold-line`, 32 passes since 9:04 AM UTC, "3 commit(s) landed on main since fix PR
#1115 … ERROR store: the builds store did not keep: status merging-main (store has failed), attempt".

## Tests

| Run | Result |
|---|---|
| `node deploy/watchdog/test-lander-stall.mjs` | 9 of 9 pass |
| `node --test deploy/watchdog/` (every watchdog test, the new ones included) | 58 of 58 pass |
| `node deploy/lander/test-stale-main.mjs` with s1's `fetch-main.mjs` in place (its draft, copied in for the run) | 5 of 5 pass |
| `node deploy/lander/test-stale-main.mjs` on the s3 branch alone | 5 skipped: `fetch-main.mjs` is s1's file and is not on this branch |

`test-stale-main.mjs` uses real git in a temp folder: a bare origin, the lander's checkout with the old main, a second
clone where 37 commits (the fix among them) land, and the PR branch 4 ahead. A `git` first on PATH fails `git fetch` as
many times as the test asks. It covers: the Dec 5 scene itself (the old main "is in" the branch, the real one is not,
the rule only repeats its line); a fetch that fails once is retried and the merge uses the fresh main; a fetch that
keeps failing merges, pushes and records nothing, says "fetch failed, attempt 1", then "attempt 2", and merges on the
pass the network is back; the build 37 behind gets main merged that pass by the lander's own merge routine and CI may
then run on the merged head only; a head that already holds main is not merged twice.
It drives `fetchMain` and the lander's `pullMain` through a small driver of its own, in the order the lander calls
them, the way `test-merge-after-fix-flow.mjs` does. It does not run `run.mjs tick` itself: s1's change to the tick was
not final when this was written.

`test-lander-stall.mjs` covers the rule (5 in a row is a stall, 4 is not; another line, a new head, another PR or
another status resets the count; the 90-pass lines; the re-arm) and the runner through a real layer-2 pass on a plain
JSON store: the row, the action, one alert, the follow, the clear, the re-arm, the off switch.

## Open, for whoever lands this

1. **The API reads another folder than the one the rows are in.** s2's map, s5's CLI and the watchdog use the
   namespace's folder, `<projects>/amberx-axf/_data/lander/stalls/<build>.json`. s4's `lander_stalls.py` reads
   `<console data>/lander/stalls/` (`stalls_dir()`: `AXF_LANDER_DIR` or `.axf-console/lander`, plus `stalls`), which no
   data-store rule maps. As pushed, the API and so the panel show no stalls and Clear answers 404. Fix, one line in
   `server/lander_stalls.py`: `stalls_dir()` returns `_ds()._roots()["projects"] / "amberx-axf" / "_data" / "lander" / "stalls"`.
   s3 could not make it: the file is s4's.
2. **States.** The watchdog writes `stalled` and `cleared` (s2's table, s8's check). s4 reads any state that is not
   `cleared` as `open`, and s5 also knows `watching`; both read the watchdog's rows correctly. s4's clear adds
   `clearedWhy`, which the table has no column for.
3. **CI does not run `deploy/lander/test-stale-main.mjs`.** The workflow names the lander's flow tests one by one and
   the workflow file is outside this step. `deploy/watchdog/lander-stall.test.mjs` is a one-line file that puts the
   stall tests under the name the existing watchdog CI line picks up; the lander test needs its own line next to
   `test-merge-after-fix-flow.mjs` in `.github/workflows/android.yml`.
4. **The action is a nudge, not a release.** The watchdog runs one lander pass for the stalled build; it does not take
   the active place from it. A build that stays stalled after that keeps holding the line until someone acts on the
   alert. Releasing the place by rule would be the next step if this alert keeps firing.
