# The Phone Connect bubble stays on top of the console app (Dec 29 2026)

Plan p-6b7a96df, step s-290676db. Brett, Dec 26 2026 (voice): the Phone Connect bubble does not show over the console
app, and he always opens the console from its own icon.

Rules version: d28-17da43a4 (the framework's shipped defaults).

## The cause

Found in the code, before anything was changed. Not seen on a device: there is no phone or emulator on the build box.

1. **The floating full screen covers the bubble.** The console app's floating full screen
   (`apps/console-droid` `OverlayService`, state `expanded`) and Phone Connect's bubble are both
   `TYPE_APPLICATION_OVERLAY` windows. Android draws the one added last on top, and the console's window is added
   each time it expands, so it was above the bubble every time.
2. **The floating full screen came up over the console's own ordinary screen, and stayed.** This is why it happened
   to someone who only ever opens the app from its icon. `OverlayService.verb` raised the floating form for every
   `expand`, `toggle` and `approvals` without looking at what was in front. With `ConsoleActivity` in front, any of
   these did it: a page sent to the phone (`open_url`; `where: overlay` is the default, as at 8:50 AM that day),
   a Follow Amber link, a tap on the floating toolbar's own button or badge, a tap in the bubble's own panel or its
   Settings action. The page moves into the overlay window and looks exactly the same, because it is the same page in
   the same WebView. Nothing folded it again: the activity folds the floating form in `onResume`, and `onResume` does
   not run again while the activity simply stays underneath.
3. **Hiding and showing the bubble from the console "fixed" it** (8:56 AM) only because that adds the bubble's window
   last. That it helped is itself the sign that an overlay window was above the bubble: over an ordinary screen the
   bubble is on top by Android's own rule and adding it again changes nothing.

Looked at and ruled out as the cause:

- **The console's floating toolbar covering the bubble.** With both at their defaults they do not meet (the toolbar at
  30% of the screen height, the bubble three touch targets below the status bar), but both sit on the right edge and
  both can be dragged, and the toolbar's window is added again every time the floating form folds, which puts it
  above the bubble where they meet. Not the cause of a bubble that is gone, but real, and fixed here too.
- **Which console app he has.** Only AXF Console (`ai.amberx.consoleapp`, `apps/console-droid`) has floating windows.
  The older showcase app (`apps/console`, axf-console-android) is an ordinary screen with none, so the bubble is
  above it by Android's rule. Which one is on his phone cannot be read from here; the fix does not depend on it.

## What changed

**In the console app (`apps/console-droid`, 0.4.2)**

- The floating full screen never goes up over the app's own screen (`OverlayRules.verb(now, verb, appInFront)`, used
  by `OverlayService.verb`). The page a verb opens still loads, in the app. `DeviceLink.open` now says `where: app`
  for it, so Phone Connect's result reads `how: console-app`.
- Over another app the floating form goes up as before, and right after its window is added the app tells Phone
  Connect (`PhoneConnectRoad`: one `ContentResolver.call` to `content://ai.amberx.axf.phoneconnect.console`, method
  `front`, extra `expanded`), off the UI thread, in order.
- The toolbar keeps clear of the bubble: Phone Connect's answer says where the bubble is, and where the toolbar would
  sit on it the toolbar stands aside, just below or above it while it floats and beside it while it is docked
  (`SafeArea.clear`, `OverlayService.keepClear`). Measured from where the toolbar would be with nothing in the way,
  after the pending layout, so it cannot swing back and forth; never while a finger is on its button.
- `call("state")` also answers `toolbar` (where the toolbar is on screen). The manifest may see Phone Connect
  (`<queries>`), which Android 11+ needs for the call to find it.

**In Phone Connect (`apps/phone-connect`)**

- `ConsoleRoad`, a provider in `watch/ConsoleOverlay.kt` that only the console app's package may call (Android vouches
  for the caller, as on the road the other way).
- `OverlayBubble.raiseNow`: the bubble's window is added again, in the same place, with its menu open or folded as it
  was and the console's panel moved over as it is (not loaded again), faded or tucked as it was. The new window is
  built first and the old one is taken away only once the new one is drawn, so there is no moment without a bubble.
  With a finger on the bubble or its menu it waits for the lift.
- The approval cards follow, added last (`ApprovalOverlay.raiseNow`, `PopupOverlay.raiseNow`), so Approve and Deny
  are never under the console or the bubble.
- An older console app says nothing, so after a page Phone Connect handed over opened in the floating form the same
  happens from Phone Connect's side (`ConsoleOverlay.open`).
- The bubble never sits on the console's toolbar: when it first shows and after each drag it asks where the toolbar
  is and settles just below or above it (`LinkRules.clear`), keeping that place.

## Either app missing or old

| Console app | Phone Connect | What happens |
| --- | --- | --- |
| this build | this build | everything above |
| this build | missing or older | the call finds no provider; nothing else changes. The floating form still never goes up over the app's own screen, which alone fixes what Brett saw |
| older | this build | the bubble comes back on top after a page Phone Connect itself sent opened in the floating form; an expand the console did on its own still covers it until the console app is updated |
| missing | this build | nothing to stay on top of; nothing changes |

## Tests

- `apps/console-droid` JUnit, run on the build box with JDK 17 (the 15 rule classes without Android imports and every
  test class): **133 tests, all pass**, the 6 new ones included.
  - `OverlayRulesTest.theFloatingFormNeverGoesUpOverTheAppsOwnScreen`, `theServiceAsksWithTheAppInFront`
  - `SafeAreaTest.standsAsideForTheBubble`
  - `PhoneConnectRulesTest.roadBackTwinMatches` (names in `ConsoleOverlay.kt`, the provider in Phone Connect's
    manifest, only the console app let in), `manifestMaySeePhoneConnect`, `toldAfterTheWindowIsAdded`,
    `boxesGoOverTheRoadAsText`
- `apps/phone-connect` `LinkRulesTest`: `boxesGoBetweenTheAppsAsText`, `theBubbleSettlesBesideTheToolbar`. Kotlin does
  not compile on the build box, so GitHub Actions compiled both apps and ran both test sets on this step's branch:
  `android.yml` run 52466865850, **green** (both APKs built and signed, console-droid and Phone Connect unit tests
  pass, the web console, the build engine sweep and the cheap checks too).
- `node framework/cli/framework-rules.mjs check`: 20 rule checks pass.
- `node framework/cli/ci-scope.mjs tests --run` for the changed files, on the build box: 145 of 174 pass. The other
  29 are old console plugin tests that cannot run on this box (no `python` command: 9; Node 20 has no
  `--experimental-strip-types`: 14; `esbuild` not installed: 5; one needs the data service, switched off for the
  run). CI ran the same list green.

## Not done, and why

- **Not seen on a phone.** No device or emulator here. To check on his phone after installing both apps from axHub's
  Apps page: open the console from its icon, send a page to the phone, and the bubble is still there; with another
  app in front, tap the floating Desktop button, and the bubble is on top of the full screen.
- **Phone Connect's version name stays 0.4.1.** The old console's test pins it to its own `APP_VERSION`
  (`apps/console-web/plugins/phone-connect/server/service.py`), and nothing may change the old console (rule 24).
  CI's build number still goes up, so the new build installs over the last one.
- **No voice command added.** Nothing here is an action somebody runs: it happens by itself when the console opens or
  expands.
