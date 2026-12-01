import { installConsoleSearch } from './consoleSearch';
import { installConsoleControl } from './control';
import { installNative } from './native/axfNative';
import { followHubHash, installRouteSync } from './hubPages/route';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccountView, AppShell, AssetStudio, bannerSlotDefs, composeAddress, controlRegistry, CONTROL_SCOPE_ATTR, FRAME_BANNERS_SLOT, SlotsProvider, useBannerPrefsTick, useAxfState, useRuntime, type ViewMap } from './axf/react';
import type { AxfRuntime } from './axf/core';
import { formatAddress, parseAddress } from './axf/core/engines/console-control';
import { placeStore, restorePlace, type PlaceHost, type PlaceRestore } from './place/placeState';
import { installLibraries } from './axf/react/library';
import { dialogs } from './dialogs';
import { ConsoleStoreProvider, useStore } from './store';
import { installScreenMenu } from './control/screenMenu';
import { Home } from './views/Home';
import { Tracker } from './views/Tracker';
import { Catalog } from './views/Catalog';
import { Libraries } from './views/Libraries';
import { Demos, Modules } from './views/DemosModules';
import { Boilerplates } from './views/Boilerplates';
import { Components } from './views/Components';
import { consoleTabs, useUndockDrop } from './views/Explorer';
import { Plan, PlanFeatureTab } from './views/Plan';
import { BuildManager } from './views/BuildManager';
import { Pending } from './views/Pending';
import { Standards } from './views/Standards';
import type { AxfWebLibrary } from './axf/react/library';
import { bundledPlugins, enabledFolders, enabledPlugins, fetchPluginStatus, hostEnabledPlugins, pluginReport, PLUGINS_CHANGED, serverPartsToSwitchOn, type BundledPlugin, type PluginStatus } from './plugins';
import { post } from './api';
import { library as settingsLibrary } from './axf/libs/settings';
import { toolbarsLibrary } from './axf/libs/toolbars';
import { createAlertsLibrary } from './axf/libs/alerts';
import { createAshesLibrary, ownersFrom } from './axf/libs/ashes';
import { hubStatusLibrary } from './axf/libs/hubstatus';
import { pluginThemeLibrary, withPluginTheme } from './axf/libs/plugintheme';
import { library as dataGridLibrary } from './axf/libs/datagrid';
import { consoleAlertsTransport } from './alertsTransport';
import { consoleSettings } from './consoleSettings';
import { accountLibrary, useBindAccount } from './account';
import { hubAppearanceLibrary, useHubAppearance } from './hubAppearance';
import { menuLibrary } from './menuLibrary';
import { withDefaultSettingsTab } from './PluginDefaultSettingsTab';
import { countingUses, loader, NewVersionNotice, useLoaderVersion } from './pluginLoader';

/** Developer alerts (framework library), stored and pushed by the console server. */
const alertsLibrary = createAlertsLibrary({ transport: consoleAlertsTransport, crashWhere: 'console', serviceWorkerUrl: '/alerts-sw.js', navLabel: 'System' });
// AshesUI (live element inspector): every bundled plugin is known by its axp-<folder> class prefix, with the model that built it
const ashesLibrary = createAshesLibrary({
  owners: (rt) => ownersFrom(
    bundledPlugins.map((p) => ({ folder: p.folder, name: p.manifest.name, id: p.manifest.id, version: p.manifest.version, ...(p.manifest.builtWith?.model ? { model: p.manifest.builtWith.model } : {}) })),
    rt.libraries.map((l) => ({ id: l.id, label: l.label, version: l.version, ...(l.builtWith?.model ? { model: l.builtWith.model } : {}) })),
  ),
});

