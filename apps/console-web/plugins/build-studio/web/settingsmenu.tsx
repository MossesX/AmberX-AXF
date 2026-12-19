/**
 * The Settings submenu on every Build Studio right-click / long-press menu (Brett, Dec 19 2026):
 *
 *   1. the quick settings Brett checked in the picker, each changeable right there: a switch flips in one tap, a number
 *      opens One more / One less and its other values, a picker opens its other choices;
 *   2. a divider, then a link to each settings screen Build Studio uses (its own settings tab, the Orchestrator's brake
 *      and slots, the plans (Plan Studio), the rules, its Plugin Manager entry, the pipeline plugin's settings);
 *   3. always last: Customize menu, which opens the picker dialog.
 *
 * Pure data (no runtime, no React): ctxmenu.tsx feeds it the live state and the picked ids; test.mts runs it as is. Every
 * item is a registered action, so each is also a console-control@1 command (REST, MCP, `axf console`, voice).
 */
import type { MenuItem } from '@console/axf/core';
import type { PipelineControl } from './pipeline';

/** The picker dialog (page.tsx QuickSettingsDialog) and the settings key that holds what was checked, in order. */
export const QUICK_DIALOG = 'build-studio.quick-settings';
export const QUICK_KEY = 'build-studio.menu.quick';
/** What the menu shows before anything was picked. */
export const QUICK_DEFAULT = ['pipeline-paused', 'builds-at-once', 'step-slots', 'step-cap'];

/** What the menu reads to draw the quick settings (a slice of the page's store; ctxmenu.tsx passes getStore()). */
export interface QuickView {
  tab: string;
  control?: PipelineControl;
  showOff: boolean;
  byApp: boolean;
  /** the pipeline adapter answering now (state.pipeline: its id is the plugin providing build-pipeline@1; `none` = off) */
  pipeline?: { id: string; label?: string };
}

export type QuickKind = 'switch' | 'number' | 'pick';
export interface QuickSetting {
  id: string; label: string; icon: string; kind: QuickKind;
  /** where it lives (the picker groups by it) */
  group: 'Orchestrator' | 'Plans' | 'Rules';
  /** the value now; null = not known yet (the state hasn't loaded), the item is left out */
  value: (v: QuickView) => boolean | number | null;
  /** numbers: the range; pickers: the choices */
  range?: (v: QuickView) => { min: number; max: number } | null;
  choices?: (v: QuickView) => number[];
  unit?: string;
  /** the command that sets it to `to` */
  set: (to: boolean | number) => string;
}

const enc = encodeURIComponent;
const act = (verb: string, ...args: (string | number)[]) => `build-studio.${verb}${args.length ? ':' + args.map((a) => enc(String(a))).join(':') : ''}`;
const loop = (k: 'repeats' | 'errors' | 'stallMinutes', label: string, unit: string): QuickSetting => ({
  id: `loop-${k === 'stallMinutes' ? 'stall' : k}`, label, icon: 'refresh', kind: 'pick', group: 'Orchestrator', unit,
  value: (v) => v.control?.loopCheck?.[k] ?? null, choices: (v) => v.control?.loopCheck?.limits[k]?.choices ?? [],
  set: (n) => act('loop-check', k, Number(n)),
});

/** Every setting the picker offers (an open list: a new one is one more entry). */
export const QUICK: QuickSetting[] = [
  { id: 'pipeline-paused', label: 'Pipeline paused', icon: 'pause', kind: 'switch', group: 'Orchestrator',
    value: (v) => (v.control ? !!v.control.paused : null), set: (on) => (on ? act('pipeline-pause') : act('pipeline-resume')) },
  { id: 'builds-at-once', label: 'Builds at once', icon: 'layers', kind: 'number', group: 'Orchestrator',
    value: (v) => v.control?.cap ?? null, range: (v) => (v.control ? { min: v.control.capMin, max: v.control.capMax } : null), set: (n) => act('builds-at-once', Number(n)) },
  { id: 'step-slots', label: 'Step slots', icon: 'layers', kind: 'number', group: 'Orchestrator',
    value: (v) => v.control?.stepSlots?.total ?? null, range: (v) => (v.control?.stepSlots ? { min: v.control.stepSlots.min, max: v.control.stepSlots.max } : null), set: (n) => act('step-slots', Number(n)) },
  { id: 'step-cap', label: 'Step time cap', icon: 'clock', kind: 'pick', group: 'Orchestrator', unit: 'min',
    value: (v) => v.control?.stepCap?.minutes ?? null, choices: (v) => v.control?.stepCap?.choices ?? [], set: (n) => act('step-cap', Number(n)) },
  loop('repeats', 'Loop check: repeats', ''),
  loop('errors', 'Loop check: errors', ''),
  loop('stallMinutes', 'Loop check: stalled for', 'min'),
  { id: 'by-app', label: 'Plans by app', icon: 'box', kind: 'switch', group: 'Plans',
    value: (v) => v.byApp, set: (on) => act('by-app', on ? 'on' : 'off') },
  { id: 'rules-show-off', label: 'List the rules that are off', icon: 'shield', kind: 'switch', group: 'Rules',
    value: (v) => v.showOff, set: (on) => act('rules-show-off', on ? 'on' : 'off') },
];
export const quickById = (id: string) => QUICK.find((q) => q.id === id);

