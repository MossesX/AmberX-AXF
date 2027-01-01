# One shared toolbar piece (desktop-toolbar@1)

Build p-e33c2e88, step s-2073469a, Dec 31 2026. Rules version: d28-b55a7c63 (the framework's shipped defaults).

## What it is

An app lists its tools in groups and nothing else. The framework says what is on the bar now and what goes into
More; the desktop draws it. No screen uses it yet: Rules, Build Studio, Settings and the other plugins take it up in
later steps of this build, so this step changes nothing Brett sees on the live desktop.

| File | What it holds |
| --- | --- |
| `framework/core/desktop-toolbar.ts` | The model: `toolbarView` (groups in order, what each tool says now, the order tools go into More), `fitToolbar` (what fits at a width), `moreRows`, `toolbarPress`, `toolbarProblems` (what is wrong with a list, in plain words) |
| `framework/core/desktop-toolbar.test.ts` | 126 checks: the model, and the real desk part run on a page of the test's own with the framework's real drop-down |
| `apps/devconsole/desk/toolbar.mjs` | The part that draws it: `deskToolbar(view, commands)` and `withDeskToolbar(view, commands, screen)` |
| `apps/devconsole/desk/toolbar.css` | Its layout, tokens only; icons, names or both read from the skin's stamp |

It stands on the framework's toolbar rules (`framework/core/engines/toolbar-rules.mjs`, page-toolbar@1): a tool's
`when` and `enabledWhen` are that file's terms, a badge is its `state:<key>`, `priority` and `overflow` mean what
they mean there, More is its word, and a tool's address is its `toolbar:<id>/button:<tool>`.

## What it takes

- Tools in groups. A tool is a button (an icon from the skin's pack and a name), a button group where the one in use
  is marked, a button that says its value, a toggle, a menu, or a search box in the same bar.
- Tools that show only while something is true (`when: 'selection.count>0'`: the tools for ticked rows).
- A small count on a tool (`badge`: a number or `state:<key>`; nothing at 0).
- Where the bar sits (top, bottom or not shown) is an input, `place`: the layout engine gives it. This piece never
  decides it.
- How it looks is the skin's: the look stamps the skin's toolbar asset on the page (`data-fx-toolbar` = icons,
  labels or icons-labels, with its spacing variables) and the stylesheet reads it, light and dark.
- What does not fit goes into More, by the width the bar has in its window (a `ResizeObserver` on the bar, never the
  screen's width). It comes back when there is room. A search box never goes into More; it gives way down to its
  least width first.
- A bar is made once and kept through every draw of the page, so the search box keeps its words and caret and an
  open menu stays open while a value or a badge changes.
- Every tool is a real button or a text box (Tab reaches it, Left and Right walk the bar) and carries its address
  and the command it runs, so voice, REST and MCP press the same thing. A tool with no command is refused.

## Pictures (the real part in a real browser, on the framework's default look)

Drawn by `desk/toolbar.mjs` with `toolbar.css`, `axf.css`, the starter skin's `look.css` and the framework's
drop-down, on a test page. Not a mockup of a screen: the piece itself, with a sample list of tools.

| | |
| --- | --- |
| Wide, icons and names, light | ![wide](desktop-toolbar/wide-light-icons-labels.png) |
| Wide, dark | ![dark](desktop-toolbar/wide-dark-icons-labels.png) |
| Wide, icons only (the skin's choice) | ![icons](desktop-toolbar/wide-light-icons.png) |
| Wide, names only | ![names](desktop-toolbar/wide-light-labels.png) |
| Narrow window: what does not fit is in More (open here, and it stayed open through two updates) | ![more](desktop-toolbar/narrow-more-open.png) |
| The same list at the bottom; the search box kept "dark theXme" and its caret through two draws | ![bottom](desktop-toolbar/wide-bottom.png) |
| Phone, light: 46 px tools | ![phone](desktop-toolbar/phone-light-icons-labels.png) |
| Phone, dark | ![phone dark](desktop-toolbar/phone-dark-icons-labels.png) |

Measured in the browser at 1400, 760 and 390 px: nothing runs past the bar's edge at any of them; More is there
only when something went into it; on a touch screen every tool is 46 px high.

## What the browser run found and what was fixed

1. Icons had no size inside the bar (they filled it). The stylesheet now sizes them from the look's font size.
2. More's list opened as thin as its button. A list is now at least sixteen times the bar's letter size wide.
3. Two draws one after the other (the desktop does this when a menu's button goes) wiped half-typed search words.
   The bar now holds the box that had the keyboard until the draw is over. A test covers it.
4. A count sat on top of a menu's name. It is beside the name now.

## Tests

- `npx -y tsx framework/core/desktop-toolbar.test.ts`: 126 checks pass. Registered for CI in
  `framework/cli/ci-checks.d/desktop-toolbar.json`.
- The checks CI runs for the files of this step (`ci-scope.mjs tests --run` on the desk files, the CI entry and this
  report: 88 checks): 84 pass. The 4 that do not are this VPS's own: `check-data-migrate` (axf-data cannot be reached
  from the build box) and three old-console server tests started with `python`, which is not on this box's PATH (all
  three pass with `python3`: 34, 15 and 42 checks). None reads a file of this step.
- The whole-repo list (355 checks, pulled in because any new file under `framework/core` counts as the framework) was
  started and stopped: with the other steps of this build running, the box's load was over 200 and it had done 41
  checks in 45 minutes. Its six reds until then were deploy, Docker and pip checks.
- The framework rules' checks for this change (`framework-rules.mjs check`, 27 checks): 25 had run with nothing
  reported when the run reached its time limit; every one of the 27 was then run by itself and passes.
- The step's own list: groups in order; a button group marks the one in use; tools for ticked rows show only when
  something is ticked; a narrow window puts what does not fit into More and a wide one brings it back (the part and
  the model agree at five widths); the search box keeps its words and caret through an update, a draw and a double
  draw; the bar at the top and at the bottom from the same list; icons, names or both from the skin.
- From the layout step's list, the part that is this piece's: the toolbar in three places (top, bottom, not shown) on
  the same app from one list. The rest of that list (switching skins moves nothing, his own edit wins, rules that can
  and cannot be done) is the layout engine's step.

## Files outside the step's four, and why

- `apps/devconsole/main.mjs`, `apps/devconsole/desktop.css` (one line each) and `apps/devconsole/desk/README.md`
  (two rows): a file in `desk/` that the start files do not name is not served and fails `server/host.test.ts`.
- `framework/cli/ci-checks.d/desktop-toolbar.json`: the new test's CI entry, in a file of its own.

## Left for later steps, said plainly

- No screen draws the bar yet; the steps that move Rules, Build Studio and Settings onto it do. Brett's sandbox
  approval belongs to those steps, where a screen changes.
- Tap-to-confirm on touch (first tap arms, second runs) is the React port's; the new desktop has no port of it for
  any of its bars yet, the dock included. Not added here.
- The starter icon pack holds twelve glyphs, so a tool that names another glyph gets the pack's default one until
  the pack grows.
