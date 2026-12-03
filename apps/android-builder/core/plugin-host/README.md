# Android Builder plugin host

The Android Builder's own plugin system. Plugins install into the builder,
never into the console. Every pane, menu entry, command, wizard page and
rollable part of the IDE is contributed by a plugin through the host described
here; the shell only draws what the host holds.

- No dependencies, plain ES modules, the same code in the browser and in Node.
- One bad plugin never breaks the IDE: invalid manifests, failed imports,
  throwing or hanging `register()` and every later callback are contained,
  rolled back where needed, and reported.
- Two ways to load: discovered from a `plugins/` folder during development,
  or from a static built-in manifest in the compiled single-piece build.

```
core/plugin-host/
  index.mjs             public entry (browser-safe)
  host.mjs              createHost / createServerHost, per-plugin scopes
  contributions.mjs     panes, menus, actions, wizard pages, rollables
  routes.mjs            server routes
  loader.mjs            discover, validate, order, enable/disable, isolate
  manifest.mjs          plugin.json validation
  sources.mjs           staticSource (built-ins), httpSource, combineSources
  source-fs.mjs         fsSource (Node only)
  compile-builtins.mjs  plugins/ → static built-in manifest module (Node only)
  stores.mjs            default project store, settings store, emitter
  util.mjs              paths, merge patch, semver subset, seeded RNG
  test/                 node --test
```

Run the tests: `node --test apps/android-builder/core/plugin-host/test/`

## A plugin

```
plugins/<id>/
  plugin.json     manifest
  index.mjs       export function register(host)              client half
  server.mjs      export function registerServer(serverHost)  optional server half
```

### plugin.json

```json
{
  "id": "roll-panel",
  "name": "Roll",
  "version": "1.0.0",
  "description": "Roll a theme, a part, or everything.",
  "dependencies": { "project-tree": "^1.0.0" },
  "contributes": {
    "panes": ["roll"],
    "menus": { "app": ["roll.all"], "context": ["roll.part"] },
    "actions": ["roll.all", "roll.part"],
    "wizardPages": [],
    "rollables": ["theme.colors.primary"],
    "routes": [{ "method": "POST", "path": "/roll" }],
    "settings": [{ "key": "animate", "type": "boolean", "title": "Animate rolls", "default": true }],
    "services": []
  }
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Lower-case letters, digits, dashes; must equal the folder name. `core` is reserved. |
| `name` | yes | Shown in the plugin manager. |
| `version` | yes | Semantic version, `1.0.0`. |
| `contributes` | yes | What the plugin registers, by kind (see below). `{}` is allowed. |
| `description`, `author`, `icon` | no | Display only. |
| `main` | no | Client entry, default `index.mjs`. Relative, inside the folder. |
| `server` | no | `true` or a relative path. A `server.mjs` on disk is picked up without it. |
| `dependencies` | no | `["id"]` or `{ "id": "range" }`. Loaded first; if one is missing, disabled, failed or the wrong version, this plugin is blocked. |
| `optionalDependencies` | no | Loaded first when present; never block. |
| `enabledByDefault` | no | Default `true`. |
| `required` | no | `true` for parts of the builder that cannot be switched off. |
| `engines.builder` | no | Version range of the builder this plugin needs. |
| `order` | no | Tie-break in load order among plugins with no dependency between them. Default 100. |

Version ranges: `*`, `1.2.3`, `1.x`, `^1.2.3`, `~1.2.3`, `>=1.0.0 <2.0.0`.

`contributes` kinds: `panes`, `menus`, `actions`, `wizardPages`, `rollables`,
`routes`, `settings`, `services`. Entries are ids (or objects with an `id`;
rollables use `path`, routes `method` + `path`, settings `key`). `menus` is
`{ nav: [...], app: [...], context: [...] }`. The declaration is what the
plugin manager shows and what the build inlines. Registering something that is
not declared still works and records one warning in diagnostics, so manifests
stay honest. `settings` entries (`key`, `type`: `boolean|string|number|choice|json`,
`title`, `default`) feed the Settings dialog and give `host.settings.get(key)`
its default.

`validateManifest(json, { expectedId })` returns
`{ ok, errors, warnings, manifest }` and reports every problem, not only the first.

### index.mjs

```js
export function register(host) {
  host.panes.add('roll', {
    title: 'Roll',
    icon: 'dice',
    defaultDock: 'right',
    render(el, ctx) {
      // build the pane with framework controls inside el
      return () => { /* clean up */ };
    },
  });

  host.actions.add('roll.part', {
    title: 'Roll one part',
    params: { part: { type: 'string', required: true } },
    voice: ['roll {part}', 'roll the {part}'],
    run: ({ part }) => host.rollables.roll(part, { apply: true }),
  });

  host.menus.add('app', { action: 'roll.part', parent: 'tools', params: { part: 'style' }, title: 'Roll style' });

  host.rollables.add({
    path: 'theme.colors.primary',
    category: 'style/colors',
    label: 'Primary colour',
    roll: ({ pick }) => pick(['#1565c0', '#2e7d32', '#6a1b9a']),
  });
}
```

`register` may be async and may return a clean-up function. It has 10 seconds
(configurable) to finish. Everything a plugin adds is removed automatically
when it is disabled, reloaded or fails; clean-up functions are for the
plugin's own resources (timers, sockets).

## The host

`createHost(options)` returns the core host. The shell and layouts use it
directly (their contributions are owned by `core`). The loader gives each
plugin its own scoped view of the same host.

```js
import { createHost, bootPlugins, staticSource } from '../core/plugin-host/index.mjs';

