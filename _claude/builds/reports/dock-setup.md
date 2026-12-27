# Hold down on the dock to set it up: icons, size, behaviour, animations (Dec 27 2026)

Plan p-912962bd. Brett, Dec 26 2026 (voice): "I want to be able to hold down on the navigation menu at the bottom and
configure that, like the icons, the behavior, animations. Like if you can have multiple the same window open … I want
to be able to change the size of the icons in the nav menus."

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

**The dock's menu.** A hold (half a second, touch or pen) or a right-click on the dock, or the menu key on one of its
buttons, opens its menu upward from the dock's top edge, never over the dock: Icon size (Small / Medium / Large, the
one in force ticked), Hides by itself (a switch), Animations (Off / Light / Full), Desktop buttons (Desktop, Edit,
Skins, Settings, each a switch), Same window more than once (a switch), then Dock settings and, only when something
differs, Put the dock back as it was (first press asks). Only what works is offered: the last way back is not offered
for taking off, and a host without edit mode or skins offers only its own buttons.

**An app's menu on the dock.** A hold or right-click on one icon: Open (Show when open), Windows (n) when it has more
than one, New window where it can be, Pin or Unpin (not for an app with no icon), Close (Close this one, plus Close all
n, asked first, when there are several).

**Dock settings** is the Dock section of Desktop settings (desktop-settings@1, made by the framework's settings page
with the level toolbar, search, what differs and reset):

| Setting | Level | Choices |
|---|---|---|
| Icon size | Simple | Small, Medium, Large; changes on the dock as it is picked |
| Desktop button / Edit button / Skins button / Settings button | Simple | on or off; Desktop and Settings never both off (the second is locked and says why) |
| Where the buttons sit | Basic | At the start, At the end |
| Order on the dock | Basic | the buttons among themselves and the pinned apps among themselves, To the front / To the end |
| Spacing | Basic | Tight, Normal, Roomy |
| Always there or hides | Basic | Always there, Hides by itself (pointer or finger at the bottom edge brings it back; windows get the whole height while it hides) |
| Animations | Basic | Off, Light, Full; none at all when the device asks for less motion |
| Same window more than once | Basic | off at first; names the apps it is never offered for |
| Pinned in the dock (one per app) | Simple | as before |
| Put the dock back as it was | Simple | asked first; what is pinned stays |

Each one has a Reset to its default and says what the default is. The settings stay reachable whatever is hidden: a
hold on an empty spot of the desktop (Desktop settings) and "dock settings" by voice. Each person has their own dock:
one row in their own part of the store on axHub (`dock-prefs.json`, dock-prefs@1), none while it is as it started.

**The same window more than once.** With the switch on, New window (the icon's menu, the window title bar's menu, or
"new notes window") opens another window of an app or plugin. Windows are keyed per window: the first keeps the app's
id (so every address inside it is where it was), the next are `<app>--2`, `<app>--3`, at most 9. A new window starts on
the page of the window it came from, then keeps its own: which page (the app registry keeps the page per window), the
scroll (kept per window across redraws) and what is typed in its fields (kept per window). Data and settings are the
app's, shared. The dock shows one icon with the count (a badge of its own, `badge:amberx.dock-count`, and said in the
label); a press lists the windows ("Sandbox", "Sandbox 2"), the one picked comes to the top. Turning the switch off
leaves open windows alone.

**Apps that cannot run twice** say `"single": true` in their manifest (new key in amberx-app@1 and the plugin
contract) and are never offered New window. On this host: **Build Studio, Rules and Users**. Their open item, their
dialogs and their typed drafts (Rules' `edit.type`, Build Studio's `plan.type`, Users' add-person dialog with its
one-time password) are held by the plugin for the person, not per window, so a second window would show and change
the very same thing. Sandbox, Pipeline and Phone Connect may be open twice.

## Files

