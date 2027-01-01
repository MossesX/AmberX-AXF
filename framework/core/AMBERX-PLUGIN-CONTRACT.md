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
  "titleBar": {
    "left": ["logo-name"],
    "middle": [{ "kind": "title", "value": "No timer running" }],
    "right": [{ "kind": "count", "id": "running", "label": "Running", "value": 0 }, "clock", "account", "gear"]
  },
  "window": { "minSize": { "w": 320, "h": 240 } },
  "layout": { "keep": [{ "piece": "toolbar", "reason": "Start and stop have to stay next to the clock face." }] },
  "settingsStyle": "agent-x",
  "nav": { "label": "Timers", "command": "show", "group": "Tools" },
  "commands": [
    { "id": "show", "label": "Show the timers", "phrases": ["show the timers", "my timers"] },
    { "id": "start", "label": "Start a timer", "phrases": ["start a timer for *"] }
  ],
  "settings": [
    { "key": "minutes", "label": "Default minutes", "type": "number", "default": 5 }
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
| `icon` | no | a name from the framework's icon name list (`icon-names.ts`); the check a build runs refuses a name that is not in it |
| `app` | no | the id of the app it belongs to. With none it stands as its own app on the desktop. A plugin of an app leaves when the app does |
| `entry` | no | the code file of its folder it starts in (`index.ts` when not given) |
| `nav` | no | its navigation entry (rule `nav`) |
| `audience` | no | who a plugin that stands on its own is for: `owner` or `everyone` (amberx-access@1). A plugin of an app is for whoever its app is for and does not say it. A plugin on its own that does not say is the owner's, and the access check fails until it says |
| `desktop` | no | a plugin of an app with a screen of its own (a `screen` command): `true` puts its icon on the desktop until it is taken off. None = off until it is put on (Show on desktop) |
| `single` | no | `true` = it runs in one window only: the dock never offers it New window, even with "Same window more than once" on. None = it may be open in more than one window, each keeping its own place (which page, scroll, what is typed) and sharing its data and settings |
| `titleBar` | no | what goes in each slot of its title bar (rule `frame`). None = its logo and name, the clock, the account icon and the gear |
| `dialog` | no | the name of another dialog asset than the default (rule `frame`) |
| `window` | no | `{ "minSize": { "w": n, "h": n } }`: the smallest its window may be made (rule `frame`) |
| `layout` | no | `{ "keep": [{ "piece", "reason" }] }`: the pieces that must stay where they are, each with the reason (rule `frame`) |
| `edit` | no | `{ "fixed": [{ "piece", "reason" }] }`: the pieces of its screens that edit mode may not move, each with the reason (rule `frame`). None = every piece can be moved. An app's manifest says it the same way |
| `settingsStyle` | no | the settings style it shows until the person picks one (rule `settings`). None = `agent-x` |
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
dock), and the plugin stays in its app's nav. The switch is **Show on desktop**, per plugin: on its settings page,
on a right-click (or hold-down) of its nav entry and of its icon, and by voice ("put build studio
on the desktop", "take build studio off the desktop"). `"desktop": true` in the manifest has it on until it is taken
off. Turning it off takes away the icon and nothing else; the icon's place is kept for when it comes back. A plugin
with no `screen` command is not offered the switch.

**An app with no icon** (Brett, Dec 26 2026). An app whose manifest says `"desktop": false` (amberx-app@1) has no icon
and no pin of its own: every plugin of it with a `screen` command has its icon on by itself (a manifest that says
nothing of `desktop` counts as on; `"desktop": false` on the plugin still keeps it off), its nav command opens the
plugin's own window, and its page is never drawn in the app's window. The app still opens by its name.

### `settings`: settings

Every setting of a plugin is in its manifest (settings-list@1, `settings-list.ts`, the same list an app uses): `key`,
`label` (its plain name), `type` and `default` (of that type). Optional: `hint`, `section`, `options` (choice),
`min` / `max` / `step` / `unit` (number), `max` (list), `accept` (file), `preview`.

**No level** (Brett, Dec 31 2026). A setting names no level. A manifest written before may still say
`"level": "simple"`, `"basic"`, `"developer"` or `"administrator"`: it is read, it still loads, and the level is
ignored. A new plugin, the templates and `axf create-plugin` name none.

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

A plugin ships no settings screen and stores no setting: it only supplies its sections and settings. The framework
makes its settings page from the list (settings-page@1, `settings-page.ts`): its sections, search and reset. On the
desktop a plugin's page has no Appearance: the look is set once, in the box at the top of
the desktop's Settings, and a plugin never lists the skin or light or dark as a setting of its own. The shell keeps the values on axHub and makes three commands for every plugin that has
settings, so each one works by voice too:

| Command | What it does |
| --- | --- |
| `<plugin id>.settings` | opens its settings page and answers every setting with its value |
| `<plugin id>.settings.set` | changes one (`key` and `value`, or said: "set timer default minutes to 12") |
| `<plugin id>.settings.reset` | puts one, or all of them, back to the default |

A plugin reads and changes its own settings through `ctx.settings`. Every change is told to everyone as the event
`<plugin id>.settings.changed`. Command and event ids starting with `settings` are the shell's.

**Its settings style.** The page is drawn in one of seven styles, and the person picks which in a drop-down on the
page itself. Until they pick, a plugin shows the style its manifest names in one line, `"settingsStyle"`:

| `settingsStyle` | |
| --- | --- |
| `agent-x` | the Agent X style: the default, and what a plugin that names none starts with |
| `folder-tabs` | folder tabs |
| `side-tabs` | side tabs |
| `two-rows` | two rows |
| `tiles` | tiles |
| `bottom-bar` | bottom bar |
| `columns` | columns |

A name that is not one of the seven is refused. The check a build runs also refuses one that has no settings asset in
`framework/assets/settings`, once the styles are there as assets.

### `frame`: no frame of its own

Windows and dialogs are one framework library (`framework/libs/windows`). A plugin draws no window frame, no title
bar and no dialog frame: it says what it wants in its manifest and the library draws it. Every field is optional.

**`titleBar`: what goes in its title bar.** A window's title bar is a banner with three slots, `left`, `middle` and
`right`. Each is a list of pieces. A piece is a kind's name alone (`"clock"`), or the kind with what it shows
(`{ "kind": "count", "id": "running", "label": "Running", "value": 0 }`):

| Kind | What it is |
| --- | --- |
| `logo-name` | its logo and name |
| `title` | a title that changes: the open photo, plan or file |
| `badge` | a status badge |
| `count` | a count |
| `progress` | progress |
| `clock` | a clock |
| `search` | a search box; `command` gets what is typed |
| `button` | a button; `command` is what it runs |
| `menu` | a menu; `items` is what it lists |
| `widget` | any banner widget the framework has; `widget` names it |
| `account` | the account icon |
| `gear` | the gear, which opens its settings |

A piece may have an `id` of its own (its kind when it has none; a kind used twice needs one), a `priority` from 1 to
9 (low numbers leave a narrow bar first), a `label`, an `icon`, a `value` to show until the plugin sends one, and a
`command`. A command of the plugin's own is named in full (`timer.start`) and must be in its manifest. A bar holds 24
pieces at most. `"asset"` names another title bar asset than the default. `"looksOnly": ["account", "gear"]` says the
account icon, the gear or both are only for looks: drawn, and a press does nothing.

A plugin that says nothing gets its logo and name on the left, and the clock, the account icon and the gear on the
right.

**`dialog`: its dialog asset.** A plugin uses the default dialog asset, or names another one. It never draws a
dialog's frame.

**`window`: its smallest size.** `{ "minSize": { "w": 320, "h": 240 } }` is the smallest its window may be made, in
px, so what is in it stays usable: whole numbers, 120 at least, 1200 wide and 900 high at most. The framework has a
default for a plugin that says nothing.

**`layout`: what must stay where it is.** One layout engine decides where everything goes. A plugin may say a piece
must stay where it is, with the reason: `{ "keep": [{ "piece": "toolbar", "reason": "…" }] }`. The pieces are
`toolbar`, `navigation`, `inspector`, `statusBar` and `contentWidth`, each once. A keep without a reason is refused.

**`edit`: what edit mode may not move.** Every screen can be rearranged in edit mode. A plugin may say a piece of a
screen is fixed, with the reason: `{ "edit": { "fixed": [{ "piece": "id", "reason": "why" }] } }`. `piece` is the id
the piece has on its screen (letters, digits, dots, dashes, colons and slashes, no spaces, 80 at most), each once,
200 at most. The field is optional: a manifest without it is fine and nothing of it is fixed. A piece without a
reason is refused, and the refusal names the piece. An app's manifest (`app.manifest.json`, amberx-app@1) holds the
same field, read by the same code: `editProblems` says what is wrong with it and `editFixedOf(manifest)` gives the
list of `{ piece, reason }` back, for a plugin and for an app alike.

The contract has no field for where a plugin opens: it opens in a window, and the person moves it, sizes it or
fills the screen with it.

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
breaks the contract. It also makes a plugin from the template and holds it to the contract.

## Making a new one

```bash
node framework/cli/axf.mjs create-plugin apps/<app>/plugins/<id> --name "Timer" [--app <app id>] [--settings-style <style>] [--icon <name>]
```

`create-plugin` makes the folder from the template `framework/templates/amberx-plugin`: a `plugin.json` that keeps
this contract, an `index.ts` with what its commands run, and a README. The folder's name is its id. With no `--app`
it stands as its own app on the desktop, so the same command makes a new app. The new plugin draws no frame (it gets
the default banner title bar from the window and dialog library), starts with the Agent X settings style and lists
the seven to pick from, names no level and has no setting for where it opens.
`node framework/spec/check-create-app.mjs` makes one and checks all of that.

## Changing the contract

The contract is `amberx-plugin@1`. Adding an optional manifest key or a rule that every existing plugin already
keeps stays `@1`: add it to `CONTRACT_RULES` or `MANIFEST_KEYS`, to this file and to the test in the same change.
Anything that would refuse a plugin that loads today is `amberx-plugin@2`. The Kotlin twin is deferred while Android
is on hold (`framework/spec/PORTING.md`).
