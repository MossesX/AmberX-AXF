# Every desktop window on the window library: floating, banner title bar, no Where it opens

Build p-e33c2e88, step s-064075c8. Jan 1 2027. Rules version d28-b55a7c63 (the framework's shipped defaults).

Asked for by Brett, Dec 31 2026 (voice): "right now they just fill up the whole screen. The whole desktop. I want
them to be resizable and floating." And: "we don't even need it to open as its own app. Just go full screen with a
window."

## What is there now

- **One way a window is drawn.** Every app and every plugin opened on the new desktop is a window of the framework's
  window and dialog library (`framework/libs/windows`). The desktop's own frame, title bar, window buttons, tab
  strip and dialog-for-a-window code is gone from `apps/devconsole/desk/windows.mjs` (and `window-place.mjs` with it).
- **It floats.** A window opens at a size that fits the screen it is on, with the desktop showing around it, on a
  phone too. Never maximized by itself. Drag it by its title bar; resize it from every edge and corner; mouse, touch
  and pen. Several float over each other, a tap brings one to the front, a new one opens a little to the side.
- **Full screen.** The Maximize button (always there, on a phone too) and a double tap on the title bar. It covers
  the whole screen, the dock included, with the same banner and a Desktop button on it. The same button, Back or
  Escape brings the window back to the size and place it had.
- **Remembered on axHub.** Size, place and full screen, per app, per person and per screen size: one row in the
  shell's own part of the signed-in person's store (`window-places.json`). After a reload, and after the shell
  started again, a window opens where it was left. Turning the phone or a smaller screen brings every window back
  into view.
- **One banner title bar.** The app's tile and name, the clock, the gear (its settings page) and Pin, as the title
  bar asset says; on a narrow window what does not fit goes into the bar's More menu, which is the desktop's own
  menu. The buttons a bar had before (settings, pin) work as before.
- **Where it opens is gone** from the window code: `opensInOf`, the tab strip and the dialog way of drawing a window.
  A choice saved before is read by nobody and breaks nothing.
- **The page's name** follows the window in front (`setFront` on every open, close, focus and screen change) and
  says Desktop when none is open.
- **By voice**, from anywhere: "full screen notes", "put notes back", "make notes bigger / smaller", "move notes
  left / right / up / down", and Maximize. They are commands of the shell now; the page that draws the window does
  the move.

## How it is put together

| Piece | Where | What it does |
| --- | --- | --- |
| The library on the page | `/windows.mjs`, the library's stylesheet after `/desktop.css` | The host bundles `framework/libs/windows` into one module and serves it (brought in with the dialogs step, s-b71953a4, which runs beside this one). One copy, imported once in `main.mjs` |
| The desktop's windows | `apps/devconsole/desk/windows.mjs` | The page's one layer for windows and dialogs (`windowsLayer`), what the shell and the library tell each other, places kept on axHub, what is inside a window |
| The view | `apps/devconsole/desk/view.mjs` | Hands the open windows to `drawWindows`; what is over the windows (menus, dialogs, settings pages) goes through `putOverlays` |
| The shell | `framework/core/amberx-shell.ts` | `amberx.window.place` keeps a place; `workspace.places` hands them back; the eight window moves are its commands and are passed on to the page (`workspace.asked`) |

Who says what: the shell says which windows are open, put away and on top; the library says where a window is on
this screen and how big; axHub keeps where each was left.

One layer: the dialogs step made a layer of its own for the desktop's dialogs. This step brought that step's
commits in and made the two one (`deskWindowLayer()` in `desk/page.mjs` hands out `windowsLayer()`), so the library
is on the page once and a dialog and a window know of each other (Escape and Back close the dialog first).

## Tests

- `apps/devconsole/floating-windows.clickthrough.test.ts`: the real host and page in a real browser, phone (412x915)
  and wide (1440x900), each by touch and by mouse: **207 checks, all pass**. Open, drag, resize from all eight
  handles, full screen and back (button, double tap, Escape, Back), size and place after a reload and after the
  shell started again, three windows, turning the screen, Maximize there on a phone, every app and a plugin in a
  floating window with one banner, a saved Where it opens breaks nothing, by voice, the page's name.
- `framework/core/amberx-shell.test.ts`: 238 pass (19 new: places kept and read back, refused when wrong, the moves).
- `apps/devconsole/server/host.test.ts`: 317 pass. `apps/devconsole/page-errors.test.mjs`: 38 pass.
- `apps/devconsole/desk-dialogs-fields.clickthrough.test.ts` (the dialogs step's own, on the shared layer): 57 pass.
- `framework/libs/windows/windows.test.ts`: 344 pass. `framework/core/desktop-tabname.test.ts`: 47 pass.

## What the real browser found, and what was changed

1. The handles on the four sides were 22 px thick on a touch screen: too thin for a thumb. Now they are a finger's
   size, like the window's own buttons (the library's stylesheet).
2. On a phone the bar's More button, the gear and Pin were 23 px: the size they should have had was set where only
   the window's own buttons could read it. Now every button of the bar is a finger's size there (the library's
   stylesheet).
3. With a thumb-size handle the little mark of the corner a window is pulled by was drawn away from the window, over
   the dock. It stays at the window's corner now.
4. The host's own tests had been ending early with no result and exit 0 since the tab names step (the stand-in
   page had no `MutationObserver`; with the dialogs step it also had no `/windows.mjs`), which hid that the tab's
   picture named two look tokens in the page's script. The stand-in has both now, and the picture reads its
   colours from a tile of the right tone instead: the script names no token.

