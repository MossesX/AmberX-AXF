/**
 * settings-iface@1 — every asset type and every plugin has its own settings interface (Brett, Nov 18 2026, build
 * settings-iface-default-all: "a locked default for EVERY asset and plugin").
 *
 * A settings interface is a `settings` asset (core/engines/settingsui.ts). Each one says who it is built for in the
 * required field `data.builtFor`, one owner:
 *   app             the Settings page itself (standard, side-tabs, console, …)
 *   asset:<type>    one asset type's settings (Settings → Assets, the type's card)
 *   plugin:<name>   one plugin's settings (Settings → Plugins → <plugin>); name = the last dotted segment of its library id
 *   chrome:<type>   a chrome kind's settings dialog (chrome-settings@1, data.for; chrome-settings-rules.mjs)
 *
 * Every asset type and plugin owner gets a default named `default-<name>` (a plugin whose name is also an asset type
 * gets `default-<name>-plugin`, so the two never share an id). The default is what the owner's settings use until the
 * person ticks "Use another settings interface" and picks one built for that same owner. Unticking clears the pick
 * and the owner is back on its default. No interface is shared between owners for now: the picker lists only assets
 * whose builtFor equals the owner.
 *
 * The pick lives in the setting `axf.settings.iface.<kind>.<name>` (the owner with ':' → '.'), absent = default.
 * Actions (console-visible: REST /api/console-control, MCP console tools, CLI `axf console`, voice):
 *   settings.iface:<kind>:<name>:<settings id|default>   pick (default = untick, back to the locked default)
 *   settings.iface.choose:<kind>:<name>                   open the picker dialog
 *
 * What every app must have (Brett, Dec 24 2026: "an app can be nothing but its settings interface"): the settings
 * interface is the only thing asked of every app (APP_MUST_HAVE). A landing screen, a loading screen, an app menu and
 * a navigation menu are the app's choice (APP_MAY_HAVE): each is checked only when the app has one, and then it has
 * to be real (appDefaultsMissing here for the landing screen; app-menus-rules.mjs auditAppMenus for the menus).
 *
 * Pure: no DOM, no runtime. The reference engine; the Kotlin twin is deferred (framework/spec/PORTING.md).
 * Golden outputs: framework/spec/fixtures/settings-iface.json (node framework/spec/check-settings-iface.mjs --write).
 */

export const SETTINGS_IFACE_CONTRACT = 'settings-iface@1';
export const SETTINGS_IFACE_KINDS = ['app', 'asset', 'plugin', 'chrome'];
export const SETTINGS_IFACE_FIELD = 'builtFor';
export const SETTINGS_IFACE_DEFAULT_PREFIX = 'default-';
export const SETTINGS_IFACE_PLUGIN_SUFFIX = '-plugin';
export const SETTINGS_IFACE_KEY_PREFIX = 'axf.settings.iface.';
/** The data every generated default carries besides builtFor: the layout fields settings@1 requires. */
export const SETTINGS_IFACE_DEFAULT_DATA = { layout: 'tabs-top', header: 'compact', search: false, descriptions: true, hide: [], levelOf: {} };

const NAME = /^[a-z0-9][a-z0-9-]{0,38}$/;
const ID_MAX = 48;
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `{ kind, name }` of a builtFor value, or null when it is not one. `app` has an empty name. */
export function parseBuiltFor(v) {
  if (v === 'app') return { kind: 'app', name: '' };
  if (typeof v !== 'string') return null;
  const i = v.indexOf(':');
  if (i < 0) return null;
  const kind = v.slice(0, i);
  const name = v.slice(i + 1);
  if (!SETTINGS_IFACE_KINDS.includes(kind) || kind === 'app' || !NAME.test(name)) return null;
  return { kind, name };
}

/** The owner string for a kind and a name (`plugin:sample-notes`); `app` for the Settings page. */
export function ifaceOwner(kind, name = '') {
  if (kind === 'app') return 'app';
  const owner = `${kind}:${name}`;
  return parseBuiltFor(owner) ? owner : null;
}

/** Errors of a builtFor value (asset-types.json: data.builtFor is required for settings). */
export function builtForErrors(v) {
  if (v === undefined) return ['data.builtFor is required for settings (app | asset:<type> | plugin:<name> | chrome:<type>)'];
  return parseBuiltFor(v) ? [] : [`data.builtFor must be app, asset:<type>, plugin:<name> or chrome:<type> (not ${JSON.stringify(v)})`];
}