- `framework/core/amberx-desktop.ts`: window keys (`windowKey`, `keyParts`), dock items carry their windows and
  `single`, the workspace names the window on top; dock-prefs@1 (`normalizeDockPrefs`, `withDockButton`,
  `dockButtonLocked`, `moveDockButton`, `movePin`); commands `amberx.window.new`, `amberx.window.show`, `amberx.pin.move`.
- `framework/core/amberx-shell.ts`: windows keyed per window; New window (only when allowed, never for `single`, at
  most 9); window commands take `window` (a key) as well as `app`; Close all; `state()` names the window on top;
  `window.opened` / `window.closed` events.
- `framework/core/desktop-dock.ts` (new): the dock's menu, an icon's menu, the Dock section, and the `amberx.dock.*`
  commands with phrases.
- `framework/core/desktop-settings.ts`, `settings-page.ts`: the Dock section, `dock()` view.
- `framework/core/amberx-apps.ts`, `amberx-plugin-contract.ts`, `amberx-plugin-loader.ts`, `AMBERX-PLUGIN-CONTRACT.md`:
  `single`, and the page kept per window.
- `framework/core/engines/console-assets.mjs`: `badge:amberx.dock-count` in the badge map, held by the dock.
- `apps/devconsole/server/host.ts`: `dock` in the view (prefs only while looking at someone's desktop); each window's
  own page by its key.
- `apps/devconsole/main.mjs`, `desktop.css`, `index.html`: the dock drawn from its settings, the hold and right-click
  menus, the window list, the hiding dock and its edge strip, scroll / typed text / focus kept per window, menus that
  open upward, submenu items keep the tick column.
- `apps/devconsole/plugins/{build-studio,rules,users}/plugin.json`: `"single": true`.
- `framework/cli/ci-checks.mjs`: `desktop-dock-test`, `devconsole-dock-windows`.
- Tests: `framework/core/desktop-dock.test.ts` (84 checks), `apps/devconsole/server/dock-windows.test.ts` (15 checks);
  `amberx-shell.test.ts` / `amberx-auth.test.ts` updated for `state().window`.

## How it was tested

| What | Result |
|---|---|
| `desktop-dock.test.ts`: what is kept and read back, the way back, menus (only what works), the Dock section, every command by args and by voice, New window allowed / refused / single / at most 9, the dock grouping, each window its own page, a second person's dock | 84 / 84 |
| `dock-windows.test.ts`: the real Dev Console plugins: which run in one window, two Sandbox windows each with their own page and address, one dock icon with both, New window only where it can, by voice | 15 / 15 |
| The 103 CI checks whose paths cover the changed files (`ci-checks.mjs`) | 97 pass. Of the 6 others: `devconsole-host` (inline style) and `asset-map-rules-test` (the new badge) were mine and are fixed (245 / 245, 15 / 15). `check-settings-open` and `plugin-lifecycle` read gitignored local `apps/*/_claude/shared/` copies on this machine that CI never sees; the three `console-server-test-*` are the old console's and need `python`, which this machine lacks. None of these is from this change |
| `framework-rules check` | 24 of 25; the one is the same local `plugin-lifecycle` copy as above |
| check-theme, check-controls, check-console-control, check-toolbars, check-chrome-assets, check-json-data-writes, page-errors | pass |
| Real browser: this checkout's host on a throwaway Postgres 16, Chromium at phone (360×780 and 412×915, touch, real held touches), laptop (1440×900) and very wide (2560×1080), light and dark, and with the device asking for less motion | **39 / 39** (below) |

The browser run: right-click opens the dock's menu above the dock; Large / Small change the icons at once and every
target stays ≥ 44 px; the switch from the menu is kept on axHub; Sandbox's menu offers Show, New window, Pin, Close;
New window opens "Sandbox 2"; one icon with the count 2, said in its label; a press lists both windows and the one
picked comes to the top; both windows come back after a reload; Build Studio's menu has no New window; Dock settings
opens Desktop settings at the Dock section with every setting, the keyboard on the icon size in force; Desktop off,
Settings refused and not offered; hides by itself (out of sight, windows get the whole height, the pointer at the
bottom edge brings it back, it goes again when the pointer leaves); animations off and reduced motion move nothing;
buttons at the end put the apps first; very wide: centred and whole; narrow phone with large icons: every desktop
button whole on screen; a held touch opens the menu and the lift is not a press; the menu is inside the screen; a
submenu pick by touch; a hold on an icon opens its menu; a tap on the bottom edge brings a hidden dock up; voice
"make the dock icons small" shrinks them on screen; no page errors.

`ci-scope tests --run` was not used: for this branch it picks the whole 335-test sweep (a workflow file counts as
shared code), which the step rules out. The tests above are the ones that cover the changed files.

## Screenshots

| | |
|---|---|
| ![](dock-setup/laptop-light-1-dock.png) Laptop, light: the dock | ![](dock-setup/laptop-light-2-menu-size.png) Right-click: the dock's menu, Icon size |
| ![](dock-setup/laptop-light-3-large.png) Large picked | ![](dock-setup/laptop-light-3b-small.png) Small picked |
| ![](dock-setup/laptop-light-4-app-menu.png) Sandbox's menu: New window | ![](dock-setup/laptop-light-5-two-windows.png) Two Sandbox windows, one icon with 2 |
| ![](dock-setup/laptop-light-6-window-list.png) A press lists the windows | ![](dock-setup/laptop-light-7-dock-settings.png) Dock settings |
| ![](dock-setup/laptop-light-8-dock-settings-more.png) Dock settings, further down | ![](dock-setup/laptop-light-9-way-back.png) Desktop off: Settings is not offered |
| ![](dock-setup/laptop-light-10-hidden.png) Hides by itself: the handle at the edge | ![](dock-setup/laptop-light-11-revealed.png) The pointer at the edge brings it back |
| ![](dock-setup/laptop-light-12-end-roomy.png) Buttons at the end, roomy | ![](dock-setup/laptop-dark-1-menu-animations.png) Laptop, dark: Animations |
| ![](dock-setup/laptop-dark-2-window-list.png) Dark: the window list | ![](dock-setup/wide-dark-1-dock.png) Very wide, dark |
| ![](dock-setup/wide-light-1-large.png) Very wide, light, large | ![](dock-setup/phone-light-1-large.png) Narrow phone, large: nothing cut off |
| ![](dock-setup/phone-light-2-hold-menu.png) Phone: hold on the dock | ![](dock-setup/phone-light-3-size-submenu.png) Icon size opens in place |
| ![](dock-setup/phone-light-4-icon-menu.png) Hold on an icon | ![](dock-setup/phone-light-5-hidden.png) Hidden: the edge strip |
| ![](dock-setup/phone-light-6-revealed.png) A tap on the edge brings it up | ![](dock-setup/phone-dark-1-window-list.png) Phone, dark: three windows listed |
| ![](dock-setup/phone-dark-2-dock-settings.png) Phone, dark: Desktop settings | |

## Not done here, said plainly

- **Sandbox and Brett's approval (rule 23):** not run by this step. The branch still needs the sandbox and his Approve.
- **The second, separate review of the running screens (rule 25.9):** not done.
- **Build Studio, Rules and Users can't be opened twice yet.** Making them would mean each keeps its open item,
  dialogs and drafts per window (the screen command is already handed the window's key as `window`). Written down for
  Brett, not started (rule 26).
- **The AXF Console Android app** wasn't run on a device (Android is on hold). The hold works from pointer events like
  the desktop's own menu, so it should work there, but that's untested on the phone itself.
- **The count badge in dark** uses the framework's own badge colours (muted on the raised surface); it reads, but it is
  quiet. Restyling it is the badge asset's job (it's in the badge map now), not this page's.
- **Live click-through** (`clickthrough.test.mjs`) was not extended: it needs the deployed container.
- **Phone Connect (rule 22):** no change needed. Every new action is a shell command with phrases, which it already
  reaches by voice.
