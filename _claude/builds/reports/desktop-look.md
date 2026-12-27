# Windows and icons: Close in the corner, sizes you can change, wallpaper, hold a piece to edit it (Dec 27 2026)

Plan p-912962bd. Brett, Dec 26 2026 (voice): "I also want to move the close and minimize buttons and windows all the way
to one side because right now the home button is on the corner, which makes no sense to me ... change the size of the
icons on the desktop. Change the size of the bar at the top that has the X and the minus." And: "definitely wallpaper,
of course." And: "Aren't I supposed to be able to right click stuff and edit it?"

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

**A window's buttons.** Close is in the corner, then Minimize, then Maximize, with nothing outside them. On the left as
it starts, or on the right (they come the other way round so Close is still in the corner); Settings and Pin sit at the
other end. The Home button is gone from that corner: the dock has the way back, so a window's bar shows it only while
the dock can't be seen (it hides by itself, or its Desktop button is off) and the window covers the desktop, and then
next to Settings and Pin.

**The window bar.** Small, Medium (as it was) or Large. Its lights, buttons, the app's tile and its name grow with it.
On a phone every button is at least 44 px whatever is picked. While checking this I found the phone's buttons were 43.7 px
at the default bar before this step. They're 45 px now.

**Desktop icons.** Small, Medium (as they were), Large, Extra large, with or without their names. The grid makes room by
itself (on a phone 5, 4, 3 or 2 to a row). With names off, a screen reader still says each one.

**Wallpaper.** The look's own (as it starts), one plain colour of the look (Accent, Cool, Fresh, Warm, Bold, Soft,
Plain), a gradient of two of its colours (Dawn, Sea, Ember, Dusk, Mist), or a picture of the person's own from their
files on axHub (amberx-files@1). A picture has Fill, Fit or Centre, and every kind but the look's own has how dim (None, A little,
Half, A lot). The same wallpaper for light and dark, or one of each. Colours are the look's tokens by name, so another
skin repaints them. A picture shows from a link that runs out. The link is made again and kept until shortly before
it runs out, so the desktop doesn't load it again on every draw. A picture that left their files shows the look's own
wallpaper and says so where it's picked. On anything but the look's own wallpaper, an icon's name sits on a glass label
of the look, so it reads on any picture. No new store and no file manager: the pictures offered are the ones already in
their files.

**Where it all is.** Desktop settings (made by the framework from the settings list, like the rest of the page):

