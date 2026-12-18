/**
 * Status animations, the pure part (no React, no DOM): the contract (../defaults.json), a status's values → CSS, the
 * "no two statuses look the same" check, and the right-click menus. The server keeps the saved values and answers the
 * effective ones; this file draws them. Every colour, size and duration in the CSS is a theme token: colours are
 * `--fx-<tone>` mixed with `--fx-opacity-*`, sizes `--fx-space` / `--fx-border-w`, durations multiples of
 * `--fx-anim-sweep-dur` (which follows the theme's motion and drops to zero under reduced motion). Motion sits inside
 * `prefers-reduced-motion: no-preference` and stops under the framework's own reduced-motion mark; the console's
 * Animations switch (Settings → Appearance → Display) stops it too (`animation: none !important` on the look scope).
 */
import contract from '../defaults.json' with { type: 'json' };

export type Surface = 'badge' | 'dialog' | 'grid';
export type Section = 'motion' | 'look' | 'still' | 'where';
export interface Values {
  on: boolean; effect: string; speed: number; easing: string; delay: number; repeat: number; direction: string;
  tone: string; intensity: number; glow: boolean; glowTone: string;
  tint: number; edge: boolean; bold: boolean; italic: boolean; dim: number;
  badge: boolean; dialog: boolean; grid: boolean;
}
export interface Row { id: string; label: string; group: string; from: string; values: Values; changed: string[]; inherits: string[] }
export interface Global { on: boolean; preview: boolean; speed: number; easing: string; delay: number; repeat: number; direction: string; intensity: number; glow: boolean; glowTone: string; badge: boolean; dialog: boolean; grid: boolean }
export interface Option { id: keyof Values; label: string; section: Section; kind: 'enum' | 'range' | 'bool'; list?: string; min?: number; max?: number; step?: number; inherit?: boolean; help?: string }
export interface Named { id: string; label: string; help?: string; moves?: boolean }
export interface Preset { id: string; label: string; values: Partial<Values> }
export interface State { global: Global; statuses: Row[]; duplicates: [string, string][] }
export interface MenuItem { id: string; label?: string; icon?: string; action?: string; items?: MenuItem[]; separator?: boolean }

export const CONTRACT = contract as unknown as {
  effects: Named[]; tones: Named[]; easings: Named[]; directions: Named[]; surfaces: Named[]; sections: Named[]; groups: Named[];
  options: Option[]; signature: (keyof Values)[]; global: Global; presets: Preset[];
  statuses: Record<string, Partial<Values> & { label: string; group: string; from?: string }>;
};
export const OPTIONS = CONTRACT.options;
export const SECTIONS = CONTRACT.sections as (Named & { id: Section })[];
export const SURFACES = CONTRACT.surfaces as (Named & { id: Surface })[];
export const GLOW_TONES: Named[] = [{ id: 'same', label: 'Same as the colour' }, ...CONTRACT.tones];
export const LISTS: Record<string, Named[]> = { effects: CONTRACT.effects, tones: CONTRACT.tones, easings: CONTRACT.easings, directions: CONTRACT.directions, glowTones: GLOW_TONES };
export const PRESETS = CONTRACT.presets;
export const label = (list: string, id: string) => LISTS[list]?.find((x) => x.id === id)?.label ?? id;
export const moves = (effect: string) => CONTRACT.effects.find((e) => e.id === effect)?.moves === true;
export const sectionKeys = (s: Section | 'all'): (keyof Values)[] => (s === 'all' ? ['on', ...OPTIONS.map((o) => o.id)] : OPTIONS.filter((o) => o.section === s).map((o) => o.id));

/* ---------------------------------------------------------------- every status its own animation */

export const signature = (v: Partial<Values>) => CONTRACT.signature.map((k) => `${k}=${String(v[k])}`).join('|');

/** The status another one already looks exactly like (same signature), if any; `patch` is a change not yet saved. */
export function sameAs(state: State, id: string, patch: Partial<Values> = {}): Row | null {
  const me = state.statuses.find((r) => r.id === id);
  if (!me) return null;
  const sig = signature({ ...me.values, ...patch });
  return state.statuses.find((r) => r.id !== id && signature(r.values) === sig) ?? null;
}

