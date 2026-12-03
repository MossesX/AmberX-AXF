# Project document

One JSON document describes one Android Builder project. It is the single source of truth: the wizard,
the IDE, the properties panel, roll, the AI and the generator all read and write this document and nothing
else. If it is not in the document, it is not part of the project.

This folder owns the document's shape and the rules around it. It has no dependencies and no I/O, so it
runs unchanged in the browser, on the server and in the CLI.

| File | What it gives you |
| --- | --- |
| `schema.mjs` | `projectDocSchema` (JSON Schema 2020-12), `SCHEMA_VERSION`, and every enum as a frozen array |
| `validate.mjs` | `validateProjectDoc`, `assertProjectDoc`, `isValidProjectDoc`, `validateSchema` |
| `defaults.mjs` | `createProjectDoc`, `defaultsFor`, `defaultShell`, `defaultTheme`, `defaultScreens`, `defaultData` |
| `reset.mjs` | `resetPart`, `resetParts`, `resetPartDetailed`, `partDefault`, `isPartDefault`, `reconcileRefs` |
| `parts.mjs` | `PARTS`, `PART_PATHS`, `ROLLABLE_PART_PATHS`, `partTree`, `isLocked`, `getAt`, `setAt` |
| `migrate.mjs` | `migrate`, `loadProjectDoc`, `needsMigration`, `MIGRATIONS` |
| `index.mjs` | Everything above from one import |

```js
import { createProjectDoc, loadProjectDoc, resetPart, validateProjectDoc } from './index.mjs';

const doc = createProjectDoc({ name: 'Family Tracker', boilerplate: 'chat-social' });
const { doc: stored } = loadProjectDoc(JSON.parse(text));   // migrate, then validate; throws if invalid
const next = resetPart(stored, 'shell.nav');                // new document, input untouched
const { ok, errors, warnings } = validateProjectDoc(next);
```

Tests: `node --test apps/android-builder/core/project-doc/`

## Rules every reader and writer follows

1. **Load through `loadProjectDoc`.** It migrates to the current version and validates. Never read a stored
   document any other way.
2. **Validate before you save.** `assertProjectDoc(doc)` throws a `ProjectDocError` whose `.errors` are
   `{ path, keyword, message }`, ready to show next to the field at `path`.
3. **Treat documents as immutable.** Every function here returns a new document and leaves its input alone.
   That is what makes undo/redo, snapshots and AI preview/apply/undo simple.
4. **No unknown properties.** The schema rejects them everywhere. A plugin keeps its own data under
   `extensions.<plugin-id>` (an object the core never reads); a feature keeps its own in `features[].config`.
