# CONSOLE-CONTROL — console-control@1, one address and ten verbs for everything the console shows

Status: contract since Nov 13 2026 (build `full-api-and-voice-control-of-the-entire-console-every-tab-screen-setting-bu`, Fable).
Reference: `framework/core/engines/console-control-rules.mjs` (pure: the grammar, the verbs, the wire codes, the JSON Schema; shared by
the build engine, the console server and the CLI) and `framework/core/engines/console-control.ts` (parse, format, validate, resolve,
scroll maths). Snapshot: `framework/schemas/console-control.json` (`check-console-control.mts` keeps it equal); JSON Schemas
`framework/schemas/json/console-control*.schema.json` (`axf schemas`). Fixture: `framework/spec/fixtures/console-control.json`.
Kotlin twin deferred (Android on hold, PORTING.md). Target registry on the web: `framework/react/controlTargets.ts`; scroll:
`framework/react/scrollControl.ts`.

## Why

Brett (Nov 13 2026): "full API and voice control of the entire console: every tab, screen, setting, button, function and plugin
(incl. enable / disable plugins); scroll up / down; bring any row or step of any table or grid into focus; search screens and
everything loaded and pull it into focus." control@1 (CONTROL.md) already opens screens, settings tabs and dialogs and runs
registered actions by name. What it can't do is name *one thing on a screen*: the third tab of a tab row, the Save button on a
card, one row of a grid, one step of a build, the scroll position of the pane under the pointer. console-control@1 adds that:
**one address grammar** that names any piece of UI, and **ten verbs** that read or drive it. Every transport (REST, MCP, CLI,
AmberX voice) carries the same command; the open console answers it from its target registry (what is on the page right now).

It rides on control@1's console domain: the command is delivered to the open console the same way (`console.actions run
console-control:<json>`, mailbox, `recent` / `all` / client id, acks), gated by the same permissions, and a console reports its
targets as catalog items of kind `target` next to its screens, settings and fields, so `console_list` and `console_open` find
them too. A REST / MCP / CLI call never fails because the UI is missing: `not_found` names the nearest addresses it does know.

## The address

An address is a path of `kind:id` segments separated by `/`, outermost first:

```
view:builds
view:builds/tab:pipeline
view:builds/tab:pipeline/grid:queue/row:full-api-and-voice-control
view:builds/tab:pipeline/grid:queue/row:full-api-and-voice-control/step:s3
view:settings/tab:plugins/subtab:skins/setting:axf.skins.active
view:settings/tab:appearance/button:restore-defaults
plugin:skins
view:plan-studio-2/function:plan-studio-2.focus
```

| Kind | What it names | `id` |
|---|---|---|
| `view` | a screen (a view the shell renders, a plugin's tab page) | the view id (`builds`, `settings`, `plan-studio-2`) |
| `tab` | a row of tabs, or one tab of it: `tab:<row>` is the row, `tab:<row>=<value>` one tab | the TabGroup's settings id, with `=<tab value>` for one tab |
| `subtab` | a tab row nested in a tab (Settings → Plugins → Skins: `view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=skins`); the framework TabGroup picks `subtab` by itself when it renders inside another tab's panel | the same as `tab` |
| `setting` | one setting with a value (toggle, text, number, choice, …) | the settings key (`axf.display.fontScale`) |
| `button` | a button, icon button or menu item that does one thing | the button's id, else its label slug (`save`, `restore-defaults`) |
| `function` | a registered action, with or without an argument | the action id (`plan-studio-2.focus`, `settings.open`) |
| `plugin` | an installed plugin | the plugin id (its folder name is never used) |
| `grid` | a table or grid, or a list of steps | the grid's id (`queue`, `shipped`) |
| `row` | one row of the grid above it | the row id the grid gives it |
| `step` | one step of a build (or of any row that has steps) | the step id (`s3`) |
| `panel` | a titled card / section / settings group or panel | the anchor id (`settings-group:axf.display`) |
| `scroll` | a scroll container by name (the main pane is `scroll:main`) | the container's id |
| `toolbar` | a page toolbar (page-toolbar@1, `framework/core/engines/toolbar-actions.ts`); its buttons sit under it: `toolbar:gate.auto-lander/button:run` | the toolbar's settings id (`<scope id>[.<slot>]`: `gate`, `gate.auto-lander`; the frame toolbar is `app`) |

Rules:

- A segment is `kind:id`; `kind` is one of the thirteen above (`CONSOLE_CONTROL_KINDS`, append-only; `toolbar` appended Nov 17 2026); `id` is 1 to 160 characters,
  any character but `/` (a `/` inside an id is written `%2F`, a literal `%` as `%25`; `formatAddress` encodes, `parseAddress` decodes).
- Order is outermost first and each kind may follow only its parents (`CONSOLE_CONTROL_PARENTS`): `row` under `grid`, `step` under
  `row` or `grid`, `grid` also under `row` (a grid inside a row's detail), `subtab` under `tab` (or a deeper `subtab`), everything else under `view` or at the top. The reference parser refuses the wrong order
  with `invalid`, naming the segment.
- An address need not be complete: `button:save` alone means "the Save button on the screen that is open"; `row:<id>` alone means
  "that row in any grid on this screen". The resolver matches the trailing segments against the registry, so a voice command can
  say the short form and a script the full form, and both land on the same target. A short form that matches more than one target
  answers `ambiguous` with every candidate's full address.
- Text form: the path above. Object form: `{ path: [{ kind, id }, …] }`. `parseAddress(text)` and `formatAddress(parts)` are inverse
  on every fixture row. Case: kinds are lower case; ids keep their case but match case-insensitively.
- A tab is `tab:<row>=<value>`: `open` on it switches the row to that tab; `state` on `tab:<row>` reads the current value and the
  tabs. The `=` form is the only id with structure; everything else is opaque.
- Words: `search` takes free text, not an address. Everything else takes an address (or `null` for the current screen / the
  active scroll container).

## The command

```json
{ "$axf": "console-control@1", "verb": "focus", "address": "view:builds/tab:pipeline/grid:queue/row:full-api-and-voice-control/step:s3",
  "by": "claude", "reason": "show Brett the running step" }