/** Statuses whose signatures repeat ([first, again] pairs); empty means every status is its own. */
export function duplicates(rows: Row[]): [string, string][] {
  const seen = new Map<string, string>();
  const out: [string, string][] = [];
  for (const r of rows) { const s = signature(r.values); const f = seen.get(s); if (f) out.push([f, r.id]); else seen.set(s, r.id); }
  return out;
}

/** Shipped defaults → rows (what the page shows before the server answers, and what the tests check). */
export function defaultRows(): Row[] {
  const g = CONTRACT.global;
  return Object.entries(CONTRACT.statuses).map(([id, d]) => {
    const v = { on: true, ...Object.fromEntries(OPTIONS.map((o) => [o.id, (d as Record<string, unknown>)[o.id] ?? (g as unknown as Record<string, unknown>)[o.id]])) } as unknown as Values;
    return { id, label: d.label, group: d.group, from: d.from ?? '', values: v, changed: [], inherits: OPTIONS.filter((o) => o.inherit && !(o.id in d)).map((o) => o.id) };
  });
}

/* ---------------------------------------------------------------- CSS */

export const ATTR = 'data-axf-anim';
export const SURFACE_ATTR = 'data-axf-anim-on';
export const PREVIEW_ATTR = 'data-axp-sa-preview';
const PREFIX = 'axp-sa';
const n = (v: number) => String(Math.round(v * 1000) / 1000);
const SPACE = (k: number) => `calc(var(--fx-space) * ${n(k)})`;
const LINE = (k: number) => `calc(var(--fx-border-w) * ${n(k)})`;
/** A tone at `f` (0..1) of the theme's muted opacity, mixed into transparent: never a fixed percentage. */
const mixOf = (tone: string, f: number) => `color-mix(in srgb, var(--fx-${tone}) calc(var(--fx-opacity-muted) * ${n(Math.max(0, Math.min(1, f)) * 100)}%), transparent)`;
export const selector = (status: string, surface: Surface) => `[${ATTR}="${status}"][${SURFACE_ATTR}="${surface}"]`;
export const previewSelector = (status: string) => `[${PREVIEW_ATTR}="${status}"]`;
const frameName = (status: string, where: string) => `${PREFIX}-${where}-${status.replace(/[^a-z0-9-]/g, '-')}`;
const EASE: Record<string, string> = { theme: 'var(--fx-anim-ease)', pop: 'var(--fx-anim-pop-ease)', steps: 'steps(4, end)' };

type Frames = Record<string, string[]>;
export interface Drawn { still: string[]; moving: string[]; frames: Frames; duration: number; timing: string }

