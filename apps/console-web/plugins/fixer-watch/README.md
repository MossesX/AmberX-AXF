# Fixer Watch

One console page to watch the autonomous VPS fixer live, with no refresh. Contract: fixer-run@1
(`framework/core/fixer-run.mjs`, `framework/spec/FIXER-RUN.md`, `framework/schemas/fixer-run.json`).

## Screen

Builds → Fixer Watch (view `fixer-watch`, opens in the main area). Deep link `view:fixer-watch`.

- Header: the run picker (follow the live run, or open an older one), the run's state and whether the page is live.
- Timer: total runtime, time on the current action, time left in the cap.
- Cost: dollars and tokens so far, tokens by price class, the spend cap when there is one.
- Health: CPU, memory and disk free on the host, and the kill switch. The switch asks for a reason and stops nothing
  until it is confirmed.
- Terminal tab: the session's raw output as it is written. Follows the newest line; older output loads on demand.
- Plain English tab: what the fixer is doing in everyday words, no commands or paths.
- Plan tree tab: every plan it makes. Each decision and action is indented under what caused it. Every row has a
  live badge (running, passed, failed, skipped), its time and its cost; a plan row shows the cost of everything under
  it. The twisty opens and closes a branch, Expand all and Collapse all do the lot, a click opens a row's details
  inline, and right-click opens the row's menu.

Everything on the page is one document folded from one stream, so the tabs and the strips cannot disagree. A dropped
connection resumes from the last event it saw.

## Files

