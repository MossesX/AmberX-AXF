# The desktop's own menu: right-click or hold on an empty spot (Dec 27 2026)

Plan p-912962bd. Brett, Dec 26 2026 (voice): "There's no context menu on the desktop."

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

A right-click, a half-second hold, the menu key / Shift+F10, or the hidden *Desktop menu* button (the page's first
Tab stop) on an empty spot of the desktop opens the shell's own menu (`openCtx` in `apps/devconsole/main.mjs`) where
the pointer or finger is, pulled inside the screen. What is in it comes from the shell (desktop-menu@1,
`desktopMenu()` in `framework/core/desktop-settings.ts`, sent as `desktopMenu` in `GET /api/shell`). It only lists
what works right now:

| Item | When | Command (and voice) |
|---|---|---|
| Appearance › skins (Default first), then Light / Dark / Follow the device, the ones in force ticked | the host has skins | `amberx.appearance.skin` ("desktop skin harbor"), `amberx.appearance.side` ("make the desktop dark") |
| Desktop settings | always | `amberx.desktop.settings` ("desktop settings") |
| All settings | always | `amberx.settings.all` ("all settings") |
| Show a hidden icon › one per hidden icon | an icon is hidden | `amberx.tile.show` ("show rules") |
| Put the desktop back as it was (first press asks, second does it) | the desktop differs from as it was | `amberx.tiles.reset` ("put the desktop back") |
| Fit the windows to the screen | a window is on screen | `amberx.windows.fit` ("fit the windows") |

- A user's menu is built from their own desktop and commands. While Brett is only *looking* at someone's desktop
  there is no menu at all (nothing can be changed there).
- On touch: a hold picks no text, starts no drag, the browser's own long-press menu never shows, and the tap the
  finger lifts into is not a press. It works from pointer events, so it doesn't depend on the WebView firing
  `contextmenu`.
- Escape, Back (one history step while a menu is open, given back when it closes another way), or a press beside it
  closes it. Escape gives the keyboard back to where it was.
- Every right-click menu in the shell got two fixes along the way: it measures its laid-out size, so the pop-in scale no
  longer leaves it a few pixels off the screen's edge, and a submenu with no room on the right opens on the left and
  lifts the menu. On a phone a submenu now opens in place under its item (a later framework rule had been beating the
  narrow layout), and a menu taller than the screen scrolls.

## Files

- `framework/core/desktop-settings.ts`: `desktopMenu()`, `desktopChanged()`, `DESKTOP_RESET_CONFIRM`, `menu()` on the
  running half. Pure; Kotlin twin deferred (Android on hold).
- `framework/core/settings-page.ts`: `pages.desktopMenu()`.
- `apps/devconsole/server/host.ts`: `desktopMenu` in the view (left out while only looking).
- `apps/devconsole/main.mjs`, `index.html`, `desktop.css`: the hold, menu key, the *Desktop menu* button, Back,
  placement inside the screen, phone submenus.
- `apps/devconsole/README.md`: what the menu holds and how to open it.
- Tests: `framework/core/desktop-settings.test.ts` (43 → 68 checks).

## How it was tested

| What | Result |
|---|---|
| `desktop-settings.test.ts`: the menu pure (only what works, ticks, unique ids, every item a command) and live (each item run through the shell, items come and go with the state, voice "fit the windows", a second user's menu is their own) | 68 / 68 |
| `settings-page`, `amberx-skins`, devconsole `host`, `users-desktop`, `desktop-icons`, `page-errors`, `storage-guard` | 130, 98, 245, 65, 70, 38, 41: all pass |
| check-theme, check-controls, check-console-control, check-toolbars, check-chrome-assets, check-json-data-writes | pass |
| `framework-rules check` | 24 of 25. The one failure is plugin-lifecycle reading gitignored local `apps/*/_claude/shared/` copies on this machine, which CI never sees. It is not from this change |
| Real browser: this checkout's host on a throwaway Postgres 16, Chromium at phone (412×915, touch, real held touches), laptop (1440×900) and very wide (2560×1080), light and dark | **154 / 154 checks**: opens at the finger/pointer, stays inside the screen at the edges and with its submenu open, nothing selected on a hold, the lift is not a press, Appearance submenu picks a side and the page restyles at once, Escape / press beside / Back close it (address unchanged), Show a hidden icon brings it back, Put it back asks first then sorts A to Z, Tab → *Desktop menu* → Enter → arrows → Escape returns focus, Shift+F10, Desktop settings opens its dialog, Fit the windows with a window open, no sideways scroll, no page errors; and by voice: desktop settings, all settings, fit the windows, put the desktop back, show rules, make the desktop dark |

`ci-scope tests --run` was not used: for these files it picks the whole 335-test sweep (a `framework/core` test counts
as shared code), which the step rules out. The tests listed above are the ones that cover the changed files.

## Screenshots

| | |
|---|---|
| ![](desktop-menu/phone-light-1-menu.png) Phone, light: hold on an empty spot | ![](desktop-menu/phone-dark-2-appearance.png) Phone, dark: Appearance opens in place |
| ![](desktop-menu/phone-light-5-hidden.png) A hidden icon and a moved one: two more items | ![](desktop-menu/phone-dark-6-reset-asks.png) Put the desktop back: asks first |
| ![](desktop-menu/phone-light-4-edge.png) Held near the edge: pulled inside | ![](desktop-menu/laptop-light-1-menu.png) Laptop, light: right-click |
| ![](desktop-menu/laptop-dark-2-appearance.png) Laptop, dark: Appearance submenu, lifted to fit | ![](desktop-menu/laptop-light-3-picked-dark.png) Dark picked from the menu |
| ![](desktop-menu/laptop-light-7-key-button.png) Keyboard: *Desktop menu* is the first Tab stop | ![](desktop-menu/laptop-dark-8-windows.png) A window open: Fit the windows |
| ![](desktop-menu/wide-light-2-appearance.png) Very wide, light | ![](desktop-menu/wide-dark-4-edge.png) Very wide, dark: at the corner |

## Not done here, said plainly

- **Sandbox and Brett's approval (rule 23):** not run by this step. The branch still needs the sandbox and his Approve.
- **The second, separate review of the running screens (rule 25.9):** not done.
- **The AXF Console Android app** wasn't run on a device (Android is on hold). The hold works from pointer events and
  Back uses one history step, so it should work there, but that's untested on the phone itself.
- **Live click-through** (`clickthrough.test.mjs`) was not extended. It needs the deployed container.
- **Phone Connect (rule 22):** no change needed. Every item is an existing shell command it already reaches by voice.
