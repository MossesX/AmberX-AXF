/*
 * James's widgets bar (Brett, Dec 20 2026, voice: "build its own top banner, its own widgets banner with its own widgets
 * with like clock and date and VPS connection, axHub connection, follow Amber, you build it all for all his own. Use the
 * ones you can for mine, but anything that needs to be custom to him, make your own."). His own, made for his app
 * (axhub-james-web) only; none of the Dev Console's banner or widgets load in his app (the app config keeps them off):
 *
 *   - Clock and Date: the framework's own clock (BannerClock and the banner engine's clock format, the same code as
 *     Brett's banner clock), 12-hour by default
 *   - Server and axHub: whether HIS hub's VPS (the pages server, /api/health) and HIS axHub (the hub's /healthz, the hub
 *     the page's wall is) answer, checked every minute and when the device comes back online; tap = check again
 *   - widgets from his other plugins (his Follow Amber widget) are drawn through the slot in core.ts
 *   - every widget can be switched off in his Widgets settings; everything is a command (hubwidgets.show, .hide,
 *     .check, .clock24)
 *
 * It sits in the page frame's top slot, above every page (index.tsx). Framework controls and engine classes only
 * (BannerClock, Button, Switch; fx-row, fx-widget-*): no stylesheet. In Brett's console the page is never marked as
 * James's app, so nothing here runs and the component draws nothing.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { BannerClock, Button, Slot, Switch, useRuntime } from '@console/axf/react';
import {
  APP_ATTR, APP_ID, BUILT_IN, CHECK_EVERY_MS, KEYS, VPS_HEALTH_URL, WIDGETS_SLOT, connLabel, contributed, dateText, hiddenOf, hubHealthUrl, isShown, partsOf, probe, withShown,
  type Conn, type WidgetDef,
} from './core';

export const FOLDER = 'hub-widgets';
export const MODULE = 'ai.amberx.axf.console.hub-widgets';
/** The page frame's slot the bar is drawn in (above James's banner, which is order 20 in the same slot). */
export const BAR_SLOT = 'app.frame.top';
export const SETTINGS_PANEL = 'hub-widgets.settings';
const TITLE = 'Widgets';

const isJames = (): boolean => typeof document !== 'undefined' && document.documentElement.getAttribute(APP_ATTR) === APP_ID;

/* ---------- one state for the bar, its settings and the commands ---------- */

interface State { on: boolean; vps: Conn; axhub: Conn; checkedAt: string }
let state: State = { on: false, vps: 'checking', axhub: 'checking', checkedAt: '' };
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const widgetsState = (): Readonly<State> => state;

export const hidden = (rt: AxfRuntime): string[] => hiddenOf(rt.settings.get(KEYS.hidden));

/** Every widget James can switch: the bar's own, then those his other plugins contribute. */
export const allWidgets = (rt: AxfRuntime): WidgetDef[] => [...BUILT_IN, ...contributed(rt.actions.list())];

/** Switch one widget on or off (saved; the bar redraws at once). */
export function showWidget(rt: AxfRuntime, id: string, on: boolean): boolean {
  if (!allWidgets(rt).some((w) => w.id === id)) return false;
  const next = withShown(hidden(rt), id, on);
  if (next.length) rt.settings.set(KEYS.hidden, next); else rt.settings.clear(KEYS.hidden);
  set({});
  return true;
}

export function setClock24(rt: AxfRuntime, on: boolean): void {
  if (on) rt.settings.set(KEYS.clock24, true); else rt.settings.clear(KEYS.clock24);
  set({});
}

let hubUrl: string | null = null;
/** His hub: the one the page's wall is (from /api/me), read once. */
async function hub(): Promise<string> {
  if (hubUrl !== null) return hubUrl;
  try {
    const r = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' });
    hubUrl = hubHealthUrl(((await r.json()) as { hub?: unknown }).hub, globalThis.location?.origin ?? '');
  } catch { hubUrl = hubHealthUrl(null, globalThis.location?.origin ?? ''); }
  return hubUrl;
}

/** Check both connections now. */
export async function check(): Promise<void> {
  set({ vps: state.vps === 'up' ? 'up' : 'checking', axhub: state.axhub === 'up' ? 'up' : 'checking' });
  const f = (u: string, i?: RequestInit) => fetch(u, i);
  const [vps, axhub] = await Promise.all([probe(VPS_HEALTH_URL, f), hub().then((u) => probe(u, f))]);
  set({ vps, axhub, checkedAt: new Date().toISOString() });
}

/* ---------- what is drawn ---------- */

const useWidgets = (rt: AxfRuntime): State => {
  useSyncExternalStore(subscribe, () => state, () => state);
  useSyncExternalStore((l) => rt.settings.subscribe(l), () => `${hidden(rt).join()}|${rt.settings.get(KEYS.clock24)}`, () => '');
  return state;
};

function DateWidget() {
  const [text, setText] = useState(() => dateText(partsOf(new Date())));
  useEffect(() => {
    const t = setInterval(() => setText(dateText(partsOf(new Date()))), CHECK_EVERY_MS);
    return () => clearInterval(t);
  }, []);
  return <time className="fx-widget-label" aria-label={`Date ${text}`} data-axf-target="widget:hubwidgets.date">{text}</time>;
}

const TONE: Record<Conn, string> = { up: 'success', down: 'danger', checking: 'muted' };

function ConnWidget({ id, name, conn }: { id: string; name: string; conn: Conn }) {
  const rt = useRuntime();
  const text = connLabel(name, conn);
  return (
    <Button tone="quiet" size="sm" id={`hubwidgets-${id}`} title={`${text}. Tap to check again.`} aria-label={`${text}. Check again`} onClick={() => rt.dispatch('hubwidgets.check')}>
      <span className="fx-widget-status">
        <span className="fx-widget-status__dot" data-tone={TONE[conn]} />
        <span data-tone={TONE[conn]}>{text}</span>
      </span>
    </Button>
  );
}

