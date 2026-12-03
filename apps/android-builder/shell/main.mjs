/**
 * Android App Builder: the full-screen IDE shell.
 *
 * Opens straight into the IDE (no console chrome) and draws only what the registries hold: the application
 * menu, the navigation menu and the context menu come from host.menus ('app' | 'nav' | 'context'), the shared
 * toolbar and the command palette from host.actions. The layout root is handed to shell/layouts/
 * (mountLayout(rootEl, host)), which fills it with the panes plugins registered.
 *
 * Plugins reach the shell through host.shell: openPalette, openSettings, setStatus, statusItem, toast, refresh.
 */
import { actionIndex, buildAppMenu, buildContextMenu, buildNav, collectBindings } from './menus/build.mjs';
import { buildKeymap, eventCombo, firesWhileTyping, formatShortcut, isTypingTarget } from './menus/shortcuts.mjs';
import { paletteEntries, pushRecent } from './menus/palette-model.mjs';
import { hostReader, resolveHost } from './menus/host-adapter.mjs';
import { el, icon, clear } from './menus/dom.mjs';
import { closeMenus, contextFor, keepsNativeMenu, menuIsOpen, mountAppMenu, mountNav, openMenu } from './menus/render.mjs';
import { createPalette } from './menus/palette.mjs';
import { register as registerShell } from './menus/shell-plugin.mjs';
import { buildToolbar } from './toolbar/model.mjs';
import { createToasts, mountStatusBar, mountToolbar } from './toolbar/toolbar.mjs';
import { KEYS, checkSetting, readSettings, settingsSchema } from './settings/model.mjs';
import { ASSETS, createAppearance } from './settings/appearance.mjs';
import { createSettingsDialog } from './settings/dialog.mjs';

export const PRODUCT = 'Android App Builder';
/** The IDE layouts of the contract (shell/layouts/), used when its layout.set action declares no choices. */
const LAYOUT_CHOICES = [
  { value: 'floating', label: 'Floating windows', icon: 'move', description: 'Every window floats: drag, resize and dock it.' },
  { value: 'columns', label: 'Columns', icon: 'layout', description: 'A collapsible tree and resizable columns.' },
  { value: 'focus', label: 'Focus', icon: 'code', description: 'Just the editor and the phone preview.' },
  { value: 'phone', label: 'Phone', icon: 'smartphone', description: 'One window at a time with a switcher.' },
];

/** The framework stylesheet is loaded from the page; when that path is not served, the listed fallbacks are tried. */
async function ensureFrameworkCss() {
  const link = document.getElementById('axf-css');
  if (!link || link.sheet) return true;
  const candidates = (link.dataset.fallbacks ?? '').split(/\s+/).filter(Boolean);
  for (const href of candidates) {
    const ok = await new Promise((resolve) => {
      const next = el('link', { rel: 'stylesheet', href });
      next.addEventListener('load', () => resolve(true));
      next.addEventListener('error', () => { next.remove(); resolve(false); });
      link.after(next);
    });
    if (ok) { link.remove(); return true; }
  }
  console.error('[android-builder] the framework stylesheet (axf.css) could not be loaded');
  return false;
}

/** Fallback when shell/layouts/ is not part of this build: every registered pane, stacked, so the IDE still works. */
function mountFallbackLayout(rootEl, reader) {
  const render = () => {
    clear(rootEl);
    const panes = reader.panes();
    if (!panes.length) {
      rootEl.append(el('div', { class: 'fx-empty ab-welcome' }, el('div', { class: 'fx-stack ab-welcome__inner' },
        el('h1', { text: PRODUCT }), el('p', { class: 'fx-muted', text: 'Windows appear here as soon as a plugin adds them. Open the command palette to see everything you can do.' }),
        el('div', { class: 'fx-row ab-welcome__actions' }, el('button', { class: 'fx-btn', type: 'button', dataset: { run: 'shell.palette' } }, icon('search', 16), 'Search commands'),
          el('button', { class: 'fx-btn fx-btn--ghost', type: 'button', dataset: { run: 'shell.settings' } }, icon('settings', 16), 'Settings')))));
      return;
    }
    const grid = el('div', { class: 'ab-fallback' });
    for (const p of panes) {
      const body = el('div', { class: 'ab-fallback__body' });
      grid.append(el('section', { class: 'fx-card ab-fallback__pane', dataset: { paneId: p.id, ctxKind: 'pane' }, aria: { label: p.title ?? p.id } },
        el('header', { class: 'ab-fallback__head' }, icon(p.icon || 'box', 16), el('strong', { text: p.title ?? p.id })), body));
      try { const out = p.render?.(body, reader.host); if (out instanceof Node) body.append(out); } catch (err) {
        console.error(`[android-builder] pane "${p.id}" failed to render`, err);
        body.append(el('div', { class: 'fx-note is-danger', text: 'This window could not be shown.' }));
      }
    }
    rootEl.append(grid);
  };
  render();
  return { refresh: render };
}