/** A plugin's owner name from its library id: the last dotted segment, lower-case, a-z0-9 and dashes. */
export function pluginIfaceName(moduleId) {
  const last = String(moduleId ?? '').split('.').filter(Boolean).pop() ?? '';
  const slug = last.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 39);
  return NAME.test(slug) ? slug : '';
}

/**
 * The default settings interface id of an owner: `default-<name>` (plugins named like an asset type:
 * `default-<name>-plugin`), the chrome kind's shared default `chrome-<type>`, `standard` for the Settings page.
 */
export function ifaceDefaultId(owner, assetTypes = []) {
  const o = parseBuiltFor(owner);
  if (!o) return null;
  if (o.kind === 'app') return 'standard';
  if (o.kind === 'chrome') return `chrome-${o.name}`;
  const clash = o.kind === 'plugin' && Array.isArray(assetTypes) && assetTypes.includes(o.name);
  const id = `${SETTINGS_IFACE_DEFAULT_PREFIX}${o.name}${clash ? SETTINGS_IFACE_PLUGIN_SUFFIX : ''}`;
  return id.length <= ID_MAX ? id : id.slice(0, ID_MAX).replace(/-+$/, '');
}

/** The setting that holds an owner's pick (absent = its default). */
export function ifaceKey(owner) {
  return parseBuiltFor(owner) ? `${SETTINGS_IFACE_KEY_PREFIX}${owner.replace(':', '.')}` : null;
}

/** The owner a saved key belongs to, or null. */
export function ownerOfIfaceKey(key) {
  if (typeof key !== 'string' || !key.startsWith(SETTINGS_IFACE_KEY_PREFIX)) return null;
  const rest = key.slice(SETTINGS_IFACE_KEY_PREFIX.length);
  if (rest === 'app') return 'app';
  const i = rest.indexOf('.');
  if (i < 0) return null;
  const owner = `${rest.slice(0, i)}:${rest.slice(i + 1)}`;
  return parseBuiltFor(owner) ? owner : null;
}

/**
 * Who an asset is built for: its data.builtFor when valid; otherwise (an asset saved before builtFor existed) the chrome
 * kind its data.for names, a chrome default id, a `default-<name>` id read as an asset type when it is one, else the
 * Settings page. Never throws.
 */
export function builtForOf(asset, assetTypes = []) {
  const d = isObj(asset?.data) ? asset.data : {};
  if (parseBuiltFor(d.builtFor)) return d.builtFor;
  if (typeof d.for === 'string' && NAME.test(d.for)) return `chrome:${d.for}`;
  const id = typeof asset?.id === 'string' ? asset.id : '';
  if (id.startsWith(SETTINGS_IFACE_DEFAULT_PREFIX)) {
    const name = id.slice(SETTINGS_IFACE_DEFAULT_PREFIX.length);
    if (name.endsWith(SETTINGS_IFACE_PLUGIN_SUFFIX)) return `plugin:${name.slice(0, -SETTINGS_IFACE_PLUGIN_SUFFIX.length)}`;
    if (Array.isArray(assetTypes) && assetTypes.includes(name)) return `asset:${name}`;
    if (NAME.test(name)) return `plugin:${name}`;
  }
  return 'app';
}

/** The full asset@1 default for an owner (what install-time files and the runtime fallback both use). */
export function ifaceDefaultAsset(owner, { label = '', assetTypes = [] } = {}) {
  const o = parseBuiltFor(owner);
  if (!o || o.kind === 'app' || o.kind === 'chrome') return null;
  const what = label || o.name;
  return {
    $axf: 'asset@1',
    type: 'settings',
    id: ifaceDefaultId(owner, assetTypes),
    name: `${what} settings (default)`,
    version: '1.0.0',
    description: `The default settings interface for the ${what} ${o.kind === 'asset' ? 'asset type' : 'plugin'}: locked until another interface built for it is picked (${SETTINGS_IFACE_CONTRACT}).`,
    author: 'AmberX AXF',
    tags: ['default', SETTINGS_IFACE_CONTRACT, o.kind],
    data: { ...SETTINGS_IFACE_DEFAULT_DATA, hide: [], levelOf: {}, builtFor: owner },
  };
}

