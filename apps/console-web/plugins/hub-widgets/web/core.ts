/*
 * The pure part of James's widgets bar (no React, no runtime): which widgets there are, which are shown, how the date
 * reads and what a connection check answers. test.py runs it with plain Node.
 *
 * The contract for a widget from another of James's plugins (his Follow Amber widget is the first):
 *
 *   draw      contribute to the slot WIDGETS_SLOT ('hub-widgets.bar') through the plugin's own AxfWebLibrary.slots; the
 *             render gets { shown(id) }, and draws nothing when shown('<its id>') is false
 *   listed    register a command named `<its id>.hub-widget` (what tapping the widget does) with a label: the widgets
 *             settings list it with an on/off switch, so James can hide it like the built-in ones
 *
 * Nothing here names another plugin: uninstalling one takes its slot entry and its command with it.
 */

import { formatClock, type ClockParts } from '@console/axf/core/engines/banner';

/** The app this bar is made for: hub-app@1 marks the page root with this id (APP_ATTR) while it is in force. */
export const APP_ID = 'axhub-james-web';
export const APP_ATTR = 'data-axp-hub-app';
/** The slot other plugins of his draw their widget in, inside the bar. */
export const WIDGETS_SLOT = 'hub-widgets.bar';
/** A command with this ending lists a contributed widget in the settings (its id is the part before). */
export const WIDGET_SUFFIX = '.hub-widget';

export const KEYS = {
  /** ids of the widgets James switched off */
  hidden: 'axf.hub-widgets.hidden',
  /** true = a 24-hour clock (the default is 12-hour, like the phone he reads it on) */
  clock24: 'axf.hub-widgets.clock24',
} as const;

export interface WidgetDef { id: string; label: string; icon: string; about: string }

/** The bar's own widgets, in the order they are drawn. */
export const BUILT_IN: readonly WidgetDef[] = [
  { id: 'clock', label: 'Clock', icon: 'clock', about: 'The time, on this device.' },
  { id: 'date', label: 'Date', icon: 'sun', about: "Today's date." },
  { id: 'vps', label: 'Server', icon: 'monitor', about: "Whether your hub's server (the VPS your pages run on) is answering." },
  { id: 'axhub', label: 'axHub', icon: 'cloud', about: 'Whether your axHub (sign-in, your files, MCP) is answering.' },
];

/** The saved list of hidden widget ids, cleaned. */
export const hiddenOf = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && /^[a-z0-9][a-z0-9.-]{0,40}$/.test(x)))] : [];

export const isShown = (hidden: readonly string[], id: string): boolean => !hidden.includes(id);

/** Hidden list after switching one widget on or off. */
export const withShown = (hidden: readonly string[], id: string, on: boolean): string[] =>
  on ? hidden.filter((x) => x !== id) : [...new Set([...hidden, id])];

/** The widget a contributed `<id>.hub-widget` command stands for. */
export function contributed(actions: readonly { id: string; meta?: { label?: string } }[]): WidgetDef[] {
  return actions
    .filter((a) => a.id.endsWith(WIDGET_SUFFIX) && a.id.length > WIDGET_SUFFIX.length)
    .map((a) => {
      const id = a.id.slice(0, -WIDGET_SUFFIX.length);
      const label = (a.meta?.label ?? id).split(':')[0]!.trim() || id;
      return { id, label, icon: 'sparkles', about: a.meta?.label ?? '' };
    })
    .filter((w) => !BUILT_IN.some((b) => b.id === w.id));
}

/* ---------- connections ---------- */

export type Conn = 'checking' | 'up' | 'down';

/** What a connection widget says. */
export const connLabel = (name: string, c: Conn): string => (c === 'up' ? `${name} connected` : c === 'down' ? `${name} not answering` : `${name}: checking`);

/** The address the axHub check reads: his hub's health route (the hub the page's wall is), else this site's. */
export function hubHealthUrl(hub: unknown, origin: string): string {
  const base = typeof hub === 'string' && /^https?:\/\/[^\s/]+/.test(hub) ? hub.replace(/\/+$/, '') : origin.replace(/\/+$/, '');
  return `${base}/healthz`;
}

/** The pages server's own health route (the container on his VPS). */
export const VPS_HEALTH_URL = '/api/health';

type Fetch = (url: string, init?: RequestInit) => Promise<{ ok: boolean }>;

/** One check: up when the address answers 2xx within the time allowed, down otherwise (never throws). */
export async function probe(url: string, fetcher: Fetch, timeoutMs = 8000): Promise<Conn> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const t = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), timeoutMs); });
    const r = await Promise.race([fetcher(url, { cache: 'no-store', credentials: 'same-origin' }), t]);
    return r.ok ? 'up' : 'down';
  } catch { return 'down'; } finally { if (timer) clearTimeout(timer); }
}

/** How often the connections are checked again (ms). */
export const CHECK_EVERY_MS = 60_000;

/* ---------- the date ---------- */

/** The parts of a moment the banner engine's clock format reads (this device's own time zone). */
export const partsOf = (d: Date): ClockParts =>
  ({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), weekday: d.getDay(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() });

/** "Sun Dec 20": the banner engine's own date (the one Brett's banner clock shows), without the time. */
export function dateText(parts: ClockParts): string {
  const full = formatClock({ format: '24h', seconds: false, date: 'weekday' }, parts);
  const time = formatClock({ format: '24h', seconds: false, date: 'none' }, parts);
  return full.slice(0, full.length - time.length).trim();
}
