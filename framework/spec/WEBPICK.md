# webpick@1: a page's own pickers in an overlay WebView

Brett, Dec 26 2026 (voice): "none of the drop-down menus work, just like the other thing" (the other thing: the page's
own `alert` / `confirm` / `prompt`, fixed in the console app as `JsDialogs`).

## Why they did nothing

An Android WebView draws a page's `<select>` list, its date and time pickers and a `<datalist>`'s suggestions as
dialogs and popups of its own, and it can only do that while an **activity** shows it. Both apps make their WebViews
for windows that have none: Phone Connect's bubble panel and pop-up cards (`ConsoleOverlay.webView`, application
context, `TYPE_APPLICATION_OVERLAY` windows) and the console app's floating full screen (`WebHost`, whose context
wrapper points at the overlay service while the overlay shows the pages). There a tap on any of them did nothing.
(Read from the code and Chromium's behaviour; the build host has no phone or emulator, so it was not watched on a
device. The table is every place a page's picker can sit in those windows.)

| Where | What failed |
| --- | --- |
| Phone Connect, bubble panel (the console's overlay page in page mode: notifications, approvals and whatever else it shows) | every `<select>`, date / time field, datalist |
| Phone Connect, pop-up cards | the same |
| Console app, floating full screen (desktop or old console) | the same; the desktop's own drop-downs (dropdown@1) were already drawn in the page and worked |
| Menus a page draws itself (HTML) | worked; still do (walked) |
| Console app, ordinary screen (activity) | worked with the phone's own list; unchanged |

## What happens now

One script, one copy for both apps: `framework/android/webpick/assets/axf-webpick.js`, made by
`node framework/cli/webpick-bundle.mjs` from `framework/core/dropdown.mjs` + `framework/core/webpick.mjs` and the
`fx-pick` rules of `framework/ui/axf.css`. The apps add `framework/android/webpick/{java,assets,test}` to their source
sets; `ai.amberx.axf.webpick.WebPick` injects it in `onPageFinished` and switches it with `WebPickRules.standIn`:
**on while no activity shows the page, off in an activity**.

On, a tap, a key (Enter, Space, F4, Alt+arrows) or the page's own `showPicker()` on one of these opens the framework's
drop-down (dropdown@1) instead, drawn in the page, in the page's theme (its `--fx-*` tokens), over everything:

| Control | Opens as |
| --- | --- |
| `<select>` | the list: every choice, groups headed, disabled ones shown and never picked, the current one marked; a long list scrolls, opens on the current choice, is a sheet on a phone, and has a search box when the window takes typing |
| `<select multiple>` | the list of many: each pick adds or takes out, Done or a tap outside closes |
| `date`, `month`, `week` | the month to tap a day in (min / max kept); month and week take the day's month / ISO week |
| `time` | the list of times, every `step` (none = 15 minutes), between min and max, 12 or 24 hours as the phone says; a time between steps stays in the list, marked |
| `datetime-local` | the month, then the times |
| `<input list>` | the suggestions for what is typed, under or over the field; the field keeps the focus and the keyboard |

A pick sets the control's value through the setter a page's framework listens behind and sends `input` then `change`,
as a pick in the phone's own list does (once each; the stand-in's own field sits in a closed shadow root so nothing of
its own reaches the page). A pick, a tap outside, a second tap on the control, Escape or Back close it; the focus goes
back to the control. Choices are at least 44 px tall on a touch screen.

- **Back:** the console app asks `WebPick.back` first (an open list closes, Back is used up), then the page as before.
  Phone Connect's windows take no keys, so a tap outside or folding the panel (`WebPick.close`) closes it.
- **Typing:** Phone Connect's windows take no typing (`keys: false`): long lists get no search box there.
- **Older pages:** a page whose stylesheet has no drop-down rules gets the bundle's copy, added through the CSSOM so a
  strict CSP (`style-src 'self'`) does not drop it.
- **Off** (an activity): nothing is taken; the phone's own list, as before.

## API (on the page's `window.axfWebPick`)

`set({ active, keys })`, `back()` → true when it closed a list, `close()`, `state()` → `{ active, keys, open }`,
`contract` = `'webpick@1'`. A second injection changes nothing.

## Tests

- `node framework/spec/check-webpick.mjs` (CI id `webpick`): the rules, the bundle is current and installs once as a
  plain script, both apps take the shared copy and wire it.
- `npx -y tsx framework/spec/webpick-walk.mts [--shots <dir>]`: Chromium at phone (touch) and computer sizes, light
  and dark, on a current page and on an older one under a strict CSP: off leaves the browser's list; on, every control
  above, the events, the focus, Back, a tap outside, the second tap, keys, disabled choices, the search, no search
  without typing, the page's own menu, switching off.
- `WebPickRulesTest` (JUnit, `framework/android/webpick/test`), run by both apps' `testDebugUnitTest` in CI: the stand-in
  in an overlay and not in an activity, the switch, Back used up only when a list closed, the shipped asset.

## Changing it

Change `framework/core/webpick.mjs` (or the drop-down it is built on), run `node framework/cli/webpick-bundle.mjs`, then
the checks above. Android twins of dropdown@1 (`AxfDropdown`, `AxfDropdownView`) are for native screens; this is for
web pages in a WebView.
