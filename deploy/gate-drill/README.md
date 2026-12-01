# The gate drill (gate-drill@1)

Every night the VPS proves that each gate of the pipeline still catches what it is there to catch. The thing a gate
must stop is planted in a sandbox, the real gate code is run against it, and the gate is reported **caught** or
**missed**. A gate that lets the planted thing through is a miss. So is one that also stops the good control beside
it, and one whose drill breaks.

It replaces the hand-made `/root/gate-drill.mjs` (which read the live expected-state file). The install script
removes that file and keeps a copy beside the reports.

## Sandbox only

A drill never touches the live builds store, tmux, GitHub or Claude.

- Every gate runs in its own child process with its own fresh temp folder. The builds store, the build-ID records,
  the watchdog's state, the worker accounts and even `TMPDIR` are named into that folder through env.
- The child refuses to start unless the store it would write is inside the sandbox and is a local file
  (`assertSandbox`).
- The watchdog gates run a real pass (not a dry run) over a faked host: what it "sees" comes from a file and its
  kills are written to a file.
- The lander gate uses a scratch git repo and a fake GitHub. The credits gate uses fake accounts and a simulated
  "credit balance is too low".

## The gates

| Gate | What is planted | Caught when |
|---|---|---|
| `split-no-id` | a build whose ID nobody made | it is parked as Rejected; the build with a real ID passes |
| `split-bad-id` | a build with a bad ID | it is parked as Rejected (bad format); the good ID passes |
| `second-active` | a second build going for the active place, three ways | all three are refused; one build is active |
| `stopped-relaunch` | a stopped build sent back to Pending, three ways | it is held where it was; nothing picks it up; the line moves on |
| `rogue-session` | tmux sessions that belong to no open build | exactly those are stopped |
| `stray-claude` | a `claude -p` outside every session | exactly that one is stopped |
| `store-unreadable` | a builds store that does not answer | nothing is stopped and the pass says so |
| `ci-red-fix-pr` | a build whose one CI run is red | no merge, no re-run, a fix PR goes out; the green build lands |
| `credits-switch` | an account that runs out of credit | the job moves on the same model; with nobody left it waits |

The list is open: `AXF_GATE_DRILL_EXTRA` names module files that export more `gates`.

## Reach it

| | Last report | Gates | Run now |
|---|---|---|---|
| CLI | `node deploy/gate-drill/drill.mjs last` | `… list` | `… run [--gate <id>]` |
| REST (the orchestrator plugin's API) | `GET gate-drill` | `GET gate-drill/gates` | `POST gate-drill/run {gate?}` |
| MCP (plugin commands) | `gate-drill-last` | `gate-drill-gates` | `gate-drill-run` |
| Voice (AmberX) | "did the gate drill pass" | "which gates does the drill test" | "run the gate drill" |

From the console's container a run is a request; the host starts it within a minute
(`axf-gate-drill-request.path`). On the host it runs at once and answers with the report.

## The service

- `axf-gate-drill.timer`: every night at 08:30 UTC. `deploy/gate-drill/install.sh` installs it (the console deploy
  calls it). The expected-state watchdog lists the timer as expected and flags it when missing.
- Reports: `/projects/amberx-axf/_data/gate-drill/last.json` and `runs.jsonl` (`AXF_GATE_DRILL_DIR`).
- Phone alert: **only on a miss**, one per run, through the console's alert hub. It is the notification type
  `gate-drill.miss` in the build orchestrator's `notify.json`, so the Notifications panel controls it.

## Tests

`node --test deploy/gate-drill/drill.test.mjs` · the orchestrator plugin's `server/test_gate_drill.py` (the routes)
