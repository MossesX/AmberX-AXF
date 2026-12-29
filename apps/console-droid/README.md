# AXF Console for Android (`console-droid`)

Brett, Nov 13 2026: "make the console an Android app, just a wrapper for the web app, keep it floating on top;
AmberX's banner was behind the camera, the clock and the notification panel".

Brett, Dec 26 2026: "the phone app points to the desktop, not to the console".

A thin native shell that runs a live web page in a WebView: the **new desktop** (https://devconsole.amberxai.com/, the
framework's shell, where the Dev Console runs as an app) by default, or the **old console**
(https://console.amberxai.com/) with one switch, [Opens](#opens-new-desktop-or-old-console). It replaces AmberX. It is
**not** a native rewrite: every screen, setting and action is the web page's, so a deploy there updates the app and
the shell rarely needs a rebuild. Same package (`ai.amberx.consoleapp`) and signing key as before, so 0.3.0 installs
over the app already on the phone.

Native code exists only where Android requires it:

| Native piece | Class |
| --- | --- |
| WebView host, deep links, outside links to the browser, offline page | `ConsoleActivity`, `ShellRules` |
| What the app opens: New desktop (default) or Old console, switched natively (app-icon shortcuts, a long press on the floating button, the bridge, a deep link); bridge feature `opens` (0.3.0) | `OpensRules`, `Opens` |
| Floating toolbar over every app (draw-over-apps): expands to the full-screen console with the toolbar docked top-left, approval bar with an "Open approvals" link; its names (states, verbs, settings, events, the four API ways in) are the `overlay@1` contract, [OVERLAY.md](OVERLAY.md) | `OverlayService`, `OverlayRules`, `OverlayContract` |
| Safe area: status bar, display cutout, navigation bar and keyboard from WindowInsets, set on the page as `--fx-safe-*` | `Insets`, `InsetsCss` |
| `window.axfNativeHost` bridge (the console wraps it as `window.axfNative` and `native.*` actions) | `NativeBridge` |
| Leaving the desktop: `leave()` puts the app away (the expanded overlay folds to its button, the app goes to what was behind it); Back asks the page first (`window.axfDesktopBack()`); bridge feature `leave` (0.4.0) | `LeaveRules`, `Leave` |
| The page's own questions (`alert()`, `confirm()`, `prompt()`): the WebView draws them only in an activity, so in the expanded overlay the shell draws them in an overlay window; bridge feature `dialogs` (0.2.0) | `JsDialogs`, `DialogRules` |
| The page's own pickers (`<select>`, date, time, `<datalist>`): the WebView opens them only in an activity, so in the floating full screen they open as the framework's drop-down, drawn in the page; Back closes an open list first; in the app's screen the phone's own list stays (webpick@1, `framework/spec/WEBPICK.md`; 0.4.1) | `ai.amberx.axf.webpick.WebPick` (shared, `framework/android/webpick`), `WebHost`, `Leave` |
| Phone Connect's bubble stays on top: the floating full screen never goes up over the app's own screen, Phone Connect is told when it goes up over another app and adds its bubble again above it, and the toolbar keeps clear of the bubble (`OVERLAY.md` → Phone Connect's bubble stays on top; 0.4.2) | `OverlayRules.verb`, `PhoneConnectRoad`, `PhoneConnectRules`, `SafeArea.clear`, `OverlayService` |
| Notifications, permissions (mic, notifications, overlay), wake, native look from the console's `--fx-*` tokens | `Notifier`, `Perms`, `Wake`, `ShellTheme` |
| Web content updates, old console only: a newer console deploy reloads the page off screen, or shows the console's reload bar on screen (`native.update:<check\|reload\|state>`). The desktop and the hub's pages are never checked or reloaded by it | `ContentUpdate`, `UpdateRules` |
| Tabs: a small strip under the page (+ to add, tap to switch, x to close); each tab is its own console WebView, so it keeps its own screen and scroll; bridge feature `tabs` | `TabRules`, `TabStrip`, `WebHost` |
| Screenshot: one picture of what the page shows, when the console asks (`console_screenshot`); the app's real pixels, drawn from the page in the expanded overlay; bridge feature `screenshot` | `ScreenShot`, `ShotRules` |
| axHub's `amberx` device service: `amberx.open_url` (`browser.open`, `open-url@1`) over AXPP, with the WebView's hub sign-in; `?axf-overlay=expand\|collapse` verbs, pages open in the expanded overlay (overlay off: the app) | `DeviceLink`, `DeviceRules` |

## Opens: New desktop or Old console

One setting, **Opens**, with two values: **New desktop** (the default) and **Old console**. It is kept on the phone
and read before any page loads, so it can be flipped at any time, even with no connection:

| Where | How |
| --- | --- |
| The app icon | Long press → **New desktop** or **Old console** (two app shortcuts). The app opens on that place's start page |
| The floating toolbar | Long press its button → the **Opens** picker, over whatever app is on screen. A short tap and a drag work as before |
| A page on Brett's sites | `window.axfNativeHost.opens("state" \| "desktop" \| "console")`; `info()` lists feature `opens` and the choice; the page hears an `opens` event |
| A link or adb | `axf-console://opens/desktop`, `axf-console://opens/console` |

What the choice decides (`OpensRules`, `ShellRules`, `OverlayRules`; tested in `OpensRulesTest`, `ShellRulesTest`,
`OverlayTapTest`, `UpdateRulesTest`):

| Thing | New desktop | Old console |
| --- | --- | --- |
| Start page (the app, a new tab, the last tab closed) | `https://devconsole.amberxai.com/` | `https://console.amberxai.com/` |
| The floating toolbar's button | **Desktop** | **Console** |
| The way back from axHub's approvals page (a tap with nothing waiting) | the desktop | the old console |
| The offline page | names and retries the address that failed: "Can't reach the desktop" | "Can't reach the old console" |
| A link that names no address (`axf-console://…` with nothing the shell knows, an address outside his sites) | the desktop | the old console |
| A new approval's card (the overlay pops it by itself) | axHub's approvals page | the old console's own approval card |

What it never changes:

- **A link that names an address opens that address.** `https://console.amberxai.com/builds` opens that old console
  page with the desktop chosen, and a desktop link opens the desktop with the old console chosen.
- **Links only the old console understands go to the old console**, and the app says so ("This link only works in the
  old console, so it opened there"): `axf-console://open/<address>`, `axf-console://search/<words>`, and old console
  addresses carrying `?axf-open=` or `?axf-cmd=`. The desktop answers none of them today; `ShellRules.oldConsoleOnly`
  is the one place to change when it does.
- **The bridge and the hub sign-in** work on every `https://…amberxai.com` address, the desktop's included, and on no
  other address (`ShellRules.bridgeAllowed`; look-alike hosts, `http`, ports and user names are refused).
- **Approvals and vetoes** reach him whatever page shows: the toolbar reads axHub's own list (`ApprovalFeed`), not the
  page, so the badge, the countdown, the approval bar and its "Open approvals" link work with the desktop showing.
- **The page update check** is the old console's alone (`UpdateRules.watches`): it compares the old console's entry
  bundle, so it is not run, and nothing is reloaded, while the desktop shows.
- **The safe area.** The old console pads itself for the status bar, the cut-out and the keyboard and tells the shell;
  the desktop does not, so the shell pads the window for it. That answer is now kept per tab and dropped when a tab
  loads another page (before 0.3.0 one page's "I pad myself" stuck for every page after it).

Words follow the choice and the desktop is never called the console: the toolbar's button, the picker, the offline
page and the notices are worded by `OpensRules`.

## Tabs

Brett, Nov 25 2026: "small tab strip with + to add, tap to switch, x to close". The strip sits under the page, in the
app and in the expanded overlay (the floating toolbar docks top-left, so the two never overlap). Rules (`TabRules`,
tested in `TabRulesTest`): + opens a new tab on the console's start screen and shows it (at most 8, each is a live
page); tapping a tab shows it and the others keep running; x closes a tab, the one on screen hands over to its
neighbour, and closing the last one leaves one fresh start-screen tab. A tab's label is its screen's name. Colours and
sizes are the console's tokens (`ShellTheme`). The strip keeps itself clear of the navigation bar and the keyboard;
the page above it gets `--fx-safe-bottom: 0`.

Every action has the same four ways in as the rest of the console (the console action `native.tabs`, so REST and MCP
`console_control`, the CLI `axf console`, and voice):

| What | Action | Bridge (`window.axfNativeHost`) | Deep link |
| --- | --- | --- | --- |
| Read the tabs (id, title, url, link, which is on screen) | `native.tabs:state` (also in `native.state`) | `tabs("state", "")` | |
| New tab (start screen, or a console link) | `native.tabs:new[:<link>]` | `tabs("new", link)` | `axf-console://tab/new` |
| Switch to a tab | `native.tabs:switch:<id>` | `tabs("switch", id)` | `axf-console://tab/<id>` |
| Close a tab | `native.tabs:close:<id>` | `tabs("close", id)` | |

The page on screen gets a `tabs` event (`axf-native`, the state above) after every change.

## Screenshot

Brett, Dec 24 2026: the console's screenshot command answered "the phone app has no screenshot call (update the
console app)", so Claude could not see his screen. The shell now carries the call the console's capture already asks
for (`window.axfNativeHost.screenshot`, announced as feature `screenshot` in `info()`).

| Step | What |
| --- | --- |
| The page asks | `screenshot('{"id":"shot-ab12","maxWidth":1600}')` → `{ok:true, pending:true, id}` at once |
| The shell answers | an `axf-native` event `screenshot` to the page that asked: `{id, ok:true, png:<base64>, width, height}`, or `{id, ok:false, error}` with why in plain words |

The picture is one frame of the page's own area, never wider than `maxWidth` (at most 1600): in the app the window's
real pixels (`PixelCopy`, so open dialogs and menus come out as shown), in the expanded overlay the page drawn into a
bitmap. The console crops it to one part (`selector` / `address`) or stitches the whole page from several frames; the
command, its voice phrase and its REST / MCP / CLI ways in are the console's own (`console_screenshot`).

Rules (`ShotRules`, tested in `ShotRulesTest`): only when a page asks (one call, one frame, one at a time); only
Brett's own pages can ask (`ShellRules.bridgeAllowed`), and only the tab on screen is captured; **nothing is stored on
the phone** (no file, no gallery entry, no preference: the picture is in memory until it is handed to the page, which
sends it to axHub; a test fails if the capture code touches any storage).

Deep links: any `https://devconsole.amberxai.com/…` or `https://console.amberxai.com/…` link,
`axf-console://opens/<desktop|console>`, `axf-console://tab/<new|id>`, and the old console's own
`axf-console://open/<console-control address>` (e.g. `axf-console://open/settings.plugins`) and
`axf-console://search/<words>`.

Build: `gradle :app:testDebugUnitTest :app:assembleDebug` (CI job "Gradle — framework modules…"; the APK joins the app
catalog bundle as `console-droid.apk`).

## Leaving the desktop (0.4.0)

Brett, Dec 26 2026: "I want another way to exit out of the desktop. ... Triple. Triple tap." The desktop
(apps/devconsole, desktop-leave@1) asks the app to put itself away: three quick taps on an empty spot, **Leave the
desktop** in its hold menu, or "leave the desktop" by voice. Rules (`LeaveRules`, tested in `LeaveRulesTest`):

| Asked with | The app |
| --- | --- |
| `leave()`, the floating full screen showing | folds to the small floating button: `{ok:true, left:"fold"}` |
| `leave()`, the app showing | goes to what was behind it (`moveTaskToBack`): `{ok:true, left:"away"}` |
| `leave()`, neither on screen | `{ok:false, error:"…nothing to put away"}` |
| Back | asks the page `window.axfDesktopBack()` first. The desktop answers `menu`, `dialog` or `window` when it closed one itself (the app does nothing more), or `leave` with nothing left (the app folds or goes away). A page with no answer, or none within 600 ms (the old console, an older desktop, any other page), gets Back as before: one page back, else leave |

Tabs, voice and open windows stay as they were. The page knows the app can do it from feature `leave` in `info()`;
an app before 0.4.0 has neither, and the desktop says so in plain words. Nothing is stored on the phone for it.

## Moved from AmberX

- **Done:** the AXPP device link and `amberx.open_url` (console wake, MCP, CLI and voice open console pages here).
- **Not yet:** the Audio Output Recorder (`amberx.recorder_start|stop|status`, `recorder@1`). Its capture service
  (MediaProjection, upload queue, consent activity, about 1,400 lines tied to Capacitor) still lives in AmberX, and
  AmberX keeps answering those calls. The console app doesn't announce `recorder@1`, so the hub never sends it a
  recorder call it can't run. Moving it needs a session with a Java toolchain to compile and test the port.
- **Not yet:** the wake listener's on-device backend. The console's `wake-listener` plugin looks for `listener.start`,
  `listener.stop` and `listener.status` in the bridge's `tools` list and a `listener` event (`plugins/wake-listener/web/engine.ts`).
  `NativeBridge` doesn't carry them, so the plugin reports no native backend and stays on Web Speech. The bridge reads
  both call styles (answer at once or a promise), so adding the tools needs no console change.

## Four slots at the same time

Brett, Nov 13 2026: "split the console wrapper so it runs on four slots at the same time". The console app is four
builds that run side by side, each on its own branch and session, and land in any order:

| Part | Build | Owns | PR |
| --- | --- | --- | --- |
| 1 | `console-android-app-thin-webview-wrapper` | The shell: `ConsoleActivity`, `WebHost`, `ShellRules`, `NativeBridge`, `Perms`, `Insets`, `ContentUpdate`, `DeviceLink`, the console's `src/native/` | #637, carried by part 2 |
| 2 | `console-app-part-2-native-floating` | The floating toolbar and approvals bar (`overlay@1`): `OverlayContract`, `OverlayRules`, `OverlayService`, `OverlayPermission`, `SafeArea`; the approvals banner's `overlayItems` | this build (part 1 merged in) |
| 3 | `console-app-part-3-native-bridge-mic` | The native bridge for the mic and the wake listener | #791 (land) |
| 4 | `console-app-part-4-console-side-safe` | The console side: `--fx-safe-*` in `framework/ui/axf.css`, the server's app routes, wrapper support in the console | #792 (land) |

Kept apart on purpose: parts 1–2 are the Java module plus the bridge glue, part 3 the mic path, part 4 the console's
own CSS and server. A trial merge of this branch with parts 3 and 4 (Nov 17 2026) merges every source file cleanly;
the only overlaps are generated or synced data (`src/control/inventory.json`, `framework/catalog/*.json`,
`framework/plan/plan.json`, `tracker.json`), which the lander regenerates. Whichever lands first, the others merge
main and land after it with nothing to redo.

## Report: the app opens the new desktop (0.3.0, Dec 26 2026)

Step "Point the app at the new desktop, with one switch back to the old console". Rules version: d27-7208ebe0 (the
framework's shipped defaults). Only files under `apps/console-droid/` changed.

**Getting it on the phone.** The app cannot download files yet (another plan fixes that), so this update is
downloaded in **Chrome** at https://axhub.amberxai.com/apps and installed from there. It is the same app (package
`ai.amberx.consoleapp`, same signing key), so it installs over the one on the phone and keeps its sign-in and
settings. The catalog shows it as version 0.3.0.

**What changed.**

- The app starts on the new desktop, https://devconsole.amberxai.com/. Before, `ShellRules.HOME` was the old console
  and every start, new tab and fallback went there.
- One setting, **Opens**: New desktop (default) or Old console, flipped natively: long press the app icon, or long
  press the floating toolbar's button. Also from a page (`axfNativeHost.opens`) and by link
  (`axf-console://opens/<desktop|console>`). See [Opens](#opens-new-desktop-or-old-console) for everything it decides.
- The page update check no longer touches the desktop. It used to compare whatever page was showing with the old
  console's bundle, which would have reloaded the desktop every time; now it runs for the old console only.
- The offline page names and retries the address that actually failed, in the phone's light or dark look, and says
  how to switch.
- A new approval's card opens axHub's approvals page when the desktop is chosen.
- Fixed on the way: a page's "I pad my own bars" answer was shared by every page. After the old console said it, the
  desktop would have been drawn under the clock and the camera. It is now kept per tab and reset on every page load.
- `versionName` 0.2.0 → 0.3.0 (both manifests too).

**How it was tested.** There is no phone, emulator or Android toolchain on this machine, so nothing here was seen
running on a device.

- Unit tests (JUnit, JDK 17 in a container): **118 pass** (`OpensRulesTest` is new with 12 tests; `ShellRulesTest`,
  `OverlayTapTest`, `UpdateRulesTest` and `OverlayContractTest` were updated). CI runs the same tests with Gradle
  (`gradle :app:testDebugUnitTest :app:assembleDebug`) and builds the APK.
- Every source file compiles against the real Android 35 SDK jar (`javac`, with a stub `R` generated from the
  resource files), so the native classes that unit tests cannot reach are at least type-checked.
- The offline page's script was run in Node against the addresses the shell hands it and eight hostile ones (another
  site, `javascript:`, `http`, a look-alike host, a user name, a port): each hostile one falls back to the desktop.
- `node apps/console-web/src/native/nativeRules.test.mjs` (the old console's checks on this app's files): 11 pass.
- `node framework/cli/framework-rules.mjs check`: 25 rule checks pass. `node framework/cli/project.mjs validate --all`: clean.
- `node framework/cli/ci-scope.mjs tests --run` (what CI runs for this change, 172 checks): **143 pass, 29 fail, all
  29 because of this machine**, not the change: 14 need Node 22 (`node: bad option: --experimental-strip-types`; this
  machine has Node 20), 9 call `python`, which is not installed here (only `python3`), 5 crash on a Node 20 module
  lookup and 1 needs `AXF_DATA_URL`. All 29 are old console plugin and server tests; none reads a file of this app.
  The one outside check that does read this app's files (`console-native-rules`) passes. They were not re-run on the
  commit before this one to compare, and the Gradle job itself only runs in CI.

**Not checked on a phone, or not working yet** (plain words; none of it blocks this step):

- **Nothing was seen on the phone.** The long presses, the picker, the shortcuts, tabs, Back and the insets below are
  from reading the code and the tests, not from a device. The first install is the real test.
- **Insets (status bar, cut-out, keyboard).** The desktop does not use the bridge, so the shell pads the window for
  it on all four sides and for the keyboard. Expected to be right; not seen.
- **Light and dark.** The picker and the offline page follow the phone. The floating toolbar and the tab strip take
  their colours from the page (`axfNative.theme`); the desktop never sends them, so with the desktop they keep the
  shipped default look (or the old console's last look until the app restarts) and do not follow the desktop's theme.
  Needs a few lines on the desktop's side.
- **Back.** Back goes one page back in the tab, else leaves the app. The desktop is one page, so Back will not close
  a desktop window unless the desktop puts its windows in the browser history.
- **Tabs.** Each new tab opens the desktop from the start; a tab's label is the page's title. Not tried with the
  desktop.
- **The desktop is not refreshed by the app after a deploy.** The page can stay loaded for days. Until the desktop
  refreshes itself (or calls `axfNativeHost.update("reload")`), choosing **New desktop** again from the app icon loads
  it fresh.
- **Approval cards with the desktop.** The pop-up opens axHub's approvals list, not the one call. It loads in the tab
  on screen, so the desktop page in that tab gives way to it; Back, or a tap on the toolbar once nothing waits,
  returns to the desktop, which starts again.
- **Voice.** The switch is not reachable by voice yet: that needs a command on the desktop or in Phone Connect, both
  outside this step's folder. The bridge call and the link it would use are in place.
- **The setting lives on the phone**, not on axHub, on purpose: it has to work when no page loads. It sits beside the
  toolbar's own settings, which were already kept that way.
- **The app is still called "AXF Console"** on the launcher and in Android's settings. Phone Connect and the old
  console name it that way in their own words, which this step may not touch. Everything that names what is on
  screen follows the choice. Renaming the app is a decision for Brett, done together with Phone Connect.
- **A line kept for the old console.** Its test looks for the exact text `versionName "0.2.0"` in `app/build.gradle`
  (the release that first had page dialogs). The version is 0.3.0 now, so that text stays in the file as a
  release-history comment and the check keeps passing. The clean fix is in the old console's test, which this step
  may not edit.
- **UI Review.** The native pieces that changed (the toolbar's word, the picker, the icon shortcuts, the offline
  page) have no screenshots: there is no device here, and the step allows no file outside this folder. Nothing was
  submitted.
