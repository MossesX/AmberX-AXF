# Autofixer merges its own fixes (autofixer-merges-own-fixes-no-lander)

Built Nov 29 2026 on Fable, two steps: s1 changed the land path, s2 tested it and wrote this report.

Brett, Nov 29 (voice): "its job is to fix the pipeline, so how's it putting its fixes into the pipeline?" and "if it
fails merging, it's gonna do whatever it has to do to fix it ... try different things and undo shit if it has to ...
everything it has to do to get it running."

## What changed
- **Every fix merges itself.** `fix-cycle.mjs land` opens the PR, runs CI once on the head and, on green, squash-merges
  the PR itself through the GitHub API, pinned to the head CI passed on. Nothing is handed to the lander and no
  `autofix-*` build is filed. The old "only when the lander is the broken part" exception is gone: self-merge is the rule.
- **A failed merge is the autofixer's to get through.** Inside one `land` (2 retries by default):
  - merge refused, or CI red while main moved: main is pulled into the fix branch, CI runs once on the new head, the
    merge is tried again;
  - main clashes with the fix: the conflicted merge is left open in the worktree; the session resolves it and the next
    `land` commits the resolution and finishes (a file that still holds conflict markers is never committed);
  - CI red with main unchanged: that head is never re-run and never merged; a new commit gets its own run.
- **Undo.** `fix-cycle.mjs undo <slug>` reverts a merged fix on main through its own revert PR (`revert-<slug>`),
  merged the same way; a revert that clashes is left open to resolve. A fix that never merged has its PR closed and
  its worktree dropped. `verify` does the same by itself when the fix turned main red.
- **Guards.** A cycle that failed 6 times in 6 hours stops with exit 5 (`guard`) until the window passes; it pushes
  nothing, opens nothing and starts no CI while stopped. The guard never blocks an undo. Main's hold is respected:
  while main is held only a cycle that fixes main (probe `ci-main`, which every revert is) merges; the rest wait (exit 4).
  The watchdog and the session's own park rule are unchanged.
- **Shown on both screens.** Every merge, retry, resolution and undo is recorded by fix-cycle itself: a row in the
  activity list (kinds merge / action / fix) and an action in the plan log Fixer Watch reads. The plugin's server
  part provides `axf.fixer-source@1`, so Fixer Watch follows the session.
- **Builds queued earlier.** `fix-cycle.mjs sweep` takes every open `autofix-*` hand build out of the lander's line
  (archived, with a note saying where its PR stands) and lists the slugs whose PR is still open for the session to
  `land` or `undo`. The brief runs it once per run.
- Brief (`brief.md`, copied into `/var/lib/axf-pipeline-autofixer` at every launch by `run.sh`), README and manifest
  say all of the above.

## Self-test (s2)
`node apps/console-web/plugins/pipeline-autofixer/fix-cycle.test.mjs`: 17 tests, run 3 times, all passed.
It runs `fix-cycle.mjs` as a child process against a scratch checkout with a bare origin and a fake GitHub on
localhost; GitHub, the real repo and the builds store are never reached.

| Case | Covered by |
| --- | --- |
| Self-merge on green | one squash commit on main, pinned to the green head, branch deleted, no build filed, row + plan-log action |
| Failed merge → pull main + retry | merge refused, main pulled in, CI once on the new head, merged; a merge that keeps failing stops after its retries with one CI run per head |
| Failed merge, and the pull clashes (new) | conflict left open, resolved, same PR, new head with its own CI run, merged |
| Clash with main | left open, markers never committed, next land finishes |
| Red CI | never merged, never re-run on the same head; with main moved it retries by itself |
| Revert path | `undo` of a merged fix; a clashing revert resolved then landed; an unmerged fix dropped |
| Revert path through `verify` (new) | healthy main keeps the fix; a merge that turned main red is reverted by the autofixer through a held main |
| Guard still stops a loop | a red-CI loop, and (new) a merge loop: exit 5, no merge call and no CI while stopped; undo still works; another approach under a new slug lands |
| Main held | a side fix waits, the fix of main merges |
| Sweep | only the autofixer's own queued build leaves the line; its open PR is merged by the autofixer |
| Invariants | every merge call was a squash pinned to a head CI passed; nothing dispatched twice; no row left running |

Other autofixer tests, all green: `test.mjs` 21 (runs the file above too), `server/test.py` 64,
`deploy/pipeline-autofixer/test.sh` 49, `plugin-lifecycle.mjs check pipeline-autofixer` clean, Fixer Watch `test.py` 76.

## CI sweep, local
Every single-line step of the `engine` job of `.github/workflows/android.yml`, run in this worktree: 100 of 108 passed, 101 with the fix below.

- **Red from this build, fixed:** `check-json-data-writes.mjs` flagged the new plan-log append in `fix-cycle.mjs`.
  The line is marked as a log, not data (s1's follow-up commit); the check passes.
- **Red here and on a clean checkout of main alike (7), not from this build:** `check-agent-slots.mjs`,
  `claude-token-save.test.mjs`, `claude-workers.test.mjs`, `claude-login.test.mjs`,
  `build-orchestrator/pipeline.test.mjs`, `--test 'deploy/watchdog/*.test.mjs'`, `check-build-hook.mjs`. They fail
  because of where the sweep ran: inside a headless build session (the session's own account and dispatch token leak
  into tests that fake them), on Node 20 where CI uses Node 22 (the quoted glob), and one out-of-memory abort. The
  builds store shows the latest merges to main as CI green. Nothing was changed for them.
- From the `console` job, the checks that read plugins: `check-plugin-commands.mjs`, `check-plugin-inventory.mts`,
  `check-help.mts`, `test_plugin_catalog.py`, `test_plugin_commands.py`, `ci-triggers.test.mjs`: all green. The npm
  builds and Playwright steps were not run: this build changes no web code.

## Live state
`fix-cycle.mjs sweep --dry-run` on the VPS store: no `autofix-*` build is open in the lander's line (the six filed
earlier have all landed), so there is nothing to close. The running autofixer picks the new brief up at its next launch.

## Gaps
- **CI does not run the autofixer's own tests.** `test.mjs`, `fix-cycle.test.mjs`, `server/test.py` and
  `deploy/pipeline-autofixer/test.sh` are not in the workflow (the plugin globs look for `plugins/*/test.py` and
  `test.mts`). That was already so on main. CI checks are a VPS build rule, so no workflow line was added here; until
  one is, these tests only run by hand.
- **`verify` of a revert is not in the self-test.** A revert cycle carries probe `ci-main`, and that probe reads
  api.github.com directly, so the test would reach GitHub. The rule itself (a revert is never reverted) is in the code.
- **The planted drills (`e2e/planted.mjs`) were not run.** They act on the live VPS; only their syntax was checked.
