# dropdown@1: the framework's drop-down

One framework library with two halves that look and behave the same (Brett, Dec 26 2026: "let's make a library for
the drop downs", for every future web app as well as Android). One written contract (this file) and one set of shared
cases (`spec/fixtures/dropdown.json`), replayed by both halves.

| Half | Rules (pure) | Drawn by |
| --- | --- | --- |
| Web | `framework/core/dropdown.mjs` (plain JavaScript, no imports; types `dropdown.d.mts`) | the same file's DOM controller `createDropdown` (the AmberX desktop serves it as `/dropdown.mjs`); React: `framework/react/components/Dropdown.tsx` (`Dropdown`, `Select`) for new apps; `SelectField` (`Forms.tsx`) and the settings library's fields, used only by the old console, stay native (rule 24) |
| Android | `ai.amberx.axf.kernel.dropdown.DropdownRules` (axf-kernel, pure Kotlin) | Compose: `AxfDropdown`, `AxfDropdownMany`, `AxfDropdownHost` (axf-ui; `AxfSelectField` opens it; `AxfRoot` hosts every app's layer); plain Views for overlay windows: `AxfDropdownView`, `AxfQuestionView` |

Library entry: `framework/libs/dropdown` (`ai.amberx.axf.dropdown`, its settings: Settings → Plugins → Drop-downs).
Demo page (every state): `framework/libs/dropdown/demo/`, walked at phone and computer sizes, light and dark, by
`npx -y tsx framework/spec/dropdown-demo.mts [--shots <dir>]`. Android demo screen: `ai.amberx.axf.ui.studio.DropdownDemo`.

## What a drop-down does

- **Choices:** an option is `{ value, label?, group?, icon?, hint?, disabled? }` (or a string). `none` adds the None
  choice first (value `""`). Two options with one value: the first counts (`normalizeOptions`).
- **One choice or many:** a pick of one sets the value and closes the list; with many, a pick adds or takes out that
  choice, the list stays open, the None choice clears them all, and the value keeps the options' order (`pick`).
- **The words on the field:** the chosen label; nothing chosen = the placeholder (`Choose…`); many = `A`, `A, B` or
  `3 chosen` (`summary`). Loading = `Loading…`.
- **Search:** a list of `searchAt` (8) or more gets a search box at its top (or `search: true | false`); every word typed
  must be somewhere in the choice's label, hint or group, accents and case ignored (`matches`, `fold`). No match says
  `No match for "…"`.
- **Groups:** options with no group first, then each group in the order it first appears, with its heading (`rowsOf`).
- **States:** loading (a busy list), empty (`Nothing to choose from` or the host's own words), disabled field, disabled
  choices (shown, never picked), invalid field.
- **Where the list is:** drawn **inside the page or window it is in**, never a window of its own (no `<select>` popup,
  no PopupWindow, no Compose `DropdownMenu`/`Popup`), in a layer of the page (web: the page's body; Compose: the
  `AxfDropdownHost`; a View: in place). It is placed from what can be seen: the window less the on-screen keyboard
  (`visualViewport` / `WindowInsets.ime`), so a scrolling box, the screen's edge or the keyboard never cuts it off. Under
  the field, or over it when under has too little room (`minList`, 120) and over has more; never past an edge; it closes
  when its field scrolls out of sight (`placeList`).
- **Phone sheet:** on a screen `phoneMax` (600) wide or less, a list of `sheetAt` (7) or more opens as a sheet at the
  bottom, above the keyboard, at most 70% of what can be seen, with its title and (many choices) a Done button
  (`presentation`).
- **Keyboard:** closed: ArrowDown / ArrowUp / Enter / Space / Home / End open it, a letter picks by its first letters.
  Open: arrows, Home, End, PageUp / PageDown move the highlight (disabled choices skipped, no wrap), Enter or Space picks
  (many: toggles), Escape closes and gives the focus back to the field, Tab closes and moves on, letters find
  (`keyIntent`, `moveActive`, `typeahead`).
- **Back and a tap outside** close it (web: `closeOpenDropdown()`, which a host's Back calls first, as the desktop's
  `axfDesktopBack` does; Compose: `BackHandler`; View: KEYCODE_BACK).
- **Screen readers:** the field is a combobox that opens a listbox, with its name and `aria-expanded`; each choice is an
  option with `aria-selected`, `aria-disabled` and its place (`aria-posinset` / `aria-setsize`); groups are named
  groups; the list of many is multiselectable (`ariaOf`). Compose and Views map the same onto their semantics
  (Role.DropdownList, expanded / collapsed, CollectionInfo / CollectionItemInfo, selected).
- **Voice and commands:** every drop-down can be opened and set by a command. Web: one with an address (`address` /
  React `target`, a console-control@1 address) or an id is listed (`dropdownAt`, `listDropdowns`) and set by what was
  said (`say`); in React it is also a control target (`control.set:<address>:<value>`). On the AmberX desktop every
  drop-down carries the command a pick runs (`data-axf-command`), so voice runs the same command. `voicePick`: the
  option whose label or value is what was said, else the one it is the start of, else the one that holds it; "none",
  "nothing", "clear" = the None choice; more than one match or none = an error in plain words with the near ones;
  disabled choices are never picked by voice.
- **The look:** every colour, size, shape and motion is the theme's: `fx-pick*` in `framework/ui/axf.css` reads `--fx-*`
  only (Compose: `Axf.theme`; Views: the same `AxfTheme`), so each user's theme restyles it. Tap targets are at least
  44 px on a touch screen; motion is short and follows reduce-motion.

## The question, the message box, time and date

- **Yes-or-no question and message box** stand in for `confirm` and `alert` (and a prompt is a field in a dialog):
  web `askYesNo({ title, message, yes, no, danger })` → `Promise<boolean>`, `tellMessage({ title, message, ok })`; Compose
  `AxfQuestion`, `AxfMessage`; a plain View `AxfQuestionView` (`ask`, `tell`) for overlay windows drawn without Compose. Drawn over the page in the framework's dialog classes (web) or in the window's layer
  (Compose), never a window of their own. Escape, Back or a tap beside it answers **no** (a message: OK); with `danger`
  the safe answer has the focus (`questionButtons`). A React app that already has the framework's `DialogHost` keeps
  using it for its own dialogs.
- **Time:** `kind: 'time'` lists every `step` minutes between `from` and `to` (`timeOptions`; 24-hour values, labels in
  24 or 12 hours).
- **Date:** `kind: 'date'` opens a month to tap a day in, six weeks from `weekStart`, days outside `min`..`max` off
  (`monthGrid`, `shiftMonth`); values are `YYYY-MM-DD`.

## Changing it

Change the rules in `framework/core/dropdown.mjs`, then `node framework/spec/gen-dropdown-fixture.mjs`, then make the
Kotlin `DropdownRules` answer the same (its `DropdownConformanceTest` replays the file in CI). `node
framework/spec/check-dropdown.mjs` is the web check (CI id `dropdown`).

## The rule

Framework rule *Every app draws its own drop-downs and pop-ups* (`own-dropdowns-and-popups` in
`framework/schemas/framework-rules.json`): every drop-down, picker and question on a screen is this library's, never the
browser's or the phone's. Its check is `node framework/core/rules-checks.mjs run rule-own-pickers` (CI id
`rule-own-pickers`); what already broke it is on the shrink-only list in `framework/schemas/rules-check-gaps.json`. A
line that has to keep a native one says why on it or the line above: `axf-own-pickers: allowed (<reason>)`; a test page
that holds them on purpose says so in its first lines: `axf-own-pickers: allowed file (<reason>)`.