/**
 * The picker's list for an owner: the default first, then every other settings asset built for exactly this owner
 * (no sharing between owners), sorted by name. `[{ id, name, description, isDefault }]`.
 */
export function ifaceChoices(owner, assets, assetTypes = []) {
  const d = ifaceDefaultId(owner, assetTypes);
  const mine = (Array.isArray(assets) ? assets : []).filter((a) => a && typeof a.id === 'string' && builtForOf(a, assetTypes) === owner);
  const row = (a) => ({ id: a.id, name: typeof a.name === 'string' && a.name ? a.name : a.id, description: typeof a.description === 'string' ? a.description : '', isDefault: a.id === d });
  return [...mine.filter((a) => a.id === d).map(row), ...mine.filter((a) => a.id !== d).map(row).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))];
}

/**
 * What an owner's settings use now: `{ id, defaultId, locked, source }`. locked = on the default (the checkbox is
 * unticked). A saved pick that is gone or built for another owner falls back to the default, so settings always open.
 */
export function ifacePick(saved, owner, assets, assetTypes = []) {
  const defaultId = ifaceDefaultId(owner, assetTypes);
  const ids = ifaceChoices(owner, assets, assetTypes).map((c) => c.id);
  if (typeof saved === 'string' && saved && saved !== defaultId && ids.includes(saved)) return { id: saved, defaultId, locked: false, source: 'pick' };
  return { id: defaultId, defaultId, locked: true, source: 'default' };
}

/**
 * The change `settings.iface:<kind>:<name>:<which>` makes: `{ value }` (null = clear the key, back to the default) or
 * `{ error }`. which = `default` (or empty / `off` / `untick`) unticks; anything else must be built for the owner.
 */
export function ifaceSet(owner, which, assets, assetTypes = []) {
  if (!parseBuiltFor(owner)) return { error: `No settings owner "${owner}".` };
  const w = typeof which === 'string' ? which.trim() : '';
  const defaultId = ifaceDefaultId(owner, assetTypes);
  if (!w || w === 'default' || w === 'off' || w === 'untick' || w === defaultId) return { value: null };
  if (!ifaceChoices(owner, assets, assetTypes).some((c) => c.id === w)) return { error: `"${w}" is not a settings interface built for ${owner}.` };
  return { value: w };
}

/** Parse the action args `[kind, name, which]` (app: `[app, which]`) into `{ owner, which }`, or null. */
export function parseIfaceArgs(args) {
  const a = Array.isArray(args) ? args.map((x) => String(x ?? '')) : [];
  if (a[0] === 'app') return { owner: 'app', which: a.slice(1).join(':') };
  const owner = ifaceOwner(a[0], a[1]);
  return owner ? { owner, which: a.slice(2).join(':') } : null;
}

/**
 * The settings interface an owner's tab renders through, layered over the app's (plain data in, plain data out;
 * normalizeSettingsUi after): the page keeps its layout, header, search and levels; the owner's interface adds what
 * it hides, sets levels of its own ids and can turn descriptions off.
 */
export function layerIface(appData, ownData) {
  const app = isObj(appData) ? appData : {};
  const own = isObj(ownData) ? ownData : {};
  const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const obj = (v) => (isObj(v) ? v : {});
  return {
    ...app,
    descriptions: app.descriptions !== false && own.descriptions !== false,
    hide: [...new Set([...arr(app.hide), ...arr(own.hide)])],
    levelOf: { ...obj(app.levelOf), ...obj(own.levelOf) },
  };
}

/** Every owner with its own pick in the saved settings: `[{ owner, interface }]`, sorted (the readable state). */
export function ifacePickList(saved) {
  if (!isObj(saved)) return [];
  const out = [];
  for (const [k, v] of Object.entries(saved)) {
    const owner = ownerOfIfaceKey(k);
    if (owner && typeof v === 'string' && v) out.push({ owner, interface: v });
  }
  return out.sort((a, b) => a.owner.localeCompare(b.owner));
}

/** The one thing every app must have: its settings interface (lib-settings, with the level toolbar). */
export const APP_MUST_HAVE = Object.freeze(['settings']);
/** What an app has only when it needs it; checked only when it is there. */
export const APP_MAY_HAVE = Object.freeze(['landing', 'loading', 'appMenu', 'nav']);

