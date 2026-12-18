/**
 * Status animations, the page's state: the server's answer (GET state), what the settings list shows (open row, focus,
 * the copied settings), the stylesheet every animation is drawn with (one <style> element, rewritten on every change so
 * changes apply live) and the capability `axf.status-animations@1` other plugins read through web/client.ts.
 */
import { useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { pluginFetch } from '@console/plugins';
import { ATTR, CONTRACT, OPTIONS, SURFACE_ATTR, buildCss, contributedItems, contributedPageItems, defaultRows, duplicates, sameAs, sectionKeys, summary, type Clip, type Global, type JumpTarget, type Section, type State, type Values } from './engine.ts';
import { CHANGE_EVENT, SERVICE, type AnimJump, type StatusAnimationsService } from './client.ts';

export const FOLDER = 'status-animations';
export const ID = 'ai.amberx.axf.console.status-animations';
export const TITLE = 'Status animations';
export const TAB = FOLDER;
const STYLE_ID = 'axp-status-animations-css';

interface Ui { open: string; focus: string; clip: Clip | null; playing: string; loaded: boolean; error: string }
let rt: AxfRuntime | null = null;
let state: State = { global: { ...CONTRACT.global }, statuses: defaultRows(), duplicates: [] };
let ui: Ui = { open: '', focus: '', clip: null, playing: '', loaded: false, error: '' };
const jumps = new Map<string, AnimJump>();
const subs = new Set<() => void>();
let version = 0;

export const getState = () => state;
export const getUi = () => ui;

function drawCss() {
  if (typeof document === 'undefined') return;
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.appendChild(el); }
  el.textContent = buildCss(state, ui.playing);
}

function bump() {
  version++;
  drawCss();
  subs.forEach((f) => f());
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
}
export const patchUi = (p: Partial<Ui>) => { ui = { ...ui, ...p }; bump(); };
export function useAnimations(): { state: State; ui: Ui } {
  useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => version);
  return { state, ui };
}

/* ---------------------------------------------------------------- the server */

const warn = (msg: string) => rt?.toast(msg, 'warning', TITLE);

async function call(path: string, body?: unknown): Promise<Record<string, unknown> | null> {
  try {
    const r = await pluginFetch(FOLDER, path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) {
      const d = (j.detail ?? j) as { error?: string } | string;
      warn(typeof d === 'string' ? d : d?.error ?? `The animations server answered ${r.status}.`);
      return null;
    }
    return j;
  } catch (e) {
    warn(`Couldn't reach the animations server: ${(e as Error).message}`);
    return null;
  }
}

export async function reload(): Promise<void> {
  const j = await call('state');
  if (!j) { patchUi({ error: 'Showing the shipped defaults: the server did not answer.' }); return; }
  state = { global: j.global as Global, statuses: j.statuses as State['statuses'], duplicates: (j.duplicates as State['duplicates']) ?? [] };
  ui = { ...ui, loaded: true, error: '' };
  bump();
}

/** Show a change at once (live), before the server has it. */
function local(id: string, patch: Partial<Values>) {
  state = { ...state, statuses: state.statuses.map((r) => (r.id === id ? { ...r, values: { ...r.values, ...patch }, changed: [...new Set([...r.changed, ...Object.keys(patch)])], inherits: r.inherits.filter((k) => !(k in patch)) } : r)) };
  state.duplicates = duplicates(state.statuses);
  bump();
}

const SIG = new Set<string>(CONTRACT.signature);
/** Refuses (with a warning) a pick that makes a status look exactly like another; nothing is sent then. */
function unique(id: string, patch: Partial<Values>): boolean {
  if (!Object.keys(patch).some((k) => SIG.has(k))) return true;
  const same = sameAs(state, id, patch);
  if (!same) return true;
  warn(`${labelOf(id)} would look exactly like ${same.label}: every status keeps its own animation. Change its animation, colour or still look too, or swap the two.`);
  return false;
}

export const labelOf = (id: string) => { const r = state.statuses.find((x) => x.id === id); return r ? `${r.label} (${r.group === 'step' ? 'step' : 'build'})` : id; };
export const known = (id: string) => state.statuses.some((r) => r.id === id);

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Change options of one status: shown at once, saved shortly after (sliders save once they stop moving). */
export function setValues(id: string, patch: Partial<Values>, wait = 0): boolean {
  if (!known(id)) { warn(`No status ${id}.`); return false; }
  if (!unique(id, patch)) return false;
  local(id, patch);
  const key = `${id}:${Object.keys(patch).join(',')}`;
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => { timers.delete(key); void call('set', { status: id, patch }).then(() => reload()); }, wait));
  return true;
}

/** An inherited option back to the global default. */
export const inherit = (id: string, key: keyof Values) => void call('set', { status: id, patch: { [key]: null } }).then(() => reload());

export function setGlobal(patch: Partial<Global>, wait = 0) {
  state = { ...state, global: { ...state.global, ...patch } };
  state = { ...state, statuses: state.statuses.map((r) => ({ ...r, values: { ...r.values, ...Object.fromEntries(Object.entries(patch).filter(([k]) => r.inherits.includes(k))) } })) };
  bump();
  clearTimeout(timers.get('global'));
  timers.set('global', setTimeout(() => { timers.delete('global'); void call('global', { patch }).then(() => reload()); }, wait));
}

