# On the desktop no app or plugin shows Appearance (Dec 27 2026)

Plan p-912962bd. Brett, Dec 26 2026 (voice): "when I'm using the desktop, I don't need the appearance sections in
every settings interface." And: "it's just appearance by itself. So appearance isn't showing any of the apps or
plugins things when you're running it from the desktop."

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

**No Appearance on any settings page on the desktop.** The section (Skin, Light or dark) is gone from every app's
page, every plugin's on its own and every plugin's of an app, for every user, and an app or plugin added later has
none either. A page now starts with the owner's own sections, then Notifications, About and Reset.

**The look is set once.** The Appearance box at the top of the desktop's Settings (the step before this one) is the
only place, and everything on the desktop wears it. Each user's pick is their own.

**By voice it means the whole desktop.** "Dark mode" and "use the harbor skin" used to change the app on top. They
are the same two commands (`amberx.settings.mode`, `amberx.settings.skin`); on the desktop they hand over to the
desktop's own (`amberx.appearance.side`, `amberx.appearance.skin`), so Phone Connect and anything else that says or
sends them needs no change.

**An app that was given a look of its own** wears the desktop's look on the desktop. What was picked for it is not
deleted: the rows stay on axHub as they were saved, the page, the voice and *Reset settings* never touch them (Reset
now asks only about notifications and the settings level), and the host says at start which apps have one. It is
what the app wears when it is opened on its own, outside the desktop, where its settings keep Appearance.

