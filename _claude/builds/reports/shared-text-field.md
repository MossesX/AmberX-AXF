# One shared text field: wraps, grows, one value or multi-line

Build p-e33c2e88, step s-13763e39 (Dec 31 2026). Asked for by Brett, Dec 31 2026 (voice): "In the plans and all the
text boxes and text fields, they need to have word wrap." "They should all be word wrapped, actually. And they should
all be multi-line if they're multi-line."

Rules version: d28-b55a7c63 (the framework's shipped defaults).

## What was built

| File | What it is |
| --- | --- |
| `framework/core/text-field.ts` | text-field@1, the rules, pure: the three kinds (one value, lines, one line), what each holds, where the cursor is after a paste, what Enter does, how high a field is, the cursor and scroll place after a redraw, and `ownTextFields` (finds a text field a page draws by itself) |
| `framework/core/text-field.test.ts` | the test (71 checks without a browser, 186 with one) |
| `apps/devconsole/desk/text-field.mjs` | the desktop's piece: `deskField`, `deskCode` (code and logs with the Wrap switch), `deskName` and `deskShort` (names that are only read) |
| `apps/devconsole/desk/text-field.css` | its layout: wraps, grows to eight lines, then scrolls inside |
| `framework/cli/ci-checks.d/text-field.json` | CI runs the test for a change to any of these or to the desktop's parts |
| `apps/devconsole/main.mjs`, `desktop.css`, `desk/README.md` | one line each: the two new parts are named where the page is put together (a file in `desk/` nobody names fails the host's test and is never served) |

Nothing on screen changes in this step: no page uses the field yet. The later steps of step 10 put it into
`page.mjs`, `panes.mjs`, `settings-list.mjs`, `skins.mjs`, `edit.mjs` and the plugins.

## How a page uses it

```js
// a name or a title: wraps, grows, stays one value (Enter runs onEnter, a pasted line break is a space)
const name = deskField({ kind: 'text', value, id, address, command, placeholder, max, required, describedBy, onEnter });
// step text, notes, a description: Enter makes a new line, line breaks are kept, the box grows
const text = deskField({ kind: 'area', value, id, address, command });
// a search box, a number, a password: one line, as before
const find = deskField({ kind: 'search', value, placeholder });
// code or a log, with the small Wrap switch
const log = deskCode(text, { label: 'Log', address });
// a name that is only read: whole and wrapped; compact: three lines, opens on a tap
const shown = deskName(plan.name, { compact: true });
// a tab, a dock item, a chip may still shorten: the whole name is its tip and is said on a held finger
deskShort(node, name);
```

The field answers `value` and sends `input` and `change` like the `<input>` or `<textarea>` it takes the place of, so
the code around it (reading `node.value`, listening for `change`) stays as it is.

## What was asked, and where it is shown

| Asked | Shown by |
| --- | --- |
| 1. One shared field: one line high, wraps, grows to about eight lines, then scrolls inside; looks like today's field | browser checks "an empty field is as high as the field of today and looks like it, from the theme", "a field stops at eight lines and scrolls inside"; pictures below |
| 2. Text that can be more than one line is a real multi-line box that grows | "Enter makes a new line in a step's text and the box grows with it" |
| 3. One value stays one value | "Enter saves a name and never puts a line break in it", "a pasted paragraph becomes one value, the cursor after it" |
| 4. Long words, links, paths and ids break; code and logs wrap, with a Wrap switch | "a long link breaks instead of pushing the page sideways", "code and logs wrap", "the Wrap switch shows the lines whole, scrolled inside the block and never the page" |
| 5. What is only read wraps too | "a read-only name is shown whole, wrapped, not cut off with dots", "in a compact list a name stops after three lines", "a tap opens it whole", "a chip may still shorten", "a finger held on a shortened name says the whole of it" |
| 6. Search boxes, numbers, dates and passwords stay one line | "a search box stays one line", "a search box, a number and a password stay a one-line field" |
| 7. The cursor and the scroll place stay while he types, also through a live update | "typing during a live update: the letters stay together, the cursor and the scroll place where they were" |
| Line breaks after a reload | "line breaks are still there after a reload, and shown" |
| A check fails a build that draws its own text field | `ownTextFields` and the check "the desktop draws no new text field of its own": 10 are left today (the ones the later steps move; a search box, by its type or its `searchbox` role, is not one); the count may only go down |

The browser part ran on a phone (412 x 915, touch) and wide (1920 x 1080), light and dark, on the starter skin, and
once more per screen with the browser's own growing switched off (the piece then counts the lines itself).

## Pictures

Phone, dark: the fields (a 300 character plan name, a long link, notes at eight lines, a step, a search box, a pasted paragraph).

![phone dark fields](shared-text-field/text-field-phone-dark-fields.png)

Phone, light: a step after a reload, code with the Wrap switch off, read-only names, a compact name, a shortened chip.

![phone light](shared-text-field/text-field-phone-light.png)

Wide, light: the fields.

![wide light fields](shared-text-field/text-field-wide-light-fields.png)

Wide, dark: after a reload.

![wide dark](shared-text-field/text-field-wide-dark.png)

## Tests run (Dec 31 2026, on the VPS)

- `npx -y tsx framework/core/text-field.test.ts`: 71 checks without a browser; 186 with `AXF_PLAYWRIGHT` and `--must-run`.
- `node framework/cli/framework-rules.mjs check`: 27 rule checks passed for the change.
- The tests CI runs for the desktop's files (`ci-scope.mjs tests --run` on the changed files under `apps/devconsole`
  and the new check file): all 88 passed, the host's test (312 checks), the page's error test and the plugin lifecycle
  check among them. Three old-console server tests are started with `python`, which this machine does not have; run
  with `python3` they pass.
- Not run here: the whole-repo sweep. `ci-scope` asks for every check (355) for any file under `framework/core`; the
  two new files there are imported by nothing but their own test. GitHub Actions runs it on the build's branch.

## Run again after a clash (Jan 1 2027)

The step ran beside the tab name and toolbar steps; all three added a line at the same place in `apps/devconsole/main.mjs`
and `desk/README.md`. Their work was kept and this step's lines were added again after theirs (`text-field.mjs` after
`toolbar.mjs`, `text-field.css` after `skin-cards.css`). Nothing of theirs was changed.

- The toolbar's search box is an `<input type="text" role="searchbox">`. A search box stays one line, so `ownTextFields`
  now also knows one by its `searchbox` role. The search box in `desk/panes.mjs` is one too, so 10 text fields of the
  desktop's own are left, not 11.
- `npx -y tsx framework/core/text-field.test.ts --must-run` with a browser: 186 checks passed. The toolbar, tab name,
  layout and look tests pass.
- The host's test has one failing check that is not this step's: "the page and its script write no colour, size, font
  or token" finds `--fx-surface`, `--fx-accent`, `--fx-text` and `--fx-accent-text` named in `desk/tab-name.mjs` (the
  tab name step). Those four are the only matches in the page's script; none is in this step's files.

## Left for the steps that put it in

- The Wrap switch has an address (`<address>/switch:wrap`) and no command of the shell yet: the step that puts
  `deskCode` on a page registers it, so it works by voice.
- One line is set in the middle of a field with `align-content` on the box. A browser that does not know it there
  shows the line a little higher; everything else is the same.
- On a browser that does not size a field by what is in it, the piece counts the lines and sets the box's rows.
- The Every App list's line "text always wraps" belongs to the step that owns that list.
