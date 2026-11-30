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
