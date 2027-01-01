# {{PLUGIN_NAME}}

An AmberX plugin (`amberx-plugin@1`), made by `axf create-plugin`. The rules it keeps are in
`framework/core/AMBERX-PLUGIN-CONTRACT.md`.

| File | What it is |
| --- | --- |
| `plugin.json` | everything it adds: commands, settings, tables, events, its title bar, its window, its settings style |
| `index.ts` | what each command runs, and nothing else |
| `page.test.ts` | its page is wired for edit mode: every block, tab and tool has an id and a name (`npx -y tsx page.test.ts`) |

## What it never does

- **It draws no frame.** The window, its title bar and every dialog come from the framework's window and dialog
  library (`framework/libs/windows`). `plugin.json` says what goes in the title bar's three slots (`titleBar`); it
  starts with the default: its logo and name on the left, the clock, the account icon and the gear on the right.
  `dialog` names another dialog asset than the default, when it wants one.
- **It draws no settings screen.** It lists its settings in `plugin.json`; the framework makes the page.
- **It stores nothing by itself and imports nothing from outside its folder.** Its data is its settings and its
  tables, on axHub; what it needs comes from `ctx`.

## Its page and edit mode

Its page is a page@1 document (its `screen` command). Edit mode (edit-pages@1) renames, moves, folds and restyles
every block, every tab of a nav and every group and tool of a toolbar, so each has an id that is the same on every
draw (never made from data) and a name (a title or a label). `page.test.ts` asks `editPageProblems` and fails
otherwise. A piece that must not be edited is listed with why: `"edit": { "fixed": [{ "piece": "head", "reason": "…" }] }`.

## Its title bar

`titleBar` has `left`, `middle` and `right`. A piece is a kind's name (`"clock"`) or the kind with what it shows
(`{ "kind": "title", "value": "Untitled" }`). The kinds: `logo-name`, `title`, `badge`, `count`, `progress`, `clock`,
`search`, `button`, `menu`, `widget`, `account`, `gear`. `"looksOnly": ["account", "gear"]` makes those two only for
looks.

## Its window and layout

`"window": { "minSize": { "w": 320, "h": 240 } }` is the smallest its window may be made. To say a piece must stay
where it is, give the reason: `"layout": { "keep": [{ "piece": "toolbar", "reason": "…" }] }` (pieces: `toolbar`,
`navigation`, `inspector`, `statusBar`, `contentWidth`).

## Its settings style

It starts with **{{SETTINGS_STYLE}}**. One line in `plugin.json`, `"settingsStyle"`, names another; the person can
still pick their own on the page. The seven:

{{SETTINGS_STYLES}}

A setting has a key, a plain name (`label`), a type and a default. It names no level.

## Check it

```bash
npx -y tsx framework/core/amberx-plugin-contract.test.ts
```
