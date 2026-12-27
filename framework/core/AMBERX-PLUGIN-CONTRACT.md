# The AmberX plugin contract (amberx-plugin@1)

This is the only way a plugin plugs into AmberX, for the shell and for every app built on it. There is no second
way in: a plugin that breaks one rule here is not loaded, and the build that ships it fails.

| What | Where |
| --- | --- |
| The rules | this file |
| The same rules as code, and the checks | `amberx-plugin-contract.ts` (`CONTRACT_RULES`, `checkPlugin`, `checkPlugins`) |
| How plugins talk | `amberx-plugin-bus.ts` (`createPluginBus`) |
| Loading, turning off, uninstalling | `amberx-plugin-loader.ts` (`createPluginLoader`) |
| The test that holds all of it | `amberx-plugin-contract.test.ts` |

Each rule below has an id. Every finding of a check names the id of the rule it breaks.

## The rules

### `folder`: one folder

A plugin is one folder. The folder's name is the plugin's id (lower case letters, digits and dashes; `amberx` is
the shell's own). Every file the plugin needs is inside that folder. Its code starts in `index.ts`, or in the file
of the folder its manifest names as `entry`. The same plugin is never there twice.

### `manifest`: the manifest

The folder holds `plugin.json`. It says everything the plugin adds to the shell, and holds nothing the contract
does not name.

```json
{
  "$axf": "amberx-plugin@1",
  "id": "timer",
  "label": "Timer",
  "version": "1.0.0",
  "icon": "clock",
  "nav": { "label": "Timers", "command": "show", "group": "Tools" },
  "commands": [
    { "id": "show", "label": "Show the timers", "phrases": ["show the timers", "my timers"] },
    { "id": "start", "label": "Start a timer", "phrases": ["start a timer for *"] }
  ],
  "settings": [
    { "key": "minutes", "label": "Default minutes", "type": "number", "default": 5, "level": "basic" }
  ],
  "tables": [{ "id": "timers", "label": "Timers" }],
  "events": [{ "id": "started", "label": "A timer started" }]
}
```

| Key | Required | What it is |
| --- | --- | --- |
| `$axf` | yes | `amberx-plugin@1` |
| `id` | yes | the folder's name |
| `label` | yes | its name on screen and when spoken |
| `version` | yes | its version |
| `description` | no | one line about it |
| `icon` | no | an icon name |
| `app` | no | the id of the app it belongs to. With none it stands as its own app on the desktop. A plugin of an app leaves when the app does |
| `entry` | no | the code file of its folder it starts in (`index.ts` when not given) |
| `nav` | no | its navigation entry (rule `nav`) |
| `audience` | no | who a plugin that stands on its own is for: `owner` or `everyone` (amberx-access@1). A plugin of an app is for whoever its app is for and does not say it. A plugin on its own that does not say is the owner's, and the access check fails until it says |
| `desktop` | no | a plugin of an app with a screen of its own (a `screen` command): `true` puts its icon on the desktop until it is taken off. None = off until it is put on (Show on desktop) |
| `single` | no | `true` = it runs in one window only: the dock never offers it New window, even with "Same window more than once" on. None = it may be open in more than one window, each keeping its own place (which page, scroll, what is typed) and sharing its data and settings |
| `commands` | no | its actions (rule `commands`) |
| `settings` | no | its settings (rule `settings`) |
| `noSettings` | no | one plain sentence saying why it has no settings of its own; a plugin has `settings` or this |
| `tables` | no | its data tables (rule `tables`) |
| `events` | no | the events it emits (rule `events`) |
| `tips` | no | the tips it ships for when the desktop opens (desktop-tips@1): `[{ id, text, icon, mouse?, show?: { command }, for?: "owner", where?: ["app", "browser"], needs?: { commands, features, apps, touch }, say? }]`. Each is one plain line (160 characters at most) with a glyph every icon pack has; Show me runs only a command of the plugin's own, and a command a tip names must be one the manifest lists. A tip shows only while the plugin is installed, to whom it is for, where it works |
| `widgets` | no | the desktop widgets it ships (desktop-widget@1, `engines/desktop-widget-rules.mjs`): `[{ id, name, icon, sizes: ["small" \| "wide" \| "tall" \| "large"], shows?: { text, number, state, rows, buttons }, read?: { command, args }, settings?: [{ key, label, type: "switch" \| "choice", default, options? }], for?: "owner", refresh?: seconds, starts?: "on" }]`. Data only: the desktop draws them. Each becomes `<plugin>.<id>`, shows only while the plugin is installed and runs only the plugin's own commands (`read` answers `{ widget: { text, number, state, rows, buttons } }` and is given `settings` and `size`); the check fails one that names a command that does not exist. A read (never `shows`) may also answer a small card that is paged and put away, as the desktop's tips are: `icon` (the glyph beside its words), `pages: { at, of, next: { command }, previous: { command } }` (two presses and a swipe), `close: { command, label? }` (an X in its corner), `menu: [{ label, hint?, command, args? }]` (up to four more lines in its menu), `snug: true` (its box ends where what it shows ends, and on a phone it never takes the full width while it has a narrower size) and `away: true` (nothing to show now: it is not drawn until it has) |
| `builtWith` | no | the model that built it and when |

Any other key is refused.

### `nav`: nav entry

A plugin has one navigation entry at most: `label`, and `command`, the local id of one of its own commands, which
opens it. `icon` and `group` (the submenu it sits in) are optional. The shell lists the entry while the plugin is
loaded and drops it when the plugin leaves. A plugin never adds itself to a menu any other way.

### `commands`: commands

Every action of a plugin is a command in its manifest: `id` (lower case letters, digits, dots and dashes), `label`,
and optionally `phrases` (what is said to run it; the label when none is given; ` *` takes the words that follow),
`address` (its console-control@1 address; `function:<plugin id>.<id>` when not given), `group`, `effect` and `takes`.

`effect` says what running the command does, for whoever offers it outside the console (the MCP door axHub reaches,
`amberx-mcp.ts`): `read` changes nothing and may be run freely; `change` changes something that can be changed back
(what a command is when it says nothing); `remove` destroys something or hands something over, and is asked first
every time; `host` is run only by the console's own host parts (a pipeline's report, a carrier) and is never offered
outside. `takes` says in one line what the command is given (`{ title, notes?, steps? }`).

