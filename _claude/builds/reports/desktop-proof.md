# The desktop, proven on a phone and a computer (Dec 27 2026)

Plan p-912962bd, the last step. Brett asked for a click-through of everything this plan built on the new console's
desktop, at phone and computer width, light and dark, by tap and by voice, as himself and as a second user, with what
does not work or looks unfinished fixed: "no half-built parts".

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What was run

`npx tsx deploy/devconsole-desktop.drill.ts --shots <dir>` (new, kept in the repo so it can be run again).

It starts this checkout's console as its own process behind the sign-in wall, on a throwaway Postgres 16 with the
walls and the real file service (the stage of the walls proof), and drives the page the console serves in Chromium:
a phone (412 × 915, touch), a laptop (1440 × 900) and a very wide screen (2560 × 1080), light and dark. Two doors
sign every request the way axHub's wall does, one as the owner and one as a second user. A finger is Chromium's
touch input (a hold is a touch kept down); voice is what the phone sends (`POST /api/shell/voice`); the AXF Console
app is the page with the app's bridge, which counts what the app would be asked to do. Nothing of the live console,
the sandbox or their data is touched.

| Part | What it proves | Checks |
| --- | --- | --- |
| Settings | Settings opens with Appearance in its own box, a line, then Desktop settings, then the apps and plugins; a look picked there shows at once on the desktop and in every open window; no app's or plugin's page has Appearance; every settings page is a dialog (full screen on a phone) and leaves no window behind; no Dev Console icon, Build Studio and Sandbox open from their own | 70 (39 phone light, 31 laptop dark) |
| Menus | a hold (right-click) on an empty spot, an icon, the dock, an app's icon on the dock, a menu of a menu bar (Edit this), a nav entry and a window's bar; each opens on screen, with lines big enough for a finger | 28 (15 phone light, 13 laptop dark) |
| Every setting | every setting of the dock, the windows, the icons and the wallpaper (34 of them, a picture wallpaper and a separate dark one included) is changed by a tap, seen on the desktop, kept after the console itself is stopped and started again, and reset | 105 (53 phone light, 52 laptop dark) |
| Windows | two windows of one app (the dock's count, the list, each its own place), Close in the corner; the switch off again says why | 25 (13 laptop light, 12 phone dark) |
| Phone app | the tips (five at most, the triple tap first, More tips, Show me, not again within the hour, Don't show tips), both their switches (his own; Tips for users, with the user's switch greyed out and saying why), the triple tap, Back (dialog, menu, window, leave), Leave in the hold menu and by voice, an older app, a plain browser | 77 (38 light, 39 dark) |
| Second user | her desktop is exactly as it was after Brett changed everything of his, also after a restart; she changes hers by taps; his is exactly as he left it; what is his is refused to her | 38 (19 light, 19 dark) |
| Voice | the same things said, as Brett and as the second user | 85 (45 as Brett, 40 as the second user) |
| Very wide | the desktop, Settings, Desktop settings and a window with the tips: nothing scrolls sideways, the dialog keeps a readable width | 10 (5 light, 5 dark) |

**438 checks, all passed**, with no page error on any page. The last full run took about 25 minutes on the VPS.

## What did not work or looked unfinished, and was fixed

1. **A settings page opened from the Settings list left an empty Dev Console window and a Dev Console icon in the
   dock.** Opening Build Studio's or Sandbox's settings from the list opened the Dev Console's window under the
   dialog; Back closed the dialog and left that window, and the list was gone. Every other app's page left its own
   window open the same way. Now a page asked for while its window is not in sight comes up **by itself**: only the
   dialog is drawn, over the list (or the desktop), with no window and no dock icon; Back, "close settings" or
   opening another page puts everything back as it was, and the list is still there. Asked for from a window's own
   gear, the page is over that window as before. (`framework/core/settings-page.ts` `alone`,
   `amberx-settings.ts` says when a settings screen closes, `apps/devconsole/main.mjs`.)
2. **A finger held on a desktop icon opened the app instead of its menu.** The icon, a window's bar, the menus of a
   menu bar, nav entries and rows waited for the browser to turn a long press into a right-click. The page now does
   the hold itself for all of them, the way the empty desktop and the dock already did.
3. **On a phone the buttons, fields and choices of Settings and of every settings dialog were 18 to 27 px high.**
   They are 46 px now (the same floor the tips use), from the look's own button height.
4. **Wallpaper, A colour was refused** ("It is one of: Accent, Cool, …") and **A gradient went back to the first
   gradient** every time it was pressed. Pressed with nothing named, each now picks the one it had.
5. **A tip about holding an icon showed on a desktop with no icons** (a new user's). A tip can now need "an app on
   this desktop"; that one does.
6. **Tips for users** took only its two choices; called as a switch (`on: true`), it flipped to the other one. It
   takes on and off now.
7. **On a settings page a section's heading was smaller than the names in it, and a field's name smaller than a
   switch's.** One order now: the section heading biggest, every setting's name the same size.

Found by running what CI runs, before the pull request:

8. **The type check of `framework/core` as X Gallery bakes it failed on 17 lines, and the next-ts template did not
   build**, all from the earlier steps of this plan: `process` used bare in four tests, a `node:fs` import in a test,
   an unused `sameWall`, a store seam that could answer `undefined` in four places, loose types in two tests, and
   `skins()` in `amberx-settings.ts` reading an untyped look. All fixed; both pass.
9. **The plugin lifecycle check failed in a clean copy**: the tips test named the new console's Phone Connect
   manifest by its path, which reads as a reference to the old console's plugin of that name. The line says so now.

## Pictures

Settings, the look, and the settings dialogs:

| Phone, light | Phone, the look picked | Laptop, dark |
| --- | --- | --- |
| ![](desktop-proof/p0-phone-light-4-settings.png) | ![](desktop-proof/p0-phone-light-5-settings-look-picked.png) | ![](desktop-proof/p0-desktop-dark-4-settings.png) |
| ![](desktop-proof/p0-phone-light-8-settings-of-build-studio.png) Build Studio's page: a dialog, no Appearance, nothing behind it | ![](desktop-proof/p0-phone-light-7-build-studio-wears-it.png) The open Build Studio window wears the look | ![](desktop-proof/p0-desktop-dark-8-settings-of-build-studio.png) The same on a laptop: over the list, no Dev Console window |

| ![](desktop-proof/p0-phone-light-1-desktop.png) No Dev Console icon | ![](desktop-proof/p0-desktop-dark-9-by-voice-over-desktop.png) "build studio settings" by voice: over the desktop | ![](desktop-proof/p0-desktop-dark-10-gear-over-window.png) From a window's gear: over its window |
| --- | --- | --- |

The hold menus:

| Empty spot | An icon | The dock |
| --- | --- | --- |
| ![](desktop-proof/menus-phone-light-1-empty-spot.png) | ![](desktop-proof/menus-phone-light-3-icon.png) | ![](desktop-proof/menus-phone-light-4-dock.png) |
| ![](desktop-proof/menus-desktop-dark-6-menu.png) A menu of a menu bar: Edit this | ![](desktop-proof/menus-desktop-dark-8-nav-entry.png) A nav entry | ![](desktop-proof/menus-desktop-dark-9-window-bar.png) A window's bar |

Every setting, changed, kept and reset:

| Changed (phone) | The desktop wears it | A window: Close in the right corner, a large bar |
| --- | --- | --- |
| ![](desktop-proof/p3-phone-light-1-settings-changed.png) | ![](desktop-proof/p3-phone-light-2-desktop-changed.png) | ![](desktop-proof/p3-phone-light-3-window-changed.png) |
| ![](desktop-proof/p3-desktop-dark-2-desktop-changed.png) Laptop, dark: the wallpaper picked for dark | ![](desktop-proof/p3-desktop-dark-4-kept.png) After the console started again | ![](desktop-proof/p3-phone-light-5-after-reset.png) After the resets |

Two windows of one app; the tips; leaving:

| ![](desktop-proof/p4-desktop-light-2-two-windows.png) Two Pipeline windows, the count on the dock | ![](desktop-proof/p4-desktop-light-3-window-list.png) The dock's list of them | ![](desktop-proof/p5-phone-light-1-tips.png) The tips when the desktop opens |
| --- | --- | --- |
| ![](desktop-proof/p5-phone-dark-4-hold-menu-in-app.png) In the app: Tips and Leave the desktop | ![](desktop-proof/p5-phone-light-8-user-switch-greyed.png) A user's switch while Tips for users is off | ![](desktop-proof/p5-phone-light-11-old-app.png) An older app says why it cannot leave |

The second user:

| Her desktop | Her Settings | Her picks | Brett's, untouched |
| --- | --- | --- | --- |
| ![](desktop-proof/p6-phone-light-1-user-desktop.png) | ![](desktop-proof/p6-phone-light-2-user-settings.png) | ![](desktop-proof/p6-phone-light-5-user-desktop-changed.png) | ![](desktop-proof/p6-desktop-light-7-brett-untouched.png) |

Very wide: ![](desktop-proof/wide-light-2-settings.png) ![](desktop-proof/wide-dark-3-desktop-settings.png)

Every picture of the run is in `desktop-proof/`.

## How it was tested besides the click-through

- `framework/core`: `settings-page.test.ts` (150, the page by itself: made, put away, replaced, by voice, from a
  window), `desktop-look.test.ts` (70, A colour and A gradient pressed), `desktop-tips.test.ts` (122, a tip that
  needs an app, Tips for users as a switch), and every other test of `framework/core`, its engines, the new console's
  server and its plugins, and the deploy tests of the new console.
- What CI runs and has caught late: the type check of `framework/core` the way X Gallery bakes it (no unused names,
  no bare `process`, no Node types); the next-ts template build; `bash deploy/dryrun/devconsole.sh`, the db walls,
  the no-disk-writes and the end-to-end tests as a user who is not root and cannot write `/root`, in a clean copy of
  what git holds; `node framework/cli/framework-rules.mjs check` in that clean copy; check-theme, check-controls,
  check-toolbars, check-console-control, check-action-commands, check-json-data-writes, settings-check, the seven
  rule checks of the new console.
- `apps/console-droid` did not change in this step, so its unit tests were not run again.

## Not seen on a device, or not done (plain words)

- **No phone was in anybody's hand.** The phone is Chromium at a phone's size with touch; the app is a stand-in
  bridge announcing what console-droid 0.4.0 announces. The first thing to try on the real phone is a hold on an
  icon (fix 2) and the triple tap.
- **A picture wallpaper needs a picture already in his files.** Desktop settings lists the pictures an app keeps
  (Files, in any app's settings, uploads one); it has no upload of its own. The step before left it so; adding one
  is its own piece of work, written down here instead of widening this step.
- **Build Studio's New plan form** sits lower than Type and App beside it at laptop width. It is Build Studio's own
  page, not part of this plan; noted for its next build.
- **Asking for a second window of an app that runs in one window** (Rules, Build Studio, Users) says "Rules is
  open" and brings the one window up; it does not say that it runs in one window only.
- **The old console's UI Review was not used** (rule 24); Brett sees it in the sandbox (rule 23), which runs after
  CI is green on the pull request.
