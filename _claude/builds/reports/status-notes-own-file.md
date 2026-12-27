# The status and notes files every step writes no longer make steps wait (Dec 27 2026)

Rules version: d27-e5782169 (the framework's shipped defaults).

## Which of these files steps really write, and who asks for it

Counted over the 49 pipeline builds merged Dec 1 to Dec 27 2026 (258 step commits on their branches).

| File | Builds | Step commits | Who asks for it |
| --- | --- | --- | --- |
| `_claude/THREADS.md` | 6 | 27 | CLAUDE.md "Threads and builds", project rule "Threads log in the repo", shared rule "One chat per task", Claude setting `memory.handoffNote`. No CI check |
| `_claude/memory/STATUS.md` | 5 | 26 | CLAUDE.md "Working with Brett" (update it whenever something meaningful changes), shared rule "keep each repo's Status current". No CI check |
| `_claude/memory/decisions.md` | 3 | 9 | shared rule "Memory, rules and decisions" (decisions go there). No CI check |
| `tracker.json` | 6 | 6 | CLAUDE.md (update `status.json`, then run `tracker.mjs`); CI checks it on every change (`tracker-check`, and the always-on cheap job) |
| `changes/` | 0 | 0 | written by the Codebase changes plugin's hook; steps run with hooks off, so no step writes it |
| `sessions/` | 1 | 1 | no step writes it; the one build (#1250) moved the archive. The Session check-in plugin is gone since Nov 29 |

So the real waiting came from the three logs and the tracker. `changes/` and `sessions/` hold one file per entry with
a name of its own; they are only kept out of the clash count.

## What changed

Both copies of the pipeline, the same change (`apps/console-web/plugins/pipeline-v1/server/` and
`apps/devconsole/plugins/pipeline/host/`); `notes.py` is byte for byte the same file in both.

- **A file per step.** Every step's brief now names its own notes file,
  `_claude/builds/notes/<build id>/<step id>.md`, with one `## <shared file>` heading per file it has lines for
  (`launcher.with_notes`, `notes.brief`). A step that fails and runs again has the same file and writes it again.
  The folder is one git never commits (`_claude/builds/*` is ignored but for reports), so a notes file is never in a
  diff and never reaches main.
- **Brought together once.** When every step is done, `open_pr` runs `notes.fold` before the PR's commit: each step's
  lines go to the end of the shared file, in the plan's step order, the notes files are removed, and `tracker.json`
  is made again with `tracker.mjs` (the checkout's own data, as CI reads it). A block a shared file already holds is
  not added again; text under no heading goes to STATUS.md, so nothing is lost. The report to Build Studio says
  what was added.
- **Never a clash.** The splitter takes these paths out of every step's list, the plan's own lists too
  (`plan_list`, and whatever the model pass names), and reports the list without them (`filesFrom` stays `plan`
  for a person's list), at the split and for queued builds before one is taken, so neither the groups nor the hold
  between builds sees them. A step that changes one is never failed for a file outside its list, and they are not
  among the files a done step holds (`launcher.finish_step`). The split log says so per step.
- **New Build Studio** (`model.ts`): `common()` ignores these paths, so the groups, the wait between step runs and
  the hold between builds never count them, whatever a list holds. The old Build Studio is not changed: there the
  pipeline's report without them does it.
- Reports and pictures are left as they are.

## Small lists that many steps add a line to

Same 49 builds; these are real code, so they still count as a clash.

| File | Builds | Step commits | |
| --- | --- | --- | --- |
| `framework/cli/ci-checks.mjs` | 13 | 41 | **changed, see below** |
| `apps/devconsole/README.md` | 13 | 50 | not changed: prose, no safe way to split |
| `apps/devconsole/server/main.ts`, `host.ts`, `host.test.ts` | 11 to 12 | 21 to 33 | not changed: the new console's host, real code |
| `apps/devconsole/main.mjs`, `clickthrough.test.mjs` | 10 to 11 | 23 to 43 | not changed: real code and one long test |
| `apps/console-web/plugins/build-studio/test.py`, `pipeline-v1/test.py` | 9 to 11 | 12 to 22 | not changed: one long test file per plugin (this step's scenarios are in files of their own) |
| `framework/spec/PORTING.md` | 4 | 12 | not changed |
| `framework/catalog/libraries.json`, `framework/plan/plan.json` | 6 | 6 to 8 | not changed: shared data on the hub |

`ci-checks.mjs` causes the most waiting and was simple to fix: a check can now be a file of its own,
`framework/cli/ci-checks.d/<id>.json` (one entry, its id is the file's name). `CHECKS` is the list in the file
followed by those files in name order; a file that is not one whole entry, or repeats an id, stops the load with
its name, so a check is never dropped quietly. The 243 listed entries stay where they are. The first file there
registers the new test (`ci-checks-parts`). CLAUDE.md and the header of `ci-checks.mjs` say to add new checks this way.

## Tests

- `notes_fold.py`, the same file in both plugins, run by each `test.py` against its own code, on a real scratch repo
  with a bare origin and a stub `gh`: three steps side by side each adding notes (split, fence, the PR's commit
  holds every line once in step order, tracker made again, a second pass adds nothing); a step that fails and runs
  again (one file, the re-run's lines once, a fold cut off half way adds nothing twice); a build with one step (with
  notes, and without: only its own file changes); text under no heading; a queued build's list told without them.
- `python3 apps/devconsole/plugins/pipeline/test.py`: 118 passed, 0 failed (98 before)
- `python3 apps/console-web/plugins/pipeline-v1/test.py`: all ok
- new Build Studio: build-studio 104 (2 new), contract 455, store 126, driver 48, screen 265; pipeline plugin 122
- `node framework/cli/ci-checks.test.mjs`: 3 passed; `node framework/spec/check-ci-scope.mjs`: 38 passed
- `node framework/cli/framework-rules.mjs check`: 25 rule checks passed
- `node framework/cli/ci-scope.mjs tests --run` (every plugin's tests, because `framework/cli` changed): 197 of 239 passed; the 42 that did not are listed under "Not clean", none from this change's code

## Not clean

- **Rule 24 (new console only):** this step was told to change `apps/console-web/plugins/pipeline-v1/` as the step
  before it was, because Pipeline v1 still runs the builds. Nothing else of the old console was touched.
- **The 42 checks that did not pass in the full run on this machine:** `rule-new-console-only` and
  `rules-checks-test` (1 of 101: the same rule run on this change) for the reason above; 37 that this machine cannot
  run (no `python` command: 24; Node 20 has no `--experimental-strip-types`: 14 `test.mts`; `deploy-helpers` wants a
  pip install the system refuses; `init-templates` found another session's `/tmp/sweep`; `check-chrome-interface-tab`
  has no `jsdom` here); and `token-control/test.mjs`, which failed the same way before this change (noted in the
  step before). CI has Python, Node 22 and the installs, so these need its run to be called green.
- **Fix runs** (a CI fix, a conflict fix) are not told about notes files: they run one at a time on a build and
  still edit a shared file directly when they need to.
- **Two builds that both add lines** to the end of the same log still meet when the second one lands. Git merges
  those three files by union (`.gitattributes`), so the pipeline's own merge of main comes out clean, but GitHub
  does not use that and may show the PR as conflicting first.
- The running pipeline picks this up only once it is merged and deployed; builds in flight keep the old briefs.
