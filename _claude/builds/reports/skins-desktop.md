# A skin changes the whole desktop and every app on it (pv1 plan `p-ccf05508`)

Rules version: d27-e5782169 (the framework's shipped defaults).

Brett, Dec 26 2026 (voice): "I want some skins ... make a bunch of them ... change everything from icons to the title
bars, whatever you call them. Status bars." And: "when you select the skin, all the apps you run from the desktop
need to follow it." Dec 27: "Can we make skins a library?"

## What changed

| Piece | Where |
| --- | --- |
| The parts a skin sets (desk-skin@1) | `framework/core/engines/desk-skin.mjs` (+ `.d.mts`): title bar, window buttons, window edge, app icons, dock, menus, dialogs, scroll bars, status bar and badges, phone bars, wallpaper (light / dark). Each field is a choice from a fixed list; the first is the framework's own. A part left out or marked `"framework"` is the framework's. Every choice comes to a token or a plain number, never a colour, size or font |
| Put on | `framework/core/amberx-look.ts`: the parts' `--fx-desk-*` tokens join the look's variables and their `data-fx-desk-<part>-<field>` attributes go on the root; `ShellLook.desk` (the parts as worn) and `ShellLook.phone` (the phone app's tab bar colours as plain values per side) |
| The ten presets | `framework/assets/skin/{harbor,meadow,sandstone,rosewood,arctic,daybreak,sage,coral,terminal,neon}.json`: each sets every part, each different (the closest two, Sage and Terminal, still differ in 11 of 32 fields; the check asks for 8). The starter marks every part `"framework"` |
| The library | `framework/libs/skins/` (`library.json` name, version, description, presets, parts, engines; `README.md`; `index.ts`). `amberx-settings.ts` reads `PRESET_SKINS` from it: a new skin is its file plus a line in `skins.presets`, nothing in the desktop changes |
| The desktop | `apps/devconsole/desk/windows.css`, `icons.css`, `dock.css`, `wallpaper.css` and a new part `skin.css` read only those tokens and attributes (no rule for one skin anywhere). `look.mjs` stamps the skin's wallpaper for the side worn and hands the phone app its colours. `skins.mjs` draws the preview's sample desktop |
| The skin preview | A new first card, *The desktop*: two windows (one on top, one behind), a menu bar, a status bar with badges, icons, the dock with open and on-top marks, on the skin's wallpaper; under it every part in words and whose it is (`amberx-skins.ts` `skinDeskWords`) |
| The older apps | `framework/cli/shared-assets.mjs` `SHELL_ONLY_FIELDS`: console-web, axhub-web, Molly and X Gallery draw no desktop, so their baked skins leave `data.desktop` out and stay byte-identical. The old console is not touched (rule 24) |
| The phone app | No Android code (on hold). The page sends the skin's tab bar colours over the existing `axfNativeHost.theme` bridge (the app's tab strip and the area behind its bars while it pads the page); `skin.css` paints behind the phone's see-through status and navigation bars when the page draws under them. Separate native status / navigation colours: deferred, `framework/spec/PORTING.md` |
| Checks | `framework/spec/check-skins-library.mts` (CI, `framework/cli/ci-checks.d/skins-library.json`); `apps/devconsole/skins.clickthrough.test.ts` (browser, on the real console) |

What a person set for themselves wins over the skin: the window bar's size (Small / Large over the skin's height),
the side of the window buttons (not a skin part), the size of the icons and the dock, and a wallpaper of their own.
An app's icon keeps its glyph and tone; the skin changes the tile.

## The parts, skin by skin

| Skin | Title bar | Buttons | Window edge | Icons | Dock | Wallpaper light / dark |
| --- | --- | --- | --- | --- | --- | --- |
| Harbor | standard, raised surface, name left, flat behind | square, fill on hover | hairline, soft corners, soft shadow | rounded, flat tone | edge to edge, bar marks | horizon / horizon |
| Meadow | tall, surface, name centred, no line | bare glyphs | round corners, soft shadow | circles, flat | floating, dots | paper / dune |
| Sandstone | tall, accent tint, centred, accent line | one pill, fill | bold edge, deep shadow | rounded, gradient, deep, name plates | floating, bars | dune / dune |
| Rosewood | tint, name left | lights, lift | extra-round, floating shadow | squircle, gradient | pill, glow | aurora / glass |
| Arctic | compact glass, centred, same behind | lights, ring | round, clear glass, floating | glass tiles, name plates | floating, glow | glass / aurora |
| Daybreak | accent bar, white name | round, fill | no edge, soft corners | circles, flat tone | edge to edge, bars | mesh / solid |
| Sage | compact, page colour, line | square, ring | bold edge, square, no shadow | outlined squares, small caps | edge to edge, bars | grid / grid |
| Coral | tall tint, centred | round, lift | extra-round, deep | circles, gradient, deep | pill, dots | dots / mesh |
| Terminal | compact, page colour, plain weight | bare glyphs, fill | accent edge, square, no shadow | mono squares, small caps | edge to edge, rings | paper / scan |
| Neon | glass, centred, accent line | one pill, ring | accent edge, round, frosted, floating | outlined squircles, deep | pill, glow | grid / mesh |