/** One status's values as declarations: its still look, what is added while it moves, its keyframes and base duration. */
export function draw(v: Values): Drawn {
  const tone = v.tone;
  const s = v.intensity / 100;
  const mix = (f: number) => mixOf(tone, f);
  const still: string[] = [];
  const shadows: string[] = [];
  if (v.tint > 0) shadows.push(`inset 0 0 0 100vmax ${mix(v.tint / 100)}`);
  if (v.edge) shadows.push(`inset ${LINE(3)} 0 0 var(--fx-${tone})`);
  if (v.glow) shadows.push(`0 0 ${SPACE(0.75)} ${mixOf(v.glowTone === 'same' ? tone : v.glowTone, 0.4 + 0.6 * s)}`);
  if (shadows.length) still.push(`box-shadow: ${shadows.join(', ')}`);
  if (v.bold) still.push('font-weight: bolder');
  if (v.italic) still.push('font-style: italic');
  const rest = 1 - v.dim / 100;
  if (v.dim > 0) still.push(`opacity: ${n(rest)}`);

  const shadow = (...own: string[]) => `box-shadow: ${[...own, ...shadows].join(', ')}`;
  const fill = (f: number) => `inset 0 0 0 100vmax ${mix(f)}`;
  const moving: string[] = [];
  let frames: Frames = {};
  let duration = 2.5;
  let timing = '';
  const beat = (at: (k: number) => string, peaks: [string, number][], rests: string) => { frames = { [rests]: [at(0)] }; for (const [pct, k] of peaks) frames[pct] = [at(k)]; };
  switch (v.effect) {
    case 'pulse': frames = { '0%, 100%': [shadow(fill(0))], '50%': [shadow(fill(0.7 * s))] }; duration = 3; break;
    case 'blink': frames = { '0%, 100%': [`opacity: ${n(rest)}`], '50%': [`opacity: ${n(rest * (1 - 0.75 * s))}`] }; break;
    case 'breathe': frames = { '0%, 100%': [`opacity: ${n(rest)}`, shadow(fill(0.15 * s))], '50%': [`opacity: ${n(rest * (1 - 0.4 * s))}`, shadow(fill(0.45 * s))] }; duration = 5; break;
    case 'glow': frames = { '0%, 100%': [shadow(`inset 0 0 ${SPACE(2)} ${mix(0)}`)], '50%': [shadow(`inset 0 0 ${SPACE(2)} ${mix(s)}`)] }; duration = 3; break;
    case 'ring': frames = { '0%': [shadow(`0 0 0 0 ${mix(s)}`)], '70%, 100%': [shadow(`0 0 0 ${SPACE(0.75)} ${mix(0)}`)] }; timing = 'ease-out'; break;
    case 'edge': frames = { '0%, 100%': [shadow(`inset ${LINE(4)} 0 0 ${mix(0.2)}`)], '50%': [shadow(`inset ${LINE(4)} 0 0 ${mix(s)}`)] }; break;
    case 'flash': beat((k) => shadow(fill(0.75 * s * k)), [['10%', 1], ['20%', 0], ['30%', 1]], '0%, 40%, 100%'); duration = 4; break;
    case 'heartbeat': beat((k) => shadow(fill(0.7 * s * k)), [['8%', 1], ['16%', 0.15], ['24%', 0.7]], '0%, 40%, 100%'); duration = 3; break;
    case 'sweep':
      moving.push(`background-image: linear-gradient(90deg, transparent, ${mix(0.9 * s)}, transparent)`, 'background-size: 60% 100%', 'background-repeat: no-repeat');
      frames = { '0%': ['background-position: -150% 0'], '100%': ['background-position: 250% 0'] }; duration = 5; break;
    case 'shimmer':
      moving.push(`background-image: linear-gradient(110deg, transparent 40%, ${mix(s)} 50%, transparent 60%)`, 'background-size: 200% 100%', 'background-repeat: no-repeat');
      frames = { '0%': ['background-position: 120% 0'], '100%': ['background-position: -20% 0'] }; duration = 3; break;
    case 'fill':
      moving.push(`background-image: linear-gradient(90deg, ${mix(0.55 * s)}, ${mix(0.55 * s)})`, 'background-repeat: no-repeat');
      frames = { '0%': ['background-size: 0% 100%'], '85%, 100%': ['background-size: 100% 100%'] }; duration = 6; break;
    case 'stripes':
      moving.push(`background-image: repeating-linear-gradient(135deg, ${mix(0.5 * s)} 0, ${mix(0.5 * s)} ${SPACE(1)}, transparent ${SPACE(1)}, transparent ${SPACE(2)})`, `background-size: ${SPACE(2.8284)} 100%`);
      frames = { '0%': ['background-position: 0 0'], '100%': [`background-position: ${SPACE(2.8284)} 0`] }; duration = 1.5; break;
    case 'shake': {
      const a = SPACE(0.6 * s);
      frames = { '0%, 84%, 100%': ['transform: translateX(0)'], '87%, 93%': [`transform: translateX(calc(${a} * -1))`], '90%, 96%': [`transform: translateX(${a})`] }; duration = 6; break;
    }
    case 'bob': frames = { '0%, 100%': ['transform: translateY(0)'], '50%': [`transform: translateY(calc(${SPACE(0.4 * s)} * -1))`] }; break;
    case 'underline':
      moving.push('text-decoration-line: underline', `text-decoration-thickness: ${LINE(2)}`, `text-underline-offset: ${LINE(3)}`);
      frames = { '0%, 100%': [`text-decoration-color: ${mix(0)}`], '50%': [`text-decoration-color: ${mix(s)}`] }; duration = 3; break;
    default:
  }
  return { still, moving, frames, duration, timing };
}

const rule = (sel: string, decls: string[]) => (decls.length ? `${sel} { ${decls.join('; ')}; }` : '');

