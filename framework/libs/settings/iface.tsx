/**
 * Settings interface of one plugin or asset type (settings-iface@1, core/engines/settings-iface-rules.mjs; build
 * settings-iface-default-all, Nov 18 2026).
 *
 * Every plugin's settings tab and every asset type's card in Settings starts with one row: the name of the settings
 * interface it uses, greyed out and locked on its default (`default-<name>`), and a checkbox "Use another settings
 * interface". Ticking unlocks it; clicking the name (or Choose…) opens a dialog listing only the settings interfaces
 * built for that plugin or asset type (data.builtFor). Unticking goes back to the default.
 *
 * Actions (console-visible: REST, MCP, CLI, voice):
 *   settings.iface:<asset|plugin>:<name>:<settings id|default>   pick one (default = untick)
 *   settings.iface.choose:<asset|plugin>:<name>                   open the dialog
 *
 * The long page (settings-long-page@1, same rules file; Brett, Dec 31 2026) is drawn here too, for every interface
 * the settings library offers with that layout (library.json `interfaces`; Replay is the first). What it does is the
 * rules' (`longPageView` and its moves): one long page, a search bar on top, every section a collapsible container;
 * the title of a section opens it as a tab of the same settings window, expanded and in focus; its arrow only opens
 * or closes it in place; a setting another section owns is a hook that opens the owning section's tab with that
 * setting in focus; the tab header names the linked tabs. `LongPageSettings` only draws that, and how it looks is
 * one entry of `LONG_PAGE_LOOKS` per style (pills: the tabs are pills on top, a section's sub tabs one bar inside
 * it), so a new look is one more entry and no new behaviour. No level bar and no "Where it opens".
 *
 * Its actions (the same moves, for voice, REST, MCP and the CLI):
 *   settings.page.open:<section>[:<setting key>]   the section as a tab, expanded and in focus (on that setting)
 *   settings.page.toggle:<section>                 open or close the section in place
 *   settings.page.hook:<setting key>               the tab of the section that owns the setting, on that setting
 *   settings.page.show[:<section>]                 go to an open tab; with nothing, back to the long page
 *   settings.page.close:<section>                  close the section's tab
 *   settings.page.sub:<section>:<sub tab>          pick a sub tab of a section
 *   settings.page.search:<words>                   search every setting
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ASSET_TYPES, assetTypeSpecs, builtForOf, ifaceChoices, ifaceDefaultAsset, ifaceKey, ifacePick, ifaceSet, layerIface, parseBuiltFor, parseIfaceArgs, pluginIfaceName, type AxfRuntime, type SettingsUi } from '../../core';
import {
  LONG_PAGE_ALL, LONG_PAGE_DEFAULT_STYLE, LONG_PAGE_TEXT, SETTINGS_INTERFACES, ifacePageOf, longPageCloseTab, longPageHook, longPageIndex, longPageOpenTab, longPageSearch, longPageSelect,
  longPageStart, longPageState, longPageSub, longPageToggle, longPageView,
  type LongPageIndex, type LongPageRow, type LongPageSectionIn, type LongPageState, type LongPageStyle,
} from '../../core/engines/settings-iface-rules.mjs';
import { Button, Checkbox, ChoiceGrid, Container, Icon, IconButton, Note, useAxfState, useRuntime } from '../../react';
import { TabGroup } from '../../react/components/TabGroup';

export const SETTINGS_IFACE_DIALOG = 'axf.settings.iface';
export const SETTINGS_IFACE_ACTIONS = { pick: 'settings.iface', choose: 'settings.iface.choose' } as const;
const PLUGINS_TAB = 'plugins';
/** Settings → Appearance → Asset types: one card per asset type, each with its settings interface row. */
export const ASSET_TYPES_TAB = { id: 'asset-types', label: 'Asset types', icon: 'layers', parent: 'appearance', order: 40, description: 'Every asset type and the settings interface its settings use.' } as const;
/** Modules whose sub-tabs of Plugins are not plugins (the settings library's own Banners tab). */
const NOT_PLUGINS = new Set(['ai.amberx.axf.settings']);
const ORIGIN = 'settings-iface';
const types = ASSET_TYPES as readonly string[];

