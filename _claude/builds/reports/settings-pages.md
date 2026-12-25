# Settings pages: every app and plugin, made by the framework from its settings list

Build pv1, plan `p-9a3c1c05`, step `s-78d38458` (Fable, headless), Dec 25 2026. Brett, Dec 24 2026 (voice): "every app
and every plugin has a full settings page. Nobody builds one by hand: each lists its settings in its manifest, and
the framework makes the page."

## What changed

| Before | After |
| --- | --- |
| An app had a settings screen (Appearance, Files, Notifications, About, Reset). A plugin had none: its settings were saved and answered to voice, with nothing to tap. | Every app and every plugin has a page. A plugin on its own (Rules) has it in its own window; a plugin of an app (Sandbox) has its own page in its app's window. |
| A plugin could list four kinds of setting (switch, number, text, choice). | Nine kinds, one list for apps and plugins (settings-list@1): switch, choice, number, text, color, time, list, file, key kept on axHub. |
| No search, no per-setting reset, nothing said what differs. | Search, Changed only, a Reset on every setting that differs (with Undo), Reset all after a question, and a count of what differs. |
| No Opens in in the new console. | Opens in for a plugin with a screen (its own window, a tab, a dialog; a plugin of an app opens inside it) and its desktop icon on or off, brought over from the old console's placement@1. |
| No one place for settings. | The dock's Settings lists every app and plugin with the way to its page; also the gear, right-click menus (window title bar, desktop icon, a plugin's nav entry) and voice. |
| Nothing checked a manifest's settings. | CI check `settings-check` and the rule `settings-page-from-the-list` in the rules store (framework rule 27, On). |

## Files

- `framework/schemas/settings-list.json`: the kinds, levels, sections every page has, Opens in choices, and what counts as a page of its own.
- `framework/core/settings-list.ts`: the list's contract (what each kind takes, spoken values, a plain name, what breaks the rule).
- `framework/core/settings-page.ts`: the pages (sections, controls, search, differs, reset, Opens in, the Settings place) and the eleven `amberx.settings.*` commands.
- `framework/core/settings-check.mjs`: the CI check. Tests: `settings-check.test.mjs`, `settings-page.test.ts`.
- Wired into: `amberx-plugin-contract.ts` and `amberx-plugin-loader.ts` (the nine kinds, `noSettings`, "<plugin> settings" opens the page, a key is never answered), `amberx-apps.ts` (an app manifest may hold `settings` / `noSettings`), `amberx-settings.ts` (Reset settings covers listed settings; "<plugin> settings" is handed on), `apps/devconsole/server/main.ts` and `host.ts`, `apps/devconsole/main.mjs` and `desktop.css` (the controls, search, the place, menus, a dialog and a tab), `apps/devconsole/app.manifest.json` (`noSettings`).

The splitter expected `framework/core/settings-page.tsx`. The new console's page is plain script with no build step
and no React, and the page engine is pure data like the rest of `framework/core`, so the file is `settings-page.ts`.

## Proof

| Line of the professional-grade rule | Shown by |
| --- | --- |
| Complete: every control works | `settings-page.test.ts` (111 checks) changes one of every kind; the browser walk below presses them |
| Every state | nothing found, every setting on its default, no settings of its own (with why), no file store (locked, says why), not installed (says what to do) |
| Phone, laptop, light and dark | screenshots below; the walk checks no sideways scroll at 412 and 1440 wide |
| Keyboard, voice, screen reader | every control has a label and an address; menus move with the arrow keys and close with Escape; every action is a command with words to say |
| Safe | reset one has Undo; reset all, removing a key and removing a file ask first |
| Its help, tests and uninstall | `apps/devconsole/README.md` (Settings pages); tests above; an uninstalled app or plugin leaves no row (tested) |

Local browser walk (the host wired the way `server/main.ts` wires it, rows in memory, Playwright, desktop 1440 x 900 and
phone 412 x 915, light and dark): the Settings place, Rules settings, a change, search, nothing found, Changed only,
Reset with Undo, every level, a dialog, a tab, the right-click menu, the desktop icon off and on, "sandbox settings"
by voice, a number typed and saved, Reset all pressed twice, Dev Console's page with its Plugins section. No page
error, no sideways scroll.

![The Settings place](settings-pages/desktop-light-01-settings-place.png)
![Rules settings, Administrator level](settings-pages/desktop-light-08-opens-in.png)
![Nothing found](settings-pages/desktop-light-05-nothing-found.png)
![Rules as a dialog, dark](settings-pages/desktop-dark-09-dialog.png)
![The right-click menu of a window](settings-pages/desktop-light-11-context-menu.png)
![Sandbox settings on a phone](settings-pages/phone-light-13-sandbox-settings.png)
![The Settings place on a phone](settings-pages/phone-light-01-settings-place.png)

## Not done here, said plainly

- **Inside an app, for a plugin that stands on its own.** A plugin on its own (Rules) opens in its own window, a tab
  or a dialog. Showing it inside another app needs the loader to move a plugin between an app and the desktop; that
  choice is not offered to it rather than offered and dead.
- **Appearance of a plugin of an app.** It is drawn inside its app's window, so it wears the app's look. Its page
  shows the app's two Appearance settings and says a change changes the app.
- **The live click-through** (`apps/devconsole/clickthrough.test.mjs`, step 13 added: "all settings" by voice) runs
  on the VPS against the running container, after a deploy. It was not run here.
- **The sandbox approval** (rule: Brett approves in the sandbox before a merge) is the pull request step's.
- **Kotlin twin**: deferred, Android is on hold.