/** Views the shell can show. The default-console-web-nav asset references these ids. */
const views: ViewMap = {
  home: { title: 'Home', icon: 'home', render: () => <Home /> },
  tracker: { title: 'Tracker', icon: 'chart', render: () => <Tracker /> },
  plan: { title: 'Plan', icon: 'layers', render: () => <Plan /> },
  build: { title: 'Build queue', icon: 'play', render: () => <BuildManager /> },
  pending: { title: 'Pending builds', icon: 'clock', render: () => <Pending /> },
  // Standards: rules every project must meet (first: project manifests).
  'standards-projects': { title: 'Projects', icon: 'folder', render: () => <Standards tab="projects" /> },
  'standards-rules': { title: 'Manifest rules', icon: 'shield', render: () => <Standards tab="rules" /> },
  catalog: { title: 'Catalog', icon: 'list', render: () => <Catalog /> },
  libraries: { title: 'Libraries', icon: 'box', render: () => <Libraries /> },
  demos: { title: 'Demos', icon: 'smartphone', render: () => <Demos /> },
  modules: { title: 'Modules & packages', icon: 'package', render: () => <Modules /> },
  boilerplates: { title: 'Boilerplates', icon: 'copy', render: () => <Boilerplates /> },
  components: { title: 'Components', icon: 'grid', render: () => <Components /> },
  assets: { title: 'Assets', icon: 'palette', render: () => <AssetStudio /> },
  account: { title: 'Account', icon: 'user', render: () => <AccountView /> },
};

/** How long a restored view waits for its plugin once the plugin list is in, before the start view opens instead (ms). */
const RESTORED_VIEW_WAIT = 15000;

/**
 * The shell as the place store sees it (src/place/placeState.ts): the open view, and every rendered tab row by its
 * console-control address (`view:<id>/tab:<row>`), read and switched through the row's own control target.
 */
function placeHost(rt: AxfRuntime): PlaceHost {
  const reg = controlRegistry(rt);
  return {
    view: () => rt.getState().view,
    // straight into the main area: on load nothing is placed yet, and a view the host took over is the host's to open
    show: (view) => { if (!rt.takenByHost({ view })) rt.navigateHere(view); },
    onView: (fn) => {
      let last = rt.getState().view;
      return rt.subscribe(() => { const v = rt.getState().view; if (v !== last) { last = v; fn(); } });
    },
    rows: () => {
      const out: Record<string, string> = {};
      if (typeof document === 'undefined') return out;
      document.querySelectorAll('[role="tablist"][data-axf-tab-group]').forEach((el) => {
        // the address TabGroup registers its row under: the enclosing scope, a `subtab` inside another tab's panel
        const scope = el.closest(`[${CONTROL_SCOPE_ATTR}]`)?.getAttribute(CONTROL_SCOPE_ATTR) ?? null;
        const kind = scope && /(^|\/)(tab|subtab):[^/]*$/.test(scope) ? 'subtab' : 'tab';
        try {
          const address = formatAddress(parseAddress(composeAddress(scope, `${kind}:${el.getAttribute('data-axf-tab-group')}`)));
          const value = reg.entry(address)?.def.get?.();
          if (typeof value === 'string' && value !== '') out[address] = value;
        } catch { /* a row with no usable address has no place to save */ }
      });
      return out;
    },
    setTab: (row, value) => {
      const set = reg.entry(row)?.def.set;
      if (!set) return false;
      // a tab row answers nothing when it switched, and says why when it could not (no such tab yet, or disabled)
      try { return set(value) === undefined; } catch { return false; }
    },
    onRows: (fn) => reg.subscribe(fn),
  };
}

/** One restore per runtime: the saved view is reopened the first time the app renders (React may render it twice). */
const placeRestores = new WeakMap<AxfRuntime, PlaceRestore>();
function placeRestoreOf(rt: AxfRuntime): PlaceRestore | null {
  // One page of the app inside a host (embed@1 page mode) has no place of its own to keep.
  if (rt.embedded?.page) return null;
  let r = placeRestores.get(rt);
  if (!r) { r = restorePlace(placeStore, placeHost(rt)); placeRestores.set(rt, r); }
  return r;
}

/**
 * Stay put over a reload (pull-down, the Reload button, a refresh pushed by the server): the saved view is open before
 * anything is drawn, its saved tabs are switched as their rows render (rows already there: before the first paint), and
 * from then on the view, tabs and scroll offsets are saved as they change. A deep link (`#/…`, `?axf-open=`,
 * `?axf-ref=`) wins: it is read here, before the link handlers take it off the address.
 */