/** The `animation` value for a status (duration from the theme's motion, scaled by speed; delay a share of one cycle). */
export function animation(v: Values, name: string, d: Drawn = draw(v)): string {
  const dur = `calc(var(--fx-anim-sweep-dur) * ${n((d.duration * 100) / Math.max(1, v.speed))})`;
  const delay = v.delay ? ` calc(var(--fx-anim-sweep-dur) * ${n((d.duration * v.delay) / Math.max(1, v.speed))})` : '';
  const ease = v.easing === 'theme' && d.timing ? d.timing : EASE[v.easing] ?? v.easing;
  return `${name} ${dur} ${ease}${delay} ${v.repeat > 0 ? v.repeat : 'infinite'} ${v.direction} both`;
}

/** One status's look on one selector: the still look, then (with `play`) its motion, which reduced motion stops. */
export function statusCss(v: Values, sel: string, name: string, play = true): string {
  const d = draw(v);
  const out = [rule(sel, d.still)];
  if (!play || !Object.keys(d.frames).length) return out.filter(Boolean).join('\n');
  const keyframes = `@keyframes ${name} { ${Object.entries(d.frames).map(([at, decls]) => `${at} { ${decls.join('; ')}; }`).join(' ')} }`;
  out.push(`@media (prefers-reduced-motion: no-preference) {\n${rule(sel, [...d.moving, `animation: ${animation(v, name, d)}`])}\n${keyframes}\n}`);
  const off = d.moving.filter((x) => x.startsWith('background-image:') || x.startsWith('text-decoration-line:')).map((x) => `${x.split(':')[0]}: none`);
  out.push(rule(`[data-fx-motion='reduced'] ${sel}`, ['animation: none', ...off]));
  return out.filter(Boolean).join('\n');
}

/**
 * The whole stylesheet: every status on every surface it plays on (only while it and the whole set are on), then the
 * live previews of the settings list (always the still look; motion only with Live previews on, or for `force`: the
 * status being previewed right now).
 */
export function buildCss(state: State, force = ''): string {
  const out: string[] = ['/* status-animations@1: generated from each status\'s animation; every value is a theme token */'];
  for (const r of state.statuses) {
    if (state.global.on && r.values.on) {
      for (const s of SURFACES) if (r.values[s.id]) out.push(statusCss(r.values, selector(r.id, s.id), frameName(r.id, s.id)));
    }
    out.push(statusCss(r.values, previewSelector(r.id), frameName(r.id, 'preview'), r.id === force || (state.global.preview && r.values.on && state.global.on)));
  }
  return out.filter(Boolean).join('\n');
}

/** A short line for a status row: the animation, its colour and pace. */
export function summary(v: Values): string {
  const still = [v.tint ? `tint ${v.tint}%` : '', v.edge ? 'edge bar' : '', v.bold ? 'bold' : '', v.italic ? 'italic' : '', v.dim ? `dim ${v.dim}%` : '', v.glow ? 'glow' : ''].filter(Boolean);
  const motion = moves(v.effect) ? `${label('effects', v.effect)} · ${v.speed}%${v.direction !== 'normal' ? ` · ${label('directions', v.direction).toLowerCase()}` : ''}` : 'Still';
  return [motion, label('tones', v.tone), ...still].join(' · ');
}

/* ---------------------------------------------------------------- the right-click menu of a status row */

const enc = encodeURIComponent;
export const act = (verb: string, ...args: (string | number)[]) => `status-animations.${verb}${args.length ? ':' + args.map((a) => enc(String(a))).join(':') : ''}`;
const item = (id: string, labelText: string, icon: string, action: string): MenuItem => ({ id, label: labelText, icon, action });
const sub = (id: string, labelText: string, icon: string, items: MenuItem[]): MenuItem[] => (items.length ? [{ id, label: labelText, icon, items }] : []);
function groups(...gs: MenuItem[][]): MenuItem[] {
  const out: MenuItem[] = [];
  gs.filter((g) => g.length).forEach((g, i) => { if (i) out.push({ id: `sep-${i}`, separator: true }); out.push(...g); });
  return out;
}

export interface Clip { from: string; values: Values }
export interface JumpTarget { id: string; label: string }

/**
 * Only what works on the row that was clicked: preview, open or fold it, on / off, copy, paste (when something is
 * copied from another status), apply a section to other statuses, swap, take a preset no other status already looks
 * like, reset (this one only when changed), and jump to where it shows (only places another plugin registered).
 */
