# Window and dialog library (framework/libs/windows)

Build p-e33c2e88, step s-c5861389. Jan 1 2027. Rules version d28-b55a7c63 (the framework's shipped defaults).

Asked for by Brett, Dec 31 2026 (voice): make the desktop's windows and dialogs a library, so every app has the same
title bar banner; it stays an asset, it is not static, and "I can put whatever information in it I want per app."
And: "right now they just fill up the whole screen. I want them to be resizable and floating." "Just go full screen
with a window."

## What is there now

- **The library**: `framework/libs/windows` (`ai.amberx.axf.windows`, library@1, described like the skins library).
  `index.ts` says at its top what it exports and how a page uses it. One call, `createWindows(options)`, gives a page
  the layer its windows and dialogs are drawn in: `open`, `dialog`, `run` (commands), `back`, `refit`.
- **No second engine, no second title bar**: the geometry is `framework/core/engines/windows.ts` as the floating step
  left it (its `WindowManager`), and the bar is drawn once by `framework/core/desktop-titlebar.ts`.
- **Still assets**: a new asset type `window-frame` (the new desktop's own, with its schema, its map in the map of
  maps and its default settings interface), `framework/assets/window-frame/default.json`, and
  `framework/assets/dialog/default.json` (tagged so it is not baked into the older apps). An app uses the default of
  each or names another in its manifest (`titleBar.asset`, `window.frame`, `dialog`).
- **The stylesheet**: `framework/libs/windows/windows.css`. Layout and the skin's tokens only (title bar, window
  buttons and window edge parts of every skin, light and dark). It goes after `framework/ui/axf.css`.
- **The check**: `framework/spec/check-window-frame.mjs` fails an app or plugin on the new desktop that draws a window
  frame, a title bar or a dialog of its own, by file and line. It passes the 8 there today. In CI as `window-frame`.
- **The tests**: `framework/libs/windows/windows.test.ts`, 344 checks. In CI as `windows-library`.

## What it does

| Asked | How it is shown |
| --- | --- |
| A window opens floating, fits the screen, desktop around it, on a phone too; never maximized by itself | test (stand-in and real browser), pictures 1 and 2 |
| Drag by the title bar; resize from every edge and corner; mouse, touch and pen | test: all 8 edges, mouse and touch, phone and wide; real mouse and real touches in the browser |
| Several windows; a tap brings one to the front; a new one opens a little to the side | test, pictures 3 and 4 |
| Full screen: the maximize button (always there, on a phone too), a double tap on the title bar; covers the dock; the button, Back or Escape brings it back | test, pictures 5 and 6 |
| Size, place and full screen kept per app, per person, per screen size; never lost off the screen | test: a real reload in the browser; turning the phone (picture 9) |
| A smallest size per app; inside, an app follows the width of its window | test: the body is a container named `axf-window`; a line hidden in a narrow window shows in a wide one on the same screen |
| Voice: bigger, smaller, left, right, full screen, put it back | test: `registerWindowCommands`, each with an address and phrases, run by name |
| Dragging and resizing never select text, scroll the page behind or press what is under the finger | test: measured in the real browser after a real drag and a real resize |
| A live value changes in the title bar while a menu is open and the menu stays open | test (stand-in and real browser) |
| Two apps show different things | test |
| A dialog opens, closes with Escape and Back, goes back to where he was, keeps what was typed when the page behind updates | test, pictures 7 and 8 |
| The window buttons are never pushed off or covered | test at 280, 320, 480 and 900 px; in the browser each is on top at its own middle and a finger's size on a phone |

## What the real browser found, and what was changed

1. The handles to resize by lay over the window's top corners, so a corner handle covered Close on a phone. Now the
   handles lie outside the window and under it: they cover nothing of it.
2. A dragged window snapped to the bottom of the screen, under the dock. Now it snaps to the room above the dock.
3. On a phone a new window opens 15 px to the side of the last, and the front window's handle lay over that strip, so
   a tap on the window behind did nothing. Now a tap on a handle that did not pull it goes to what is under it.
4. Escape on a dialog was reported to the app as Back. Now it says Escape.

## Pictures (the library itself, in a real browser, starter skin)

| | |
| --- | --- |
| 1. Phone, light: a window opens floating ![](windows-library/shots/phone-light-1-open.png) | 2. Wide, light: the same ![](windows-library/shots/wide-light-1-open.png) |
| 3. Phone, light: three windows ![](windows-library/shots/phone-light-3-three-windows.png) | 4. Wide, dark: three windows ![](windows-library/shots/wide-dark-3-three-windows.png) |
| 5. Phone, dark: full screen, the dock under it ![](windows-library/shots/phone-dark-4-full-screen.png) | 6. Wide, light: full screen ![](windows-library/shots/wide-light-4-full-screen.png) |
| 7. Phone, dark: a dialog, typed words kept ![](windows-library/shots/phone-dark-5-dialog.png) | 8. Phone, light: the same ![](windows-library/shots/phone-light-5-dialog.png) |
| 9. Phone turned on its side: every window back in view ![](windows-library/shots/phone-dark-6-turned.png) | 10. Wide, light: three windows ![](windows-library/shots/wide-light-3-three-windows.png) |

The page in the pictures is the test's own (a page of text behind, a bar standing in for the dock). What Brett sees
on the desktop does not change in this step: the desktop is moved onto the library by the next steps.

## Not in this step

- The desktop still draws its own windows and dialogs (`apps/devconsole/desk/windows.mjs`, `windows.css`,
  `pageDialog` in `page.mjs`) until the next steps move it onto the library. Those files were read, not changed.
- The desktop's page is plain JavaScript served as it is and the library is TypeScript: the step that moves the
  desktop has the host bundle `framework/libs/windows/index.ts` into one module (the test does exactly that with
  esbuild, so it is proven to bundle) and serve `windows.css`.
- The Library Manager is not built on AmberX yet; the library lists its three settings for it.
- Kotlin twin deferred (Android on hold): recorded in `framework/spec/PORTING.md`.

## Files outside the step's list, and why

- `framework/schemas/asset-types.amberx.json`, `framework/schemas/json/window-frame.schema.json` (generated),
  `framework/assets/settings/default-window-frame.json`, `framework/core/engines/console-assets.mjs` and `.d.mts`:
  a new asset type is not valid without its registry entry, schema, default settings interface and map (rule 19).
- `framework/libs/windows/windows.css`: the frame's layout (title bar slots, handles, full screen, the container).
- `framework/cli/ci-checks.d/windows-library.json`, `window-frame.json`: so CI runs the tests and the check.
- `framework/spec/PORTING.md`: the deferred Kotlin twin.
- Removed `framework/templates/react-ts/src/views/RulesProbe.tsx`: a test's throwaway file (a red colour on purpose)
  that the Icons step's commit caught by accident; it made the token rule's check red for the whole build.