```

| Field | Meaning |
|---|---|
| `verb` | one of the ten below |
| `address` | the target (text or object form); `search` leaves it out; `scroll` and `state` may leave it out (the screen / container in front) |
| `value` | `set`: the new value (`true`/`false`/`"toggle"` for a toggle, a number, a choice value, text, a list) · `press`: the argument of a function that takes one |
| `scroll` | `scroll`: `{ dir: up \| down \| page-up \| page-down \| top \| bottom \| to, amount?: number (px, or a fraction ≤ 1 of the viewport), to?: address }` |
| `query` | `search`: the words; `kinds?` narrows to kinds; `limit?` (default 12, max 50) |
| `options` | `focus`: `{ select?: boolean (default true), expand?: boolean, highlightMs?: number (default 1800) }` · `open`: `{ highlight?: boolean }` |
| `by`, `reason` | who and why; audited on every verb that changes anything |

### Verbs

| Verb | Effect | What it does | Answer |
|---|---|---|---|
| `open` | navigate | brings the target onto the screen: navigates to the view, switches the tab / sub-tab, opens the settings tab scrolled to the setting or panel, expands the row, flashes it | `{ opened: <full address>, view }` |
| `state` | read | reads the target: a view's title and which tabs it has, a tab row's value and tabs, a setting's value / type / options / min / max, a button's label / disabled / busy, a plugin's enabled / health, a grid's row count and selection, a row's fields and expanded, a step's status, a scroll container's position and extent (`ScrollState`) | `{ state }` |
| `press` | write | presses a button, runs a function (with `value` as its argument), toggles a tab's close / fold button named as a button | `{ pressed, result? }` |
| `set` | write | sets a setting's value; the setting's own rules apply (`requires`, range, choices; `consoleFieldValue` parsing); sets a tab row to a tab value; sets a grid's selection to a row id | `{ changed: [address], value }` |
| `scroll` | navigate | scrolls the named container (or the active one): `up` / `down` by `amount` (default one third of the viewport), `page-up` / `page-down` by one viewport less one line, `top`, `bottom`, `to` an address inside it | `{ scroll: ScrollState }` |
| `focus` | navigate | the row / step / setting / button is scrolled into view (centre), selected if the grid supports it, expanded when `expand`, highlighted through theme tokens for `highlightMs`, and given keyboard focus; works on virtualised rows (the grid is told to materialise the row first) | `{ focused: <full address>, scroll: ScrollState }` |
| `search` | read | searches the console's search index and every registered target (labels, keywords, the addresses themselves) and answers ranked hits with their addresses, so the next command can `focus` or `open` one | `{ hits: [{ address, kind, label, detail?, score }] }` |
| `plugin.enable` | write | turns a plugin on (the Plugin Manager's own enable path, so its install hook runs) | `{ plugin, enabled: true }` |
| `plugin.disable` | write | turns a plugin off; a plugin that cannot be disabled (a core one, one another plugin needs) answers `invalid` naming why | `{ plugin, enabled: false }` |
| `list` | read | every target on the screen in front (or under an address): full address, kind, label, keywords; what `search` searches | `{ targets: [...] }` |

Effects are control@1's: `read` and `navigate` need `control.console.read` / `control.console.navigate`; `press` and `set` are
`control.console.write` (plus whatever the button or setting itself `requires`); `plugin.*` is `control.plugins.write`. No verb is
destructive by itself: a button that deletes carries its own `confirm` and the gate asks for the confirm token (CONTROL.md
→ Deletes need confirm), the same two-step flow.

### The target registry

The open console keeps a registry of **targets**: everything rendered right now that has an address. A target is

```json
{ "address": "view:builds/tab:pipeline/grid:queue/row:abc", "kind": "row", "label": "Full API and voice control", "keywords": ["fable", "running"],
  "requires": "builds.read", "can": ["open", "state", "focus", "set"], "parent": "view:builds/tab:pipeline/grid:queue" }