/** The plugin owner of a settings tab (a sub-tab of Settings → Plugins), or null. */
export function tabIfaceOwner(rt: AxfRuntime, tabId: string): string | null {
  const tab = rt.settings.getTab(tabId);
  if (!tab || tab.parent !== PLUGINS_TAB || (tab.module && NOT_PLUGINS.has(tab.module))) return null;
  const name = pluginIfaceName(tab.module ?? tab.plugin ?? tab.id);
  return name && parseBuiltFor(`plugin:${name}`) ? `plugin:${name}` : null;
}

function settingsAssets(rt: AxfRuntime) {
  return rt.registry.list('settings') as unknown as { id: string; name?: string; description?: string; data?: Record<string, unknown> }[];
}

/**
 * Register the default of every owner that ships none (a framework library's plugin tab, an app that has not baked the
 * asset-type defaults yet), so every plugin and asset type always has its default-<name>.
 */
export function syncIfaceDefaults(rt: AxfRuntime): () => void {
  let last = '';
  const sync = () => {
    const owners = new Map<string, string>();
    for (const t of types) owners.set(`asset:${t}`, (assetTypeSpecs as Record<string, { label?: string }>)[t]?.label ?? t);
    for (const tab of rt.settings.listTabs()) { const o = tabIfaceOwner(rt, tab.id); if (o) owners.set(o, tab.label); }
    const key = [...owners.keys()].join('|');
    if (key === last) return;
    last = key;
    for (const [owner, label] of owners) {
      const a = ifaceDefaultAsset(owner, { label, assetTypes: types });
      if (a && !rt.registry.has('settings', a.id)) rt.registry.register(a, 'builtin', ORIGIN);
    }
  };
  sync();
  return rt.subscribe(sync);
}

/** The settings interface data a plugin's tab renders through: the page's, layered with the plugin's pick. */
export function ownerSettingsUi(rt: AxfRuntime, owner: string | null, base: SettingsUi): SettingsUi {
  if (!owner) return base;
  const pick = ifacePick(rt.settings.get(ifaceKey(owner) ?? ''), owner, settingsAssets(rt), types);
  const own = pick.id ? rt.registry.get('settings', pick.id)?.data : null;
  return own ? ({ ...base, ...layerIface(base, own) } as SettingsUi) : base;
}

/** Pick for an owner (`default` / '' = back to the default). Returns an error text, or '' when done. */
export function setOwnerIface(rt: AxfRuntime, owner: string, which: string): string {
  const key = ifaceKey(owner);
  if (!key) return `No settings owner "${owner}".`;
  const r = ifaceSet(owner, which, settingsAssets(rt), types);
  if (r.error !== undefined) return r.error;
  if (r.value === null) rt.settings.clear(key); else rt.settings.set(key, r.value);
  return '';
}

/** Only interfaces built for the Settings page itself are offered as the page's settings asset. */
export function isAppIface(a: { id: string; data?: unknown }): boolean {
  return builtForOf(a as never, types) === 'app';
}

export function registerIfaceActions(rt: AxfRuntime): void {
  registerLongPageActions(rt);
  rt.actions.register(SETTINGS_IFACE_ACTIONS.pick, (args) => {
    const p = parseIfaceArgs(args);
    if (!p || p.owner === 'app') { rt.toast('Use settings.iface:<asset|plugin>:<name>:<settings id|default>.', 'warning', 'Settings interface'); return; }
    const err = setOwnerIface(rt, p.owner, p.which);
    if (err) rt.toast(err, 'warning', 'Settings interface');
  }, { label: 'Pick the settings interface of one plugin or asset type (settings.iface:<asset|plugin>:<name>:<id|default>; default = back to the locked default)', params: true, effect: 'write' });
  rt.actions.register(SETTINGS_IFACE_ACTIONS.choose, (args) => {
    const p = parseIfaceArgs(args);
    if (!p || p.owner === 'app') return;
    rt.openDialog(SETTINGS_IFACE_DIALOG, { owner: p.owner });
  }, { label: 'Choose the settings interface of one plugin or asset type (settings.iface.choose:<asset|plugin>:<name>)', params: true });
}

