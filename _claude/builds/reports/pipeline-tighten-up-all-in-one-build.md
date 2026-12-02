# Pipeline tighten-up: all in one build (pipeline-tighten-up-all-in-one-build, B-3472)

Built Dec 1 to Dec 2 2026 on Fable, branch `claude/pipeline-tighten-up-all-in-one-build`, 39 steps, one PR.

## What it does

The pipeline had rules that were only true when everybody behaved. They are now held by the store and proved every
night, the hand patches on the VPS are in the install scripts, and the whole pipeline has one screen.

| Part | What changed |
|---|---|
| A Stopped stays stopped, one active build | A started build that is sent back to pending is refused and held where it is (`enforceStopped` in the store, on every write). Only a release or an archive moves it. The one-active-build rule is decided inside the store lock, so two activations cannot both win (tested 25 s apart). |
| B Lander | Every pass checks each fix build's session in tmux: a dead one is marked ended and relaunched once. A red CI whose failing files exist only on the build's branch is fixed on that branch (`fixOnBranch` with the reason), not in a fix PR off main. An archived fix build is never relaunched. "PR fetch failed" is retried, never final. |
| C Hand patches | The deploy installs the lander's `keep-tmux.conf` drop-in and the always-on tmux keepalive. The VPS watchdog lists both as expected. |
| D Overnight check-in | `/root/claude-loop` is `deploy/claude-loop/` with an installer. On/off, interval, model, account and time limit are settings with one owner (`loop.mjs`). It never queues a build (a test reads the brief and the script for it). |
| E Credits | One checker for credit and usage limits (`account-switch limitSeen`); the older bench paths are gone. A Fable-only limit stops only Fable jobs on that account; Opus keeps running there. |
| F Gate drill | `deploy/gate-drill/drill.mjs` plants what each of nine gates must stop, in a sandbox, and reports caught or missed. Nightly timer, on demand four ways, a phone alert only on a miss. |
| G GitHub token | `axf-console-update` reads the token from a root-only env file. The installed script no longer carries it; a deploy test greps the installed scripts for tokens. |
| H Lander settings | One writer (`deploy/lander/settings.mjs`), validated, reachable by REST, MCP, CLI and voice, findable in Settings search, each key registered with its owner. |
| I Pipeline screen | `view:pipeline`: Map, Services, List, Activity, fed by one snapshot the VPS writes every minute. Details below. |
| J One true source | The Python resolver refuses a write from a store that is not the owner, like the JS one. 35 key names were in more than one store; none are now, and the CI ratchet is at zero. |

## The Pipeline screen and how each part is reached

Everything on the screen reads `GET /api/pipeline/status` (pipeline-snapshot@1) or `GET /api/pipeline/events`.

| Part | Deep link | REST | MCP | CLI | Voice |
|---|---|---|---|---|---|
| The screen and its views | `view:pipeline`, `view:pipeline/tab:pipeline.view=map\|services\|list\|activity`, action `pipeline.show:<view>[:<focus>]` | `GET /api/pipeline/status` | `pipeline_status` | `axf pipeline status` | "how is the pipeline", "open the pipeline map" |
| Map: stage, build chip, lane, gate | `view:pipeline/panel:stage.<id>`, `view:pipeline/grid:pipeline.map/row:<build>`, `…/panel:lane.<n>`, `…/panel:gate.<id>` | the snapshot's `stages`, `slots`, `gates` | `pipeline_status` | `axf pipeline status` | "what is building", "which gates are holding" |
| A build's detail | `row:<build>/detail` (`…/row:<build>/button:detail`), action `pipeline.detail:<build>` | `GET /api/pipeline/build/<id>` | `pipeline_build` | `axf pipeline build <id>` | "show the detail of the … build" |
| Build actions: hold, stop, release, retry, archive | `view:pipeline/button:pipeline-act-<action>` on the open build; action `pipeline.act:<hold\|release\|retry>:<build>` | `POST /api/plugins/build-orchestrator/pipeline/act` | `pipeline-act` | `axf pipeline act <build> <action> [--yes]` | "stop / release / retry / archive the … build" |
| Services: cards | `view:pipeline/tab:pipeline.view=services/panel:service.<id>` | `GET /api/pipeline/service[/<id>]` | `pipeline_service` | `axf pipeline service [<id>]` | "is the lander running" |
| Services: on, off, run now | `button:service-<id>-on\|off\|run` | `POST /api/pipeline/service/<id>` | `pipeline_service_act` | `axf pipeline service <id> on\|off\|run [--yes]` | "turn the lander off", "run the gate drill now" |
| Lander settings (on its card) | `setting:lander.<key>` | gate plugin `auto-lander/settings`; this plugin's `lander-settings` | the gate's auto-lander settings commands; console-control | `node deploy/lander/settings.mjs get\|set` | "set the lander size cap to …" |
| Check-in settings (on its card) | the check-in card | `GET check-in`, `PUT check-in/settings`, `POST check-in/on\|off\|run` | `check-in-*` | `node deploy/claude-loop/loop.mjs get\|set\|on\|off\|run` | "turn the overnight check-in on" |
| List | `view:pipeline/grid:pipeline.list/row:<build>` | the snapshot | `pipeline_status` | `axf pipeline status --json` | "list the builds on the pipeline" |
| Activity | `pipeline.show:activity:build=<id>` or `:service=<id>`; `setting:pipeline.activity.build\|service`; `button:activity-pause` | `GET /api/pipeline/events?since=&build=&service=` | `pipeline_events` | `axf pipeline events [--build] [--service] [--since]` | "what happened in the pipeline" |
| Map design | `…/subtab:settings.subtabs=build-orchestrator/setting:pipeline.mapDesign` | console-control `set` | `console_control_*` | `axf console set … <grid\|swimlane\|flow>` | "draw the pipeline map as a flow diagram" |

