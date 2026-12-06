# No more approval taps: every console tool reachable through axHub, general door on veto

Build `no-more-approval-taps-every-console-tool` (B-0024, Pipeline 2.0), Dec 6 2026. Eight steps, one console PR
([#1124](https://github.com/MossesX/AmberX-AXF/pull/1124)) and two axHub PRs.

**Result:** the code is written and tested on both sides, and nothing changes for Brett until the two axHub PRs are
merged and the hub is redeployed. After that, send-to-build runs at once instead of asking for an approval, on the
direct tool and through `plugin_run`. Of the 1,431 plugin commands, 85 still ask for approval: the 84 that delete
and the 1 that is irreversible.

## Cause

Brett, voice, Dec 5 2026 10:14 PM ET: "Why do I have approvals? Aren't I supposed to have vetoes? I shouldn't even
have to approve anything."

- The console's MCP served 1,514 tools. axHub's connector (mcp-proxy) stopped reading a service's tool list at 500,
  so `describe_service` on `axf-console` answered `total: 500`.
- The direct, typed tools past position 500 did not exist for the hub. `plan_studio_2_build`, `plan_studio_2_add`
  and `gate_auto_lander_settings_set` answered "The service axf-console has no tool ...". On main they sit at
  positions 1,104, 1,090 and 828.
- The only route left to those commands was `plugin_run`, the run-any-plugin-command tool. It is marked destructive
  because it can run a delete, so the hub gave every call through it one blanket policy: confirm.
- Nothing reported the cut. The console and the hub disagreed on the tool count by about 1,000 and no check compared them.

## What changed in axHub

Both PRs are open and not merged; they land with this build.

| PR | Step | What it does |
| --- | --- | --- |
| [MossesX/axHub#50](https://github.com/MossesX/axHub/pull/50) | s1 | The connector follows `tools/list` `nextCursor` until it runs out and keeps every tool. A list that never ends (a repeated cursor, more than 20,000 tools or 2,000 pages) fails discovery out loud instead of trimming. `list_services` reports `toolCount`; `describe_service` pages its output (`offset`, `limit`, default 200) with a true `total`; `call` finds any tool by name. Test: a fake service with 650 tools, all listed, tool 620 described and called. |
| [MossesX/axHub#51](https://github.com/MossesX/axHub/pull/51) | s2 | A tool whose `_meta` carries `"axhub.policy": "by-command"` takes its policy from the command each call names. The hub asks the service `POST /api/command-policy/resolve {plugin, command, args}` and maps the answer (table below). The setting is `AXHUB_HOLD_WRITES`, default `vps,account-switch`. The resolved policy and its reason are recorded on the job and shown in the notice. |

## What changed in the console

| Step | Files | What it does |
| --- | --- | --- |
| s3 | `server/command_policy.py`, `server/command_policy_routes.py`, `framework/spec/fixtures/command-policy.json` | `classify(plugin, command, args)` answers `{effect, tags, why}` for every plugin command: what the command declares in plugin.json first, then the command registry, then its HTTP method. Routes `POST /api/command-policy/resolve` and `GET /api/command-policy`. Golden fixture with 30 cases. |
| s4 | `server/mcp_server.py`, the plugin-commands plugin, `framework/core/engines/plugin-commands.mjs` | The per-plugin `info`, `data` and `data_file` tools are no longer generated. `plugin_read` answers all three, and the 195 old names still answer through one unlisted alias path. `plugin_run` carries `_meta "axhub.policy": "by-command"`. `tools/list` answers in cursor pages of 500. |
| s5 | `plugins/systems-check/server/tool_reach.py`, `notify.json` | Health check "axHub lists every console tool": compares the tools the console serves with what axHub lists for `axf-console`, by count and by name, and checks the three sample tools every run. Red is one banner item and one phone alert per episode. Auto fix asks the hub to read the list again first. Route `GET /api/plugins/systems-check/tool-reach`. |
| s6 | `plugins/systems-check/web/` | "Tool reach" panel: served against listed, missing names, and a grid of every command with its effect, tags and policy. Not pushed when this report was written; see known gaps. |
| s7 | `framework/cli/command-policy.mjs` | `axf command-policy list / resolve / reach`. |
| s8 | the three test files below, this report | Tests and report. |

## Tool count

Measured by building the console's MCP server with every plugin in the checkout turned on (65 plugins), the same
way `test_mcp_tool_list.py` does. The live console can differ by the plugins that are switched off.

| | Before (main `fc7b23200`) | After (this build) |
| --- | --- | --- |
| Tools the console serves | 1,514 | 1,320 |
| The console's own tools | 82 | 82 |
| General plugin tools (`plugin_commands`, `plugin_read`, `plugin_run`) | 3 | 3 |
| Plugin command tools | 1,429 | 1,235 |
| of which `info` / `data` / `data_file` filler | 195 | 0 (195 unlisted aliases) |
| Tools axHub lists for `axf-console` | 500 | all of them, once axHub#50 is deployed |
| Position of `plan_studio_2_build` | 1,104 | 963 |
| Position of `plan_studio_2_add` | 1,090 | 949 |
| Position of `gate_auto_lander_settings_set` | 828 | 729 |

195 filler tools left the list and 1 tool was added (`systems_check_tool_reach`, the new route), so the list is 194
shorter. It is still 2.6 times the old 500 cut: dropping the filler alone would not have brought the three tools
back. Paging in axHub is the fix; the shorter list is cleanup.

## The policy table

What a call through `plugin_run` gets, by the command it runs. The console answers the effect and the tags; axHub
maps them.

| The command | Policy | What Brett sees | Commands today |
| --- | --- | --- | --- |
| Reads (GET, or declared `readOnly` / `navigate`) | allow | nothing, it runs | 711 |
| Writes (POST, PUT, PATCH) with no tag | at once | nothing, it runs | 585 |
| Writes tagged `vps` or `account-switch` | veto | a countdown he can stop | 50 |
| Deletes (DELETE, or declared / named destructive) | confirm | an approval | 84 |
| Irreversible (declared `irreversible` or `confirm`) | confirm | an approval | 1 |
| Unknown (no such plugin or command, no registry, nothing to read the effect from) | confirm | an approval | 0 |
| The resolve call fails, times out (3 s) or can't be read | confirm | an approval | n/a |

- Total 1,431 commands and reads. 115 carry the `vps` tag and 14 carry `account-switch`; the tag changes the policy
  of a write only. A tagged read still runs, a tagged delete still asks.
- With the hold setting on `all`, every write waits for the countdown: 711 allow, 0 at once, 635 veto, 85 confirm.
- `plan-studio-2/build`, `plan-studio-2/add` and `gate/auto-lander-settings-set` are plain writes: at once.

## Test results

Run on this branch with steps s3, s4 and s5 merged in, Dec 6 2026. Everything below passed.

New in this step:

| Test | Result | What it covers |
| --- | --- | --- |
| `apps/console-web/server/tests/test_command_policy.py` | 9 tests pass | The 30 fixture cases (effect, tags, why, policy under both hold settings), at least one case per effect, tag and policy, the policy table row by row, unknown = approval (no registry, no plugin, no command, no readable effect), both routes over a registry and plugin.json files built from the fixture, filters, 400s, and both routes behind auth. |
| `apps/console-web/server/tests/test_mcp_tool_list.py` | 7 tests pass (4 new) | On the real plugins: no `info` / `data` / `data_file` tool is generated or listed, each old name is an alias and answers what `plugin_read` answers, an alias is never a way to a command, `plugin_run` alone carries the by-command mark and it is in the tool as sent (`_meta`), the three real commands are listed and reached by following the cursor past the first 500, and none of the 1,431 commands is unknown. |
| `apps/console-web/plugins/systems-check/test_tool_reach.py` | 41 checks pass | Green when the counts match. Hub lists 500 of 620: red, the 120 names, the three sample tools "not callable". Through a real health monitor: the auto fix asks the hub to re-read first, then one alert (`system:tool-reach`), no second alert over three more runs, closed when the hub lists everything, a new alert on a new cut. A hub that can't be read is unknown, never red. A paged hub answer (the shape axHub#50 gives) is not a cut. The route and the notify.json type. |

Console checks:

| Check | Result |
| --- | --- |
| `node framework/cli/check-theme.mjs` | pass, 1,474 files |
| `node framework/cli/check-controls.mjs` | pass |
| `node framework/cli/check-console-control.mjs` | pass |
| `node framework/cli/check-toolbars.mjs` | pass, 599 files |
| `node framework/cli/plugin-lifecycle.mjs check systems-check` | clean (see the note below) |
| `node framework/cli/plugin-lifecycle.mjs check plugin-commands` | clean |
| `node framework/spec/check-plugin-commands.mjs` | pass, 64 checks, 65 plugins, 1,431 commands and reads |
| `python3 apps/console-web/server/command_policy.py` (fixture check) | ok |
| `server/tests/test_console_control.py` | pass, 14 tests |
| `server/tests/test_host_services.py` | pass, 6 tests |
| `server/tests/test_pipeline_status_summary.py` | pass, 10 tests |
| `plugins/plugin-commands/server/test_plugin_commands.py` | pass, 64 checks |
| `plugins/plugin-commands/test.mjs` | pass, 46 checks |
| `plugins/systems-check/test.py` | pass, 249 checks |
| `plugins/systems-check/toolbar.test.mjs` | pass |
| `plugins/build-orchestrator/server/test_pipeline_api.py` (MCP parity) | pass, 25 checks |
| `plugins/gate/test_auto_lander.py` (MCP parity) | pass, 70 checks |

Nothing this build changed was found broken, so this step fixed nothing outside its own files.

Note on the systems-check lifecycle check: in a build worktree it reports two "stale reference" lines, both in the
session's own untracked scratch files (`.axf-brief.md`, `.axf-focus.json`), which name files under the plugin's
folder. With those two files moved aside it is clean. Neither file is committed, so CI does not see them.

axHub, as its PRs report (not re-run here): #50 full suite 631 tests pass, #51 full suite 668 tests pass, Node 22.

## Known gaps

1. **Not live yet.** Both axHub PRs have to merge and the hub has to be redeployed. Until then the hub still cuts
   the list at 500 and `plugin_run` still asks. If the console half deploys first, the new health check goes red
   and sends one phone alert saying how many tools are missing; that alert is correct, and it closes by itself when
   the hub pages the list.
2. **An explicit `plugin_run: confirm` entry on the live hub wins.** axHub#51 treats the owner's own `veto` or
   `confirm` entry for a tool as a floor. If the live hub's policy for `axf-console` has one for `plugin_run`, calls
   keep asking until the entry is removed or set to `allow`. The same PR keeps the blanket policy for a service
   whose default is `confirm` with no preset. Nobody has checked the live hub's policy for either; it needs one
   look after deploy.
3. **The two new test files are not in CI.** `test_command_policy.py` and `test_tool_reach.py` are run by no
   workflow line: the workflow lists the server tests one by one, and the plugin glob only picks up `test.py`.
   `test_mcp_tool_list.py` is already listed, so its new tests do run. Two lines in `.github/workflows/android.yml`
   next to the existing server tests would cover the rest; this step was held to its own files.
4. **s6 was not in when this was written.** The "Tool reach" panel had no pushed branch, so no check here ran
   against it. check-theme, check-controls and check-console-control have to be run again on the lander branch once
   it is merged, and it is waiting on UI Review by its own step.
5. **The two halves were tested apart.** The console tests use a fake hub and the axHub tests use a fake service.
   The shapes were compared by reading both sides (the resolve request and answer, the paged `describe_service`
   answer) and they agree, but no test runs the real hub against the real console.
6. **`describe_service` still shows `plugin_run` as confirm.** The listing prints the tool's blanket policy, not the
   per-command one (stated in axHub#51). The call itself is decided per command.
7. **Tags come from names unless declared.** `vps` and `account-switch` are read from a command's plugin, id, route
   and action words when its plugin.json declares no `tags`. A VPS write with none of those words in its name runs
   at once until it declares the tag. 50 writes are held today; the list is in `GET /api/command-policy?policy=veto`
   and has not been reviewed command by command.
8. **One tool name is taken twice.** A plugin command generates a tool named `pipeline_status`, which the console's
   own tool already has. The console's own one stays and the SDK logs "Tool already exists". It was like this
   before the build.
9. **The tool-reach check looks up at most 1,200 names per run** (40 calls of 30). With axHub's default page of 200
   that covers a console of 1,400 tools; the console serves 1,320. Past that it reports nothing missing for the
   names it did not look up, rather than guess.
10. **No Android twin.** The plugin-commands engine is web and Node only; its Android twin was already deferred in
    `framework/spec/PORTING.md` and this build adds nothing to it.
