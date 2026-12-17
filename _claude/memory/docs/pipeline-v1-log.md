# Pipeline v1 build-out log

One line per round of the automatic pipeline build-out loop (spec `/root/axf-archive/pipeline-v1/brief.md`, state
`/root/axf-archive/pipeline-v1/state.md`, runner `loop.sh` in the same folder). Times UTC.

- 2026-12-12T08:33Z round 1: died at start (brief.md missing, Fable not available). Nothing built.
- 2026-12-12T08:35Z round 2 (Opus): rebuilt the missing brief.md from Brett's words + PIPELINE.md. Built the step brief
  template: `pipeline.step_brief` = rules, step, files it may touch, `Done means:` (step's own `checks` first, then
  `contract.json` → `stepBrief.doneMeans`). Why: Brett said "define the briefs"; the runner will hand this brief to
  whoever builds a step. Result: test.py all ok, PR #1179.
- 2026-12-12T09:20Z round 3 (Opus): contract lock check in Build Studio's test.py (CI): PIPELINE.md's move table =
  contract.json → pipeline; web/pipeline.ts StepStatus = stepStatuses; the fields `pipeline/next` really sends =
  `QueuedBuild` / `PipelineStep` (new full step type). Why: a check beats a rule, and the adapter is built against these
  types next. Proven: drifting the table or dropping a TS field turns it red. Result: test.py all ok, PR below.
- 2026-12-12T09:30Z round 4 (Opus): the pipeline brake. `contract.json` → `pipelineControl.cap` = 1 (raising it is a
  reviewed PR); pause / resume (`pipeline/pause`, `pipeline/resume`, voice) kept on the store with who/when/why.
  Enforced in code: `pipeline/next` / `build-studio@1.next` hand out nothing while paused and at most cap − running; a
  report that starts a build is refused 409 while paused or full; started builds keep reporting. Why: the adapter
  (spec item 3) must not exist before there is a brake. Result: test.py all ok (both data modes), PR #1181.
