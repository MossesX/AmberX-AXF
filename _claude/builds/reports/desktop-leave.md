# Triple tap an empty spot to leave the desktop, with Back as the other way (Dec 27 2026)

Plan p-912962bd. Brett, Dec 26 2026 (voice): "I want another way to exit out of the desktop." He weighed a button in
the bottom bar (no room there) and a double tap, then: "Triple. Triple tap."

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

**Three quick taps on an empty spot of the desktop put the AXF Console app away**, whichever way it was opened: the
floating full screen folds to its small floating button, the ordinary app goes to what was behind it. Tabs, voice and
open windows stay as they were. Only empty desktop counts: never an icon, a window, the dock, a dialog, the Settings
place or the skin preview, and never while something is dragged or held. One or two taps do nothing; taps more than
450 ms apart, or more than a finger's width apart, start the count again.

**The phone's Back does the same once the desktop has nothing left to close.** The app now asks the page first: the
desktop closes a menu, then a dialog (a settings page with something typed and not saved asks first, as its own Close
does), then puts away the window on top, and only with nothing left answers "leave", and the app folds or goes away.
Before, Back went one page back in the WebView or left the app: it never closed a desktop menu, dialog or window.
A page with no answer (the old console, an older desktop, any other page), or one that does not answer within
600 ms, gets Back exactly as before.

**The desktop's hold menu ends with Leave the desktop** (after a line of its own).

**Desktop settings → Desktop → Triple tap leaves the desktop** (Basic level, on by default) turns the triple tap off.
Back and the menu item work either way. Each person's own, one row on axHub (`desk-leave.json`) only while it is off.

**By voice: "leave the desktop"** (also "exit the desktop", "put the desktop away"; `amberx.desktop.leave`), and "turn
off / on the triple tap" (`amberx.desktop.tripletap`). Said anywhere (Phone Connect, Claude through axHub, REST), the
page in the app hears it within 2 s: while the desktop is on screen in the app it reads `GET /api/shell/leave`, and
leaves if the ask is new and under 10 s old (an ask made while the app was away is not acted on later).

**In a plain browser there is nothing to leave to, so none of it is offered**: no menu item, no setting, taps do
nothing and say nothing. The menu item and the setting carry `onlyIn: 'app'` and the page leaves them out outside
the app.

**Over the bridge the page and the app already share.** The app (console-droid **0.4.0**) announces feature `leave`
and answers `window.axfNativeHost.leave()` with `{ok:true, left:"fold"|"away"}`, or why not. An older app (0.3.0, the
one on the phone now) has neither: a triple tap or the menu item then says "This AXF Console app is too old to put
the desktop away. Install the newest one from the Apps page on axHub, then try again." Its Back stays as it was.

Not touched: the triple tap on the Phone Connect bubble (p-12c1d5ff, it mutes the console) and the tab bar's button
from p-12c1d5ff, which stays the way out for pages that are not the desktop. Neither is on this branch yet, and
nothing here uses the bubble or the tab bar.

## Where

| Part | Files |
| --- | --- |
| desktop-leave@1: the tap counter, Back's order, the bridge contract and what the page makes of it, the menu item, the setting, the commands, the desk-leave@1 row | `framework/core/desktop-leave.ts` (new), test `framework/core/desktop-leave.test.ts` (new, CI check `desktop-leave-test`) |
| Desktop settings and the desktop's menu carry them | `framework/core/desktop-settings.ts`, `framework/core/settings-page.ts` (`deskLeave()`), test expectations in `desktop-settings.test.ts` |
| The host: `deskLeave` in the shell view, `GET /api/shell/leave` | `apps/devconsole/server/host.ts`, route listed in `framework/core/amberx-access.ts` (everyone: your own desktop) |
| The page: the triple tap, `window.axfDesktopBack()`, the bridge call, leaving out `onlyIn: 'app'` items in a browser, hearing a leave said elsewhere | `apps/devconsole/main.mjs` |
| The app: `leave()`, feature `leave`, Back asks the page first (app and expanded overlay), 0.4.0 | `apps/console-droid/.../LeaveRules.java` (new, pure), `Leave.java` (new), `NativeBridge.java`, `ConsoleActivity.java`, `OverlayService.java`, `app/build.gradle`, both manifests; test `LeaveRulesTest.java` (new) |
| Docs | `apps/devconsole/README.md` (Leaving the desktop, with the voice table), `apps/console-droid/README.md` (Leaving the desktop (0.4.0)), `framework/spec/PORTING.md` (Kotlin twin deferred) |

## How it was tested

