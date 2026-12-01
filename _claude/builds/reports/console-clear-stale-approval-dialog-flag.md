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

## Fix plan (s2)

1. A pure helper `apps/console-web/plugins/follow-amber/web/approvalDialogState.ts`:
   `reconcileApprovalDialog(open, pending[])` returns whether the dialog stays open and which approval it shows.
   Closed when nothing is pending or the shown approval is no longer pending and none is left; moves to the next one
   when the shown approval is resolved and another waits; a failed read is `unknown`, never `open`. No React, no fetch.
2. Wire it into the pop-up: run it on every feed poll or push (`onFeed`) and when a decide call returns
   (`tapDecision`). A closed result calls `rt.closeDialog()` and clears `st.current` at once.
3. On mount and on refocus: read the feed fresh and drop a leftover `follow-amber.approval` dialog that nothing
   backs. Switching Follow Amber off closes the pop-up too.
4. Report dialog changes: the console posts its place when the open dialog changes, not only the screen, so
   `here.dialog` on the server follows the slot within one request.
5. API parity: the follow-amber state route and command gain a read-only `approvalDialog: {open, approvalId,
   pendingCount}`; the deep link `dialog:follow-amber.approval` opens only when one is pending. Approve and Deny stay
   `personOnly`.
6. Tests: `apps/console-web/plugins/follow-amber/test-approval-dialog.mts` for the helper (none pending → closed;
   shown one resolved, another pending → switches; shown one resolved, none left → closed; still pending → stays;
   failed read → unknown, not open).

No visible UI changes: the pop-up, its buttons and its styles stay as they are. It only closes sooner.