/** Whether an app has a landing screen: its manifest names a start view. */
export function appHasLanding(manifest) {
  return typeof manifest?.startView === 'string' && manifest.startView.trim() !== '';
}

/**
 * The gaps of an app that count, from every gap found (`[{ need, message }]`, the build engine's appDefaultsReport):
 * a missing settings interface always counts; a landing gap counts only when the app has a landing screen (its start
 * view is then not a view the app registers: a dead start page); anything else an app may leave out never counts.
 * So an app that is only a settings interface has no gaps, and an app with no settings interface always has one.
 */
export function appDefaultsMissing(missing, manifest) {
  const list = (Array.isArray(missing) ? missing : []).filter((x) => isObj(x) && typeof x.need === 'string');
  return list.filter((x) => APP_MUST_HAVE.includes(x.need) || (x.need === 'landing' && appHasLanding(manifest)));
}

/* ================================================================== the long page (settings-long-page@1)
 *
 * One more layout of a settings interface, and the only one with a behaviour of its own (Brett, Dec 31 2026): one long
 * page, a search bar on top, every section a collapsible container.
 *
 *   the title of a section   opens that section as a tab of the same settings window, expanded and in focus
 *   its arrow                only opens or closes the section where it is, in place
 *   a hook                   a setting another section owns shows as a link, never as a control: it opens the owning
 *                            section's tab with that setting in focus (a setting is edited in one place only)
 *   the tab header           names the tabs the open one is linked to (the sections it has hooks into, and the
 *                            sections that hook into it)
 *
 * There is no level bar and no "Where it opens": every setting always shows, and the tabs are in the window.
 *
 * The behaviour is here, as data in and data out; the look is apart. A style (LONG_PAGE_STYLES) only says how the same
 * page is drawn (pills: the tabs are pills on top, the sub tabs of a section one bar inside it), so more styles are
 * added to that list and to what draws them, and nothing here changes.
 *
 * On a settings asset it is `data.page = { layout: "long-page", style }`. The asset type's own `data.layout` knows
 * tabs-top, tabs-side and list (asset-types.json); a long page keeps `data.layout: "list"` there, which is what a page
 * that does not know the long page draws. ifacePageErrors refuses every other page layout and every unknown style.
 */

export const LONG_PAGE_CONTRACT = 'settings-long-page@1';
export const SETTINGS_LONG_PAGE = 'long-page';
/** What the settings asset type itself knows (asset-types.json enums.layout). */
export const SETTINGS_BASE_LAYOUTS = Object.freeze(['tabs-top', 'tabs-side', 'list']);
/** Every layout a settings interface may have: the three of the asset type and the long page. Any other is refused. */
export const SETTINGS_IFACE_LAYOUTS = Object.freeze([...SETTINGS_BASE_LAYOUTS, SETTINGS_LONG_PAGE]);
/** The field of a settings asset that makes it a long page. */
export const SETTINGS_PAGE_FIELD = 'page';
/** What `data.layout` says on a long page: the layout an older page draws it with. */
export const LONG_PAGE_FALLBACK = 'list';
/** The looks of the long page (one behaviour, several looks). A new look is added here and where it is drawn. */
export const LONG_PAGE_STYLES = Object.freeze(['pills']);
export const LONG_PAGE_DEFAULT_STYLE = 'pills';
/** The tab that is the long page itself (every section, with the search bar). */
export const LONG_PAGE_ALL = '';
export const LONG_PAGE_TEXT = Object.freeze({
  all: 'All settings',
  search: 'Search every setting',
  none: 'No setting matches',
  empty: 'Nothing to set here.',
  linked: 'Linked',
  hook: 'Set in',
});

/**
 * The settings interfaces the settings library offers (framework/libs/settings/library.json lists the same ones; the
 * check holds the two and the asset files together). Each is a settings asset in framework/assets/settings with a
 * layout and a look. An app names one by its id (or an older name of it, `aliases`); a new one is added here, in the
 * library's list and as its asset, and nothing else changes.
 */
export const SETTINGS_INTERFACES = Object.freeze([
  Object.freeze({ id: 'replay', label: 'Replay', asset: 'settings/replay', layout: SETTINGS_LONG_PAGE, style: 'pills', aliases: Object.freeze(['agent-x']) }),
]);