```

`can` lists the verbs it answers. Views register through the shell, TabGroup rows register themselves and every tab, Button
registers from its `id` / label, settings rows register from their key, DataGrid registers every row (and tells the registry how to
materialise a virtualised one), the build step list registers every step, plugins register from the Plugin Manager's list. A
plugin never writes per-view code for this: it gets addresses from the framework controls it already uses. Only a bespoke control
needs `useControlTarget` (or the `data-axf-target="<address>"` attribute, which the registry picks up from the DOM and resolves with
`press` = click, `state` = text / aria state, `focus` = scroll + flash).

A build row's `state` is the build's status as the builds store keeps it. `fix-merge-failed` is one of them (the lander
merged the build right after its green fix PR, the smoke test on main failed and the merge was reverted): the row's
address stays `row:<build>` (it sits in the Errors tab, in no Queue grid) and `state` answers `fix-merge-failed`. The
record behind it (`fixMergeFailure`: the failed smoke checks, the merge and revert commits, the fix build) is read with
the plugin command `fix-merge` of the plugin that owns the builds (plugin-commands@1: REST, MCP and CLI answer alike).

A snapshot of the registry (`{ $axf: 'console-control-targets@1', view, targets: [...] }`) is what the engine resolves against,
what the console reports to the server (as catalog items of kind `target`), and what `list` answers.

### Scroll maths

`ScrollState` is `{ container, top, left, height, extent, atTop, atBottom, fraction }`: `height` is the visible height, `extent`
the scrollable height, `fraction` = `top / max(1, extent − height)` rounded to three places. The reference `scrollStep(state,
{dir, amount}, line)` is pure: `up` / `down` move `amount` px (a fraction ≤ 1 means that fraction of `height`; default 1/3 of it),
`page-*` move `height − line` (line = one row height, the density token), `top` → 0, `bottom` → `extent − height`; every result is
clamped to `[0, extent − height]`. Every port reproduces the fixture rows.

## Answers

Success: `{ $axf: 'console-control@1', ok: true, verb, address?: <full address>, …data, audit? }` with `data` per verb as in the
table; writes carry `audit { by, reason, at }`. Failure: `{ $axf, ok: false, code, message, … }` with a wire code from INTEROP.md:

| Code | When | Extra |
|---|---|---|
| `invalid` | a bad verb, a malformed address (bad kind, bad order, empty id), a field the verb does not take, a plugin that can't be disabled | `field?`, `segment?` |
| `not_found` | the address names nothing on the screen (after a short form was tried) | `nearest: [addresses]` (up to 5, by label similarity) |
| `ambiguous` | a short address matches several targets | `candidates: [addresses]` |
| `denied` | the caller lacks the permission the verb or the target needs | `requires` |
| `validation` | a value a setting refuses, an amount out of range, a `to` outside the container | every problem named |
| `unavailable` | the target is there but cannot act now (a disabled button, a busy one, a locked setting) | `because` |
| `confirmation_required` | a destructive button pressed without its confirm token | `confirm` |
| `not_implemented` | the target does not answer this verb (`can` lacks it) | `can` |
| `unexpected` | anything else |  |

`ambiguous` is new to INTEROP's list and is added there by this contract; unknown codes still read as `unexpected`.

## Transports (same command on all four)

- REST: `POST /api/console-control` with the command; `GET /api/console-control/targets?view=` lists; `GET /api/console-control/state?address=`;
  the generic `POST /api/control` with `target: console.actions, action: run, path: console-control, input: <command>` is the same call.
- MCP: `console_control {verb, address?, value?, scroll?, query?, options?}` plus the shortcuts `console_focus {address}`,
  `console_press {address, value?}`, `console_set {address, value}`, `console_scroll {dir, amount?, container?, to?}`,
  `console_search {query, kinds?}`, `console_plugin {id, enabled}`; `console_open` and `console_show` accept an address as their target.
  Read / navigate tools carry `readOnlyHint: true` (navigation never waits for a veto: CONTROL.md policy table).
- CLI: `axf console <verb> <address> [--value v] [--dir down --amount 0.5] [--query words]`, e.g. `axf console focus "grid:queue/row:abc"`,
  `axf console scroll down`, `axf console plugin.disable plugin:skins`.
- Voice (AmberX): the assistant maps "scroll down", "press save", "open the pipeline tab", "show me step three of the running
  build", "turn the skins plugin off", "find <words>" to the same commands through `console_control`; a short address is enough.
- Page toolbars (page-toolbar@1, Nov 17 2026): every toolbar a page draws from a toolbar asset is `toolbar:<settings id>` and each
  of its buttons `toolbar:<settings id>/button:<id>`; `state` on the toolbar answers its look and every button (enabled, visible,
  pressed, badge, action, inMore), `press` on a button runs it through the same engine the click uses (a destructive button needs
  `confirm`). Shortcuts: REST `GET /api/console-control/toolbars[?view=]`, `GET …/toolbars/<id>`, `POST …/toolbars/<id>/press
  {button, value?, confirm?}`; MCP `console_control_toolbar {toolbar?, button?, value?, confirm?, open?, view?}`; control@1 target
  `console.toolbars` (list / get / act press | open); CLI `axf console toolbar list [--view v] | get <id> | press <id> <button> [--confirm]`;
  voice "press run now on the auto-lander toolbar", "what's on the gate rules toolbar".

Delivery, mailbox, `recent` / `all`, acks, wake through AmberX and the `status` field are console-commands' (CONTROL.md →
Console). A console acks a console-control command with its answer envelope, so the caller gets the state it asked for.

## Coverage — every screen and every element is voice-controllable

Status: tightened Dec 8 2026 (build `watchdog-rule-support-builds`, rule 20). Check: `framework/cli/check-console-control.mjs`
(CI, web job). Baseline: `framework/spec/console-control-baseline.json`.

The rule: every view, tab, dialog, button, grid row and setting the console draws has a console-control address, and the
address has a label a voice can say. Nothing is left out silently: an element that can never be a target says why, in the
source, on the element.

### What counts as addressed

| Element | Addressed when |
|---|---|
| view, nav entry, settings tab, setting, plugin | it is in the inventory with an `address` (the registries give it one) |
| tab row | a framework `TabGroup` with a static id; a hand-drawn `role="tab"` carries an address attribute |
| grid, grid row | a `DataGrid` with an `id` (rows are `grid:<id>/row:<id>`); a hand-drawn data row (`<tr key>`, `role="row"` with a key, a clickable `<li>`) carries an address attribute |
| button | a framework `Button` / `IconButton`; a hand-drawn `<button>` or `role="button"` carries an address attribute or hands its `ref` to `useControlTarget` |
| dialog | a framework dialog (drawn by the dialog host, opened by its `function:`); a hand-drawn `role="dialog"`, `role="alertdialog"` or `<dialog>` carries `data-axf-target="panel:<id>"` |
| field | a setting drawn by the settings registry; any other `Switch`, `Checkbox`, `TextField`, `SelectField`, `<input>`, `<select>`, `<textarea>` carries an address attribute (`type="hidden"` is not drawn and not counted) |
| toolbar | `role="toolbar"` with an `aria-label` (its buttons are addressed by label under it) |

Address attributes (`ADDRESS_ATTRS`): `data-axf-target` (the registry's DOM scanner), `data-axf-action` (a registered action's
button), `data-axf-toolbar-button` (a page toolbar button), `data-axf-settings-nav` / `data-axf-settings-tab` (a settings tab) and
`data-fx-dialog-surface` (the framework dialog host). Framework code that registers its rows or tabs in bulk with
`useControlTargets` (DataGrid, TabGroup) is addressed without an attribute per element; a plugin never is.

Reachable by voice: an address is only as good as its name, so an inventory entry (view, tab, settings tab, setting, button,
function, plugin) whose `label` has no letter or digit counts as `unspoken`. What the label resolves to at run time (outranked,
ambiguous, unlabeled on screen) is the reach walker's half (`check-console-reach.mjs`, below).

### Exemptions carry a reason

`data-axf-control-exempt="<why this can never be a target>"` on the element takes it out of its count. The reason is a plain
string of at least three words, written in the source: no value, an expression, or one or two words counts under `exemptions`
(baseline 0, so it fails CI) and the element still counts as a gap. There is no other way out: a props spread (`{...rest}`) no
longer passes by itself. Reasoned exemptions are listed by `--gaps` and `--json` (`exempted: [{ kind, at, owner, reason }]`).

### The ratchet

`framework/spec/console-control-baseline.json` holds one number per count: `views`, `nav`, `tabGroups`, `settings`, `plugins`,
`unspoken`, `toolbars`, `dataGrids`, `rawButtons`, `rawTabs`, `dialogs`, `rawRows`, `fields`, `exemptions`. A count above its
baseline fails; a count missing from the baseline is held to 0. `--update` writes `min(today, baseline)` for every count, so
it lowers the baseline and never raises it; the file is never edited upward by hand. The baseline holds totals only and names
no plugin; per-owner numbers come from the check itself:

| Command | Gives |
|---|---|
| `node framework/cli/check-console-control.mjs` | the check (CI) |
| `… --update` | lock in lower counts after a fix |
| `… --gaps` | today's gaps per owner (`console`, `framework`, `lib:<name>`, `plugin:<folder>`) as a markdown table |
| `… --where <count> [--owner <owner>]` | `file:line` of every gap of one count |
| `… --json` | `{ counts, baseline, errors, owners, exempted }` |

## The UI driver — ui-driver@1, anything visible is drivable by what it says

Status: contract since Nov 30 2026 (build `whole-console-drivable-by-voice`, Fable). Reference: `framework/core/engines/ui-driver.ts`
(pure: fold, match, rank, guard, plan). Fixture: `framework/spec/fixtures/ui-driver.json` (`check-ui-driver.mts`). Kotlin twin
deferred (Android on hold, PORTING.md). DOM half: `framework/react/uiDriver.ts`, installed by AxfProvider
(`collectUiElements` → the snapshot, `runUiDriver` → plan and carry out, `walkUiMenu` → open a menu and walk its submenus by
name, the `ui-driver:<json>` action on console.actions; check `framework/spec/check-ui-driver-dom.mts`). Ancestors may mark
`data-axf-guard="person|owner"` and `data-axf-destructive`; `data-axf-approval`, `data-axf-owner-only` and password fields are
guarded too. An element with a registered `button` / `function` address is pressed through console-control's `press`.

### Why

An address needs a registered target. A person, and a voice, name things by what they *see*: "click Save", "type hello in the
search box", "tick Dark mode", "pick Opus in Model", "open the menu on the Builds tab". The driver closes that gap: it takes the
elements that are on screen right now, wherever they are drawn (the page, every banner, toolbars, dialogs, menus, popovers,
toasts, anything in a portal), finds the one the words name and says what to do with it. Nothing has to register for it; an
element that *does* have an address (`data-axf-target`, a framework control) is matched by that address too and is driven through
its registered target, so the two ways never disagree. The driver rides on console-control: same delivery, same permissions, same
wire codes, same confirm flow, same refusals.

### The command

```json
{ "$axf": "ui-driver@1", "verb": "click", "query": { "name": "Save", "in": "dialog" }, "by": "amberx", "reason": "Brett said: click save" }
```

| Field | Meaning |
|---|---|
| `verb` | one of the seven below |
| `query` | what to act on: text (`"Save"` = `{ name: "Save" }`; text that parses as an address = `{ target }`) or the object form below; `find` and `scroll` may leave it out |
| `value` | `type`: the text · `toggle`: `true` / `false` / `"toggle"` (default) · `pick`: the option's value or label |
| `scroll` | `scroll`: `{ dir, amount? }` as in console-control (`to` scrolls the matched element into view and needs a `query`) |
| `options` | `type`: `{ clear?: boolean (default true), submit?: boolean (default false) }` · `open-menu`: `{ menu?: "popup" \| "context" }` · `find`: `{ limit?: number (default 12, max 50) }` |
| `confirm` | the confirm token a destructive `click` (or `pick`) sends on its second call |
| `by`, `reason` | who and why; audited on every verb that changes anything |

| Verb | Effect | What it does | Fits |
|---|---|---|---|
| `find` | read | lists what matches, best first, each with what it can do and whether it is drivable; no query lists everything reachable | everything |
| `click` | write | presses the element (a button, link, tab, menu item, row; a text field takes focus) | everything |
| `type` | write | puts `value` in a text field (replacing what is there unless `clear: false`; Enter after it when `submit`) | `textbox`, `searchbox`, `combobox`, `spinbutton` |
| `toggle` | write | sets a checkbox / switch / radio / pressed button on, off or the other way; already there = `changed: false` | `checkbox`, `switch`, `radio`, `menuitemcheckbox`, `menuitemradio`, anything with `checked` or `pressed` |
| `pick` | write | chooses one option of a select, list, radio group, tab row or open menu | `combobox`, `listbox`, `radiogroup`, `tablist`, `menu`, anything with `options` |
| `scroll` | navigate | scrolls the element's scroll container (no query: the one in front) | everything |
| `open-menu` | navigate | opens the element's own popup menu, or its context menu (what right-click / long-press shows) | an element whose `menus` lists one |

Effects map to control@1 as console-control's do: `read` → `control.console.read`, `navigate` → `control.console.navigate`,
`write` → `control.console.write`. The verbs are append-only (`UI_DRIVER_VERBS`).

### The elements

The open console collects an **element snapshot** on demand: every element that is rendered, has a box, is not `aria-hidden` and
either is interactive (a control, a link, a tab, a menu item, a row, anything with a click handler or `data-axf-target`) or
holds a field. Nothing is left out because of where it is drawn.

```json
{ "$axf": "ui-elements@1", "view": "builds", "modalLayer": 1, "elements": [
  { "ref": "e7", "role": "button", "text": "Save", "ariaLabel": "Save changes", "target": "view:builds/button:save",
    "scope": "dialog", "scopeLabel": "Edit build", "layer": 1 } ] }
