/**
 * desktop-widget rules: desktop-widget@1 (Brett, Dec 27 2026, voice: "We're gonna make widgets for the desktop, right?
 * So there's gonna be a new asset type, right? Desktop widgets.").
 *
 * A desktop widget is data with a written contract, never code and never a look of its own. The framework draws it
 * over the wallpaper, beside the icons and under every window, and it wears the skin through the tokens.
 *
 *   id, name, icon   what it is called and its glyph (one every icon pack has)
 *   owner            whose it is: `desktop` (the desktop's own), or the id of the app or plugin that ships it. One an
 *                    app or plugin ships is listed in its manifest (`widgets`), becomes `<owner>.<id>`, shows only
 *                    while its owner is installed and may run only its owner's own commands (`shippedWidgets`)
 *   shows            what it shows, as data: `text` (one or two plain lines), `number` (a value and what it counts),
 *                    `state` (a word and a tone: never a colour alone), `rows` (a line each, with an icon, a value and
 *                    a press where it helps) and `buttons` (each runs a command)
 *   read             the command that answers what it shows now, in the same shape (`{ widget: { text, number, … } }`).
 *                    It is given the person's settings of the widget and its size. What `shows` says is drawn until it
 *                    answers, and in its place when it has no `read`. Only a read can also answer what makes a widget
 *                    a small card that is paged and put away (the tips are the first; The Brief's cards are next):
 *                    `icon` (the glyph beside its words), `pages` (which of how many this is, with the commands that
 *                    go to the next and the one before: drawn as two presses, and swiped), `close` (the command its X
 *                    runs), `menu` (up to four more lines in its menu), `snug` (its box ends where what it shows ends,
 *                    and on a narrow screen it never takes the whole width while it has a narrower size) and `away`
 *                    (it has nothing to show now and is not drawn; it stays on in the Widgets list)
 *   sizes            the sizes it can be, in cells of the desktop's grid (`WIDGET_SIZES`); the first is the one it starts at
 *   settings         its own settings, each a switch or a choice with a plain name and a default
 *   for              who it is for: everybody (as it starts) or the owner
 *   refresh          how often it is read again, in seconds (none = when the desktop is drawn)
 *   starts           `on` = it is on a desktop that never chose (else it waits in the Widgets list)
 *
 * This file is the contract and the pure rules every port and driver shares: the validator of the asset type
 * (`desktopWidgetErrors`, one for core/validate.ts and the build engine), what a manifest's check says
 * (`manifestWidgetProblems`), the check a build fails on (`widgetFindings`: a widget that names a command that does
 * not exist), what a read answered made safe to draw (`widgetContent`), and where every widget sits on a screen
 * (`layoutWidgets`: inside the screen, never over each other, the same answer for the same screen). The running half
 * (each person's widgets, places and settings on axHub, the commands) is core/desktop-widgets.ts.
 *
 * Pure: no IO, no DOM, it imports nothing (the page of a port loads this very file). Kotlin twin deferred (Android on
 * hold, spec/PORTING.md).
 */

export const DESKTOP_WIDGET_TYPE = 'desktop-widget';
export const DESKTOP_WIDGET_CONTRACT = 'desktop-widget@1';
/**
 * The type's own map in the map of maps (asset-maps@1). The type is the AmberX shell's alone, so it is listed in
 * framework/schemas/asset-types.amberx.json and not in the shared registry: whoever registers the shell's assets
 * defines this map first (`registerConsoleAssets`), the way `adoptAssetTypes` gives a shared type its map.
 */
export const DESKTOP_WIDGET_MAP = Object.freeze({ id: DESKTOP_WIDGET_TYPE, label: 'Desktop widget', plural: 'Desktop widgets', assetTypes: Object.freeze([DESKTOP_WIDGET_TYPE]) });
/** Whose a widget is when it is the desktop's own. */
export const WIDGET_DESKTOP_OWNER = 'desktop';