/** The picked ids as stored (unknown ones dropped, no repeats); nothing stored yet = the default. */
export function pickedQuick(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [...QUICK_DEFAULT];
  return [...new Set(stored.map(String))].filter((id) => !!quickById(id));
}
/** Check or uncheck one in the picker (a new one goes last, so the menu keeps the order things were picked in). */
export function nextPicked(picked: string[], id: string, on?: boolean): string[] {
  if (!quickById(id)) return picked;
  const has = picked.includes(id);
  const want = on ?? !has;
  return want ? (has ? picked : [...picked, id]) : picked.filter((x) => x !== id);
}

const item = (id: string, label: string, icon: string, action: string): MenuItem => ({ id, label, icon, action });
const sep = (id: string): MenuItem => ({ id, separator: true });
const show = (n: number, unit?: string) => `${n}${unit ? ` ${unit}` : ''}`;

/** One quick setting as menu entries: a switch is one item, a number or a picker a submenu of the values it can take. */
export function quickEntry(q: QuickSetting, v: QuickView): MenuItem[] {
  const now = q.value(v);
  if (now === null) return [];
  const id = `q-${q.id}`;
  if (q.kind === 'switch') return [item(id, `${q.label}: ${now ? 'on' : 'off'}`, now ? 'check' : 'minus', q.set(!now))];
  const n = Number(now);
  let opts: MenuItem[] = [];
  if (q.kind === 'number') {
    const r = q.range?.(v);
    if (!r) return [];
    const steps = [...(n < r.max ? [item(`${id}-more`, `One more (${n + 1})`, 'plus', q.set(n + 1))] : []), ...(n > r.min ? [item(`${id}-less`, `One less (${n - 1})`, 'minus', q.set(n - 1))] : [])];
    const others = r.max - r.min <= 12 ? Array.from({ length: r.max - r.min + 1 }, (_, i) => r.min + i).filter((x) => x !== n && Math.abs(x - n) > 1) : [];
    opts = [...steps, ...(steps.length && others.length ? [sep(`${id}-sep`)] : []), ...others.map((x) => item(`${id}-${x}`, show(x, q.unit), q.icon, q.set(x)))];
  } else {
    opts = (q.choices?.(v) ?? []).filter((x) => x !== n).map((x) => item(`${id}-${x}`, show(x, q.unit), q.icon, q.set(x)));
  }
  return opts.length ? [{ id, label: `${q.label}: ${show(n, q.unit)}`, icon: q.icon, items: opts }] : [];
}

/** The settings screens Build Studio uses (the tab already on screen is left out: it is where the menu opened). */
export function screenLinks(v: QuickView): MenuItem[] {
  const tab = (id: string, label: string, icon: string) => (v.tab === id ? [] : [item(`s-${id}`, label, icon, act('tab', id))]);
  return [
    item('s-build-studio', 'Build Studio settings', 'hammer', 'settings.open:build-studio'),
    ...tab('orchestrator', 'Orchestrator: brake, slots and time cap', 'layers'),
    ...tab('plans', 'Plan Studio: plans and their filters', 'branch'),
    ...tab('rules', 'Rules every build reads', 'shield'),
    item('s-plugin', 'Plugin: Build Studio in the Plugin Manager', 'package', 'plugin-manager.open:build-studio'),
    // the plugin providing build-pipeline@1 (never named here); none on = the Plugins tab, where one is switched on
    v.pipeline && v.pipeline.id !== 'none' ? item('s-pipeline', `Pipeline: ${v.pipeline.label || v.pipeline.id} settings`, 'shuffle', `plugin.settings.open:${enc(v.pipeline.id)}`)
      : item('s-pipeline', 'Pipeline: switch one on in Plugins', 'shuffle', 'settings.open:plugins'),
  ];
}

/** The whole Settings submenu: picked quick settings, a divider, the screens, a divider, Customize menu (always). */
export function settingsSubmenu(v: QuickView, picked: string[]): MenuItem {
  const quick = picked.flatMap((id) => { const q = quickById(id); return q ? quickEntry(q, v) : []; });
  return {
    id: 'settings', label: 'Settings', icon: 'settings',
    items: [...quick, ...(quick.length ? [sep('settings-sep-1')] : []), ...screenLinks(v), sep('settings-sep-2'),
      item('customize', 'Customize menu…', 'sliders', act('quick-settings'))],
  };
}
