/**
 * The Apps page's data: the console's own copy of CI's app catalog (app-catalog@1) and the download of one build,
 * both through this plugin's server part. Nothing here talks to the hub: the console files the APKs itself, so the
 * page works and installs with only the console open.
 */
import { getToken } from '@console/api';

export interface AppBuild { version: string; build: number | null; file: string; size: number | null; sha256: string; builtAt: string | null; commit: string }
export interface CatalogApp { project: string; name: string; platform: string; appId: string; latest: AppBuild; earlier: AppBuild[] }
export interface Catalog { status: 'ok' | 'off' | 'signed-out' | 'unreachable'; updatedAt: string | null; apps: CatalogApp[]; error: string }

/** This plugin's routes; the folder name is spelled once, here. */
const BASE = '/api/plugins/axhub-apps';
const auth = (): Record<string, string> => { const t = getToken(); return t ? { authorization: `Bearer ${t}` } : {}; };
const none = (status: Catalog['status'], error = ''): Catalog => ({ status, updatedAt: null, apps: [], error });

export async function loadCatalog(): Promise<Catalog> {
  try {
    const r = await fetch(`${BASE}/catalog`, { cache: 'no-store', credentials: 'same-origin', headers: auth() });
    if (r.status === 401 || r.status === 403) return none('signed-out');
    if (!r.ok) return none('unreachable', `The console answered ${r.status}.`);
    const j = (await r.json()) as { enabled?: boolean; updatedAt?: string | null; apps?: CatalogApp[] };
    if (j.enabled === false) return none('off');
    return { status: 'ok', updatedAt: j.updatedAt ?? null, apps: Array.isArray(j.apps) ? j.apps : [], error: '' };
  } catch (e) {
    return none('unreachable', (e as Error).message);
  }
}

/**
 * Starts the download of one build in this browser (no file = the app's latest): asks the console for a short-lived
 * download address, then goes to it. The reply is a file, so the page stays put and the phone's downloader takes it;
 * opening the finished download installs the app. Resolves to '' when it started, else to why it could not.
 */
export async function startDownload(project: string, file = ''): Promise<string> {
  try {
    const r = await fetch(`${BASE}/ticket`, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...auth() }, body: JSON.stringify({ project, file }),
    });
    const j = (await r.json().catch(() => ({}))) as { url?: string; detail?: string };
    if (!r.ok || typeof j.url !== 'string' || !j.url.startsWith(`${BASE}/device/download/`)) {
      return r.status === 401 || r.status === 403 ? 'Sign in to the console first.' : j.detail ?? `The console answered ${r.status}.`;
    }
    window.location.assign(j.url);
    return '';
  } catch (e) {
    return (e as Error).message;
  }
}

/** One store for the page and the commands (refresh and download work by voice with the page closed too). */
let current: Catalog | null = null;
let loading = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const snapshot = () => current;
export const isLoading = () => loading;
export async function refresh(): Promise<Catalog> {
  loading = true; emit();
  current = await loadCatalog();
  loading = false; emit();
  return current;
}

/** A project name ("my-app") or an app's name as said ("My App", "my app") → the app, from the catalog as it is now. */
export async function findApp(text: string): Promise<CatalogApp | null> {
  const cat = current?.status === 'ok' ? current : await refresh();
  const key = text.trim().toLowerCase();
  const slug = key.replace(/[^a-z0-9]+/g, '-');
  return cat.apps.find((a) => a.project === key || a.project === slug || a.name.toLowerCase() === key) ?? null;
}
