# Console: clear stale approval dialog flag (`console-clear-stale-approval-dialog-flag`, Fable)

Pipeline 2.0, two steps. s1 (this report, the THREADS row, the check runs) on
`claude/console-clear-stale-approval-dialog-flag--s1`; s2 (the fix and its tests) on
`claude/console-clear-stale-approval-dialog-flag--s2`. The lander merges both into one PR.

## What was reported

The console said the dialog `follow-amber.approval` was open while axHub had no pending approval. The flag went away
only when the screen changed.

## Findings: where the flag lives

There is one real record and two copies of it.

| Layer | Where | What it holds |
|---|---|---|
| The dialog slot (the record) | `apps/console-web/src/axf/core/runtime.ts`: `state.dialog`, `openDialog` (line 2463), `closeDialog` (line 2468) | `{id, props, scope}` of the one open dialog, or `null`. Nothing else in the runtime clears it: `navigate` leaves it alone. |
| Live console-control state | `apps/console-web/src/control/executor.ts` `controlState` (line 67) | `dialog: s.dialog.id`, read from the slot each time a `console-control@1` command is answered. |
| Reported place (`here`) | `apps/console-web/plugins/console-commands/web/index.tsx` `hereOf` (line 178), kept by the server in `_clients[id]["here"]` (`server/__init__.py`, `hello` / `seen` / `ack`) | `here.dialog`, a copy the browser posts. `console_where`, `GET /api/console/where`, `axf console where`, the open consoles list and the screenshot state answer from this copy without asking the browser (`runConsoleCommand`, `console.nav` get). |

### Where `follow-amber.approval` is set

All in `apps/console-web/plugins/follow-amber/web/index.tsx`, each a `rt.openDialog('follow-amber.approval', {id})`:

1. `onFeed` (line 110): a new approval arrived in the feed, or Amber named one (`approval` frame).
2. `onFeed` (line 112): the approvals banner's own review / veto dialog is open and the queue has something.
3. `takeOver` (line 125): the banner's review / veto dialog opened while following. Runs on every runtime change and
   once a second.
4. The settings panel button "N waiting: show them" (line 379).
5. The action `follow-amber.approvals` (line 396), and from outside: `console_dialog follow-amber.approval`,
   `console_show dialog:follow-amber.approval`, the deep link `dialog:follow-amber.approval`.

### Where it is cleared

Only by a tap or a command:

- Approve / Deny that axHub accepted (`ApprovalDialog.tap`, line 284; the fallback, line 337).
- Later, or Close on the "Nothing waiting" pane (lines 315, 270, 353).
- The dialog shell (scrim, Escape), `console_dialog close`, `console_back`.

## Cause

Two faults, one on each layer. Either one alone produces the report.

1. **The pop-up never closes by itself.** `onFeed` opens the dialog but has no branch that closes it. When the last
   approval leaves the feed without a tap in this console (approved or denied on axHub or the phone, a held call's
   countdown ran out and it ran, it expired, it was shelved), the dialog stays open and draws "Nothing waiting".
   The slot still says `follow-amber.approval`, so every read of the console's state reports the dialog as open with
   no approval behind it. The same happens when Follow Amber is switched off with the pop-up open (the feed watcher
   stops, the queue freezes), and after a page load that restores the dialog with an empty queue. `st.current` (the
   approval the pop-up shows) is cleared only after a successful tap, so it can also name an approval that is gone.
2. **The reported copy is refreshed on a screen change, not on a dialog change.** In console-commands' client the
   runtime subscription posts `seen {here}` only when `view` changed (`offState`, lines 379 to 382). Closing a dialog
   posts nothing. The server's `here.dialog` therefore keeps the old id until the next screen change, focus event or
   15 s beat (`CONSOLE_HEARTBEAT_MS`), and longer in a throttled background tab or the folded console app overlay,
   where timers stall. That is why the flag was seen to clear "only on screen change".

Nothing on the server is wrong: follow-amber's server never tracks the dialog, and console-commands stores what the
browser says.

## The fix (s2, commit `a1abcd690`)

| Part | Where | What it does |
|---|---|---|
| The rule | `apps/console-web/plugins/follow-amber/web/approvalDialogState.ts` | `reconcileApprovalDialog(open, pending[])`, pure (no React, no fetch, no imports). Nothing pending → closed. The shown approval is gone and another waits → moves to it. A failed pending read → `unknown`, which is never reported as open. |
| The pop-up | `follow-amber/web/index.tsx` (`syncDialog`, `onFeed`, `onFeedFailed`, `tapDecision`, `watchDialog`, `verifyDialog`) | The rule runs after every pending read (poll or push), when a decide call returns (accepted or refused), and when the pop-up opens or closes. A pop-up with nothing behind it closes at once with a toast and clears the shown approval. On load, on refocus and when the pop-up is opened from outside, it is checked against a fresh pending read first. |
| Console-control dialog registry hook | `apps/console-web/src/control/dialogBacking.ts`, `executor.ts` `controlState` | A dialog can register a backing. Console-control state lists a backed dialog only while its backing says live data is behind it, and adds `dialogDetail` (`approvalId`, `pendingCount`). Dialogs without a backing are reported as before. Follow Amber registers the backing for `follow-amber.approval`. |
| Plugin state | `follow-amber/server/__init__.py`, `plugin.json` | Read-only `approvalDialog {open, approvalId, pendingCount, status}` on `GET state`, the `state` command and the `follow-amber@1` service. Each console reports its own pop-up (`POST approval-dialog`, owner only, no command); an open report counts for 45 s and any report for 90 s, so a closed tab never leaves it listed as open. The server still never reads the hub and never decides. |

Fault 1 (the pop-up never closed by itself) is fixed at the source, and the console-control state no longer trusts the
dialog slot alone for this dialog.

