# Feature catalog: Location

Five features the wizard offers under **Location & maps** (`index.json`). Each `<id>.json` is one catalog entry; its
Kotlin/Compose sources live in `gen/templates/features/location/<id>/`.

| id | What it adds | Requires |
|---|---|---|
| `gps-tracker` | Foreground location service with a visible notification and a Stop button, the shared `LocationStore`, the step-by-step permission flow, the tracking card | – |
| `live-map` | Map screen: your position, accuracy ring, trail, Recenter. OpenStreetMap (no key) or Google Maps | `gps-tracker` |
| `group-tracker` | Everyone in the group on one map, member list, always-visible sharing banner with Pause | `gps-tracker`, `live-map` |
| `speed-monitor` | Speed from location fixes, top/average/distance, speed-limit alert | `gps-tracker` |
| `geofence-alert` | Named places, arrive/leave/long-stay alerts, history | `gps-tracker` |

`gps-tracker` is the base: every other Location feature reads its `LocationStore`, so picking any of them pulls it in.

## Entry fields

The common fields match the other categories (`id`, `label`, `category`, `icon`, `tags`, `description`, `libraries`,
`gradleDeps`, `permissions`, `requires`, `conflicts`, `config`, `screens`, `dataSources`, `templateDir`). Location adds:

| Field | Meaning |
|---|---|
| `summary` | One line for the catalog card. |
| `voice.phrases` | What a spoken request matches ("track my kids", "how fast am I going"). |
| `suggests` | Feature ids shown as a hint; may name other categories (`e2e-encryption`, `push-relay`). |
| `boilerplates.recommended` | Boilerplate ids this feature fits best; it works on any. |
| `gradleDeps[]` | A coordinate string, or `{coords, when}` to add it only for one config value. |
| `permissions[]` | `name`, `runtime`, `when` (`always` or a condition), optional `minSdk`, and for runtime permissions `rationaleTitle` + `rationale` shown in the app before the system dialog. |
| `manifest.fragments[]` | Manifest fragments (`src` in the template folder, optional `when`) merged into `AndroidManifest.xml`. `services`/`receivers` list the same components for the review step. |
| `config[]` | `kind` is a shell settings kind: `toggle`, `choice`, `text`, `slider` (`min`/`max`/`step`/`unit`), `link`. `userSetting: true` also puts it in the app's Settings screen. `visibleWhen` hides it in the wizard unless the condition holds. `secret: true` is never written to source (see Google Maps key). |
| `sets[]` | Config this feature forces on another picked feature, e.g. group sharing while closed turns on `gps-tracker.background`. |
| `provides` | Capability ids other features can look for (`location`, `map`, `group-locations`, `speed`, `geofences`). |
| `shell` | What `defaultShell(boilerplate, features)` adds: `navItems`, `toolbarActions`, `dataViews` (source, screen, region, kind) and a `settings` section listing `userSetting` option ids. |
| `template.files[]` | `src` in the template folder, `dest` in the generated project, optional `when`. |
| `policy[]` | Google Play notes the review step shows (foreground service declaration, background location, prominent disclosure). |

`when` conditions are `config.<id>` (truthy), `config.<id> == '<value>'` or `config.<id> != '<value>'`, always about
the entry's own config.

## Template placeholders

Templates are plain Kotlin/XML with `{{…}}` placeholders, filled before writing:

- `{{package}}`, `{{packagePath}}` (same with `/`), `{{appName}}`.
- `{{config.<id>}}`: a config value of this feature as a Kotlin literal: strings quoted and escaped (`"`, `\`, `$`),
  numbers and booleans bare. Placeholders inside a string value (`{{package}}`, `{{appName}}`) are filled first.
- `{{permissions.<SHORT_NAME>.title}}` / `.text`: the rationale of one of the entry's permissions as a quoted Kotlin
  string, e.g. `{{permissions.ACCESS_BACKGROUND_LOCATION.text}}`. Resolved from the entry whether or not that
  permission's `when` holds, so the constant always compiles.

Two pairs of files share a destination and are picked by `when`: `FusedLocationSource.kt` / `AndroidLocationSource.kt`
→ `PlatformSource.kt` (`provider`), and `LiveMap.osm.kt` / `LiveMap.google.kt` → `LiveMap.kt` (`mapProvider`). Both
files of a pair expose the same API, so nothing else changes.

## What the generated app must provide

- `{{package}}.MainActivity` (notification tap target) and `R.drawable.ic_stat_location` (shipped by `gps-tracker`).
- The framework Android libraries named in `libraries` (`lib-notifications` for channels and alerts, `axf-ui` controls
  and tokens).
- The kotlinx-serialization Gradle plugin when `group-tracker` or `geofence-alert` is picked.
- Google Maps only: `MAPS_API_KEY` in `local.properties`; the manifest reads it through a placeholder. The key the user
  types in the wizard goes there, never into source.
- `Application.onCreate` calls `GroupLocations.start(this)`, `SpeedMonitor.start(this)` and
  `GeofenceMonitor.start(this)` for the features picked, so they keep running with no screen open while tracking is on
  (their screens also call `start`, which is idempotent).
- User settings are read from the `app_settings` SharedPreferences file under `<feature>.<option>` keys
  (`gps-tracker.units`, `speed-monitor.speedLimit`, …), falling back to the wizard default. Numbers are read whatever
  numeric type Settings stored.
- Group transport: `GroupLocations.transport` defaults to `LocalOnlyTransport` (this phone only). When the comms
  `push-relay` feature is picked, the app binds its group channel there; with `e2e-encryption`, payloads are sealed
  for the group before they leave the phone.

## Consent and visibility

Tracking is never hidden from the person carrying the phone:

- The tracking notification is ongoing, shown on the lock screen, and has a Stop button.
- Every runtime permission is explained in the app first (Continue / Not now) before the system dialog; background
  location is asked for alone, last, and only when a feature needs it.
- Group sharing shows a banner on the member's own screen whenever sharing is on. It has no off switch in the wizard.

## Tests

- `location-catalog.test.mjs` (`node --test`): entries, config, permissions and rationale text, every template file
  listed and rendered with defaults and with every map provider and location source, no colour or dp literals.
- Kotlin unit tests generated into `app/src/test`: `LocationFixTest`, `SpeedCalculatorTest`, `GroupMemberTest`,
  `GeofenceEvaluatorTest` (distance, units, speed from fixes, smoothing, limit hold and hysteresis, share throttling,
  geofence edge band and long stay). They run in the generated project's `./gradlew test`.