/** The interface with this id or older name, or null. */
export function settingsInterface(id) {
  if (typeof id !== 'string' || !id) return null;
  return SETTINGS_INTERFACES.find((i) => i.id === id) ?? SETTINGS_INTERFACES.find((i) => i.aliases.includes(id)) ?? null;
}

const LP_ID = /^[a-z0-9][a-z0-9._:-]{0,119}$/i;
const lpId = (v) => (typeof v === 'string' && LP_ID.test(v) ? v : '');
const lpText = (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : '');

/** The long page of a settings asset's data: `{ layout, style }`, or null when it is not one (or not a sound one). */
export function ifacePageOf(data) {
  const p = isObj(data) && isObj(data[SETTINGS_PAGE_FIELD]) ? data[SETTINGS_PAGE_FIELD] : null;
  if (!p || p.layout !== SETTINGS_LONG_PAGE) return null;
  if (p.style !== undefined && !LONG_PAGE_STYLES.includes(p.style)) return null;
  return { layout: SETTINGS_LONG_PAGE, style: p.style ?? LONG_PAGE_DEFAULT_STYLE };
}

/** The layout a settings interface is drawn with: the long page when its data names one, else its `layout`; null = none known. */
export function ifaceLayoutOf(data) {
  if (ifacePageOf(data)) return SETTINGS_LONG_PAGE;
  const l = isObj(data) ? data.layout : undefined;
  return SETTINGS_BASE_LAYOUTS.includes(l) ? l : null;
}

/**
 * Errors of a settings asset's layout: a `data.layout` that is none of the three, a `data.page` that is not the long
 * page or names a look nobody draws, and a long page that keeps a level bar, turns its search off or does not say
 * what an older page draws. No `data.page` and one of the three layouts = no errors.
 */
export function ifacePageErrors(data) {
  const d = isObj(data) ? data : {};
  const errors = [];
  if ('layout' in d && !SETTINGS_BASE_LAYOUTS.includes(d.layout)) {
    errors.push(d.layout === SETTINGS_LONG_PAGE
      ? `data.layout stays ${LONG_PAGE_FALLBACK} on a long page (what an older page draws); the long page is data.${SETTINGS_PAGE_FIELD}.layout`
      : `data.layout must be one of: ${SETTINGS_BASE_LAYOUTS.join(', ')} (not ${JSON.stringify(d.layout)})`);
  }
  if (!(SETTINGS_PAGE_FIELD in d)) return errors;
  const p = d[SETTINGS_PAGE_FIELD];
  if (!isObj(p)) return [...errors, `data.${SETTINGS_PAGE_FIELD} must be an object: { layout: "${SETTINGS_LONG_PAGE}", style }`];
  if (p.layout !== SETTINGS_LONG_PAGE) errors.push(`data.${SETTINGS_PAGE_FIELD}.layout must be ${SETTINGS_LONG_PAGE} (not ${JSON.stringify(p.layout)}); the other layouts are data.layout: ${SETTINGS_BASE_LAYOUTS.join(', ')}`);
  if (p.style !== undefined && !LONG_PAGE_STYLES.includes(p.style)) errors.push(`data.${SETTINGS_PAGE_FIELD}.style must be one of: ${LONG_PAGE_STYLES.join(', ')} (not ${JSON.stringify(p.style)})`);
  for (const k of Object.keys(p)) if (!['layout', 'style', 'hooks'].includes(k)) errors.push(`data.${SETTINGS_PAGE_FIELD}.${k} is not a field of a long page (layout, style, hooks)`);
  if ('hooks' in p && !(isObj(p.hooks) && Object.entries(p.hooks).every(([k, v]) => lpId(k) && Array.isArray(v) && v.every((x) => lpId(x))))) errors.push(`data.${SETTINGS_PAGE_FIELD}.hooks must be { <section id>: [setting keys] }`);
  if (p.layout === SETTINGS_LONG_PAGE) {
    if (d.layout !== LONG_PAGE_FALLBACK) errors.push(`data.layout must be ${LONG_PAGE_FALLBACK} on a long page (what a page that does not know the long page draws)`);
    if (d.search !== true) errors.push('data.search must be true on a long page: the search bar is always on top');
    if (d.levels === true) errors.push('data.levels must not be on: a long page has no level bar, every setting always shows');
  }
  return errors;
}