- 2026-12-12T10:10Z round 5 (Opus): the first real adapter, plugin `pipeline-v1` (off by default), splitter only.
  Provides build-pipeline@1 (status / accept / recall); `split-next` (`{dryRun?}`) takes `build-studio@1.next(1)` (the
  brake decides), asks `parallel_groups` and reports queued → splitting → building with the groups in the note. No
  runner, timer or watchdog; it only reports. Why: next missing spec piece (item 3) now the brake exists; the splitter
  is its smallest part. Result: its own test.py (scratch store: swap, accept/recall, pause, cap, dry run, real split,
  history, Build Studio off) all ok, picked up by CI's plugin test glob. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T10:45Z round 6 (Opus): the runner's plan before its hands. `build-studio@1.running()` hands out the builds
  already in the pipeline (same shape as `next`: rules, briefs, step statuses); pipeline-v1 `server/runner.py`
  `plan_steps(groups, steps)` says which steps run now (current group's todo steps only, running ones never twice, a
  failed step blocks, all done = ready for testing, a step outside the groups never runs); `POST next-steps` answers it
  with the briefs of the steps to run, starts nothing. Why: the launcher (next round) must know exactly what to launch,
  and "parallel steps never share a file" is enforced here. Result: pipeline-v1 test.py 35 checks ok, Build Studio test ok. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T11:20Z round 7 (Opus): the launcher's plan and the step finish report, still launching nothing.
  pipeline-v1 `server/launcher.py`: `POST launch-plan` (`{id?, step?}`) answers exactly what a step's launch would run
  (one worktree per build off origin/main on `claude/pv1-<id>`, the step's brief as the only hand-over,
  `deploy/claude-headless.sh` with `--model` Opus or Fable by full id; Sonnet/Haiku/anything else refused, never coerced);
  `POST finish-step` (`{id, step, since, ok?, result?, dryRun?}`) reports the step done | failed with its files from the
  build's worktree diff, and fails a step that touched files outside its list (group siblings' files excepted). Why: the
  real launch next round only runs this argv, and "files it may touch" is now checked, not trusted. Result: pipeline-v1
  test.py all ok (git worktree in a scratch dir), Build Studio test ok. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T12:00Z round 8 (Opus): the real step launch, still only on a call. pipeline-v1 `POST run-step` (`{id?, step?}`)
  launches one step the runner plan says runs now: refused while paused, for a step of a later group or a blocked build;
  reports the step running first (a refused report starts nothing), then runs the launch plan exactly (worktree once per
  build, the brief file, start commit kept as git ref `refs/pv1/<step>`, `deploy/claude-headless.sh` detached); a launch
  that fails is reported failed. `POST collect` (`{id?}`) reports every launched running step whose run has ended (the
  launcher's own `session-end` line in events.jsonl): exit 0 = done from the worktree diff, else failed. Why: the
  state's NEXT; the last piece before PR + CI watch. Result: test.py adds a scratch repo with an origin and a stub
  launcher (argv, brief, worktree, ref, done, failed, paused, later group, blocked) all ok. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T12:20Z round 9 (Opus): PR + CI watch. pipeline-v1 `server/prci.py`: `POST open-pr` (`{id?, dryRun?}`) once the
  runner plan says every step is done: commits what the steps left in the build's worktree, pushes `claude/pv1-<id>`
  (never a force push), opens one PR against main (a build with a PR keeps it), dispatches `android.yml` once (broker
  pushes start no PR run) and reports building → testing with the PR; refused while paused, before all-done, or with
  nothing on top of main. `POST check-ci` (`{id?}`) reads the branch's latest `android.yml` run for the worktree's head:
  none / older commit / still running waits and reports nothing; green → built; red → fix-pr naming the failing jobs.
  Only `git` and `gh` run (argv, never a shell). Why: the state's NEXT. Result: test.py adds a stub gh in the scratch
  repo (dry run, paused, commit + push to origin, one PR, dispatch once, waiting cases, red, green) all ok. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T12:55Z round 10 (Opus): the fix run on red, launch half, plus the fix cap. Build Studio: `contract.json`
  → `pipelineControl.fixCap` = 3, enforced in `model.pipeline_report` (a report with one more new `fixPr` is refused
  409, the build is reported failed instead; `control()` shows `fixCap`). pipeline-v1 `server/fixer.py` + `POST fix-pr`
  (`{id?, dryRun?}`): for a build in fix-pr, attempt n = its fix PRs + 1 on its own branch `claude/pv1-<id>-fix<n>` and
  worktree off the build's pushed branch (a fix is its own PR), the fix brief (rules, PR, attempt of cap, failing jobs,
  `gh run view --log-failed` tail capped at 150 lines / 8000 chars, Done means: never weaken a check, never push
  yourself) through the same launcher (Opus/Fable only); refused while paused, never launched twice, past the cap
  reports failed. Why: the state's NEXT; a cap before a fixer so it can't loop forever. Result: Build Studio test and
  pipeline-v1 test all ok. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T13:30Z round 11 (Opus): the fix PR itself. pipeline-v1 `POST collect-fix` (`{id?, dryRun?}`): for a build
  in fix-pr whose fix run ended, exit 0 with changes → commit in the fix worktree, push `claude/pv1-<id>-fix<n>` (never a
  force push), open its own PR stacked on `claude/pv1-<id>`, dispatch `android.yml` once on it, report the `fixPr`
  (Build Studio works out `retest`) and fix-pr → testing; a run that failed or changed nothing → the attempt is reported
  abandoned (a `fixPr` with no number, counts toward fixCap). `check-ci` reads the open fix PR's own branch (green → fix
  PR green, waits for its merge-in; red → fix PR red + fix-pr), never the build branch's old red run (that would have
  looped fix-pr until the cap). Build Studio: a `fixPr` with no number is its own entry (PIPELINE.md says so). Why: the
  state's NEXT. Result: Build Studio test and pipeline-v1 test all ok (stub gh: PR #88 red, attempt 2 abandoned,
  PR #89 green, merged, built, cap). <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T14:10Z round 12 (Opus): merge a green fix in. pipeline-v1 `POST merge-fix` (`{id?, dryRun?}`): for a
  testing build whose latest fix PR is green, `gh pr view` first (its base must be `claude/pv1-<id>` and its head that
  fix's own branch; one already merged is not merged twice), `gh pr merge <n> --merge` (never admin, squash, rebase or
  force), the build's worktree fast-forwarded (`git merge --ff-only`), `android.yml` dispatched once on the build's
  branch, the fix PR reported merged (ci pending); the build stays testing and `check-ci` reads the build branch at the
  new head (green → built). Refused while paused; a refused gh merge reports nothing and moves nothing. Why: the state's
  NEXT; before it a green fix never reached the build's PR. Result: Build Studio test and pipeline-v1 test all ok.
  <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T18:40Z go-live (hand build, Opus; Brett's voice order "Remove the stub: pipeline-v1 goes live"): Build
  Studio's stub adapter removed (off = `none` / `off`, queued builds wait); new read routes `pipeline/running` (with
  groups + the brake) and `pipeline/groups`; the Orchestrator banner always shows the adapter, its state and the
  driver's last pass. Pipeline v1 on by default and `built`, brake unchanged (cap 1, fixCap 3, pause / resume). New
  pieces `land` (built → landing → landed, `gh pr merge --merge --match-head-commit`, clean-up) and `give-up`. The
  driver: `server/driver.py` (one bounded pass, the pieces in order), `drive.py` on the VPS host against Build Studio's
  REST, cron every 2 min under flock (`deploy/host.sh`, from `install-console.sh`), one alert per stuck build. Found by
  reading the real launch path before any live run: steps had no permission mode (could not edit), the claude-sync
  SessionStart hook pours ~14k `_claude/` files into a fresh worktree (every step would fail its file check and
  `open-pr` would commit them) → `--settings {"disableAllHooks":true}`; the launcher's own `pv1-*.log/.jsonl` were
  untracked files in the diff → `info/exclude`; run names over 48 chars never matched `session-end`. Result: both
  tests all ok, PR #1192. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T18:49Z first live pass on the VPS after #1192 deployed: `drive.py` crashed at import
  (`ModuleNotFoundError: plugin_services`): it took `apps/` as the checkout root, one level short, so the console server
  wasn't importable and worktrees would have been made off the wrong path. Fixed (`REPO = HERE.parents[3]`); test.py now
  loads drive.py itself (root, capability lookup, its REST client). PR #1193, merged and deployed 19:03.
  <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T18:52Z live run A, smoke build `p-9d3c55c9` (one docs line), driven by hand passes with the fixed driver
  (same flock, same `/opt/axf` repo and launcher) while #1193 was in CI: queued → split → real headless step on Opus in
  `/root/axf-builds/pv1/worktrees/p-9d3c55c9` (5 s, 3 turns, $0.39; `git status` showed only its one file: the hook-off
  and the excludes worked) → PR #1194 + CI dispatched → CI green at the tested head → landed 18:54 (9d6fae75), worktree
  and branch removed, "Landed on main" alert raised. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T19:04Z live run B, red-CI drill `p-ba4c72f8`, driven by the cron alone: 19:06 taken + step launched (it
  planted `DRILL = "red"` and a check that wants green, as told) → 19:08 PR #1195 → 19:14 CI red (Web Dev Console job)
  → fix 1 of 3 launched on Opus with the failing log → 19:16 fix PR #1196 stacked on the build branch (it changed only
  `DRILL = "green"`; the check untouched) → 19:24 fix PR green, merged into the build branch, CI re-dispatched → 19:32
  build CI green at the new head → landed (02194055), worktrees and both branches removed. Also seen: a pass during the
  console's restart printed "pipeline-v1 is not on" for a 503; the message now tells an off plugin (404) from a console
  that didn't answer. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-12T19:32Z live run C, clean-up `p-986d3486`, cron alone: removed the smoke doc, drill.py and the drill check →
  PR #1197 → CI green → landed 19:44 (1be52b92). Main is back to no throwaway files. Three real builds went queued →
  landed through the live pipeline, one through a red CI and a fix PR. Report `_claude/builds/reports/pipeline-v1-goes-live.md`.
  <!-- axf-plugin:pipeline-v1 -->
