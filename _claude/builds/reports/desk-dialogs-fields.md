# Desktop pages: every dialog on the library, every text field the shared one

Build p-e33c2e88, step s-b71953a4. Jan 1 2027. Rules version d28-b55a7c63 (the framework's shipped defaults).

Asked for by Brett, Dec 31 2026 (voice): "In the plans and all the text boxes and text fields, they need to have word
wrap." "They should all be word wrapped, actually. And they should all be multi-line if they're multi-line." And, from
the plan's step 2: windows and dialogs are one framework library.

## What changed

- **Dialogs** (`apps/devconsole/desk/page.mjs`): `pageDialog` keeps its name and what it answers, but it draws no
  dialog any more. It hands over to the window and dialog library (`framework/libs/windows`, `createWindows().dialog`),
  which gives the title, Close, the buttons row, Escape, Back, a press beside it, the keyboard kept inside and going back
  to where he was. What is inside is the page's blocks, drawn again with every draw in the same dialog, so what was
  typed stays. The old drawing code (its own backdrop, box, Escape and Tab handling) is gone. A close he asks for while
  another press is on its way (Escape right after Save) waits for it instead of being dropped.
- **The library reaches the page**: the host bundles `framework/libs/windows/index.ts` into `/windows.mjs` (the
  Dockerfile's build stage; a checkout bundles it when the host starts, with the esbuild tsx brings), `main.mjs`
  imports it, and `windows.css` is served after the desktop's layout. Route `/windows.mjs` is in amberx-access@1.
- **Text fields** (`page.mjs`, `panes.mjs`, `edit.mjs`): every text `<input>` and `<textarea>` is the shared text field
  (`desk/text-field.mjs`). A name or title is one value that wraps (Enter saves or sends, a pasted line break is a
  space). Step text, notes, descriptions, reasons, messages, prompts and the rule editor's parts are multi-line boxes
  that grow with the text (Enter is a new line, Ctrl or Cmd with Enter saves). A page@1 `text` field whose id names
  longer text (`reason`, `note`, `description`…) becomes multi-line too. Search boxes and numbers stay one line.
- **Read-only text**: page heads, section titles, facts, notes, grid names and the rules list's names are shown whole
  and wrapped (a long link, path or id breaks). Names in the rules list stop after three lines (it is a compact list; a
  tap opens the rule). A `mono` text block is code with its Wrap switch.

## How it was tested

`apps/devconsole/desk-dialogs-fields.clickthrough.test.ts`, the real host and page in Chromium, phone (412x915, touch)
and wide (1440x900): 57 checks, all pass, run three times.

| Asked | Shown by |
| --- | --- |
| A 300 character plan name, a long link, a pasted paragraph, phone and wide | test + pictures 1, 2 |
| Enter saves a name; Enter makes a new line in a step's text | test |
| Line breaks still there after a reload | test |
| Typing during a live update: letters, focus and cursor kept (at the end and in the middle) | test |
| Every dialog opens, closes with Escape, Back and Close, keeps what was typed when the page behind updates | test + pictures 3, 4 |
| The keyboard goes back to where he was | test |
| A dialog's button runs the page's press; a close right after it is not lost | test |
| By voice: "edit the notes" opens the dialog | test |
| Log wraps, Wrap switch shows lines whole inside the block | test |

Also: `server/host.test.ts` (new checks for `/windows.mjs`, the bundle in the image, the layout), `backend-proxy`,
`amberx-access`, `text-field`, `windows-library`, `check-window-frame`.

## Pictures

| | |
| --- | --- |
| 1. Phone: the long name, wrapped everywhere ![](desk-dialogs-fields/shots/phone-1-long-name.png) | 2. Wide: the same ![](desk-dialogs-fields/shots/wide-1-long-name.png) |
| 3. Phone: the notes dialog on the library, typed words kept through a live update ![](desk-dialogs-fields/shots/phone-2-dialog.png) | 4. Wide: the same ![](desk-dialogs-fields/shots/wide-2-dialog.png) |

## Known gaps (not in this step's files)

- A page grid's short columns (an Id beside a long name) shrink to one letter: `framework/ui/axf.css` gives the main
  column 100% width and `.fx-pagegrid__text` breaks anywhere. It was so before; it needs a least width for the other
  columns in axf.css. The main column keeps axf.css's two-line clamp (the row opens the item, where the name is whole).
- The settings dialog (`desk/settings.mjs`) still draws its own frame; it is another step's file.
- `framework/core/text-field.test.ts` allows 10 own fields; 4 are left (settings-list, skins, settings, toolbar). Lower
  `OWN_FIELDS_LEFT` when the last of those steps lands.
- The desktop's windows are moved onto the same library by step s-064075c8; when both land, it should use the layer
  this step makes (`deskWindowLayer()` in page.mjs) rather than a second `createWindows` on `#amberx-windows`.

## Files outside the step's list, and why

The step lists page.mjs, panes.mjs, edit.mjs and the click-through test. The library is TypeScript and the page's
script is plain JavaScript served as parts, so the page cannot reach it without the host handing it over. These changed
for that and for nothing else: `apps/devconsole/main.mjs` (the import), `server/files.ts`, `server/host.ts`,
`server/host.test.ts` (`/windows.mjs`, the library's stylesheet after `/desktop.css`), `framework/core/amberx-access.ts`
(the route), `apps/devconsole/Dockerfile`, `Dockerfile.dockerignore` and `.github/workflows/sandbox-e2e.yml` (the image
bundles the library). The windows step (s-064075c8) has already brought this same plumbing in, so both use one copy.

## CI sweep and rules check (try 2, Jan 1 2027)

- `node framework/cli/ci-scope.mjs tests --run`: 302 of 364 passed. Every devconsole test passed (host, page, panes,
  backend-proxy, text-field, the plugins). The 62 reds are not from this step: old-console plugin and server tests and
  the Python ones (this box has no pip packages and runs Node 20), `axf-data-*`, `deploy-helpers`, `init-templates`
  (a leftover /tmp/sweep folder), `desktop-titlebar` and `skins-library` (both name `desk/tab-name.mjs` lines 88-89,
  unchanged by this step), `asset-map-e2e` (meadow and folio; fails the same on the starting commit d822506d6b),
  `check-settings-open` (names `amberx-plugin-contract.test.ts:190`, unchanged by this step), `plugin-lifecycle`
  (below).
- `node framework/cli/framework-rules.mjs check`: 26 of 27 rule checks pass. Rule 8's check is red on a stale path in
  `framework/cli/ci-checks.d/devconsole-every-app-plugin.json` that build-studio's lifecycle check reads; it is red
  the same way on the starting commit.
- Rules version: d28-b55a7c63.
