# Named assets: every UI element is a named asset

Design note for build `named-asset-rule` (step s1, Dec 9 2026). No code yet: this note is what steps s3–s15 build from.
Two decisions are Brett's (step s2); they are at the end with a recommendation each and the answers recorded in s2.

## The rule in one paragraph

Everything drawn is an asset with a name. A single control (a Save button, a volume slider) is an **element asset**. A
thing that holds controls (a toolbar, a menu, a dialog) is a **parent asset**. Every asset has one id that is unique
across the whole system: `<ns>.<type>.<name>`, e.g. `axf.button.save`, `axf.toolbar.editor`. Layouts and parents never
carry a control inline: they hold **slots**, and a slot is bound to an asset id. Swapping, drag-and-drop and hot-swap
are all the same operation: rebind a slot to another id whose type the slot accepts. The kernel does not change: the
type registry is already open, and tiers, slots and the id rule are data in `framework/schemas/asset-types.json`.

## What is there today (measured on main, Dec 9 2026)

- `asset-types.json`: 55 types, no tier. `asset-types.android.json`: 11 more (including `window`).
- Envelope id rule: `^[a-z0-9][a-z0-9-]{1,47}$`. No dots, so no namespace. An id is only unique inside its type:
  43 of the 412 distinct starter names are used by more than one type (`amber-signature` is a button, a slider, a
  container, a dialog, a popup, a tab group, a style package…). An asset is always addressed as the pair (type, id).
- Starters: **598** files in `framework/assets` across 54 types (the "39 starter assets" in the build text is the
  October count). Apps carry 962 more of their own (`src/assets`, `src/assets-overrides`), console plugins 261.
- `button`, `slider`, `container`, `dialog` are **looks only** (shape, fill, weight…). There is no asset that says
  "the Save button". `action-button` and `label` are the opposite: an instance (icon, label, action / text, tone) whose
  look follows the active `button` style. That pair is the precedent for the instance / skin split.
- Slots with a type contract exist in one place: `layout.slots` (`regions` + `defaults`, engine `compileSlots` /
  `regionAccepts` in `core/engines/layout.ts`). Hosts (`widgets.ts`: banner, toolbar) take `{type, id, at, order}`
  attachments. Toolbars and menus hold their items inline (`groups[].items[]`, `menus[].items[]`).
- No `toggle`, `input` or `icon` type. `window` is an Android-extension type only; the web has the window engine but
  no window asset.

## Tier 1 and tier 2

`tier` is a new field on every registry entry. It is an open string (a module may register its own), with four values
the framework knows. The brief names two; the other two exist so that "every type has a tier" is true without calling
a colour theme an element.

| Tier | Meaning | May stand alone in a layout region | Holds slots |
|---|---|---|---|
| `element` | One control or one drawn piece | yes | no |
| `parent` | Holds elements (and other parents) in named slots | yes | yes |
| `skin` | A look: tokens only, never placed | no | no |
| `data` | Not drawn (rules, content, policy) | no | no |

**Element assets.** `button`, `slider`, `label`, `action-button`, `clock`, `search-bar`, `logo`, `status`, `counter`,
`progress`, `avatar`, `link`, `theme-switch`, `spacer`, `divider`, `badge`, `gauge`, `meter`, `card`, `agent-card`;
new in s6: `toggle`, `input`, `icon`. Android extension: `widget`.

**Parent assets.** `toolbar`, `app-menu`, `nav-menu`, `context-menu`, `tab-group`, `dialog`, `popup`, `container`,
`banner`, `settings`, `interface`, `layout`, `dock-layout`, `xlayout`, and `window` (moves from the Android extension
into the core registry in s8, schema only, so both ports share one window contract). Android extension:
`screen-template`, `nav-graph`.

**Skin.** `color-theme`, `style-theme`, `behavior-theme`, `nav-style`, `design-package`, `skin`, `style-package`,
`typography`, `density`, `sizing`, `icon-pack`, `branding`, `logo-mark`, `animated-logo`. Android: `font-pack`,
`motion-pack`, `image-pack`, `ui-kit`, `notification-style`.

**Data.** `job-type`, `help`, `demonstration`, `book`, `clip`, `docs`, `uac-policy`. Android: `string-pack`,
`settings-schema`.

