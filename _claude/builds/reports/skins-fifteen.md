# Fifteen new skins: ten professional, five funny, all tokens (pv1 plan `p-ccf05508`, step 3)

Rules version: d28-17da43a4 (the framework's shipped defaults).

Brett, Dec 26 2026 (voice): "make a bunch of them. They gotta be very super professional ... very clean and
professional, man." Then: "not all of them have to be professional. Some can be funny, like Comic Sans type shit. Make
like 10 or 15 skins. All token driven, of course, different styles."

## The contact sheet (all twenty-five, as they really run)

![All twenty-five](skins-fifteen/contact-sheet.jpg)

Per group: [Professional](skins-fifteen/contact-sheet-professional.jpg) · [Fun](skins-fifteen/contact-sheet-fun.jpg).
Each row: the desktop light and dark (icons, the desktop's right-click menu), two windows (Build Studio on top with real
rows and a row's menu open, Sandbox behind) light and dark, the Settings page with a dialog over it, and the phone light
and dark. The starter stays the default until Brett picks; a skin he turns down goes in `skins.declined` in
`framework/libs/skins/library.json` and is offered nowhere.

## The fifteen

| Skin | Group | The one idea | Type (bundled, OFL) | What sets it apart |
| --- | --- | --- | --- | --- |
| Graphite | Professional | Quiet graphite, thin lines, lots of room | Inter | hairline icons on mono tiles, bare glyph buttons, soft studio light, roomy spacing |
| Boardroom | Professional | Boardroom navy with fine rules | Source Serif 4 names, Source Sans 3 | fine double rule round each window, centred serif titles, an accent rule under the bar, pinstripe wallpaper, capital button words |
| Steel | Professional | Dark steel, dense, for long work | IBM Plex Sans | compact bars, square edges, no shadows, brushed-metal wallpaper, tight rows |
| Lens | Professional | Clear glass over a soft wallpaper | Manrope | clear glass windows and tiles, extra-round corners, floating shadows, a pill dock with rings, colour blooms |
| Folio | Professional | Paper white, editorial type | Newsreader, Fraunces titles | ink on paper, square edges with a deep shadow, bare icons with small-capital names, editorial red |
| Ticker | Professional | A trading floor, dark and exact, numbers first | Inter Tight, JetBrains Mono titles | near black, amber, mono capital titles, outlined tiles, a chart-grid wallpaper, the dense scale |
| Brass | Professional | Warm stone and brass | Nunito Sans, Marcellus titles | engraved capital titles, a brass double rule, round lifting buttons, stone wallpaper |
| Blocks | Professional | Flat and bold, big blocks, no shadows | Archivo | a tall accent bar with heavy capitals, square block buttons, no edge or shadow, big flat colour blocks |
| Pitch | Professional | Deep black for OLED phones | Sora | true black (nothing lit but words and one cyan accent), outlined circle icons, a pill dock |
| Station | Professional | A classic workstation, crisp edges, made modern | Public Sans | solid accent bars, bevelled windows, buttons, tiles and controls, a shelf dock, blueprint wallpaper |
| Funnies | Fun | The comic one | Comic Neue, Bangers titles | inked outlines with wobbly corners and printed offset shadows, speech-bubble menus and icon names, halftone dots with a still burst |
| Crayon Box | Fun | Crayon on construction paper | Patrick Hand, Caveat Brush titles | doubled crayon strokes, wobbly corners, kraft paper by day and black paper at night, sketched controls |
| Web Ring | Fun | A loud nineties home page | Arimo, Bungee titles, VT323 | gradient title bars, chunky bevels on everything, a tiled diamond wallpaper, stamp badges |
| 8-Bit | Fun | An eight-bit game | VT323, Press Start 2P titles | stepped pixel corners on windows, buttons and controls, hard offset shadows, a pixel sky and ground |
| Diner | Fun | A diner menu | Fredoka, Pacifico titles | a neon tube round each window and icon (a glow that never blinks), a checkerboard floor, cherry red by day, pink and teal at night |

Pictures of each: `skins-fifteen/shots/<skin>-light-desktop-desk.jpg`, `<skin>-dark-desktop-home.jpg`,
`<skin>-light-phone-window.jpg`. Original, all of them: no copy of any operating system's look, icons, characters, names
or logo (the glyphs are the framework's own pack in three new strokes).

## What changed

| Piece | Where |
| --- | --- |
| New choices (appended, the framework's own stays first) | `framework/core/engines/desk-skin.mjs`: title bar `gradient`, `font` ui / display / mono, `case`; buttons bevel / pixel / sketch / block; edges double / bevel / chunky / sketch / pixel / ink / neon, `wobbly` corners, `offset` shadow; tiles `wobbly`, fills bevel / ink / neon, `offset` depth, `bubble` names; `shelf` dock; bubble / wobbly menus; wobbly dialogs; `stamp` badges; 14 wallpapers; a twelfth part `controls` (`edge` asset / ink / sketch / bevel / pixel / glow, `labels` asset / caps). The ten skins that ship and the starter gained the new fields at their framework values (shell-only, so the older apps' bake is unchanged) |
| Wallpapers as tokens | `DESK_WALLS`: every wallpaper a background value from the look's tokens, handed to each side as `--fx-desk-wall`; the desktop and the skin cards lay the same one |
| Checks | `deskSkinProblems` adds the focus ring (3:1 on the page and a window) and a gradient bar's far end; `check-skins-library.mts` adds wallpapers drawn from tokens only, groups, declined, the fonts with their licences, every new skin's type bundled |
| The assets | 15 skins, 30 colour themes (each text token at AA on bg and surface; `check-theme-contrast` passes all 62), 15 style themes, 3 icon packs (`amberx-hairline`, `amberx-heavy`, `amberx-block`), all tagged `amberx-only` so the older apps' baked assets stay as they are (`shared-assets.mjs` `AMBERX_ONLY_TAG`) |
| Fonts | `framework/libs/skins/fonts`: 24 families, latin subset from fontsource, unmodified, OFL with `OFL.txt` beside each, `fonts.json` (skin-fonts@1). `amberx-look.ts` `fontsOf` / `fontFaceCss` write an `@font-face` for each family a style theme names; the host serves `/fonts/<family>/<file>` (route in amberx-access@1, CSP `font-src 'self'` already), the image copies them |
| Groups | `library.json` `skins.groups` (professional 16, fun 9), `proposed`, `declined`; `SKIN_FUN` reads it; the Appearance box's Skin drop-down shows the two headings (options carry `group`, the framework drop-down draws them) |
| Desktop CSS | `windows.css`, `icons.css`, `dock.css`, `skin.css`, `wallpaper.css`, `skin-cards.css` draw each new choice by its attribute or token; no rule names a skin |
| Pictures | `apps/devconsole/skins-gallery.clickthrough.test.ts`, `framework/cli/skins-contact-sheet.mjs` |

## Fixed on the way

- **The desktop was squeezed to 250 px under some skins** (Rosewood today on the branch head; any layout with a nav or
  inspector column): the shell's grid gave the desktop the layout's first column. The desktop is now one region edge to
  edge (`wallpaper.css`).
- **Icon buttons had no focus ring**: `axf.css` `.fx-iconbtn { all: unset }` comes after its own `:focus-visible` ring.
  The desktop puts the look's ring back (`skin.css`). The base sheet itself is not changed here: the old console bakes it
  and rule 24 keeps this build off it.
- **The image could not build**: the host imports `framework/libs/skins` (since the step before) but the build context
  never had it. Dockerfile and its ignore file now carry it.
- Seen and redone by looking: Lens's tracking ran words together (now 0); 8-Bit's body font read "Close" as "Olose"
  (now VT323, Press Start 2P for titles only); a sketched card turned into a blob (corners now from the radius token, not
  shares of the box); the comic burst and Blocks' brown block toned and recoloured.
- Held to the framework's own bounds by its checks: Folio and Lens shared every layout token with Meadow and Arctic
  (`asset-map-e2e` wants every pair to differ in layout), so they took layouts nobody else wears (split-review,
  signature-dock); `check-design-language` keeps base sizes at 13 to 16, motion at 80 to 320 ms and icon strokes at 1.5
  to 2.25, so Crayon Box and 8-Bit are 16, Ticker and 8-Bit move at 80 ms, and the three new icon packs stroke at 1.5
  (hairline), 2.25 round (heavy) and 2.25 square (block). Those five were shot again: 167 / 167.
- `walls-proof.test.ts` (8 red, from step 2): every desktop now also has the Skin Manager (for everyone), so its pinned
  tile lists and the user's command count were out of date. Updated: 376 / 376.

## Tests

| Test | Result |
| --- | --- |
| `apps/devconsole/skins-gallery.clickthrough.test.ts` (real console, Postgres 16, Chromium) | 827 / 827 for all 25 skins (light, dark, phone, computer): the skin and side worn, no page error, bundled fonts loaded, title bar and rows at AA, a row's menu and a dialog open, the focus ring seen on a key press, nothing animating for ever, nothing moving once settled with less motion asked for. Lens, Funnies, 8-Bit, Crayon Box and Blocks reshot after the fixes above: all pass |
| `npx -y tsx framework/spec/check-skins-library.mts` | 233 checks, 25 presets, 12 parts |
| `framework/core/amberx-skins.test.ts` 99, `amberx-skin-library.test.ts` 57, `amberx-settings.test.ts` 97, `desktop-settings.test.ts` 73, `settings-page.test.ts` 150, `desktop-look.test.ts` 70, `apps/devconsole/plugins/skins/skins.test.ts` 51, `server/host.test.ts` 277, `page-errors.test.mjs` 38, `asset-map-e2e` 7/7, `skin-layout.test.mjs` 9/9 | all pass |
| `check-theme-contrast`, `check-theme` (1339 files), `check-controls`, `check-chrome-assets`, `check-skin`, `check-skin-coverage`, `check-appearance` (fixtures regenerated for the 30 colour themes), `token-registry check` (376), `shared-assets check` (4 apps, 594), `axf validate --framework` (665), `check-json-data-writes` | all pass |
| `framework-rules.mjs check` | 27 rule checks pass for 288 changed files |
| `ci-scope.mjs tests --run` (what CI runs: everything, a shared asset changed) | 288 / 348 on this box. Of the 60 red, mine and fixed after the run: `asset-map-e2e` (now 9 / 9) and `amberx-walls-proof` (376 / 376), see above. The rest are this box, as in the last two reports: every python test and `console-server-*` (pip refuses: externally-managed-environment), the old console's `.mts` plugin tests and `step:*` (Node 20 has no `--experimental-strip-types`), `check-help-mode` / `check-chrome-interface-tab` / `check-context-lead` / `check-ui-driver-dom` / `check-approvals-menu` / `check-approval-expand` (no jsdom), `deploy-helpers`, `init-templates`, `axf-data-*` (pip), `check-windows` and `step:token-control` (red on clean main here too) |

## Gaps, said plainly

- **UI Review**: not submitted. Its intake is the old console's plugin and data, which rule 24 keeps this build away
  from. The contact sheet is here and Brett sees the real thing in the sandbox (rule 23); his "which stay" goes into
  `skins.declined`.
- **Window placement**: the computer shots show the icons' tops above the windows (the shell places windows; the page
  cannot drag them). The desktop-alone shots show the icons whole.
- Pitch's light side is plain white by design (its idea is the black side); next to Graphite in light the two are
  close in colour but differ in tiles, buttons, corners, dock and type.
- Kotlin twin deferred (Android on hold, `framework/spec/PORTING.md`).