/** The locked row at the top of a plugin's settings or an asset type's card. */
export function SettingsIfaceRow({ owner, label }: { owner: string; label: string }) {
  const rt = useRuntime();
  useAxfState();
  const assets = settingsAssets(rt);
  const pick = ifacePick(rt.settings.get(ifaceKey(owner) ?? ''), owner, assets, types);
  const [ticked, setTicked] = useState(false);
  const unlocked = ticked || !pick.locked;
  const current = pick.id ? rt.registry.get('settings', pick.id) : null;
  const name = current?.name ?? pick.id ?? 'None';
  const open = () => rt.dispatch(`${SETTINGS_IFACE_ACTIONS.choose}:${owner}`);
  const toggle = (on: boolean) => {
    setTicked(on);
    if (on) open();
    else rt.dispatch(`${SETTINGS_IFACE_ACTIONS.pick}:${owner}:default`);
  };
  return (
    <div className={`axf-settings-iface ${unlocked ? '' : 'is-locked'}`} data-axf-settings-iface={owner}>
      <div className="axf-settings-iface__head">
        <span className="axf-settings-iface__label fx-eyebrow">Settings interface</span>
        {unlocked
          ? <Button tone="quiet" size="sm" icon="settings" onClick={open} aria-label={`Choose the settings interface for ${label}`} title="Choose another settings interface">{name}</Button>
          : <span className="axf-settings-iface__name" aria-disabled="true" title="Locked on the default. Tick the box to choose another."><Icon name="lock" size={14} /> {name}</span>}
      </div>
      <Checkbox label="Use another settings interface" checked={unlocked} onChange={toggle} title={unlocked ? 'Untick to go back to the default' : 'Tick to choose another settings interface built for this one'} />
    </div>
  );
}

/** The dialog: only interfaces built for this owner. */
export function SettingsIfaceDialog({ owner }: { owner: string }) {
  const rt = useRuntime();
  useAxfState();
  const o = parseBuiltFor(owner);
  if (!o || o.kind === 'app') return <Note tone="warning">No settings owner "{owner}".</Note>;
  const choices = ifaceChoices(owner, settingsAssets(rt), types);
  const pick = ifacePick(rt.settings.get(ifaceKey(owner) ?? ''), owner, settingsAssets(rt), types);
  const choose = (id: string) => { rt.dispatch(`${SETTINGS_IFACE_ACTIONS.pick}:${owner}:${id}`); rt.closeDialog(); };
  return (
    <div className="fx-stack axf-settings-iface__dialog" data-axf-settings-iface-dialog={owner}>
      <p className="fx-muted">Settings interfaces built for this {o.kind === 'asset' ? 'asset type' : 'plugin'} ({o.name}). Interfaces are not shared between plugins or asset types.</p>
      <ChoiceGrid label="Settings interface" selected={pick.id ? [pick.id] : []} onToggle={choose}
        choices={choices.map((c) => ({ id: c.id, title: c.name, text: c.description, icon: c.isDefault ? 'lock' : 'settings', ...(c.isDefault ? { tag: 'Default' } : {}) }))} />
      {choices.length < 2 && <Note tone="info">Only the default is built for this one so far. A settings asset with data.builtFor = "{owner}" shows up here.</Note>}
      <div className="fx-row"><Button tone="quiet" onClick={() => rt.closeDialog()}>Close</Button></div>
    </div>
  );
}

/** Settings → Appearance → Asset types: every asset type, its active asset and its settings interface. */
export function AssetTypesIfacePanel() {
  const rt = useRuntime();
  const state = useAxfState();
  const specs = assetTypeSpecs as Record<string, { label?: string; icon?: string }>;
  return (
    <div className="fx-stack axf-settings-iface__types" role="list" aria-label="Asset types">
      {types.map((t) => {
        const label = specs[t]?.label ?? t;
        const active = (state.active as Record<string, string | undefined>)[t];
        const name = active ? (rt.registry.get(t as never, active)?.name ?? active) : '';
        return (
          <div role="listitem" key={t} data-axf-anchor={`settings-asset-type:${t}`}>
            <Container collapsible defaultOpen={false} title={label} icon={specs[t]?.icon ?? 'layers'}>
              <div className="axf-settings__rows">
                <SettingsIfaceRow owner={`asset:${t}`} label={label} />
                {name && <p className="fx-muted axf-settings__desc">Active: {name}</p>}
              </div>
            </Container>
          </div>
        );
      })}
    </div>
  );
}