The shell registers each as `<plugin id>.<id>`. A registered command runs the same way by a tap, by voice from the
phone, by REST and by MCP. The plugin's code exports what each command runs, and only that:

```ts
import type { PluginModule } from '<framework>/core/amberx-plugin-contract';

export const commands: PluginModule['commands'] = {
  show: async (_args, ctx) => ({ timers: await ctx.table('timers').rows() }),
  start: async (args, ctx) => { /* ... */ },
};
```

A command in the manifest with nothing to run, or code for a command the manifest does not name, is refused.
Optional `start(ctx)` and `stop()` run when the plugin is loaded and when it leaves.

**Its page.** A plugin with a screen of its own names a command `screen` and answers it with a page@1 document
(`engines/page.ts`, taken from `ctx.engines.get('page')`): the shell runs `<plugin id>.screen` with the size of the
window and the port draws the answer. A plugin ships no code that runs in a browser; every press of its page is one
of its commands. The page of the plugin whose nav entry was run last is the one showing in its app's window.

**Its icon on the desktop** (Brett, Dec 25 2026). A plugin of an app with a page of its own may also have an icon on the
desktop: the icon opens the plugin in a window of its own (brought to the front when it is already open, and in the
dock), and the plugin stays in its app's nav. The switch is **Show on desktop**, per plugin: in the Opens in section
of its settings page, on a right-click (or hold-down) of its nav entry and of its icon, and by voice ("put build studio
on the desktop", "take build studio off the desktop"). `"desktop": true` in the manifest has it on until it is taken
off. Turning it off takes away the icon and nothing else; the icon's place is kept for when it comes back. A plugin
with no `screen` command is not offered the switch.

**An app with no icon** (Brett, Dec 26 2026). An app whose manifest says `"desktop": false` (amberx-app@1) has no icon
and no pin of its own: every plugin of it with a `screen` command has its icon on by itself (a manifest that says
nothing of `desktop` counts as on; `"desktop": false` on the plugin still keeps it off), its nav command opens the
plugin's own window, and its page is never drawn in the app's window. The app still opens by its name.

### `settings`: settings

Every setting of a plugin is in its manifest (settings-list@1, `settings-list.ts`, the same list an app uses): `key`,
`label` (its plain name), `type`, `default` (of that type) and `level` (`simple`, `basic`, `developer` or
`administrator`: the level of the settings toolbar it shows from; a loader takes one without a level as `basic`, CI
does not). Optional: `hint`, `section`, `options` (choice), `min` / `max` / `step` / `unit` (number), `max` (list),
`accept` (file), `preview`.

| `type` | What it holds | On its page |
| --- | --- | --- |
| `boolean` | on or off | a switch |
| `choice` | one of its `options` | a dropdown (two or three options: side by side) |
| `number` | a number inside `min` and `max` | a number field |
| `text` | text | a text field |
| `color` | `#rrggbb` | a color picker with its swatch |
| `time` | `HH:MM`, 24 hours | a time field |
| `list` | words | one field per word, Add and Remove |
| `file` | the id of a file of the plugin's own on axHub (amberx-files@1) | Choose a file, Remove |
| `secret` | a key, kept on axHub | Set or Not set, Replace, Remove; the key is never sent back to a screen |

A plugin that has no settings of its own says why in `noSettings`. CI fails a plugin with neither
(`node framework/core/settings-check.mjs`).

A plugin ships no settings screen and stores no setting. The framework makes its settings page from the list
(settings-page@1, `settings-page.ts`): the level toolbar, its sections, search, reset and, for a plugin with a
screen, Opens in. On the desktop a plugin's page has no Appearance: the look is set once, in the box at the top of
the desktop's Settings, and a plugin never lists the skin or light or dark as a setting of its own. The shell keeps the values on axHub and makes three commands for every plugin that has
settings, so each one works by voice too:

| Command | What it does |
| --- | --- |
| `<plugin id>.settings` | opens its settings page and answers every setting with its value and level |
| `<plugin id>.settings.set` | changes one (`key` and `value`, or said: "set timer default minutes to 12") |
| `<plugin id>.settings.reset` | puts one, or all of them, back to the default |

A plugin reads and changes its own settings through `ctx.settings`. Every change is told to everyone as the event
`<plugin id>.settings.changed`. Command and event ids starting with `settings` are the shell's.

### `tables`: data tables

Every data table of a plugin is in its manifest: `id` and `label`. `ctx.table('<id>')` gives it the rows of that
table (`get`, `put`, `delete`, `rows`). A table the manifest does not name is refused, and there is no way to reach
another plugin's table. The rows live in the plugin's own part of the store on axHub (`plugins/<plugin id>`).

### `events`: events

The events a plugin tells others about are in its manifest: `id` and `label`. `ctx.emit('<id>', data)` sends one;
everyone hears it as `<plugin id>.<id>`, so a plugin can never send an event in another's name. Once a manifest
names any event, the plugin may emit only the ones it names.

### `code`: its own code only

A plugin imports nothing from outside its folder:

- no other plugin's code
- none of the shell's own files (`amberx-shell`, `amberx-engines`, `amberx-desktop`, `amberx-plugin-loader`,
  `amberx-plugin-contract`, `amberx-plugin-bus`) and no engine: the engines come from `ctx.engines`
