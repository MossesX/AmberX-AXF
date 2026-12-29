# The floating overlay and approvals bar (`overlay@1`)

Console app part 2 (build `console-app-part-2-native-floating`, first written on branch
`claude/console-app-part-2-native-floating-2`), on the shell contract from part 1
(`apps/console-droid`, package `ai.amberx.consoleapp`, `window.axfNativeHost` wrapped by the console as
`window.axfNative`, `native.*` console actions, `ShellRules`, `Perms`, `Insets`).

Brett, Nov 13 2026: "make the console an Android app, just a wrapper for the web app, keep it floating on top" and
"split the console wrapper so it runs on four slots at the same time". The toolbar floats over every app
(draw-over-apps), expands to the full-screen console with the toolbar docked top-left, keeps the app in front, and pops
an approval bar with a link to the approvals page when an approval waits. Native code only where Android requires it:
the window over other apps, the permission, the foreground service. What the bar says, what counts as waiting and
every setting are the web console's.

Code: `OverlayContract.java` (the names, pure Java, JUnit `OverlayContractTest`), `OverlayRules.java` (the pure
rules, `OverlayRulesTest`), `OverlayService.java` (the Android side), the overlay methods of `NativeBridge.java`,
`ApprovalFeedRules.java` / `ApprovalFeed.java` (the shell's own reading of axHub's list, `ApprovalFeedRulesTest`).
Console side: `apps/console-web/src/native/nativeRules.mjs` and `axfNative.ts` (part 1), whose lists are the twins
of the ones here.

## States