export const SETTINGS_IFACE_CSS = `
.axf-settings-iface{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--fx-dens-gap-md) var(--fx-dens-gap-2xl);padding:var(--fx-dens-gap-md) 0;border-bottom:var(--fx-border-w) solid var(--fx-border)}
.axf-settings-iface__head{display:flex;align-items:center;flex-wrap:wrap;gap:var(--fx-dens-gap-lg);min-width:0}
.axf-settings-iface__name{display:inline-flex;align-items:center;gap:var(--fx-dens-gap-xs);color:var(--fx-muted);opacity:var(--fx-opacity-disabled);cursor:not-allowed}
`;

/* ================================================================== the long page (settings-long-page@1) */

/** The settings interfaces the library offers (library.json `interfaces`; the rules hold the same list). */
export { SETTINGS_INTERFACES };
/** The settings window's own long page: what the `settings.page.*` actions move. */
export const LONG_PAGE_SCOPE = 'settings';
export const LONG_PAGE_ACTIONS = {
  open: 'settings.page.open', toggle: 'settings.page.toggle', hook: 'settings.page.hook', show: 'settings.page.show',
  close: 'settings.page.close', sub: 'settings.page.sub', search: 'settings.page.search',
} as const;

/**
 * How each style draws the one behaviour: the tab-group asset of the tabs on top, the tab-group asset of a section's
 * sub tabs, and the class its layout rules hang on. A new look is one more entry (and its name in LONG_PAGE_STYLES);
 * nothing of what the page does is in here.
 */
export const LONG_PAGE_LOOKS: Record<LongPageStyle, { tabs: string; subs: string; className: string }> = {
  // Replay: the tabs are pills on top; the sub tabs of a section are one bar inside it
  pills: { tabs: 'pills', subs: 'segmented', className: 'axf-longpage--pills' },
};

/** The long page the active settings asset asks for (`data.page`), or null: one of the three older layouts. */
export function longPageOfAsset(data: unknown): { style: LongPageStyle; hooks: Record<string, string[]> | null } | null {
  const page = ifacePageOf(data);
  if (!page) return null;
  const hooks = (data as { page?: { hooks?: unknown } }).page?.hooks;
  return { style: page.style, hooks: hooks && typeof hooks === 'object' && !Array.isArray(hooks) ? (hooks as Record<string, string[]>) : null };
}

/* ---- where a long page is (in the running page only: which tabs are open is not a saved setting) ---- */

interface LongPageStore { index: LongPageIndex; state: LongPageState; listeners: Set<() => void> }
const longPages = new WeakMap<AxfRuntime, Map<string, LongPageStore>>();
function longPageStore(rt: AxfRuntime, scope: string): LongPageStore {
  let byScope = longPages.get(rt);
  if (!byScope) { byScope = new Map(); longPages.set(rt, byScope); }
  let st = byScope.get(scope);
  if (!st) { const index = longPageIndex([]); st = { index, state: longPageStart(index), listeners: new Set() }; byScope.set(scope, st); }
  return st;
}
/** One move of the long page: every press, key and action goes through here, so they can never differ. */
function longPageMove(rt: AxfRuntime, scope: string, move: (index: LongPageIndex, state: LongPageState) => LongPageState): void {
  const st = longPageStore(rt, scope);
  st.state = move(st.index, st.state);
  st.listeners.forEach((l) => l());
}

function registerLongPageActions(rt: AxfRuntime): void {
  const A = LONG_PAGE_ACTIONS;
  const on = (move: (index: LongPageIndex, state: LongPageState) => LongPageState) => longPageMove(rt, LONG_PAGE_SCOPE, move);
  rt.actions.register(A.open, ([section, ...key]) => on((i, s) => longPageOpenTab(i, s, section ?? '', key.join(':'))), { label: 'Open a settings section as a tab (settings.page.open:<section>[:<setting>])', params: true });
  rt.actions.register(A.toggle, ([section]) => on((i, s) => longPageToggle(i, s, section ?? '')), { label: 'Open or close a settings section in place (settings.page.toggle:<section>)', params: true });
  rt.actions.register(A.hook, (key) => on((i, s) => longPageHook(i, s, key.join(':'))), { label: 'Go to the section that owns a setting (settings.page.hook:<setting>)', params: true });
  rt.actions.register(A.show, ([tab]) => on((i, s) => longPageSelect(i, s, tab ?? LONG_PAGE_ALL)), { label: 'Go to an open settings tab, or back to all settings (settings.page.show[:<section>])', params: true });
  rt.actions.register(A.close, ([tab]) => on((i, s) => longPageCloseTab(i, s, tab ?? '')), { label: 'Close a settings tab (settings.page.close:<section>)', params: true });
  rt.actions.register(A.sub, ([section, sub]) => on((i, s) => longPageSub(i, s, section ?? '', sub ?? '')), { label: 'Pick a sub tab of a settings section (settings.page.sub:<section>:<sub tab>)', params: true });
  rt.actions.register(A.search, (words) => on((i, s) => longPageSearch(i, s, words.join(':'))), { label: 'Search every setting (settings.page.search:<words>)', params: true });
}

