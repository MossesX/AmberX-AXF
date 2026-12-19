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
import type { MenuItem, SettingSpec } from '@console/axf/core';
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

/** `open` = a setting no menu item can change in place (text, colour, a list…): the menu links to its settings screen. */
export type QuickKind = 'switch' | 'number' | 'pick' | 'open';
/** The picker's categories: every settings screen Build Studio uses, in this order (an open list). */
export type QuickGroup = 'Build Studio' | 'Orchestrator' | 'Plan Studio' | 'Rules' | 'Plugin' | 'Pipeline';
export const QUICK_GROUPS: { id: QuickGroup; icon: string; about: string }[] = [
  { id: 'Build Studio', icon: 'hammer', about: 'Build Studio\'s own settings tab (Settings → Plugins → Build Studio).' },
  { id: 'Orchestrator', icon: 'layers', about: 'The brake, builds at once, step slots, the step time cap and the loop check.' },
  { id: 'Plan Studio', icon: 'branch', about: 'How the plans list is shown.' },
  { id: 'Rules', icon: 'shield', about: 'The rules every build reads.' },
  { id: 'Plugin', icon: 'package', about: 'Settings Build Studio adds to other settings screens.' },
  { id: 'Pipeline', icon: 'shuffle', about: 'The settings of the pipeline plugin answering now.' },
];
export type QuickValue = boolean | number | string;
export interface QuickSetting {
  id: string; label: string; icon: string; kind: QuickKind;
  /** where it lives (the picker groups by it) */
  group: QuickGroup;
  /** one line for the picker (a registered setting's description) */
  about?: string;
  /** the value now; null = not known yet (the state hasn't loaded), the item is left out */
  value: (v: QuickView) => QuickValue | null;
  /** numbers: the range; pickers: the choices (and how each reads) */
  range?: (v: QuickView) => { min: number; max: number } | null;
  choices?: (v: QuickView) => (number | string)[];
  choiceLabel?: (c: number | string) => string;
  unit?: string;
  /** the command that sets it to `to` (`open`: the command that opens its settings screen) */
  set: (to: QuickValue) => string;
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
  { id: 'queue-limit', label: 'Queue limit', icon: 'list', kind: 'pick', group: 'Orchestrator',
    value: (v) => v.control?.queueLimit?.limit ?? null, choices: (v) => v.control?.queueLimit?.choices ?? [], set: (n) => act('queue-limit', Number(n)) },
  loop('repeats', 'Loop check: repeats', ''),
  loop('errors', 'Loop check: errors', ''),
  loop('stallMinutes', 'Loop check: stalled for', 'min'),
  { id: 'by-app', label: 'Plans by app', icon: 'box', kind: 'switch', group: 'Plan Studio',
    value: (v) => v.byApp, set: (on) => act('by-app', on ? 'on' : 'off') },
  { id: 'rules-show-off', label: 'List the rules that are off', icon: 'shield', kind: 'switch', group: 'Rules',
    value: (v) => v.showOff, set: (on) => act('rules-show-off', on ? 'on' : 'off') },
];

/**
 * Every setting registered on a settings screen Build Studio uses, read from the settings registry each time (so a
 * setting added later shows up in the picker and the menu on its own). Ids are `set:<key>`; each changes through the
 * console's `settings.set:<key>:<value>` command, or opens its screen when no menu item can change it in place.
 */
export const SET_PREFIX = 'set:';
export interface SettingsSource {
  /** every registered group, wherever it sits */
  groups: { id: string; label: string; tab?: string; module?: string; settings: SettingSpec[] }[];
  /** Build Studio's settings tab and its sub-tabs */
  tabs: string[];
  /** the plugin providing build-pipeline@1 now ('' / 'none' = none) */
  pipeline?: string;
  /** a setting's value now */
  get: (key: string) => unknown;
}
const FOLDER = 'build-studio';
function categoryOf(g: SettingsSource['groups'][number], src: SettingsSource): QuickGroup | null {
  const tab = g.tab ?? 'general';
  const pipe = src.pipeline && src.pipeline !== 'none' ? src.pipeline : '';
  if (src.tabs.includes(tab)) return 'Build Studio';
  if (pipe && (tab === pipe || g.module === pipe)) return 'Pipeline';
  if (g.module === FOLDER) return 'Plugin';
  return null;
}
export function registryQuick(src: SettingsSource): QuickSetting[] {
  const out: QuickSetting[] = [];
  const seen = new Set<string>();
  for (const g of src.groups) {
    const group = categoryOf(g, src);
    if (!group) continue;
    const tab = g.tab ?? 'general';
    for (const sp of g.settings) {
      if (sp.kind === 'section' || seen.has(sp.key)) continue;
      seen.add(sp.key);
      const base = { id: SET_PREFIX + sp.key, label: sp.label, icon: sp.icon || 'settings', group, about: sp.description || g.label };
      const now = () => src.get(sp.key);
      const setTo = (to: QuickValue) => `settings.set:${sp.key}:${String(to)}`;
      if (sp.kind === 'toggle') out.push({ ...base, kind: 'switch', value: () => now() === true, set: setTo });
      else if ((sp.kind === 'number' || sp.kind === 'slider') && typeof sp.min === 'number' && typeof sp.max === 'number' && (sp.step ?? 1) === 1) {
        const { min, max } = sp as { min: number; max: number };
        out.push({ ...base, kind: 'number', value: () => { const n = Number(now()); return Number.isFinite(n) ? n : null; }, range: () => ({ min, max }), set: setTo });
      } else if (sp.kind === 'choice' && sp.options?.length) {
        const opts = sp.options;
        out.push({ ...base, kind: 'pick', value: () => (now() === null || now() === undefined ? null : String(now())), choices: () => opts.map((o) => o.value),
          choiceLabel: (c) => opts.find((o) => o.value === String(c))?.label ?? String(c), set: setTo });
      } else out.push({ ...base, kind: 'open', value: () => true, set: () => `settings.open:${tab}` });
    }
  }
  return out;
}

