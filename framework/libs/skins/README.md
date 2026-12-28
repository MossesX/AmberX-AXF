# Skins (`ai.amberx.axf.skins`)

Every skin the framework ships, the parts a skin sets, how one is checked and how one is put on: one library
(Brett, Dec 27 2026: "Can we make skins a library?"). `library.json` is its description file (name, version,
presets, parts, where each engine lives).

| Piece | Where |
| --- | --- |
| The skins | `framework/assets/skin/*.json` (asset@1, type `skin`): one copy. The presets are listed in `library.json` → `skins.presets`, in the order every app and the desktop offer them |
| The parts a skin sets | `data.desktop` of a skin, desk-skin@1: `framework/core/engines/desk-skin.mjs` (`DESK_SKIN_PARTS`) |
| How one is put on | `framework/core/amberx-look.ts` → `shellLook`: the parts' `--fx-desk-*` tokens join the look's variables, their `data-fx-desk-<part>-<field>` attributes go on the root |
| How one is checked | `npx -y tsx framework/spec/check-skins-library.mts` (CI) |
| Trying one on | the skin preview, `framework/core/amberx-skins.ts` (amberx-skin-preview@1) |

## The parts

Each part is a few choices; the first of each is the framework's own. A skin sets a part as an object of its
fields, or marks it `"framework"`. A part left out, a field left out or a value not on the list is the framework's.

| Part | Fields |
| --- | --- |
| `titlebar` | `height` standard / compact / tall · `fill` surface2 / surface / bg / accent / glass / tint / gradient · `name` start / center · `weight` strong / medium / body · `divider` line / none / accent · `inactive` dim / same / flat · `font` ui / display / mono · `case` asis / caps |
| `buttons` | `shape` lights / round / square / glyph / pill / bevel / pixel / sketch / block · `hover` tint / fill / ring / lift |
| `frame` | `edge` hairline / bold / accent / none / double / bevel / chunky / sketch / pixel / ink / neon · `corners` round / soft / square / xl / wobbly · `shadow` deep / soft / none / float / offset · `glass` solid / frosted / clear |
| `icons` | `tile` squircle / circle / square / rounded / bare / wobbly · `fill` gradient / tone / outline / glass / mono / bevel / ink / neon · `depth` raised / flat / deep / offset · `label` shadow / plate / plain / caps / bubble |
| `dock` | `style` floating / edge / pill / shelf · `marks` dot / bar / glow / ring |
| `menus` | `bar` surface / surface2 / transparent / tint · `corners` asset / square / soft / round / bubble / wobbly |
| `dialogs` | `corners` asset / square / soft / xl / wobbly · `scrim` asset / dim / blur / clear |
| `scrollbars` | `width` thin / auto · `thumb` muted / accent / text / border |
| `statusbar` | `fill` surface2 / surface / bg / tint · `divider` line / none / accent · `badges` pill / square / dot / stamp |
| `phone` | `status` bg / surface / surface2 / accent · `nav` bg / surface / surface2 · `tabs` surface / surface2 / bg / accent |
| `wallpaper` | `light`, `dark`: aurora / mesh / horizon / grid / dots / solid / scan / dune / paper / glass / studio / pinstripe / brushed / bloom / ticker / stone / blocks / void / blueprint / halftone / construction / tiles / pixels / checker |
| `controls` | `edge` asset / ink / sketch / bevel / pixel / glow · `labels` asset / caps |

Every choice comes to one of the look's tokens or a plain number, never a colour, size or font, so a part follows
the skin's colour and style themes on both sides. The wallpapers are drawn by the engine too (`DESK_WALLS`): each side's
is handed over as one token, `--fx-desk-wall`, so the desktop and a skin card lay the same one. A hand-drawn edge
(`wobbly`) is corners that differ a little, as shares of the box's own size; `pixel` steps the corners with shadows;
`bevel` and `chunky` light the top left and shade the bottom right; `neon` is a glow in the accent that never blinks.
Nothing a part draws moves by itself.

## Groups, and what Brett turns down

`skins.groups` puts every preset in one group, Professional or Fun (the Skin Manager's cards and the Appearance box's
Skin list show them under those headings). `skins.proposed` names the skins made on Dec 28 2026 that wait for Brett's
pick; one he turns down goes in `skins.declined` and is offered nowhere (`PRESET_SKINS` leaves it out), its file kept for
the record. The starter is never a preset: it stays the default until he picks.

## The fonts

The type the skins wear ships with the app (`fonts/`, skin-fonts@1, `fonts/fonts.json`): 24 families, each the latin
subset fontsource publishes, unmodified, under the SIL Open Font License 1.1 with its `OFL.txt` beside it. A style theme
names a family by its name; the look (`amberx-look.ts` `fontsOf` / `fontFaceCss`) writes an `@font-face` for every
bundled family it names, served by the host from `/fonts/<family>/<file>.woff2` (the page's CSP allows fonts from
itself only). Comic Sans is not free to ship: the comic skin wears Comic Neue and Bangers.


## What wins

A person's own picks win over the skin: the window bar's size, the side of the window buttons, the size of the
icons and the dock, and a wallpaper of their own (desktop-look@1, dock-prefs@1). An app's icon keeps its glyph;
the skin changes how it is drawn. One person's skin never changes another's (the look is read as whoever asks).

## Adding a skin

Add its file to `framework/assets/skin/` (with both colour themes and its style theme shipped), set every part in
`data.desktop` or mark it `"framework"`, add its id to `skins.presets` and to one of `skins.groups` in `library.json`.
A skin only the AmberX shell wears is tagged `amberx-only` (with its themes and icon pack), so the older apps' baked
assets stay as they are. A font it names that is not bundled yet goes in `fonts/` with its licence. Nothing in the
desktop changes. Run `npx -y tsx framework/spec/check-skins-library.mts`, then look at it:
`npx tsx apps/devconsole/skins-gallery.clickthrough.test.ts --skins <id>` (every skin, light and dark, phone and
computer, with Build Studio's rows, a menu, a dialog and the Settings page) and `node framework/cli/skins-contact-sheet.mjs`.

## Android

Deferred (Android on hold). The phone app follows the skin through the page: the page draws the colour behind the
phone's see-through status and navigation bars, and hands the tab bar its colours over the app's theme bridge
(`axfNativeHost.theme`).
