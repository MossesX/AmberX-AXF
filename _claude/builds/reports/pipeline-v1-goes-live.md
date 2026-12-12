# Pipeline v1 goes live (hand build, Opus, Dec 12 2026)

Brett's voice order (1:07 PM Eastern): "Remove the stub: pipeline-v1 goes live." Build Studio plan `p-a52b139e`.

## Result

Build Studio's stub adapter is gone. Pipeline v1 is the one live pipeline, switched on, with the brake unchanged
(cap 1, fixCap 3, pause / resume). A driver on the VPS moves queued builds by itself. Three real builds went from
queued to merged on main through it: real worktrees, real headless Claude runs (Opus), real PRs, real CI. One of them
hit a planted red CI and the pipeline's own fix run took it to green.

| Build | What | Driven by | Path | Time |
| --- | --- | --- | --- | --- |
| A `p-9d3c55c9` | one docs line | hand passes (fixed driver, same lock) | queued → step → PR #1194 → CI green → landed 9d6fae75 | 18:52 → 18:54 |
| B `p-ba4c72f8` | planted red CI | cron alone | step → PR #1195 → CI red → fix 1 → fix PR #1196 green → merged in → CI green → landed 02194055 | 19:04 → 19:32 |
| C `p-986d3486` | remove A's and B's files | cron alone | step (ran the tests) → PR #1197 → CI green → landed 1be52b92 | 19:32 → 19:44 |

The fix run in B changed only `DRILL = "red"` to `"green"`; it did not touch the check. After each landing the build's
worktrees and branches (build and fix) were removed and a "Landed on main" alert went to the console's alert hub.

## What was built (PRs #1192, #1193, and this one)

- **Build Studio**: no `StubAdapter`. With no pipeline on, `pipeline/status` says `none` / `off` and a queued build keeps
  "Waiting for pipeline". New read routes `pipeline/running` (builds with their groups, plus the brake) and
  `pipeline/groups`. The Orchestrator banner always shows the adapter, its state (ready / working / stuck / paused /
  off) and the driver's last pass.
- **Pipeline v1**: on by default, `built: true`. New pieces `land` (built → landing → landed, `gh pr merge --merge
  --match-head-commit <the head CI passed>`, never admin / squash / rebase; a refused merge goes back to built with why)
  and `give-up` (report a stuck build failed by hand to free the line).
- **The driver**: `server/driver.py` is one bounded pass calling the pieces in order (split → run the group's steps →
  collect → open PR → check CI → fix run / fix PR → merge fix → land), then takes the next queued build if the brake
  allows. `drive.py` runs it on the VPS host (git, gh, tmux and the Claude logins are there, not in the console
  container) against Build Studio's REST, from `/etc/cron.d/axf-pipeline-v1` (every 2 min, flock, installed by the
  plugin's `deploy/host.sh` from `install-console.sh`; removes itself if the plugin is deleted). Each pass is posted to
  the plugin and shown in Build Studio. A build that can't move holds the line (nothing behind it is skipped) and Brett
  gets one alert per stuck build (source `pipeline-v1`, declared in `notify.json`), resolved when it moves again.

## What broke and what was fixed

Found by reading the real launch path before the first live run (all would have failed the very first build):

1. Headless steps were launched with only `--model`: no permission mode, so they could not edit a file. Now the same
   flags as the console's hand builds (`--permission-mode acceptEdits` + file and shell tools).
2. The `claude-sync` SessionStart hook pours the hub's `_claude/` files (about 14,000 in this session's own worktree)
   into a fresh checkout. In a step's worktree every one counts as a touched file (step fails) and `open-pr`'s
   `git add -A` would have committed them. Now steps run with `--settings {"disableAllHooks":true}`.
3. The launcher writes its own `pv1-*.log` / `.jsonl` into the worktree; untracked, they failed the file check and
   would have gone into the PR. Now kept out through the repo's `info/exclude`.
4. Run names over 48 characters never matched the launcher's `session-end` line (it cuts names at 48). Capped.

Found live:

5. First pass on the VPS: `drive.py` crashed at import (`plugin_services` not found). It took `apps/` as the checkout
   root, one level short, so worktrees would also have been made off the wrong path. Fixed in #1193; the test now loads
   `drive.py` itself.
6. During the console's restart a pass printed "pipeline-v1 is not on" for a 503. Wording fixed: a plugin that is off
   (404) is told apart from a console that didn't answer.

## Not fixed here (for Brett)

- The GitHub App broker gives no installation token (`github-token.mjs status`); git and gh fall back to the old token
  on the host. The pipeline works on it, but the App setup is broken. Settings → Plugins → GitHub.
- An old tmux session from Dec 8 (`axf-watchdog-rule-support-builds--s14--rhonda`, the removed pipeline) is still open
  on the VPS. Harmless; not touched.
- `claude_session_start` could not be called from this headless run (`axf claude-session start` printed `undefined`,
  the REST route answered 405), so this session is not booked on an agent card.

## Tests

- `apps/console-web/plugins/pipeline-v1/test.py`: all ok. New: land (dry run, moved head refused, refused merge holds,
  paused, landed with clean-up), give-up, the host guard, the excludes, a full driver run (paused does nothing; queued →
  landed through a red CI, fix PR and merge-fix; the next build taken in the same pass; a failed step holds the line and
  stays stuck), `drive.py` loading and its REST client.
- `apps/console-web/plugins/build-studio/test.py`: all ok (no stub, the new routes).
- CI green on #1192 and #1193; local: plugins, plugin-instances, help coverage, theme, controls, toolbars,
  console-control, action-commands, plugin-lifecycle, plugin-commands, notify-control, json-data-writes, model-policy,
  chrome-assets, plugin pages / settings, console tsc.

Log: `_claude/memory/docs/pipeline-v1-log.md`.
