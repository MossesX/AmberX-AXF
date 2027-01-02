# Pipeline (the new console's own)

The pipeline that runs Build Studio's builds from the new console. A plugin on its own (amberx-plugin@1, it names no
app): its own icon and window, 22 commands, a settings page, five tables on axHub.

It is Pipeline v1's code, brought over as a copy (the splitter, step launch and finish, the jam fix, PR, CI watch, fix
runs, the lander, the driver, the test lane, stop), speaking the contract of the Build Studio plugin's `PIPELINE.md`.
Nothing here imports, asks or needs the old console.

| Part | Where | What it does |
| --- | --- | --- |
| In the console | `index.ts`, `screen.ts`, `shared.ts`, `plugin.json` | the switch, what the last pass did, what it has to tell, its page. Builds nothing: the container can start no process and write no file |
| On the VPS host | `drive.py`, `host/` | the hands: git worktrees, `gh`, headless Claude runs (`deploy/claude-headless.sh`). One pass every two minutes from `/etc/cron.d/devconsole-pipeline` (written by `deploy/install-devconsole.sh`; never for the sandbox) |
| The door between them | `host/door.py` | Build Studio's commands through the shell (`POST /api/shell/run`), asked inside the console's own container so the wall secret never leaves it |

## The contract (PIPELINE.md), as it is spoken

| Contract | Here |
| --- | --- |
| `pipeline.hello` on every pass | first thing in a pass (state `working`), and last (the state the pass found: ready, working, stuck, paused). Switched off: one hello with state `off`, so the driver can be handed back at once |
| `pipeline.next`, `.running`, `.groups`, `.slots`, `.waits` | `ShellStudio.next / running / control / parallel_groups / step_slots / step_waits`: the same methods the pieces called on the old Build Studio |
| `pipeline.report`, with the driver's epoch on every one | `ShellStudio.report`: the epoch the pass was first told goes on every report. An answer that carries another epoch ends the pass (`DriverMoved`); Build Studio refuses a report with an old one |
| `pipeline.kills` | `kill_steps`, first thing in every pass: the run's session is ended and the step reported failed with who asked and why |
| the rules handed in as `rules` | read through the rules store's one door (`node deploy/rules-brief.mjs list`) once a pass and handed in with every `next` and `running`; Build Studio writes them into each brief. The launcher's swap at the start of a run stays, so a run always starts under the list in force then, with its version |
| the driver off = nothing handed out | the pass asks first (`driver.on`); off, it takes, starts and reports nothing and says so on its page |
| `pipeline.fixes` (the Fix Library) | put into the jam fix's fix run and into a CI fix run's brief |
| `forecast` on a step of `pipeline.next` (files steps like it changed beyond their forecast) | added to the splitter's forecast of that step (`learned`) |

## Status and notes: a file per step, brought together once

Every step used to add lines to the same few files (`_claude/THREADS.md`, `_claude/memory/STATUS.md`,
`_claude/memory/decisions.md`, `tracker.json`), so steps with separate code still waited for each other. Now
(`host/notes.py`, the same file in Pipeline v1):

- every step's brief names a notes file of its own, `_claude/builds/notes/<build id>/<step id>.md`, with one
  `## <shared file>` heading per file it has lines for. A step that fails and runs again writes the same file again;
- when every step is done, `open_pr` adds each step's lines to the end of the shared files in step order, removes
  the notes files and makes `tracker.json` again (`notes.fold`), then commits. A pass that runs it again adds
  nothing twice; text under no heading goes to STATUS.md. The notes folder is one git never commits
  (`_claude/builds/*` is ignored but for reports), so a notes file never reaches main;
- these paths, and anything under `changes/` or `sessions/`, are taken out of every step's list by the splitter
  (the plan's own lists too, and a queued build's before it is taken) and never fail a step for a file outside its
  list. Reports and pictures already have names of their own and are left alone.

Tests: `notes_fold.py` (written here; the old console's pipeline does not have it yet: its half is kept on branch
`claude/pv1-p-5e602cfa`, PR #1277, and lands by itself; three steps side by side, a step that fails and runs again,
a build with one step).

## Two steps that change the same file anyway: caught, nothing lost

The splitter's file list is a forecast, so a step sometimes changes a file it did not name. Until Dec 27 2026 the
steps of one round all worked in the build's one worktree: nobody could tell which step had changed what, and a step
that wrote a whole file replaced another step's work without a word. Now (`host/together.py`):

- **A step that runs side by side has a worktree of its own**: `<data>/worktrees/<build id>-step-<step id>`, on its
  own branch off the build's branch as it stands then. A step that runs alone works in the build's worktree, as before.
  The brief, the launcher, the retry ladder and the file check are the same, in that folder.
