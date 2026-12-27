# If two steps change the same file anyway: caught, nothing lost (Dec 27 2026)

Rules version: d27-e5782169 (the framework's shipped defaults).

Build `p-5e602cfa`, step `s-312936c9`. Nothing on screen changed: no new page, dialog or control.

## How it worked before

Side-by-side steps of one round all ran in the build's one worktree (`<data>/worktrees/<build id>`). There was no
merge: each run wrote straight into the same folder. `finish_step` read the worktree's diff since the step's start
commit and, because nobody could tell which step had changed a file, did not hold its siblings' listed files against
a step. A step that changed a file outside every forecast was reported with it ("worked beyond the splitter's guess"),
and so was every sibling that finished after it. A step that wrote a whole file replaced a sibling's change to it
without a word.

Kept as it was: the brief, the launcher, the start ref, the retry ladder (three tries, a fix run, one more run), the
dead-login and usage-limit handling, the hung-run stop, the file fence of a plan's own list, the notes fold, the PR.
A step that runs alone still works in the build's worktree.

## What changed

Both copies of the pipeline, the same change (`together.py` is the same module in both, `clash.py` the same test):
`apps/devconsole/plugins/pipeline/host/` and `apps/console-web/plugins/pipeline-v1/server/`.

- **A step that runs side by side works in a worktree of its own**: `<data>/worktrees/<build id>-step-<step id>`, on
  branch `claude/pv1-<build id>-step-<step id>`, made off the build's branch as it stands (what earlier rounds left
  there is committed first). `launch_plan(…, apart=True)` says so; `start_step` makes it.