## Pictures (the real desktop, starter skin)

| | |
| --- | --- |
| 1. Phone: a window opens floating ![](floating-windows/shots/phone-touch-1-open.png) | 2. Phone: full screen, the dock under it ![](floating-windows/shots/phone-touch-2-full-screen.png) |
| 3. Phone: three windows ![](floating-windows/shots/phone-touch-3-three-windows.png) | 4. Phone turned on its side ![](floating-windows/shots/phone-touch-4-turned.png) |
| 5. Wide, dark: a window opens floating ![](floating-windows/shots/wide-mouse-1-open.png) | 6. Wide, dark: three windows ![](floating-windows/shots/wide-mouse-3-three-windows.png) |
| 7. Wide, dark: full screen ![](floating-windows/shots/wide-mouse-2-full-screen.png) | 8. Wide, dark: a smaller screen, every window in view ![](floating-windows/shots/wide-mouse-4-turned.png) |

## Known, and left for the step or build that owns it

- On a phone-wide window the app's name gives way to its tile alone before the clock goes into More: that order is
  the title bar piece's (`framework/core/desktop-titlebar.ts`). The name is on the window's label, in the dock and
  in the page's name.
- The shell still works out a rectangle for every window and still "maximizes" one that does not fit a small screen
  (`amberx.windows.fit`, `openNew` in `amberx-shell.ts`). Nothing reads either any more; taking them out of the
  shell and its tests is a clean-up of its own.
- Inside a window the framework's own narrow-screen rules still key off the screen (`data-fx-narrow`). The window
  says how wide it is (`data-axf-window-width`, and it is a container named `axf-window`); the nav of an app already
  goes on top in a phone-wide window. Moving the rest of the stylesheet's narrow rules onto the window's width is a
  framework stylesheet change.
- A move asked by voice shows on an open desktop page at its next draw, like every other command said from
  somewhere else: the page does not ask the shell by itself while nothing on it moves.
- The other click-throughs that open a window (`skins*.clickthrough.test.ts`, `tips`, `widgets`) still find it by
  `.fx-window`, which the library's frame keeps; two lines of `skins-prove` read `data-amberx-buttons` off the old
  bar and want the new bar's own mark. They are not in CI.

## Files outside the step's list, and why

- `apps/devconsole/desk/view.mjs`: it called `opensInOf` and drew the tab strip; it hands the windows over now.
- `apps/devconsole/main.mjs`, `desk/README.md`: the import names one more thing of the library; the list of parts.
- `apps/devconsole/desk/window-place.mjs` (removed): the old way a window was placed; nothing calls it.
- `apps/devconsole/desk/page.mjs` (one function, `deskWindowLayer`): the dialogs' layer is the windows' layer.
- `framework/core/amberx-shell.ts` and its test: places have to be kept on axHub and the moves have to be reachable
  by voice; both are the shell's.
- `framework/libs/windows/windows.css`: findings 1 to 3 above.
- `apps/devconsole/server/host.test.ts`, `page-errors.test.mjs`, `desk/tab-name.mjs`,
  `framework/core/desktop-tabname.test.ts`: finding 4; the host's check on where a window is placed reads the
  library now; the page test has a stand-in for `/windows.mjs`.
- Everything else in this branch that is not listed here came with the dialogs step's commits (its own report:
  `_claude/builds/reports/desk-dialogs-fields.md`).