- 2026-12-13T00:30Z round 13 (Opus): the go-live hand build had already done round 12's NEXT (land, driver, cron, the
  scratch round-trip in test 6i, three live builds landed). The one spec gap left was item 4's "brake in Build Studio":
  pause / resume were routes, voice and MCP only. Now the Orchestrator toolbar's first item is **Pause the pipeline**
  (toolbar asset, checked while paused, stays out of More on a phone), the banner shows who paused, when and why or
  active / cap / room and the fix cap, and pause / resume are console-control actions too.
  Build Studio test.py `run_brake_ui` locks it. PR #1199. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-17 jam fix (Fable, build `p-96427b00`): built into the driver, not a rule. `collect` no longer reports a
  crashed or failed step failed: `server/jam.py` re-runs it in a fresh session (try 2 and 3 on Fable with the failure
  and the last log tail), then a Fable fix run (it reads the failures and the fix library when there is one), then one
  more run; the try shows in the step's result in Build Studio; stages are git refs in the build's worktree
  (`refs/pv1-jam/<step>/<stage>`), no data file. Only then the driver reports the build failed (`fail_blocked`), which
  frees the line, and the next queued build starts in the same pass. A failed launch is tried three passes. Alerts
  (`drive.py tell`): one per build and reason (`pipeline-v1:stuck:<id>:<reason>`), banner at once with what the driver
  is doing, every channel at 15 min, and the axHub tool in `AXF_PIPELINE_ALERT_TOOL` when the phone has been offline
  over 30 min. Open for Brett: axHub has no text or mail service yet, so that variable is unset and an offline phone
  gets the banner alert "Pipeline alerts can't reach the phone" instead. test.py covers each line. <!-- axf-plugin:pipeline-v1 -->