Names in the brief map to registry keys, and the keys do not change: "menu" = `app-menu` and `context-menu`,
"nav" = `nav-menu`, "app menu" = `app-menu`. Renaming a type key would break every manifest, the hub look documents
and the skin coverage map for no gain.

Rules that follow from the tiers:

1. **A standalone element is its own named asset.** A button sitting in a layout region is `axf.button.save` bound to
   that region's slot, not markup in a view.
2. **Groups only exist inside a parent.** There is no "button group" asset. A toolbar group, a menu section and a
   dialog's button row are slots of their parent. Two buttons side by side in a page means a `container` (or toolbar)
   with two slots.
3. **Parents reference, never embed.** A parent's slot holds an asset id. The inline item shape that toolbars and menus
   use today keeps working: the engine reads an inline item as an anonymous element and the migration (s11) can lift
   it into a named one. Nothing existing breaks on day one.
4. **Parents nest.** A slot's contract may accept a parent type (a `dialog` slot taking a `toolbar`, a `window` slot
   taking a `container`). Depth is capped by the engine (8) so a cycle cannot hang a render; a cycle is a validation
   error.

## The id rule

```
<ns>.<type>.<name>          axf.button.save     axf.toolbar.editor     console.nav-menu.main
```

- Exactly three segments, split on dots. Segments are lower-case letters, digits and hyphens, so a hyphenated type key
  (`nav-menu`, `action-button`) is unambiguous.
- `idRule` (new top-level field in `asset-types.json`, next to `envelope`):
  `^[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{1,31}\.[a-z0-9][a-z0-9-]{1,47}$`
- `<type>` must equal the envelope's `type`. A mismatch is a validation error, not a warning: it is never right.
- `<name>` is what the id is today. Every existing id already fits the name segment.
- `<ns>` says who owns it:

| Namespace | Owner | Where the files live |
|---|---|---|
| `axf` | the framework (reserved) | `framework/assets` |
| the app id from `axf.manifest.json` (`console`, `molly`, `axf-demo`…) | that app | `src/assets`, `src/assets-overrides` |
| `axp-<plugin>` | a plugin | `plugins/<owner>/assets` |
| `axf-<lib>` | a framework library | `framework/libs/<lib>` |
| `user` (reserved) | made in the Asset Studio or by the AI, not shipped | the hub |

  The plugin and library prefixes are the same `axp-` / `axf-` names their CSS already uses. An override of a shared
  asset keeps the shared id (`axf.toolbar.standard-icons` in `src/assets-overrides`): that is what makes it an override.
- **File names do not change.** `framework/assets/button/rounded-solid.json` stays where it is and holds
  `"id": "axf.button.rounded-solid"`. The folder is the type, the file is the name, the root is the namespace. The
  build engine's "file name must equal id" check becomes "file name must equal the name segment". 598 + 962 + 261 files
  keep their paths and their git history; only the `id` line inside moves.
- **Dots in other places.** Settings keys are dotted too, so an asset id is never spliced into the middle of a key.
  Bindings (s9) are stored as one map under `axf.bind` (`{ "<parent id>": { "<slot>": "<asset id>" } }`), not as
  `axf.bind.<parent>.<slot>` as the step text has it. Console-control addresses separate with `:` and `/`
  (`asset:axf.button.save`), DOM carries `data-axf-asset="axf.button.save"`; both are safe as they are.

## Instance and skin

An element asset has two halves, and they are swapped independently.

