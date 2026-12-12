# Passes dialog <!-- axf-plugin:passes-dialog -->

Hand build `passes-dialog` (Opus, Dec 12 2026), branch `claude/passes-dialog-2`.

Brett (voice, Dec 12 2026 06:22-06:23 UTC): "So is the VPS control screen gone? with the rules and shit. Do we need to
put a pass screen in the UI?" … "Alright, then just make a little dialogue for it. Open it by the context menu or
something. And maybe a hook somewhere on the screen. with an icon and a toolbar or something? Is there a toolbar in
there?"

## What was built

A new console plugin, **Passes** (folder `apps/console-web/plugins/passes-dialog/`, id
`ai.amberx.axf.console.passes-dialog`). It opens as a dialog (`"opens": "dialog"`) with two tabs and its own toolbar.

**Approval rules.** axHub's match-pattern rules per service (policy-table@1, axHub decision 121): which tools (a name
or a pattern with `*`), the decision (allow / veto / confirm / deny), how long a veto holds. Each rule can be added,
edited, moved up or down, turned on or off, and removed. Remove asks first, inside the dialog (never the browser's
`confirm()`, which the phone's WebView can't draw). Every edit is a draft. **Save on axHub** goes from the browser to
axHub on Brett's own hub session, only from a real click (`ownClick`); the server, MCP, the CLI and voice can read and
stage, never save. A rule turned off stays in the draft and is left out of the save, because axHub has no on/off
switch per rule. A draft that only holds off rules follows edits made on axHub itself.

**Passes.** Two lists:
- Console veto passes (control-pass@1) through the `control@1` capability (Token control provides it). The plugin
  never names another plugin's folder.
- axHub timed passes through the console's hub-pages relay, which only takes Brett's browser.

Each pass shows what it covers, who started it, when, and time left (live countdown). You can grant a pass (either
kind) or end one (asks first). There is a link to axHub's Go pass page; axHub still owns the Go pass itself.

**Toolbar.** Refresh, Grant pass, Add rule, Go pass on axHub. It is the page-scoped toolbar asset
`assets/toolbar/passes-dialog.json` (page-toolbar@1), drawn by `PageToolbar`, so it is a Toolbars plugin toolbar:
`role="toolbar"` with a settings id, tap-to-confirm on touch, and every button reachable by REST, MCP, CLI and voice.

**Right-click inside the dialog.** On a rule: Edit, Turn on/off, Move up/down (only where it can move), Remove….
On a pass: End this pass…. Empty space opens nothing. The dialog takes the menu over (`data-fx-ctx-ignore`), so
app-wide items never show here. Long-press does the same on the phone.

## Ways to open it

| Where | What |
|---|---|
| Banner | A shield button with a count of passes on now (action-button + counter widgets, the same pattern as the alerts bell). The console hides its toolbar by default and its app-wide buttons (alerts bell, badges) sit on the banner, so the banner is the place. It moves with the banner's Move. Settings → Plugins → Passes has show / hide and side. On a phone the banner puts it in its overflow (⋯). |
| Right-click | **Passes…** on the page background (context-menu target `default`) and on the banner (`banner`). It is not added to any other plugin's menu. |
| App menu | Plugins → Passes…, Console → Passes and approval rules… |
| Commands | `passes.open` (console-control@1 `function:passes.open`). The wake listener turns its label into the phrase "open passes". `passes.show:<rules|passes>` opens a given tab. |

