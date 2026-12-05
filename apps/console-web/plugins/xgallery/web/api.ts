/**
 * X Gallery console plugin: what every panel shares. The client of this plugin's server routes
 * (/api/plugins/xgallery/, a relay to the gallery's own API), the settings keys, the panel contract and the small
 * store that holds which tab is showing.
 *
 * A panel is one file, `panels/<name>.panel.tsx`, that exports `panel`:
 *
 *     import type { XGalleryPanel } from '../web/api';
 *     export const panel: XGalleryPanel = { id: 'albums', label: 'Albums', icon: 'folder', order: 20, render: () => <Albums /> };
 *
 * `index.tsx` finds every such file and shows it as a tab; nothing else is edited to add one.
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useRuntime } from '@console/axf/react';
import { pluginApi } from '@console/plugins';

/** The folder under plugins/: the server routes live at /api/plugins/<FOLDER>/. */
export const FOLDER = 'xgallery';
export const PLUGIN_ID = 'ai.amberx.axf.console.xgallery'; // must equal plugin.json "id"
export const VIEW_ID = 'xgallery';
export const TITLE = 'X Gallery';
/** The tab row's settings id (tab-group asset pick and overrides, console-control address). */
export const TABS_ID = 'xgallery.console.tabs';

export const KEYS = { appUrl: 'xgallery.appUrl', uploadCapMb: 'xgallery.uploadCapMb' } as const;
export const APP_URL_DEFAULT = 'https://xgallery.amberxai.com';
export const UPLOAD_CAP_DEFAULT = 256;
export const UPLOAD_CAP_MIN = 1;
export const UPLOAD_CAP_MAX = 256;

/** One tab of the X Gallery page. */
export interface XGalleryPanel {
  /** the tab's value: lower case, stable (it is part of the tab's console-control address) */
  id: string;
  label: string;
  icon?: string;
  /** lower first; ties sort by label. The overview is 0 */
  order?: number;
  render: () => ReactNode;
}

/** JSON client of this plugin's server routes, with the console token and the standard messages. */
export const api = pluginApi(FOLDER, 'The X Gallery plugin');

export interface Count { n: number | null; more: boolean; ok: boolean }
export interface XGalleryStatus {
  at: string;
  url: string;
  urlOk: boolean;
  tokenSet: boolean;
  uploadMaxBytes: number;
  restartReady: boolean;
  up: boolean;
  /** whether the app takes the console's service token as the owner; null when it could not be asked */
  owner: boolean | null;
  health: { up: boolean; status: number; detail: string; data?: boolean; secret?: boolean; web?: boolean };
  counts: Partial<Record<'media' | 'albums' | 'posts' | 'comments', Count>>;
}

export const getStatus = (fresh = false): Promise<XGalleryStatus> => api.call(fresh ? 'status?fresh=true' : 'status') as Promise<XGalleryStatus>;
export interface XGalleryConfig { url: string; urlOk: boolean; tokenSet: boolean; uploadMaxBytes: number; restartReady: boolean }
export const getConfig = (): Promise<XGalleryConfig> => api.call('config') as Promise<XGalleryConfig>;
export const restartApp = (): Promise<{ state: string; message: string }> => api.post('restart', { confirm: true }) as Promise<{ state: string; message: string }>;

/* ── settings ─────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface XGallerySettings { appUrl: string; uploadCapMb: number }

/** An http(s) address without a trailing slash, else the default: the value is typed by a person. */
export function cleanAppUrl(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  try {
    const u = new URL(text);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href.replace(/\/+$/, '');
  } catch { /* not an address: the default stands */ }
  return APP_URL_DEFAULT;
}

export function readSettings(get: (key: string) => unknown): XGallerySettings {
  const cap = Number(get(KEYS.uploadCapMb));
  return {
    appUrl: cleanAppUrl(get(KEYS.appUrl)),
    uploadCapMb: Number.isFinite(cap) && cap > 0 ? Math.min(UPLOAD_CAP_MAX, Math.max(UPLOAD_CAP_MIN, Math.round(cap))) : UPLOAD_CAP_DEFAULT,
  };
}

/** The plugin's settings, live: a change in Settings shows on the open page at once. */
export function useXGallerySettings(): XGallerySettings {
  const rt = useRuntime();
  const [, setTick] = useState(0);
  useEffect(() => {
    const offs = Object.values(KEYS).map((k) => rt.settings.onChange(k, () => setTick((t) => t + 1)));
    return () => offs.forEach((off) => off());
  }, [rt]);
  return readSettings((k) => { try { return rt.settings.get(k); } catch { return undefined; } });
}

/** The largest upload the console sends, in bytes: the setting, never above what the server relays. */
export const uploadCapBytes = (settings: XGallerySettings, serverMaxBytes?: number): number =>
  Math.min(settings.uploadCapMb * 1024 * 1024, serverMaxBytes && serverMaxBytes > 0 ? serverMaxBytes : Infinity);

/* ── which tab is showing, and "read again" ───────────────────────────────────────────────────────────────────── */

const listeners = new Set<() => void>();
let state = { tab: 'overview', refresh: 0 };
const set = (patch: Partial<typeof state>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()); };

export const page = {
  get: () => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  setTab(tab: string): void { if (tab !== state.tab) set({ tab }); },
  /** Every panel that reads `refresh` loads its data again. */
  refresh(): void { set({ refresh: state.refresh + 1 }); },
};

export function usePage(): typeof state {
  return useSyncExternalStore(page.subscribe, page.get, page.get);
}