function usePlace(): PlaceRestore | null {
  const rt = useRuntime();
  const [restore] = useState(() => placeRestoreOf(rt));
  useLayoutEffect(() => {
    if (!restore) return;
    const offStore = placeStore.install();
    const offRestore = restore.install();
    return () => { offRestore(); offStore(); };
  }, [restore]);
  return restore;
}

function OpenSettingsTab({ tab }: { tab: string }) {
  const rt = useRuntime();
  useEffect(() => { rt.dispatch(`settings.open:${tab}`); }, [rt, tab]);
  return null;
}

/**
 * Plugins never get a top-level settings tab: every tab a plugin contributes becomes a sub-tab of Settings → Plugins
 * (Brett's rule, Oct 18 2026). Enforced here for every plugin, so a plugin can't opt out by forgetting `parent`.
 */
function underPlugins(p: BundledPlugin): AxfWebLibrary {
  const m = p.manifest;
  // plugin.json `settingsTab: { default: true }`: the generic sub-tab (on/off, logs, info, Install & uninstall)
  const lib = withDefaultSettingsTab(p.folder, m, p.library!);
  // plugin@1 (Oct 23 2026): the model that built it (badges) and where its UI opens (main area by default; the
  // build engine's default rules fill `opens` in every plugin.json, its settings tab gets the "Opens in" choice).
  const out: AxfWebLibrary = {
    ...lib,
    ...(m.builtWith?.model ? { builtWith: { model: m.builtWith.model, ...(m.builtWith.builtAt ? { builtAt: m.builtWith.builtAt } : {}) } } : {}),
    ...(m.opens ? { opens: m.opens } : {}),
    ...(m.opensUi ? { opensUi: m.opensUi } : {}),
  };
  // Plugin theme override (Brett, Oct 28 2026): every plugin UI root carries data-axf-plugin and its settings tab gets an
  // Appearance panel (framework/libs/plugintheme), so no plugin needs code of its own.
  const themed = (l: AxfWebLibrary) => withPluginTheme(countingUses(p.folder, l, { name: m.name, settingsGear: m.settingsGear, defaultTab: m.settingsTab?.default === true }), { id: m.id, name: m.name });
  if (!lib.settingsTabs?.length) return themed(out);
  return themed({ ...out, settingsTabs: lib.settingsTabs.map((t) => ({ ...t, parent: 'plugins' })) });
}

