# Settings: no levels and no Where it opens (build p-e33c2e88, step s-b06efadb)

Brett, Dec 31 2026 (voice): "every settings interface has the simple basic developer and administrator. I don't want
that anymore. I just want everything." About Where it opens: "none of them do anything", "rip out the where it opens.
In every settings".

Rules version this step had: d28-b55a7c63 (the framework's shipped defaults).

## What is gone

| Thing | Where it was | Now |
| --- | --- | --- |
| Level toolbar (Simple / Basic / Developer / Administrator) | every app's settings screen, every plugin's page, Desktop settings | not drawn; the screen data has no `level`, `levelBar` or `levels` |
| "More settings" container | `apps/devconsole/desk/settings-list.mjs` | gone: every setting is in its own section |
| Commands and voice words | `amberx.settings.level`, `amberx.settings.levelbar`, `amberx.desktop.settings.level`, `amberx.desktop.settings.levelbar` | not registered; "settings level simple", "hide the level toolbar", "desktop settings level *" pick nothing |
| Saved level | `level` / `levelBar` rows under `apps/<id>` (`settings.json`), the shell's `desktop-settings.json` | never read; the app's rows go at its next save, the desktop's row when Desktop settings is opened |
| Engine use | `settingsui` in `amberx-settings.ts`, `desktop-settings.ts`, `settings-page.ts`, `amberx-files-commands.ts`, `amberx-users.ts`, `desktop-look/leave/tips/widgets.ts` | none of them imports it |
| Level in a manifest | settings-list@1 `level`, required by the check | not asked for; one of the old four is read and ignored; anything else is refused as a mistake |
| Level toolbar asset | `toolbar:amberx.settings-level` in the console's asset map | removed (the settings page now holds its search bar) |
| Where it opens row | every plugin page (Opens in section), Desktop settings → Windows | gone; the section is now `Desktop` and holds only Show on desktop |
| `amberx.settings.opens` and "opens in a tab / a dialog / its own window" | `settings-page.ts` | not registered |
| `OPENS_IN`, `OpensIn`, `OPENS_IN_KEYS`, `opensChoices`, `opensDefault`, `placement` on a page | `settings-list.ts`, `settings-page.ts`, `schemas/settings-list.json` | removed; a setting named `placement` may not be listed |
| Saved choice | `settings-page.json` under `plugins/<id>` | never read; the row is removed the first time the owner's page is looked at |
| React settings library | `framework/libs/settings/index.tsx`, `levels.tsx` | no level toolbar, no level editor, no "More settings"; `levels.tsx` deleted |

`apps/devconsole/desk/windows.mjs` still has `opensInOf` (a later step of this build takes it out). It reads
`placement` off the page, which is no longer there, so every window is drawn as a floating window already.

## On the real screen

`apps/devconsole/settings-no-levels.clickthrough.test.ts` serves the real page from the real host and opens the
settings in a browser, on a computer and a phone, light and dark (42 checks). The apps on it list settings the way a
manifest written before did (each names one of the four old levels), and the store starts with what was saved
before: a level and a hidden toolbar for Notes and for the desktop, and a Where it opens choice. Every setting is on
the page and in sight, there is no level toolbar, no "More settings" and no Where it opens; "settings level simple"
and "opens in a tab" change nothing; the old rows are gone from the store afterwards.

| Notes settings, computer, light | Notes settings, phone, dark |
| --- | --- |
| ![Notes settings on a computer](settings-no-levels/notes-settings-computer-light.png) | ![Notes settings on a phone](settings-no-levels/notes-settings-phone-dark.png) |

| Desktop settings, computer, light | Desktop settings, phone, dark |
| --- | --- |
| ![Desktop settings on a computer](settings-no-levels/desktop-settings-computer-light.png) | ![Desktop settings on a phone](settings-no-levels/desktop-settings-phone-dark.png) |

"Note tint" was Developer and "History kept" was Administrator in the manifest; both show. The look of the page is
as it was: the steps after this one build the new settings interfaces.

## Every setting that was Administrator, and what decides it now

The level never locked anything: Administrator only un-hid the row. What keeps these from another user is who is
signed in.

| Setting | Was | What decides it now |
| --- | --- | --- |
| Files → Keep free on the server (`files.reserve`) | Administrator | The owner's shell only. A user's shell is made with `mine: true` (`apps/devconsole/server/user-desks.ts`): its Files section ends before this row and the command `amberx.files.reserve` is not in it (`FILES_USER_COMMANDS`). |
| Files → Files nobody refers to (`files.orphans`) | Administrator | Same: not in a user's section, and `amberx.files.orphans.remove` is not in a user's shell. |
| Desktop settings → Tips for users (`desktop.tips.users`) | Administrator | Whose desktop it is (`who === 'owner'` in `tipsSettings`). The command `amberx.tips.users` is registered on the owner's desktop alone and needs the owner's `policy.set`. |
| Build Studio: Loop check (three numbers) | Administrator in its manifest | The plugin is the Dev Console's (`audience: owner`): never loaded in a user's shell. |
| Rules: Rule numbers count the rules of | Administrator | Plugin `audience: owner`. |
| Phone Connect: Notices kept in the list | Administrator | Plugin `audience: owner`. |
| Pipeline: switch wait, proof wait, slow the runs | Administrator | Plugin `audience: owner`. |
| Sandbox: History kept | Administrator | A plugin of the Dev Console (`audience: owner`). |
| xGallery: Seconds a full-size link works | Administrator | Plugin `audience: owner`. |

Also checked, though they were Developer: Files → Server and Warnings (owner's shell only, as above), and the Users
section (added on the owner's Dev Console and Users pages only, in `apps/devconsole/server/main.ts`).

Tests that hold it: `framework/core/desktop-settings.test.ts` (a second user has no Tips for users and no command
for it), `apps/devconsole/server/users-desktop.test.ts` (a user's app page and Desktop settings have no owner-only
setting and no command that changes one), `apps/devconsole/server/files-store.test.ts` (the owner's Files section
has every row with no level).

## Old console

Nothing under `apps/console-web` changed. Its container builds from its own baked copy (`src/axf`), which still has
its level toolbar. Its CI build re-bakes the shared framework and type-checks it strictly: the files this step
changed pass that check (run here against a re-baked copy). `engines/settingsui` itself is untouched, because the old
console's Phone Connect overlay settings and the chrome-settings dialog of `framework/react` import it.

`framework/assets/help/framework.json` is left as it was: it is a shared asset baked into every app, and changing it
would need the old console's baked copy changed too. It keeps a few help lines for the level toolbar that nothing
shows any more.

## Left for others (not done here, on purpose)

- `framework/react/components/ChromeContext.tsx`: the right-click Settings… dialog of tab groups and toolbars in the
  React apps still has its own Level picker. Taking it out means changing every app's six `chrome-<type>` settings
  copies, the old console's included.
- `framework/core/desktop-dock.ts` (changed by the dock step of this build): its option rows still carry a `level`.
  Desktop settings drops it, so no setting on the page has one; the dock's own page is a later step's.
- Manifests of the new console's plugins still name `"level"` (43 lines). They are read and ignored; the templates
  and the plugin contract are another step's.

## Found on the way, not from this step

- `apps/devconsole/server/host.test.ts` ended early with exit 0 and no summary: the tab-name step's page script uses
  `MutationObserver`, which the stand-in page of `page-errors.test.mjs` did not have. Fixed here (one line in the
  stand-in page); the host test runs to its end again.
- `host.test.ts` "the page and its script write no colour, size, font or token" is red: `apps/devconsole/desk/tab-name.mjs`
  names `--fx-surface` / `--fx-accent` in page script. Not fixed here (another step's file).
- `framework/templates/react-ts/src/views/RulesProbe.tsx` was a probe file committed by mistake with the Icons step;
  it made `check-theme` red. Removed.
- The old console's strict type check of the re-baked core has 64 errors in other steps' test files
  (`desktop-layout`, `desktop-tabname`, `desktop-toolbar`, `windows`, `icon-names`, `icon-pack`: `node:` imports and
  unchecked index reads). Not fixed here.
- `framework/core/engines/asset-map-e2e.test.mjs` "meadow and folio differ in layout" fails on the commit this step
  started from.