const host = createHost({ project: projectStore, settings: settingsStore });
const loader = await bootPlugins({ host, source: staticSource(builtinPlugins) });
```

Options: `project` (store with `get/patch/subscribe`), `settings` (store with
`get/set/subscribe`), `side` (`'client'` default, `'server'`), `onError(diagnostic)`,
`maxDiagnostics`; server only: `basePath`, `authorize`, `projects`, `maxBodyBytes`.
Without `project`/`settings` the host uses in-memory stores
(`createProjectStore`, `createSettingsStore`, `storageBackend` for localStorage).

Every `add` returns a function that removes the contribution. Ids are unique
per registry; a second registration of the same id throws
`duplicate_contribution` and names the owner. Errors thrown by the host are
`PluginHostError` with a stable `code`.

### host.panes

| Call | |
| --- | --- |
| `add(id, { title, icon, render, defaultDock, order?, defaultVisible?, closable?, category?, description? })` | `render(el, ctx)` fills `el` and may return a clean-up function. `defaultDock`: `left`, `right`, `center`, `bottom`, `top`, `float`. Client only. |
| `list()`, `get(id)`, `has(id)` | Entries, sorted by `order`. |
| `mount(id, el, ctx?)` | Calls `render` safely. Returns `{ ok, error?, dispose() }`; never throws. |
| `subscribe(fn)` | `fn({ type: 'add'|'remove', entry })`. |

### host.menus

Three menus exist: `nav` (the IDE's navigation menu), `app` (the application
menu) and `context` (right-click and long-press).

| Call | |
| --- | --- |
| `add(menuId, item)` | Client only. |
| `list(menuId, ctx?)` | The menu ready to draw: hidden items removed, `checked`/`enabled` evaluated against `ctx`, title/icon/shortcut filled in from the action, children nested, groups kept together and ordered. |
| `invoke(menuId, itemId, ctx?)` | Runs the item's action or `run`. Resolves `{ ok, result?, error? }`; never rejects. |
| `raw(menuId)`, `get(menuId, id)`, `subscribe(fn)` | |

Item fields: `id` (defaults to `action`), `title`, `action` (an action id) or
`run(ctx)`, `params`, `icon`, `shortcut`, `group`, `order`, `parent` (id of
the item this one nests under), `separator`, `danger`, and `when`, `checked`,
`enabled` (booleans or `(ctx) => boolean`). An item whose action is not
registered is hidden, so disabling a plugin never leaves dead entries.

### host.actions

Actions are the one way to do anything in the builder. The command palette,
menus, keyboard shortcuts, voice, the API, MCP and the CLI all call
`actions.run`, so every action is drivable from every surface.

| Call | |
| --- | --- |
| `add(id, { title, params, run, voice, description?, category?, icon?, shortcut?, enabled? })` | `run(params, ctx)` may be async. `ctx.source` is `ui`, `menu`, `voice`, `api`, `cli` or `mcp`. |
| `run(id, params?, ctx?)` | Validates and coerces params, then runs. Rejects with `unknown_action`, `action_disabled`, `invalid_params`, or the action's own error (also reported). |
| `tryRun(id, params?, ctx?)` | Same, resolving `{ ok, result }` or `{ ok: false, error }`. |
| `matchVoice(utterance, ctx?)` | The action a sentence means: `{ id, params, phrase, action }` or `null`. |
| `runVoice(utterance, ctx?)` | Match and run: `{ matched, id, params, result }`. |
| `describe(id?)` | JSON-safe catalogue (id, title, params, voice, shortcut, plugin) for the API, MCP, CLI and palette. |
| `list()`, `get(id)`, `has(id)`, `isEnabled(id, ctx?)`, `subscribe(fn)` | |

`params` is `{ name: 'type' }` or `{ name: { type, required, enum, default, description } }`.
Types: `string`, `number`, `integer`, `boolean`, `object`, `array`, `any`.
Text from voice or the CLI is coerced (`"5"` → `5`, `"yes"` → `true`,
`"Shared Axis"` → the enum value `shared-axis`). Unknown params are refused.

`voice` phrases may contain `{param}` slots: `"switch to {layout} layout"`.
Matching ignores case, punctuation and a leading or trailing "please"; when
several phrases match, the one with the most literal words wins, and a slot
value that fails the param's type or enum is not a match.

### host.wizard

| Call | |
| --- | --- |
| `addPage({ id, title, order, render, validate, when?, icon?, description?, optional? })` | `render(el, ctx)` as for panes. `validate(doc, ctx)` may be async. `when(ctx)` hides the page. |
| `pages(ctx?)` | Pages by `order`. With a `ctx`, pages whose `when` is false are left out. |
| `mount(id, el, ctx?)` | `{ ok, error?, dispose() }`. |
| `validate(id, doc?, ctx?)` | Resolves `{ ok, errors: [{ message, path? }] }`. |
| `validateAll(doc?, ctx?)` | `{ ok, firstInvalid, pages: { [id]: result } }`. |

`validate` may return `true`/nothing (valid), `false`, a message, a list of
messages or `{ ok, errors }`. A validator that throws counts as invalid
(`failed: true`), so a broken plugin cannot wave a bad project through.

### host.rollables

Everything Roll can change, as a categorised tree.

| Call | |
| --- | --- |
| `add({ path, category, label, roll, order?, description? })` | `path` is the project-document path the value is written to. `category` is `style` or nested `style/colors`. |
| `category(id, { label, order })` | Label and position of a category (default label: the id in title case). |
| `tree({ locks? })` | `[{ id, label, locked, children, rollables: [{ path, label, locked }] }]` for the Roll panel. |
| `roll(target?, { seed?, rng?, locks?, doc?, apply? })` | `target`: `'all'`, a path, a path prefix (`theme.colors`), a category (`style`), or a list. Resolves `{ seed, changes: [{ path, label, category, from, to }], skipped: [{ path, reason }], patch, applied }`. |
| `isLocked(path, locks?)`, `list()`, `get(path)`, `subscribe(fn)` | |

`roll(ctx)` receives `{ rng, pick, int, float, chance, doc, current, path }`
and returns the new value (or `undefined` to leave it). Use the supplied
random helpers, never `Math.random`: the same `seed` then replays the same
roll, which is what history and "step back to any roll" rely on.

Locks come from the project document's `locks` (a list of paths, a flat
`{ 'theme.colors': true }` map or a nested tree); a lock covers everything
under it. Locked parts are skipped with reason `locked`. A rollable that
throws is skipped with reason `error` and the rest still roll. Nothing is
written unless `apply: true`, and then every change lands in one project
patch with `source: 'roll'`.

### host.project

| Call | |
| --- | --- |
| `get(path?)` | The project document (frozen), or the value at a dotted path. |
| `patch(mergePatch, meta?)` | JSON Merge Patch: objects merge, arrays replace, `null` deletes. |
| `patch(path, value, meta?)` | Set one path; `undefined` deletes. |
| `patch([{ path, value }], meta?)` | Several paths, one change. |
| `patch(fn, meta?)` | `fn(doc)` returns any of the above. |
| `subscribe(fn)` | `fn(doc, { prev, paths, source })` after every change. |
| `subscribe(path, fn)` | `fn(value, change)` only when that path changed. |
| `replace(doc, meta?)` | Swap the whole document (open, undo, restore), when the store supports it. |

The document is immutable: every change makes a new root that shares
untouched branches, so `prev.shell === doc.shell` is a valid "did it change"
test. The builder passes its real store (schema validation from
`core/project-doc`, persistence, undo) as `createHost({ project })`;
`createProjectStore(initial, { validate })` is the reference implementation,
and a rejected change leaves the document untouched.

### host.settings

| Call | |
| --- | --- |
| `get(key, fallback?)`, `set(key, value)`, `subscribe(key, fn)` | The plugin's own settings, stored as `plugins.<id>.<key>`. `get` falls back to the default declared in plugin.json. |
| `app.get/set/subscribe` | IDE-wide settings shared by every plugin (layout, theme...). |

On the core host, `settings` is the unscoped store, plus `forPlugin(id)` and
`declared()` (every setting declared by active plugins, for the Settings dialog).

### host.events

`on(name, fn)`, `once(name, fn)`, `emit(name, payload)`. `on('*', (name, payload) => ...)`
hears everything. A throwing listener is reported and the others still run.

Events the host emits: `plugins:changed`, `plugin:activated`,
`plugin:deactivated`, `plugin:failed`, `plugin:error`, `plugin:diagnostic`,
`panes:changed`, `menus:changed`, `actions:changed`, `wizard:changed`,
`rollables:changed`, `routes:changed`, `services:changed`, `action:run`,
`action:error`, `rollables:rolled`.

### host.services

`provide(name, impl)`, `get(name)`, `has(name)`, `list()`. Plugins reach each
other only through named capabilities, never by plugin id, so any plugin can
be removed or replaced.

### Also on every host

`host.plugin` (`{ id, name, version }`), `host.side`, `host.apiVersion`,
`host.log.info/warn/error`, `host.onDispose(fn)`, and `host.routes.url(path)`
(the URL of this plugin's server route).

Core host only: `forPlugin(manifest)` → `{ host, dispose() }`,
`diagnostics.list({ plugin?, level? })` / `clear()`, `activePlugins()`,
`contributionsOf(id)`.

## Server half

```js
// plugins/exporter/server.mjs
export function registerServer(host) {
  host.routes.add('GET', '/exports/:id', ({ params, project }) => ({ id: params.id, app: project.get('name') }));
  host.routes.add('POST', '/exports', async ({ body, user }) => ({ status: 201, body: await start(body, user) }));
}
```

`createServerHost(options)` is the same host with `side: 'server'`:
`routes.add` works, `panes.add` and `menus.add` throw `wrong_side`. Actions,
wizard pages (for validation), rollables, project, settings, events and
services are available on both sides.

| Call | |
| --- | --- |
| `routes.add(method, path, handler, opts?)` or `routes.add({ method, path, handler, ...opts })` | Methods `GET POST PUT PATCH DELETE`. `path` is relative to the plugin and may use `:params`. Options: `public`, `description`. |
| `routes.handle({ method, path, query?, body?, headers?, user? })` | Resolves `{ status, headers, body }`; never rejects. |
| `routes.nodeHandler()` | `(req, res, next?)` for Node's http server or an Express-style stack. Parses JSON bodies up to `maxBodyBytes` (1 MB). |
| `routes.match(method, path)`, `routes.list()`, `routes.describe()` | |

A plugin's routes are mounted at `<basePath>/<pluginId><path>`; `basePath`
defaults to `/api/android-builder/plugins`. A static segment beats a `:param`.

The handler receives `{ method, path, params, query, headers, body, user, project, projectId, settings, host }`.
Return a value (200 JSON), nothing (204) or `{ status, headers?, body }`.
Throw `new PluginHostError('not_found', '...')` (or one carrying a 4xx
`status`) for a client error. Any other failure becomes a 500 that names the
plugin but not the cause; the cause goes to diagnostics.

Security: when `authorize(request, route)` is supplied it runs before every
route not marked `public`; a falsy answer is a 401 (403 when the request
already carries a user), an object answer becomes `ctx.user`. The plugin host
has no login of its own: the server that embeds it owns authentication and
must either pass `authorize` or put its own guard in front of `nodeHandler()`.

Projects: a request that names a project (`:projectId` in the path,
`?project=`, or an `x-project-id` header) gets that project as `ctx.project`
through `options.projects.open(id, { user })`, which is also where per-user
access to a project is enforced. Otherwise `ctx.project` is the host's own store.

## Loader

```js
const loader = createLoader({ host, source, state?, builderVersion?, timeoutMs? });
await loader.loadAll();
```

| Call | |
| --- | --- |
| `discover()` | Read the source and validate every manifest. |
| `loadAll()` | Discover (first time) and start every enabled plugin in dependency order. Never rejects. |
| `enable(id)` / `disable(id)` | Persisted. Disabling stops dependants first and shows them as blocked; enabling starts whatever was waiting. Required plugins refuse `disable`. |
| `reload(id)` | Stop, re-read the source, start again (with its dependants). Also the way to retry a failed plugin. |
| `unloadAll()` | Stop everything, dependants first. |
| `list()`, `get(id)`, `order()`, `isActive(id)`, `subscribe(fn)` | For the plugin manager. |

Each plugin is in one state:

| Status | Meaning |
| --- | --- |
| `active` | Registered and running. |
| `disabled` | Switched off. |
| `blocked` | A dependency is missing, disabled, failed, the wrong version, or part of a cycle; or the builder version does not fit. `reason` says which. |
| `failed` | Import failed, no `register` export, `register` threw, rejected or timed out. Everything it had registered is rolled back. |
| `invalid` | plugin.json did not validate. `errors` lists why. |
| `pending` | Discovered, not loaded yet. |

`list()` entries carry `id, name, version, status, reason, enabled, required,
builtin, origin, dependencies, dependents, errors, warnings, declares,
contributions`.

Load order: dependencies first, then `order`, then id. Optional dependencies
shape the order but never block. Enable/disable/reload calls are queued, so
concurrent calls cannot interleave.

On/off choices persist in host settings under `pluginHost.enabled` unless a
`state` object (`{ get(), set(map) }`) is supplied.

On the server, the loader runs `registerServer` from each plugin's server
half; a plugin with no server half counts as active there, so its dependants
still load.

### Error isolation

| What goes wrong | What happens |
| --- | --- |
| plugin.json missing, unreadable or invalid | Plugin is `invalid`; nothing is imported. |
| Import throws (syntax error, top-level throw) | `failed`. |
| No `register` export, or it throws, rejects or exceeds the time limit | `failed`; everything it added is removed. A plugin that keeps running after the limit gets `plugin_disposed` from every host call. |
| A dependency is missing, off, failed, mismatched or cyclic | `blocked` with the reason. |
| Duplicate id (pane, action, route...) | The second registration throws inside that plugin; the first owner is untouched. |
| `render`, `run`, `validate`, `roll`, `when`, a route handler, an event listener or a subscriber throws later | Caught at the call, reported against the owning plugin, and the caller gets a safe result (`{ ok: false }`, a rejected promise for `actions.run`, a hidden menu item, a skipped rollable, an invalid wizard page, a 500 response). |
| The plugin source itself cannot be read | Reported; the IDE starts with no plugins from it. |

Every fault is recorded in `host.diagnostics` (`{ time, level, plugin, where, message, error }`),
emitted as `plugin:error`, and passed to `options.onError`.

## Sources and the compiled build

| Source | Use |
| --- | --- |
| `staticSource(builtinPlugins)` | The compiled single-piece build: manifests inlined, modules statically imported, no discovery at run time. |
| `fsSource(dir)` (`source-fs.mjs`, Node) | Development and the server: scans `<dir>/<id>/plugin.json`. Folders starting with `_` or `.` are skipped. |
| `httpSource(baseUrl)` | Development in the browser: `<baseUrl>/index.json` lists ids, each plugin is fetched and imported from `<baseUrl>/<id>/`. |
| `combineSources(a, b, ...)` | Built-ins plus installed plugins. The first source wins on a duplicate id and the shadowed copy is reported. |

Develop as plugins, ship as one piece:

```
node core/plugin-host/compile-builtins.mjs --plugins plugins --out build/builtin-plugins.client.mjs
node core/plugin-host/compile-builtins.mjs --plugins plugins --out build/builtin-plugins.server.mjs --side server
```

The generated module is a static manifest in load order:

```js
import * as p0 from "../plugins/project-tree/index.mjs";
import * as p1 from "../plugins/preview/index.mjs";

export const builtinPlugins = [
  { manifest: { "id": "project-tree", ... }, module: p0 },
  { manifest: { "id": "preview", ... }, module: p1 },
];
```

so the bundler sees ordinary static imports and produces one piece. The client
file imports only client entries and the server file only server entries. The
compile step fails on any invalid manifest, missing entry module, missing
dependency or cycle, because a broken plugin must not ship built in.
`--exclude a,b` leaves plugins out. Built-in plugins go through the same
loader as installed ones, so enable/disable, ordering and isolation behave
identically in both modes.
