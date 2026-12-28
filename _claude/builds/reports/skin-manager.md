# The Skin Manager, a desktop plugin (pv1 plan `p-ccf05508`, step 2)

Rules version: d28-17da43a4 (the framework's shipped defaults).

Brett, Dec 26 2026 (voice): "we need a skin manager, so where we can select the skins and stuff." And: "make it a
desktop plugin."

## What changed

| Piece | Where |
| --- | --- |
| The plugin | `apps/devconsole/plugins/skins/` (`plugin.json`, `index.ts`, `screen.ts`, `README.md`, `skins.test.ts`): its own icon (Skins) and window, in no app's nav, `"audience": "everyone"`. Four commands (`screen`, `open`, `list`, `help`) and three settings (Favorites first, Show each skin's line, Group the skins). It keeps nothing: every press runs a shell command |
| The engine | `framework/core/amberx-skin-library.ts` (amberx-skin-library@1), one per shell, so one per person: groups (Professional, Fun, Shared with everybody, Your copies), favorites, hidden skins, a skin tried on, the window's state (search, side, card opened, copy being changed, a question), copies (amberx-skin-copy@1) and what the owner shares. 22 commands in the preview's `amberx.skins.*` family, each with an address and phrases |
| Copies | A copy is a recipe of up to six changes (main color, corners, spacing, table rows plain / shaded, icon style, wallpaper). `copyAssets` turns recipes into a skin, two colour themes and a style theme on top of the shipped assets, so the framework's own engines compile it like any skin. Shipped skins are never changed or deleted. Main colours offered are the accents of the shipped colour themes (no colour made up in code); a typed `#rrggbb` also works, and the words on it take whichever of the theme's own colours reads better |
| Try it on | The host's `look()` (`server/host.ts`) wears `library.trying()`: the desktop and every open window at once, no reload, nothing saved. Keep runs `skins.use` with the side it was tried on; Put it back, closing the Skin Manager's window or signing out ends it |
| Each person their own | Rows in the person's own store (`skin-library.json`, `tables/skin-copies/<id>.json`). The owner's offers (`tables/skin-offers/<id>.json`) and the skin a new account starts with (`skin-shared.json`) are the console's own rows: read by every shell, written only by his. `skins.offer` / `skins.starter` are owner-only (amberx-access@1) and not registered in a user's shell. `user-desks.ts` now also loads plugins on their own that are for everyone |
| The pictures | page@1 gained a `skins` block (`framework/core/engines/page.ts`: cards in groups, or one card's large look). The host serves `/skins.css`: every skin in the person's list, each side, through `lookCss` scoped by `skinCardScope(id, side)` (`amberx-look.ts`). The port draws a small desktop (wallpaper, icons, a window with title bar and buttons, the dock) with the framework's classes inside that scope (`desk/skin-cards.mjs`, `desk/skin-cards.css`, tokens only), so a card is always the skin as it is now. The large look uses the real controls (buttons, field, table with its rows, menu, dialog), `inert` |
| The old preview | `amberx-skins.ts` takes the library: copies can be used, `skins()` (the Appearance Skin list) leaves hidden skins out and lists copies, the starter skin counts for an account with no pick. The dock's Skins button and "skins" open the Skin Manager when it is loaded, "try on the * skin" goes to it; without the plugin everything works as before |
| Reached from | Its icon; the dock's Skins button; More skins in the Appearance box at the top of Settings and in the desktop's hold menu (`desktop-settings.ts`); voice |
| Asset map | `framework/core/engines/console-assets.mjs`: `page:skins.screen`, dialogs `skins.look`, `skins.edit`, `skins.ask`; the card, picture, large look and its menu as parts of `page:amberx.plugin-page` |
| CI | `framework/cli/ci-checks.d/skin-manager.json` runs both tests |

## Pictures (real host, real Postgres, Chromium)

| | |
| --- | --- |
| ![](skin-manager/shots/manager-light.png) Desktop, light | ![](skin-manager/shots/manager-dark.png) Desktop, dark, Neon tried on |
| ![](skin-manager/shots/manager-trying-coral.png) Coral tried on: the whole desktop wears it, Keep / Put it back | ![](skin-manager/shots/manager-bigger-look.png) A card's bigger look, light and dark |
| ![](skin-manager/shots/copy-editor.png) Changing a copy (main color, corners…), live picture | ![](skin-manager/shots/copy-delete-question.png) Deleting asks first |
| ![](skin-manager/shots/phone-light.png) Phone, light | ![](skin-manager/shots/phone-dark.png) Phone, dark |
| ![](skin-manager/shots/user-ann.png) A second user: her own list, no For everybody | |

## Tests

| Test | Result |
| --- | --- |
| `npx -y tsx framework/core/amberx-skin-library.test.ts` | 57 checks: copies compile whole and change only what they say; try on and put back with windows open; closing the window and signing out put it back; Keep on the side tried; three people at once; favorites first; hidden out of Appearance; a copy changed in use changes the look at once, deleted in use (asked first) falls back to its skin, same side; deleted while tried on tries its skin; owner offers and starter, a user cannot |
| `npx -y tsx apps/devconsole/plugins/skins/skins.test.ts` | 51 checks: contract, every page state (list, trying, bigger look, editor, question, nothing found, skins away, phone, user), every press a command with its own address, voice ("try on the coral skin", "keep it"), settings, Appearance and the hold menu agree, removed and put back, uninstalled with nothing left while the look stays |
| `npx tsx apps/devconsole/skin-manager.clickthrough.test.ts` | 33 checks in Chromium on the real console and a throwaway Postgres 16: dock opens it, pictures differ per skin, try on / put back / keep, bigger look, voice, copy edited (picture follows) and deleted in use, two users, phone one card a row with 44 px presses, no page errors |
| `page.test.ts` 64, `host.test.ts` 272, `amberx-skins.test.ts` 98, `desktop-settings` 72, `settings-page` 150, `amberx-access` 25, `check-skins-library.mts` 106, `asset-map-rules` 15, `rules-checks.test` 135, `page-errors.test` 38 | all pass |
| `framework-rules.mjs check` | rule 12 (uninstall leaves nothing) failed on the first run; fixed by the uninstall check in `skins.test.ts` |

## Known gaps

- The plugin's own four commands are not offered to axHub as MCP tools (no `effect` in its manifest: offering them
  would change `deploy/axhub/devconsole.downstream.json`, outside this step's files). Claude still reaches every skin
  action through axHub's `say` and by voice; offering them is a one-line follow-up.
- The sweep's other red lines on this box are the box itself: no `python`, Node 20 without `--experimental-strip-types`,
  no `react` / `jsdom` for some spec checks, pip blocked by PEP 668, the docker port and `/tmp/sweep` in use by
  another run. The devconsole tests that pin exact lists (`users-desktop`, `dock-windows`) were updated: every user
  now also has the Skin Manager, and it runs in one window only.

- "What a new account starts with" applies to every account that never picked a skin (there is no record of when an
  account was made in the shell); an account's own pick always wins.
- A shell re-reads another person's change (an offer, the starter) at most once a second.
- Kotlin twin deferred (Android on hold, `framework/spec/PORTING.md`).
- Rule 23: the sandbox run and Brett's approval come after CI; rule 25.9 (a second, separate review of the running
  screens) is for that stage.
