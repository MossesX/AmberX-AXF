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