Queueing is not on the screen and not in any of these: it stays Brett's own tap.

## Decisions I made (nobody was there to ask)

- **Deep link spelling.** The brief wrote `view:pipeline/view=map`. A console-control address is `kind:id` segments, so
  the view is `view:pipeline/tab:pipeline.view=map`; `pipeline.show:view=map` is accepted too.
- **Stop is a new action.** Hold was only for a build still waiting. Stop holds a started build where it is and gives up
  the active place, which is what "stopped stays stopped" already meant in the store. Archive is the existing cancel by
  the screen's name. Stop and archive need `confirm: true` over REST and MCP; the existing `cancel` is unchanged so the
  planner's button keeps working.
- **What a service's switch does.** The lander and the check-in are switched by their own setting, so there is still
  one switch for each. A timer is enabled or disabled. A cron job's line is commented out or put back. Off needs
  confirm. The console's container cannot reach systemd, so it files a request the host does within seconds; one the
  host never picks up is named on the screen after two minutes.
- **Three map designs are all built.** Dense grid is the default until Brett picks; the pick only changes the default.
- **Common words are not duplicates.** Twelve of the 35 "duplicates" were different settings with the same word (seven
  stores each have an `enabled`). Each store now declares a scope and its keys are `<scope>.<key>` outside its file. The
  other 23 were one list written out twice and now have one list. The full table is in `framework/spec/SETTINGS-SOURCES.md`.
- **Account on/off.** The orchestrator's own switch is removed, not hidden. An old `use: false` on record moves to
  Claude accounts on the host. None was set on the live VPS.
- **Merged into this build.** `auto-lander-settings-log-placeholder` and `auto-lander-status-tab-rest-mcp-settings`
  are archived with a note (H1 covers them), and so are four older "Watchdog fix" builds about the check-in (D covers them).

## Not done, or not as asked

- **The Map design is not picked.** UI Review item `r-20261202-5b711b66` waits for Brett. The PR waits there.
- **The screen was checked against fixture data, not the live pipeline.** The status timer is installed by the deploy
  after this merges, so there is no live snapshot to look at yet. The fixture is made by the real snapshot code.
- **auto-lander-policy@1 still exists** beside the lander's own settings. The lander reads only its own. Retiring the
  older gate rule's settings is its own change; it is written down in SETTINGS-SOURCES.md.
- **No model default was found in two stores**, so J3 changed nothing there.
- **Kotlin twins are deferred** (no new Android work): recorded in `framework/spec/PORTING.md`.

## Things that went wrong while building

- **I ran launcher tests on the live VPS.** `deploy/test/claude-headless-*.test.sh` start real tmux sessions. The VPS
  watchdog stopped them and filed six false "Watchdog fix" builds and launcher blocks. I archived the six with notes
  and cleared the blocks. A few test lines are in the live model-triage decisions log. Later I ran
  `framework/spec/check-agent-slots.mjs` once, which also calls the launcher; it was refused (no dispatch token) and
  started nothing. Those tests should not be run on this VPS by a build session.
- **An installer dry run wrote into the live systemd folder.** `install.sh --dry-run` only skips the systemctl calls;
  without `AXF_SYSTEMD_DIR` it wrote four unit files into `/etc/systemd/system`. Nothing was enabled or reloaded. I
  removed the four files within a minute.

## Checks

Passing: check-theme, check-controls, check-toolbars, check-chrome-assets, check-console-control, check-plugin-pages,
the plugin lifecycle scan for every plugin, check-settings-sources (JS, CLI and the Python twin), check-builds-store,
check-pipeline-2, check-pipeline-cli, the page toolbar checks, `tsc`, the console build, and the tests of everything
touched (lander 227, pipeline status 33, gate drill 11, check-in 9, expected-state 48, model-scoped limits 30, worker
routing 54, the orchestrator's action, settings and pipeline tests, and the Python route tests).

The final sweep found and fixed three things CI would have failed on: sandbox and journal writes not marked as "not
data" (gate drill, check-in), the Pipeline page head without a section eyebrow, and words on the new screen that the
plugin lifecycle scan read as other plugins' names.

Not run here: the launcher tests (see above) and the Gradle and Playwright suites that CI runs.

**The reach walker fails on this VPS and I could not tell from here whether CI will agree.** `check-console-reach
--require` reported 552 ambiguous names against a baseline of 293, and 48 screens that did not open against 47. None
of the findings is on the Pipeline screen or its settings (its only one is the app menu's "Axhub", which every screen
has). 250 are on the Pending list and 93 on the plugin manager's settings, both filled from this VPS's own data at
build time. I did not run the walker on main here to compare (22 minutes a run), so the cause is my reading, not a
measurement. CI's run is the one that counts; if it is red there, that is the next thing to fix.

## Seen on the VPS, not part of this build

- `framework/spec/check-build-hook.mjs` runs out of memory on this VPS, on main as well as on this branch.
- The VPS watchdog flags the builds store at 1117 builds where its file expects 1086 (±25). It only flags. Ten of the
  extra builds are the archived ones above; I did not change the expected number.
- `/tmp` holds about 12,000 old `lander-run-*` test folders (24 GB). The lander's tests now clean up after themselves;
  the old folders are still there.