/** Installed console plugins (apps/console-web/plugins), filtered by what the backend says is enabled. */
function usePlugins() {
  const rt = useRuntime();
  const [status, setStatus] = useState<PluginStatus[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const reload = useCallback(async () => { setStatus(await fetchPluginStatus()); setLoaded(true); }, []);
  // Lazy loader (src/pluginLoader.tsx): banner chunks already started (src/plugins.ts, the last visit's enabled list);
  // the stored config comes from the plugin-manager server part, and every load / eviction re-installs the plugins.
  const lazy = useLoaderVersion();
  useEffect(() => {
    void loader.pullConfig();
    void loader.loadChunkInfo();
    const onVisible = () => { if (document.visibilityState === 'visible') void loader.pullConfig(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    globalThis.addEventListener(PLUGINS_CHANGED, onChange);
    return () => globalThis.removeEventListener(PLUGINS_CHANGED, onChange);
  }, [reload]);
  // Search bar (banner widget): plan features, tracker items, pending builds and plugins on top of the framework's own.
  useEffect(() => installConsoleSearch(rt), [rt]);
  // console-control@1: functions, buttons, plugins and the command channel (src/control)
  useEffect(() => installConsoleControl(rt), [rt]);
  // the Android console app (apps/console-droid): native bridge, safe area, floating toolbar, ?axf-open= deep links
  useEffect(() => installNative(rt), [rt]);
  // The hub's pages (hub-pages@1, src/hubPages): keep each page's parameters in step with the open view, and once the
  // plugins have loaded, open an old axHub web address (`#/approvals/<id>` …) on the same console page.
  useEffect(() => installRouteSync(rt), [rt]);
  useEffect(() => { if (loaded) followHubHash(rt); }, [rt, loaded]);
  // Inside a host that manages plugins (embed@1 take `plugins`): tell it which plugins the console has, and run
  // only the ones it enabled for the console (Brett, Oct 22 2026). The console's own switches stay as they are for when
  // it runs on its own.
  const managed = rt.hostTakes('plugins');
  const [hostIds, setHostIds] = useState<string[] | null>(rt.hostPlugins);
  useEffect(() => (managed ? rt.onHostPlugins(setHostIds) : undefined), [rt, managed]);
  useEffect(() => { if (managed && loaded) rt.reportPluginsToHost(pluginReport(status)); }, [rt, managed, loaded, status]);
  // A plugin the host enabled whose server part is off here gets it switched on (admins only; the route checks).
  const tried = useRef(new Set<string>());
  useEffect(() => {
    // each folder once per page: a refused switch (not an admin) isn't retried in a loop
    const folders = (managed ? serverPartsToSwitchOn(status, hostIds) : []).filter((f) => !tried.current.has(f));
    if (!folders.length) return;
    folders.forEach((f) => tried.current.add(f));
    void Promise.all(folders.map((f) => post(`plugins/${f}/enabled`, { enabled: true }).catch(() => null))).then(() => reload());
  }, [managed, status, hostIds, reload]);
  useEffect(() => {
    if (!loaded && !managed) return;
    const on = managed ? (hostIds ?? []).map((id) => bundledPlugins.find((p) => p.manifest.id === id)?.folder).filter((f): f is string => !!f) : enabledFolders(status);
    loader.enabledNow = new Set(on);
    loader.boot(on);
  }, [loaded, managed, status, hostIds]);
  const contributed = useMemo(() => {
    // The settings library and the console's own settings always run; plugins once the backend (or the host) has answered.
    // A plugin switched off in the lazy loader keeps only commands that say so.
    const all = managed ? hostEnabledPlugins(hostIds) : loaded ? enabledPlugins(status) : [];
    const enabled = all.filter((p) => loader.config.modes[p.folder] !== 'off');
    const off = all.filter((p) => !enabled.includes(p)).map((p) => loader.disabledLibrary(p.folder, p.manifest.name)).filter((l): l is AxfWebLibrary => !!l);
    for (const p of bundledPlugins) if (!enabled.includes(p)) { rt.removeNavSection(p.manifest.id); rt.removeContextItems(p.manifest.id); rt.removeAppMenuItems(p.manifest.id); rt.settings.removeModule(p.manifest.id); rt.detachAll(p.manifest.id); rt.removePlacement(p.manifest.id); }
    return installLibraries(rt, [settingsLibrary, toolbarsLibrary, alertsLibrary, consoleSettings, accountLibrary, hubAppearanceLibrary, menuLibrary, ashesLibrary, hubStatusLibrary, dataGridLibrary, pluginThemeLibrary, ...enabled.map(underPlugins), ...off]);
  }, [rt, status, loaded, managed, hostIds, lazy]);
  useEffect(() => { loader.markInstalled(); }, [contributed]);
  return { contributed, ready: loaded || managed };
}

function Shell({ place }: { place: PlaceRestore | null }) {
  const s = useStore();
  const drop = useUndockDrop();
  // Signed in through axHub's wall: the account decides the access role (themes, plugins); see src/account.tsx.
  useBindAccount();
  // Developer app: the look + settings come from axHub's data server (src/hubAppearance.tsx); waits for the hub.
  useHubAppearance();
  const plugins = usePlugins();
  useEffect(() => { (globalThis as unknown as { __axfConsole?: unknown }).__axfConsole = s; }, [s]);
  // the tab title is the app's own name and the page: "Plan · GizmoX AI Studio". Not the branding package's name: the
  // look (branding included) is one for every app on axHub, so it can't name this app (Brett, Nov 1 2026)
  const rtTitle = useRuntime();
  const st = useAxfState();
  const brandName = rtTitle.manifest.app.name || rtTitle.branding()?.name || 'GizmoX AI Studio';
  // The view put back after a reload may be a plugin's, and plugins arrive after the first paint: until then it is an
  // empty page (not the start view flashing by). A plugin that never comes (switched off since) gives way to the start view.
  const awaited = place?.view && st.view === place.view && !plugins.contributed.views[place.view] && !(place.view in views) && place.view !== 'plugins' ? place.view : null;
  const awaitedReady = !!awaited && plugins.ready;
  useEffect(() => {
    if (!awaitedReady) return;
    const t = setTimeout(() => rtTitle.navigateHere(rtTitle.manifest.startView ?? 'home'), RESTORED_VIEW_WAIT);
    return () => clearTimeout(t);
  }, [awaitedReady, rtTitle]);
  const allViews: ViewMap = {
    ...(awaited ? { [awaited]: { title: '', render: () => null } } : {}),
    ...plugins.contributed.views,
    ...views,
    // Old link: the plugin manager now lives in Settings → Plugins.
    plugins: { title: 'Plugins', icon: 'package', render: () => <OpenSettingsTab tab="plugins" /> },
  };
  const pageTitle = allViews[st.view]?.title;
  useEffect(() => { document.title = pageTitle && st.view !== 'home' ? `${pageTitle} · ${brandName}` : brandName; }, [pageTitle, brandName, st.view]);
  // Plugin banners (codebase changes, builds, activity, approvals, systems check, keys, What's new) sit above the page
  // (slot app.frame.banners). The console's own banners (the menu rescue note) stay plain.
  const consoleOwn = useMemo(() => new Set((menuLibrary.banners ?? []).map((b) => b.id)), []);
  const banners = plugins.contributed.banners;
  // Every plugin banner goes through Banner settings (framework BannerSettings.tsx): right-click / long-press any of them →
  // Banner settings, one tab per banner, its look and behaviour (Brett, Oct 22 2026). The console's own rescue note stays plain.
  const rt = useRuntime();
  // the console's own views and dialogs join the plugins' in rt.uiRenderers, so the Skin editor can sandbox any of them
  useEffect(() => { rt.registerUiRenderers(allViews, { ...plugins.contributed.dialogs, ...dialogs }); });
  // every plugin screen no menu item opens gets one under Plugins › Screens (runtime contribution; src/control/screenMenu.ts)
  const pluginViewsRef = useRef(plugins.contributed.views);
  pluginViewsRef.current = plugins.contributed.views;
  useEffect(() => installScreenMenu(rt, () => pluginViewsRef.current), [rt]);
  const bannerPrefs = useBannerPrefsTick();
  const slots = useMemo(() => {
    // Always called: it registers Banner settings and the full banner list, which the dialog needs.
    const all = banners.filter((b) => !consoleOwn.has(b.id));
    const framed = bannerSlotDefs(rt, all, all);
    if (!banners.length) return plugins.contributed.slots;
    const own = banners.filter((b) => consoleOwn.has(b.id)).map((b) => ({ id: b.id, order: b.order, render: () => b.render() }));
    return { ...plugins.contributed.slots, [FRAME_BANNERS_SLOT]: [...(plugins.contributed.slots[FRAME_BANNERS_SLOT] ?? []), ...own, ...framed] };
  }, [banners, plugins.contributed.slots, consoleOwn, rt, bannerPrefs]);
  // The GizmoX interface tabs (each drawing the console under its own interface's look) are gone: the look comes from
  // axHub only (Brett, Nov 1 2026). Applying an interface still works through Settings → Appearance and goes to the hub.
  return (
    <div {...drop} style={{ display: 'contents' }}>
      <SlotsProvider slots={slots}>
      <AppShell
        views={allViews}
        dialogs={{ ...plugins.contributed.dialogs, ...dialogs }}
        tabs={{ ...plugins.contributed.tabs, ...consoleTabs, 'plan-feature': (t) => <PlanFeatureTab id={t.payload || ''} /> }}
      />
      <NewVersionNotice />
      </SlotsProvider>
    </div>
  );
}

export function App() {
  const place = usePlace();
  return <ConsoleStoreProvider><Shell place={place} /></ConsoleStoreProvider>;
}
