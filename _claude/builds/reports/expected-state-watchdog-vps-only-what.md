# Expected-state watchdog on the VPS: only what Brett approved may run

Build `expected-state-watchdog-vps-only-what` · PR #1035 · spec `framework/spec/EXPECTED-STATE.md`.

## s4: the VPS watchdog page

Console → Builds → **VPS watchdog** (`view:expected-state`). Live: re-reads every 15 s and on every builds event, no
Refresh button.

- **Allowed vs running**: the expected-state list beside what the last check saw (sessions with their launcher, active
  builds, `claude -p`), each marked allowed / protected / grace / would be stopped / stopped / parked. The pass now keeps
  that snapshot (`seen`, `seenOf()` in `watchdog-core.mjs`), since the console's container cannot see the host's tmux.
- **Stopped**: every stop, park and store jump, why, what launched it, its fix build; Undo (unarchive) on a parked build.
- **Launchers & fixes**: every block, hits and refused launches, the Fable fix build it opened; Lift block.
- **Checks**, **List changes** (word for word, who and when), **Settings** (on/off, dry run, interval, grace, phone FYI).
- The watchdog's phone FYIs now open this page (`expected-state.open:stopped` / `:blocks`).

How it is reached without the UI: deep link `view:expected-state[/tab:expected-state.tabs=<tab>]`; console actions /
voice `expected-state.open|status|set|restore|clear`; console-control `panel:expected-state`,
`setting:expected-state.watchdog.<key>`; REST `/api/plugins/build-orchestrator/expected-state/watchdog…`; MCP plugin
commands `expected-state-watchdog*`; CLI `node deploy/expected-state/watchdog.mjs status|log|settings|restore|blocks|clear`.

Checks: tsc, check-theme, check-controls, check-toolbars, check-chrome-assets, check-console-control, control
inventory, plugin pages / settings, watchdog tests (32 pass). Screenshots (desktop + phone, 4 tabs, fixture data):
UI Review → Screenshots, group "Expected-state watchdog on the VPS: only what Brett approved may run"
(`apps/console-web/scripts/expected-state-shots.mjs`).

## s5: phone alerts, never quits, server watch

- **Guard** (`guard.mjs`, every 2 min): re-enables a failed watchdog unit, starts a late pass, tells the phone once when
  the watchdog is down and once when it is back. Its first dry run on the VPS caught a real fault: the path unit had
  failed on systemd's start limit (a burst of git ref changes). Fixed in the unit (`StartLimitIntervalSec=0`).
- **Server watch**: disk over 85 % → Docker build cache, finished build folders older than 3 days, old backups; load
  over cores × 2 → stops only leftovers of builds not on the list; console not answering twice → restarted. Each told
  once when it starts and once when it is back to normal. Settings `serverWatch`, `cleanup`, `diskPct`, `loadFactor`.
- **Every kill, park, block and fix session** is in the per-pass FYI; its title now names the blocks and fix sessions.
- **No alert lost**: alerts the console does not take wait in an outbox and go out, marked "held since", when it is back.
- **Word for word**: every update to the expected state is a history line with who, when, source and the request as sent.
- Reach it: CLI `guard.mjs status|log|run --dry-run`; REST `…/expected-state/guard`, `…/guard/log`; MCP / voice plugin
  commands `expected-state-guard`, `expected-state-guard-log`; the page's summary chips, Checks → Server and guard, Settings.
- Tests: `guard.test.mjs` (8), watchdog suites (40 total pass), server API test (27 checks).

## s6: old stale watch removed, installed, first real check

- **Removed for good**: the build watchdog's `stale` watch (`watchdog/stale.mjs`, `stale-core.mjs`, its store test and
  CI line, its `stale.*` settings). Its `fail` / `ladder` actions put old landing builds back to work. The next pass of
  the build watchdog deletes its settings and memory files (`RETIRED_WATCHES`). Builds standing active are the
  expected-state watchdog's now: parked when not on the list, never revived.
- **Installed on the VPS** (`install.sh --dir /opt/axf`): `axf-expected-state-watchdog.timer`, `.path` and
  `axf-expected-state-guard.timer` all active and enabled. The path unit had failed on systemd's start limit; reset and
  fixed in the unit. Until this PR is on `/opt/axf` the units find no watchdog and exit cleanly; the path unit starts the
  first real pass when the merge is pulled.
- **Expected state**: the file on the VPS is the seed (Pipeline Autofixer only) plus this build while it runs.
- **One real check** (dry run, live host): 2 `axf-*` sessions, 2 `claude -p`, 1086 builds (matches the file), and
  **37 builds in an active status that are not on the list** (queued, split, landing, building, running-ci). Enforcing
  now would park all 37, so dry run stays on until the dispatcher and the lander write the list before they start
  something. Brett: that is the list of what has been running without approval.
- **Phone alert, what broke**: the first real FYI showed the watchdog's alerts had never reached the console. It refused
  them (nested `meta` → 422, then a `expected-state.open:…` link → 400) and `curl -s` reported success. Fixed: flat meta,
  `view:expected-state` links, the sender checks the HTTP status, a refused alert is never held in the outbox, and tests
  pin both console rules. The corrected FYI was accepted (HTTP 2xx, in the bell). AmberX pushes info-level alerts only
  for notify types marked `push: true`, and those types ship in this PR (the console reads them from `/opt/axf`), so the
  first phone push is the first FYI after the merge reaches `/opt/axf`. The last Phone Connect delivery on the console
  was `offline` (the paired phone itself).
- **FYI noise**: one FYI per thing, not per pass (a session still unlisted on the next pass is logged, not re-sent).