Menus, dialogs, scroll bars, status bar and the phone's bars differ too: `library.json` and each skin's
`data.desktop`.

## Every app and plugin there is today, in four skins, light and dark

From the browser click-through (`--only apps`): each opened in its window in Harbor, Terminal, Neon and Coral, light
and dark. *Seen* = the window wears the skin (the skin and side in force, its title bar the same as every other
app's), nothing in it sets a colour, size or font of its own, and the page logged no error.

| App or plugin | Harbor L | Harbor D | Terminal L | Terminal D | Neon L | Neon D | Coral L | Coral D |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Build Studio | seen | seen | seen | seen | seen | seen | seen | seen |
| Phone Connect | seen | seen | seen | seen | seen | seen | seen | seen |
| Pipeline | seen | seen | seen | seen | seen | seen | seen | seen |
| Rules | seen | seen | seen | seen | seen | seen | seen | seen |
| Sandbox | seen | seen | seen | seen | seen | seen | seen | seen |
| Users | seen | seen | seen | seen | seen | seen | seen | seen |

These are every icon on the desktop. The Dev Console app has no icon of its own (Dec 26 2026): its plugins are the
icons above. The static half: `check-skins-library.mts` runs the theme check on every source file of the desktop and
its plugins (67 files) and names any colour, size or font of their own by file and line: none.

## Tests

| Test | Result |
| --- | --- |
| `npx -y tsx framework/spec/check-skins-library.mts` | 106 checks pass (10 presets, 11 parts; includes proof it fails a missing part, a bad value, white on yellow, a small button) |
| `apps/devconsole/skins.clickthrough.test.ts --only live` | 14 / 14: "use the terminal skin" said by voice reaches the two open windows with no reload and the typed words kept; title bar, edge, buttons, dock, icons and wallpaper change; dark picked in Settings the same; a window opened later starts in it |
| `--only apps` | 97 / 97 (table above) |
| `--only users` | 3 / 3: the owner's pick never changes the second user's, nor hers his |
| `--only phone` | 6 / 6: the phone app is handed the tab bar's colours (light and dark), window buttons a finger's size, the person's own bar size wins over the skin's |
| `--only preview` | 22 / 22: every preset's sample desktop, light and dark |
| `server/host.test.ts`, `page-errors.test.mjs` | 271 / 271, 38 / 38 |
| `tsc -p framework/libs/tsconfig.json` | clean |
| `shared-assets.mjs check` | 4 apps ship all 594 shared assets |
| `framework-rules.mjs check` | 27 rule checks pass for the change |
| `ci-scope.mjs tests --run` | see the end of this report |

## Pictures

`skins-desktop/`: the sample desktop of every preset, light and dark (`preview-<skin>-<side>.jpg`), the live switch
(`live-*.jpg`), the phone (`phone-*.jpg`) and one app per skin and side (`apps-*.jpg`).

## Gaps, said plainly

- **Android (on hold):** no Kotlin twin of desk-skin@1; the phone app's own status and navigation bars get one colour
  (the tab bar's) through the existing bridge, not three. PORTING.md has the native half.
- **UI Review:** not submitted from this step. The UI Review intake lives in the old console's plugin, which rule 24
  keeps this build away from; rule 23's sandbox approval is how Brett sees it.
- The side of the window buttons is the person's alone; no skin sets it.

## Traps for the next build

- An edit to `framework/assets/skin/*.json` turns `shared-assets.mjs check` red for the four apps with baked copies
  (off limits). A field only the desktop reads goes in `SHELL_ONLY_FIELDS`.
- The surface-opacity rule wants `--fx-opacity-` in every surface background: engine tokens are plain colours and
  the CSS mixes them.
- `host.test.ts` bans `--fx-` text in the page script: values for the phone app are worked out on the server.
- `ci-scope tests --run` runs `npm ci` in apps/devconsole: never with a symlinked node_modules.

## `ci-scope tests --run` (what CI runs for this change)

The change touches shared code (a skin asset), so CI runs everything: 347 tests, 288 passed on this box. Of the 59
that failed here:

- **Mine, fixed:** `check-token-registry` (the 30 new `--fx-desk-*` tokens registered with `token-registry.mjs sync
  --write`, now `✓ 361 tokens`) and `asset-map-rules-test` (rule 19: the sample desktop's window and menu bar now say
  which mapped asset they belong to, `page:amberx.skin-preview` and its `#menu` part; now passes).
- **Fail the same on clean main on this box:** `check-windows`, `step:token-control` (run side by side on a clean
  copy of main at `666055edb`).
- **This box, not the change:** every `python …` test (pip refuses a system install: externally-managed-environment),
  the old console's `.mts` plugin tests and `check-approvals-menu` / `check-approval-expand` / `check-ui-driver-dom`
  (module resolution under Node 20 / no jsdom here), `deploy-helpers` (pip), `init-templates` (a stale /tmp/sweep from
  another run). Its next-ts part was run again in a fresh folder: builds. The baked type check (X Gallery copy,
  framework re-baked, `tsc --noEmit`) is clean.
