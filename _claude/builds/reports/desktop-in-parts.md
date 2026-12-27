# The desktop's one big file, in parts (build p-5e602cfa, Dec 27 2026)

Rules version: d27-e5782169 (the framework's shipped defaults).

## What changed

`apps/devconsole/main.mjs` (3,981 lines) and `apps/devconsole/desktop.css` (445 lines) were the two files nearly
every desktop step changed, so desktop steps could never run side by side. They are now short start files, and the
code is in `apps/devconsole/desk/`, one file per job.

| | Before | After |
| --- | --- | --- |
| `main.mjs` | 3,981 lines | 279 lines: the import, `$`, `root`, 28 part lines, two pieces that had to stay, the three lines that start the page |
| `desktop.css` | 445 lines | 18 lines: the heading comment and 7 part lines |
| `desk/*.mjs` | | 28 parts (windows, window-place, dock, dock-menu, dock-hide, icons, wallpaper, menus, desk-menu, hold, menu-button, settings, settings-list, app-settings, app-menus, files, panes, page, edit, skins, look, commands, states, shell, draw, view, leave, tips) |
| `desk/*.css` | | 7 parts (wallpaper, icons, dock, windows, phone, menu, tips) |

What is in each part, and how to add one: `apps/devconsole/desk/README.md`.

## How the page is served, and why it is done this way

Checked first: `index.html` loads `axf.css`, `look.css`, `desktop.css`, `main.mjs` and nothing else (a test holds it
to that); the host answers only the paths listed in `framework/core/amberx-access.ts` (a path not there is 404, and
that file is not this step's to change); `server/files.ts` reads the page's files once at start; the image copies
them by name (`Dockerfile`, with a closed build context in `Dockerfile.dockerignore`); the installer
(`deploy/install-devconsole.sh`) and the sandbox run (`.github/workflows/sandbox-e2e.yml`) build that Dockerfile from
the repo root and name no page file themselves.

So the parts are joined **in the host**, not fetched by the browser (amberx-page-parts@1, `page-parts.mjs`):

- A line `//@part desk/<name>.mjs` in `main.mjs` (the same in a one-line comment in `desktop.css`) is where a part
  goes. `server/files.ts` puts every part in place of its line once, when the host starts, and serves the whole as
  `/main.mjs` and `/desktop.css`.
- The browser asks for the same two files and gets the same bytes: no new path, no extra request, no build step, no
  new library. Joining both takes about 2 ms, once per start of the host.
- The script's parts are one module, in the order `main.mjs` names them, so every name is shared exactly as before.
  Separate modules would have meant a route per part and a rewrite of the state the parts share (`let` values set
  from many places), which is the opposite of "move, do not rewrite".
- A part that is named and missing, or a path outside `desk/`, stops the host from starting: a page with a piece
  missing is never served.

Shipped: `Dockerfile` copies `desk/` to `web/desk` and `page-parts.mjs` into the build stage; the build context lets
both in. CI's desktop checks (`framework/cli/ci-checks.mjs`, five lists that named `main.mjs`) now also name
`apps/devconsole/desk/` and `page-parts.mjs`, so a change to a part runs the same checks.

## Moved, not rewritten: the proof

- **The layout:** the served `/desktop.css` is byte for byte the file as it was (sha256 `2a5c9c7fb4e9440e…`, 31,609
  bytes, before and after).
- **The script:** the served `/main.mjs` is the file as it was (289,645 bytes) with one function, `drawAppNav` (40
  lines), moved from its old place to just after `drawWindow`. Checked by a script: old file with those lines moved
  = new served file, exactly. A function's place in a module does not change what it does. Nothing else differs, not
  a comment.
- Every part passes `node --check` on its own.

## What could not be separated, and why

- **`drawSkins` (the skin preview's screen) and `drawAppMenu` (an app's menu bar) are still in `main.mjs`.** The check
  that every drawn piece is a mapped asset (`framework/core/engines/asset-map-rules.test.mjs`) lists what is still
  drawn in code **by file name**: the preview's sample badge and menu, and the drop-down under a menu bar, are
  listed under `apps/devconsole/main.mjs`. In a part they count as new and the check fails; the list is in
  `framework/core`, outside this step's files. They move out when those three are registered as assets or the list
  names the part. A step that changes the skin preview's screen or an app's menu bar still changes `main.mjs`.
- **`drawAppNav` is in `desk/windows.mjs`, not a part of its own.** The same check passes an app's nav only as a named
  part of the window asset, in the file that draws the window. That is the one move of position above.
- **`desk/panes.mjs` is 1,134 lines**, 828 of them one function (`drawPanes`). Cutting inside a function is a rewrite;
  it was left whole.
- **An error on the page names a line of `/main.mjs` as served**, not of a part (the README says how to print the
  served script).

## Tests

No test was loosened. Two tests read the script's text and now read **all of it** (the start file with every part
in place), so every check they made on the script still covers every line:

- `server/host.test.ts`: 259 checks pass: every check it had, on the whole script and layout, plus 8 new ones: every
  file in `desk/` is named once by its start file, no part imports or names a part, each part's text is in what is
  served, in order, with no part line left and nothing added; a missing part or a path outside `desk/` is refused;
  the image carries `desk/` and the joiner.
- `page-errors.test.mjs`: 38 checks pass. It runs the page for real on a stand-in browser; it now loads the whole
  script as the host serves it instead of the file `main.mjs`.
- `framework/core/engines/asset-map-rules.test.mjs` 15 pass (unchanged file), `asset-map-e2e.test.mjs` 9 pass.
- `node framework/cli/framework-rules.mjs check`: 20 rule checks passed.
- The image: `docker build -f apps/devconsole/Dockerfile .` builds; `web/desk/` holds all 35 parts; the files inside
  the image join to the same script and layout as the checkout (sha256 equal).
- `node framework/cli/ci-scope.mjs tests --run`: 205 of 247 passed. The 42 that failed do not touch this step's files
  and fail the same way without it: 36 need a `python` command or Node 22's `--experimental-strip-types` (this
  machine has `python3` and Node 20), `deploy-helpers` needs `pip install`, `init-templates` found `/tmp/sweep` not
  empty, `check-chrome-interface-tab` needs `jsdom`, and `rule-new-console-only`, `rules-checks-test` and
  `step:token-control` fail on the code as it was (run there to be sure: the first two name the old console's
  pipeline files an earlier step of this build changed, as that step's notes say).

## The click-through, phone and computer, light and dark

`npx tsx deploy/devconsole-desktop.drill.ts --shots <dir>`: the real console of this checkout behind the sign-in
wall on a throwaway Postgres, Chromium at 412 x 915 (touch), 1440 x 900 and 2560 x 1080, light and dark, by tap, by
click and by voice, as the owner and as a second user.

- After the split: **all 438 checks passed.**
- The code as it was (commit `ce4b3b096`), same run: all 438 passed.

## Pictures before and after

The run saves 106 pictures (52 light, 52 dark; phone, laptop and wide). Before and after, **104 are the same file,
byte for byte**. The other two (`wide-dark-3-desktop-settings`, `wide-light-3-desktop-settings`) differ in about ten
pixels at the corners of the dock's blurred edge, by one step of brightness (PSNR about 100 dB). A second run of the
same split code differs from the first in those two pictures as well, so it is the browser's drawing of the blur,
not the split. The full list with both hashes: `desktop-in-parts/pictures.txt`.

Four of the 104 (each is the same file before and after):

| | Light | Dark |
| --- | --- | --- |
| Phone | ![](desktop-in-parts/p3-phone-light-1-settings-changed.png) | ![](desktop-in-parts/p4-phone-dark-1-dock-app-menu.png) |
| Laptop | ![](desktop-in-parts/p4-desktop-light-1-dock-app-menu.png) | ![](desktop-in-parts/p3-desktop-dark-1-settings-changed.png) |

The dock's corner in one of the two that differ, before, after, and the pixels that differ (enlarged three times):

![](desktop-in-parts/wide-dark-3-dock-corner-before-after-difference.png)

## Not done here

- The pictures were not sent to UI Review's Screenshots: that is the old console, which builds no longer add to, and
  nothing on screen changed. They are in this folder.
- Nothing was deployed. The live console and the sandbox still run the code as it was.

## For the next desktop step

List the part it changes (`apps/devconsole/desk/dock.mjs`, `desk/dock.css` …), not `main.mjs` or `desktop.css`. A
step that adds a part also changes one line of the start file.
