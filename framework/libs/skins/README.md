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
| `titlebar` | `height` standard / compact / tall · `fill` surface2 / surface / bg / accent / glass / tint · `name` start / center · `weight` strong / medium / body · `divider` line / none / accent · `inactive` dim / same / flat |
| `buttons` | `shape` lights / round / square / glyph / pill · `hover` tint / fill / ring / lift |
| `frame` | `edge` hairline / bold / accent / none · `corners` round / soft / square / xl · `shadow` deep / soft / none / float · `glass` solid / frosted / clear |
| `icons` | `tile` squircle / circle / square / rounded / bare · `fill` gradient / tone / outline / glass / mono · `depth` raised / flat / deep · `label` shadow / plate / plain / caps |
| `dock` | `style` floating / edge / pill · `marks` dot / bar / glow / ring |
| `menus` | `bar` surface / surface2 / transparent / tint · `corners` asset / square / soft / round |
| `dialogs` | `corners` asset / square / soft / xl · `scrim` asset / dim / blur / clear |
| `scrollbars` | `width` thin / auto · `thumb` muted / accent / text / border |
| `statusbar` | `fill` surface2 / surface / bg / tint · `divider` line / none / accent · `badges` pill / square / dot |
| `phone` | `status` bg / surface / surface2 / accent · `nav` bg / surface / surface2 · `tabs` surface / surface2 / bg / accent |
| `wallpaper` | `light`, `dark`: aurora / mesh / horizon / grid / dots / solid / scan / dune / paper / glass |

Every choice comes to one of the look's tokens or a plain number, never a colour, size or font, so a part follows
the skin's colour and style themes on both sides.

## What wins

A person's own picks win over the skin: the window bar's size, the side of the window buttons, the size of the
icons and the dock, and a wallpaper of their own (desktop-look@1, dock-prefs@1). An app's icon keeps its glyph;
the skin changes how it is drawn. One person's skin never changes another's (the look is read as whoever asks).

## Adding a skin

Add its file to `framework/assets/skin/` (with both colour themes and its style theme shipped), set every part in
`data.desktop` or mark it `"framework"`, and add its id to `skins.presets` in `library.json`. Nothing in the
desktop changes. Run `npx -y tsx framework/spec/check-skins-library.mts`.

## Android

Deferred (Android on hold). The phone app follows the skin through the page: the page draws the colour behind the
phone's see-through status and navigation bars, and hands the tab bar its colours over the app's theme bridge
(`axfNativeHost.theme`).