```

| Field | Meaning |
|---|---|
| `ref` | the element's handle in this snapshot (valid until the next one); `query.ref` picks it directly |
| `role` | its ARIA role, explicit or implied by the tag (`button`, `link`, `tab`, `textbox`, `checkbox`, `switch`, `combobox`, `menuitem`, `row`, …); open list |
| `text` | its visible text, whitespace collapsed, at most 200 characters |
| `label` | the label tied to it (`<label for>`, a wrapping label, the settings row's label, a fieldset legend) |
| `ariaLabel` | `aria-label`, or the text `aria-labelledby` points at |
| `title`, `placeholder` | the tooltip and the placeholder |
| `target` | its console-control address (`data-axf-target` or the framework control's registered target) |
| `scope` | where it is drawn: `page`, `banner`, `toolbar`, `nav`, `dialog`, `menu`, `popover`, `toast`, `drawer` (open list; unknown reads as `page`) |
| `scopeLabel` | the name of that place (the dialog's title, the banner's label, the toolbar's aria-label, the menu's owner) |
| `layer` | 0 for the page and everything attached to it (banners, toolbars, nav); each open portal (dialog, menu, popover, toast, drawer) takes the next number in the order it opened |
| `value`, `checked`, `pressed`, `expanded`, `options` | its state; `options` is `[{ value, label, disabled? }]`; a secret field never carries `value` |
| `menus` | which menus it has: `popup` (it owns one: `aria-haspopup`), `context` (a context menu answers on it) |
| `disabled`, `offscreen`, `destructive` | cannot act now · rendered but scrolled out of view (still drivable: it is scrolled in first) · pressing it deletes or resets something |
| `guard` | `person` (approve / deny and every control of an approval) or `owner` (an owner-only setting, a secret or password field): never drivable |

`modalLayer` is the layer of the top-most modal dialog (`modalLabel` its title), absent when none is open. An element on a lower
layer is behind the dialog and **out of reach**: it is not a candidate. Toasts and menus above the dialog stay in reach.

### How an element is matched

Names are **folded** before they are compared: lower case, accents stripped (NFKD), `&` reads as `and`, every run of anything that
is not a letter or a digit becomes one space, ends trimmed. So `Settings…`, `settings` and `SETTINGS` are one name, and
`Save & close` is `save and close`.

The query:

| Field | Matches |
|---|---|
| `name` | any of the element's names, in the order of the table below |
| `text`, `label`, `ariaLabel` | that one name only |
| `target` | the element's address: the full address, or its trailing segments (`button:save`), as `resolveAddress` does |
| `role` | only elements of that role (`textbox` takes a `searchbox` too; spoken forms fold: `field` / `box` / `input` → `textbox`, `dropdown` / `select` → `combobox`, `tick box` → `checkbox`, `menu item` → `menuitem`, …; `UI_DRIVER_ROLE_ALIASES`) |
| `in` | only elements whose `scope` or folded `scopeLabel` is this (`"dialog"`, `"systems check"`) |
| `nth` | the nth (1-based, snapshot order) of the best matches, the way out of `ambiguous` |
| `ref` | exactly that element of the snapshot the caller last read |

Every reachable element that passes `role` and `in` and fits the verb gets the **best tier** any of its names reaches:

| Tier | `matchedBy` | Score | When |
|---|---|---|---|
| 1 | `ref` | 110 | `query.ref` is its ref |
| 2 | `target` | 100 | `query.target` is, or ends, its address |
| 3 | `text` | 90 | the folded text equals the folded name |
| 4 | `label` | 80 | the folded label equals it |
| 5 | `ariaLabel` | 70 | the folded aria-label equals it |
| 6 | `title` / `placeholder` | 60 | the folded title or placeholder equals it |
| 7 | `prefix` | 40 | one of its names starts with the name, at a word boundary (`save` → `Save as…`) |
| 8 | `words` | 30 | every word of the name is a whole word of one of its names, in any order (`font scale` → `Scale of the font`) |

Only the elements on the highest tier reached are candidates: an exact `Save` always beats `Save as…`. Among them:

1. the front-most `layer` wins (what is on top is what was meant);
2. then what is on screen beats what is `offscreen`;
3. then, for a verb that acts, what is enabled beats what is `disabled`;
4. then elements with a `guard` are dropped when an unguarded one remains;
5. `nth` picks one of what is left, in snapshot order (an `nth` past the end picks nothing: the answer stays `ambiguous`).

One left: that is the match. A query with both `target` and a name must satisfy both; the tier is the target's. Several names
(`text` and `label`) must all hold; the weakest is the tier. Every verb but `find` and `scroll` needs a query that names something
(`name`, `text`, `label`, `ariaLabel`, `target` or `ref`); `role` and `in` alone only narrow a `find`.

### What comes back

The engine never touches the page: it answers a **plan** the DOM half carries out (and, for an element with a `target`, routes
through its registered target so the same gates apply).

```json
{ "$axf": "ui-driver@1", "ok": true, "verb": "click", "matchedBy": "text", "score": 90,
  "element": { "ref": "e7", "name": "Save", "role": "button", "scope": "dialog", "scopeLabel": "Edit build", "target": "view:builds/button:save" },
  "action": { "do": "click", "ref": "e7" } }