- **`collect` brings each finished step into the build's branch, in the order the runs ended**, and compares what each
  one really changed (a git merge of the step's branch):
  - different files, or changes to one file that merge cleanly and still pass the **quick checks** (no merge markers;
    a `.json` still parses, a `.py` still compiles, a `.js` / `.mjs` / `.cjs` still passes `node --check`): it goes
    on. The step's result says which file merged cleanly with another step's change;
  - a **real conflict** (git can't merge it, or the merged file fails a quick check both sides passed): the merge is
    undone, so the step that finished first is kept exactly. The other step's work is kept as a commit
    (`refs/pv1-clash/<step id>/<n>`), its worktree is put on the build's branch as it stands now, and it **runs again
    on top of it** under its own run name (`…-c<n>`) with what clashed, with which step, and where its first work is
    at the end of its brief. This is counted apart from the step's normal tries (the ladder starts over for it);
    after 3 such re-runs the step is failed with the reason. While paused nothing runs again; a re-run that can't
    start puts everything back and is tried again on the next pass.
- **The build's log says it in plain words**: what clashed, which step is kept, which ran again and what it cost in
  time (the run that has to be done again, then how long the re-run took). It is the step's result, the build's note,
  a line of the build's history in Build Studio (`clash` on the report, PIPELINE.md §8) and, for a test build, an
  event of the test log.
- **Files a step changed beyond its forecast are kept** (`beyond` on the step's done report): Build Studio keeps them
  and hands them back on like steps (`forecast` on a step of `pipeline.next`), and the splitter adds them to the forecast of a step with a like name in a later build
  (`learned`; the split log says where the file came from), so the two are not put side by side again.
- Status and notes files never clash (both sides' lines are kept), and each step's notes file, which git never
  commits, is carried into the build's worktree before the step's own worktree is removed.
- Stop, land and a step's first try remove what is left of it: the steps' worktrees and branches, the clash refs and
  the clash notes.

Not checked by the quick checks: TypeScript and anything that needs a build or a test run. Two changes that merge
cleanly and are each valid but wrong together are left to CI, as before.

A made-up build in the test lane is part of `test.py` (section 9b): four steps, three on different files and one
that changes another step's file without saying so. The four run at once, each in a worktree of its own; the clash is
caught, the step that finished first is kept and the other runs again on top of it; all four steps' work is in one
pull request; main is the commit it was, and no merge is asked.

Tests: `clash.py` (written here; the old console's pipeline does not have it yet: its half is kept on branch
`claude/pv1-p-5e602cfa`, PR #1277, and lands by itself: a clean merge in one file, a real conflict, two conflicts in one
round, a step that fails while another is being run again, the cap, the notes files, paused, a re-run that can't
start, nothing left behind) and, in `test.py`, a real clash end to end with the real Build Studio.

## The splitter's forecast, proved on real plans

Each step's files are a forecast made before the build starts (`host/splitter.py`; the same code in Pipeline v1).
On Dec 27 2026 it was run on copies of three real plans, and what that found was fixed:

- **The model pass is asked for every step whose files the splitter itself has to say** (it lists none, or folders).
  A step whose words named any file used to skip the pass: the words named one or two files for steps that changed
  twenty. The words' files are kept and the model's are added. Files a person listed one by one, or worked out
  before the build was taken, need no pass.
- **The model is shown code, not pictures.** Its file list holds no pictures, archives, lock files or builds'
  reports, the small places a plan works in go in whole, and a big one (`framework/`) is cut to the files likeliest
  by the steps' words: 1,500 files in all. (Before, most of the 600 files shown for the skins plan were old
  screenshots.)
- **A file in a folder the build itself makes is kept** (a new plugin: `apps/devconsole/plugins/deals/model.ts`), so
  the steps of a new app have files to compare. A path outside the repo's own folders is still dropped.
- **The splitter picks the model of every step** (Dec 29 2026): in the same model pass Fable names Fable or Opus for
  each step and why, in one line; the host reports it (`splitModel`, `splitModelWhy`) and that is what the step runs
  on. A model set by hand on the step or the plan always wins and the splitter is told to keep it. Build Studio's
  word lists decide only for a step the splitter could not answer for, and the split log says who picked. The pass
  is asked whenever a step has no model yet, not only when one needs files. Never Sonnet or Haiku.
- **The splitter designs the build steps, and they are what runs** (Dec 29 2026): at the take `split_next` asks
  `splitter.design` first (Fable, the whole plan as one brief, cut for Build Studio's step slots) and reports the
  build steps with the move to `splitting` (`design` in Build Studio's PIPELINE.md, section 2). Build Studio keeps
  them beside the plan's own steps, each linked to the planning steps it covers, and hands them out as the build's
  steps from then on, so the groups, the runs, the retries, the stops, the fix runs, the PR and the notes files work
  on them; the plan stays as it was written and a recall puts it back with no build step left over. A build step left
  with no real file goes through the usual file pass once more. When Fable cannot answer (off, out of reach, two
  answers refused) or Build Studio does not take the steps, the plan's own steps are built the way of before and that
  is said loudly: "SPLITTER FELL BACK: …" on the build's note and in the split log, and an alert
  (`pipeline:splitter-fallback:<build>`, an error; a warning in the test lane). A build already running when this
  landed has no build steps and finishes on its plan's own steps.
- **A build that could use more slots than it does is told about** (Dec 29 2026). After a split, a build of three or
  more steps that never runs two side by side, while there is more than one step slot, says so with the reason: what
  ties its steps together (the file every step changes, the step whose work a step needs with the splitter's why, the
  file two steps share, a step that lists no file). It is in the build's note and at the top of the split log
  ("COULD USE MORE SLOTS: …", `splitter.narrow`), and Brett gets one phone notice (alert
  `pipeline:more-slots:<build>`, a warning marked for the phone; in the test lane only a line on the screen). The
  same when step slots stay free for 10 minutes while a step that could start is waiting (`idle_slots`: every step
  whose work it needs is finished and no unfinished step before it changes the same files, so it waits only for its
  round): the pass keeps a quiet alert from the moment it is seen (`pipeline:idle-slots:<build>`), and once it has
  lasted Brett is told once and the line is written into the build's split log with the time (`split_log_add`). The
  alert closes when the step starts. Nothing is started early by this: the rounds stay as the split set them.
- **No step that only tries out what the others built** (Dec 31 2026, Brett: "Do we need to prove it in every single
  build? … I don't ask for it"). The splitter never makes a separate build step whose only work is to prove, try out,
  drill or check again what other steps built. Each step tests its own work in its own step, and CI checks the whole.
  When a planning step asks for a check, the test for it goes into the step that builds the thing. A design that
  still comes back with such a step is sent back once with the reason; if it comes back again, that step is left out
  and its text goes to the step it was about.
- **The one exception: a check step a person wrote in the plan himself** is kept as written, and still waits for
  every step before it, with or without the model pass (`PROVES_RE`).

A forecast is still a guess. On the desktop build it named 40 of the 172 files the steps really changed; the real
cover is the merge when the steps come in (above). `dry_split.py` shows what a split would do, on a copy of a plan,
without changing or starting anything:

```bash
python3 apps/devconsole/plugins/pipeline/dry_split.py plan.json                 # a copy: what build-studio.plan answers
python3 apps/devconsole/plugins/pipeline/dry_split.py plan.json --model off     # the words alone, no model pass
python3 apps/devconsole/plugins/pipeline/dry_split.py plan.json --answers dir   # keep the model's answer and use it again
python3 apps/devconsole/plugins/pipeline/dry_split.py plan.json --design --slots 6    # the new way: Fable's own build steps
python3 apps/devconsole/plugins/pipeline/dry_split.py plan.json --compare [--md]      # the old way and the new, side by side
```

It prints the rounds, each step's files and, for every waiting step, Build Studio's own line on what it waits for.
Report: `_claude/builds/reports/splitter-proved-on-real-plans.md`.

`--compare` (Dec 29 2026) puts the two ways side by side for a copy of a plan: the plan's steps kept as they are
(`split`) and Fable's own build steps (`design`, cut for `--slots` step slots, then the file pass and Build Studio's
rounds as at a take). For each: the steps, how many start at once, the most slots used at the same time, every step's
model and why, and for the design which build steps do the work of every planning step. It exits 1 when a planning
step is covered by no build step, and a design that fell back is shown as no design, with the loud note. Report:
`_claude/builds/reports/splitter-design-proved.md`.

**How long the design may take** (Dec 29 2026, measured on real plans: 6 planning steps → 13 build steps in 318 s,
11 → 13 in 325 s, 22 → 39 in 656 s). The design writes every build step's full text, so it has its own limit
(`DESIGN_TIMEOUT_S`, 780 s; naming files keeps `ASK_TIMEOUT_S`, 420 s). A pass says when it must be over
(`AXF_PIPELINE_PASS_ENDS`, `PASS_CAP_S` = the `timeout 900` of its cron line) and a model call gets what is left of
it, less a minute to report (`splitter.budget`); with under a minute to give, the model is not asked and the reason
says so. So a pass is never cut off in the middle of a call, which would ask the same thing again on every pass. A
plan too big to design in that time falls back, loudly, as any other. While a design is asked the pass holds the
line: nothing else is collected or started until it answers. `dry_split.py --ask-timeout <s>` measures a real answer.

A build step of a design waits on what Fable said it waits on (`after`), and on a step before it that changes the same
file. Its words are not read for "step 2" or "Then …": they are the plan's, carried in word for word, and name the
plan's steps (found by the first real build of a design: "From the plan's step 1 …" made every build step wait for
build step 1).

**The host's test is in CI** (Dec 29 2026): the check `devconsole-pipeline-host`
(`framework/cli/ci-checks.d/devconsole-pipeline-host.json`) runs `test.py` for any change to this plugin or Build
Studio. Before, CI ran only `pipeline.test.ts`, and `test.py` was run by hand.

**The splitter is never again told to keep the plan's steps as they are** (`split_proven.py`, run by `test.py`): the
design brief may not carry that instruction in any wording; a take asks the design first; the prompt that keeps steps
goes out for a plan's own steps only behind the loud fallback (SPLITTER FELL BACK: note, split log, alert); and the
places in `host/__init__.py` that call `split` are pinned (the file pass over Fable's own build steps, the loud
fallback, the files of a build still in the queue), so a new one fails the test until it is looked at.

## It stays off until the switch, and there are never two

- **Off until switched on.** The switch is a row of the plugin's own table (`state/switch`), off until someone says
  "switch the pipeline on" (asked twice). Off, a pass does nothing at all.
- **On is refused while Build Studio's driver is off here.** The old Build Studio and its pipeline run the builds
  until the driver is switched over (`build-studio.driver.take`, which itself needs the old pipeline off).
- **The host holds back while the old pipeline is still on.** `drive.py` looks at the old pipeline's own cron file and
  switch (read only, with the old console's own token from its env file on the host). On: this pipeline does not
  start, its page says "Held back", and Brett is told once. No answer (the old console is down or gone): nothing is
  held, the driver lock in Build Studio is what counts.
- **Never a pass of each at once.** A pass takes the very lock file the old pipeline's cron line takes
  (`/run/axf-pipeline-v1.lock`).
- **Handing back** is one press too ("switch back to the old pipeline", below): it carries what was made here to the
  old Build Studio before the driver goes back.

### The switch: one press, with a way back

"Switch to the new pipeline" (`pipeline.switchover`, asked twice; the button **Switch to this pipeline** on the page)
moves the builds here. Nothing switches on its own, and the console itself switches nothing: the ask is kept as one
row (`switchover/now`), and the VPS carries it out (`deploy/devconsole-switch.mjs`, one look a minute from
`/etc/cron.d/devconsole-switch`, installed with the live console only) and says each step back, so the page and "how
is the switch" show how far it is.

| Step | What the VPS does | If it fails |
| --- | --- | --- |
| Wait | waits for a build that is landing to finish; nothing is changed, and it can be cancelled ("cancel the switch") | after two hours it gives up, nothing changed |
| Old pipeline off | turns Pipeline v1 off in the old console and sees it answer as off; from here on it holds the lock both pipelines' passes take, so no pass runs during the switch | the old pipeline stays in charge |
| Last copy | backs both stores up, then reads the old Build Studio whole | the old pipeline is switched on again |
| Check | every plan, step, archived row and test run compared with the old store, then counted in Postgres | the same |
| Driver | one more reading, then `driver.take` | the same |
| New pipeline on | `pipeline.on`; the first pass comes within two minutes | the driver is handed back, the old pipeline switched on |

A build in progress is not touched: its run goes on in its session on the VPS, and this pipeline is handed it with the
same status and steps (worktrees, briefs, run names, branches and markers are where Pipeline v1 kept them).

**If any part fails** the old pipeline is put back in charge by itself, by what is found and not by what was meant
(this pipeline off, the driver handed back, the old pipeline on, the 5-minute copy running again), and the page, "how
is the switch" and the phone say which part failed and why. A switch cut off half way (the VPS restarted) is put back
by the next look. If putting it back fails too, a critical alert says exactly how things stand.

**The way back**: "switch back to the old pipeline" (`pipeline.switchback`, asked twice). It waits the same way, turns
this pipeline off, writes every plan and build made or moved here into the old Build Studio's store (with every row
archived and every test run made here), reads each one back and compares it, hands the driver back and turns the old
pipeline on. Nothing here is removed. If a part fails, this pipeline stays in charge. A plan removed here (it is in
the undo list) is not removed there.

```bash
node deploy/devconsole-switch.mjs status          # on the VPS: who is in charge on both sides, and the last switch
node deploy/devconsole-switch.mjs check           # would a switch find everything it needs (reads only)
tail -f /var/log/devconsole-switch.log
node deploy/devconsole-switch.test.mjs            # the whole practice on the real plugins and the real relay (41 checks)
node deploy/devconsole-switch.drill.mjs rehearse --door http://127.0.0.1:<port> --wall-file <env file>   # on a copy of the real data
```

In the sandbox the press is refused (a test copy switches nothing). The switch can be pressed once this build has
landed and the live console was deployed: only then is its timer on the VPS.

### The proof: the port is not done until one build has landed here

A switch is not the end. Until one tiny real build has gone from a plan to main on this pipeline, the port is not
called done: the page (section **The proof**), "is the port proven" and "how is the switch" all say so.

The proof build starts by itself when a switch that Brett pressed is done (`proof.ts` keeps the ask as one row,
`proof/now`; a rehearsal asks for none), and by "run the proof build" (asked twice) whenever this pipeline runs the
builds. The VPS carries it out (`deploy/devconsole-prove.mjs tick`, one look a minute from the same cron file as the
switch) and says every check:

| Check | What it reads |
| --- | --- |
| A small plan is made and sent | the plan the console hands out (one step: one line in `_claude/builds/proof/devconsole-pipeline.md`), made through Build Studio's own commands and sent; found, never made twice |
| This pipeline takes it and splits it | the build left the queue |
| Its step is built in a Claude run | every step done |
| A pull request is opened | its number |
| The checks pass | the build is built |
| It lands on main, after your approval in the sandbox | it is landed (he approves it like every build; nothing is merged for him) |
| Its line is on main | origin's main is fetched and the exact line is in the file |

The look only reads: it never moves, fixes, approves or merges the build. A build that failed, was removed or has not
landed after the setting "The proof build may take at most" (48 hours) fails the proof with the reason, and the build
is left as it is. How it ended goes to his phone (Phone Connect's `tell`). A proof that fails later never takes an
earlier proof away; a rehearsal never makes the port proven; in the sandbox it is refused.

```bash
node deploy/devconsole-prove.mjs status           # on the VPS: is the port proven, and every check of the last proof (exit 0 = proven)
node deploy/devconsole-prove.mjs sandbox --shots <dir> [--claude real]   # the whole practice on this machine (below)
node deploy/devconsole-prove.test.mjs             # the look against the real plugins, then the whole practice (54 checks; docker)
```

**The practice** (`deploy/devconsole-prove.drill.mjs`): this checkout's own host on a throwaway Postgres 16 with the
database walls, behind the sign-in wall; every pass its own process; real git. A plan by real taps in a phone-size
browser and one by voice go from the queue to main; a pass and then the console itself are killed in the middle of a
step and the build carries on; a build is broken on purpose, its check goes red, and the pipeline's own fix run
repairs it; then the proof build. With `--claude real` the runs are real headless Claude runs. Stood in for: GitHub
(pull requests, CI and the merge are answered on this machine: CI really runs the repo's own check on the pushed
commit), and Brett's answer at the sandbox gate. The old console's address is a dead port.

## Where a step runs: RunPod or the VPS

Build Studio holds a switch, RunPod slots or VPS slots, and one host-only command that places, runs, follows and
stops a step wherever it goes (`build-studio.pipeline.step`; `../build-studio/PIPELINE.md`, section 9). The pipeline
never decides where a step runs. It asks, in one place: `host/launcher.py`.

**A step, from start to end.**

1. *Before it starts* the driver asks where it would go (`launcher.place`, nothing started). A wait that asking again
   cannot change (no most-per-day limit, the limit reached, every slot taken) leaves the step to do, with the reason
   as its result (what its row and the slot show) and in the pass's `waits`: not started, not failed, no try used,
   the build not stuck. A wait that is only what Build Studio last saw of RunPod (no key, no credit, not answering)
   is tried for real once a pass, since only a try finds out that RunPod is back.
2. *The start* (`launcher.start_step`) makes the worktree as always, then sends the step (`send`): with RunPod slots
   on it first gets the step's own keys (`step_keys`: a Claude worker sign-in, the saved token of the account the
   run would get here, and a GitHub App token from the broker; handed over with the start and kept nowhere on the
   host), **pushes the worktree's start point to GitHub** under the step's branch (`push_start`), and hands Build
   Studio the repo, the branch, the whole brief and the model.
   - Placed on the **VPS**: the headless launcher starts under its keeper, exactly as before.
   - Placed on a **build pod**: nothing is started here. The run's log file is made, and where the run is goes
     into a git ref (`refs/pv1-run/<build>/<step>`: its name, worktree and branch; never a key).
   - It has to **wait**: nothing is written (no start ref, no brief), so the step is picked up as never started
     and asked again on the next pass.
3. *Every pass* `launcher.settle` follows what was sent: a pod step's new log lines go into its log here (keys are
   blacked out by Build Studio); when it is **done** its branch is fetched from GitHub and fast-forwarded into its
   worktree, and its end is kept where `run_end` reads it (`refs/pv1-end/<run name>`, exit 0). From there nothing
   is different: `collect` reads the diff, the file fence, the notes, the clash check and the merge into the
   build's branch, then the PR and CI. A pod step that **failed** gets an end with the pod's reason and takes the
   jam fix like any failed run. For a step the host ran, Build Studio is told its end (`ended`) with what the
   keeper measured (`host/runner.py` `Meter`: cores on average and at most, memory, seconds), so both sides are
   counted and measured the same.
4. **A pod that dies** answers `back`: the step is reported to do again with the reason, never as a try and never as
   done, and starts again as a first try.
5. **Stop, recall, the time cap's Stop and the loop check** end a step on a pod the way they end one here: the step
   is reported as always, and its run is ended where it runs (`launcher.stop_runs_of`; `settle` also ends any run
   whose step nobody waits for any more). **Pause** starts nothing new on either side and ends nothing; a pod step
   that finishes while paused is still collected. **Flipping the switch never stops a running step**: it is asked
   once, when a step starts.
6. **How many steps run at once** is Build Studio's slot limit (worked out from the power, with no top of 12 on
   RunPod); the host reads it with the brake and reports what the limit is worked out from (`drive.py`
   `report_power`: the VPS and the Claude accounts).
7. **Build Studio cannot be asked** (`pipeline.step` refused or not there): the step waits, the build is held with
   the reason and Brett is told. It goes to the VPS by itself only when "Use the VPS when RunPod is down" is on.
   A console that does not answer at all ends the pass, as everywhere.
8. **When a step ends on the VPS every process it started is ended too** (the keeper, `host/runner.py`); on a pod
   the pod's runner does the same. After a build lands or is recalled `launcher.cleanup` leaves nothing: no run, no
   ref, no worktree, and no branch of a step on GitHub.

**Sending another kind of run through it (CI fix runs, runs that settle a clash with main: `host/fixer.py`).** The
same `launcher.start_step(plan)` starts every run. A plan takes part in the switch when it carries

```python
plan["switch"] = {"build": "<build id>", "step": "<a step id Build Studio knows for that build>", "title": "<for the commit>"}
```

(`launch_plan` puts it on every step's plan, so steps, jam-fix tries and re-runs after a clash already have it; a
plan without it runs on the VPS, unasked, as before.) What the caller does with the answer and afterwards:

| | |
| --- | --- |
| `start_step(plan)` answers `where: "wait"` with `waits` (why) and `code` | nothing was started and nothing written: send it again on a later pass; not a failure |
| `where: "vps"` or `"runpod"` | started; read its end with `launcher.run_end(plan["name"], after)` as for any run: the driver's `settle` keeps a pod run's end there (`kind: "pod"`), with its branch already back in `plan["worktree"]` |
| an end with `kind: "back"`, exit `launcher.BACK_EXIT` (75) | its pod died: nothing of it is done; start it again, not as a try |
| to stop it | `launcher.stop_runs_of(build, [step])`, then what the caller always did (`jam.stop_runs`) |

**CI fix runs and runs that settle a clash with main** (`host/fixer.py` `start`, called by `fix_pr`) go through it
this way. Their `switch` names the build's last step (no step of a build in fix-pr runs, so its row is free; a
build with no step listed runs its fix on the VPS, unasked). A fix run that has to wait starts nothing and uses no
attempt: the build's note says why ("fix 1 waits, not failed: …") and it is asked again on the next pass. On a build
pod the fix's start point (the build's head, on the fix's own branch `claude/pv1-<build>-fix<n>`) is pushed first,
as for a step. A run that settles a clash cannot push a merge in progress, so for a pod the merge of main is
committed first with the conflict markers still in the files, and its brief says to resolve them and commit on top;
when it comes back the same checks hold (main merged in, no marker left, the test guard). A pod that dies in the
middle of a fix run: its end is `back`; `collect_fix` puts the attempt back as never started (its start ref and
brief go, its worktree back at its start) and `fix_pr` sends it again as the same attempt, never a try. Stop is the
recall (`launcher.stop_runs_of`, then `jam.stop_runs` and the clean-up of its fix branch and worktree); pause
starts no fix run and opens no fix PR, and a fix run that ends on a pod while paused is still brought back.

**The splitter stays on the VPS.** Working out each step's files is a one-shot model call with no tools, made by the host before any
step exists (`host/splitter.py`), with no worktree and nothing to push: it is not sent through the switch and takes
no slot.

`step` must be a step of the build as Build Studio lists it (`pipeline.step` refuses any other), and one build's
step has one run at a time (its run is the row `<build>/<step>`). The worktree's branch is what the pod works on,
so it must be one that can be pushed: the build's own branch is only ever moved forward, any other is put exactly
where the worktree stands.

**Tests** (`test.py`, section 11, through `drive.one_pass` as the timer runs it, with the real Build Studio and the
real RunPod app and a made-up RunPod whose pods really commit and push): with VPS slots on nothing changes; a whole
build of three steps on pods to its PR and to main; the start point is on GitHub before a pod starts; a pod dying in
the middle; the switch flipped both ways in the middle of a build; pause, a person's Stop and a recall on a pod
step; Build Studio not answering (waits; the VPS only with the fallback on); no keys; fourteen steps at once on
RunPod; a CI fix run on a pod to its fix PR; a pod dying in the middle of a fix run (sent again, still fix 1); a run
that settles a clash with main on a pod (the merge sealed, resolved there, main in the fix PR); a fix run waiting
while Build Studio cannot be asked; stop (recall) on a fix run on a pod; with VPS slots on a fix run starts under
the host's launcher as before; nothing left running.

## It survives a restart in the middle of a step

Nothing is kept in the driver's process or in a file of its own. A run is a tmux session of the host launcher, its
start a git ref, its end a line of the launcher's own log, every status a row of Build Studio. A run on a build pod
is a row of Build Studio's (it picks a running pod step up again after a console restart) and a git ref here that
says where its worktree is; a pass cut off between Build Studio placing a step and the host noting it finds the step
already placed on the next pass and carries on with it, never a second run. So a pass that is cut
off (the console restarts, the host reboots) is simply made again: an ended run is collected; a run that died with the
host is seen as silent, stopped and re-run; a step reported running whose launch never happened goes back to start. A
console that does not answer ends the pass quietly.

## What was kept, and where it is tested

Claude account picking and the limit retry (a dead login or a usage limit uses no try: another account, or the build
waits), the VPS load limit (the throttle: every run slowed evenly, nothing stopped), the step slots and same-files
waits (Build Studio's brake, read before every start), the time cap and the loop check (Build Studio's clock asks; the
pipeline now really stops the run), the emergency lane, the fix cap, the test lane, GitHub trouble that never fails a
build, CI that never starts, stop with nothing left behind.

**The sandbox gate.** Pipeline v1 did not know it: a built build's merge was refused every pass and showed as stuck.
Now `land` reads the gate's commit status on the PR's own head: waiting for Brett or approved = parked (no alert,
nothing merged by the pipeline; the gate merges the commit he approved, and the next pass reports it landed). Denied =
the build holds the line with his note. With `GATE_MERGE=off` the pipeline merges the approved commit itself.
Only this pipeline waits for now: the old console's Pipeline v1 does not read the gate yet and still lands a build on
green tests (rule 24 keeps this build out of `apps/console-web`; its half is kept on branch `claude/pv1-p-b8e1af14`,
PR #1280, and lands in a plan of its own once Brett lets it past the rule).

## Three faults of Pipeline v1 that are not copied

1. **The jam of Dec 25 2026 (build p-c13103b7).** Retry markers (`refs/pv1-jam/<step>/t2 … t4`) are refs of the
   shared repo: removing a build's worktree left them. Sent again, the step was read as being on `t3`, the pipeline
   waited for a run that was never started, and with no brief and no log that run was "quiet for 0 seconds", so it was
   never seen as hung either. Fixed three ways: stopping a build and landing one clear its markers
   (`jam.clear_build`); a step's first try clears that step's own (`jam.clear_step`); and a marker whose run has no
   brief, no log and no session is taken back and the stage before it is read, while a step whose own run is not there
   at all is read as a failed run and takes the ladder (`jam.missing`). The test does exactly it: retried twice,
   stopped, sent again, and the finished run is picked up.
2. **A step's file list is a hard fence, and a merge is not the step's doing.** A step that merged main failed for the
   files the merge brought. Now only the step's own changes are held to its list (`launcher.own_changes`): what is
   uncommitted or untracked, and what the commits made here changed; a commit another branch already holds came in by
   a merge or a fast-forward. Every run is told so at the end of its brief (`launcher.FENCE`).
3. **A fix run's start commit was one ref for every build** (`refs/pv1/fix<n>`), so two builds each on their fix 1
   read each other's. It is per build now (`refs/pv1/<build>/fix<n>`); one Pipeline v1 started is still found.

## Commands

| Say | Command | What it does |
| --- | --- | --- |
| "pipeline" | `pipeline.open` | how it is, as data |
| "how is the pipeline" | `pipeline.status` | off, starting, working, stuck, paused, held back, not answering; the last pass of each lane |
| "switch the pipeline on" / "off" | `pipeline.on` / `pipeline.off` | the switch, asked twice |
| "is the pipeline on" | `pipeline.switch` | the switch and the settings (what the host reads every pass) |
| "give up on …" | `pipeline.give-up` | reports a build in the pipeline failed through Build Studio (with the epoch); asked twice |
| "pipeline alerts" | `pipeline.alerts` | what it has to tell |
| "clear the pipeline alerts" | `pipeline.alerts.clear` | clears them; one that is still true comes back |
| "pipeline help" | `pipeline.help` | what it is |
| (the host) | `pipeline.pass`, `pipeline.alert`, `pipeline.alert.resolve` | what a pass did, and its alerts |
| "switch to the new pipeline" | `pipeline.switchover` | asks the VPS to move the builds here (asked twice); see The switch |
| "switch back to the old pipeline" | `pipeline.switchback` | the way back (asked twice) |
| "how is the switch" | `pipeline.switchover.status` | who is in charge, and every step of the last switch |
| "cancel the switch" | `pipeline.switchover.cancel` | takes the ask back while nothing has changed yet |
| (the host) | `pipeline.switchover.step` | a step of the switch, said by the VPS |
| "run the proof build" | `pipeline.proof` | asks the VPS for one tiny real build from a plan to main (asked twice); see The proof |
| "is the port proven" | `pipeline.proof.status` | proven or not, and every check of the last proof build |
| "cancel the proof build" | `pipeline.proof.cancel` | takes the ask back before its plan is made |
| (the host) | `pipeline.proof.step` | a check of the proof build, said by the VPS |
| (the shell) | `pipeline.screen` | its page (page@1) |

Settings (its settings page is made by the framework): tell me when a build is stuck for (15 min), run the test lane,
stop a run that has written nothing for (15 min), slow the runs under heavy load, the switch waits for a landing
build at most (120 min), the proof build may take at most (48 hours).

## Alerts

One per build and reason, kept in the plugin's own table and shown on its page; quiet at first, loud once the reason
is as old as the setting says. A loud one and a build given up on go to the phone through the Phone Connect plugin,
which hears them. Loud ones, a build given up on and an account that needs a sign-in also go out through
the axHub tool named on the host, when one is set (`AXF_PIPELINE_ALERT_TOOL`, `AXF_PIPELINE_ALERT_ARGS`, `AXHUB_TOKEN` in
`/etc/devconsole/pipeline.env`, root only), once each.

## Tests

```bash
npx -y tsx apps/devconsole/plugins/pipeline/pipeline.test.ts     # the plugin, with the real Build Studio beside it (122 checks)
node deploy/devconsole-prove.test.mjs                            # the proof: its look, and the whole practice (docker for a throwaway Postgres)
python3 apps/devconsole/plugins/pipeline/test.py                 # the real host code against that Build Studio, and where a step runs: RunPod or the VPS (470 checks)
bash deploy/dryrun/devconsole.sh                                 # the installer's dry run: the cron line, then both of the above
node deploy/rules-brief.test.mjs                                 # the rules door's reader, `list` included
PLAYWRIGHT_PKG=<…/package.json> npx -y tsx apps/devconsole/plugins/pipeline/pipeline.test.ts shots /tmp/pipeline-shots
```

## The original pipeline, kept for reference

`reference/` holds the old console's first pipeline whole, as it stood at commit `b55cb0029` (Dec 4 2026): its 161
files and the 290 it imports, each under its original path with `.ref` added, byte for byte, with the SHA-256 of
every one in `reference/MANIFEST.sha256`. It is switched on by nothing and run by nothing; work on the splitter starts
from a copy taken out of it. `node apps/devconsole/plugins/pipeline/reference/verify.mjs` checks it (CI check
`pipeline-reference`); what is in it and what is not: `reference/README.md`.

## Not done here, and why

- **The step editor does not say the file list is a hard fence.** It is `apps/devconsole/plugins/build-studio/screen.ts`
  (the hint of the field "Files it may touch"), which this step's own file list does not include. The run is told
  (the last lines of its brief); the editor is not. The wording to put there: "One path on a line. This list is a hard
  fence: a step that changes any other file fails. Files that come in with a merged branch are not counted. Steps
  that touch the same files never run side by side."
- **`framework/cli/ci-checks.mjs` does not list the two tests.** Outside this step's list too. CI reaches them through
  the installer's dry run (`deploy/dryrun/devconsole.sh`), which it already runs.
- **The push to the phone is the Phone Connect plugin's** (`../phone-connect/`): it hears a loud `pipeline.alert`, one
  marked for the phone (`phone: true`: advice such as a build that could use more slots, told once in its own words) and
  `pipeline.gave-up` and sends them to the phone. The axHub tool above is a second road, used only when one is set.
- **A build Brett denies is not rebuilt by itself.** It holds the line with his note; he re-plans it or gives up.
- **The old markers on the VPS** (329 `refs/pv1-jam/*` and `refs/pv1/*` in the checkout) are left: they can no longer
  jam anything, since a first try clears its own.
- **It is not switched on.** That is Brett's: the one press above.
