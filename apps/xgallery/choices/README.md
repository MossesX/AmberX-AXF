# X Gallery look: the choice set

`xgallery-look.json` is the ui-choices@1 file sent to UI Review (`review.mjs submit --kind app --name "X Gallery look"
--choices apps/xgallery/choices/xgallery-look.json`): three options of the main look, each a real `skin` asset in
`src/assets/skin/xgallery-look-<option>.json` together with the colour themes, style theme, layout, nav-menu, toolbar,
banner, theme switch, density, sizing and post-card container it names.

| Option | Skin | Assets |
| --- | --- | --- |
| Ember | `xgallery-look-ember` | `xgallery`, `xgallery-dark`, `xgallery-light`, `xgallery-post-card`, `xgallery-day-night` |
| Studio | `xgallery-look-studio` | `xgallery-studio…` |
| Cinema | `xgallery-look-cinema` | `xgallery-cinema…` |

The app's skin `xgallery` carries Ember (the mockup's own look) until a pick is made; applying a pick means copying the
picked option's `data` into `src/assets/skin/xgallery.json`.

The file lives here and not under `src/assets/`: every JSON file under `src/assets/<type>/` is loaded and validated as
an asset of that type, and a choice set is not an asset.

`shots/` holds the predicted looks (desktop 1440 × 900, phone 412 × 915): the X Gallery mockup (`apps/xgallery-mockup`)
built with each option's assets, with the app's banner asset drawn in place of the mock header.