/** A section as an app supplies it to the long page: what the rules read, plus what only a port can draw. */
export interface LongPageSection extends LongPageSectionIn {
  /** content that is not a list of settings (a panel), drawn under the section's rows; `sub` is the sub tab showing */
  body?: (sub: string) => ReactNode;
}

const ALL_TAB = '@all';

/**
 * The long page, drawn: the app supplies its sections and settings (`sections`) and how one setting is drawn (`row`);
 * everything it does comes from the rules, and how it looks from `style` (LONG_PAGE_LOOKS) and the skin's tokens.
 */
export function LongPageSettings({ sections, row, style = LONG_PAGE_DEFAULT_STYLE, hooks = null, scope = LONG_PAGE_SCOPE }: {
  sections: readonly LongPageSection[];
  /** one setting's control, by key (the setting's own row); a hook never calls it */
  row: (key: string, section: string) => ReactNode;
  style?: LongPageStyle;
  /** hooks from outside the app: { section id: [keys of settings other sections own] } (the asset's `page.hooks`) */
  hooks?: Record<string, readonly string[]> | null;
  scope?: string;
}) {
  const rt = useRuntime();
  const store = longPageStore(rt, scope);
  const look = LONG_PAGE_LOOKS[style] ?? LONG_PAGE_LOOKS[LONG_PAGE_DEFAULT_STYLE];
  // the rules' reading of the sections; made again only when what the app supplies changes
  const shape = JSON.stringify([sections.map((s) => [s.id, s.label, s.icon, s.collapsed, s.settings, s.hooks, s.subs]), hooks]);
  const index = useMemo(() => longPageIndex(sections, hooks), [shape]); // eslint-disable-line react-hooks/exhaustive-deps
  if (store.index !== index) { store.index = index; store.state = longPageState(index, store.state); }
  const state = useSyncExternalStore((l) => { store.listeners.add(l); return () => { store.listeners.delete(l); }; }, () => store.state);
  const view = longPageView(index, state);
  const move = (m: (i: LongPageIndex, s: LongPageState) => LongPageState) => longPageMove(rt, scope, m);
  const bodyOf = new Map(sections.map((s) => [s.id, s.body]));
  const root = useRef<HTMLDivElement>(null);

  // focus follows the rules: the section that was opened as a tab, or the setting a hook asked for
  const focusKey = view.focus ? `${view.focus.section}\n${view.focus.key}\n${view.focus.n}` : '';
  useEffect(() => {
    const f = view.focus;
    if (!f || !root.current) return;
    const sel = (v: string) => v.replace(/["\\]/g, '\\$&');
    const sec = root.current.querySelector<HTMLElement>(`[data-axf-longpage-section="${sel(f.section)}"]`);
    const rowEl = f.key ? sec?.querySelector<HTMLElement>(`[data-axf-longpage-row="${sel(f.key)}"]`) : null;
    const target = rowEl ? rowEl.querySelector<HTMLElement>('input,button,[role="switch"],[role="combobox"],[role="radio"],[tabindex]') ?? rowEl : sec?.querySelector<HTMLElement>('[data-axf-longpage-heading]') ?? sec;
    if (!target) return;
    (rowEl ?? sec)?.scrollIntoView?.({ block: 'nearest' });
    target.focus?.({ preventScroll: true });
    if (rowEl) { rowEl.setAttribute('data-axf-longpage-focus', ''); const t = setTimeout(() => rowEl.removeAttribute('data-axf-longpage-focus'), 1600); return () => clearTimeout(t); }
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const hookRow = (r: LongPageRow) => (
    <div key={`hook:${r.key}`} className="axf-settings__row axf-longpage__hook" data-axf-longpage-hook={r.key} data-axf-longpage-owner={r.owner}>
      <div className="axf-settings__label"><span>{r.label}</span><span className="fx-muted axf-settings__hint">{LONG_PAGE_TEXT.hook} {r.ownerLabel}</span></div>
      <div className="axf-settings__control">
        <Button tone="quiet" size="sm" icon="link" aria-label={`${r.label}: ${LONG_PAGE_TEXT.hook.toLowerCase()} ${r.ownerLabel}. Open it there.`} onClick={() => move((i, s) => longPageHook(i, s, r.key))}>{r.ownerLabel}</Button>
      </div>
    </div>
  );

  return (
    <div ref={root} className={`fx-stack axf-longpage ${look.className}`} data-axf-settings-layout="long-page" data-axf-longpage-style={style}>
      <form className="fx-search axf-settings__search axf-longpage__search" role="search" onSubmit={(e) => e.preventDefault()}>
        <Icon name="search" size={14} />
        <input value={view.search.query} onChange={(e) => move((i, s) => longPageSearch(i, s, e.target.value))} placeholder={LONG_PAGE_TEXT.search} aria-label="Search settings" />
        {view.search.query && <IconButton icon="x" label="Clear the search" onClick={() => move((i, s) => longPageSearch(i, s, ''))} />}
      </form>
      <TabGroup id={`${scope}.page.tabs`} label="Settings tabs" className="axf-longpage__tabs" asset={look.tabs} value={view.tabs.find((t) => t.active)?.id || ALL_TAB}
        onChange={(id) => move((i, s) => longPageSelect(i, s, id === ALL_TAB ? LONG_PAGE_ALL : id))}
        onClose={(id) => move((i, s) => longPageCloseTab(i, s, id))}
        tabs={view.tabs.map((t) => ({ value: t.id || ALL_TAB, label: t.label, icon: t.page ? 'list' : t.linked ? 'link' : t.icon || undefined, closable: !t.page, title: t.linked ? `${t.label} (${LONG_PAGE_TEXT.linked.toLowerCase()})` : t.label }))} />
      {view.header && (
        <header className="axf-longpage__head" data-axf-longpage-header={view.header.id}>
          <h2 className="axf-settings__tabtitle">{view.header.icon && <Icon name={view.header.icon} size={16} />} {view.header.label}</h2>
          {view.header.linked.length > 0 && (
            <div className="axf-longpage__links" role="group" aria-label="Linked tabs" data-axf-longpage-links="">
              <span className="fx-eyebrow">{LONG_PAGE_TEXT.linked}</span>
              {view.header.linked.map((l) => (
                <Button key={l.id} tone="quiet" size="sm" icon="link" data-axf-longpage-link={l.id} aria-label={`Linked tab: ${l.label}${l.open ? ' (open)' : ''}`} onClick={() => move((i, s) => longPageOpenTab(i, s, l.id))}>{l.label}</Button>
              ))}
            </div>
          )}
          <IconButton icon="x" label={`Close the ${view.header.label} tab`} onClick={() => move((i, s) => longPageCloseTab(i, s, view.header!.id))} />
        </header>
      )}
      {view.search.searching && <p className="fx-muted axf-longpage__count" role="status">{view.sections.length ? `${view.search.matches} ${view.search.matches === 1 ? 'setting matches' : 'settings match'} “${view.search.query.trim()}”.` : `${LONG_PAGE_TEXT.none} “${view.search.query.trim()}”.`}</p>}
      {view.sections.map((sec) => {
        const body = bodyOf.get(sec.id);
        const extra = !view.search.searching && body ? body(sec.sub) : null;
        return (
          <section key={sec.id} className="fx-card axf-longpage__section" data-axf-longpage-section={sec.id} data-fx-collapsible={sec.collapsible ? (sec.open ? 'open' : 'closed') : undefined} aria-label={sec.label}>
            {sec.collapsible && (
              <header className="fx-card__head">
                {sec.icon && <Icon name={sec.icon} size={16} />}
                <h3 className="axf-longpage__title">
                  <Button tone="quiet" data-axf-longpage-heading="" data-axf-longpage-open={sec.id} title={`Open ${sec.label} as a tab`} aria-label={`${sec.label}: open as a tab`} onClick={() => move((i, s) => longPageOpenTab(i, s, sec.id))}>{sec.label}</Button>
                </h3>
                <div className="fx-card__actions">
                  {sec.linked.length > 0 && <span className="fx-chip axf-longpage__linkcount" title={`${LONG_PAGE_TEXT.linked}: ${sec.linked.map((l) => l.label).join(', ')}`}><Icon name="link" size={12} /> {sec.linked.length}</span>}
                  <IconButton icon="chevron-down" className={sec.open ? 'fx-card__toggle' : 'fx-card__toggle fx-rot--90'} data-axf-longpage-toggle={sec.id} aria-expanded={sec.open} label={`${sec.open ? 'Collapse' : 'Expand'} ${sec.label}`} onClick={() => move((i, s) => longPageToggle(i, s, sec.id))} />
                </div>
              </header>
            )}
            {sec.open && (
              <div className="fx-card__body axf-longpage__body" {...(sec.collapsible ? {} : { tabIndex: -1, 'data-axf-longpage-heading': '' })}>
                {sec.description && <p className="fx-muted axf-settings__desc">{sec.description}</p>}
                {sec.subs.length > 0 && (
                  <TabGroup id={`${scope}.page.subs.${sec.id}`} label={`${sec.label} sections`} className="axf-longpage__subs" size="sm" asset={look.subs} value={sec.sub}
                    onChange={(id) => move((i, s) => longPageSub(i, s, sec.id, id))} tabs={sec.subs.map((x) => ({ value: x.id, label: x.label, icon: x.icon || undefined }))} />
                )}
                {sec.rows.length > 0 && (
                  <div className="axf-settings__rows">
                    {sec.rows.map((r) => (r.kind === 'hook' ? hookRow(r) : <div key={r.key} className="axf-longpage__row" data-axf-longpage-row={r.key}>{row(r.key, sec.id)}</div>))}
                  </div>
                )}
                {extra}
                {sec.empty && !extra && <p className="fx-muted">{LONG_PAGE_TEXT.empty}</p>}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** Layout of the long page only: every colour, corner, font and gap is a token of the skin. */
export const LONG_PAGE_CSS = `
.axf-longpage{gap:var(--fx-dens-gap-2xl);min-width:0}
.axf-longpage__search{position:sticky;top:0;z-index:1;flex:none;margin-left:0;width:100%;max-width:none;box-sizing:border-box;min-height:calc(var(--fx-font-size)*2.4);background:var(--fx-bg)}
.axf-longpage__head{display:flex;align-items:center;flex-wrap:wrap;gap:var(--fx-dens-gap-lg);min-width:0}
.axf-longpage__head>h2{display:flex;align-items:center;gap:var(--fx-dens-gap-md);flex:1 1 auto;min-width:0}
.axf-longpage__links{display:flex;align-items:center;flex-wrap:wrap;gap:var(--fx-dens-gap-md);min-width:0}
.axf-longpage__title{margin:0;flex:1 1 auto;min-width:0;display:flex}
.axf-longpage__title>*{justify-content:flex-start;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.axf-longpage__linkcount{display:inline-flex;align-items:center;gap:var(--fx-dens-gap-2xs)}
.axf-longpage__body{display:flex;flex-direction:column;gap:var(--fx-dens-gap-xl);min-width:0}
.axf-longpage__body:focus-visible{outline:calc(var(--fx-border-w)*2) solid var(--fx-focus);outline-offset:calc(var(--fx-border-w)*-2)}
.axf-longpage__row{min-width:0;border-radius:var(--fx-radius-sm)}
.axf-longpage__row[data-axf-longpage-focus]{outline:calc(var(--fx-border-w)*2) solid var(--fx-focus);outline-offset:var(--fx-dens-gap-xs)}
.axf-longpage__hook{color:var(--fx-muted)}
.axf-longpage--pills .axf-longpage__subs{align-self:stretch}
:where([data-fx-small]) .axf-longpage :is(.axf-longpage__head,.axf-longpage__links,.fx-card__head) :is(.fx-btn,.fx-iconbtn){min-height:calc(var(--fx-font-size)*2.75);min-width:calc(var(--fx-font-size)*2.75)}
`;
