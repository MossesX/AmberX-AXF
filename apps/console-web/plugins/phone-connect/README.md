# Phone Connect (console plugin)

The console side of the Phone Connect companion app (`apps/phone-connect`). Contract: `framework/spec/PHONE-CONNECT.md`
(phone-connect@1); reference engine `framework/core/phone-connect.mjs`; inventory `_claude/memory/docs/phone-connect.md`.

**Phone Connect 2.0 (Dec 22 2026).** The same Phone Connect: everything below, the same link (phone-connect@1), the
same phone app (0.4.0, no new install) and the same interface. It does not wait for the AmberX shell or Dev Console
2.0; it runs against what is live today, approvals included (`status.approvals`: `watching: true`).
- **Its version is in one place:** `plugin.json` `version`, which `status.version` reads.
- **It picks up the shell and its apps as they land.** The only place it could bring to the front was this console.
  Now a site says where it lives through the capability, when its server part loads:
  `plugin_services.get("axf.phone@1").register_site("<id>", "https://<host>", title="…", by="<who>")`, and
  `unregister_site("<id>")` when it is switched off. `status.sites` lists them (the console first, always);
  `follow(address, site="<id>")` opens that screen there. Rules: an https origin on one of the own sites
  (`ownSites` in `framework/schemas/phone-connect.json`), nothing after the host; the id `console` is never taken; a
  site nobody registered answers not available and sends nothing. The list is built in memory at start (like the
  health registry), so nothing is stored and nothing of a removed plugin is left. Opening a page on any own site
  (`open-url`) already worked and still does, and what Brett says on the phone still runs through the console's
  commands, where the shell's and every app's commands are registered.
- Nothing registered = exactly what it did before.

**It signs in through axHub (Dec 22 2026, `server/axhub_auth.py`, phone-signin@1).** A phone that asks for it when it
pairs (`device.signIn: "axhub"` in the claim) gets no device key and none is made: its record has `token: null` and
`auth: {kind: "axhub", user, since}`. On every call of the link it shows its axHub sign-in instead,
`Authorization: Bearer axs_<deviceId>.<axhub_session>`, and the console asks axHub who that is
(`GET <hub>/auth/api/session`): signed in, an admin, and the account that paired the phone, or the call is refused.
- **Nothing is kept on the phone, and nothing of the sign-in is kept here.** No key, hash or session is written;
  axHub's answer stands for a minute in memory. Signing out on axHub ends the link within that minute, an open
  socket or long poll included. The claim and every hello carry the policy (`signIn`: where to sign in, `keeps: []`,
  settings come from hello) and `sites`, every site the phone is connected to (the console, the shell, its apps).
- **A refused sign-in is not a refused key:** `denied` with `detail.reason: "signin"` and `signInUrl` (the phone shows
  Sign in, not Re-pair); axHub unreachable = `unavailable`, retryable, nothing ends.
- **Setting `signIn`** (`POST settings {signIn: "either" | "axhub"}`, Features → How a phone signs in): `either`
  (default) also takes the device key of an app that has not moved yet; `axhub` refuses every device key and hands
  out no new one. `status.signIn` says the mode and how the phone in use signs in; `status.storage` says where the
  records are (axHub's database once the `phone` data is cut over in the data store).
- **Still open:** the phone app (0.4.1) pairs with a device key until an app build sends the sign-in; and the
  console's own axHub owner sign-in for the approvals watcher (below) is still kept in the console's credential store.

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

How an approval reaches the phone today (traced Dec 20 2026, for the approvals-in-the-overlay build):
- **Console banner (works).** axHub holds the call (e.g. `axhub.pass_grant`); the console page reads the feed from
  Brett's own browser session (lib-approvals, every 5 s) and the approvals banner (`approvals-banner/web/index.tsx`,
  `popup.ts`, `veto.tsx`) pops it with Approve / Deny / Shelve; the tap goes through the approvals
  banner's own `decide` route. The Approvals screen (`axhub-approvals`) lists the same feed. Follow Amber
  only navigates (`to_phone` → `axf.phone@1 follow`); it never carries an approval. `approvals-banner/web/overlay.ts`
  is the retired AmberX app's floating bar, not Phone Connect's overlay.
- **Phone Connect overlay (wired, idle live).** The only path into the overlay is the server watcher
  (`server/approvals.py` `tick`): approvals-relay@1 `pending(owner)` → `popups.from_feed` → `popups.raise_popup` →
  `deliver` (the `approval` command plus `_pop`: `open_url` of the pop-up page `where: overlay`), and the overlay
  menu's notifications list (`overlay_menu._notes`, from `popups.popups()`, `decides: hub`). On the live console
  `status.approvals` is `{watching: false, code: no_credential}` and `status.hubSignIn.set` is false: the relay has no
  owner sign-in, so `pending()` sees nothing and every approval lands only in the console banner.
- **The hook.** An approval enters the overlay only through `raise_popup(from_feed(item))` inside `approvals.tick`;
  its one gate is the relay's read (`approvals-banner/server` `pending` → `owner_pending`, needing
  `AXF_HUB_RELAY_USER` / `AXF_HUB_RELAY_PASSWORD`, set by Brett in Features → axHub sign-in). Feeding the overlay
  needs either that sign-in or a second feed into the same hook (e.g. the browser's already-read feed handed to
  `axf.popup@1` through a capability, never by naming this folder); everything after the hook (dedupe in
  `approvals.json`, re-push, close when decided elsewhere, the relay-only decision) is already in place.