5. **Changing the shape means a new version.** See [Versions and migrations](#versions-and-migrations).

## The document, version 1

```
schemaVersion   1
id              "family-tracker"            lowercase letters, digits and single dashes; starts with a letter
name            "Family Tracker"            1 to 60 characters
packageName     "org.family.tracker"        Android application id
boilerplate     basic | tabbed | drawer | chat-social | map-centric | media-recorder | dashboard | null
template        "chat-bubbles" | null       layout template id; null is the boilerplate's stock layout
theme           { fonts, colors, fontColors, colorCount, wildness, contrast, logo }
themeMode       full-changer | light-dark
shell           { appMenu, nav, toolbars, dataViews, settings, animations }
screens         [ { id, title, kind, regions } ]            the first screen is the start screen
features        [ { id, config } ]
data            { sources: [ { id, name, kind, fields, featureId?, url? } ] }
overrides       { files: { "<relative path>": { content, baseHash, updatedAt } } }
locks           [ "<part path>" ]
rollHistory     [ { id, at, parts, seed?, before, after } ]
snapshots       [ { id, name, at, note?, doc } ]
aiUsage         { totals: { requests, inputTokens, outputTokens }, events: [ ... ] }
createdAt?, updatedAt?    UTC timestamps, "2026-12-03T12:00:00.000Z"
extensions?     { "<plugin-id>": { ... } }
```

`boilerplate: null` is an AI full build made without a boilerplate. Its defaults (and so its resets) are
those of `basic`.

### theme

| Field | Shape |
| --- | --- |
| `fonts` | `{ heading, body, mono }` font family names, `scale`: `compact` \| `default` \| `large` |
| `colors` | `{ primary, secondary, tertiary, accents[0..2], background, surface, error }`, each `#RRGGBB` |
| `fontColors` | `{ heading, body, muted, link, onPrimary }`, each `#RRGGBB` |
| `colorCount` | integer 1 to 5: how many brand colors the app uses (primary, secondary, tertiary, then accents) |
| `wildness` | integer 0 to 100: how far roll may stray from calm, conventional palettes |
| `contrast` | `standard` \| `medium` \| `high` |
| `logo` | `{ kind: monogram \| icon \| image, text (0 to 3 chars), icon \| null, image \| null, shape: circle \| squircle \| rounded \| square }` |

The palette is the light scheme. The generator derives the dark scheme from the same roles.

`themeMode` is what the generated app offers its own users: `full-changer` ships an in-app theme changer,
`light-dark` ships light and dark only. The generated Settings screen adds the matching control itself;
it is not an entry in `shell.settings`.

### shell

**`appMenu`**: `{ items: [menuItem] }`, the app's overflow menu.

**`nav`**: `{ kind: bottom | drawer | rail | tabs | none, items: [{ id, label, icon, screen }] }`.
Items are kept when `kind` is `none`, so switching back loses nothing.

**`toolbars`**: `[{ id, screen, place: top | bottom | floating, title?, items: [menuItem] }]`.
`screen` is a screen id, or `"*"` for every screen. A floating toolbar with one item is a floating action
button.

**`dataViews`**: `[{ id, screen, region, kind: list | grid | cards | map | chart | detail, source, title? }]`.
Places one data source into one region of one screen. `region` must be one of that screen's `regions`;
`source` must be a `data.sources` id.

**`settings`**: `{ sections: [{ id, title, items }] }`. The generated Settings screen is built from this.
Each item has `type`, `id`, `label` and an optional `description`, plus:

| `type` | Extra fields |
| --- | --- |
| `toggle` | `default` (boolean) |
| `choice` | `options: [{ value, label }]` (2 or more, unique values), `default` (one of the values) |
| `text` | `default`, `placeholder?`, `maxLength?` |
| `slider` | `min`, `max`, `step`, `default` (within range), `unit?` |
| `link` | `action` |

A setting's `id` is its storage key in the generated app, so it is unique across all sections.

**`animations`**: `{ transition: fade | slide | shared-axis, listItems: none | fade | slide-up | scale | stagger,
buttons: none | ripple | scale | bounce, speed: slow | normal | fast, respectReduceMotion }`.
`respectReduceMotion` defaults to `true` and is never rolled.

**menuItem** (app menu and toolbar items): `{ id, label, icon?, action }`.

**action**: `{ type, target? }`.

| `type` | `target` |
| --- | --- |
| `navigate` | screen id (required, must exist) |
| `open-url` | URL (required) |
| `feature` | `"<featureId>:<action>"` (required) |
| `custom` | handler name the generator stubs for the customer to fill in (required) |
| `back`, `open-settings`, `share`, `search`, `refresh`, `about`, `feedback`, `sign-out` | none |

`open-settings` opens the screen of kind `settings`. Icons are Material Symbols names (`my_location`).

### screens, features, data

- **screen**: `{ id, title, kind, regions }`. `kind` is `content`, `list`, `detail`, `map`, `chat`,
  `recorder`, `dashboard`, `profile`, `settings` or `custom`. `regions` are the named slots data views can
  be placed into (`main`, `header`, `sheet`, ...); every screen has at least one.
- **feature**: `{ id, config }`. `id` is a feature catalog id. `config` belongs to the feature; the catalog
  validates it.
- **data source**: `{ id, name, kind: sample | local | remote | feature, fields: [{ name, type }] }`.
  A `feature` source needs `featureId` (a feature in the project); a `remote` source needs `url`.
  Field types: `text`, `number`, `boolean`, `date`, `image`, `location`, `audio`, `video`.

### overrides

`overrides.files` maps a path inside the generated project to a hand edit: `{ content, baseHash, updatedAt }`.
`baseHash` identifies the generated file the edit was made against (null for a file the customer added),
which is what the 3-way merge on regenerate needs. Paths are relative and normalized: no leading slash,
no backslashes, no `.` or `..` segments.

### locks, rollHistory, snapshots

- **`locks`**: part paths roll must not change. Locking a part locks everything inside it:
  `isLocked(doc, 'theme.colors')` is true when `theme` is locked.
- **`rollHistory`**: one entry per roll, oldest first, at most 200. `before` and `after` map part paths to
  the values the roll replaced and wrote, so any earlier roll can be stepped back to.
- **`snapshots`**: saved versions, at most 50. `doc` is a complete document of the same schema version with
  an empty `snapshots` list (snapshots do not nest).

### aiUsage

`events` are `{ at, userId, kind: full-build | describe | question | edit, model, inputTokens, outputTokens }`.
`totals` are lifetime counters for the project. The event list may be trimmed to the newest 1000, so
totals may exceed the sum of events but never fall below it. Per-user usage across projects is the usage
service's job; `userId` on each event is what it aggregates.

## Validation

`validateProjectDoc(doc)` returns `{ ok, errors, warnings }`.

**Errors** make the document invalid. First the schema (types, enums, required and unknown properties,
lengths, ranges); then, on a structurally valid document, the rules a schema cannot express:

- ids are unique within their collection (screens, features, data sources, nav items, toolbars, items in
  one menu or toolbar, data views, settings sections, settings across all sections, rolls, snapshots);
- every reference resolves: nav item and toolbar screens, data view screen, region and source, `navigate`
  targets, a feature data source's `featureId`;
- actions that need a target have one; choice defaults are options; slider defaults are in range;
- package name segments are not Java keywords; override paths stay inside the project;
- locks and roll entries name known parts; snapshots hold valid documents; AI totals cover the events.

**Warnings** are advice the builder shows and never blocks on: a `com.example.*` package name (cannot be
published), more than 5 items in a bottom bar, a navigation kind with no items, `open-settings` without a
settings screen.

The schema uses only the keywords in `SUPPORTED_KEYWORDS`, so it also works in any stock JSON Schema
validator. A test fails if another keyword creeps in.

## Defaults

`createProjectDoc({ name, boilerplate, ... })` returns a complete, valid document. Every part has a
default a customer can accept as it is.

| Boilerplate | Start screen | Navigation | Shell highlights |
| --- | --- | --- | --- |
| `basic` | home | none | one list, search in the top bar |
| `tabbed` | home | tabs | featured cards, a browse grid, a saved list |
| `drawer` | home | drawer | library, archive and a detail screen; Settings in the drawer |
| `chat-social` | chats | bottom | conversation with a composer region, floating New chat, Chat settings |
| `map-centric` | map | bottom | map with a nearby sheet, floating map controls, Map settings |
| `media-recorder` | record | bottom | floating record controls, library, playback, Recording settings |
| `dashboard` | overview | rail | metric cards, a trend chart, activity; refresh interval setting |

Every boilerplate also gets: a Settings screen; an app menu with Settings, Share app, Send feedback and
About; Appearance, Notifications and About settings sections; sample data sources so the preview and the
generated app show content straight away; animations that respect reduce-motion; and its own palette.
The dashboard's rail is for wide layouts; the generated app shows a bottom bar on narrow screens.

Defaults do not depend on the features picked. A feature adds its own shell entries when it is added.

## Parts and reset

A *part* is a named piece of the document that can be reset, locked and (where marked) rolled. `PARTS`
is the registry; `partTree()` nests it for menus, and `partTree({ rollableOnly: true })` is the roll tree.

| Part | Rollable | Part | Rollable |
| --- | --- | --- | --- |
| `template` | yes | `shell.nav` | yes |
| `theme` | yes | `shell.nav.kind` | yes |
| `theme.fonts` | yes | `shell.nav.items` | |
| `theme.colors` | yes | `shell.toolbars` | |
| `theme.fontColors` | yes | `shell.dataViews` | |
| `theme.colorCount` | yes | `shell.settings` | |
| `theme.wildness` | yes | `shell.animations` | yes |
| `theme.contrast` | yes | `shell.animations.transition` | yes |
| `theme.logo` | yes | `shell.animations.listItems` | yes |
| `themeMode` | | `shell.animations.buttons` | yes |
| `shell` | yes | `shell.animations.speed` | yes |
| `shell.appMenu` | | `shell.animations.respectReduceMotion` | |
| `screens` | | `data` | |

`resetPart(doc, partPath)` returns a new document with that part, and everything inside it, back at the
default for the document's boilerplate (and name, for the monogram logo).

- Only registered part paths are accepted; anything else throws a `RangeError`.
- Locks do not block a reset. Locks protect parts from roll; a reset is something the customer asked for.
- Parts refer to each other, so after a reset any shell entry left pointing at a screen, region or data
  source that no longer exists is dropped. A valid document stays valid. `resetPartDetailed` also returns
  the paths that were dropped, for a "this also removed..." notice. In practice this only happens when
  `screens` or `data` are reset under a customized shell, or the shell is reset under customized screens.
- Features, overrides, locks, history, snapshots and AI usage are never touched.
- `isPartDefault(doc, partPath)` says whether a Reset control has anything to do.

## Versions and migrations

`schemaVersion` is an integer. `migrate(doc)` runs every step from the document's version up to
`SCHEMA_VERSION`, in order, and returns `{ doc, from, to, applied }`.

- A document with no `schemaVersion` is version 0: the loose drafts early wizard prototypes saved. The
  0 → 1 step keeps what the draft chose (name, boilerplate, template, features, any complete parts) and
  fills everything else with defaults.
- Each step is also applied to every snapshot's document, so restoring a snapshot never needs its own
  migration.
- A document from a newer builder is refused with a `ProjectDocMigrationError`. Nothing is downgraded.
- Steps never mutate their input; a failing step leaves the stored document as it was and names the step.

To change the document's shape:

1. Bump `SCHEMA_VERSION` and update the schema, defaults and this README.
2. Append `{ from: N, to: N + 1, describe, migrate }` to `MIGRATIONS`. Never edit a shipped step.
3. Add a test that migrates a real version-N document.
