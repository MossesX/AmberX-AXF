/*
 * James's colour themes (Brett, Dec 20 2026: "a theme plugin to do change color themes. It's just gonna contain a bunch
 * of pre-existing themes. Give them 10 light, 10 dark."). Made for his app (axhub-james-web) only:
 *
 *   - the 20 themes are this plugin's assets (assets/color-theme), registered only once the page is James's app
 *     (hub-app@1 marks the page root, APP_ATTR); in Brett's console nothing here runs and none of them exist
 *   - the picker is one settings section; James's app moves it into this plugin's tab of his Plugins settings (the app
 *     config names it, settings.plugins.tabs.hub-themes.panels)
 *   - a pick swaps the app's colour theme (saved in the app's look like any pick, so every page of his app shows it) and
 *     is kept under PICK_KEY too, so a reload puts it back even when the look was read before the themes registered
 *   - Default clears the pick and goes back to the app's own theme. Turning the plugin off does the same: the app
 *     accepts these themes only while the plugin that registered them is on (look.from in the app config)
 *   - every pick is a command (hubthemes.pick:<id>, hubthemes.default), so voice, REST and MCP do what the buttons do
 */
import { useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Note, useRuntime } from '@console/axf/react';
import { APP_ATTR, APP_ID, PICK_KEY, pickOf, shortName, themeLists, type ThemeAsset } from './pick';
import { shipped } from './shipped';

export const FOLDER = 'hub-themes';
export const MODULE = 'ai.amberx.axf.console.hub-themes';
/** The picker section; the app config names it for James's tab of this plugin (written out where it is added: the app's test reads it). */
export const PICKER_PANEL = 'hub-themes.picker';

export const THEMES = themeLists(shipped);
const ALL: ThemeAsset[] = [...THEMES.light, ...THEMES.dark];
const IDS = ALL.map((t) => t.id);

const isJames = (): boolean => typeof document !== 'undefined' && document.documentElement.getAttribute(APP_ATTR) === APP_ID;

/** The app's own colour theme (what Default goes back to): the app config makes it the manifest default. */
function appDefault(rt: AxfRuntime): string | undefined {
  return (rt.manifest.defaults as Record<string, string | undefined>)['color-theme'];
}

/** Put a theme on (and keep it as the pick), or null to go back to the app's own theme. */
export function pickTheme(rt: AxfRuntime, id: string | null): boolean {
  if (id !== null && !IDS.includes(id)) { rt.toast(`No theme "${id}" in James's hub.`, 'warning', 'Themes'); return false; }
  if (id === null) rt.settings.clear(PICK_KEY); else rt.settings.set(PICK_KEY, id);
  const next = id ?? appDefault(rt);
  if (next && rt.registry.has('color-theme', next) && rt.getState().active['color-theme'] !== next) rt.swapAll({ 'color-theme': next });
  return true;
}

/** The picker: Default, then the light and the dark themes; the one on screen is marked. */
export function ThemePicker() {
  const rt = useRuntime();
  const active = useSyncExternalStore((l) => rt.subscribe(l), () => rt.getState().active['color-theme']);
  const pick = useSyncExternalStore((l) => rt.settings.subscribe(l), () => pickOf(rt.settings.get(PICK_KEY), IDS));
  const row = (label: string, list: ThemeAsset[]) => (
    <div className="fx-stack fx-stack--tight">
      <span className="fx-small fx-muted">{label}</span>
      <div className="fx-row fx-row--wrap" role="group" aria-label={`${label} themes`}>
        {list.map((t) => (
          <Button key={t.id} size="sm" id={`hubthemes-pick-${t.id}`} icon={active === t.id ? 'check' : 'palette'} tone={active === t.id ? 'primary' : 'neutral'}
            title={t.description} aria-pressed={active === t.id} onClick={() => pickTheme(rt, t.id)}>{shortName(t)}</Button>
        ))}
      </div>
    </div>
  );
  if (!ALL.length) return <Note tone="warning">No themes shipped with this plugin.</Note>;
  return (
    <div className="fx-stack" data-axf-target="panel:hubthemes.picker">
      <p className="fx-muted">Pick the colours of your whole hub. Your pick is saved and stays after a reload.</p>
      <div className="fx-row fx-row--wrap">
        <Button size="sm" id="hubthemes-default" icon={pick ? 'refresh' : 'check'} tone={pick ? 'neutral' : 'primary'} aria-pressed={!pick} onClick={() => pickTheme(rt, null)}>Default</Button>
      </div>
      {row('Light', THEMES.light)}
      {row('Dark', THEMES.dark)}
    </div>
  );
}

/** Once the page is James's app: his themes, their commands and the picker section; then the saved pick goes back on. */
export function applyHubThemes(rt: AxfRuntime): void {
  const ok = ALL.filter((t) => rt.registry.has('color-theme', t.id) || rt.registry.register(t, 'app', FOLDER).ok).length;
  rt.actions.register('hubthemes.pick', ([id]) => { pickTheme(rt, id || null); }, { label: "James's hub: use one of the colour themes", params: true, effect: 'write', module: MODULE });
  rt.actions.register('hubthemes.default', () => { pickTheme(rt, null); }, { label: "James's hub: back to the default colours", effect: 'write', module: MODULE });
  if (!rt.settings.panelsIn(FOLDER).some((p) => p.id === PICKER_PANEL) && !jamesHasPanel(rt)) {
    rt.settings.addPanel({ id: 'hub-themes.picker', tab: FOLDER, title: 'Colour theme', icon: 'palette', order: 10, module: MODULE, render: () => <ThemePicker /> });
  }
  const saved = pickOf(rt.settings.get(PICK_KEY), IDS);
  if (saved && rt.getState().active['color-theme'] !== saved && rt.registry.has('color-theme', saved)) rt.swapAll({ 'color-theme': saved });
  rt.terminal.log('libraries', `Themes (James's hub): ${ok} colour themes (${THEMES.light.length} light, ${THEMES.dark.length} dark)${saved ? `, ${saved} on` : ''}`);
}

/** The picker already moved into James's tab for this plugin (the app moves it out of this plugin's console tab). */
function jamesHasPanel(rt: AxfRuntime): boolean {
  return rt.settings.listTabs().some((t) => rt.settings.panelsIn(t.id).some((p) => p.id === PICKER_PANEL));
}

let watched: AxfRuntime | null = null;

/** On every install: in James's app now, or as soon as the page is marked as his. Anywhere else nothing happens. */
export function startHubThemes(rt: AxfRuntime): void {
  if (typeof document === 'undefined') return;
  if (isJames()) { applyHubThemes(rt); return; }
  if (watched === rt || typeof MutationObserver === 'undefined') return;
  watched = rt;
  const seen = new MutationObserver(() => {
    if (!isJames()) return;
    seen.disconnect();
    applyHubThemes(rt);
  });
  seen.observe(document.documentElement, { attributes: true, attributeFilter: [APP_ATTR] });
}
