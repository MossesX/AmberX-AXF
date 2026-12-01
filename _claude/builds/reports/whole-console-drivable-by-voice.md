# Whole console drivable by voice — report

Build `whole-console-drivable-by-voice` · branch `claude/whole-console-drivable-by-voice` · PR #1049 · Nov 30 2026.
Phases 1–4 on Opus, phase 5 (s17–s21) on Fable.

## Result

Anything on screen in the Dev Console can now be driven by what it says, not only by a registered address: find,
click, type, toggle, pick, scroll and open-menu on the page, banners, toolbars, dialogs, menus and toasts. The same
call goes through voice, MCP, the CLI and REST. A reach walker opens every screen of the built console and checks
that every element can be found by name. CI holds the result with a ratchet.

Reach, full walk of the built console (226 screens and tabs, 11,441 names checked):

| Finding | First walk | Now |
|---|---|---|
| Unreachable (the driver never finds it) | 0 | 0 |
| Unlabeled (nothing to say) | 492 | 2 |
| Outranked (its name lands on something else first) | 692 | 221 |
| Ambiguous (its name lands on several) | 939 | 278 |
| Screens that did not open (offline data in the mock) | 48 | 48–49 |

Note on the drop: part of the second-pass fall comes from the walker now counting every name an element has (text,
label, aria-label, title), as a person can say any of them. The aria-labels added in s18/s19 are what make those
alternative names unique.

What's left: radios inside labelled radio groups (Plugin Manager "how X loads", standards rule severities) are reached
with `pick "<option>" in "<group>"`, not by the option name alone. Status-style selects ("Row style", "Badge style")
repeat per status. The 49 screens that don't open are tabs whose content needs live server data, which the walker's
offline mock doesn't serve.

## Parts and how each is reached

| Part | Deep link / state | Actions | REST | MCP | CLI | Voice |
|---|---|---|---|---|---|---|
| UI driver (ui-driver@1) | `GET /driver/elements` (what's on screen, with state) | find, click, type, toggle, pick, scroll, open-menu | `POST /api/console-control/driver/{verb}`, `/ui` | `console_find`, `console_click`, `console_type`, `console_toggle`, `console_pick`, `console_scroll`, `console_menu`, `console_elements` | `axf console find\|click\|type\|toggle\|pick\|menu\|elements` | "press save", "type hello in search", "pick Opus in model", "turn dark mode on", "right-click builds", "what can I press here" |
| Open by name | any plugin or screen by display name or alias | open | `GET /resolve`, `POST /open-by-name` | `console_open` / `console_show` with a name | `axf console resolve "<name>"` | "open pipeline autofixer" |
| Reach check | last walk vs baseline | walk now | `GET` / `POST /api/console-control/reach` | `console_reach` (`walk: true` to walk now) | `axf console reach [--only …] [--write-baseline]` | "check console reach", "is everything reachable by voice" |
| Pipeline Autofixer screen | `view:pipeline-autofixer` | its plugin commands | `POST /do {verb: open, address}` | `console_show pipeline-autofixer` | `axf console do open view:pipeline-autofixer` | "open the pipeline autofixer" |

All four channels share one code path (`console_control_api`), so the guards are the same everywhere: approve / deny,
owner-only settings and secrets are never driven, destructive clicks need `confirm`, and every write is audited.

## Files

- Contract: `framework/spec/CONSOLE-CONTROL.md` → *The UI driver*. Engine `framework/core/engines/ui-driver.ts`, fixture
  `framework/spec/fixtures/ui-driver.json`. DOM half `framework/react/uiDriver.ts`. Kotlin twin deferred (`PORTING.md`).
- Walker `apps/console-web/scripts/reach-walk.mjs`. Ratchet `framework/cli/check-console-reach.mjs` + baseline
  `framework/spec/console-reach-baseline.json`.
- E2E `apps/console-web/scripts/autofixer-menu-shots.mjs`: Autofixer is in Builds, opens by name and by address.
- Doc `_claude/memory/docs/console-control.md`. Glossary terms `ui-driver`, `console-reach`.

## Tests (s21, run on this branch)

- `check-ui-driver.mts`: 565 checks, 76 cases ✓ · `check-ui-driver-dom.mts`: 39 passed ✓
- `server/tests/test_mcp_tool_list.py`: tools/list complete, every console-control tool listed (incl. `console_reach`) ✓
- `server/tests/test_console_control.py`: 14 passed ✓ · `console-control-parity.mjs`: 14 cases, 132 comparisons ✓
- `autofixer-menu-shots.mjs`: Autofixer in the Builds menu ✓, clicking it by name opens it ✓, open by address ✓
- `check-console-reach.mjs`: full walk, at or under the baseline ✓
- `check-theme`, `check-controls`, `check-toolbars`, `check-chrome-assets`, `check-console-control` ✓

CI (web job, after the theme swap) runs the reach ratchet and the Autofixer e2e on the freshly built console.

## Screenshots

UI Review → Screenshots, group "Whole console drivable by voice": "Pipeline Autofixer in the Builds menu" and
"Pipeline Autofixer opened by name through the UI driver". This session had no console token, so the shots were saved
to this checkout's UI Review data. CI's e2e makes the same pictures on every run.

## On landing

The console has to be installed or redeployed to pick up the driver and the reach routes (the nightly deploy does
this; or `axf console refresh --hard` after deploy). There are no new settings, keys or services.
