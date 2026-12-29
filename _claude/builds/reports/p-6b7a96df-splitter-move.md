# The original pipeline's splitter, moved whole (build p-6b7a96df, step s-43a60558)

Rules version: d28-17da43a4 (the framework's shipped defaults).

## What the original pipeline did that the one running now does not

"The original" is the old console's build-orchestrator plugin at commit `b55cb0029` (Dec 4 2026). "The one running
now" is Pipeline v1 (the old console, it runs today's builds) and its copy in the new console
(`apps/devconsole/plugins/pipeline`, off until the switch). Where the two differ it is said. Found by reading both
sides' code and READMEs; nothing here was run.

### The splitter

1. **It designed the steps.** Fable read the plan and wrote the build steps itself: it could merge, cut and reorder
   the plan's steps, 1 to 40 of them. Today the plan's steps are kept exactly as written; the splitter only fills in
   each step's files and what it waits for.
2. **Every step had a size.** Each step got a time in minutes, 15 at most, and a build whose steps were too big or had
   no time was split again. Today a step has no size; only Build Studio's 30 minute clock asks about a long run.
3. **A step waited only for the steps whose work it needs.** Each step carried its own list (`after`), and a step went
   out the moment a slot was free and those steps were done. Today steps run in rounds: every step of a round must
   finish before any step of the next round starts, so slots sit empty while one slow step ends.
4. **Steps that share a file became one session.** They were joined into one part ("3 plan steps in one session"), so
   no two runs ever touched the same file. Today they stay separate steps and are put in later rounds.
5. **Each step had a worktree of its own, cut from fresh main before it was sent out**, and a step whose branch
   clashed with main got that fixed by its own session first. Today a build has one worktree; a step gets its own only
   when it runs beside others (new console's copy only; Pipeline v1 still shares one folder), cut from the build's
   branch, and main is merged in only if the PR conflicts at the end.
6. **A fallback that still gave separate steps.** When Fable could not answer, the split was one step per planning
   step with dependencies read from the words, or steps cut from the plan's sentences, and the build's note said to
   review them. Today a step the model pass cannot place keeps no files and runs alone.
7. **One splitter per build, with a claim.** A pass wrote its claim before asking Fable and a late answer was dropped.
   Today the pass lock is the only guard.
8. **The split ran in a session of its own** (`split-run.mjs`), with its own time limit and a setting for who splits
   (Fable or the rules). Today it is a call inside the pass.
9. **A build that already had steps was cut to the number of free slots.** Not done today.
10. **A split said who made it**: where it ran, the model, when, how many steps, on the build's record. Today there is
    the split log (files and why a step waits) but not this record.

### Models and accounts

11. **A gate picked each step's model** (the VPS model triage gate): the splitter only suggested, the gate decided and
    logged why, and asked again before a second try. Today a step runs on the model written on it, else the build's.
12. **An upgrade to Fable Brett had not approved parked the build** for him. No such stop today.
13. **Steps of one build were spread over the accounts** (the account with usage left that had the fewest of this
    build's steps). Today the least busy worker is taken; a limit or dead login still moves the run to another account.

### Starting, stopping and money

14. **Budgets.** A cap per build and a cap per day in dollars; at the cap the sessions were ended, Brett was told once,
    and the build went on by itself when the cap allowed. Nothing today.
15. **The hold on main.** After a CI skip nothing new started or landed until main was green again. Nothing today.
16. **The build ID gate and the Rejected list.** A build that failed the intake check was parked as Rejected with the
    reason, and could be put back. Today's only intake checks are the queue limit and the brake.
17. **Duplicates.** A build sent twice, or split twice, was found and removed. Not in today's pipeline.
18. **Hand builds.** A session Brett started by hand got a record, showed on the board, and was landed like a build.
    Today it has no record.
19. **Three triggers.** A pass ran every minute, and also the moment the store changed and the moment a step ended.
    Today: one pass every two minutes, nothing in between.
20. **Priorities.** P0 builds went first, then the oldest. Today the pipeline takes what Build Studio's queue hands it
    (the order is Build Studio's).
21. **Per-build buttons the pipeline answered**: hold, release, retry, rebuild, run CI again, land now, cancel,
    archive, run all, defer. Today the pipeline's own are give up and stop; the rest is whatever Build Studio offers.
22. **Emergency builds had two slots and could only be sent by Brett's own signed-in click** (the console token, MCP,
    voice and sessions got a refusal). Today there is one extra emergency slot; who may send is Build Studio's rule.

### Clashes between builds

23. **A clash with a build not yet on main never held a build.** It was written on the build, answered by itself
    ("run all"), and Brett could answer Run all or Defer per build. Today a queued build that lists a file a running
    build lists is held until that one is done.

### Landing

24. **A smoke test of main after a fix merge, and an automatic revert.** If main broke, the merge was taken back, the
    build got the status "fix merge failed" and a Fable fix build was filed. Nothing today.
25. **Feature check after the merge.** A build counted as complete only after its own checks ran against main at the
    merge commit. Today landed is the end.
26. **Main pulled in and CI run again before a merge on an old head.** Today the merge is of the commit Brett approved
    in the sandbox; main is merged in only when GitHub reports a conflict.
27. **One PR per build made from the steps' branches by a lander of its own** (with its own settings: Landing PRs
    panel, merge queue). Today the build's one branch is the PR and the pipeline merges it.

### Watchdogs and self-repair

28. **A watchdog apart from the pipeline**, on its own timer, with its own log of what it caught and one alert. It
    reset and requeued builds whose session was killed, and gave up after a cap. Today the pass itself re-runs a
    crashed or silent step (the ladder: three tries, a fix run, one more try); if the pass stops, nothing watches it.
29. **Left-over rows cleaned.** Rows whose PR had merged or closed were completed or removed, with a log. Not today.
30. **Expected state.** One file said which sessions and builds may run; anything else was parked, with undo.
    Removed with the old pipeline.
31. **The overnight check-in.** A Claude session looked at the pipeline every 30 minutes and repaired what it could.
    Gone.
32. **The gate drill.** Every night each gate was proved to still catch what it must, with a phone alert on a miss.
    Gone.
33. **The self-check and the "nothing is building while the queue has work" alert.** Today: the stuck alert after
    15 minutes, and that is all.
34. **A step far past its size was flagged** (sized 30 minutes, running 45). Today the time cap asks Brett instead.
35. **Five attempts per build, then a final give-up only Brett or a Fable escalation could reset.** Today the count
    is per step (the ladder) and three fix PRs per build.

### Screens, commands and notices

36. **101 commands by voice, MCP and REST** (status, health, limits, slots, fill, split, requeue, clashes,
    attempts, watchdogs, expected state, build IDs, rejected, check-in, gate drill, services). Today the pipeline has 22.
37. **The Pipeline screens**: Map, List, Activity and Services views, a detail drawer per build, the status table,
    the slots strip, attempts per build, the step dependency view, the watchdog panels, the Rejected list. Today:
    one Pipeline page (the switch, the last pass, alerts) and Build Studio's board.
38. **Custom groups and tabs on the builds board** (saved filters, rules, group actions). Not in today's pipeline.
39. **Build store profiles** (several named stores of plans and builds, one active). Gone.
40. **25 kinds of notice**, each one switchable (launched, ended, launch failed, split, escalated, rejected, idle,
    login needed, step conflict, watchdog caught / fixed / gave up, gate drill miss …). Today: the pipeline's alert,
    gave up, and Build Studio's over time, stuck and status events.
41. **The crew spoke.** The orchestrator said in the crew feed what it split and started. Today's pipeline does not.

### What today's pipeline has that the original did not

So the list is not read as "the old one was better": the sandbox approval before any merge, the test that a fix did
not weaken the tests, the hard fence on a step's files, catching two steps that changed the same file, the forecast
that learns from what steps really changed, the load throttle, the test lane, and no data files at all.

## What this step did

- Copied the original plugin and everything it imports out of commit `b55cb002901b284d022010985890bed846b795d8` into
  `apps/devconsole/plugins/pipeline/reference/b55cb002/`: **451 files** (161 of the plugin, 75 framework files it
  imports to the end of each chain, 180 of the framework as its screens import it, 14 deploy files, 7 of two other
  plugins, 14 of the old console's own). Each is stored under its original path plus `.ref`, byte for byte.
- `reference/MANIFEST.sha256` lists the SHA-256 of every file; `reference/verify.mjs` hashes both sides.
- A CI check of its own, `framework/cli/ci-checks.d/pipeline-reference.json`, keeps the copy whole from now on.
- Nothing is switched on: no code names the folder (the verifier fails if any does), and nothing in it can be
  imported, scanned or run.

## The hashes

`node apps/devconsole/plugins/pipeline/reference/verify.mjs --git`:

    ✓ pipeline reference: 451 files match their SHA-256 (161 of the original plugin, 290 it imports), nothing else in
      the folder, nothing names it; the commit b55cb0029 has the same 451 hashes

Both sides were hashed: the 451 blobs in the commit and the 451 files in the folder. 451 of 451 the same, none
missing. The verifier was also shown to fail: one byte added to a file, one file deleted and one extra file each
gave a named failure and exit 1.

## Things Brett should know

1. **Why `.ref` on the names.** A plain copy made the framework's checks fail at once (theme: 7 findings, JSON data
   writes, own drop-downs, toolbars), because they read everything under the plugin's folder as live code. The files
   could not be changed (the hashes) and the checks should not be loosened for a copy, so the names carry `.ref`. The
   content is the same to the byte; the path inside the folder is the original one.
2. **The commit is not the plugin's last.** It lived seven more days: 49 of its files changed before it was removed
   on Dec 11 (main hold asked before anything pulls main, "the next build starts only when the previous one has
   completely landed", one rule for emergency builds, the Landing PRs panel). `pipeline2.mjs`, `pipeline.mjs` and
   `pipeline-core.mjs` are among them. This copy is the commit Brett named, nothing later.
3. **One baked file was already stale in the commit.** The old console's own copy of `build-pipeline.mjs`
   (`apps/console-web/src/axf/core/`) differed from `framework/core/build-pipeline.mjs` in the same commit. Both are
   in the copy, each as it was.
4. **Not copied, named in the folder's README**: one generated file that was never in the repo, the old console's
   Python server modules, and 16 programs the pipeline started by path without importing them (the headless launcher,
   the lander's runner, the expected-state and gate-drill programs, `main-hold.mjs`). They are in the same commit when
   a later step needs one.
5. **The image.** The new console's image copies the plugins folder, so it grows by about 8 MB of files nothing reads.

## Tests

| Run | Result |
| --- | --- |
| `node apps/devconsole/plugins/pipeline/reference/verify.mjs --git` | 451 of 451 hashes the same, copy and commit |
| The verifier made to fail (a byte added, a file deleted, a file too many) | 3 named failures, exit 1 |
| `node framework/cli/framework-rules.mjs check` | 20 rule checks passed for 457 changed files |
| `python3 apps/devconsole/plugins/pipeline/test.py` | 215 passed, 0 failed |
| `node framework/cli/ci-scope.mjs tests --run` (what CI runs for this change) | 494 passed, 30 red |

The 30 red ones are this box, not this change: 29 were run again on the commit before this one and are red there
too (the old console's plugin tests that need Node 22's `--experimental-strip-types` or a `python` command this box
does not have, and its token-control test), and `init-templates` found a folder another session left in
`/tmp/sweep`. None is in the new console or names the reference folder. The new check `pipeline-reference`, the
pipeline plugin's test, the theme, JSON-data, drop-down, toolbar, plugin-contract and stored-on-axHub checks are
green.