| What | Result |
| --- | --- |
| `npx -y tsx framework/core/desktop-leave.test.ts` (new): slow taps, far taps, taps on an icon (not empty), one or two taps, a fourth tap after it fired, Back with a menu / a dialog / one window / several windows / nothing, a plain browser, an older app, the app's answers, freshness of a leave said elsewhere, the setting and the menu item, every command by args and by voice, the row on axHub only while off, a second person's own | **45 / 45** |
| `desktop-settings` (menu list updated), `desktop-look`, `desktop-dock`, `settings-page`, `amberx-edit` | 72, 68, 84, 143, 134: all pass |
| Android app: every source file compiled against the real Android 35 SDK jar (JDK 17, stub `R`); unit tests (JUnit, pure classes) | compiles; **126 / 126** (8 new in `LeaveRulesTest`: both ways the app is opened, fold vs away; Back with a menu, dialog, window, nothing; a page with no answer) |
| Real browser: this checkout's host on a throwaway Postgres 16, Chromium at phone (390×844, touch) and laptop (1440×900), light and dark, three bridges: the app (a stand-in `axfNativeHost` with feature `leave` that records calls), a plain browser (none), an older app (no `leave`) | **52 / 52** (below) |
| `node framework/cli/framework-rules.mjs check` | 24 of 25 pass. Rule 8's `plugin-lifecycle` fails on gitignored local copies (`apps/*/_claude/shared/rules/RULES.md`, the "Sync my chats" line) that CI never sees; the untouched base commit fails the same way here |
| `node framework/cli/ci-scope.mjs tests --run <changed files>` (340 checks) | **279 pass.** Every devconsole, desktop, settings, access, theme, controls, toolbars, console-control and JSON-data check passes, and so does `console-native-rules` (the old console's read of this app's files). Of the 61 that fail, 58 are this machine's: the old console's plugin and server tests need Node 22 (`--experimental-strip-types`; this machine has Node 20) or `python` (only `python3` here), pip is blocked (PEP 668), `init-templates` finds a shared `/tmp/sweep` left by another session, `axf-data-postgres` finds another session's `axf-pg` container, `check-settings-open` and `plugin-lifecycle` read gitignored local `apps/*/_claude/shared/` copies, and `check-windows` and friends hit a Node 20 module lookup. The other two were flaky and passed when run again: `amberx-walls-proof` (a link token whose flipped last base64 character can decode to the same bytes) **369 / 369**, and `amberx-db-walls`'s pipeline scenario (`plugins/pipeline/test.py`) passed 2 of 2 re-runs. Neither reads a file this step changed |

The browser run, at each scheme: three quick taps on an empty spot call `leave()` once; one or two taps, three slow
ones and three on an icon call nothing. With one window open Back answers `window` (it is minimized) and then
`leave`; with two, `window`, `window`, `leave`. With the hold menu open Back answers `menu` and the menu closes; with
Desktop settings open, `dialog` and the dialog closes. The hold menu ends with Leave the desktop, and pressing it calls
`leave()`. "leave the desktop" sent to the voice door from outside the page's own presses is heard by the page and
calls `leave()`. Desktop settings has the switch; "turn off the triple tap" makes three taps do nothing while Back
still answers `leave`. In a plain browser (phone and laptop) the menu has no Leave the desktop, Desktop settings has
no triple tap setting, and three taps do nothing and show nothing. In the older app three taps show the "too old"
words. No page error anywhere.

Screenshots (`desktop-leave/`): `phone-light-1-hold-menu.png` / `phone-dark-1-hold-menu.png` (the hold menu with Leave
the desktop at its end), `phone-*-2-setting.png` (Desktop settings with Triple tap leaves the desktop),
`phone-*-3-browser-menu.png` and `laptop-*-3-browser-menu.png` (a browser's menu: no Leave the desktop),
`laptop-*-4-browser-settings.png` (a browser's Desktop settings: no triple tap setting), `phone-*-5-old-app.png` (the
older app's plain answer).

## Not checked on a phone, or not done (plain words)

- **Nothing was seen on the phone itself.** There is no device or emulator here. The app half (fold vs away, Back
  asking the page) is checked by compiling against the Android SDK and by `LeaveRulesTest`; the page half in a real
  browser with a stand-in bridge. The first install of 0.4.0 is the real test.
- **The phone has 0.3.0.** Until 0.4.0 is installed (Chrome → https://axhub.amberxai.com/apps, same package and key,
  installs over it), the triple tap and the menu item answer "too old", and Back is as before. CI builds the APK.
- **A window's own Back history.** Back now puts the window on top away even when that app's screen has pages to go
  back through (the step's order: menu, dialog, window, leave). Going back inside an app is its own nav.
- **Phone Connect** needed no change: "leave the desktop" is a shell command with phrases, which Phone Connect's
  voice already reaches; no new screen, approval or setting of its own.
- **Triple tap on the floating button and the tab bar** are other steps (p-12c1d5ff) and are not on this branch.
- **The browser harness** lived in `/tmp` (a stage script and a Playwright script); it is described above, not kept.