Every action is a console-control@1 function:
- `passes.status`, `passes.refresh`
- `passes.rules.add | edit | move | on | off | remove | discard | status`
- `passes.rules.new`, `passes.rules.editor`, `passes.ask` (the dialog's own forms and questions)
- `passes.veto.grant | revoke`, `passes.veto.new`, `passes.hub.revoke`, `passes.go-pass`

Server routes go through plugin-commands@1, so they are also on REST, MCP and the CLI: `rules`, `rules-stage`,
`veto-passes`, `veto-grant`, `veto-revoke`.

## Who may do what

- **Saving approval rules** is not a command at all. It needs a real click in Brett's signed-in browser, sent straight
  to axHub (`PUT /auth/api/policy`, credentials included, no token). The server's `canSave` is true only for his
  session (control@1 `owner()`).
- **A console veto pass started from the dialog** goes out on Brett's session and starts at once. The same action from
  a remote command (`passes.veto.grant`) goes with the console token, so the runner files a request that waits for
  him.
- **Starting an axHub pass** is `personOnly`: only his tap. A session can never start one.
- **Ending a pass** is a plain command. It only takes power away.
- **Approve / deny** of waiting pass requests is not in this dialog. They stay in the approvals pop-up.

## Data

The approval-rules draft is the plugin's only data: `rules-draft.json` in its data folder, written through data-store@1
(`framework/core/data-files.mjs`), so it rides axf-data like other plugin folders. No new direct JSON write
(`check-json-data-writes` green). Passes are not stored here: they belong to the control@1 runner and to axHub.

## Tests

- `test.mjs` (31): the rules core (add, edit, move, toggle, remove, discard keeps off rules, saved, rebase on an
  axHub edit, pattern matching); the rules CLI against a fake axHub (read with the hub token, stage add / edit / move /
  off / on / remove, the CLI refuses to save, the browser's save PUT on the session cookie, axHub gets only the on
  rules, the draft after the save, a save without the session refused); the row menus.
- `test.py` (25 + the two Node checks): manifest and rule checks (no other plugin's folder, personOnly hub grant, no
  save action, toolbar role and id, no `confirm()`); server routes with a fake control@1 (veto passes read; grant with
  the token = 202 request, with Brett's session = started; revoke; `canSave` only for his session; stage hands one op to
  the CLI and refuses `save`; 503 with a reason without the runner).
- `hook-check.mjs` (7): both widgets valid; on the banner, right side by default; the side setting moves them;
  hidden takes them off; the shield opens `passes.open`; the count adds console + axHub passes; switching the plugin off
  removes the hook.
- CI step added to `.github/workflows/android.yml` (`python3 apps/console-web/plugins/passes-dialog/test.py`).

These checks were also run locally and pass (with CI's `AXF_DATA_DIR=off AXF_BUILD_PROFILE=main-framework`):
plugins.mjs --check, plugin-commands check, plugin-instances, plugin-lifecycle check, check-theme, check-controls,
check-toolbars, check-page-toolbars, check-console-control, check-plugin-pages, check-plugin-settings,
check-json-data-writes, check-chrome-assets, check-settings-iface, check-token-registry, help-coverage --check,
menu-reach, check-plugin-catalog, and console `tsc --noEmit`.

## Screenshots

Taken from the built console with the API mocked (sample rules and passes):

| | |
|---|---|
| ![rules, desktop](passes-dialog/shots/desktop-rules.png) | ![rule menu](passes-dialog/shots/desktop-rule-menu.png) |
| ![passes, desktop](passes-dialog/shots/desktop-passes.png) | ![banner](passes-dialog/shots/desktop-banner.png) |
| ![rules, phone](passes-dialog/shots/phone-rules.png) | ![grant, phone](passes-dialog/shots/phone-grant.png) |

UI Review stopped being a gate on Nov 13 2026, so these went to UI Review → Screenshots (not the approval queue).

## Known gaps

- "Open passes" said to the console-control voice route (not the wake listener) resolves by name to the plugin, and
  that opens its settings tab (Settings → Plugins → Passes). That tab has an **Open Passes** button. The wake
  listener's phrase "open passes" runs `passes.open` and opens the dialog directly.
- Chip tones are flat in the current theme (a known framework issue: `fx-chip` tones are dead), so decision chips
  differ by text only.
- The Kotlin twin is not written (Android is on hold). The plugin is web-only.

## After merge (Dec 12 2026)

- PR #1176 merged (774b3d9) after CI went green twice (once more after merging main). /opt/axf reset to main. The
  auto-updater skipped the rebuild because the manual reset had already moved HEAD; its rerun marker forced one run.
- Live server: `GET /api/plugins/passes-dialog/rules` reads axHub with no error (5 services, 6 rules; `canSave` false
  for the console token). `GET …/veto-passes` reads 5 scopes. axHub passes come through the hub-pages relay only for
  Brett's browser; the console token gets 403 there (by design).
- Found live: the console lazy-loads plugin web parts, and this plugin paints the banner without being in
  `KNOWN_BANNERS` (`apps/console-web/src/lazyEngine.ts`). So on a fresh load its shield, right-click item and
  `passes.open` showed up only once the idle loader got to it. The follow-up PR `claude/passes-dialog-banner-load`
  adds it, so it loads first like the alerts bell. `scripts/lazy-loader-check.mts` catches this but is not in CI.