| State | What shows |
| --- | --- |
| `toolbar` | A small bar at the side of the screen: its button (**Desktop** or **Console**, whichever the app opens: README → Opens) and the approvals badge. Drag it anywhere; it settles on the nearer edge and remembers the height. A long press on the button picks what the app opens. |
| `approvals` | The toolbar with the approval bar opened out of it: what waits ("Run deploy — 2 more"), an "Open approvals" link, a dismiss button. |
| `expanded` | The full-screen console (the app's one WebView) in the overlay window, in front of whatever app was showing, the toolbar docked top-left inside the safe area. |

## What waits is axHub's live list

Nov 23 2026 (Brett: two held calls, nothing popped, then a badge that stayed at 2). The toolbar used to show whatever
the console page last told it, and the page reads axHub only while it is on screen. So with another app in front
nothing arrived, and once the WebView showed another page the last count stayed.

The shell now reads the list itself (`ApprovalFeed`: `GET /auth/admin/approvals.json` on the hub with the WebView's
hub session, read-only, redirects refused, reply capped) and the badge, the label and the bar are derived from that
list on every reading; no count is kept apart from it.

- **When it reads**: every 2 s while something waits, every 4 s otherwise, every 30 s with the screen off
  (`ApprovalFeedRules.pollMs`), and at once when the overlay folds or expands, the app comes to the front, the screen
  comes on or the phone unlocks, the page reports a change, or a countdown ends (`ApprovalFeed.syncNow`).
- **A new item pops its card** (`OverlayRules.cardFor` / `afterFeed`): over another app the overlay expands by itself
  without a tap on the toolbar (`OverlayRules.cardOpens`): with the desktop chosen onto axHub's approvals page; with
  the old console onto its own approval card for that call (Approve / Deny, the countdown; event `approvals.open`
  with the call's `id`). With the app in front the toolbar opens its bar (and the old console shows its card). An item already shown or dismissed does not pop again; the `expand` setting still decides what may pop.
- **The badge clears** the moment the list no longer has the item: approved, denied, expired or run after its veto,
  wherever that happened. An overlay that expanded by itself folds back 3 s after the last item goes
  (`foldsWhenClear`); one Brett opened himself stays.
- **Without the hub** (signed out, unreachable) the last list stays, minus held commands whose countdown ended 5 s ago
  (`OverlayRules.unexpired`); nothing new pops. The page's `overlayItems` / `overlayApprovals` are shown only until the
  hub has answered the shell, and are otherwise a reason to read the list now.
- **Sound**: the overlay makes none. The push for a held call is axHub's own; the card and the badge are silent.

## Verbs

`expand`, `collapse`, `toggle`, `approvals` (open axHub's approvals page, `OverlayContract.APPROVALS_URL`, in the
expanded overlay), `dismiss` (hide the bar until a new approval arrives; the expanded console stays).
`OverlayRules.verb(state, verb)` is the transition table. With the overlay off or not allowed, `expand`, `toggle` and
`approvals` open the app itself (it is the full-screen console then, on the approvals page for `approvals`);
`collapse` and `dismiss` do nothing.

## A tap on the toolbar

Brett, Nov 23 2026: "When there's notifications on the overlay and I click it, it should bring me to the approvals,
not to the console." `OverlayRules.tapVerb(state, waiting)` (JUnit `OverlayTapTest`):

| The toolbar shows | A tap on its button, badge or label |
| --- | --- |
| A pending count | `approvals`: axHub's approvals page (`https://axhub.amberxai.com/auth/admin/approvals`) in the expanded overlay; a page already there keeps its place |
| Nothing waiting | `expand`: the page that was showing, as before; the approvals page an earlier tap left showing gives way to the start page of what the app opens, the desktop or the old console (`OverlayRules.homePage`) |
| The expanded overlay | `collapse`: back to the toolbar |

## The four ways in, all the same

| Way | How |
| --- | --- |
| Console API (REST) | `POST /api/console/action` with `native.overlay:<verb>`; state: `GET /api/console/control` → `state` on `panel:phone-app` |
| MCP | `console_action` `native.overlay:<verb>`; `console_control` `state panel:phone-app`; `console_open` target `approvals.view` |
| CLI | `axf console action native.overlay:<verb>`; `axf console control state panel:phone-app`; over USB: `adb shell am start-foreground-service -n ai.amberx.consoleapp/.OverlayService -a ai.amberx.consoleapp.OVERLAY --es verb <verb>` |
| Voice (AmberX) | "expand the overlay", "open approvals", "hide the bar": the same `native.overlay:<verb>` action |
| The page | `window.axfNative.call('overlay', verb)`, `call('overlayState')`, `call('overlayConfigure', json)`, `call('overlayApprovals', count, held, firstTitle)`, `call('overlayItems', json)`; events `on('overlay' \| 'overlay.moved' \| 'approvals.open' \| 'permissions', fn)` |
| Deep links | `axf-console://open/approvals.view` (the approvals list in the app); a console URL with `?axf-overlay=expand\|collapse` (axHub's `amberx.open_url`) is a verb, not a page |

Outside the app (a desktop browser) the actions answer that the Android console app is not running this page.

## A link for a console that is already loaded (no reload)

Brett, Nov 23 2026: "Every time you try to load a screen, it refreshes and loads the main console first." Every open
that reached the phone as a link (the console's wake `…/?axf-cmd=<id>&axf-open=<address>`, Follow Amber's
`…/?axf-open=<address>`, an `axf-console://open/…` deep link) was loaded into the WebView whatever it was showing, so
the page started again at its home screen.

`WebHost.open` now asks first (`ShellRules.inPage`, JUnit `ShellRulesTest`): when the console already shows and the
link is the console's own root carrying only hints, the link goes to the page (`window.axfNative.open(url)`) and the
overlay expands on it. The page opens the target through its control executor and picks its queued command; nothing
is loaded. The shell loads the link as before when no console shows (the offline page, axHub's approvals page), for
any other path or site, for the search palette's link, and when the page doesn't take it within 1.5 s (a console
from before this change, a page still starting, a renderer that is gone).

The page also stays reachable while the overlay is folded: it beats on its command stream, which is not throttled
the way its timers are, and after it ran a command it asks the shell to expand (`overlay('expand')`), so an open
normally never needs the link at all.

## State (every API reads the same JSON)

```json
{"running":true,"state":"toolbar","waiting":2,"held":0,"dismissedAt":0,
 "on":true,"edge":"end","top":30,"size":"small","expand":"every","idleOpacity":85,
 "show":"next","label":"Runs in 1:05 · +1"}
```

`overlayState()` wraps it as `{ok, overlay, canDraw}`; `canDraw` is the "Display over other apps" permission.
The `overlay` event carries it on every change; `native.state` carries it inside the phone app's state.

## Settings

The console's own, under Settings → Plugins → Approvals banner, keys `approvals-banner.overlay.*`; the page hands
them to the shell with `overlayConfigure` whenever they change, and a drag hands `edge` / `top` back
(`overlay.moved`), so the console stays the one place they live.

| Key | Values | Default |
| --- | --- | --- |
| `on` | boolean | `true` |
| `edge` | `end` (right), `start` (left) | `end` |
| `top` | 0–90, percent of the screen height | `30` |
| `size` | `small`, `medium`, `large` | `small` |
| `expand` | what pops the bar: `every`, `held`, `never` | `every` |
| `idleOpacity` | 40–100, toolbar opacity while nothing waits | `85` |
| `show` | what the toolbar says while something waits: `next` (the next held command's countdown), `count` | `next` |

## What waits, one by one (`overlayItems`)

The approvals banner hands the shell every waiting item whenever the list changes:
`[{"id":"held:abc","kind":"held","title":"Deploy","runsAt":1763400000000,"shelved":false}, {"id":"approval:x","kind":"approval","title":"Restart nginx","runsAt":0,"shelved":false}]`
(`runsAt` epoch ms, 0 for approvals and shelved commands). The shell sorts them (running countdowns soonest first, then
shelved, then approvals), shows the toolbar label (`show`), the bar's line with the first item's title and countdown
("Deploy — 1 more · Runs in 1:05 unless you stop it", re-rendered once a second while a countdown runs), and pops
only for an id it hasn't shown yet: one Brett dismissed or already saw keeps the toolbar small. Once items arrive
they replace `overlayApprovals`' counts. Since Nov 23 2026 the same items come from the shell's own reading of the
hub (above), with the same ids; the page's are the fallback until the hub answers. Rules: `OverlayRules.order / toolbarLabel / countdown / afterItems / forget`
(JUnit `OverlayItemsTest`); console side `overlayItems()` in `plugins/approvals-banner/web/overlay.ts`.

## Permission flow: "Display over other apps"

Short name `overlay` (`android.permission.SYSTEM_ALERT_WINDOW`). `axfNative.permissions()` reports it,
`axfNative.requestPermission('overlay')` / `native.permission:overlay` opens Android's settings page for the app;
coming back, `Perms.resumed` reports a `permissions` event and starts the toolbar when it is on. Without it the
toolbar never shows and every verb falls back to the app.

The flow (`OverlayPermission`, JUnit `OverlayPermissionTest`): one tap asks; the shell first says in one line why
("Let the toolbar float over other apps … find AXF Console and switch it on") with **Open settings** / **Not now**,
because Android's page is a bare list of apps. Coming back it checks the permission: granted starts the toolbar and
says "Floating toolbar is on"; still off says so. The `permissions` event then carries `overlayFlow`
(`granted` / `still-off`) next to `mic`, `notifications`, `overlay`. On the app's first start with the toolbar on and
the permission missing, the same explanation is offered once; after that only an ask brings it back (the console's
`native.permission:overlay` through REST, MCP, the CLI or voice; `axfNative.requestPermission('overlay')`).

## Safe areas

`SafeArea` (pure, JUnit `SafeAreaTest`) places everything from the screen's insets {top, right, bottom, left}: status
bar and cutout, navigation bar, keyboard, on whichever side Android puts them.

- **The floating toolbar** keeps clear of a side cutout or navigation bar in landscape (`toolbarX`), and its height
  stays between the status bar / camera and the navigation bar or keyboard (`toolbarY`, drags too: `clampY`). The
  toolbar window reads the screen's insets itself (`WindowMetrics`) and moves back inside on rotation.
- **The expanded console**: the docked toolbar sits in the safe top-left corner (`dock`); the shell owns the top strip
  (status bar + toolbar) and the page gets the other three sides as `--fx-safe-*` (`rootPadding` / `pageInsets`), so no
  side is padded twice or not at all. Before the page pads itself, the shell pads all four sides.

## With Phone Connect (`console-overlay@1`)

Phone Connect (`apps/phone-connect`, phone-connect@1) runs the console's `open_url` command (`browser.open`). When the
command asks for the overlay (`where: overlay`, the default) and this app is installed, Phone Connect hands the page to
this app first: one synchronous `ContentResolver.call` on `content://ai.amberx.consoleapp.overlay`, method `open`, the
url as the argument, `where` in the extras. The page loads in the one console WebView and the toolbar expands over
whatever is on screen: the same path as axHub's `amberx.open_url` (`DeviceLink.open`), so `?axf-overlay=expand|collapse`
urls run the verb. The answer is `{ok: true, json}` (`json` = the open answer: `url`, `verb`, `where`, `overlay`), and
Phone Connect reports `how: "console-overlay"` in its phone-result@1.

With the toolbar switched off but "Display over other apps" granted, the app itself comes to the front on the page
(`how: "console-app"`): the permission is Android's exemption from the background-start block, so there is no
tap-to-open notification. Android drops a blocked start without raising anything, so the provider answers `ok` only
once the page is on screen (the overlay took it, or the activity resumed within 2 s); otherwise `unavailable`.

This app declines, and Phone Connect opens the page itself, when: `where` is `browser` (code `browser`), "Display
over other apps" isn't granted (`no_overlay`; Phone Connect then starts this app's activity itself when it holds the
permission), the url isn't on Brett's sites (`validation`), or the page did not come up (`unavailable`).
Only Phone Connect's package (`ai.amberx.axf.phoneconnect`) and this app may call (`denied` otherwise); Android vouches
for the calling package. `call("state")` answers `{overlay, canDraw, on, visible, toolbar}` (`visible`: the app is on
screen; `toolbar`: where the floating toolbar is on screen, `x,y,width,height` in px, empty while it is not up).

Code: `PhoneConnectRules.java` (pure, JUnit `PhoneConnectRulesTest`, which also checks the Kotlin twin
`apps/phone-connect/.../watch/ConsoleOverlay.kt`, Phone Connect's `<queries>` entry and its application id),
`PhoneConnectProvider.java` (the Android side). Phone Connect side: `ConsoleOverlay.kt`, `LinkRules.wantsOverlay`,
the `browser.open` handler in `Commands.kt`.

## Phone Connect's bubble stays on top (0.4.2)

Brett, Dec 26 2026: "the Phone Connect bubble does not show over the console app", and he always opens the console
from its own icon. What the code did:

- **The floating full screen went up over the app's own screen.** Every `expand` / `toggle` / `approvals` verb raised
  it without looking at what was in front: a page sent to the phone (`open_url`, `where: overlay` is the default),
  Follow Amber's links, a tap on the floating toolbar, a tap in the bubble's own panel. With the app's ordinary screen
  in front it looks exactly the same, because it is the same page in the same WebView, but it is now a window over
  other apps. It stayed up, because the screen underneath never "comes back" to fold it (`onResume` does not run
  again).
- **That window covers the bubble.** The full-screen window and Phone Connect's bubble are both
  `TYPE_APPLICATION_OVERLAY`, and Android puts the one added last on top.
- A bubble hidden and shown again from the console lands on top again only because that adds its window last.

What it does now:

| | |
| --- | --- |
| The app's own screen in front | No verb raises the floating form (`OverlayRules.verb(now, verb, appInFront)`); the page the verb opens loads in the app. The bubble is above an ordinary screen by Android's own rule. `open` answers `where: app`, `how: console-app`. |
| Over another app | The floating form goes up as before. Right after its window is added the app tells Phone Connect (`PhoneConnectRoad`: one `ContentResolver.call` on `content://ai.amberx.axf.phoneconnect.console`, method `front`, extra `expanded`), and Phone Connect adds its bubble and any approval card again, above it. |
| The toolbar and the bubble | Phone Connect's answer says where the bubble is (`bubble`: `x,y,width,height`). Where the toolbar would sit on it, the toolbar stands aside: just below or above it while it floats, beside it while it is docked (`SafeArea.clear`). Asked again each time the form folds or expands and after a drag. |
| Phone Connect missing or older | The call finds no provider and nothing else changes. A Phone Connect from this build with an older console app puts its bubble back on top itself after a page it handed over opened in the floating form. |

Only this app's package may call Phone Connect's provider, and only Phone Connect's (and this app's) may call this
one; Android vouches for the calling package on both. Not seen on a device: the rules are tested (`OverlayRulesTest`,
`SafeAreaTest`, `PhoneConnectRulesTest`, which also checks Phone Connect's twin names and both manifests).

## What part 1 built and what part 2 adds

Part 1 (build `console-android-app-thin-webview-wrapper`, PR #637) ported a slimmed `ApprovalOverlay` from AmberX:
the three states, drag and settle, the badge, the bar text, the dismiss rule, the expanded window with the docked
toolbar, the settings sync and the `native.overlay` action. Part 2 builds on it in this module only:

- the contract above (this step), pinned by `OverlayContractTest`;
- the rest of the `overlay-toolbar-v2` port: per-item countdowns for held commands (`ApprovalOverlayRules.clock`,
  `countdown`), the toolbar label while items wait, "seen" items that stop re-popping the bar, the first item's real
  title from the page;
- the one-tap permission flow with an explanation before Android's settings page and a check on return;
- safe areas for the toolbar on every edge in landscape (left and right cutouts, the navigation bar at the side);
- tests for each, help entries for the new verbs or settings, Shipped features.
