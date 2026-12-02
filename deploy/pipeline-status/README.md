# The pipeline status (pipeline-snapshot@1)

One snapshot of the whole pipeline, made on the VPS and read by every surface.

| Part | What it holds |
|---|---|
| `stages` | Pending, Queue, Getting ready, Building, Built, Landing, Landed, Installed on VPS. Every build is a chip on its stage: status, age, priority, model, account, PR, steps done, and flags (active, held, stopped, failed, stuck, emergency, hand, fix) with the tone that says it. A failed build stays on the stage it failed at. |
| `slots` | One lane per agent slot: the build and step working in it, its model and account, when it started. Free slots too. |
| `active` | The one build that holds the active place (and `breach` when a second one does). |
| `gates` | Build ID gate, one active build, stopped stays stopped, main hold, model triage, CI gate, fix PR, merge: each with its state (`ok`, `holding`, `unknown`) and its last trip. |
| `attention` | What is held, stopped, failed or stuck, each with how long. |
| `services` | The lander, the watchdogs, the orchestrator tick, the overnight check-in, the gate drill and every other axf timer or cron job on the host: state (`running`, `on`, `off`, `failed`, `missing`, `unknown`), last run and result, next run, where its settings are (CLI, screen address, REST) and the tail of its log. A timer or cron job nobody listed shows up by itself. Read with systemctl, journalctl, the cron files and the log files; nothing is started or stopped. |
| `generatedAt` | When the snapshot was made. A reader calls it stale after three minutes. |
| `missing` | The parts that could not be read. The rest is still answered. |

"Installed on VPS" means the build's merge commit is in the checkout the VPS runs. A landed build stays on the map
for 72 hours; older ones are only counted. Waiting in Pending or in the Queue is never "stuck".

## Reach it

- CLI: `node deploy/pipeline-status/status.mjs` (plain lines), `--json`, `write`, `last`, `services` (the services section alone).
- REST: `GET /api/pipeline/status` → `{ ok, snapshot, fresh, ageSec, source }`. `source` says where it came from:
  `live` (the VPS host), `host-file` (the VPS's last write, read by the console's container; a stale one is still
  answered with `fresh: false`), `console` (the VPS has written none yet).

### One endpoint, four ways in

| | The snapshot | The activity feed | The services | One build |
|---|---|---|---|---|
| REST | `GET /api/pipeline/status` | `GET /api/pipeline/events?since=` | `GET /api/pipeline/service[/<id>]` | `GET /api/pipeline/build/<id>` |
| MCP | `pipeline_status` | `pipeline_events` | `pipeline_service` | `pipeline_build` |
| CLI | `axf pipeline status` | `axf pipeline events [--since c]` | `axf pipeline service [<id>]` | `axf pipeline build <id>` |
| Voice (AmberX) | "how is the pipeline" | "what happened in the pipeline" | "is the lander running" | "what happened to <build>" |

One build in detail is its status history, steps, notes, session, PR link and the tail of its session log: what
the Pipeline screen's detail drawer shows.

The MCP tools and the voice phrases are plugin commands of the build orchestrator (`pipeline-snapshot`,
`pipeline-events`, `pipeline-service`); their routes call the very reader the REST routes call. The CLI asks the
console for the REST routes (`--local` on the VPS reads the same snapshot without it).

## The activity feed (pipeline-events@1)

`GET /api/pipeline/events` (CLI: `status.mjs events`) answers what happened, oldest first, from three sources:

- the **builds journal**: every write to a build (a status change, a step ticked, a note, a hold or release, a new
  build), with who and when;
- the **lander log**: each line of a tick that did something (idle "nothing to land" ticks are left out);
- the **watchdog log**: one event per thing a pass of the VPS watchdog found (a finding that is still there on the
  next pass is not said again).

Each event is `{ id, at, source, service, build, kind, text, by }`. The answer carries an opaque `cursor`: hand it
back as `?since=` and only what happened since comes back. No cursor = the newest `limit` (100; at most 500).
`?build=`, `?service=` and `?source=` narrow it. `sources` says, per source, `ok` or why it could not be read here;
the others are still answered. The host keeps a copy of the lander log's tail in the hub data folder so a console in
a container can read it.

## The service

`axf-pipeline-status.timer` writes the snapshot every minute into the hub data folder
(`/projects/amberx-axf/_data/pipeline-status/snapshot.json`). `deploy/pipeline-status/install.sh` installs it (the
console deploy calls it) and the expected-state watchdog lists the timer as expected. It is read-only on the pipeline.

## Tests

`node --test deploy/pipeline-status/status.test.mjs` · `node --test deploy/pipeline-status/services.test.mjs` · `node --test deploy/pipeline-status/events.test.mjs` · `python apps/console-web/server/test_pipeline_status.py`