- no import worked out at run time, which nobody can check

Two exceptions: a types-only import of the contract (`import type … from '…/amberx-plugin-contract'`), and the
packages the host allows every plugin (the framework's controls).

### `storage`: nothing stored by itself

A plugin stores nothing by itself: no file, no browser storage, no cookie. Its data is its settings and its tables,
and both are on axHub. Credentials are never a plugin's to keep.

### `alone`: on its own

A plugin names no other plugin as something it needs (`dependsOn`, `requires`, `dependencies` and the like are
refused). Any plugin can be missing, and every plugin has to work when the others are.

### `talk`: through the shell only

A plugin gets one thing, its context, and it is the whole of what it can reach:

| | |
| --- | --- |
| `ctx.id` | its id |
| `ctx.engines` | the shell's engines |
| `ctx.settings` | its settings |
| `ctx.table(id)` | one of its tables |
| `ctx.files` | Its own photos, videos and files (amberx-files@1): `put`, `begin` / `send` / `finish` for big ones, `get`, `list`, `link` (runs out), `preview`, `delete` (to the trash), `restore`, `grant` / `shared`. Walled off like its tables, by owner and by user: what a plugin reads, lists, links or deletes is the asking user's files only. The bytes are on axHub's file service, never in the plugin. |
| `ctx.run(command, args)` | run a registered command, its own or another's, by its full id |
| `ctx.on(event, fn)` | listen to an event by its full name |
| `ctx.emit(event, data)` | send one of its own events |

`run`, `on` and `emit` are the plugin's bus, and the bus is the only way plugins talk:

- **A plugin that is not there answers `not_available`.** `ctx.run` always answers and never throws:
  `{ ok: false, code: 'not_available' }` when nothing is registered under that id, `failed` when the command broke,
  `invalid` when it was asked wrongly. The caller carries on. Listening to an event of a plugin that is not there is
  allowed and hears nothing.
- **Only data crosses.** What a command is given, what it answers and what an event carries are copied as plain
  data: text, numbers, on/off, lists and plain objects of those. A function or any other object is refused on the
  way out and left out on the way in, so two plugins never share an object and one can never call into another's
  code.
- **A listener's trouble is its own.** A listener that throws stops nobody else from hearing the event.
- **A plugin that left is silent.** When a plugin is turned off its bus closes: its listeners are gone, `run`
  answers `not_available`, `on` and `emit` do nothing.

### `gone`: nothing left behind

Turning a plugin off removes everything it added: its commands, its spoken phrases, its listeners, its nav entry and
its tile. Its saved data stays for when it comes back. Uninstalling it removes all of that and every setting and
table row it ever saved. `loader.leftovers(id)` says what of a plugin is still there; after an uninstall it is
empty.

## The check

`checkPlugins(folders)` reads every plugin folder (its manifest and the text of its code, running nothing) and
answers `ok: false` with one line per finding, `<folder>: [<rule id>] <what is wrong>`. The loader runs the same
check before it loads a folder, and loads nothing that has a finding.

```bash
npx -y tsx framework/core/amberx-plugin-contract.test.ts
```

The test fails when a rule above is not enforced, when this file and `CONTRACT_RULES` do not name the same rules,
and when any `amberx-plugin@1` folder in the repo (`apps/*/plugins/*`, or the folders in `AMBERX_PLUGIN_DIRS`)
breaks the contract.

## Changing the contract

The contract is `amberx-plugin@1`. Adding an optional manifest key or a rule that every existing plugin already
keeps stays `@1`: add it to `CONTRACT_RULES` or `MANIFEST_KEYS`, to this file and to the test in the same change.
Anything that would refuse a plugin that loads today is `amberx-plugin@2`. The Kotlin twin is deferred while Android
is on hold (`framework/spec/PORTING.md`).
