# The desktop's parts (amberx-page-parts@1)

The page's script (`/main.mjs`) and the desktop's layout (`/desktop.css`) are each kept as parts, one file per job, so
two builds that change different things on the desktop change different files.

- `../main.mjs` and `../desktop.css` are the short files that start them. A line `//@part desk/<name>.mjs` (in the
  layout: the same in a one-line comment) is where that part goes.
- The host puts every part in place of its line once, when it starts (`../server/files.ts` with `../page-parts.mjs`),
  and serves the whole as `/main.mjs` and `/desktop.css`. The browser asks for the same two files as before: no new
  path, no extra request, nothing to build.
- The parts of the script are **one module**, in the order `main.mjs` names them. They share its names exactly as
  when they were one file: a part imports nothing, exports nothing and names no part. A new import goes at the top of
  `main.mjs`.
- A line that starts `//@` (in the layout: a one-line comment that starts with `@`) is a note for whoever reads the
  source and is never served.

## Adding or changing a part

- Change a part in its own file. Nothing else has to change.
- A new part: add the file here, and its `//@part` line in `main.mjs` (or `desktop.css`) where it belongs in the
  order. A file here that no line names fails `server/host.test.ts` (it would not be served); so does a part named
  twice, a part that imports, or one that does not end with a new line.
- Order matters where a part runs something when the page loads (it adds a listener, or reads a `const` or `let`
  another part makes): keep such a part after the one it reads. Functions may be anywhere.
- The image carries this folder (`Dockerfile`: `COPY apps/devconsole/desk ./web/desk`), and CI runs the desktop's
  checks for a change here (`framework/cli/ci-checks.mjs` lists `apps/devconsole/desk/`).
- An error on the page names a line of `/main.mjs` as it is served, not of a part. To see the served script:
  `node -e "import('./apps/devconsole/page-parts.mjs').then(m=>{const fs=require('fs');const d='apps/devconsole/';process.stdout.write(m.joinParts(fs.readFileSync(d+'main.mjs','utf8'),p=>fs.readFileSync(d+p,'utf8')))})"`.

## The script, in the order it is put together

