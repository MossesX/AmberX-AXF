# The overnight check-in (claude-loop@1)

A headless Claude session that checks the pipeline every 30 minutes and repairs what it can. It was a hand-made
folder in `/root/claude-loop` until Dec 1 2026; it lives here now and the console deploy installs it.

It checks and repairs. **It never queues or starts a build, and never releases a held one**: `test.sh` holds
`brief.md`, `run.sh` and `loop.mjs` to that.

| File | What |
|---|---|
| `brief.md` | The standing brief. `run.sh` appends the memory file to it. |
| `run.sh` | One check-in: lock, live-session and time-limit check, then headless through `deploy/claude-headless.sh` (tmux session `axf-claude-loop--<agent>`). Never `claude -p` by hand. |
| `loop.mjs` | The settings and the controls (below). The one true source of the `checkin.*` settings. |
| `install.sh` | Installs the units, takes over `/root/claude-loop` (memory kept, old folder renamed, nothing deleted). |
| `systemd/` | `claude-loop.service` + `.timer` (every 30 minutes), `claude-loop-apply.service` + `.path` (settings and run requests from the console reach the host at once). |

## Where things live

- Memory and log: `~/hub/data/amberx-axf/claude-loop/` (`memory.md`, `loop.log`). Outside the checkout on purpose.
- Settings: `/projects/amberx-axf/_data/claude-loop/settings.json` (the hub data folder the host and the console both
  see), owned by `loop.mjs` (settings-sources@1).

## Settings

| Key | Default | Meaning |
|---|---|---|
| `checkinOn` | on | Off: the timer still ticks, every run does nothing. |
| `everyMin` | 30 | Minutes between check-ins (5-720). `loop.mjs apply` puts it on the timer (a drop-in). |
| `claudeModel` | opus | `opus` or `fable`. |
| `claudeAccount` | (empty) | A saved Claude account; empty = the launcher's worker routing picks. |
| `timeLimitMin` | 25 | A check-in older than this is ended by the next run (5-120). |

## Reach it

| | Read | Change | Switch | Run now |
|---|---|---|---|---|
| CLI | `node deploy/claude-loop/loop.mjs get` / `status` | `… set everyMin=60 claudeModel=fable` | `… on` / `… off` | `… run` |
| REST (`/api/plugins/build-orchestrator`) | `GET check-in` | `PUT check-in/settings` | `POST check-in/on`, `check-in/off` | `POST check-in/run` |
| MCP (plugin commands) | `check-in-status` | `check-in-settings` | `check-in-on`, `check-in-off` | `check-in-run` |
| Voice (AmberX) | "is the overnight check-in on" | "run the check-in every hour" | "turn the overnight check-in off" | "run the check-in now" |

## Watchdogs

The expected-state watchdog (which judges sessions by build ID) lists `claude-loop.timer` and the session prefix
`axf-claude-loop` as expected infrastructure: the check-in belongs to no build on purpose, is never stopped, and its
timer is flagged when missing. The build watchdog (`deploy/watchdog`) never touches its session either.

## Tests

`bash deploy/claude-loop/test.sh` · `node --test deploy/claude-loop/loop.test.mjs` ·
`python apps/console-web/plugins/build-orchestrator/server/test_checkin.py`