export async function createShell(host, { source = 'given', mount = document.getElementById('ab-root') ?? document.body, layout } = {}) {
  const reader = hostReader(host);
  const appearance = createAppearance();
  const schema = settingsSchema(ASSETS);
  const values = () => readSettings(schema, reader.setting);
  const toast = createToasts();
  let keymap = buildKeymap([]);
  let activeNav = '';
  let index = new Map();
  let fallback = null;

  /* ---------- frame ---------- */
  const menubar = el('header', { class: 'fx-menubar ab-shell__menubar', dataset: { ctxKind: 'menubar' } },
    el('div', { class: 'fx-brand', title: PRODUCT }, el('span', { class: 'fx-brand__mark', 'aria-hidden': 'true' }), el('span', { class: 'fx-brand__name', text: PRODUCT })));
  const toolbarRegion = el('div', { class: 'fx-region fx-region--toolbar ab-shell__toolbar', 'data-pos': 'top', dataset: { ctxKind: 'toolbar' } });
  const navRegion = el('aside', { class: 'fx-region fx-region--nav ab-shell__nav', 'data-side': 'left', dataset: { ctxKind: 'nav' } });
  const layoutRoot = el('main', { class: 'ab-shell__main', id: 'ab-layout', dataset: { ctxKind: 'layout' }, aria: { label: 'Workspace' } });
  const statusRegion = el('div', { class: 'fx-region fx-region--status ab-shell__status', dataset: { ctxKind: 'status' } });
  const frame = el('div', { class: 'ab-shell', dataset: { host: source } }, menubar, toolbarRegion, navRegion, layoutRoot, statusRegion);

  /* ---------- registries → view models ---------- */
  const menuItems = (id) => reader.menu(id);
  const shortcutFor = (actionId) => { const b = keymap.byAction.get(actionId); return b ? formatShortcut(b.shortcut) : ''; };
  const menuOpts = (ctx) => ({ actions: index, ctx: { ...ctx, project: reader.project(), activeNav }, shortcutLabel: (shortcut, actionId) => (actionId ? shortcutFor(actionId) : formatShortcut(shortcut)) });

  async function run(actionId, params, { title } = {}) {
    const def = index.get(actionId);
    const name = title || def?.title || actionId;
    try {
      const result = await reader.run(actionId, params ?? {});
      if (def && !def.hidden && !actionId.startsWith('shell.')) reader.setSetting(KEYS.recent, pushRecent(reader.setting(KEYS.recent, []), actionId));
      return result;
    } catch (err) {
      const message = err?.message ? String(err.message) : 'Something went wrong';
      console.error(`[android-builder] action "${actionId}" failed`, err);
      status.setMessage(`${name} failed`, { kind: 'error', timeout: 8000 });
      toast(message, { kind: 'danger', title: `${name} failed` });
      return undefined;
    } finally { scheduleRefresh(); }
  }
  const runNode = (node) => { if (node.action) run(node.action, node.params, { title: node.title }); };

  /* ---------- chrome ---------- */
  const appMenu = mountAppMenu(menubar, { getMenus: () => buildAppMenu(menuItems('app'), menuOpts({ kind: 'app' })), onRun: runNode });
  const nav = mountNav(navRegion, {
    getNav: () => buildNav(menuItems('nav'), menuOpts({ kind: 'nav' })), getStyle: () => values()[KEYS.navStyle],
    onRun: (node) => { activeNav = node.id; nav.render(activeNav); runNode(node); },
  });
  const palette = createPalette({
    getEntries: () => paletteEntries(index, { shortcutLabel: shortcutFor }), getRecent: () => reader.setting(KEYS.recent, []),
    onRun: (id, params) => run(id, params),
  });
  const toolbar = mountToolbar(toolbarRegion, {
    getGroups: () => buildToolbar({ actions: index, menus: { app: menuItems('app'), nav: menuItems('nav') }, ctx: { project: reader.project() }, shortcutLabel: shortcutFor }),
    getProject: reader.project, onRun: (item) => run(item.action, item.params, { title: item.title }),
    onPalette: () => palette.open(), paletteShortcut: () => shortcutFor('shell.palette'),
  });
  const status = mountStatusBar(statusRegion);

  /* ---------- settings ---------- */
  function setSetting(key, value) {
    if (key === KEYS.shortcuts || key === KEYS.recent) { reader.setSetting(key, value); scheduleRefresh(); return true; }
    const res = checkSetting(schema, key, value);
    if (!res.ok) throw new Error(res.error);
    reader.setSetting(key, res.value);
    appearance.refresh();
    scheduleRefresh();
    return true;
  }
  const resetKeys = (keys) => { for (const k of keys) { const f = schema.find((s) => s.key === k); if (f) reader.setSetting(k, f.default); } appearance.refresh(); scheduleRefresh(); };
  const layoutParam = () => index.get('layout.set')?.params.find((p) => p.options) ?? index.get('layout.set')?.params[0] ?? null;

  const settings = createSettingsDialog({
    host, schema, getValues: values, setValue: setSetting, resetKeys,
    resetShortcuts: () => setSetting(KEYS.shortcuts, {}),
    getExtraSections: () => menuItems('settings'),
    getLayout() {
      if (!index.has('layout.set')) return null;
      const p = layoutParam();
      const options = p?.options?.length ? p.options.map((o) => ({ ...LAYOUT_CHOICES.find((c) => c.value === o.value), value: o.value, label: LAYOUT_CHOICES.find((c) => c.value === o.value)?.label ?? o.label })) : LAYOUT_CHOICES;
      return { options, current: reader.setting('layout.current', undefined) ?? reader.setting('shell.layout.last', undefined) ?? '' };
    },
    async setLayout(value) {
      await run('layout.set', { [layoutParam()?.name ?? 'layout']: value });
      reader.setSetting('shell.layout.last', value);
      scheduleRefresh();
    },
    getKeyboard() {
      const overrides = reader.setting(KEYS.shortcuts, {}) ?? {};
      const rows = [...index.values()].filter((a) => !a.hidden).map((a) => ({ action: a.id, title: a.title, category: a.category, label: shortcutFor(a.id), isOverride: Object.prototype.hasOwnProperty.call(overrides, a.id) }))
        .sort((x, y) => x.category.localeCompare(y.category) || x.title.localeCompare(y.title));
      const titleOf = (id) => index.get(id)?.title ?? id;
      return { rows, conflicts: keymap.conflicts.map((c) => ({ label: formatShortcut(c.combo), keptTitle: titleOf(c.kept), droppedTitle: titleOf(c.dropped) })) };
    },
    setShortcut(actionId, shortcut) {
      const next = { ...(reader.setting(KEYS.shortcuts, {}) ?? {}) };
      if (shortcut === null) delete next[actionId]; else next[actionId] = shortcut;
      setSetting(KEYS.shortcuts, next);
    },
    getPlugins() {
      const reg = host.plugins;
      let list = [];
      try { list = (typeof reg?.list === 'function' ? reg.list() : typeof reg?.all === 'function' ? reg.all() : []) ?? []; } catch { list = []; }
      return [...list].map((p) => ({
        id: String(p.id ?? p.manifest?.id ?? ''), name: p.name ?? p.manifest?.name ?? String(p.id ?? ''), version: p.version ?? p.manifest?.version ?? '',
        description: p.description ?? p.manifest?.description ?? '', enabled: p.enabled !== false && p.state !== 'disabled', error: p.error ? String(p.error.message ?? p.error) : '',
        canToggle: typeof reg?.enable === 'function' && typeof reg?.disable === 'function',
      })).filter((p) => p.id);
    },
    async togglePlugin(id, enable) {
      try { await (enable ? host.plugins.enable(id) : host.plugins.disable(id)); } catch (err) { toast(String(err?.message ?? err), { kind: 'danger', title: 'Plugin change failed' }); }
      scheduleRefresh();
    },
    getAbout: () => [
      { label: 'Product', value: PRODUCT },
      { label: 'Plugin system', value: source === 'local' ? 'Built-in (no plugins loaded)' : 'Android Builder plugin host' },
      { label: 'Commands', value: String(index.size) },
      { label: 'Windows', value: String(reader.panes().length) },
      { label: 'Colour theme', value: document.documentElement.getAttribute('data-fx-color-theme') ?? '' },
      { label: 'Style', value: document.documentElement.getAttribute('data-fx-style-theme') ?? '' },
    ],
  });

  /* ---------- the shell API plugins and the built-in commands use ---------- */
  const shell = {
    openPalette: (opts) => palette.open(opts), openSettings: (section) => settings.open(section), openAppMenu: (id) => appMenu.open(id),
    setStatus: (text, opts) => status.setMessage(text, opts), statusItem: (id, def) => (def ? status.setItem(id, def) : status.removeItem(id)),
    toast, refresh: () => scheduleRefresh(), run, layoutRoot,
    setting: (key) => values()[key] ?? reader.setting(key), setSetting,
    settingChoices: () => schema.map((f) => ({ value: f.key, label: f.label })),
    resetSettings: () => { resetKeys(schema.map((f) => f.key)); setSetting(KEYS.shortcuts, {}); },
    setActiveNav: (id) => { activeNav = id ?? ''; nav.render(activeNav); },
    toggleScheme() {
      const dark = document.documentElement.getAttribute('data-fx-scheme') === 'dark';
      setSetting(KEYS.themeMode, dark ? 'light' : 'dark');
    },
    isFullscreen: () => !!document.fullscreenElement,
    async toggleFullscreen() { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); },
  };
  try { host.shell = shell; } catch { /* a frozen host keeps working through events */ }
  registerShell(host, shell);

  /* ---------- refresh ---------- */
  let queued = false;
  function refresh() {
    queued = false;
    index = actionIndex(reader.actions());
    keymap = buildKeymap(collectBindings({ app: menuItems('app'), nav: menuItems('nav'), context: menuItems('context') }, index), { overrides: reader.setting(KEYS.shortcuts, {}) ?? {} });
    const v = values();
    frame.dataset.nav = v[KEYS.navVisible] === false ? 'off' : 'on';
    frame.dataset.toolbar = v[KEYS.toolbarVisible] === false ? 'off' : 'on';
    frame.dataset.status = v[KEYS.statusVisible] === false ? 'off' : 'on';
    frame.dataset.navStyle = v[KEYS.navStyle];
    appMenu.render();
    nav.render(activeNav);
    toolbar.render();
    const project = reader.project();
    document.title = project?.name ? `${project.name} · ${PRODUCT}` : PRODUCT;
    status.setIdle(project?.name ? `${project.name} is open` : 'Ready');
    if (project?.packageName) status.setItem('project.package', { text: project.packageName, title: 'Android package name', icon: 'package', order: 10 }); else status.removeItem('project.package');
    status.setItem('shell.commands', { text: `${index.size} commands`, title: 'Open the command palette', icon: 'zap', order: 90, onClick: () => palette.open() });
    if (keymap.conflicts.length) status.setItem('shell.conflicts', { text: `${keymap.conflicts.length} shortcut conflict${keymap.conflicts.length === 1 ? '' : 's'}`, title: 'Review keyboard shortcuts', icon: 'alert', order: 80, onClick: () => settings.open('keyboard') });
    else status.removeItem('shell.conflicts');
    fallback?.refresh();
    settings.refresh();
  }
  function scheduleRefresh() { if (!queued) { queued = true; queueMicrotask(refresh); } }

  /* ---------- global input ---------- */
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || menuIsOpen()) return;
    const combo = eventCombo(e);
    const binding = combo && keymap.map.get(combo);
    if (!binding) return;
    if (isTypingTarget(e.target) && !firesWhileTyping(combo)) return;
    if ((palette.isOpen() || settings.isOpen()) && !['shell.palette', 'shell.settings'].includes(binding.action)) return;
    e.preventDefault();
    if (binding.action === 'shell.palette' && palette.isOpen()) { palette.close(); return; }
    if (binding.action === 'shell.settings' && settings.isOpen()) { settings.close(); return; }
    palette.close();
    run(binding.action, binding.params);
  });
  frame.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented || keepsNativeMenu(e)) return;
    const ctx = contextFor(e.target);
    const nodes = buildContextMenu(menuItems('context'), ctx, menuOpts(ctx));
    if (!nodes.length) return;
    e.preventDefault();
    openMenu({ nodes, at: { x: e.clientX, y: e.clientY }, kind: 'context', label: 'Context menu', onRun: (node) => { if (node.action) run(node.action, { ...(ctx.paneId ? { paneId: ctx.paneId } : {}), ...(node.params ?? {}) }, { title: node.title }); } });
  });
  frame.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-run]') : null;
    if (btn && frame.contains(btn)) run(btn.dataset.run);
  });
  document.addEventListener('fullscreenchange', scheduleRefresh);
  appearance.onChange(() => { closeMenus(); scheduleRefresh(); });
  host.events?.on?.('shell:status', (p) => status.setMessage(p?.text ?? '', p ?? {}));
  host.events?.on?.('shell:toast', (p) => toast(p?.text ?? '', p ?? {}));
  reader.watch((name) => { if (name === 'settings:changed') appearance.refresh(); scheduleRefresh(); });

  /* ---------- go ---------- */
  appearance.watch(values);
  mount.append(frame);
  refresh();
  let mountLayout = layout ?? null;
  if (!mountLayout) {
    try { const mod = await import('./layouts/index.mjs'); mountLayout = mod.mountLayout ?? mod.default ?? null; } catch { mountLayout = null; }
  }
  if (typeof mountLayout === 'function') {
    try { await mountLayout(layoutRoot, host); frame.dataset.layout = 'engine'; } catch (err) {
      console.error('[android-builder] the layout engine failed to start', err);
      toast('The window layout could not start. Showing the simple view instead.', { kind: 'warning' });
      mountLayout = null;
    }
  }
  if (typeof mountLayout !== 'function') { frame.dataset.layout = 'fallback'; fallback = mountFallbackLayout(layoutRoot, reader); }
  scheduleRefresh();
  host.events?.emit?.('shell:ready', { shell });
  return shell;
}

/** Boots the IDE: styles, host (plugin host or local), optional fixture, then the shell. */
export async function boot() {
  await ensureFrameworkCss();
  const { host, source, error } = await resolveHost();
  if (source === 'local' && error && !/Failed to fetch|Cannot find module|error loading|Importing a module script failed/i.test(String(error?.message ?? error))) console.error('[android-builder] the plugin host failed to start', error);
  const fixture = new URLSearchParams(location.search).get('fixture');
  if (fixture && /^[a-z0-9-]+$/.test(fixture) && source === 'local') {
    try { (await import(`./menus/fixtures/${fixture}.mjs`)).register(host); } catch (err) { console.error(`[android-builder] fixture "${fixture}" failed to load`, err); }
  }
  const shell = await createShell(host, { source });
  document.documentElement.setAttribute('data-ab-ready', '1');
  return shell;
}

if (typeof document !== 'undefined' && document.getElementById('ab-root') && !globalThis.__androidBuilderNoBoot) {
  boot().catch((err) => {
    console.error('[android-builder] the IDE could not start', err);
    document.getElementById('ab-root')?.append(el('div', { class: 'fx-empty', role: 'alert', text: 'The builder could not start. Reload the page to try again.' }));
  });
}
