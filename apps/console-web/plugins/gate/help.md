# VPS Configuration

Builds → **VPS Configuration**. The rules a pull request must pass before it lands on main, the auto-lander that lands it,
and the history of every change to either. Contract: `framework/spec/GATE.md` (gate-rules@1).

## Rules
Each row is one rule: CI green, tests after regeneration, theme tokens, framework controls, toolbars, UI Review, no
code clash with main, and "only the lander merges". The switch turns a rule on or off. The chip is its severity:
**block** (the PR waits), **warn** (it lands and History says so), **info** (recorded only). The sliders button opens
the rule's settings under its row. **Reset to defaults** puts every rule back (it asks first). **Check a PR** answers
"can this PR land?" from what the lander knows, rule by rule, without changing anything.

**Only the lander merges** has its own switch on its row like every rule: off, the gate no longer refuses a direct
merge, until you switch it back on. One merge outside the lander, while the rule is on, is yours alone to order:
`POST /api/plugins/gate/direct-merge {pr, head, why}` from your own signed-in console merges that PR pinned to that head
and logs it in History. Sessions, agents, MCP, the CLI, voice and the VPS are refused; a draft, a fork or a head that
moved since the order is refused too. `GET /api/plugins/gate/direct-merge` lists every one.

## Auto-lander
**Merge queue** is the one switch: on, ready PRs go through the stacked merge queue and the one-at-a-time lander is
off; off (the default), the auto-lander lands each finished build one at a time: main merged in first, clashes fixed,
then landed. Flipping it takes effect at once and is written to History. The status card says whether the lander is
running, paused, idle or off, and which PR is landing. **Waiting** lists every PR in line with the rule that holds it
and why. **Land now** (or a row's **Land next**) puts a PR at the head of the line; it still passes every rule.
**Pause** stops anything new from starting (what is in flight finishes); **Resume** carries on in the current mode.

## History
Every rule change and lander action: who, when, what it was before and after, and why. Filter by kind.

## Without the screen
- CLI: `axf gate rules list`, `axf gate rules off ui-review`, `axf gate check 705`, `axf gate lander mode on`,
  `axf gate lander pause --why "…"`, `axf gate history --kind lander`.
- MCP: `gate_rules_list`, `gate_rules_toggle`, `gate_check_pr`, `lander_status`, `lander_land_now`, `lander_pause`, …
- REST: `/api/plugins/gate/rules`, `/check?pr=`, `/lander`, `/lander/mode`, `/history`, `/settings`.
- Voice: "open the gate", "turn off the UI Review rule", "can 705 land", "pause the lander", "land 705 now".

## Settings
Settings → Plugins → VPS Configuration: how often the open tab refreshes, how many History entries are kept, which tab it opens on, and **Run CI on main after a merge**.

**Run CI on main after a merge** is off by default: a build is tested once, on its branch with the latest main pulled in, and lands one at a time, so main does not run CI a second time. Switch it on and every merge runs the checks of the parts it touched again on main. The switch is a VPS setting (`.axf-console/ci-scope.json`), never committed to main; saving copies it to the repo variable `AXF_CI_RUN_ON_MAIN`, which the CI workflow reads, and History logs it. If GitHub refuses the copy, nothing changes and the systems check says which permission to grant. Also `axf gate settings set runOnMainAfterMerge on|off`, MCP `gate_settings_set`, voice `gate.setting:runOnMainAfterMerge:on`.