export function rowMenu(state: State, id: string, opts: { open?: boolean; clip?: Clip | null; jumps?: JumpTarget[] } = {}): MenuItem[] {
  const me = state.statuses.find((r) => r.id === id);
  if (!me) return [];
  const others = state.statuses.filter((r) => r.id !== id);
  const byGroup = CONTRACT.groups.map((g) => ({ g, rows: others.filter((r) => r.group === g.id) })).filter((x) => x.rows.length);
  const secs: { id: Section | 'all'; label: string }[] = [{ id: 'all', label: 'Everything' }, ...SECTIONS];
  const clip = opts.clip && opts.clip.from !== id ? opts.clip : null;
  const pasteOk = (s: Section | 'all') => {
    if (!clip) return false;
    const patch = Object.fromEntries(sectionKeys(s).map((k) => [k, clip.values[k]])) as Partial<Values>;
    return !sameAs(state, id, patch);
  };
  const presetOk = (p: Preset) => !sameAs(state, id, { tint: 0, edge: false, bold: false, italic: false, dim: 0, ...p.values });
  return groups(
    [item('preview', 'Preview', 'play', act('preview', id)),
      item('expand', opts.open ? 'Fold its options' : 'Open its options', opts.open ? 'chevron-up' : 'chevron-down', act(opts.open ? 'fold' : 'open-status', id)),
      me.values.on ? item('off', 'Turn off', 'x-circle', act('on', id, 'off')) : item('on', 'Turn on', 'eye', act('on', id, 'on'))],
    [item('copy', 'Copy settings', 'copy', act('copy', id)),
      ...sub('paste', `Paste from ${clip ? state.statuses.find((r) => r.id === clip.from)?.label ?? clip.from : ''}`.trim(), 'paste', secs.filter((s) => pasteOk(s.id)).map((s) => item(`paste-${s.id}`, s.label, 'paste', act('paste', id, s.id)))),
      ...sub('apply', 'Apply to other statuses', 'layers', secs.filter((s) => s.id !== 'all').map((s) => ({
        id: `apply-${s.id}`, label: s.label, icon: 'layers',
        items: [item(`apply-${s.id}-all`, 'Every other status', 'layers', act('apply', id, s.id, 'all')),
          ...byGroup.map(({ g, rows }) => ({ id: `apply-${s.id}-${g.id}`, label: g.label, icon: 'list', items: rows.map((r) => item(`apply-${s.id}-${r.id}`, r.label, 'arrow-right', act('apply', id, s.id, r.id))) }))],
      }))),
      ...sub('swap', 'Swap with', 'shuffle', byGroup.map(({ g, rows }) => ({ id: `swap-${g.id}`, label: g.label, icon: 'list', items: rows.map((r) => item(`swap-${r.id}`, r.label, 'shuffle', act('swap', id, r.id))) }))),
      ...sub('preset', 'Duplicate from a preset', 'sparkles', [
        ...sub('preset-still', 'Still', 'minus', PRESETS.filter((p) => !moves(p.values.effect ?? 'none') && presetOk(p)).map((p) => item(`preset-${p.id}`, p.label, 'minus', act('preset', id, p.id)))),
        ...sub('preset-moving', 'Moving', 'zap', PRESETS.filter((p) => moves(p.values.effect ?? 'none') && presetOk(p)).map((p) => item(`preset-${p.id}`, p.label, 'zap', act('preset', id, p.id)))),
      ])],
    sub('reset', 'Reset', 'undo', [
      ...(me.changed.length ? [item('reset-this', `${me.label} to its default`, 'undo', act('reset', id))] : []),
      item('reset-all', 'Every status and the defaults', 'undo', act('reset-all')),
    ]),
    sub('jump', 'Show where it plays', 'external', (opts.jumps ?? []).map((j) => item(`jump-${j.id}`, j.label, 'external', act('jump', id, j.id)))),
  );
}

/** What this plugin adds to another plugin's menu on a badge, a slots-dialog row or a grid row of one status. */
export function contributedItems(status: string, known: boolean): MenuItem[] {
  return known ? [{ id: 'status-animations.settings', label: 'Animation settings', icon: 'sparkles', action: act('open-status', status) }] : [];
}

/** What this plugin adds to another plugin's page menu (its app or nav menu). */
export function contributedPageItems(): MenuItem[] {
  return [{ id: 'status-animations.open', label: 'Animations…', icon: 'sparkles', action: act('open') }];
}