**Apps with a look of their own, counted** (read-only, Dec 27 2026, each console's own database login):

| Where | Apps installed | Apps given a look of their own |
|---|---|---|
| The live console (devconsole.amberxai.com), the owner and every user | devconsole, phone-connect, users | **0** |
| The sandbox | devconsole | **0** |

So nothing changes its look on the day this lands. The path is proven on a scratch console instead (below): an app
given Harbor + Dark by the code before this step wears the desktop's look after it, and its two rows are still there.

**A setting that only happens to be about looks stays.** Row height, a chart's colours, a tint: they are the app's
own, listed in its manifest, and stay on its page. Only the shared Skin and Light or dark went.

## How it works

| Piece | What it does |
|---|---|
| `createAppSettings({ desktop: true })` (`framework/core/amberx-settings.ts`) | A host that is the desktop says so. The page is the default layout without the two look settings, wherever a skin or an asset put them (`desktopSettingsLayoutOf`, `framework/core/engines/default-settings.mjs`); `looks()` names no app, so no window gets a stylesheet of its own; `ownLooks()` still says what each app was given; the two voice commands hand over to the desktop's. Without `desktop` (an app opened on its own) everything is as it was. |
| `apps/devconsole/server/main.ts`, `server/user-desks.ts` | Both hosts of the desktop (the owner's, and every user's own) make their app settings with `desktop: true`. |
| `framework/core/settings-page.ts` | A plugin of an app took its Appearance from its app's page, so it has none on the desktop either. |
| The rule `settings-page-from-the-list` (`framework/schemas/framework-rules.json`) | "Every page has Appearance" now reads: an app opened on its own has it; on the desktop no app's or plugin's page does, the look is set once in the box at the top of Settings; a look an app was given is kept; a setting of its own that is only about looks stays. A build fails if it puts Appearance on a page on the desktop. Its checks gained `app-settings-test` and `desktop-settings-test`. |
| `settings-check` (`framework/core/settings-check.mjs`, runs on every change) | New kind `desktop-look`: fails a manifest that lists a setting in a section called Appearance, or one that is the skin or light or dark itself, and a host of the desktop (`apps/<app>/server/`) that makes app settings without `desktop: true`. |
| CI | New check `app-settings-test`: `amberx-settings.test.ts` and `default-settings.test.mjs` were in no CI check before this step. |

**Brett's own copy of the rule** in the rules store (live, read-only): it is the shipped default, never edited
(`source: default`, `edited: []`), so it does not differ and follows the new text at the next seed. Nothing of his
was changed by hand.

## How it was tested

| What | Result |
|---|---|
| `settings-page.test.ts`: every page on the desktop opened one after the other (an app, a plugin on its own, a plugin of an app, a plugin with no settings, an app added later) shows no Appearance; the look an app was given is not worn and not deleted; its own tint and row height stay; opened on its own the app and its plugin keep Appearance | 143 / 143 |
| `amberx-settings.test.ts`: on the desktop Notifications, About, Reset only; no look worn; "dark mode", "use the clinic skin" and Default by voice go to the desktop; Reset keeps the look; the same rows read by an app on its own give its look back; a layout a skin rearranged still has neither setting | 97 / 97 |
| `desktop-settings.test.ts`: "dark mode" and "use the harbor skin" by voice with an app on top change the whole desktop and give no app a row | 72 / 72 |
| `settings-check.test.mjs` (one example that passes and one that fails for each new thing), `settings-check` on this checkout | 38 / 38, pass |
| `default-settings.test.mjs` | 8 / 8 |
| devconsole `host` (settings block rewritten for the desktop), `users-desktop`, `files-store`, `desktop-icons`, `dock-windows`, `accounts` | 251, 66, 53, 70, 15, 103 |
| rules: `rules-store`, `rules-book`, `rules-owners`, `rules-checks.test`, the Rules plugin | 101, 74, pass, 101, 240 |
| The 109 CI checks whose paths this step's files touch, plus the always-on scanners (walls-proof among them: 368 / 368 on the real host, Postgres 16 and the file service) | 103 pass. The 6 that do not are not from this change: three tests of the old console call `python`, which this machine does not have (run with python3: 34, 15 and 42 pass); `init-templates` found `/tmp/sweep` left by an earlier run; `check-settings-open` and `plugin-lifecycle` read gitignored local `apps/*/_claude/shared/` copies that CI never sees |
| `framework-rules check` | 24 of 25. The one failure is the same `plugin-lifecycle` reading of gitignored local copies, as in the step before |
| Real browser: the base commit's console gives Users Harbor + Dark on a throwaway Postgres 16, then this checkout's console on the same rows, Chromium at phone (412×915 touch), laptop (1440×900) and very wide (2560×1080), light and dark | 72 / 72: the start-up line names the app; all 6 pages (every app and plugin) have no Appearance; the app's window wears the desktop's look, not Harbor; by voice the whole desktop goes Harbor + Dark and the box at the top of Settings shows it; no sideways scroll, no page errors; the two rows are still in Postgres at the end |

`walls-proof.test.ts` (each of three people now picks their look in the Appearance box of their own Settings, and
their app's page is checked for no Appearance) and the click-through (`clickthrough.test.mjs`, step 5: no Appearance
on the app's page, "dark mode" by voice makes the whole desktop dark and the side is put back) were updated on
purpose. The click-through runs against the sandbox and was not run from here; it was syntax-checked.

Not done from this step: nothing was sent to the old console's UI Review (new console only), and the sandbox
approval is the pipeline's next stop.

## For Brett

- No host opens an app on its own, outside the desktop, yet. The looks that are kept have nowhere to show until one
  does. With 0 apps holding one today nothing is waiting on it; if apps on their own are wanted it is its own build.
- The Android AXF Console app was not tried (Android is on hold).

## Screenshots

| | |
|---|---|
| ![](desktop-no-appearance/before-laptop-light-app-settings.png) Before: Users settings start with Appearance, and its window wears Harbor, dark | ![](desktop-no-appearance/laptop-light-1-app-settings.png) After, same rows: no Appearance, and the window wears the desktop's look |
| ![](desktop-no-appearance/laptop-dark-1-app-settings.png) The same page, dark | ![](desktop-no-appearance/phone-light-1-app-settings.png) Phone, light |
| ![](desktop-no-appearance/phone-dark-2-plugin-of-app-settings.png) A plugin of an app (Build Studio), phone, dark | ![](desktop-no-appearance/laptop-light-3-plugin-alone-settings.png) A plugin on its own (Phone Connect) |
| ![](desktop-no-appearance/wide-light-2-plugin-of-app-settings.png) Very wide | ![](desktop-no-appearance/laptop-light-4-voice-harbor-dark-whole-desktop.png) "Dark mode" and "use the harbor skin" by voice: every window wears it |
| ![](desktop-no-appearance/phone-light-5-settings-place-appearance.png) The one place the look is set: the box at the top of Settings | ![](desktop-no-appearance/wide-dark-5-settings-place-appearance.png) The same, very wide |