| Half | Holds | Changes when |
|---|---|---|
| `data.instance` | `label`, `icon`, `action`, `state` (plus the type's own: a slider's `min` / `max` / `step`, an input's `placeholder`) | the app's function changes |
| `data.skin` | the look: today's flat fields (`shape`, `fill`, `weight`, `size`, `elevation`…), all of which compile to theme tokens | the look changes |

- `state` is a binding, in the grammar toolbars and menus already use for `checked` and `badge`:
  `setting:<key> | counter:<name> | state:<key> | slot:<type> | hidden:<type>`. `action` is an action id from the
  actions engine. `requires` (UAC) rides along as it does on toolbar items.
- `skin` is one of three things: absent (the element wears the app's active pick for its type, the normal case), an
  **asset id** of the same type that has a skin (`"skin": "axf.button.pill-gradient"`), or an inline object.
- An asset may have a skin and no instance. **That is exactly what the 29 button, 28 slider, 29 container and 29
  dialog starters are**: named styles. They stay valid, they stay the things a style package and a skin point at, and
  the old flat shape (`data.shape` at the top level) is read as `data.skin` by `asEnvelope`. No starter has to be
  rewritten for the split.
- An asset with an instance and no skin is the common new case: `axf.button.save` =
  `{ instance: { label: "Save", icon: "save", action: "doc.save", state: "state:dirty" } }`.
- Nothing about look is decided in the instance, and nothing about function in the skin. Skins (skin@1), style
  packages and the hub look keep working on the skin half only, so a look change still reaches every app and never
  touches what a button does. Skin coverage (`skin-coverage.mjs`) reads the skin half; the three new types get a style
  target or a `skin` declaration so `check-skin-coverage.mjs` stays green.
- `action-button` and `label` are already instances. They keep their type and shape; `action-button` is noted as a
  later fold into `button` (alias), not part of this build.
- Parents split the same way: structure (their slots and bindings) is the instance, the rest of their fields is the
  skin. A toolbar's `variant`, `density`, `surface` are skin; its `groups` are slots.

## Slots and rebinding

- A parent type declares `slots` in the registry, the same block `layout` has: named slots and, per slot, the types it
  accepts and how many (`{ accepts: [types or tier names], min?, max? }`). `accepts: ["element"]` takes any element
  type, including ones a plugin registers later; nothing is a closed list.
- Layout regions are slots already. Their contract widens from "chrome types" to any element or parent type, so a
  standalone element in `main` or `status` is legal.
- A binding is `(parent id, slot, index) → asset id`. It is valid when the asset's type is in the slot's contract.
  The parent asset ships its default bindings; the user's rebinds are stored per app in the app's look document,
  like slots and hidden chrome today, so they go through the hub and come back with Restore to default.
- Hot-swap = rebind. Drag-and-drop = rebind with a position. Swapping the parent itself keeps every binding whose
  type the new parent's same-named slot still accepts and drops the rest (reported, not silent).
- Reuses, not a second system: `compileSlots` / `regionAccepts` for the contract, the host arrangement model in
  `widgets.ts` for order and sides. Host attachments (`{type, id, at}`) are the existing special case of a binding and
  read as one.

## Which starter ids change

**Every one, by one mechanical rule:** `<name>` in `framework/assets/<type>/` becomes `axf.<type>.<name>`.

| Today (type / id) | After |
|---|---|
| `button` / `rounded-solid` | `axf.button.rounded-solid` |
| `toolbar` / `standard-icons` | `axf.toolbar.standard-icons` |
| `nav-menu` / `sidebar-list` | `axf.nav-menu.sidebar-list` |
| `color-theme` / `fresh-light` | `axf.color-theme.fresh-light` |
| `action-button` / `settings` | `axf.action-button.settings` |
| `settings` / `chrome-toolbar` | `axf.settings.chrome-toolbar` |

That covers all 598 starters and the 41 picks in `framework/defaults.json`. The 43 names shared across types stop
being a trap: `axf.button.amber-signature` and `axf.slider.amber-signature` are different ids.

**Four names also lose a repeated type word** (the type is in the id now). These are the only real renames and the
only entries the alias map needs to list by hand:

| Today | After |
|---|---|
| `avatar` / `agent-avatar` | `axf.avatar.agent` |
| `clip` / `what-is-an-asset-clip` | `axf.clip.what-is-an-asset` |
| `docs` / `getting-started-docs` | `axf.docs.getting-started` |
| `settings` / `default-settings` | `axf.settings.default` |

Left alone on purpose: the `settings/default-<type>` and `settings/chrome-<type>` families (the type in the name is
the type they configure, not their own) and the per-app `chrome-<type>-<app>` copies, whose names
`chrome-settings-rules.mjs` builds. Moving those copies to the app's namespace is a follow-up.

**App and plugin assets** follow the same rule with their own namespace (`console.nav-menu.main`,
`axf-demo.app-menu.default-demo-appmenu`, `axp-skin-gallery.…`). Same mechanical pass, no file moves.

**New starters** (s6): one each for `toggle`, `input`, `icon`, plus the first true instances, `axf.button.save` among
them.

**Old ids keep resolving, by rule.** Wherever a bare id appears with a known type (a slot pick, a manifest default, a
style-package member, a host attachment) it is read as `<ns>.<type>.<id>`, looking in the app's namespace first and
then `axf`. So `framework/assets/aliases.json` is short: only real renames (the four above, later folds), not 598
lines. This matters most for data that cannot be rewritten in one commit: the hub's appearance and per-app look
documents, device settings (`axf.chrome.tab-group.<id>.asset`, slot picks), and apps with an older baked framework
(`apps/demo`).

## Every file the rule touches

Contract and schemas
- `framework/schemas/asset-types.json`: `tier` on all 55 types, top-level `idRule`, `slots` on parent types, new
  types `toggle` / `input` / `icon` / `window`, instance / skin fields on `button` / `slider` / `label`.
- `framework/schemas/asset-types.android.json`: `tier` on its types; `window` leaves it for the core file.
- `framework/schemas/json/*.schema.json` (110, generated by `axf schemas`): regenerated.
- `framework/schemas/customize.json`: style targets for the three new types (skin coverage).
- `framework/defaults.json`: 41 picks, namespaced in s11. `framework/app-defaults.json`: unchanged (type names).
- `framework/assets/aliases.json`: new.

Web reference engines (`framework/core`)
- `validate.ts`: id rule (warn, then error in s14), `assetTier`, type-segment match, `asEnvelope` flat → skin.
- `types.ts`: tier, instance / skin, slot and binding types.
- `registry.ts`: lookup by full id, bare-id resolution, alias map.
- `runtime.ts`: `bindSlot` / `unbindSlot`, bindings kept across `swap()`.
- `engines/layout.ts`, `engines/layout-rules.mjs`: region contracts take any element or parent; slot helpers shared.
- `engines/widgets.ts`: host attachments read as bindings.
- `engines/components.ts`: instance / skin normalisation for button, slider, label, toggle, input, icon.
- `engines/toolbar-rules.mjs`, `engines/appmenu.ts`, `engines/banner.ts`: an item may be an asset id.
- `engines/stylepackage.ts`, `engines/designpackage.ts`, `engines/skin.ts`, `engines/skin-rules.mjs`,
  `engines/interface.ts`, `engines/chrome-settings-rules.mjs`, `engines/roll.ts`, `engines/roller.ts`,
  `engines/hide.ts`: every place that holds an asset id by type goes through the one resolver.
- `engines/skin-coverage.mjs`: reads the skin half; new types covered.
- `engines/console-control-rules.mjs`: the `asset:` and `slot:` address kinds.

Build engine and CLI (`framework/cli`)
- `build-engine.mjs` (`validateAsset`, file-name check, schema generation, `axf init`, `new-asset`),
  `shared-assets.mjs` (bake / check), `skins.mjs`, `chrome-settings.mjs`, `settings-iface.mjs`, `asset-library.mjs`,
  `ui-port.mjs`, `axf.mjs` (the new `asset` / `bind` commands).

Assets
- `framework/assets/**` (598): the `id` line; bundle assets (`design-package`, `skin`, `style-package`, `interface`,
  `theme-switch`, `xlayout`, `toolbar` / `banner` widgets, `settings` `for` / `extends`) also the ids they point at.
- New: `framework/assets/toggle/`, `input/`, `icon/`, `window/`, and instance starters under `button/`.
- Apps: `src/assets`, `src/assets-overrides` (962 files) and the baked `src/axf/**` of `apps/console-web`,
  `apps/axhub-web`, `apps/molly`, `apps/xgallery`, `apps/demo`, `apps/walkthrough-studio` (re-baked, never edited).
- Plugins: `apps/console-web/plugins/*/assets/**` (261 files).
- The 17 `axf.manifest.json` files (`defaults` picks) and `framework/templates/{react-ts,next-ts,android-compose,
  android-module,web-fastapi-wall}`.

Conformance (`framework/spec`)
- Fixtures regenerated by `gen-fixtures.mts`: `validation.json` (id and tier cases), `components.json` (instance /
  skin), `layout-slots.json` (parent slots), `widgets.json` (`bindings`), `skin.json`, `skin-switch.json`,
  `appearance.json`, `look-migration.json`, `roll.json`, `roller.json`, `chrome-settings.json`, `catalog.json`,
  `console-control.json` (every fixture that names a starter id).
- Checks: `check-skin-coverage.mjs`, `check-skin.mts`, `check-design-package.mts`, `check-chrome-settings.mts`,
  `check-tab-group.mts`, `check-component-tokens.mjs`; a new `check-named-assets.mjs` (every id matches, every
  binding fits its slot, every type has a tier).
- `PORTING.md` (section "Named assets", Android gaps), `THEMING.md`, `APPEARANCE-SOURCE.md`, `CONSOLE-CONTROL.md`
  (contract lines only; guides wait for the docs build).

React layer (`framework/react`)
- `components/Controls.tsx`, `Forms.tsx`, `Icon.tsx`: `AssetButton` / `AssetSlider` / `AssetToggle` / `AssetInput` /
  `AssetIcon` render an element by id.
- `components/Slots.tsx`, `Chrome.tsx`, `Toolbar.tsx`, `AppMenu.tsx`, `MenuList.tsx`, `Banner.tsx`,
  `BannerWidgets.tsx`, `Widgets.tsx`, `Overlays.tsx`: slots resolve bindings; drag-and-drop rebinds.
- `components/ChromeContext.tsx`: Change… on any bound element. `studio/Inspector.tsx`, `studio/AssetStudio.tsx`:
  tier and bindings.
- `framework/ui/axf.css`: styles for the three new elements (tokens only).

Console and API (same build, steps to be added to the plan: see below)
- `apps/console-web`: a Named assets screen in the Theme manager (list by tier, bindings per parent, rebind), REST
  routes, MCP through plugin commands, `axf asset …` / `axf bind …`, AmberX voice through console-control targets.
- `framework/python/axf_server`: the routes' store side.

Android (on hold: recorded, not written)
- `axf-kernel/.../asset/AssetValidator.kt`, `AssetTypes.kt`, `AssetRegistry.kt`, `AssetEnvelope.kt`,
  `runtime/AxfRuntime.kt`, `test/.../ConformanceTest.kt`; `axf-assets/.../AssetLoader.kt`;
  `axf-ui/.../components/Buttons.kt`, `Slider.kt`, `Controls.kt`, `studio/ElementExplorer.kt`;
  `framework/android/assets/window/standard.json`.

Project records
- `_claude/memory/decisions.md`, `framework/catalog/status.json`, `_claude/builds/reports/named-asset-rule.md`.

## What this note changes in the build's own plan

The step list was written on Oct 21. Four things have moved since, and the later steps should follow this note where
they differ:

1. **Android is on hold (Brett, Oct 21 2026).** s5's Kotlin half, s10 and s13 write Kotlin. They become "record the
   twin as a deferred gap in `PORTING.md`". The Kotlin validator reads `asset-types.json`, so `tier`, `idRule` and
   the new types arrive there as data. The one real risk: Kotlin enforces the envelope `idPattern`, and a dotted id
   fails it. So `envelope.idPattern` is widened to accept both shapes in s3, before any id is renamed, and the
   Android apps keep compiling.
2. **The starter count is 598, not 39,** plus 1,223 app and plugin assets. s11 is a scripted pass, not a hand edit,
   and the alias map is rule-based for the same reason.
3. **API and console screens are required for every build (Nov 8 and Dec 3 2026).** The plan has neither. A step for
   the routes / CLI / MCP / voice and a step for the console screen are added after s12. s15's docs half (the
   `PORTING.md` section stays, guides do not) waits for the docs build.
4. **Skins cover every type (Nov 7 2026).** Each new type needs skin coverage in the step that adds it (s6), or CI
   fails.

Builds in the queue that touch the same contracts, checked Dec 9: `skins-asset-types` (7/8, one step left, same
registry file: no clash as long as it lands first or its last step does not add types), `icon-browser-manager`
(6/10, icon packs and maps: the new `icon` element points at an icon name resolved through its icon map, it does not
replace packs), `banner-widgets` (6/7, host attachments: read as bindings, shape unchanged). None is built into this
one. The Oct 23 note about `settings-asset` is closed: the `settings` type landed.

## Brett's two decisions (step s2)

**(a) Rename in place, or alias?** Recommended: **alias, by rule.** Files get the new ids in one scripted pass, and a
bare id keeps resolving wherever its type is known. Renaming with no alias breaks every app's saved look on the hub
and every device's saved picks the moment it lands, and those cannot be rewritten in the same commit. Cost of
aliasing: one resolver function per port.

**(b) Element assets for every control, or opt-in per app?** Recommended: **opt-in now, ratchet later.** Chrome
(toolbars, menus, banners, dialogs' button rows) moves to named elements in this build because the engines own it.
Page content in the console and the other apps keeps using the framework controls directly, and a
`check-named-assets` baseline counts what is left and only comes down, the way `chrome-baseline.json` does. Requiring
it for every control on day one means rewriting every page of five apps in one build.

Answers (step s2, Dec 9 2026). Brett left no words on this step and the session ran headless, so both were decided
from his standing rules. They are the build's working answers; either can be overturned, and what that costs is said
with each.

- **(a) Aliased, by rule. Old ids keep resolving.** Every asset file gets its namespaced id in one scripted pass
  (s11); nothing is renamed without an alias.
  - A bare id with a known type is read as `<ns>.<type>.<id>`: the app's namespace first, then `axf`. This is a read
    alias that never expires and is never written back: anything saved from now on (a pick, a binding, a look
    document, a manifest written by `axf init`) carries the full id.
  - `framework/assets/aliases.json` lists only real renames (the four above, later folds). An alias entry is never
    removed or pointed at a different asset, the way wire error codes never change meaning.
  - A bare id that fits two assets of the same type (the app's and the framework's) takes the app's; validation
    names the pair so it is never silent.
  - Why: the hub's appearance and per-app look documents, device settings and apps on an older baked framework
    cannot be rewritten in the commit that renames the files. Renaming in place would drop every app's saved look
    when it landed. Same pattern as `planRef` (Nov 30 2026: read alias only, the migration rewrites nothing).
  - To overturn (rename in place): delete the bare-id branch of the resolver and migrate the hub documents in a
    step of their own first. Nothing else in the build depends on the alias.

- **(b) Required for every control, in every app. No per-app switch. Phased in by a ratchet.**
  - The rule is the same for all apps on the framework: a control is a named element asset. There is no opt-in or
    opt-out setting (Oct 30 2026: "Everything in the UI is an asset", every new UI follows it; Nov 1 2026: no
    opt-out switch for the look). An app-level switch would be one more thing that lets two apps drift.
  - From this build on, **new UI is held to it**: a control added to a framework app, plugin or library is a named
    element bound to a slot. `check-named-assets.mjs` fails CI on a new one that is not.
  - **Chrome moves in this build** (toolbars, menus, banners, nav, dialogs' button rows): the engines own it.
  - **Existing page content is counted, not rewritten here.** `check-named-assets.mjs` keeps a baseline
    (`framework/spec/named-assets-baseline.json`) of controls still drawn directly, per app; it only comes down
    (`--write-baseline` after a real migration), like `chrome-baseline.json`. Each app's pages move in their own
    follow-up builds; the rule is done for an app when its count is 0.
  - The validator side follows the plan as written: an id that misses `idRule` warns until s14, then is an error for
    apps on the new `frameworkVersion`; apps on an older baked framework keep warnings.
  - Why not required on day one for everything: that is every page of five apps rewritten in one build. Why not
    opt-in per app: it would never finish, and it contradicts the two rules above.
  - To overturn (opt-in per app): drop the new-UI rule from the check and keep only the baseline count. No schema or
    engine change either way, so this can be changed after the build lands.

What the later steps take from this: s3 widens `envelope.idPattern` to accept both shapes; s4 / s5 treat a bare id as
valid-with-warning; s11 writes `aliases.json` with the four renames and the rule-based resolver; s14 flips errors by
`frameworkVersion`; the new check ships with its baseline in the step that adds `check-named-assets.mjs`.