- **Now (Dec 20 2026): the browser feeds it.** Every feed read of Brett's console browser is handed to the approvals
  banner's server (`POST seen`, his admin browser on the console's own pages only); approvals-relay@1 `pending()`
  answers with that read (`via: "browser"`, fresh 15 s) when the console has no owner sign-in. Such an approval pops
  in the overlay only (its page decides through his signed-in browser) and sits in the notifications row; the native
  approval prompt is left out, since its tap needs the owner sign-in. With the sign-in set, nothing changes.

Recorders (Dec 22 2026, app 0.4.1; `server/recorders.py`, `server/call_recorder_helper.py`, `test_recorders.py`):
the call recorder, the video recorder ("Background video") and the audio recorder ("Background audio") could not be
started from the console at all, and two of them never showed as running on the phone. Causes, all in the app
(`apps/phone-connect`): it never reported the capability `overlay-menu@1`, so the link refused every `overlay.*`
command ("install the current app") before it reached the phone; the video and audio recorders reported `recording` /
`idle` / `stopped`, which the menu and the console drop; they read settings under keys the console never writes; the
camera permission was never asked for; call record and background video shared one notification id; and Record call's
default mode (`both-sides`) needs a call-capture helper the app did not have. App 0.4.1 fixes each and adds the helper
(`CallCaptureHelper`, an accessibility service named "Phone Connect call capture": while it is on Android keeps the
microphone open during a call; it asks for no window content and no gestures; only Brett can switch it on, in Android
settings → Accessibility → Installed apps). The console side only reads:

- `GET recorders` (MCP `phone-connect_recorders`, action `phone.recorders`, voice "are the recorders ready"): each
  recorder's state, whether it is ready, and each blocker as `{code, message, fix}` (`unpaired`, `app-old`, `offline`,
  `helper-off`, `helper-unknown`, `busy`, or the contract's reason word the recorder reported).
- `GET recorders/helper` (voice "is the call helper on"): the helper on or off, needed or not, the steps.
- Starting and stopping stays `POST overlay-menu/command` (confirm policy on a start), the phone's own menu and the
  voice phrases; `phone.recorders:<call|video|audio>:<start|stop>` is the same call from Ctrl+K.

What is still Android's: the raw call stream is reserved for system apps, so how clearly the other person comes through
the helper depends on the phone's firmware (the menu flags `far-side-dropped` when the recording goes silent, and the
speaker brings it back); a camera or microphone recording starts only from a tap on the phone unless the app is on
screen (`needs-phone-tap`); background audio needs Android's "record or cast" yes on every start.

Releases (Dec 20 2026, app 0.4.0: the bubble's web panel, pop-ups as a floating card, the overlay settings and feature map):
- **One version, three places, bumped together:** `versionName` in `apps/phone-connect/app/build.gradle.kts`, `APP_VERSION`
  in the app's `link/PhoneLink.kt` (what the phone says in its hello) and `APP_VERSION` in `server/service.py` (what the
  console expects). `test.py` fails when they differ.
- **Build and publish:** nothing is built by hand. The merge to main runs `android.yml`: it builds the APK signed with
  the stable key (the run number is the `versionCode`, so it installs over the last one), bundles it in `app-apks`, and
  the console files it in the app catalog (app-catalog@1). Brett installs from the console's Apps page → Phone Connect →
  Download (`https://console.amberxai.com/?axf-open=view:axhub-apps`, `app_url()`); nothing points at the hub's old
  `/apps` page any more, and a stale link to it sent to the phone opens the console's page (`console_link`). CI keeps
  publishing the catalog and the APKs where it always did.
- **The install link goes to the phone by itself:** on a hello from a paired phone whose app is older, once the catalog
  holds this version or newer, the console sends one notification ("Phone Connect 0.4.0 is ready: tap to install") whose
  tap opens the console's Apps page (`offer_update`; once per version, held for a phone that is away; notification type
  `phone-connect.direct`). Before the download is there nothing is sent.
- **The console shows it:** Settings → Plugins → Phone Connect → Phones: each phone's chip says `app 0.4.0 · up to date`
  or `app 0.3.0 · update to 0.4.0`, with a note and a **Send install link** button (the `open-url` route: REST
  `POST open-url`, MCP `phone_open_url`). `GET status` carries `app` = `{version, published,
  ready, url, where}`, each device `appLatest` / `appOutdated`, `GET presence` `appOutdated` / `appLatest`. The systems
  check (health@1 `phone-connect`) turns amber for an older app and says where to get the new one.

Rules:
- A pairing code is claimed only with Brett's own hub sign-in (personOnly). A session may issue a code, never claim one.
- A pop-up is answered only by Brett's own tap; a session may raise one, never answer it.
- An approval prompt on the phone is decided only by Brett's tap there; the decision goes through the approvals-banner
  relay with his hub session. No REST route, MCP tool, CLI command or voice phrase approves, denies or shelves.
- `recorder.start` is confirm-policy and needs Android's own capture consent on the phone.

Data: `.axf-console/plugins/phone-connect` → data-store@1 namespace `phone` (`devices/`, `pairings/`, `commands/`,
`popups/`, `settings.json`, `link.json`, `approvals.json`, `log.jsonl`).

How each feature is reached (UI · REST · MCP · CLI · voice) is listed in `_claude/builds/reports/rebuild-fresh-main-phone-connect-small.md`.