- **`collect` brings each finished step into the build's branch, in the order the runs ended** (`_by_end`,
  `_bring_in`, `together.bring`): the step's work is committed on its branch and merged, so what each step really
  changed is compared.
  - Different files, or one file that merges cleanly and still passes the quick checks: the step is done. Its result
    names the file that merged cleanly with another step's change.
  - A real conflict (git can't merge a file, or the merged file fails a quick check that both sides passed): the
    merge is undone, the step that finished first is kept exactly, and the other step runs again on top of it. Its
    first work is kept as a commit under `refs/pv1-clash/<step id>/<n>`; the re-run has its own run name
    (`pv1-<build>-<step>-c<n>`) and its brief ends with what clashed, with which step, and where the first work is.
  - The re-run is counted apart from the step's tries: the retry ladder starts over, and the count is the number of
    clash refs. After 3 re-runs a step that still clashes is failed with the reason and where its work is kept.
  - While the pipeline is paused nothing runs again. A re-run that can't start puts everything back; the next pass
    finds the same clash and tries again. Git trouble holds the step; it never drops it.
- **Quick checks** (`together.check`): no merge markers; a `.json` parses; a `.py` compiles; a `.js` / `.mjs` /
  `.cjs` passes `node --check`. Not covered: TypeScript, and anything that needs a build or a test run.
- **The log says it in plain words**: the step's result, the build's note and (new Build Studio) a line of the
  build's history, for example: "Clash in a.py: step 2 runs again on top of step 1, which finished first and is kept.
  Cost: 12 min to do again (re-run 1, not a try)." and later "Clash settled: step 2 ran again and is in. The re-run
  took 9 min". The pipeline's longer words are kept on the build (`build.clashes`) and in the test log.
- **Files changed beyond the forecast are kept**: a done step with a splitter's list reports `beyond`. The new Build
  Studio keeps them (`forecast.ts`, part `forecasts` of its document on axHub, the newest 300) and hands them back
  on every like step of a build it gives the pipeline (`forecast` on a step of `pipeline.next`; a like step = half
  the words of its name or more, the same app). The splitter adds them to that step's forecast, and the split log
  says where the file came from. No new command: nothing new for the shell, axHub's tool list or Phone Connect. The old Build Studio is
  outside this step's files, so Pipeline v1 says it in the step's result only, as before.
- Status and notes files never clash (both sides' lines are kept; `tracker.json` keeps the build's side and is made
  again at the PR). A step's own notes file, which git never commits, is copied into the build's worktree before the
  step's worktree is removed.
- Stop, land and a step's first try remove the steps' worktrees and branches, the clash refs and the clash notes.

## Tests

`clash.py` is one scenario file, the same in both plugins; each plugin's `test.py` runs it against its own code with
a real scratch repo, the real `run_step` and `collect`, and a stand-in launcher:

- a clean merge in one file (both changes kept, each step's `beyond` told, worktrees gone, notes carried)
- a real conflict, with the second step of the plan finishing first (first finisher kept, the other re-run on top,
  first work kept, the brief, the plain-words log with the cost, still on try 1)
- two conflicts in one round (both re-run on top of the first; the third then clashes with the second and runs a
  second time; all three steps' work is in the branch)
- a step that fails while another is being run again (one takes try 2, the other a clash re-run; the counts stay
  apart), and one that fails for good while the re-run goes on and lands
- past the cap, the notes files, the fence of a plan's own list, a lone step, paused, a re-run that can't start,
  run names for stop, cleanup leaving nothing

Results:

- `python3 apps/devconsole/plugins/pipeline/test.py`: 184 passed, 0 failed (61 of them `clash.py`; 5 are a real
  clash end to end with the real Build Studio: history line, re-run name, `beyond` kept, the next like step's forecast)
- `python3 apps/console-web/plugins/pipeline-v1/test.py`: all ok (the same `clash.py`)
- new Build Studio: build-studio 115 (13 new: the clash history line, `build.clashes`, the forecast memory), screen
  265, contract 455, driver 48, store 129; pipeline plugin 122; hub-service 70; phone-connect 96; host 251
- `node framework/cli/framework-rules.mjs check`: 20 rule checks passed
- `node framework/spec/check-json-data-writes.mjs`: none new
- `node framework/cli/ci-scope.mjs tests --run`: 528 checks ok. What was red, and why:
  - `rule-new-console-only` and `rules-checks-test` (1 of 101): the old-console rule, see below
  - `amberx-walls-proof`: 2 of 372 failed once (a tampered link opened); run again on the same tree it passed
    372 of 372. It tests file links, which this change does not touch
  - `devconsole-hub-service`: failed on a first version of this change that added a command
    (`pipeline.forecasts`) the hub's tool list did not name; the command was taken out again (the forecasts ride
    on `pipeline.next`), and it passes: 70 of 70
  - everything else red fails before it starts on this host and is not from this change: `python` is not a command
    here (20 old-console server and plugin tests), Node is 20 so `node --experimental-strip-types` is refused (14
    old-console `test.mts`) and `check-chrome-interface-tab` can't load, `deploy-helpers` (pip refuses to install on
    this host), `init-templates` (a leftover `/tmp/sweep` of another run), `token-control` (failed the same way
    before this build)

## Not clean

- **Rule 24's check (`rule-new-console-only`) fails on this change, by design**, as it did on the two steps before
  it in this build: it fails any change under `apps/console-web/`, and this step lists
  `apps/console-web/plugins/pipeline-v1/`. Nothing else in the old console was touched. Brett decides: land it with
  that one check red, or drop the Pipeline v1 half (the new console's half stands alone).
- A plan's own file list is still not a fence against a sibling's listed files (as before). In a step's own worktree
  that could now be told apart; it was left as it was so nothing that passed before fails now. A clash there is
  caught by the merge.
- Each side-by-side step now has a full checkout of the repo while it runs (removed when it is in). With many step
  slots that is more disk than one shared worktree.
- A build that was already running side-by-side steps in the shared worktree when this lands finishes them the old
  way; steps started after it get their own worktree.
- Two changes that merge cleanly, are each valid, and are wrong only together (a renamed function, say) pass the
  quick checks and are left to CI, as before.
- Phone Connect was not changed, and needs nothing: this change adds no command, screen, setting or approval.