| Part | What it holds |
| --- | --- |
| `../main.mjs` (start) | The one import, `$` and `root`, the part lines, the two pieces listed under "Still in main.mjs", and the three lines that start the page |
| `shell.mjs` | The page's own errors logged on axHub, `el`, and `ask` (the one place the shell is asked) |
| `look.mjs` | The look in force: stamping it on the page and reading it again; drawing an icon; the bare tappable row |
| `commands.mjs` | What is said back (`toast`), and commands: `run`, a command's button, busy while one runs |
| `polish.mjs` | The polish library on every control after each draw (`polishDraw`, polish@1 through `/polish.mjs`): lift, glow, layers, headers and dividers, page slides, sections, badges, done / failed / waiting, switch sounds |
| `toolbar.mjs` | The one toolbar (desktop-toolbar@1): an app's tools in groups, at the top, the bottom or down a side of its screen, as the layout engine says; what does not fit goes into More; a bar outlives a draw |
| `text-field.mjs` | The shared text field (text-field@1): `deskField` (one value that wraps, lines, or one line), `deskCode` (code and logs with the Wrap switch), `deskName` and `deskShort` (names that are only read) |
| `states.mjs` | States that are not the usual content: a state's block, the grey shapes while something loads |
| `polish-lists.mjs` | The polish library on lists, grids, cards and pictures (framework/libs/polish `lists.ts`, through the page's one `/polish.mjs`): the watcher of the page's lists (`polishBefore` and `polishAfter` around `paint`: a list comes in once, added rows pop, moved rows glide); a card's layer as it is made (`polishMade`, called by `el`); a loading row in the real row's shape (`polishOwnShape`) and a state block in the library's look (`polishState`) |
| `edit.mjs` | Edit mode (tap a piece, change it there) and the selection matrix |
| `skins.mjs` | The skin preview's own state and its sample card and field |
| `settings.mjs` | The Settings place (every app and plugin) and a settings page in a dialog |
| `menus.mjs` | A right-click menu: only what works on what was clicked; `deskPolish` (lib-polish): how the page's menus and the dialogs it draws itself come in once and go out once, however often they are drawn; the drop-down's dress |
| `icons.mjs` | The desktop: an icon per app |
| `wallpaper.mjs` | The wallpaper (desktop-look@1) |
| `app-menus.mjs` | An app's own menu and nav: what is open, what is armed, pressing an item |
| `app-settings.mjs` | An app's settings screen: an action's button and a switch; the Title bar section added to every app's and plugin's page (`withTitleBarSection`) |
| `titlebar-settings.mjs` | The Title bar section (desktop-titlebar-edits@1): what is in each slot of an app's bar, add, take off, show, hide, reorder, back to the app's own |
| `files.mjs` | Files (amberx-files@1): uploads in pieces |
| `settings-list.mjs` | Listed settings (settings-list@1): a control per kind, what differs, Reset |
| `panes.mjs` | An app's own screen (panes@1): filters, list, opened item, rows, the address |
| `answer.mjs` | What an answer asks the page to do (amberx-answer@1), for any app: `listen` (listen once, run the named command with what was heard), `speak` (read it aloud), `openUrl` (open it; the phone's own browser on a phone), `keyboard` (open or close the keyboard); `honourAnswer`, called by `run`. Its test is `answer.test.mjs`, beside it (a test is not a part) |
| `page.mjs` | A plugin's or an app's own page (page@1) |
| `windows.mjs` | Every open app and plugin as a floating window of the window library (`/windows.mjs`): the page's one layer for windows and dialogs (`windowsLayer`), what the shell and the library tell each other, places kept on axHub, what is inside a window (`drawWindow`), where its pieces go (the one layout engine, `winLayoutOf`), and the nav of the app in it (`drawAppNav`) |
| `dock.mjs` | The dock: pinned and open apps |
| `draw.mjs` | The screen the windows fit on, `draw` (asking the shell and drawing again), keeping one's place, `paint` |
| `desk-menu.mjs` | The desktop's own menu (desktop-menu@1): right-click, hold, the menu key |
| `dock-menu.mjs` | The dock's menus (desktop-dock@1) |
| `hold.mjs` | A finger held on anything else that has a right-click menu |
| `dock-hide.mjs` | A dock that hides by itself and comes back at the bottom edge |
| `menu-button.mjs` | The desktop menu's button for the keyboard and screen readers; the tap a hold lifts into |
| `leave.mjs` | Leaving the desktop in the AXF Console app (desktop-leave@1): triple tap, Back, the hold menu, voice |
| `tab-name.mjs` | The tab's name and picture (desktop-tabname@1): what is in front, the app's icon, Desktop, Sandbox first; `setFront` |
| `tips.mjs` | Tips when the desktop opens (desktop-tips@1): saying the desktop opened; the tips are a card among the widgets |
| `widgets.mjs` | Widgets on the desktop (desktop-widgets@1): the layer, the grid, drawing and moving a widget, `paintWidgets` |
| `view.mjs` | `paintView` (what is on the desktop now), the note while looking at a user's desktop, the first load's grey shapes |

## The layout, in the order it is put together

| Part | What it holds |
| --- | --- |
| `../desktop.css` (start) | The heading comment and the part lines |
| `wallpaper.css` | The wallpaper, edge to edge, and each person's own (desktop-look@1) |
| `icons.css` | The icon grid |
| `dock.css` | The dock, and each person's own dock (dock-prefs@1) |
| `windows.css` | Where the library's layer sits among the desktop's layers, each person's bar size, what is inside a window; the small picture of a window in the skin preview's sample desktop |
| `toolbar.css` | The one toolbar: a screen with its bar at the top or the bottom; icons, names or both, as the skin says |
| `skin.css` | The skin's other parts (desk-skin@1): menus, dialogs, the status bar and badges, the phone's bars, and the skin preview's sample desktop |
| `text-field.css` | The shared text field: it wraps and grows to eight lines; read-only names that wrap; code and logs with the Wrap switch |
| `phone.css` | A phone, and any touch screen |
| `menu.css` | The desktop's menu |
| `widgets.css` | Widgets on the desktop (the tips are a card among them, so they have no layout of their own) |

The order of the layout's parts is the order of its rules: a later part wins over an earlier one where both set the
same thing, as before.

## Still in main.mjs

Two pieces could not be moved out safely in the build that made the parts (Dec 27 2026), and are in `main.mjs`:

- `drawSkins` (the skin preview's screen) and `drawAppMenu` (an app's menu bar). The check that every drawn piece is a
  mapped asset (`framework/core/engines/asset-map-rules.test.mjs`) keeps a short list of what is still drawn in code,
  **by file name**: the preview's sample badge and menu, and the drop-down under a menu bar, are listed under
  `apps/devconsole/main.mjs`. Moved to a part they would count as new and fail. They move out when those three are
  registered as assets, or when that list is changed to name the part.

For the same check `drawAppNav` is in `windows.mjs`, beside `drawWindow`: an app's nav passes as a named part of the
window asset only in the file that draws the window.