### Not in this build

Fault 2 is narrowed, not removed. The Console commands client (`console-commands/web/index.tsx`, `hereOf` and the
`offState` subscription) was outside both steps' files, so it is unchanged: `here.dialog` is still the raw dialog slot,
and it is still posted on a screen change, focus, an ack or the 15 s beat, not when a dialog closes. Because the
pop-up now closes as soon as nothing backs it, `console_where` can lag the close by up to one beat (15 s, longer in a
throttled background tab), for this and every other dialog. `console_control_state` and the plugin's `approvalDialog`
do not lag. A two-line follow-up closes it: post `seen {here}` when `state.dialog?.id` changes, and build `here.dialog`
through `reportedDialog`.

## Before and after

| Case | Before | After |
|---|---|---|
| The last approval is decided on axHub or the phone, runs when its countdown ends, or expires while the pop-up is open | The pop-up stays, shows "Nothing waiting"; the console reports `follow-amber.approval` open until Brett closes it | The pop-up closes on the next pending read (3 s while open) with a toast; state reports no dialog |
| The shown approval is resolved, another waits | The pop-up falls through to another item, `current` still names the old one | The pop-up moves to the next pending approval and reports its id |
| Approve / Deny tapped, axHub refuses (already decided, ran, expired) | The pop-up stays on the dead call | A fresh read follows every decide call; the pop-up moves on or closes |
| The pop-up is opened from outside (`console_dialog`, `console_show dialog:follow-amber.approval`, the deep link) with nothing pending | Opens and stays on "Nothing waiting" | Checked against a fresh read; closes at once when nothing is pending |
| Page load or tab refocus with a pop-up left open | Left as it was | Checked against a fresh read and dropped when nothing backs it |
| The pending read fails (hub unreachable, signed out) | Reported open | Marked `unknown`, never reported as open; the pop-up stays on screen as it is |
| `console_control_state` (or `console_control {verb: "state"}`) while the pop-up shows a live approval | `dialog: "follow-amber.approval"` | The same, plus `dialogDetail {open, approvalId, pendingCount, status}` |

No visible UI change: no new element, style, token or text on the pop-up. It closes sooner, and one existing-style
toast says why. No UI Review submission is needed.

## Tests

Run on the fix commit `a1abcd690` (a throwaway worktree of the s2 branch), Dec 1 2026. The same list was run on main
first as the baseline.

| Check | Main (before) | With the fix |
|---|---|---|
| `python3 apps/console-web/plugins/follow-amber/test.py` | pass, 60 checks | pass, 71 checks (the `approvalDialog` field, the report route, expiry, an open report with nothing pending stored as closed) |
| `npx tsx apps/console-web/plugins/follow-amber/test-approval-dialog.mts` (new; `test.mts` runs it) | none | pass, 10 checks: none pending → closed; shown one resolved, another pending → switches; shown one resolved, none left → closed; still pending → stays; failed read → unknown, not open |
| `follow-amber/web/check.mts` (the other half of `test.mts`) | pass, 14 checks | pass, 14 checks |
| Console typecheck (`tsc --noEmit` in `apps/console-web`) | pass | pass |
| `node framework/cli/check-console-control.mjs` | pass | pass (rawButtons 343, under the baseline) |
| `node framework/cli/check-theme.mjs` | pass | pass (1373 files) |
| `node framework/cli/check-controls.mjs` | pass | pass |
| `node framework/cli/plugin-lifecycle.mjs check follow-amber` | clean | clean |
| `node framework/spec/check-json-data-writes.mjs` | pass | pass (209 direct writes, none new) |

Two notes on the runs. `check-json-data-writes.mjs` lives in `framework/spec/`, not `framework/cli/` as the step brief
said. The VPS has Node 20, which has no `--experimental-strip-types`, so `test.mts` itself could not start here; its
two halves were run directly with `tsx`, the way `test.mts` spawns them. CI (Node 22) runs `test.mts` as written.

Not tested in a browser: there is no Playwright run in this build. The rule, the server field and the types are
covered; the wiring in `index.tsx` is covered by the typecheck only.

## How each part is reached

| Part | REST | MCP | CLI | Voice | Deep link |
|---|---|---|---|---|---|
| The approval pop-up's state (`approvalDialog`: open, approval id, pending count) | `GET /api/plugins/follow-amber/state`, `GET /api/control/follow-amber/state` | `follow_amber_state`, `console_follow` | `axf follow-amber state` | the `state` command through plugin-commands@1 | none (a read) |
| The console's open dialog, with `dialogDetail` | `GET /api/console-control/state` | `console_control_state` | `axf console state` | the console-control `state` verb (AmberX voice) | none (a read) |
| Open the pop-up (opens only while an approval is pending) | `POST /api/console/dialog {id: "follow-amber.approval"}`, `POST /api/plugins/follow-amber/approval` | `console_dialog`, `console_show`, `follow_amber_approval` | `axf console dialog follow-amber.approval`, `axf follow-amber approval` | the action `follow-amber.approvals` (Show waiting approvals) | `dialog:follow-amber.approval` |
| Close the pop-up | `POST /api/console/dialog {action: "close"}` | `console_dialog` close, `console_back` | `axf console dialog close` | the console `close` command (AmberX voice) | none |
| Approve / Deny | none | none | none | none | none: `personOnly`, Brett's own tap in the pop-up |
| A console's own pop-up report (`POST approval-dialog`) | the console's client only, owner session | none (skipped in plugin-commands) | none | none | none |

## For the PR

- No visual UI change, so no UI Review submission.
- The lander opens the one PR from s1 + s2; this step opened none (build rule).
- Follow-up worth queuing: the Console commands client posts its place on a dialog change (see "Not in this build").
