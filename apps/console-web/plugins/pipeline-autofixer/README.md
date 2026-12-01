# Pipeline Autofixer

One headless Claude session on the VPS that fixes the build pipeline by itself until it works, and a live screen
to watch it. Contract: autofix@1 (`framework/core/pipeline-autofix.mjs`, `framework/spec/PIPELINE-AUTOFIX.md`).

## What it does

- A headless session starts on the VPS and runs on its own until the pipeline works. It decides what needs fixing,
  does it and moves to the next thing. It never asks for anything and never stops to wait.
- Each fix: make the change, pull main, run CI once, merge, test it. A failure is fixed, or parked and come back to.
  Main is never left broken.
- It merges its own fixes (Brett, Nov 29 2026: "its job is to fix the pipeline, so how's it putting its fixes into
  the pipeline?"): the moment CI is green on its PR it squash-merges it itself, pinned to the green head. A fix never
  waits in the lander's line and is never filed as an orchestrator build.
- A failed merge is its own to get through ("try different things and undo shit if it has to"): it pulls main into
  the fix branch, resolves the clash, runs CI once on the new head and tries again; then other approaches, including
  undoing its own earlier change (a revert through its own PR). A runaway guard parks a cycle that failed 6 times in
  6 hours; a held main lets only a fix of main through. Every merge, retry and undo is a row in the activity list
  and an action in Fixer Watch.
- It runs outside the build slots (Brett, Nov 29 2026: "The auto fixer shouldn't even be using a slot. It runs right
  off the VPS ... How's it going to use the pipeline to fix it?"). Its launch (`deploy/pipeline-autofixer/run.sh`,
  `claude-headless.sh --no-slot`) takes no agent slot, never waits in the queue, is not asked at the VPS hard build
  limit and stays out of the builds' CPU/memory slice, so it starts with every slot full. The slot views and the
  build limit never count, adopt or close it (its tmux session carries `@axf_slots=off`; `build-limit.mjs status`
  lists it under "not counted"). Its allowance is its own and fixed: one session at a time (run.sh's `run.lock` and
  session check), held in check by the watchdog's restart cap (6 an hour), the fix cycle's runaway guard and the
  run's cost meter. `bash deploy/pipeline-autofixer/test.sh` proves it: every slot taken, the hard limit full, it
  still starts.
- It keeps a task memory (doing, done, next, notes) and re-reads it every 20 minutes, or at once when stuck.
- It notifies only when something is truly missing that it can't get itself (a token, a key, a third-party tool),
  once per missing thing, and logs it. One more notification when the full pipeline test passes.
- Last step: a real build goes through the whole pipeline with no human: every status and badge, splitting, slots,
  CI, landing, a planted failure caught and fixed, stuck and dead things restarted. It runs until all of that passes.

## Screen

Builds → Pipeline Autofixer (view `pipeline-autofixer`, opens in the main area).

- Terminal pane: the session's full input and output, streaming.
- Activity list: every action, check, test, fix, CI run, merge and restart as a live row with a pass / fail /
  running badge, start and end times, duration and cost. A row opens to its commands, output, errors, files, PRs
  and CI runs.
- Totals: overall progress, cost so far, what is next.

Reaching it without the UI: `view:pipeline-autofixer` opens it (`console_show pipeline-autofixer`, `axf console do open
view:pipeline-autofixer`, REST `POST /api/console-control/do`, voice "open pipeline autofixer"); anything on it is driven by
what it says through the UI driver (`console_click`, `axf console click "<name>"`, "press <name>"). The console reach check
(`axf console reach`, MCP `console_reach`) walks this screen with the rest; see `_claude/memory/docs/console-control.md`.

## Files

| File | What |
| --- | --- |
| `plugin.json` | plugin@1 manifest: the view, the settings tab, lifecycle, builtWith |
| `install.mjs`, `uninstall.mjs` | plugin-lifecycle@1 wrappers |
| `notify.json` | notify-types@1: `autofix.missing`, `autofix.passed` |
| `help.json` | help@1 entries for Help mode |
| `autofixer.mjs` | state CLI the headless session records everything with |
| `probes.mjs` | pipeline probes: what is broken right now |
| `fix-cycle.mjs` | one fix: change, pull main, CI once, merge it itself, test; `undo` takes one back; `sweep` closes builds queued with the lander earlier |
| `fix-cycle.test.mjs` | self-test of the land path on a scratch repo and a fake GitHub (`test.mjs` runs it) |
| `transcript.mjs` | the session's input and output, captured for the terminal pane |
| `brief.md` | the standing brief the headless session runs on |
| `server/` | REST and live stream, mounted at `/api/plugins/pipeline-autofixer/` |
| `web/` | the screen and its Builds menu entry |
| `e2e/` | end-to-end tests of the screen |

## CLI

`node apps/console-web/plugins/pipeline-autofixer/autofixer.mjs <command>`

| Command | What |
| --- | --- |
| `run start \| heartbeat \| state <s> \| stop` | the run and its state (starting, running, stuck, restarting, waiting-missing, passed, stopped) |
| `task get \| set --doing … --next … \| done "…" \| reread \| due` | the task memory; `task due` exits 4 when 20 minutes passed or the run is stuck |
| `activity open --kind … --title …` | open an activity row (action, check, test, fix, ci, merge, restart); prints its id |
| `activity log <id> --cmd … --output … --error … --file … --pr N --ci <run>` | add details to a row |
| `activity close <id> --state pass\|fail\|skipped [--cost usd]` | close a row |
| `missing add --what … --kind token\|key\|tool --why …` | log a missing thing and send the one `autofix.missing` notification |
| `totals`, `status --json` | progress, pass / fail / running counts, cost, what is next |

Lifecycle: `node install.mjs`, `node uninstall.mjs [--data] [--all] [--dry-run] [--json]`.

## Fix cycle

`node apps/console-web/plugins/pipeline-autofixer/fix-cycle.mjs <command>` (the header comment has every flag)

| Command | What |
| --- | --- |
| `begin <slug> [--probe id]` | a worktree and branch `autofix/<slug>` cut from fresh main |
| `land <slug> --title …` | commit, pull main, push, PR, CI once, then its own squash merge on green. A failed merge or a red head on a moved main: pull main, CI once on the new head, try again (`--retries`, default 2). A clash is left open in the worktree to resolve; the next `land` finishes it |
| `verify <slug>` | re-runs the probe behind the fix and checks main; a failed verify undoes the change |
| `undo <slug> [--why …]` | a merged fix: reverted on main through `revert-<slug>`, merged the same way. An unmerged one: PR closed, worktree removed |
| `abandon <slug>` | park the cycle: worktree and local branch removed, the pushed branch kept |
| `sweep [--dry-run]` | closes the `autofix-*` builds an earlier version queued with the lander and lists the PRs still to land |
| `show <slug>` | the cycle's record and its guard |

Exit codes: 0 done, 1 failed, 2 usage, 4 waiting (CI, or main is held), 5 parked (abandoned, or the guard stopped it).

## Fixer Watch

The server part provides capability `axf.fixer-source@1`, so Fixer Watch follows this session: its output log
(`.axf-pipeline-autofixer-run.jsonl` in the checkout) and the plan log `fix-cycle.mjs` writes each merge, retry and
undo to (`.axf-pipeline-autofixer-run.plan.jsonl`, fixer-run@1 plan log lines). Fixer Watch's kill switch is this
plugin's stop.

## Routes

The server part is mounted at `/api/plugins/pipeline-autofixer/`: the run and its totals, the task memory, the
activity list (with each row's details), the terminal transcript as a live stream, and the missing list. Read-only:
only the headless session writes, through the CLI. Every route is also a command (plugin-commands@1, `auto`).

## Data

Namespace `plugins/pipeline-autofixer` in the data store (no JSON data files): `autofix_runs`, `autofix_task`,
`autofix_activities`, `autofix_terminal`, `autofix_missing`. Reads and writes go through
`framework/core/data-files.mjs`.

## Notifications

| Type | When |
| --- | --- |
| `autofix.missing` | something it can't get itself (a token, a key, a third-party tool); once per missing thing, high priority |
| `autofix.passed` | the full pipeline test passed with no human; once per run |

Sent through capability `axf.notify@1` (alert source `autofix`, keys `autofix:missing:<id>` and `autofix:passed`).

## Lifecycle

plugin-lifecycle@1. Code only in this folder; data only in `.axf-console/plugins/pipeline-autofixer` (data-store
namespace `plugins/pipeline-autofixer`); the only other trace is the enabled flag in the console state.

- `node install.mjs`: creates the data folder and enables the plugin.
- `node uninstall.mjs`: removes the data and the enabled flag (a backup is kept unless `--no-backup`).
- `node uninstall.mjs --all`: also removes this folder and any marked doc lines. Nothing is left behind.
- Check: `node framework/cli/plugin-lifecycle.mjs check pipeline-autofixer`.
