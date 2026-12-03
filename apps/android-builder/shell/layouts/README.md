# IDE layouts and docking

The layout engine of the Android Builder IDE. It draws the panes plugins register and lets the customer pick how
they are arranged.

```js
import { mountLayout } from './layouts/index.mjs';

const layout = mountLayout(rootEl, host);   // returns the controller; layout.destroy() unmounts
```

`rootEl` is the element the shell reserves for the workspace; it should have a size (a flex child or a fixed
height). The stylesheet `layouts.css` is linked automatically (pass `{ styles: false }` when the page links it).

## Panes

Plugins register panes on the builder's plugin host:

```js
host.panes.add('preview', { title: 'Phone preview', icon, defaultDock: 'right', render(el, ctx) { … } });
```

| Field | Meaning |
| --- | --- |
| `title` | Shown on the tab, the window title bar and in the menus. |
| `icon` | A node, a function returning one, SVG markup, an emoji, or a name `host.icons.render(name)` can draw. Optional. |
| `defaultDock` | `left`, `center`, `right`, `bottom` (aliases such as `main`, `editor`, `inspector` are accepted) or `float`. Defaults to `right`. |
| `defaultVisible` | `false` starts the pane hidden; it is still listed in the show/hide menu. Optional. |
| `render(el, ctx)` | Called once, the first time the pane is shown. Fill `el`, or return a node or text. Return a function (or an object with `dispose`/`destroy`) to clean up. `ctx` is `{ host, paneId, layout }`. |

A pane's element is created once and moved between docks, windows and layouts, so pane state survives every
layout change. A pane that throws while rendering shows a message in its own frame and nothing else is affected.
Panes registered after mount appear on their own; panes of a disabled plugin keep their saved place for when the
plugin comes back.

## Layouts

| Id | What the customer gets |
| --- | --- |
| `floating` | Every pane is a window: drag the title bar to move, drag an edge or corner to resize, click to bring to front. Drag a window to an edge of the workspace (or double-click its title) to dock it; drag a docked tab away, or press Float, to pop it out again. Panes that default to `center` start docked as the workspace. |
| `columns` | Left column (the tree), workspace, right column, and a bottom panel under the workspace. Panes sharing a column are tabs. Each side column is resizable with its splitter and collapses to a slim rail. This is the first-run layout. |
| `focus` | Two panes side by side with one splitter: the editor and the preview (the pane ids containing `editor` / `preview`, else the first workspace pane and the first right-hand pane). Showing another pane puts it in the matching slot. |
| `phone` | One pane at a time with a tab switcher along the bottom. Used automatically on phone-width screens, whatever layout is saved. |

Everything is keyboard reachable: arrow keys move between tabs, nudge a focused splitter, and move a focused
window title bar (Shift + arrows resize it).

## Context menu

Right-click (long-press on touch) a pane header, tab, window title, collapsed rail or the empty workspace, or
press the "Panes and layout" button every header has. The menu lists every registered pane with a tick to show or
hide it, the four layouts, Reset layout, and for the pane under the pointer: Float, Dock left / middle / right /
bottom and Hide. The same entries are contributed to the shell's menus through `host.menus.add('context', …)` and
`host.menus.add('app', …)` (ids `layout.pane.<paneId>`, `layout.set.<layout>`, `layout.reset`; each carries
`action` + `params`, a `run()` and a live `checked`).

## Actions

Registered through `host.actions.add`, so the command palette, voice, API, MCP and CLI drive the layout too.

| Action | Params | Effect |
| --- | --- | --- |
| `layout.set` | `layout`: `floating` \| `columns` \| `focus` \| `phone` | Switch layout. |
| `layout.reset` | none | Every pane back to its default place, size and visibility; the picked layout stays. |
| `pane.show` | `pane` | Show a pane and bring it to the front. |
| `pane.hide` | `pane` | Hide a pane; its place is remembered. |
| `pane.toggle` | `pane` | Show or hide. |
| `pane.float` | `pane` | Pop the pane out as a window. Switches to the floating layout when another one is on. |
| `pane.dock` | `pane`, `dock` (optional): `left` \| `center` \| `right` \| `bottom` | Dock the pane; without `dock` it returns to where it was. |

`pane` is a pane id or its title, case-insensitive ("preview", "Phone preview"). Unknown panes, layouts and docks
throw an error that lists the valid choices.

## Controller

`mountLayout` returns the controller: `setLayout(id)`, `show(pane)`, `hide(pane)`, `toggle(pane)`,
`float(pane, rect?)`, `dock(pane, dock?)`, `reset()`, `openMenu(x, y, paneId?)`, `getState()`, `getView()`,
`getPanes()`, `serialize()`, `subscribe(fn)`, `refresh()`, `destroy()`. A `layout:changed` event is emitted on
`host.events` after every change with `{ layout, visible, hidden }`.

## Saved state

The layout is saved per user after every change, to `host.settings` under `layout.<userId>` and to the browser's
local storage as a fallback copy. The user id is read from `host.user.id` (or `host.session.user.id`); an install
without users shares one `default` layout. The document (`serialize()`):

```json
{
  "version": 1,
  "layout": "columns",
  "panes": { "tree": { "visible": true, "dock": "left", "floating": true, "rect": { "x": 0.015, "y": 0.03, "w": 0.24, "h": 0.92 }, "z": 1 } },
  "docks": { "left": { "size": 0.2, "collapsed": false, "active": null }, "center": { "active": null }, "right": { "size": 0.26, "collapsed": false, "active": null }, "bottom": { "size": 0.28, "collapsed": false, "active": null } },
  "focus": { "primary": null, "secondary": null, "split": 0.6 },
  "phone": { "active": null }
}
```

Sizes and window rectangles are fractions of the workspace, so a layout saved on a large monitor fits a laptop.
`floating` on a pane only takes effect in the floating layout. `restore()` checks every field and falls back to
the default for anything missing, mistyped or out of range, so a damaged save never breaks the IDE.

## Files

| File | Role |
| --- | --- |
| `state.mjs` | The pure state model: transitions, `computeView`, `serialize`, `restore`. No DOM. |
| `store.mjs` | Per-user persistence. |
| `controller.mjs` | State + store + pane registry; registers the actions and menu entries. No DOM. |
| `mount.mjs`, `menu.mjs`, `dom.mjs` | The renderer, the context menu and DOM helpers. Framework controls and tokens only. |
| `layouts.css` | Placement rules only. |
| `demo.html` | Stand-alone harness with sample panes: serve the repository root and open it (`?layout=floating`). |
| `layouts.test.mjs` | Unit tests: `node --test apps/android-builder/shell/layouts/`. |
