# The overnight check-in (claude-loop@1)

A headless Claude session that checks the pipeline every 30 minutes and repairs what it can. It was a hand-made
folder in `/root/claude-loop` until Dec 1 2026; it lives here now and the console deploy installs it.

It checks and repairs. **On its own it never queues or starts a build, and never releases a held one.** The one
exception is Brett's own order, written in the memory file (see [Brett's orders](#bretts-orders)): `test.sh` and
`loop.test.mjs` hold `brief.md`, `run.sh` and `loop.mjs` to that.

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

## Brett's orders

Brett (Dec 2 2026): "If I tell him to queue a build, that is me. He only cannot do it on his own." Moving a build
forward stays Brett's call; an order in the memory file is Brett making that call ahead of time.

**The tag.** An order is a line in `memory.md` tagged with one of:

| Tag | Meaning |
|---|---|
| `BRETT ORDER` | One time. The check-in carries it out once, then ticks it as done so it never queues twice. |
| `BRETT STANDING ORDER` | Stays in force. Checked on every run until Brett takes it out. |

The line names the build and says to queue it, now or when a condition is met, for example:

```
- BRETT ORDER (voice, Dec 2 10:44 PM): queue console-polish when the settings build has landed.
- BRETT STANDING ORDER (chat, Dec 2): queue the next build of the plan whenever the Queue is empty.
```

The tag is written by Brett, or by Claude relaying Brett's voice or chat words. A note from Claude that does not
carry the tag never authorizes a queue, however it is worded ("queue X next", "Brett wants X queued").

**The condition.** Whatever the order says must be true first: another build has landed, the Queue is empty, a time
has passed, credits are back. An order with no condition means now. The check-in checks the condition against live
state on every run, never against a saved answer. Not met: it queues nothing and says so in the memory file.

**The sequence.** When the condition is met, the build goes through Pipeline 2, in this order:

1. `node apps/console-web/plugins/*/tree.mjs build <item>` (skipped when the build already exists)
2. `node apps/console-web/plugins/*/pipeline.mjs split <build> --provider claude`
3. wait until `pipeline.mjs status` shows the build split, with Fable steps
4. `pipeline.mjs queue <build> --by brett-order`

Then it notes in the memory file what it queued and under which order, and pushes Brett's phone in plain words.

**Stopped and held builds.** A stopped or held build stays stopped unless an order names that build. An order for
one build never releases another; the check-in notes the stopped build in the memory file instead.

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
| REST (the orchestrator plugin's API) | `GET check-in` | `PUT check-in/settings` | `POST check-in/on`, `check-in/off` | `POST check-in/run` |
| MCP (plugin commands) | `check-in-status` | `check-in-settings` | `check-in-on`, `check-in-off` | `check-in-run` |
| Voice (AmberX) | "is the overnight check-in on" | "run the check-in every hour" | "turn the overnight check-in off" | "run the check-in now" |

## A failed check-in is never silent

A launch that fails (the launcher's refusal, exit 3, or any other non-zero exit, or a run that cannot launch at all)
is a `FAILED: exit N: <reason>` line in `loop.log`, a record in `<shared>/claude-loop/last-run.json` and ONE phone
alert the first time (key `claude-loop-failed`, the launcher's last line as the reason). Further failures in a row
only count; the next good launch clears it, so the next failure alerts again. run.sh then exits 1, the unit shows
failed, and its `OnFailure=claude-loop-failed.service` runs `loop.mjs unit-failed`: the same record, still one alert
(and the one alert when the unit failed without run.sh recording it: a crash, a timeout, a kill).
`bash deploy/claude-loop/run.sh status` prints the last launch as JSON (time, exit code, last reason, failures in a
row, when Brett was alerted), read-only; `loop.mjs status` carries it as `lastRun` for the console and its API.

## Watchdogs

The expected-state watchdog (which judges sessions by build ID) lists `claude-loop.timer` and the session prefix
`axf-claude-loop` as expected infrastructure: the check-in belongs to no build on purpose, is never stopped, and its
timer is flagged when missing. The build watchdog (`deploy/watchdog`) never touches its session either.

## Tests

`bash deploy/claude-loop/test.sh` (runs `test-failure.sh`: a fake launcher that exits 3, one alert for two failures) · `node --test deploy/claude-loop/loop.test.mjs` ·
the orchestrator plugin's `server/test_checkin.py` (the routes)