```

`action.do` is `click`, `type` (`value`, `clear`, `submit`), `toggle` (`to`: the state it must end in), `pick` (`option`: the
option's value), `scroll` (`scroll`, `ref?`), `open-menu` (`menu`) or `none` (a toggle already there: `changed: false`). `find`
answers `{ count, matches: [{ …element, matchedBy, score, can: [verbs], drivable, guard?, disabled?, destructive? }] }`, every tier,
best first, at most `limit`; it never answers `ambiguous`, and with no match it is `ok` with `count: 0` and `nearest`.

Carried out (DOM half), a done press answers `done: true` and `changes`: `{ screen, screenChanged?, from?, dialogOpened?,
dialogsClosed?, menuOpened?, menuClosed?, state?, gone? }` (the screen address now, what opened or closed, the element's value
now). The driver acts as a person: pointer, mouse, focus and click events in a browser's order; typing is keydown, beforeinput,
the native value setter (so React-controlled fields see it), input, change, keyup. A driver press counts as a confirmed tap
(`tapConfirm.confirmedPress`: the command is the second tap). A confirmed destructive press that opens the app's own confirm
dialog leaves it open for the person and answers `awaiting: "confirm-dialog"`; the driver never accepts it by itself.

Failures use console-control's wire codes, checked in this order:

| Code | When | Extra |
|---|---|---|
| `invalid` | a bad verb, a field the verb does not take, a missing or empty query or value, a `toggle` value that is not a boolean or `"toggle"`, a bad `nth` / `scroll` / `options` | every problem named |
| `not_found` | nothing reachable matches | `nearest: [{ name, role, scope, scopeLabel?, target? }]` (up to 5, by name similarity, guarded ones left out) |
| `unavailable` (`because: "behind-dialog"`) | the only matches are behind a modal dialog | `dialog`: its `scopeLabel` |
| `not_implemented` | something matches, but nothing that fits the verb (typing into a button) | `can`: the verbs the best match does fit |
| `denied` | every best match carries a `guard` | `requires: "person"`, `personOnly: true`, `guard` |
| `ambiguous` | more than one best match is left | `candidates: [{ ref, name, role, scope, scopeLabel?, target?, nth }]` in snapshot order; say `in`, `role` or `nth` |
| `unavailable` (`because: "disabled"`) | the match cannot act now | |
| `validation` | `pick`: no option, or several, match `value` (an option matches by its folded value or label, else by a prefix of its label) | `options`: the labels |
| `unavailable` (`because: "disabled"`) | `pick`: the option is disabled | `option` |
| `confirmation_required` | a destructive press without its token | `confirm` |

### What is never drivable, and what needs a confirm

- **Approve / deny** and every control of an approval, and every **owner-only** setting and secret field, are for Brett's own
  hand. The collector marks them (`guard`), and the engine refuses them itself as well, whatever the collector says: any element
  inside an approval surface (`UI_DRIVER_GUARD_SCOPES`: a scope or scope label of `approval` / `approvals`), and any element whose
  target is a button named `approve`, `deny`, `veto` or `reject` (alone or as the first word of its id). `find` still lists them,
  with `drivable: false`, so a voice can say "that one is yours to press"; every other verb answers `denied`. A guard is never
  lifted by `confirm`, by `nth` or by `ref`.
- **Destructive presses** need `confirm`, as in console-control. An element is destructive when the collector says so
  (`destructive`: the Button's own flag, `data-axf-destructive`) or, as a backstop, when its name starts with one of
  `UI_DRIVER_DESTRUCTIVE_WORDS` (`delete`, `remove`, `discard`, `reset`, `restore`, `uninstall`, `wipe`, `clear`, `erase`,
  `revoke`, `kill`, `force`, `drop`, `purge`). A `click` on one, or a `pick` whose option is one, without the token answers
  `confirmation_required` with `confirm` (`ui-driver:<target, else role:folded name>`, plus `=<option value>` for a pick); the second call carries it. Transports put
  the control@1 confirm gate in front of this (CONTROL.md → Deletes need confirm); the engine's token is the floor, not the gate.
- A secret field's value is never read (`value` absent) and never typed by a command.

### Transports (same command on all four)

REST `POST /api/console-control/ui` (the command) and `GET /api/console-control/ui/elements[?in=&role=]`; MCP `console_ui {verb,
query?, value?, scroll?, options?, confirm?}` with the shortcuts `console_ui_find`, `console_ui_click`, `console_ui_type`,
`console_ui_toggle`, `console_ui_pick`, `console_ui_menu`; CLI `axf console ui <verb> "<name>" [--in dialog] [--role button]
[--nth 2] [--value v] [--confirm t]`; voice (AmberX) "click save", "type hello in the search box", "tick dark mode", "pick Opus
in model", "open the menu on the builds tab", "what can I press here". All ride `console.actions run ui-driver:<json>` to the
open console, like console-control. These land in the later steps of the build; this section is what they implement.
