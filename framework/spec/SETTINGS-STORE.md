# settings-store@1 — one store for every plugin setting and switch

Tighten Up Watchdog review (Brett, Dec 7 2026), plan step 44: every plugin registers **all** its settings and switches
in one store, each one naming the rules it tunes. One place answers "what can be set, who may set it, what is it set
to, and which rule does it change".

- Engine: `framework/core/settings-store.mjs` (pure parts + `createSettingsStore({ store })`).
- Fixture: `framework/spec/fixtures/settings-store.json`. Check: `node framework/spec/check-settings-store.mjs`
  (`--write` regenerates the fixture after an engine change).
- This step is the **contract**. Nothing is wired to it yet: see [What this step does not do](#what-this-step-does-not-do).

## Where it lives

One Postgres store on axHub, behind axf-data, in the data-store@1 namespace **`settings-store`** (records only). The
engine reads and writes it only through a data-store@1 client (`framework/core/data-store.mjs` `createDataStore`,
spec `DATA-STORE.md`): it never opens a file or a socket itself, so the same code runs on the http backend in
production and on the memory backend in checks.

| Key | Frame | Holds |
|---|---|---|
| `settings-store/registry/<plugin>` | `settings-registration@1` | everything the plugin registered: `{ plugin, settings: [definition…], at, by, via }` |
| `settings-store/values/<plugin>/<id>` | `settings-value@1` | one saved value: `{ key, plugin, id, value, at, by, via, migratedFrom? }` |
| `settings-store/migrations/<plugin>` | `settings-migration@1` | what the move from the old files kept and dropped: `{ plugin, at, by, moved, dropped, skipped, runs }` |

`<plugin>` is the plugin's folder name (`^[a-z0-9][a-z0-9-]{0,79}$`). A setting's full key everywhere else (API,
commands, screens) is **`<plugin>.<id>`**: a folder name never holds a dot, so the first dot splits it. Two plugins
may both have an `enabled`: they are `watchdog.enabled` and `sample-plugin.enabled`, two records.

The registry line for data-store (`NAMESPACES` in `data-store.mjs`, mirrored in `framework/schemas/data-store.json`)
is exported as `NAMESPACE_ENTRY`: `{ label: 'Settings store: every plugin setting and switch', kinds: ['record'] }`.

## A definition

What a plugin registers for each setting or switch:

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | The setting's name inside the plugin: letters, digits, `_`, `-`, dotted groups (`ghostStep.action`), ≤ 80 chars. |
| `plugin` | set by the store | The registering plugin's folder. A definition that names another plugin is refused (`wrong_plugin`). |
| `type` | yes | `switch`, `number`, `text`, `choice`, `list` or `json` (below). |
| `default` | yes | The value in force until something is saved. Must fit the type. |
| `ownerOnly` | yes | `true` = only the owner changes it. Also accepted spelled `owner-only`; stored as `ownerOnly`. There is no default: every setting answers the question. |
| `rules` | yes | The rule ids this setting tunes (`dead-holder`, `ghost-step`). May be empty; never missing. |
| `label` | no | The one wording (settings-sources@1 rule 3). Defaults to the id. |
| `description` | no | One or two sentences, ≤ 600 chars. |
| `min` `max` `integer` | no | `number` only. |
| `maxLength` | no | `text` only (≤ 4000). |
| `options` | `choice`: yes, `list`: no | The allowed values. |
| `legacy` | no | `[{ file, key }]`: where this value lives today, inside the plugin's data folder, **its own place first** (see [Migration](#migration-from-todays-per-plugin-settings)). |

| Type | A value is |
|---|---|
| `switch` | `true` or `false` |
| `number` | a finite number inside `min` / `max`; whole when `integer` |
| `text` | a string, ≤ `maxLength` |
| `choice` | one of `options` |
| `list` | an array of strings (≤ 500), each one of `options` when the definition has them |
| `json` | a JSON object ≤ 64 KiB, for the few settings that are a small document (a per-account map) |

Values are checked, never coerced: `"true"` is not a switch value and `"5"` is not a number.

## Reading

- `get(key)` and `all({ plugin?, rule? })` answer `settings-view@1`:
  `{ key, plugin, id, type, value, source, ownerOnly, rules, label, at?, by?, via? }`.
- `source` is `saved` or `default`. A key with no saved value reads as its registered default: nothing is written
  until someone saves.
- `all({ rule: 'dead-holder' })` lists every setting, from every plugin, that names that rule: the Watchdog review's
  "which switches change this rule" is one read.
- A saved value the definition no longer accepts (the range was tightened) reads as the default with `stale: true`,
  until the next save.
- An unregistered key is `unknown_key`, for reads and writes alike: nothing is stored that no plugin declared.

## Writing: last save wins per key

`set(key, value, { actor })` writes the key's own record. Because each key is one record:

- two saves of **different** keys never meet;
- two saves of the **same** key both succeed and the later one is the value. When data-store answers `conflict`
  (another save landed between the read and the write) the engine re-reads and writes again (`update`), it never
  hands the conflict to the caller. There is no merge and no "someone else changed this" prompt.

Every save records `at`, `by` and `via`; the history of a key is its data-store change feed (`data-change@1`).
`reset(key, { actor })` removes the saved value, so the default is in force again.

## Who may write

The transport (console server, axHub, MCP bridge) builds the actor from the request; a caller never states its own.
`actorOf` fails closed:

| Actor | Is | May |
|---|---|---|
| `owner` | Brett's own hand: `kind: 'owner'`, `via` one of `console`, `local`, and the transport did not set `nonHuman` | everything |
| `service` | a platform process: `kind: 'service'` with a `svc:` name (data-store's `by` pattern), no `nonHuman` | register, unregister, migrate; save and reset keys that are not owner-only |
| `session` | everything else and anything unreadable: a Claude session, a headless build, an agent, a missing actor | save and reset keys that are not owner-only |

`nonHuman` is the transport's mark for a request that comes from inside a Claude session, a headless build or an
agent (`framework/core/model-switch.mjs` `nonHumanSource`): with it, an owner approval does not count, whatever
handed it over. This is the rule claude-settings@1 already applies; the store applies it to every plugin.

Refusals (`SettingsStoreError.code`):

| Code | When |
|---|---|
| `owner_only` | A session or a service saves or resets an owner-only key. One exception: sending the value already in force is answered ok with `unchanged: true` and writes nothing, so a form that saves all its fields does not fail on the ones it may not change. |
| `not_service` | A session registers, unregisters or migrates. |
| `owner_only_lowered` | A registration turns an existing owner-only setting into an open one and the actor is not the owner. |
| `invalid_value` | The value does not fit the type. |
| `unknown_key` | No plugin registered the key (or the plugin registered nothing). |
| `invalid_key` | The key is not `<plugin>.<id>`. |
| `invalid_definition` | A registered setting is malformed (no `rules`, no `ownerOnly`, a default outside the range, a duplicate id…). The whole registration is refused: nothing is half-registered. |
| `wrong_plugin` | A definition names a plugin other than the one registering it. |

Two layers hold the owner-only rule, on purpose:

1. **Grants.** Session tokens get `read` on `settings-store` and nothing else. Only the console and axHub services
   hold `write`; a session's save goes through their settings endpoint, which builds the actor and calls `set`.
2. **The engine.** Every write path runs `checkWrite`, so a service that forwards a session's request cannot write an
   owner-only key by mistake.

The limit of `owner_only_lowered`: it compares a registration with the one before it, so a service that drops an
owner-only setting in one registration and adds it back open in the next is not caught by the store. Definitions come
from the plugin's files in the repo, so that change is a reviewed PR; the wiring step's check should fail a PR that
turns `ownerOnly` from `true` to `false`.

## Registering

`register(plugin, definitions, { actor })` replaces the plugin's whole registration: one call, all its settings and
switches. It answers `{ added, changed, removed, unchanged }`; registering the same list again writes nothing.

- A plugin ships its definitions as a file in its own folder and the plugin host registers them at install and at
  boot, as a service. The file name and the plugin-lifecycle hook belong to the wiring step; the shape is the
  `settings` array above.
- A setting dropped from the registration stops being readable (`unknown_key`). Its saved value stays in the store
  untouched until the plugin is unregistered, so a rollback of the plugin gets its value back.
- `unregister(plugin, { actor })` removes the registration, every saved value and the migration record: a plugin is
  removable and takes its settings with it.

## Migration from today's per-plugin settings

Today each plugin keeps its own settings: 61 of the 69 plugins ship a settings tab, and their values sit in a
`settings.json` (or similar) inside each plugin's data folder, in a few shared documents on axHub
(`/projects/_shared/_data/claude/settings.json`), and in framework module stores named by settings-sources@1. The
move is per plugin, in five phases, and every phase can stop or go back without losing a value.

| Phase | What happens | Back out |
|---|---|---|
| 1. Declare | The plugin adds its definitions file. Each setting that has a value today names it in `legacy: [{ file, key }]`, its own place first, read aliases after. No behaviour changes. | delete the file |
| 2. Register | The plugin host calls `register` at install / boot. The store now answers defaults. | `unregister` |
| 3. Move | The host reads the legacy files (the engine does no file IO), hands what it found to `migrate(plugin, found, { actor })` as `[{ file, key, value, savedAt }]` (`savedAt` = the file's mtime), and appends the returned `settings-migration@1` report as a `settings-migrated` line in the plugin's own journal, as settings-sources@1 rule 2 asks. | values are created, never overwritten; `reset` or `unregister` |
| 4. Switch | The plugin's read and save paths call the store (`get` / `set` through the settings service) instead of its file. The old file stays on disk, unread and unwritten. | point the plugin back at its file: it still holds the pre-move values |
| 5. Retire | One release later the old file is deleted by the plugin's own install hook and `legacy` is dropped from the definitions. | restore from the data-store snapshot |

What `migrate` keeps (`planMigration`, pure, in the fixture):

- **Never overwrites.** A key that already has a saved value is skipped (`already-saved`), and the write is
  create-only, so a save that lands while the move runs is kept. Running the move twice moves nothing the second time.
- **Two copies that disagree:** the one saved last is kept; the other is listed under `dropped` with its value
  (`older-copy`), so nothing disappears without a line saying so.
- **Owner-only keys** are taken from their own first-listed place only. A read alias or a second copy is never the
  source (`owner-only-copy`), and with no value in its own place the key keeps its default
  (`owner-only-no-primary`). The move can carry the owner's value across; it cannot change it. This is the one path
  on which a service writes an owner-only key, and only when no value is saved yet.
- **Values the type refuses** are not moved (`invalid-value`): the default is in force and the bad value is in the
  report.

Order: plugins whose settings carry `rules` first (the Watchdog rule plugins, the build pipeline, the gate), since
they are what the review needs to see in one place; display-only plugins after. A plugin is either fully on the
store or fully on its file: phases 2 to 4 land together per plugin, never per setting.

Relation to settings-sources@1: that registry says which **store** owns a key that once had two copies; it keeps
doing so while plugins move. When a plugin reaches phase 4 its entries there name the settings store as the owner,
and its aliases become `legacy` entries. Once every plugin has moved, the duplicates ratchet has nothing left to count.

## What this step does not do

Left for the wiring steps of this build, each listed so none is lost:

1. **Namespace registration.** Add `'settings-store': NAMESPACE_ENTRY` to `NAMESPACES` in
   `framework/core/data-store.mjs` and to `framework/schemas/data-store.json`, and the Postgres table on axHub's
   axf-data. Until then the real data-store client refuses `settings-store/…` keys (`invalid_key`); the check replays
   the real client under `settings/settings-store` (the engine's `root` option, for tests only) and switches to the
   real namespace by itself once it is registered.
2. **The settings service**: the console / axHub endpoint and capability service that builds the actor and calls the
   engine, plus the session token grant (`read` only).
3. **Plugin definitions files and the plugin-lifecycle hook** that registers and migrates them.
4. **CI**: add `node framework/spec/check-settings-store.mjs` to the workflow next to `check-data-store.mjs`.
5. **Framework module stores** (build limit, lander, claude-workers) are not plugins and stay under
   settings-sources@1 in this version.

## Ports

- Python (console server): deferred. The server reaches the store through the Node engine until a twin is needed;
  a twin replays `fixtures/settings-store.json` (`pure` block for the pure parts, `replay` for the store).
- Kotlin: deferred gap. No new Android work; the Android console reads settings through the console API. To be
  recorded in `framework/spec/PORTING.md` by the wiring step that touches that file.
