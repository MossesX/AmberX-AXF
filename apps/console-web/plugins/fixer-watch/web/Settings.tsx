/**
 * Fixer watch: its settings (Settings → Plugins → Fixer Watch, under the settings page's level toolbar).
 *
 *   fixer-watch.buffer          how many terminal chunks the page keeps (older ones are read from the server on demand)
 *   fixer-watch.healthInterval  how often the host's health is sampled into the stream: 1, 2 or 5 seconds
 *   fixer-watch.defaultTab      the tab the page opens on: terminal, plain or tree
 *   fixer-watch.layout          how the page is laid out: strips (on top), rail (at the side) or split (tree beside the terminal)
 *
 * The three are a settings group (schema → generated controls), so they follow the settings interface asset, its
 * levels and its search like every other setting. `useFixerSettings` reads them live; `useHealthInterval` tells the
 * server which interval to sample at (the server keeps it until it restarts, so the page sends it when it opens).
 */
import { useEffect, useState } from 'react';
import type { SettingsGroup } from '@console/axf/core';
import { useRuntime } from '@console/axf/react';
import { pluginFetch } from '@console/plugins';
import { isTab, type Tab } from './contextMenu';
import { FOLDER } from './useFixerStream';

export const KEYS = {
  buffer: 'fixer-watch.buffer',
  healthInterval: 'fixer-watch.healthInterval',
  defaultTab: 'fixer-watch.defaultTab',
  layout: 'fixer-watch.layout',
} as const;

export const BUFFER_DEFAULT = 2000;
export const BUFFER_MIN = 200;
export const BUFFER_MAX = 20_000;
export const HEALTH_INTERVALS = [1, 2, 5] as const;
export const HEALTH_DEFAULT = 5;
export const TAB_DEFAULT: Tab = 'tree';
/** The page's layouts (UI Review choice set `fixer-watch-layout`; the container assets in assets/container carry the same ids). */
export const LAYOUTS = ['strips', 'rail', 'split'] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_DEFAULT: Layout = 'strips';

export interface FixerSettings { buffer: number; healthInterval: number; defaultTab: Tab; layout: Layout }

export const settingsGroup: SettingsGroup = {
  id: 'fixer-watch.page',
  label: 'Live page',
  icon: 'monitor',
  tab: 'fixer-watch',
  order: 10,
  description: 'How the Fixer Watch page follows the autonomous fixer.',
  settings: [
    { key: KEYS.defaultTab, label: 'Open on', kind: 'choice', default: TAB_DEFAULT, options: [{ value: 'tree', label: 'Plan tree' }, { value: 'plain', label: 'Plain English' }, { value: 'terminal', label: 'Terminal' }],
      description: 'The tab the page shows when it opens.' },
    { key: KEYS.layout, label: 'Layout', kind: 'choice', default: LAYOUT_DEFAULT, options: [{ value: 'strips', label: 'Strips on top' }, { value: 'rail', label: 'Strips in a side rail' }, { value: 'split', label: 'Plan tree beside the terminal' }],
      description: 'Where the timer, cost and health sit, and whether the plan tree stays in view. On a phone every layout stacks the same way.' },
    { key: KEYS.buffer, label: 'Terminal buffer (chunks)', kind: 'number', default: BUFFER_DEFAULT, min: BUFFER_MIN, max: BUFFER_MAX, step: 100,
      description: 'How much terminal output the page keeps in memory. Older output is read from the server when you ask for it.' },
    { key: KEYS.healthInterval, label: 'Health sample every', kind: 'choice', default: String(HEALTH_DEFAULT), options: HEALTH_INTERVALS.map((s) => ({ value: String(s), label: s === 1 ? '1 second' : `${s} seconds` })),
      description: 'How often CPU, memory and disk are sampled into the live stream while the fixer runs.' },
  ],
};

export function readSettings(get: (key: string) => unknown): FixerSettings {
  const b = Number(get(KEYS.buffer));
  const h = Number(get(KEYS.healthInterval));
  const t = get(KEYS.defaultTab);
  const l = get(KEYS.layout);
  return {
    buffer: Number.isFinite(b) && b > 0 ? Math.min(BUFFER_MAX, Math.max(BUFFER_MIN, Math.round(b))) : BUFFER_DEFAULT,
    healthInterval: (HEALTH_INTERVALS as readonly number[]).includes(h) ? h : HEALTH_DEFAULT,
    defaultTab: isTab(t) ? t : TAB_DEFAULT,
    layout: (LAYOUTS as readonly unknown[]).includes(l) ? (l as Layout) : LAYOUT_DEFAULT,
  };
}

/** The page's settings, live: a change in Settings shows on the open page at once. */
export function useFixerSettings(): FixerSettings {
  const rt = useRuntime();
  const [, setTick] = useState(0);
  useEffect(() => {
    const offs = Object.values(KEYS).map((k) => rt.settings.onChange(k, () => setTick((t) => t + 1)));
    return () => offs.forEach((off) => off());
  }, [rt]);
  return readSettings((k) => { try { return rt.settings.get(k); } catch { return undefined; } });
}

/** Tell the server how often to sample the host's health into the stream. A refusal leaves the server's own interval. */
export function useHealthInterval(seconds: number): void {
  useEffect(() => {
    const ctrl = new AbortController();
    pluginFetch(FOLDER, 'health/interval', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seconds }), signal: ctrl.signal }).catch(() => { /* the default interval stands */ });
    return () => ctrl.abort();
  }, [seconds]);
}