export async function turn(id: string | 'all', how: 'on' | 'off' | 'flip') {
  const on = how === 'flip' ? undefined : how === 'on';
  if (id === 'all') { await call('on', on === undefined ? {} : { on }); return reload(); }
  const r = state.statuses.find((x) => x.id === id);
  if (!r) return warn(`No status ${id}.`);
  setValues(id, { on: on ?? !r.values.on });
}

export async function resetOne(id: string) { if (await call('reset', { status: id })) await reload(); }
export async function resetAll() { if (await call('reset', {})) await reload(); rt?.toast('Every status is back on its default animation.', 'success', TITLE); }

export async function swap(a: string, b: string) {
  if (!known(a) || !known(b)) return warn('Pick two statuses to swap.');
  if (await call('swap', { a, b })) { await reload(); rt?.toast(`Swapped ${labelOf(a)} and ${labelOf(b)}.`, 'success', TITLE); }
}

export async function apply(from: string, section: Section | 'all', to: string) {
  const targets = to === 'all' ? 'all' : to.split(',');
  const j = await call('apply', { from, section, to: targets });
  if (!j) return;
  await reload();
  const refused = (j.refused as { status: string; same?: string }[]) ?? [];
  const done = (j.applied as string[]) ?? [];
  rt?.toast(`${done.length ? `Applied to ${done.length} status${done.length === 1 ? '' : 'es'}.` : 'Nothing applied.'}${refused.length ? ` Skipped ${refused.map((r) => `${labelOf(r.status)} (would look like ${labelOf(r.same ?? '')})`).join(', ')}: every status keeps its own animation.` : ''}`, refused.length ? 'warning' : 'success', TITLE);
}

export async function preset(id: string, presetId: string) {
  const p = CONTRACT.presets.find((x) => x.id === presetId);
  if (!p) return warn(`No preset ${presetId}.`);
  const patch = { tint: 0, edge: false, bold: false, italic: false, dim: 0, ...p.values };
  if (!unique(id, patch)) return;
  if (await call('preset', { status: id, preset: presetId })) await reload();
}

export function copy(id: string) {
  const r = state.statuses.find((x) => x.id === id);
  if (!r) return;
  patchUi({ clip: { from: id, values: { ...r.values } } });
  rt?.toast(`Copied ${labelOf(id)}'s animation. Right-click another status → Paste.`, 'info', TITLE);
}

export function paste(id: string, section: Section | 'all') {
  const c = ui.clip;
  if (!c) return warn('Nothing copied yet: right-click a status → Copy settings.');
  setValues(id, Object.fromEntries(sectionKeys(section).map((k) => [k, c.values[k]])) as Partial<Values>);
}

let playTimer: ReturnType<typeof setTimeout> | undefined;
/** Plays a status's animation in its row (even with Live previews off) for a few cycles. */
export function preview(id: string) {
  if (!known(id)) return;
  open(id);
  clearTimeout(playTimer);
  patchUi({ playing: id });
  playTimer = setTimeout(() => patchUi({ playing: '' }), 6000);
}

/** Opens the settings at one status: its row expanded and in focus. */
export function open(id?: string) {
  rt?.dispatch(`settings.open:${TAB}`);
  if (id && known(id)) patchUi({ open: id, focus: id });
}
export const fold = (id: string) => patchUi({ open: ui.open === id ? '' : ui.open });

export const jumpTargets = (): JumpTarget[] => [...jumps.values()].map((j) => ({ id: j.id, label: j.label }));
export function jump(id: string, where: string) {
  const j = jumps.get(where) ?? [...jumps.values()][0];
  if (!j) return warn('No page has said where statuses show yet.');
  j.jump(id);
}

/* ---------------------------------------------------------------- what other plugins read */

const service: StatusAnimationsService = {
  version: 1,
  statuses: () => state.statuses.map((r) => ({ id: r.id, label: r.label, group: r.group, on: state.global.on && r.values.on, summary: summary(r.values) })),
  attrs: (status, surface) => ({ [ATTR]: status, [SURFACE_ATTR]: surface }),
  items: (status) => contributedItems(status, known(status)),
  pageItems: () => contributedPageItems(),
  open: (status) => open(status),
  registerJump: (j) => { jumps.set(j.id, j); bump(); return () => { if (jumps.get(j.id) === j) { jumps.delete(j.id); bump(); } }; },
  declareStatuses: (list) => {
    const fresh = (list ?? []).filter((s) => s && typeof s.id === 'string' && !known(s.id));
    if (fresh.length) void call('statuses', { statuses: fresh }).then(() => reload());
  },
};

const services = () => ((globalThis as { __axfWebServices?: Record<string, unknown> }).__axfWebServices ??= {});

export function start(runtime: AxfRuntime) {
  rt = runtime;
  services()[SERVICE] = service;
  drawCss();
  void reload();
}

/** Takes the capability and the stylesheet away (the plugin is being turned off or removed): nothing is left behind. */
export function stop() {
  const s = services();
  if (s[SERVICE] === service) delete s[SERVICE];
  if (typeof document !== 'undefined') document.getElementById(STYLE_ID)?.remove();
  jumps.clear();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** A value typed or said as text → the option's kind ("on", "120", "pulse"). */
export function parseValue(key: string, raw: string): unknown {
  const o = OPTIONS.find((x) => x.id === key);
  if (key === 'on' || key === 'preview' || o?.kind === 'bool') return /^(on|true|yes|1)$/i.test(raw);
  if (o?.kind === 'range') return raw === 'inherit' || raw === 'default' ? null : Number(raw);
  return raw;
}