| Section | Setting | Level | Choices |
|---|---|---|---|
| Desktop | Icon size | Simple | Small, Medium, Large, Extra large |
| Desktop | Names under the icons | Basic | on / off |
| Wallpaper | Preview | Simple | the side worn now, with an icon on it (a phone's dialog covers the desktop) |
| Wallpaper | Wallpaper | Simple | The look's own, A colour, A gradient, A picture |
| Wallpaper | Colour / Gradient / Picture | Simple | per kind; Picture lists the person's own pictures |
| Wallpaper | How it fills the screen | Basic | Fill, Fit, Centre (a picture) |
| Wallpaper | How dim | Basic | None, A little, Half, A lot |
| Wallpaper | A different one for dark | Basic | on: the same settings again for dark |
| Wallpaper | Put the wallpaper back as it was | Simple | asked first |
| Windows | Close, Minimize and Maximize | Simple | On the left, On the right |
| Windows | Window bar | Simple | Small, Medium, Large |

Each one says its default and has its own Reset. Every pick shows as it's made. The desktop's own menu (a hold or a
right-click on an empty spot) has Icon size, Names under the icons and Wallpaper… (which opens Desktop settings with the
keyboard on the wallpaper). Each person has their own: one row in their part of the store on axHub (`desk-look.json`,
desk-look@1), and no row while everything is as it started. While the owner is only looking at somebody's desktop, that
person's picture isn't handed on.

**Edit this.** A hold or right-click on a menu of an app's menu bar, an item of that menu, a nav section or a nav entry
offers Edit this. One press turns edit mode on with that piece picked, and the edit bar shows what can be done to it
(`amberx.edit.this`; by voice "start editing the share section"). A menu item's own menu runs the item too, then Edit
this. A nav entry keeps Open (and a plugin's settings), then Edit this. A list row that has a menu of its own keeps it,
with Edit this at the end, wherever the row is a piece of the app's own screen. No plugin on this console makes its rows pieces yet, so
today that one is wired but not seen.

**Fixed along the way:**

- A settings page's dialog jumped back to the top after every pick. That hit the dock's settings too, and it would have
  made the Wallpaper section unusable. Its scroll is now kept like a page's.
- `appearance.*` and `dock.*` (from the earlier steps) and the new `wallpaper.*` didn't say who may use them
  (amberx-access@1), so the walls proof was red. They are each person's own now.

## Files

- `framework/core/desktop-look.ts` (new): desk-look@1 (`normalizeDeskLook`, `deskLookDiff`, `wallOn`, `shownWall`), the
  Windows / Desktop / Wallpaper settings, and the commands `amberx.window.buttons|bar`, `amberx.desktop.icons|names`,
  `amberx.wallpaper` (`.dark`, `.split`, `.fit`, `.dim`, `.pictures`, `.reset`, `.settings`), all with phrases. Pictures
  come through the file store's own commands (`amberx.files.list`, `amberx.files.link`), as the person asking.
- `framework/core/desktop-settings.ts`: the Wallpaper section and the new settings in Desktop and Windows; the desktop's
  menu items; `look()`.
- `framework/core/settings-page.ts`: `deskLook()`; the Desktop settings row says what it holds.
- `framework/core/amberx-edit.ts`: `edit.this`.
- `framework/core/amberx-access.ts`: appearance, dock, wallpaper are everyone's own.
- `apps/devconsole/server/host.ts`: `deskLook` in the view (no picture while only looking).
- `apps/devconsole/main.mjs`, `desktop.css`: the window bar (order, size, the way back only while the dock can't be seen),
  icon sizes and names, the wallpaper (data attributes painted from the look's tokens; a picture is an image behind the
  desktop), the preview, Edit this in the menu bar, menu items, nav sections and entries and row menus; a settings
  dialog keeps its scroll.
- `apps/devconsole/README.md`: the section and its voice table.
- `framework/cli/ci-checks.mjs`: `desktop-look-test`.
- Tests: `framework/core/desktop-look.test.ts` (new, 68 checks); `amberx-edit.test.ts` (+4, Edit this);
  `desktop-settings.test.ts` (the menu's new items); `walls-proof.test.ts` (a user's shell is now at most 140 commands
  and under a third of the owner's, because the desktop's own settings are each person's own).

## How it was tested

| What | Result |
|---|---|
| `desktop-look.test.ts`: what's kept and read back, the settings, the menu, every command by args and by voice, pictures from a file store (only ready images, A to Z), a kept link, a picture with no large version, one that isn't theirs, one that left, the dark side's own, no file store, a second person, nothing handed on while looking | 68 / 68 |
| `amberx-edit.test.ts` with Edit this (off → on with the piece picked; another piece; a piece that isn't there; by voice) | 134 / 134 |
| Every CI check whose paths cover the changed files (85 picked by `ci-checks.mjs`) | **80 pass.** The others aren't from this change: `check-settings-open` and `plugin-lifecycle` (rule 8 in `framework-rules check`) read gitignored local `apps/*/_claude/shared/` copies CI never sees; the three `console-server-test-*` are the old console's and need `python`, which this machine lacks; `init-templates` got picked only because `ci-checks.mjs` changed, and my local runner can't run its multi-line script |
| Of those: walls proof (real host, Postgres 16, file service) | 365 / 365 (it was red before this step: see above) |
| host 245, desktop-settings 68, desktop-dock 84, dock-windows 15, desktop-icons, users-desktop, settings-page, hub-service, rule-voice-commands, check-theme, check-controls, check-json-data-writes | pass |
| check-console-control, check-toolbars, check-chrome-assets, page-errors | pass |
| `framework-rules check` | 24 of 25; the one is the local `plugin-lifecycle` copy above |
| Real browser: this checkout's host on a throwaway Postgres 16 plus a real file service with two pictures uploaded, Chromium at phone (390×844, touch), laptop (1440×900) and very wide (2560×1080), light and dark | **29 / 29** (below) |

The browser run: as it starts, Close is first in the top-left corner and no Home is in the bar. The desktop's menu has
Icon size, Names and Wallpaper…, and Large from it shows at once. Wallpaper… opens Desktop settings on the wallpaper.
A gradient shows at once, and the dialog stays where it was scrolled. A picture lists both pictures and loads its large
version from axHub, and the preview shows it too. On the right, Close is in the top-right corner. Large is taller and
small is slimmer than medium. On a picture, an icon's name sits on a label. Extra large icons are 1.6× and the names go
from sight but stay in the label. Edit this works on a nav entry, a menu of the menu bar and a menu item, each picking
that piece. In dark, the dark side wears its own wallpaper and light keeps the picture. On the phone, every window
button is ≥ 44 px at small, medium and large. With the dock hiding, the way back sits with Settings and Pin. Small,
large and extra large icons all fit the width. No page errors.

## Screenshots

| | |
|---|---|
| ![](desktop-look/laptop-light-1-buttons-left.png) As it starts: Close in the corner, no Home | ![](desktop-look/laptop-light-2-desktop-menu-icon-size.png) The desktop's menu: Icon size |
| ![](desktop-look/laptop-light-3-wallpaper-settings.png) Wallpaper…: Desktop settings at the wallpaper | ![](desktop-look/laptop-light-4-gradient-picked.png) A gradient, picked (the dialog stays put) |
| ![](desktop-look/laptop-light-5-picture-settings.png) A picture from their files | ![](desktop-look/laptop-light-6-windows-section.png) Windows: buttons on the right, large bar |
| ![](desktop-look/laptop-light-7-right-large-picture.png) Close in the top-right corner, large bar, picture wallpaper | ![](desktop-look/laptop-light-8-small-bar.png) Small bar |
| ![](desktop-look/laptop-light-9-xl-no-names-dim.png) Extra large icons, no names, dimmed gradient | ![](desktop-look/laptop-light-10-small-icons.png) Small icons |
| ![](desktop-look/laptop-light-11-nav-entry-edit-this.png) Right-click a nav entry: Edit this | ![](desktop-look/laptop-light-12-edit-mode-picked.png) Edit mode on, that entry picked |
| ![](desktop-look/laptop-light-13-menubar-edit-this.png) A menu of the menu bar: Edit this | ![](desktop-look/laptop-light-14-menu-item-edit-this.png) A menu item: the item, then Edit this |
| ![](desktop-look/laptop-dark-1-dark-wallpaper.png) Dark wears its own wallpaper | ![](desktop-look/laptop-dark-2-wallpaper-both-sides.png) Wallpaper (light) and (dark) |
| ![](desktop-look/laptop-dark-3-window-right.png) Dark, buttons on the right | ![](desktop-look/wide-light-1-picture-large-icons.png) Very wide, picture, large icons |
| ![](desktop-look/wide-dark-1-gradient-right.png) Very wide, dark, Sea gradient | ![](desktop-look/phone-light-1-desktop.png) Phone, as it starts |
| ![](desktop-look/phone-light-2-window-medium.png) Phone window, medium bar | ![](desktop-look/phone-light-3-window-small.png) Small bar: still a finger's size |
| ![](desktop-look/phone-light-4-window-large-right.png) Large bar, buttons on the right | ![](desktop-look/phone-light-5-dock-hidden-home.png) Dock hiding: the way back is in the bar |
| ![](desktop-look/phone-light-6-icons-small.png) Small icons, 5 to a row | ![](desktop-look/phone-light-6-icons-large.png) Large, 3 to a row |
| ![](desktop-look/phone-light-6-icons-xlarge.png) Extra large, 2 to a row | ![](desktop-look/phone-light-7-settings-preview.png) Phone: the preview in Desktop settings |
| ![](desktop-look/phone-dark-2-desktop-colour.png) Phone, dark, a colour dimmed a little | ![](desktop-look/phone-dark-3-windows-settings.png) Phone, dark: Windows settings |

## Not done here, said plainly

- **Sandbox and Brett's approval (rule 23):** this step didn't run it. The branch still needs the sandbox and his Approve.
- **The second, separate review of the running screens (rule 25.9):** not done.
- **A hold with a real finger** on a menu, nav entry or section: Android Chrome turns a long press into the same
  right-click event the browser run used, and the window title bar and nav entries already rely on that. It wasn't
  tried on a phone (no device here), and iPhone Safari doesn't send that event.
- **No tile fit for a picture.** The step asked for fill and fit; Centre is there too. Tiling was dropped: the page may
  not set an inline style, and an image can't tile.
- **"Wallpaper blue" isn't understood.** Every skin has its own colours, so voice takes the look's own names (Accent,
  Cool, Fresh, Warm, Bold, Soft, Plain) and says them when it hears a hue.
- **Edit this on list rows** is wired, but no plugin here makes its rows pieces of its screen yet, so nobody sees it today.
- **Phone Connect (rule 22):** no change needed. Every new action is a shell command with phrases, which it already
  reaches by voice.
- **Live click-through** (`clickthrough.test.mjs`) wasn't extended: it needs the deployed container.
