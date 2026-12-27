# The desktop's Settings list: Appearance on top, then Desktop settings (Dec 27 2026)

Plan p-912962bd, step s-c60ff6cf. Brett, Dec 26 2026 (voice): keep the list of apps with *Open settings*, add
*Desktop settings* at the top, and put *Appearance* above it by itself, in its own box with a divider.

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

**The Settings list** (dock → Settings, `amberx.settings.all`) now reads, top to bottom:

1. **Appearance**, in a box of its own with a divider under it. The controls are right there: the skin
   (one dropdown, *Default* first) and *Light / Dark / Follow the device*, for the whole desktop. No app or plugin is
   named in it. A pick shows at once and is kept on axHub.
2. **Desktop settings**, a row like the others with its own icon and *Open settings*.
3. Every app and plugin with *Open settings*, exactly as before.

1 and 2 always come first. The list has a search now, and a word that is not in them hides them like any other row.

**Desktop settings** is the desktop's own settings page. It is made from a settings list
(`DESKTOP_SETTINGS_LIST`) and drawn by the framework's settings page, so it has the level toolbar, sections, search,
*Changed only*, what differs from its default with a Reset on each, and Back. It only offers things the desktop can
already do, using the desktop's own commands:

| Section | What it holds | Commands it runs |
|---|---|---|
| Desktop | a switch per icon (shown or hidden), the order (*To the front* / *To the end*), *Put the desktop back as it was* (asked first), the level toolbar switch | `amberx.tile.show/hide`, `tile.first/last`, `tiles.reset` |
| Dock | a switch per app: pinned or not | `amberx.pin/unpin` |
| Windows | for each plugin on its own: its own window, a tab or a dialog. With none, it says there is no choice | `amberx.settings.opens` |

Appearance is not repeated there.

**Every settings page is a dialog.** The desktop's, every app's and every plugin's (from the list, the gear, a
right-click or by voice) opens in a dialog over whatever is open, never in the window's own body. On a phone it fills
the screen. If you close it with something typed and not saved, it asks first: a note under the dialog's title, and
the button reads *Close anyway?*. A tap on Back no longer saves the typed value by accident.

**Ways in:** the list's row; a right-click or hold on the empty desktop (*Appearance*, *Desktop settings*, *All
settings*); by voice, "desktop settings" and "appearance" (the second opens Settings with the skin dropdown focused).

**Each user has their own.** Everything is saved in the signed-in person's own shell store on axHub (the arrangement,
the pins and the skin were already there; the page's level is one more row). A user never sees or changes Brett's.

## Files

- `framework/core/desktop-settings.ts` (new): the page, the Appearance box, their commands (`amberx.desktop.settings*`,
  `amberx.appearance*`). Pure and cross-port shaped; Kotlin twin deferred (Android on hold).
- `framework/core/settings-page.ts`: the list puts Appearance and Desktop settings first and gets a search
  (`amberx.settings.all.find`); `pageView` takes the commands its search runs; `pages.desktop()`.
- `framework/core/amberx-skins.ts`: `amberx.skins.side`, which sets light, dark or follow the device for whatever skin
  is on. With no skin picked, it pins the default skin's side.
- `apps/devconsole/main.mjs` + `desktop.css`: the list's Appearance box and search, `settingsDialog()` for every
  settings page, the empty-desktop menu, phone full-screen.
- `apps/devconsole/server/{host,main,user-desks}.ts`: the page in the view, and the skin preview handed to every
  user's settings pages.
- Tests: `framework/core/desktop-settings.test.ts` (new, registered in `ci-checks.mjs`), `settings-page.test.ts`,
  `amberx-skins.test.ts`, and the live `apps/devconsole/clickthrough.test.mjs` (settings checked as a dialog; the list
  checked for Appearance then Desktop settings; "desktop settings" by voice).

## How it was tested

| What | Result |
|---|---|
| `desktop-settings.test.ts`: the order with no apps, with many and while searching; every way in (row, voice, the right-click commands); each section really changes the desktop; reset asked first; level, search, Changed only, Back; skin and side picks; a second user's desktop stays apart | 43 / 43 |
| `settings-page.test.ts` (the list now starts with Desktop settings and Appearance) | 130 / 130 |
| `amberx-skins.test.ts` (skins.side reached by voice), `amberx-shell`, `amberx-settings` | 98, 216, 82 |
| devconsole `host`, `users-desktop`, `desktop-icons`, `hub-service`, `page-errors` | 245, 65, 70, 70, 38 |
| `framework-rules check` | 24 of 25. The one failure is plugin-lifecycle reading gitignored local `apps/*/_claude/shared/` copies, which CI never sees. It is not from this change |
| check-theme, check-console-control, check-json-data-writes, check-ci-scope, check-framework-rules; host bundle builds | pass |
| Real browser: this checkout's host on a throwaway Postgres 16, Chromium at phone (412×915 touch), laptop (1440×900) and very wide (2560×1080), light and dark | Appearance before every row, Desktop settings the first row, no sideways scroll, the desktop settings and an app's settings each in a dialog (full screen on the phone, nothing in a window's body), closing with unsaved text asks first, the right-click menu has Appearance / Desktop settings / All settings, a Harbor + Dark pick restyles the page at once; no page errors in any of the 6 runs |

## Screenshots

| | |
|---|---|
| ![](desktop-settings/phone-light-1-settings-list.png) Phone, light: Appearance in its box, divider, Desktop settings first | ![](desktop-settings/phone-dark-1-settings-list.png) Phone, dark |
| ![](desktop-settings/phone-light-2-search-dark.png) Search "dark": only Appearance has it | ![](desktop-settings/phone-dark-3-desktop-settings.png) Desktop settings, full screen on the phone |
| ![](desktop-settings/phone-light-5-app-settings-dialog.png) An app's settings: a dialog, full screen | ![](desktop-settings/laptop-dark-3-desktop-settings.png) Desktop settings over the list, laptop dark |
| ![](desktop-settings/laptop-light-4-desktop-settings-end.png) Dock and Windows sections | ![](desktop-settings/laptop-dark-5b-unsaved-asks.png) Unsaved text: asked first, *Close anyway?* |
| ![](desktop-settings/laptop-light-6-desktop-menu.png) Right-click on the empty desktop | ![](desktop-settings/laptop-picked-harbor-dark.png) Harbor + Dark picked: the page restyles at once |
| ![](desktop-settings/wide-light-1-settings-list.png) Very wide, light | ![](desktop-settings/wide-dark-5-app-settings-dialog.png) Very wide, dark: an app's settings dialog over its window |

## Not done here, said plainly

- **Sandbox and Brett's approval (rule 23):** not run by this step. The branch still has to go through the sandbox
  and his Approve before it merges.
- **The second, separate review of the running screens (rule 25.9):** not done.
- **The live click-through** (`clickthrough.test.mjs`) is updated but was not run: it needs the deployed container.
- **Library harvest (rule 17):** the dialog and the list's search are port code in `main.mjs` (the new console's
  only port), not a framework library yet.
- **Order of the icons:** only *To the front* and *To the end*, because those are the commands the desktop has. There
  is no one-step move.
- **Phone Connect (rule 22):** no change needed. It reaches every shell command through voice, so "desktop settings",
  "appearance" and the new commands work there as they are.
