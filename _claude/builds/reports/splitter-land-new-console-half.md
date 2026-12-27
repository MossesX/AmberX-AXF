# The splitter build lands without the old console's half

Build pv1 / plan `p-b8e1af14`, step `s-405f52ee`, Dec 27 2026. Rules version: d27-e5782169 (the framework's shipped
defaults).

## What this is

PR #1277 (`claude/pv1-p-5e602cfa`, head `81ca941b6`) is the finished splitter build: the new console's pipeline
(folder scopes, a notes file per step, clash handling), the desktop split into parts under `apps/devconsole/desk/`,
and one CI check per file in `framework/cli/ci-checks.d/`. Its CI was red on one thing only: rule 24, "New console
only: nothing touches the old console" (`rule-new-console-only`, with `rules-checks-test` failing beside it), because
the build also changed ten files of the old console's `apps/console-web/plugins/pipeline-v1/`.

This step merged that branch and main into `claude/pv1-p-b8e1af14`, kept everything except those ten files, and built
nothing again. The rule was not loosened, watched, switched off or given an exception.

## What was left out, and where it is

`apps/console-web/plugins/pipeline-v1/` is exactly what main has (`git diff origin/main -- apps/console-web/` is
empty). The ten files this build does not carry, all complete at commit `81ca941b6` on branch
`claude/pv1-p-5e602cfa` (PR #1277, left open; the branch is not deleted):

| File | In PR #1277 |
| --- | --- |
| `apps/console-web/plugins/pipeline-v1/clash.py` | new |
| `apps/console-web/plugins/pipeline-v1/notes_fold.py` | new |
| `apps/console-web/plugins/pipeline-v1/split_scopes.py` | new |
| `apps/console-web/plugins/pipeline-v1/server/notes.py` | new |
| `apps/console-web/plugins/pipeline-v1/server/together.py` | new |
| `apps/console-web/plugins/pipeline-v1/server/__init__.py` | changed |
| `apps/console-web/plugins/pipeline-v1/server/driver.py` | changed |
| `apps/console-web/plugins/pipeline-v1/server/launcher.py` | changed |
| `apps/console-web/plugins/pipeline-v1/server/splitter.py` | changed |
| `apps/console-web/plugins/pipeline-v1/test.py` | changed |

That half lands by itself, in a plan of its own, once Brett has said yes to letting it past rule 24.

What it means until then: steps the old console's Pipeline v1 runs still share one worktree, still edit the shared
status files themselves, and get the old splitter. Only the new console's pipeline has the notes file per step, the
worktree per step and the clash handling.

## Why the three fix attempts were refused

Not because they deleted files. The pipeline's guard (`fixer.weakened` in
`apps/devconsole/plugins/pipeline/host/fixer.py`) flags a deleted file only when it is a test or a baseline, and none
of the five new files is one by its name. Run on what a fix has to do here (take `81ca941b6`'s `pipeline-v1/test.py`
back to main's), the guard answers **"removes 1 assertion"**: the build had added lines to the old console's
`test.py`, and putting it back takes a `check(` away, which the guard reads as weakening a test to go green. So every
fix that took the old console's changes out, as the rule's own message says to, was refused by the guard. This was
worked out by running the guard's own function on that diff; the pipeline's stored refusal note was not read (it is
on the live host's store).

In this build the same files are not a fix on top of the branch: against main, `pipeline-v1/` has no change at all.

## The merge: main's changes carried into the parts

Main had moved on with the desktop widgets and the tips as a widget (PR #1278, #1279), both in the old one-file
`main.mjs` and `desktop.css`. They were carried into the parts, none lost:

- New parts `desk/widgets.mjs` and `desk/widgets.css` hold main's widgets section (named in `main.mjs`,
  `desktop.css` and `desk/README.md`).
- `desk/tips.mjs` is main's tips section (the tips are a card among the widgets now). `desk/tips.css` is gone: main
  removed every tips style, so the part would have been empty of main's code and full of dead rules.
- `desk/commands.mjs`, `desk/leave.mjs`, `desk/view.mjs` and `desk/phone.css` take main's changes to those sections;
  the import of `desktop-widget-rules.mjs` is at the top of `main.mjs`, where a part's imports go.
- `server/files.ts` serves the joined script and layout and still serves the widgets' rules;
  `server/host.test.ts` keeps main's widget checks and reads the script whole.
- `framework/cli/ci-checks.mjs`: main's new `desktop-widgets-test` and the tips test now also run for a change in
  `apps/devconsole/desk/` or `page-parts.mjs`.

Proof nothing was lost: the served `/main.mjs` put together from the parts has the same lines as main's `main.mjs`
(the only difference is where `drawAppNav` sits, which PR #1277 moved on purpose), and the served `/desktop.css` is
main's `desktop.css` line for line.

## Documents changed so they stay true

Nothing in the tests compares the two pipelines' copies, so no test had to change. Four lines of words said the old
console has the same files, and now say it does not yet and where its half is:

- `apps/devconsole/plugins/pipeline/README.md`: the two "Tests:" lines for `notes_fold.py` and `clash.py`.
- `CLAUDE.md`: the notes-file line now says a step Pipeline v1 runs edits the shared files as before.
- `_claude/memory/STATUS.md`: the same, in the notes-file entry.

The earlier reports of PR #1277 (`splitter-folder-scopes.md`, `status-notes-own-file.md`,
`steps-clash-lose-nothing.md`, `splitter-proved-on-real-plans.md`) are left as written: they describe that branch,
where both copies exist.

## Tested

- `node framework/core/rules-checks.mjs run rule-new-console-only`: rule 24 is kept. `node
  framework/core/rules-checks.test.mjs`: 101 checks passed. These are the two that were red in CI run 52106180529.
- `node framework/cli/framework-rules.mjs check`: 18 rule checks passed for the 94 changed files.
- `node framework/cli/ci-scope.mjs tests --run` (201 checks: the engine job, every plugin's tests that the stopped
  job skipped, the console and new console checks): 175 passed on this host. The other 26, one by one:
  - 14 plugin `test.mts` files: this host has Node 20, which has no `--experimental-strip-types`. Each was run again
    with `npx -y tsx`: all 14 pass.
  - 10 Python tests the registry starts with `python`: this host only has `python3`. Each was run again with
    `python3`: all 10 pass.
  - `amberx-walls-proof`: 371 passed, 2 failed, on a check this build does not touch. It is a test that fails by
    chance on main too: it changed the last character of a link's sign to "A", and the last character of a base64url
    sign holds two bits nobody reads, so about one run in eight the "changed" link was the same link and opened.
    `apps/devconsole/server/walls-proof.test.ts` now changes the sign's first character, which always changes it.
    Nothing was taken out of the test. Run again: passes.
  - `step:token-control:161` (old console): fails the same two tests on a clean copy of main on this host, so it is
    not this build's; the old console is not touched here (rule 24).
  - `init-templates`: stopped in 0.1 s because `/tmp/sweep` on this host still holds another run's folders from
    Dec 26. It is a long sweep (installs and builds four templates), this build changes no template, and it was green
    in CI run 52106180529, so it was not run again here. CI runs it on the PR.
- **A hole the merge opened, found and closed.** `apps/devconsole/server/host.test.ts` was marked ok in the run
  above and had printed nothing: it stopped at check 256 of 265 and still ended with exit code 0. Cause: PR #1277's
  `page-errors.test.mjs` loads the joined script from its text and named only the one file it imported; main's
  script now also imports `./desktop-widget-rules.mjs`, the load threw, and the test's unfinished promise ended the
  process quietly. `page-errors.test.mjs` now names every `./<name>.mjs` the script imports. After:
  `page-errors.test.mjs` 38 checks, `host.test.ts` 265 checks (259 on PR #1277 plus main's six), both printing
  their last line. No other check in the run printed nothing.
- Run again after that fix: desktop-tips 166, desktop-widgets 113, desktop-leave 45, asset-map-e2e 9, the new
  pipeline's `pipeline.test.ts` 122 and `test.py` 198: all pass.
- `node framework/core/engines/asset-map-rules.test.mjs`: 15 passed with the widgets in a part of their own.
- Not run: the browser click-throughs (`clickthrough.test.mjs`, `tips.clickthrough.test.ts`,
  `widgets.clickthrough.test.ts`; none is in CI's list), so the joined page was run for real only on the small
  stand-in browser of `page-errors.test.mjs`, not in Chromium.
- Not run: the long sweeps, and nothing on the live consoles. No screen was changed by this step, so nothing went to
  UI Review: the desktop's pictures are in PR #1277's own report (`desktop-in-parts.md`) and the widgets' in theirs.

## For Brett: one thing this turned up

A test file that stops halfway can end with exit code 0 and count as passed (`host.test.ts` did, above). CI reads
only the exit code. An idea, not built here: the check runner fails a test that ends without its last line.