/** The sizes a widget can be: columns and rows of the desktop's grid, and how many rows of its own it shows at most. */
export const WIDGET_SIZES = Object.freeze({
  small: Object.freeze({ w: 2, h: 2, rows: 2, label: 'Small' }),
  wide: Object.freeze({ w: 4, h: 2, rows: 2, label: 'Wide' }),
  tall: Object.freeze({ w: 2, h: 4, rows: 5, label: 'Tall' }),
  large: Object.freeze({ w: 4, h: 4, rows: 5, label: 'Large' }),
});
export const WIDGET_SIZE_IDS = Object.freeze(Object.keys(WIDGET_SIZES));
export const WIDGET_TONES = Object.freeze(['neutral', 'success', 'warning', 'danger', 'accent']);
export const WIDGET_FOR = Object.freeze(['everybody', 'owner']);
export const WIDGET_STARTS = Object.freeze(['on', 'off']);
export const WIDGET_SETTING_TYPES = Object.freeze(['switch', 'choice']);
/** The glyphs every icon pack has (the framework's packs ship these twelve): a widget's icon is one of them. */
export const WIDGET_ICONS = Object.freeze(['bell', 'check', 'grid', 'home', 'layers', 'menu', 'package', 'plus', 'search', 'settings', 'star', 'x']);
/** Where a widget can be sent by name (a menu, voice): a corner or the middle. A drag puts it on any cell. */
export const WIDGET_ANCHORS = Object.freeze(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center']);
export const WIDGET_ANCHOR_LABEL = Object.freeze({ 'top-left': 'Top left', 'top-right': 'Top right', 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right', center: 'Middle' });
/** A screen is one of two shapes: narrow (a phone held upright) or wide. A person's places are kept for each. */
export const WIDGET_FORMS = Object.freeze(['narrow', 'wide']);
/** A grid with fewer columns than this is a narrow screen. */
export const WIDGET_NARROW_BELOW = 6;
export const WIDGET_LIMITS = Object.freeze({ name: 40, text: 240, label: 80, value: 40, rows: 24, buttons: 4, menu: 4, pages: 999, settings: 8, options: 8, refresh: Object.freeze([5, 86400]), widgets: 24 });
export const WIDGET_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const KEY_RE = /^[a-z][a-zA-Z0-9]{0,29}$/;
const COMMAND_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isWords = (v) => typeof v === 'string' && !!v.trim();
const words = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const whole = (v, min, max) => Math.max(min, Math.min(max, Math.round(Number.isFinite(Number(v)) ? Number(v) : min)));
const plain = (v) => { try { return isObj(v) ? JSON.parse(JSON.stringify(v)) : {}; } catch { return {}; } };

/** The form of a grid: narrow or wide. */
export const widgetForm = (cols) => (Number(cols) < WIDGET_NARROW_BELOW ? 'narrow' : 'wide');

/* ================================================================== what it shows */

const press = (raw) => (isObj(raw) && typeof raw.command === 'string' && COMMAND_RE.test(raw.command) ? { command: raw.command, args: plain(raw.args) } : null);

/**
 * What a widget shows, made safe to draw: only the five kinds of thing, every word cut to its length, every list to
 * its most, a tone that is one of the five, a press only where it names a command. Anything else is left out, so a
 * read that answers nonsense draws nothing instead of breaking the desktop. Null = nothing to show. Pure.
 */
export function widgetContent(raw) {
  const r = isObj(raw) ? raw : {};
  const out = {};
  if (isWords(r.text)) out.text = words(r.text, WIDGET_LIMITS.text);
  const n = isObj(r.number) ? r.number : typeof r.number === 'number' || isWords(r.number) ? { value: r.number } : null;
  if (n && ((typeof n.value === 'number' && Number.isFinite(n.value)) || isWords(n.value))) out.number = { value: typeof n.value === 'number' ? n.value : words(n.value, WIDGET_LIMITS.value), ...(isWords(n.label) ? { label: words(n.label, WIDGET_LIMITS.label) } : {}) };
  if (isObj(r.state) && isWords(r.state.label)) out.state = { label: words(r.state.label, WIDGET_LIMITS.value), tone: WIDGET_TONES.includes(r.state.tone) ? r.state.tone : 'neutral' };
  if (Array.isArray(r.rows)) {
    const rows = [];
    for (const x of r.rows.slice(0, WIDGET_LIMITS.rows)) {
      if (!isObj(x) || !isWords(x.label)) continue;
      const p = press(x);
      rows.push({
        id: typeof x.id === 'string' && WIDGET_ID_RE.test(x.id) ? x.id : `row-${rows.length + 1}`, label: words(x.label, WIDGET_LIMITS.text),
        ...(isWords(x.value) || typeof x.value === 'number' ? { value: words(String(x.value), WIDGET_LIMITS.value) } : {}),
        ...(typeof x.icon === 'string' && WIDGET_ICONS.includes(x.icon) ? { icon: x.icon } : {}),
        ...(p ? { ...p, ...(isWords(x.press) ? { press: words(x.press, WIDGET_LIMITS.value) } : {}) } : {}),
      });
    }
    if (rows.length) out.rows = rows;
  }
  if (Array.isArray(r.buttons)) {
    const buttons = [];
    for (const x of r.buttons) {
      const p = press(x);
      if (!p || !isWords(x.label) || buttons.length >= WIDGET_LIMITS.buttons) continue;
      buttons.push({ id: typeof x.id === 'string' && WIDGET_ID_RE.test(x.id) ? x.id : `button-${buttons.length + 1}`, label: words(x.label, WIDGET_LIMITS.value), ...p });
    }
    if (buttons.length) out.buttons = buttons;
  }
  // a card: the glyph beside its words, its pages, its X, more lines in its menu, and a box that hugs what it shows
  if (out.text && typeof r.icon === 'string' && WIDGET_ICONS.includes(r.icon)) out.icon = r.icon;
  if (isObj(r.pages)) {
    const of = whole(r.pages.of, 1, WIDGET_LIMITS.pages);
    const next = press(r.pages.next); const previous = press(r.pages.previous);
    if (next || previous) out.pages = { at: whole(r.pages.at, 1, of), of, ...(next ? { next } : {}), ...(previous ? { previous } : {}) };
  }
  const shut = press(r.close);
  if (shut) out.close = { ...shut, label: isWords(r.close.label) ? words(r.close.label, WIDGET_LIMITS.value) : 'Close' };
  if (Array.isArray(r.menu)) {
    const menu = [];
    for (const x of r.menu) {
      const p = press(x);
      if (!p || !isWords(x.label) || menu.length >= WIDGET_LIMITS.menu) continue;
      menu.push({ id: typeof x.id === 'string' && WIDGET_ID_RE.test(x.id) ? x.id : `item-${menu.length + 1}`, label: words(x.label, WIDGET_LIMITS.value), ...(isWords(x.hint) ? { hint: words(x.hint, WIDGET_LIMITS.text) } : {}), ...p });
    }
    if (menu.length) out.menu = menu;
  }
  if (!Object.keys(out).length) return null;
  if (r.snug === true) out.snug = true;
  return out;
}

/** Whether what a read answered says the widget has nothing to show now and is not to be drawn (`away`). Pure. */
export const widgetAway = (raw) => isObj(raw) && raw.away === true;

/** Every command what a widget shows would run (its rows', its buttons', its pages', its X's and its menu's). */
export function contentCommands(content) {
  const c = isObj(content) ? content : {};
  return [...(Array.isArray(c.rows) ? c.rows : []), ...(Array.isArray(c.buttons) ? c.buttons : []), ...(Array.isArray(c.menu) ? c.menu : []), ...(isObj(c.pages) ? [c.pages.next, c.pages.previous] : []), c.close]
    .map((x) => (isObj(x) && typeof x.command === 'string' ? x.command : '')).filter(Boolean);
}

/* ================================================================== one widget */

const sizesOf = (raw) => [...new Set((Array.isArray(raw) ? raw : []).filter((s) => WIDGET_SIZE_IDS.includes(s)))];

function settingOf(raw) {
  if (!isObj(raw) || typeof raw.key !== 'string' || !KEY_RE.test(raw.key) || !isWords(raw.label)) return null;
  const type = WIDGET_SETTING_TYPES.includes(raw.type) ? raw.type : 'switch';
  const base = { key: raw.key, label: words(raw.label, WIDGET_LIMITS.label), type, ...(isWords(raw.hint) ? { hint: words(raw.hint, WIDGET_LIMITS.text) } : {}) };
  if (type === 'switch') return { ...base, default: raw.default === true };
  const options = (Array.isArray(raw.options) ? raw.options : []).filter((o) => isObj(o) && typeof o.id === 'string' && WIDGET_ID_RE.test(o.id) && isWords(o.label)).slice(0, WIDGET_LIMITS.options).map((o) => ({ id: o.id, label: words(o.label, WIDGET_LIMITS.value) }));
  if (options.length < 2) return null;
  return { ...base, options, default: options.some((o) => o.id === raw.default) ? raw.default : options[0].id };
}

/**
 * Any value as a desktop widget (`data` of a desktop-widget asset, or an entry of a manifest's `widgets`), or null
 * when it is not one: an id, a name and at least one size are needed. `id` and `name` come from the asset's envelope
 * when the data has none. Pure.
 */
export function normalizeWidget(raw, envelope = {}) {
  const r = isObj(raw) ? raw : {};
  const id = typeof r.id === 'string' ? r.id : typeof envelope.id === 'string' ? envelope.id : '';
  const name = isWords(r.name) ? r.name : envelope.name;
  const sizes = sizesOf(r.sizes);
  if (!WIDGET_ID_RE.test(id) || !isWords(name) || !sizes.length) return null;
  const read = press(r.read);
  const every = typeof r.refresh === 'number' && Number.isFinite(r.refresh) && r.refresh > 0 ? Math.min(WIDGET_LIMITS.refresh[1], Math.max(WIDGET_LIMITS.refresh[0], Math.round(r.refresh))) : 0;
  const settings = (Array.isArray(r.settings) ? r.settings : []).map(settingOf).filter(Boolean).filter((s, i, all) => all.findIndex((x) => x.key === s.key) === i).slice(0, WIDGET_LIMITS.settings);
  const shows = widgetContent(r.shows);
  return {
    id, name: words(name, WIDGET_LIMITS.name), icon: typeof r.icon === 'string' && WIDGET_ICONS.includes(r.icon) ? r.icon : 'grid',
    owner: typeof r.owner === 'string' && r.owner ? r.owner : WIDGET_DESKTOP_OWNER,
    sizes, ...(shows ? { shows } : {}), ...(read ? { read } : {}), ...(settings.length ? { settings } : {}),
    for: r.for === 'owner' ? 'owner' : 'everybody', refresh: every, starts: r.starts === 'on' ? 'on' : 'off',
    ...(Array.isArray(r.family) ? { family: r.family.filter((x) => typeof x === 'string' && x) } : {}),
  };
}

/**
 * The widgets a manifest lists (`widgets`), as the desktop takes them: each id becomes `<owner>.<id>`, it is marked as
 * that owner's (so it shows only while the owner is installed) and it may run only a command of its own owner (an
 * app's: its plugins' too). What is not a widget is left out here and named by `manifestWidgetProblems`. Pure.
 */
export function shippedWidgets(owner, manifest) {
  const list = isObj(manifest) && Array.isArray(manifest.widgets) ? manifest.widgets : [];
  const family = isObj(manifest) && Array.isArray(manifest.plugins) ? manifest.plugins.filter((x) => typeof x === 'string' && x) : [];
  const out = [];
  for (const raw of list.slice(0, WIDGET_LIMITS.widgets)) {
    const w = normalizeWidget(raw);
    if (w) out.push({ ...w, id: `${owner}.${w.id}`, owner, ...(family.length ? { family } : {}) });
  }
  return out;
}

/**
 * The desktop's own widgets from the assets of the type (asset@1 documents, as a host read them): each asset's id and
 * name are the widget's, and it is the desktop's whatever its data says. What is not a desktop-widget asset, or not a
 * widget, is left out. Pure.
 */
export function widgetsFromAssets(assets) {
  const out = [];
  for (const a of Array.isArray(assets) ? assets : []) {
    if (!isObj(a) || a.$axf !== 'asset@1' || a.type !== DESKTOP_WIDGET_TYPE || widgetDataErrors(a.data).length) continue;
    const w = normalizeWidget({ ...a.data, id: undefined, name: undefined }, { id: a.id, name: a.name });
    if (w && !out.some((x) => x.id === w.id)) out.push({ ...w, owner: WIDGET_DESKTOP_OWNER });
  }
  return out;
}

/** A widget's id without its owner (`notes.today` → `today`). */
export const widgetLocalId = (w) => (w.owner !== WIDGET_DESKTOP_OWNER && w.id.startsWith(`${w.owner}.`) ? w.id.slice(w.owner.length + 1) : w.id);

/* ================================================================== the checks */

/**
 * What is wrong with the data of a desktop widget as it is written (empty = nothing): the validator's half. `at` is
 * what each message starts with. Pure.
 */
export function widgetDataErrors(raw, at = 'data') {
  if (!isObj(raw)) return [`${at} must be an object`];
  const out = [];
  const say = (m) => out.push(`${at}.${m}`);
  if (!Array.isArray(raw.sizes) || !raw.sizes.length || raw.sizes.some((s) => !WIDGET_SIZE_IDS.includes(s))) say(`sizes lists at least one of: ${WIDGET_SIZE_IDS.join(', ')}`);
  else if (new Set(raw.sizes).size !== raw.sizes.length) say('sizes names a size twice');
  if (raw.owner !== undefined && !(typeof raw.owner === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(raw.owner))) say('owner is "desktop", or the id of the app or plugin it belongs to');
  if (raw.icon !== undefined && !WIDGET_ICONS.includes(raw.icon)) say(`icon "${String(raw.icon)}" is not a glyph every icon pack has (${WIDGET_ICONS.join(', ')})`);
  if (raw.for !== undefined && !WIDGET_FOR.includes(raw.for)) say(`for is one of: ${WIDGET_FOR.join(', ')}`);
  if (raw.starts !== undefined && !WIDGET_STARTS.includes(raw.starts)) say(`starts is one of: ${WIDGET_STARTS.join(', ')}`);
  if (raw.refresh !== undefined && !(typeof raw.refresh === 'number' && Number.isFinite(raw.refresh) && (raw.refresh === 0 || (raw.refresh >= WIDGET_LIMITS.refresh[0] && raw.refresh <= WIDGET_LIMITS.refresh[1])))) say(`refresh is seconds between two reads, ${WIDGET_LIMITS.refresh[0]} to ${WIDGET_LIMITS.refresh[1]} (0 = when the desktop is drawn)`);
  if (raw.read !== undefined && !press(raw.read)) say('read names the command that answers what it shows: { command, args? }');
  if (raw.shows === undefined && raw.read === undefined) say('shows or read is needed: a widget shows something');
  if (raw.shows !== undefined) {
    const s = raw.shows;
    if (!isObj(s)) say('shows must be an object of text, number, state, rows, buttons');
    else {
      for (const k of Object.keys(s)) if (!['text', 'number', 'state', 'rows', 'buttons'].includes(k)) say(`shows.${k} is not something a widget shows (text, number, state, rows, buttons)`);
      if (s.text !== undefined && (!isWords(s.text) || s.text.length > WIDGET_LIMITS.text)) say(`shows.text is plain words, ${WIDGET_LIMITS.text} characters at most`);
      if (s.state !== undefined && !(isObj(s.state) && isWords(s.state.label) && (s.state.tone === undefined || WIDGET_TONES.includes(s.state.tone)))) say(`shows.state is { label, tone } with a word and one of: ${WIDGET_TONES.join(', ')}`);
      if (s.number !== undefined && !widgetContent({ number: s.number })) say('shows.number is { value, label? }');
      if (s.rows !== undefined && (!Array.isArray(s.rows) || s.rows.length > WIDGET_LIMITS.rows || s.rows.some((x) => !isObj(x) || !isWords(x.label) || (x.command !== undefined && !press(x))))) say(`shows.rows lists up to ${WIDGET_LIMITS.rows} rows, each { label, value?, icon?, command?, args? }`);
      if (s.buttons !== undefined && (!Array.isArray(s.buttons) || s.buttons.length > WIDGET_LIMITS.buttons || s.buttons.some((x) => !isWords(x?.label) || !press(x)))) say(`shows.buttons lists up to ${WIDGET_LIMITS.buttons} buttons, each { label, command, args? }`);
    }
  }
  if (raw.settings !== undefined) {
    if (!Array.isArray(raw.settings) || raw.settings.length > WIDGET_LIMITS.settings) say(`settings lists up to ${WIDGET_LIMITS.settings} settings`);
    else {
      const keys = new Set();
      raw.settings.forEach((s, i) => {
        if (!settingOf(s)) { say(`settings[${i}] is { key, label, type: switch | choice, default } (a choice lists two or more options: { id, label })`); return; }
        if (keys.has(s.key)) say(`settings[${i}].key "${s.key}" is there twice`);
        keys.add(s.key);
        if (s.default === undefined) say(`settings[${i}] needs a default`);
      });
    }
  }
  return out;
}

/** The asset type's validator: what is wrong with a desktop-widget asset's data (empty for any other type). */
export function desktopWidgetErrors(type, data) {
  return type === DESKTOP_WIDGET_TYPE ? widgetDataErrors(data) : [];
}

/** JSON Schema properties of the type's data (the build engine's generated schema). */
export function desktopWidgetSchemaProperties() {
  const pressSchema = { type: 'object', required: ['command'], properties: { command: { type: 'string' }, args: { type: 'object' } } };
  return {
    owner: { type: 'string', description: '"desktop", or the id of the app or plugin it belongs to' },
    icon: { enum: [...WIDGET_ICONS] },
    sizes: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: [...WIDGET_SIZE_IDS] } },
    shows: {
      type: 'object', additionalProperties: false,
      properties: {
        text: { type: 'string', maxLength: WIDGET_LIMITS.text },
        number: { type: 'object', required: ['value'], properties: { value: { type: ['number', 'string'] }, label: { type: 'string' } } },
        state: { type: 'object', required: ['label'], properties: { label: { type: 'string' }, tone: { enum: [...WIDGET_TONES] } } },
        rows: { type: 'array', maxItems: WIDGET_LIMITS.rows, items: { type: 'object', required: ['label'] } },
        buttons: { type: 'array', maxItems: WIDGET_LIMITS.buttons, items: { ...pressSchema, required: ['label', 'command'] } },
      },
    },
    read: pressSchema,
    settings: { type: 'array', maxItems: WIDGET_LIMITS.settings, items: { type: 'object', required: ['key', 'label', 'default'] } },
    for: { enum: [...WIDGET_FOR] },
    refresh: { type: 'number', minimum: 0, maximum: WIDGET_LIMITS.refresh[1] },
    starts: { enum: [...WIDGET_STARTS] },
  };
}

/**
 * What is wrong with a set of widgets (empty = nothing): the check a build fails on. `commands` are the full ids of
 * every command the widgets may name. A widget an app or plugin shipped may name only commands of its own. Pure.
 */
export function widgetFindings(widgets, o = {}) {
  const out = [];
  const has = o.commands instanceof Set ? o.commands : new Set(o.commands ?? []);
  const ids = new Set();
  (Array.isArray(widgets) ? widgets : []).forEach((w, i) => {
    const name = isObj(w) && typeof w.id === 'string' && w.id ? w.id : `#${i + 1}`;
    const add = (problem) => out.push({ widget: name, problem });
    if (!isObj(w) || !normalizeWidget({ ...w, id: isObj(w) ? widgetLocalId({ owner: w.owner ?? WIDGET_DESKTOP_OWNER, id: String(w.id ?? '') }) : '' })) { add('it is not a desktop widget: an id, a name and at least one size are needed'); return; }
    if (ids.has(name)) add('its id is there twice');
    ids.add(name);
    const shipped = w.owner && w.owner !== WIDGET_DESKTOP_OWNER;
    const mayName = (id) => !shipped || [w.owner, ...(Array.isArray(w.family) ? w.family : [])].some((own) => id.startsWith(`${own}.`));
    const named = [...(w.read ? [w.read.command] : []), ...contentCommands(w.shows)];
    for (const id of new Set(named)) {
      if (!mayName(id)) add(`it runs "${id}", which is not a command of ${w.owner}: a shipped widget runs only its owner's own`);
      else if (!has.has(id)) add(`it names the command "${id}", which does not exist`);
    }
  });
  return out;
}

/**
 * What is wrong with the widgets a manifest lists (empty = nothing, or it lists none): what an app's or a plugin's
 * manifest check says. `commands` are the full ids of the commands they may name (its own; an app's plugins'). With
 * none given, only what the widgets themselves say is checked. Pure.
 */
export function manifestWidgetProblems(owner, manifest, commands) {
  if (!isObj(manifest) || manifest.widgets === undefined) return [];
  if (!Array.isArray(manifest.widgets)) return ['widgets is a list'];
  if (manifest.widgets.length > WIDGET_LIMITS.widgets) return [`widgets lists ${WIDGET_LIMITS.widgets} at most`];
  const out = [];
  manifest.widgets.forEach((raw, i) => {
    const name = isObj(raw) && typeof raw.id === 'string' && raw.id ? `widget "${raw.id}"` : `widget ${i + 1}`;
    if (!isObj(raw) || typeof raw.id !== 'string' || !WIDGET_ID_RE.test(raw.id) || !isWords(raw.name)) { out.push(`${name}: a widget has an id (lower case letters, digits and dashes), a name and its sizes`); return; }
    if (raw.owner !== undefined) out.push(`${name}: it is ${owner}'s by being in its manifest (owner is not said)`);
    for (const e of widgetDataErrors(raw, name)) out.push(e.replace(`${name}.`, `${name}: `));
  });
  const shipped = shippedWidgets(owner, manifest);
  const named = shipped.flatMap((w) => [...(w.read ? [w.read.command] : []), ...contentCommands(w.shows)]);
  for (const f of widgetFindings(shipped, { commands: commands ?? named })) out.push(`widget "${f.widget}": ${f.problem}`);
  return out;
}

/* ================================================================== where they sit */

/** A grid as a port reports it: how many cells across and down the desktop has above the dock (at least 1 by 1). */
export function normalizeGrid(raw) {
  const r = isObj(raw) ? raw : {};
  return { cols: whole(r.cols, 1, 60), rows: whole(r.rows, 1, 60) };
}

/**
 * A saved place, or null: a cell (`{ col, row, cols, rows }`: where it was dropped, and the grid it was dropped on)
 * or a named spot (`{ anchor }`). Pure.
 */
export function normalizePlace(raw) {
  if (!isObj(raw)) return null;
  if (typeof raw.anchor === 'string') return WIDGET_ANCHORS.includes(raw.anchor) ? { anchor: raw.anchor } : null;
  if (![raw.col, raw.row, raw.cols, raw.rows].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const g = normalizeGrid(raw);
  return { col: whole(raw.col, 0, g.cols - 1), row: whole(raw.row, 0, g.rows - 1), cols: g.cols, rows: g.rows };
}

/**
 * The size a widget is drawn at on a grid: the one asked when it fits, else the biggest of its sizes that does, else
 * its smallest cut to the grid. A `snug` one (a small card) never takes the whole width of a narrow screen while it
 * has a size that does not. Answers `{ size, w, h }` in cells. Pure.
 */
export function fitSize(sizes, asked, grid, snug = false) {
  const g = normalizeGrid(grid);
  const mine = sizesOf(sizes);
  const all = mine.length ? mine : ['small'];
  // a snug one on a narrow screen: only its sizes that leave a column free, while it has one
  const slim = snug && widgetForm(g.cols) === 'narrow' ? all.filter((s) => WIDGET_SIZES[s].w < g.cols) : [];
  const list = slim.length ? slim : all;
  const fits = (s) => WIDGET_SIZES[s].w <= g.cols && WIDGET_SIZES[s].h <= g.rows;
  const want = list.includes(asked) ? asked : list[0];
  const area = (s) => WIDGET_SIZES[s].w * WIDGET_SIZES[s].h;
  const size = fits(want) ? want : [...list].filter(fits).sort((a, b) => area(b) - area(a))[0] ?? [...list].sort((a, b) => area(a) - area(b))[0];
  return { size, w: Math.min(WIDGET_SIZES[size].w, g.cols), h: Math.min(WIDGET_SIZES[size].h, g.rows) };
}

const overlaps = (a, b) => a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h;

/**
 * Where every widget sits on one screen. `items` = `[{ id, sizes, size, place?, rank?, snug? }]` in the order they were put on
 * (`rank`: the later a widget was placed by hand, the higher);
 * `grid` = the cells the desktop has above the dock; `taken` = cells something else has (the icons), which a widget
 * nobody placed keeps clear of. Rules, the same on every port:
 *   - a widget is always whole inside the grid: its size is cut down to one that fits, its cell pulled back in
 *   - a place dropped on another grid (the screen turned, the window changed size) keeps its share of the way across
 *     and down, so one at the right edge stays at the right edge
 *   - a named spot (a corner, the middle) is that spot on any grid
 *   - no two overlap: the ones a person placed keep their cells, the one placed last first; one that would land on another
 *     moves to the nearest free cells; one nobody placed takes the first free cells from the top right, downward
 *   - one with no free cells at all is still shown, at the top right (never dropped)
 * Answers `[{ id, size, col, row, w, h, placed }]` (`placed` = a person put it there). Pure.
 */
export function layoutWidgets(items, grid, taken = []) {
  const g = normalizeGrid(grid);
  const busy = (Array.isArray(taken) ? taken : []).filter(isObj).map((t) => ({ col: whole(t.col, 0, 60), row: whole(t.row, 0, 60), w: whole(t.w, 1, 60), h: whole(t.h, 1, 60) }));
  const out = [];
  const free = (box, avoidTaken) => !out.some((o) => overlaps(o, box)) && !(avoidTaken && busy.some((t) => overlaps(t, box)));
  const inside = (col, row, w, h) => ({ col: whole(col, 0, g.cols - w), row: whole(row, 0, g.rows - h), w, h });
  /** every cell a box of this size can start at, nearest to `from` first (ties: higher, then further right) */
  const near = (from, w, h) => {
    const cells = [];
    for (let row = 0; row <= g.rows - h; row++) for (let col = 0; col <= g.cols - w; col++) cells.push({ col, row, w, h });
    return cells.sort((a, b) => (Math.abs(a.col - from.col) + Math.abs(a.row - from.row)) - (Math.abs(b.col - from.col) + Math.abs(b.row - from.row)) || a.row - b.row || b.col - a.col);
  };
  const list = (Array.isArray(items) ? items : []).filter((it) => isObj(it) && typeof it.id === 'string');
  // the ones a person placed first, so one nobody placed never takes their cells
  // (of those, the one placed last keeps its cells: what was just dropped or sent to a corner is where it was put)
  const rank = (it) => (typeof it.rank === 'number' && Number.isFinite(it.rank) ? it.rank : 0);
  const order = [...list.filter((it) => normalizePlace(it.place)).map((it, i) => ({ it, i })).sort((a, b) => rank(b.it) - rank(a.it) || a.i - b.i).map((x) => x.it), ...list.filter((it) => !normalizePlace(it.place))];
  for (const it of order) {
    const { size, w, h } = fitSize(it.sizes, it.size, g, it.snug === true);
    const p = normalizePlace(it.place);
    let want;
    if (p && p.anchor) {
      const right = p.anchor.endsWith('right'); const bottom = p.anchor.startsWith('bottom');
      want = p.anchor === 'center' ? inside((g.cols - w) / 2, (g.rows - h) / 2, w, h) : inside(right ? g.cols - w : 0, bottom ? g.rows - h : 0, w, h);
    } else if (p) {
      // its share of the way across and down the grid it was dropped on
      const across = p.cols - w > 0 ? Math.min(1, p.col / (p.cols - w)) : 0;
      const down = p.rows - h > 0 ? Math.min(1, p.row / (p.rows - h)) : 0;
      want = p.cols === g.cols && p.rows === g.rows ? inside(p.col, p.row, w, h) : inside(across * (g.cols - w), down * (g.rows - h), w, h);
    } else want = inside(g.cols - w, 0, w, h);
    const box = (p && free(want, false) ? want : null)
      ?? near(want, w, h).find((c) => free(c, !p))
      ?? near(want, w, h).find((c) => free(c, false))
      ?? want;
    out.push({ id: it.id, size, ...box, placed: Boolean(p) });
  }
  // as they were given, so a port draws them in one order
  return list.map((it) => out.find((o) => o.id === it.id));
}

/** The cell a drop lands on: the widget's top left corner, pulled inside the grid. Pure. */
export function dropCell(col, row, w, h, grid) {
  const g = normalizeGrid(grid);
  return { col: whole(col, 0, Math.max(0, g.cols - w)), row: whole(row, 0, Math.max(0, g.rows - h)), cols: g.cols, rows: g.rows };
}
