# Phone Connect (console plugin)

The console side of the Phone Connect companion app (`apps/phone-connect`). Contract: `framework/spec/PHONE-CONNECT.md`
(phone-connect@1); reference engine `framework/core/phone-connect.mjs`; inventory `_claude/memory/docs/phone-connect.md`.

What it does: issues pairing codes, keeps the paired phones (device records with a hashed device token), queues commands
for them (`open_url`, `notify`, `approval`, `recorder.start|stop|status`, `voice`), takes the phone's ack and result, and
provides capability `axf.phone@1` so other plugins reach the phone without naming this one.

Also (build phone-connect-popups, Nov 21 2026):
- **Re-pair state.** A device token the console refuses is recorded (`link.json`) and answered with
  `detail.reason: "pair"`; `status.link.state` is then `disconnected`, the settings tab shows a Re-pair button, one
  banner alert is raised and the systems check turns red. The phone stops retrying on that answer.
- **`POST open-url` (MCP `phone_open_url`).** An https amberxai.com page in Chrome or the default browser, in front;
  the answer's `how` is `direct`, or `notification` when Android blocked the start and one tap opens it.
- **Approvals on the phone** (`server/approvals.py`). A watcher in the console server reads what waits on axHub through
  approvals-relay@1 `pending()` every 5 s while a phone is online, and pushes each new approval or veto countdown once.
  It works with no console open. Needs the relay's owner sign-in (`AXF_HUB_RELAY_USER` / `AXF_HUB_RELAY_PASSWORD`);
  `status.approvals` says what the last pass did.
- **The axHub sign-in is set in settings** (Dec 20 2026). Without it the watcher sees nothing (`no_credential`). Brett
  types an axHub admin account in Settings → Plugins → Phone Connect → Features → axHub sign-in; `POST settings
  {hubSignIn: {user, password}}` takes it only from his own signed-in browser (personOnly, never the console token),
  tries it against axHub, and keeps it in the console's credential store (`secrets.env`, 0600, loaded into the
  environment). A sign-in axHub refuses is not saved; the password is never returned, logged or put in plugin data.
  `status.hubSignIn` / `GET settings` say `{set, user, source}`; `{hubSignIn: {clear: true}}` removes it.
- **Approvals and vetoes pop in the overlay** (Dec 20 2026). Each one also opens the console's pop-up page in the
  phone's overlay: Approve / Deny, and for a veto its live countdown with Deny (Approve now and Shelve when the hub
  offers them). The tap is decided by axHub through the console's deciding seams in his own browser (the approvals
  relay), then recorded on the pop-up (`POST popups/{id}/answer {button, relay}`, personOnly); a tap the hub did not
  take leaves it open with why and an Open on axHub button. An approval decided elsewhere closes its pop-up.
- **Follow Amber on the phone.** `axf.phone@1` `follow(address)`; the `follow` feature switch, on by default.
- **`GET presence` (MCP `phone_status`).** Paired, online, last check-in, and whether the link needs a re-pair.

Also (build phone-popups, Dec 19 2026): **pop-ups** (popup@1, `server/popups.py`). Any feature asks Brett something on
the phone with its own title, message, details and buttons (1–6, each a label and a framework Button tone), a `default`
and `timeoutSeconds`, and gets his tap back: capability `axf.popup@1` (`ask(spec, on_answer=…)`, `get`, `wait`,
`cancel`, `list`), REST `POST popups` / `GET popups[/{id}?wait=]` / `POST popups/{id}/cancel`, MCP
`phone_connect_popup` / `phone_connect_popup_get`. Presets: `step-cap` (Kill it / Keep going), `loop-stopped`, `confirm`.
- Approvals and vetoes are pop-ups too: the watcher raises each through the library, the phone gets the same
  approval.show as before and Brett's tap still goes through the relay; the pop-up records it.
- A custom pop-up reaches the phone as a high-priority notification (`phone-connect.popup`) that opens it in the
  console (`phone.popup:<id>`, `web/Popup.tsx`); the tap there is the answer (personOnly). Deferred gap: a native
  `popup.show` wire command in the Phone Connect app (Android on hold); `deliver()` is the one place it plugs in.
- No answer by `expiresAt` = the default, answered by `timeout` (no default = `expired`); the watcher thread sweeps.
- Every raise, answer, timeout and cancel is a log line (who, when, what). Feature switch `popup`.

Also (Dec 20 2026): **the old console app is folded into Phone Connect; one overlay only.** Phone Connect's bubble and
its drop-down menu (overlay-menu@1) are the phone's one overlay, and its interface is the one that stays. The separate
AXF Console app (`apps/console-droid`: the WebView shell with its own floating toolbar, overlay@1 and the
console-overlay@1 hand-off) is retired.
- **Archived first, for a later harvest:** tag `archive/console-droid-2026-12-20` holds the app as it last stood
  (`git show archive/console-droid-2026-12-20:apps/console-droid/OVERLAY.md`). Nothing was harvested yet: its approvals
  bar, safe-area handling and four-slot console split are there to take from.
- **Console pages open from Phone Connect itself:** `open-url`, Follow Amber and the console wake bring the page up in
  the browser, in front (`how: direct`, or `notification` when Android blocks the start). `where: overlay` still means
  "the console page, in front"; it no longer needs a second app.
- **The old wire words stay readable:** a phone that still has the old app installed may answer
  `how: console-overlay` or `how: console-app` until that app is uninstalled; the console reads both as opened. No new
  code may depend on them.
- **Approvals on the phone** are Phone Connect's own prompt (above); the old app's approvals bar is not a second one.

Rules:
- A pairing code is claimed only with Brett's own hub sign-in (personOnly). A session may issue a code, never claim one.
- A pop-up is answered only by Brett's own tap; a session may raise one, never answer it.
- An approval prompt on the phone is decided only by Brett's tap there; the decision goes through the approvals-banner
  relay with his hub session. No REST route, MCP tool, CLI command or voice phrase approves, denies or shelves.
- `recorder.start` is confirm-policy and needs Android's own capture consent on the phone.

Data: `.axf-console/plugins/phone-connect` → data-store@1 namespace `phone` (`devices/`, `pairings/`, `commands/`,
`popups/`, `settings.json`, `link.json`, `approvals.json`, `log.jsonl`).

How each feature is reached (UI · REST · MCP · CLI · voice) is listed in `_claude/builds/reports/rebuild-fresh-main-phone-connect-small.md`.