/**
 * The sections of a long page as the behaviour reads them (`LongPageIndex`), from what an app supplies:
 *   [{ id, label, icon?, description?, collapsed?, settings: [key | { key, label?, description?, text? }],
 *      hooks?: [keys of settings other sections own], subs?: [{ id, label, settings: […] }] }]
 * A setting is owned by the first section that lists it among its `settings` (or its sub tabs'); where another
 * section lists the same key, or names it in `hooks`, it is a hook there. A hook to a setting nobody owns is dropped.
 * `extraHooks` ({ section id: [keys] }) adds hooks from outside the app (the settings asset's `page.hooks`).
 */
export function longPageIndex(sections, extraHooks = null) {
  const list = [];
  const owner = {};
  const subOf = {};
  const labelOf = {};
  const wordsOf = {};
  const seen = new Set();
  const entry = (raw) => {
    const key = lpId(typeof raw === 'string' ? raw : isObj(raw) ? raw.key : '');
    if (!key) return null;
    const o = isObj(raw) ? raw : {};
    return { key, label: lpText(o.label) || key, description: lpText(o.description), text: lpText(o.text) };
  };
  for (const raw of Array.isArray(sections) ? sections : []) {
    if (!isObj(raw)) continue;
    const id = lpId(raw.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const s = { id, label: lpText(raw.label) || id, icon: lpId(raw.icon), description: lpText(raw.description), collapsed: raw.collapsed === true, rows: [], subs: [], wants: [] };
    const take = (items, sub) => {
      for (const it of Array.isArray(items) ? items : []) {
        const e = entry(it);
        if (!e || s.rows.some((r) => r.key === e.key)) continue;
        if (owner[e.key] === undefined) { owner[e.key] = id; subOf[e.key] = sub; labelOf[e.key] = e.label; wordsOf[e.key] = { description: e.description, text: e.text }; s.rows.push({ kind: 'setting', sub, ...e }); }
        else if (owner[e.key] !== id) s.rows.push({ kind: 'hook', sub, ...e });
      }
    };
    take(raw.settings, '');
    const subIds = new Set();
    for (const sb of Array.isArray(raw.subs) ? raw.subs : []) {
      const sid = isObj(sb) ? lpId(sb.id) : '';
      if (!sid || subIds.has(sid)) continue;
      subIds.add(sid);
      s.subs.push({ id: sid, label: lpText(sb.label) || sid, icon: lpId(sb.icon) });
      take(sb.settings, sid);
    }
    s.wants = [...(Array.isArray(raw.hooks) ? raw.hooks : []), ...(isObj(extraHooks) && Array.isArray(extraHooks[id]) ? extraHooks[id] : [])].map(lpId).filter(Boolean);
    list.push(s);
  }
  // hooks named by key: resolved once every owner is known (a section may hook into one that comes after it)
  for (const s of list) {
    for (const key of s.wants) {
      if (owner[key] === undefined || owner[key] === s.id || s.rows.some((r) => r.key === key)) continue;
      s.rows.push({ kind: 'hook', sub: '', key, label: labelOf[key], description: '', text: '' });
    }
    delete s.wants;
  }
  const byId = Object.fromEntries(list.map((s) => [s.id, s]));
  const links = Object.fromEntries(list.map((s) => [s.id, []]));
  for (const s of list) {
    for (const r of s.rows) {
      if (r.kind !== 'hook') continue;
      r.owner = owner[r.key];
      r.ownerLabel = byId[r.owner].label;
      r.ownerSub = subOf[r.key];
      r.label = r.label === r.key ? labelOf[r.key] : r.label;
      // a hook is found by the words of the setting it leads to
      r.description = r.description || wordsOf[r.key].description;
      r.text = r.text || wordsOf[r.key].text;
      if (!links[s.id].includes(r.owner)) links[s.id].push(r.owner);
      if (!links[r.owner].includes(s.id)) links[r.owner].push(s.id);
    }
  }
  const order = list.map((s) => s.id);
  for (const id of order) links[id].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { contract: LONG_PAGE_CONTRACT, sections: list, owner, subOf, links };
}

const lpSection = (index, id) => (index && Array.isArray(index.sections) ? index.sections.find((s) => s.id === id) : undefined);

/** A long page as it opens: the page itself on top, no tab, every section open unless the app folded it. */
export function longPageStart(index) {
  return {
    query: '',
    open: Object.fromEntries((index?.sections ?? []).map((s) => [s.id, !s.collapsed])),
    tabs: [],
    active: LONG_PAGE_ALL,
    sub: {},
    focus: null,
    seq: 0,
  };
}

/** Any saved or handed-in state made sound for these sections (a section that is gone takes its tab with it). */
export function longPageState(index, raw) {
  const start = longPageStart(index);
  if (!isObj(raw)) return start;
  const has = (id) => !!lpSection(index, id);
  const tabs = [...new Set((Array.isArray(raw.tabs) ? raw.tabs : []).filter((t) => typeof t === 'string' && has(t)))];
  const sub = {};
  for (const [k, v] of Object.entries(isObj(raw.sub) ? raw.sub : {})) if (lpSection(index, k)?.subs.some((s) => s.id === v)) sub[k] = v;
  const f = isObj(raw.focus) && has(raw.focus.section) ? { section: raw.focus.section, key: typeof raw.focus.key === 'string' ? raw.focus.key : '', n: Number.isFinite(raw.focus.n) ? raw.focus.n : 1 } : null;
  return {
    query: typeof raw.query === 'string' ? raw.query.slice(0, 200) : '',
    open: { ...start.open, ...Object.fromEntries(Object.entries(isObj(raw.open) ? raw.open : {}).filter(([k, v]) => has(k) && typeof v === 'boolean')) },
    tabs,
    active: typeof raw.active === 'string' && tabs.includes(raw.active) ? raw.active : LONG_PAGE_ALL,
    sub,
    focus: f,
    // how many times the focus was moved: a press on a title that is already on top moves it again
    seq: Math.max(Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0, f ? f.n : 0),
  };
}

/** The arrow: the section opens or closes where it is. Nothing else moves: no tab opens, the tab on top stays. */
export function longPageToggle(index, state, sectionId) {
  const s = longPageState(index, state);
  if (!lpSection(index, sectionId)) return s;
  return { ...s, open: { ...s.open, [sectionId]: !s.open[sectionId] } };
}

/**
 * The title: the section opens as a tab of the same settings window (once: a second click goes to the tab that is
 * there), expanded and in focus. With `key` the focus is on that setting; the sub tab that holds it is shown.
 */
export function longPageOpenTab(index, state, sectionId, key = '') {
  const s = longPageState(index, state);
  const sec = lpSection(index, sectionId);
  if (!sec) return s;
  const row = key ? sec.rows.find((r) => r.key === key && r.kind === 'setting') : undefined;
  return {
    ...s,
    tabs: s.tabs.includes(sectionId) ? s.tabs : [...s.tabs, sectionId],
    active: sectionId,
    open: { ...s.open, [sectionId]: true },
    sub: row && row.sub ? { ...s.sub, [sectionId]: row.sub } : s.sub,
    focus: { section: sectionId, key: row ? row.key : '', n: s.seq + 1 },
    seq: s.seq + 1,
  };
}

/** A hook is pressed: the tab of the section that owns the setting, with that setting in focus. Unknown key = no change. */
export function longPageHook(index, state, key) {
  const owner = index?.owner?.[key];
  return owner === undefined ? longPageState(index, state) : longPageOpenTab(index, state, owner, key);
}

/** Go to a tab that is open, or back to the long page (LONG_PAGE_ALL). */
export function longPageSelect(index, state, tabId) {
  const s = longPageState(index, state);
  if (tabId !== LONG_PAGE_ALL && !s.tabs.includes(tabId)) return s;
  if (tabId === LONG_PAGE_ALL) return { ...s, active: tabId, focus: null };
  return { ...s, active: tabId, focus: { section: tabId, key: '', n: s.seq + 1 }, seq: s.seq + 1 };
}

/** Close a tab: the one beside it comes on top, or the long page. The section stays on the page as it was. */
export function longPageCloseTab(index, state, tabId) {
  const s = longPageState(index, state);
  const i = s.tabs.indexOf(tabId);
  if (i < 0) return s;
  const tabs = s.tabs.filter((t) => t !== tabId);
  const active = s.active === tabId ? (tabs[i] ?? tabs[i - 1] ?? LONG_PAGE_ALL) : s.active;
  return { ...s, tabs, active, focus: s.focus?.section === tabId ? null : s.focus };
}

/** What is typed in the search bar. Searching is over the whole page, so the long page comes on top. */
export function longPageSearch(index, state, query) {
  const s = longPageState(index, state);
  const q = typeof query === 'string' ? query.slice(0, 200) : '';
  return { ...s, query: q, active: q.trim() ? LONG_PAGE_ALL : s.active };
}

/** Pick a sub tab of a section (one bar inside the section). */
export function longPageSub(index, state, sectionId, subId) {
  const s = longPageState(index, state);
  if (!lpSection(index, sectionId)?.subs.some((x) => x.id === subId)) return s;
  return { ...s, sub: { ...s.sub, [sectionId]: subId } };
}

/** Whether a row matches what is searched: every word is somewhere in its label, key, description or text. */
export function longPageMatches(row, query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [row?.label, row?.key, row?.description, row?.text, row?.ownerLabel].filter((x) => typeof x === 'string').join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * What a port draws, whatever the look:
 *   search    { query, searching, matches }
 *   tabs      the long page first ("All settings"), then every open section tab; `linked` marks a tab the one on top
 *             is linked to
 *   header    the tab on top when it is a section: its label and the tabs it is linked to (`open` = already a tab)
 *   sections  on the long page every section (while searching: only those with a match, opened, with the rows that
 *             match); on a section's tab that one section, expanded. Each row is a setting (edited here) or a hook
 *             (a link to the section that owns it, never a control).
 *   focus     where the keyboard goes: a section, and a setting in it when one was asked for
 */
export function longPageView(index, state) {
  const s = longPageState(index, state);
  const all = index?.sections ?? [];
  const searching = s.active === LONG_PAGE_ALL && s.query.trim() !== '';
  const onTab = s.active !== LONG_PAGE_ALL;
  const linkedOf = (id) => (index?.links?.[id] ?? []).map((l) => ({ id: l, label: lpSection(index, l).label, open: s.tabs.includes(l) }));
  const topLinks = onTab ? (index?.links?.[s.active] ?? []) : [];
  let matches = 0;
  const sections = [];
  for (const sec of all) {
    if (onTab && sec.id !== s.active) continue;
    const sub = sec.subs.length ? (sec.subs.some((x) => x.id === s.sub[sec.id]) ? s.sub[sec.id] : sec.subs[0].id) : '';
    // while searching the sub tabs do not hide a match; otherwise a row of a sub tab shows only on its sub tab
    const rows = sec.rows.filter((r) => (searching ? longPageMatches(r, s.query) : !r.sub || r.sub === sub)).map((r) => ({ ...r }));
    if (searching && !rows.length && !longPageMatches({ label: sec.label, key: sec.id, description: sec.description }, s.query)) continue;
    matches += rows.length;
    sections.push({
      id: sec.id, label: sec.label, icon: sec.icon, description: sec.description,
      open: onTab || searching ? true : s.open[sec.id] !== false,
      collapsible: !onTab,
      tab: s.tabs.includes(sec.id),
      subs: searching ? [] : sec.subs.map((x) => ({ ...x, active: x.id === sub })),
      sub: searching ? '' : sub,
      rows,
      empty: rows.length === 0,
      linked: linkedOf(sec.id),
    });
  }
  const top = onTab ? lpSection(index, s.active) : undefined;
  return {
    contract: LONG_PAGE_CONTRACT,
    search: { query: s.query, searching, matches },
    tabs: [
      { id: LONG_PAGE_ALL, label: LONG_PAGE_TEXT.all, icon: '', active: !onTab, page: true, linked: false },
      ...s.tabs.map((id) => { const sec = lpSection(index, id); return { id, label: sec.label, icon: sec.icon, active: s.active === id, page: false, linked: topLinks.includes(id) }; }),
    ],
    header: top ? { id: top.id, label: top.label, icon: top.icon, description: top.description, linked: linkedOf(top.id) } : null,
    sections,
    focus: s.focus && (onTab ? s.focus.section === s.active : true) ? { ...s.focus } : null,
  };
}