/** Where the registered settings come from (api.ts binds the runtime's registry; tests and a page with none: nothing). */
let live: (() => QuickSetting[]) | null = null;
export const bindQuickSource = (src: (() => QuickSetting[]) | null) => { live = src; };
/** Every setting the picker offers now: Build Studio's own controls, then everything registered on its screens. */
export const allQuick = (): QuickSetting[] => [...QUICK, ...(live?.() ?? [])];
export const quickById = (id: string) => QUICK.find((q) => q.id === id) ?? (id.startsWith(SET_PREFIX) ? live?.().find((q) => q.id === id) : undefined);
/** A pick can be kept: one of Build Studio's own, or a registered setting (kept even while its plugin is off). */
const keepable = (id: string) => !!QUICK.find((q) => q.id === id) || (id.startsWith(SET_PREFIX) && id.length > SET_PREFIX.length);

/** The picked ids as stored (unknown ones dropped, no repeats); nothing stored yet = the default. */
export function pickedQuick(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [...QUICK_DEFAULT];
  return [...new Set(stored.map(String))].filter(keepable);
}
/** Check or uncheck one in the picker (a new one goes last, so the menu keeps the order things were picked in). */
export function nextPicked(picked: string[], id: string, on?: boolean): string[] {
  if (!keepable(id)) return picked;
  const has = picked.includes(id);
  const want = on ?? !has;
  return want ? (has ? picked : [...picked, id]) : picked.filter((x) => x !== id);
}

const item = (id: string, label: string, icon: string, action: string): MenuItem => ({ id, label, icon, action });
const sep = (id: string): MenuItem => ({ id, separator: true });
const show = (n: number | string, unit?: string) => `${n}${unit ? ` ${unit}` : ''}`;

/** One quick setting as menu entries: a switch is one item, a number or a picker a submenu of the values it can take. */
export function quickEntry(q: QuickSetting, v: QuickView): MenuItem[] {
  const now = q.value(v);
  if (now === null) return [];
  const id = `q-${q.id}`;
  if (q.kind === 'switch') return [item(id, `${q.label}: ${now ? 'on' : 'off'}`, now ? 'check' : 'minus', q.set(!now))];
  if (q.kind === 'open') return [item(id, `${q.label}…`, q.icon, q.set(true))];
  const n = Number(now);
  let opts: MenuItem[] = [];
  if (q.kind === 'number') {
    const r = q.range?.(v);
    if (!r) return [];
    const steps = [...(n < r.max ? [item(`${id}-more`, `One more (${n + 1})`, 'plus', q.set(n + 1))] : []), ...(n > r.min ? [item(`${id}-less`, `One less (${n - 1})`, 'minus', q.set(n - 1))] : [])];
    const others = r.max - r.min <= 12 ? Array.from({ length: r.max - r.min + 1 }, (_, i) => r.min + i).filter((x) => x !== n && Math.abs(x - n) > 1) : [];
    opts = [...steps, ...(steps.length && others.length ? [sep(`${id}-sep`)] : []), ...others.map((x) => item(`${id}-${x}`, show(x, q.unit), q.icon, q.set(x)))];
  } else {
    const name = (x: number | string) => (q.choiceLabel ? q.choiceLabel(x) : show(x, q.unit));
    opts = (q.choices?.(v) ?? []).filter((x) => String(x) !== String(now)).map((x) => item(`${id}-${x}`, name(x), q.icon, q.set(x)));
    return opts.length ? [{ id, label: `${q.label}: ${name(typeof now === 'number' ? now : String(now))}`, icon: q.icon, items: opts }] : [];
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