| File | What |
| --- | --- |
| `plugin.json` | plugin@1 manifest: the view, the settings tab, lifecycle, commands, builtWith |
| `install.mjs`, `uninstall.mjs` | plugin-lifecycle@1 wrappers |
| `notify.json` | notify-types@1: `fixer-watch.kill`, `fixer-watch.run-failed` |
| `help.json` | help@1 entries for Help mode |
| `fixer-watch.mjs` | the same routes from a terminal |
| `server/fold.py` | the reducer, a Python port of the reference core |
| `server/ingest.py` | tails the fixer's output and plan log into fixer-run@1 events; the one writer per run |
| `server/health.py` | CPU, memory and disk from /proc and statvfs |
| `server/routes.py` | REST and the live stream, mounted at `/api/plugins/fixer-watch/` |
| `web/` | the page: `FixerWatchView.tsx` (shell), `useFixerStream.ts` (the stream hook), the three tabs, the strips |
| `assets/toolbar/fixer-watch.json` | the plan tree's page toolbar (Expand all, Collapse all, Go to running) |
| `assets/settings/default-fixer-watch.json` | the plugin's settings interface |
| `assets/container/`, `choices.json` | the three page layouts offered in UI Review (ui-choices@1) |
| `e2e/shots.mjs` | a browser run of the page on a scripted live stream: checks what it shows and takes desktop and phone screenshots of every tab and layout |
| `test.py` | self-test of the server part (CI runs every plugin's `test.py`) |

## Where the fixer is

The ingest follows one fixer. A plugin that runs a fixer can provide capability `axf.fixer-source@1`
(`source()` → `{ run, title, model, output, plan, capMs, capUsd, unit, session }`, and optionally `stop(reason)`).
Without a provider the environment says where to look:

| Variable | What |
| --- | --- |
| `AXF_FIXER_WATCH_OUTPUT` | the headless session's `--output-format stream-json` log |
| `AXF_FIXER_WATCH_PLAN` | the fixer's own plan log (JSON lines, below); optional |
| `AXF_FIXER_WATCH_RUN`, `AXF_FIXER_WATCH_TITLE` | the run's id and title; the id defaults to one made from the session id |
| `AXF_FIXER_WATCH_CAP_MIN`, `AXF_FIXER_WATCH_CAP_USD` | the time cap in minutes and the spend cap in dollars; 0 = none |
| `AXF_FIXER_WATCH_UNIT`, `AXF_FIXER_WATCH_SESSION`, `AXF_FIXER_WATCH_STOP` | how the kill switch stops it: a systemd unit, a tmux session, or one fixed command |
| `AXF_FIXER_WATCH_MOUNT` | the disk the health strip measures (default `/`) |

With neither, the page says it is waiting for a run, and the systems check item "Fixer Watch" (capability
`axf.health@1`) warns with the steps to set a source up.

### What becomes what

From the output log: assistant text, tool calls and tool results are terminal output. A tool call is an action; it
hangs under a decision made from the text the fixer wrote just before it (or "Run the next step of the plan" when it
wrote nothing). A `TodoWrite` call is a plan with its steps. Each message's token usage is a cost event, priced from
`framework/schemas/model-pricing.json`. The closing `result` line ends the run.

The plan log is for a fixer that states its own tree. One JSON object per line, an event body without the envelope:

```json
{"kind":"plan","id":"p1","title":"Get the deploy green","detail":{"steps":["Read the log","Fix it"]}}
{"kind":"decision","id":"d1","parent":"p1","title":"Read the failing job first","summary":"The deploy is failing, so I am reading its log."}
{"kind":"action-start","id":"a1","parent":"d1","title":"Read the deploy log","detail":{"tool":"bash"}}
{"kind":"action-end","id":"a1","status":"failed","detail":{"exitCode":1},"summary":"The log says the script could not be started."}
```

`summary` is the fixer's own plain-English line for that step. Kinds: `plan`, `decision`, `action-start`,
`action-detail`, `action-end`, `say`, `run`, `cost`. Ids given here are kept, so actions read from the output log
nest under the decisions the plan log states.

Plain English comes from the fixer's own summary where it gave one, otherwise from a template per event kind
(`TEMPLATES` in `ingest.py`). Secrets are redacted (session@1 rules) before an event gets its `seq`.

## Routes

Mounted at `/api/plugins/fixer-watch/`. Every route is also a command (plugin-commands@1).

| Route | What |
| --- | --- |
| `GET runs` | every run, newest first, with totals; `current` is the one the page opens |
| `GET run/<id>/state` | the run folded into one fixer-run@1 document. `<id>` may be `current` |
| `GET run/<id>/stream` | server-sent events, one per fixer event (`event` = kind, `id` = seq). Resumes from `Last-Event-ID` or `?since=`; a first load gets one `snapshot`. `: ping` every 15 seconds. Closes after the run's `ended` event |
| `GET run/<id>/events?since=&limit=&kinds=` | events after a seq, oldest first, paged |
| `GET health` | one sample of the host now |
| `POST health/interval` | `{ seconds }`, 1 to 5: how often a sample goes into the stream |
| `POST kill` | `{ confirm: true, reason }`: stops the fixer, records the kill on the stream, raises the alert |
| `GET source` | which fixer is watched and whether its logs are there |

## Commands

REST `/api/control/fixer-watch/<command>`, MCP `fixer-watch_<command>`, CLI `axf fixer-watch <command>`:
`runs`, `state`, `events`, `health`, `health-interval`, `source`, `kill` (needs a confirm token and
`confirm: true` with a `reason`), and the page's own presses, run in the open console: `open`, `tab`, `expand`,
`collapse`, `expand-below`, `expand-all`, `collapse-all`, `select`, `details`, `show-in-terminal`, `copy`.

From a terminal: `node apps/console-web/plugins/fixer-watch/fixer-watch.mjs runs | state | tree | events | watch |
health | source | kill --reason "…" --confirm` (`AXF_CONSOLE_URL`, `AXF_TOKEN`).

## Settings

Settings → Plugins → Fixer Watch: the tab the page opens on, the layout, the terminal buffer size, how often health
is sampled (1, 2 or 5 seconds), and Install & uninstall.

Layouts (`fixer-watch.layout`; the UI Review choice set `fixer-watch-layout` in `choices.json`, one container asset
per option in `assets/container/`):

| Layout | What |
| --- | --- |
| `strips` (default) | timer, cost and health in a row above the tabs |
| `rail` | the strips stacked in a rail at the side; the tabs get the full height |
| `split` | the Plan tree stays in view on the left, Terminal and Plain English are tabs on the right |

On a phone all three stack the same way.

## Data

Namespace `plugins/fixer-watch` in the data store, one row per event (table `fixer_run_events`), no JSON data files:
`events/<run id>/<seq, 8 digits>.json`. Reads and writes go through `server/data_store.py`. The last row of each
batch also carries the tailer's `cursor` (where it is in both logs and what it has counted), so a restart writes
nothing twice.

## Notifications

| Type | When |
| --- | --- |
| `fixer-watch.kill` | the kill switch stopped the fixer, a cap ran out, or a kill could not stop it; high priority |
| `fixer-watch.run-failed` | a run ended as failed; high priority |

Raised into the console's alert hub, which asks capability `axf.notify@1` where they may go (alert source
`fixer-watch`, keys `fixer-watch:kill:<run>` and `fixer-watch:run-failed:<run>`).

## Tests

`python3 apps/console-web/plugins/fixer-watch/test.py`: the reducer port against the reference core (same event
script through both, documents compared), health parsing, ingest on a scripted output log and plan log (every stored
event passes the reference's strict validator), and every route including the stream's resume and the kill switch.

Lifecycle: `node install.mjs`, `node uninstall.mjs [--data] [--all] [--dry-run] [--json]`.