- 2026-12-17 a dead login is not a crash (Fable, build `p-96427b00`). Why: on Dec 16 the hulu0241 login ended ("this
  login reached its time limit and cannot be renewed"), step 1 of Notes & Tasks died in 4 seconds, the driver called it
  a crash and the line was held over 21 hours. Two causes: `claude-workers.mjs hit` did not know that message (its
  AUTH_RE does now), and the driver had no notion of a login. Now `collect` (and `collect-fix`) ask the router first:
  a run that ended on a sign-in failure marks the account out (`limit <name> --kind auth`, until 10 min after the dead
  run, never extended by later passes), counts no try and runs the same stage again on the account the routing gives
  next for the same model (the one build account, else the router's pick, else the console's account). With none left
  the build waits: its note and the step's result say which account needs a sign-in, nothing behind it is taken or
  failed, `run-step` and `fix-pr` launch nothing onto a login known to be dead, and when the account's time out is
  over the run starts again by itself (a dead login ends in seconds and costs nothing; a live one carries on). One
  alert per account (`pipeline-v1:signin:<account>`, error = every channel, opens Claude accounts), raised once and
  resolved when the launcher's events show the account working again. No data file: the step's result text and the
  router's own limits are the record. Not done: the alert opens the Claude accounts page (that account's Sign in
  button is there), it does not start the sign-in itself, since starting one is Brett's held call; and a sign-in is
  noticed at the next try (within 10 minutes), not at once. <!-- axf-plugin:pipeline-v1 -->