/** The bar above every page of James's app. Nothing outside his app, and nothing when every widget is off. */
export function HubWidgets() {
  const rt = useRuntime();
  const s = useWidgets(rt);
  if (!s.on) return null;
  const h = hidden(rt);
  const shown = (id: string) => isShown(h, id);
  const any = allWidgets(rt).some((w) => shown(w.id));
  if (!any) return null;
  const clock24 = rt.settings.get(KEYS.clock24) === true;
  return (
    <div role="region" aria-label={TITLE} className="fx-row fx-row--between fx-row--wrap" data-axf-target="panel:hubwidgets.bar">
      <div className="fx-row fx-row--wrap">
        {shown('clock') && <span data-axf-target="widget:hubwidgets.clock"><BannerClock data={{ format: clock24 ? '24h' : '12h', seconds: false, date: 'none', mono: true }} /></span>}
        {shown('date') && <DateWidget />}
      </div>
      <div className="fx-row fx-row--wrap">
        {shown('vps') && <ConnWidget id="vps" name="Server" conn={s.vps} />}
        {shown('axhub') && <ConnWidget id="axhub" name="axHub" conn={s.axhub} />}
        <Slot name={WIDGETS_SLOT} props={{ shown }} />
      </div>
    </div>
  );
}

/** His Widgets settings: one switch per widget, the 24-hour clock, and Check again. */
export function HubWidgetsSettings() {
  const rt = useRuntime();
  const s = useWidgets(rt);
  const h = hidden(rt);
  return (
    <div className="fx-stack" data-axf-target="panel:hubwidgets.settings">
      <p className="fx-muted">The bar at the top of your hub. Switch off any widget you don't want to see.</p>
      {allWidgets(rt).map((w) => (
        <Switch key={w.id} label={w.label} hint={w.about} checked={isShown(h, w.id)} onChange={(v) => showWidget(rt, w.id, v)} />
      ))}
      <Switch label="24-hour clock" hint="Off: 3:05 PM. On: 15:05." checked={rt.settings.get(KEYS.clock24) === true} onChange={(v) => setClock24(rt, v)} />
      <div className="fx-row fx-row--wrap">
        <Button size="sm" icon="refresh" id="hubwidgets-check" onClick={() => rt.dispatch('hubwidgets.check')}>Check connections again</Button>
      </div>
      <span className="fx-small fx-muted">{connLabel('Server', s.vps)}, {connLabel('axHub', s.axhub)}.</span>
    </div>
  );
}

/* ---------- in James's app only ---------- */

function registerActions(rt: AxfRuntime): void {
  rt.actions.register('hubwidgets.show', ([id]) => { if (!showWidget(rt, id ?? '', true)) rt.toast(`No widget "${id ?? ''}".`, 'warning', TITLE); },
    { label: "James's widgets: show a widget (clock, date, vps, axhub, or a plugin's widget)", params: true, effect: 'write', module: MODULE });
  rt.actions.register('hubwidgets.hide', ([id]) => { if (!showWidget(rt, id ?? '', false)) rt.toast(`No widget "${id ?? ''}".`, 'warning', TITLE); },
    { label: "James's widgets: hide a widget (clock, date, vps, axhub, or a plugin's widget)", params: true, effect: 'write', module: MODULE });
  rt.actions.register('hubwidgets.check', () => { void check(); }, { label: "James's widgets: check the server and axHub connections again", effect: 'read', module: MODULE });
  rt.actions.register('hubwidgets.clock24', ([v]) => { setClock24(rt, v !== 'off'); }, { label: "James's widgets: 24-hour clock (on or off)", params: true, effect: 'write', module: MODULE });
}

function jamesHasPanel(rt: AxfRuntime): boolean {
  return rt.settings.listTabs().some((t) => rt.settings.panelsIn(t.id).some((p) => p.id === SETTINGS_PANEL));
}

let applied: AxfRuntime | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/** Once the page is James's app: the commands, the settings section, the bar and its first check. */
export function applyHubWidgets(rt: AxfRuntime): void {
  registerActions(rt);
  if (!jamesHasPanel(rt)) {
    rt.settings.addPanel({ id: 'hub-widgets.settings', tab: FOLDER, title: 'Widgets', icon: 'layout', order: 10, module: MODULE, render: () => <HubWidgetsSettings /> });
  }
  if (applied === rt) return;
  applied = rt;
  set({ on: true });
  void check();
  if (timer) clearInterval(timer);
  timer = setInterval(() => void check(), CHECK_EVERY_MS);
  globalThis.addEventListener?.('online', () => void check());
  globalThis.addEventListener?.('offline', () => set({ vps: 'down', axhub: 'down' }));
  rt.terminal.log('libraries', "Widgets (James's hub): clock, date, server and axHub connection");
}

let watched: AxfRuntime | null = null;

/** On every install: in James's app now, or as soon as the page is marked as his. Anywhere else nothing happens. */
export function startHubWidgets(rt: AxfRuntime): void {
  if (typeof document === 'undefined') return;
  if (isJames()) { applyHubWidgets(rt); return; }
  if (watched === rt || typeof MutationObserver === 'undefined') return;
  watched = rt;
  const seen = new MutationObserver(() => {
    if (!isJames()) return;
    seen.disconnect();
    applyHubWidgets(rt);
  });
  seen.observe(document.documentElement, { attributes: true, attributeFilter: [APP_ATTR] });
}

/** For tests: stop the minute timer. */
export const stopHubWidgets = (): void => { if (timer) clearInterval(timer); timer = null; };
