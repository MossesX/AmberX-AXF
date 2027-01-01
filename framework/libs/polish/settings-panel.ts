/**
 * polish-panel@1: the Polish section of the desktop's Appearance settings (build p-61bbc6a4, Polish library).
 *
 * Brett (plan): "In the desktop's Appearance settings: Polish, with a slider from calm to loud on top of what the
 * skin says, a switch for motion, for glow and for sounds, and a small live preview right there. Per person, kept on
 * axHub, by voice too. When his phone or computer asks for less motion, moves become short fades without him doing
 * anything." Sounds: "The volume, each kind on or off, and one switch for all are in the desktop's settings and by
 * voice ("mute the sounds")", "quiet at night if he sets hours", "On a phone that can, a light buzz goes with a few of
 * them, with its own switch."
 *
 * Two parts, both pure of any page:
 *
 *   polishPanel(prefs, env)       the section as a port draws it, with the settings interface's own controls: every
 *                                 row is a settings item (amberx-app-settings@1 `SettingsItem`: switch, time, action)
 *                                 or a `range` (the framework's slider, `fx-slider`), each with the command a change
 *                                 runs. In order: the slider from calm to loud (0 = what the skin says), Motion (with
 *                                 the one line beside it when the device asks for less motion), Glow, the live preview
 *                                 (a small card and button wearing the person's level and switches, with the level of
 *                                 every slider stop so the preview follows the slider while it is being moved), then
 *                                 Sounds: the one switch for all, the volume, each kind on or off, quiet hours (from
 *                                 and to, or off) and the buzz (shown only on a phone that can buzz), and Reset.
 *   createPolishSettings({ shell, store })   the commands (amberx.polish.*), each with its spoken phrases, so every
 *                                 row works by a tap, by voice ("calmer", "louder", "motion off", "glow on", "mute the
 *                                 sounds", "unmute the sounds" …), REST and MCP. Each reads the signed-in person's row
 *                                 on axHub (prefs.ts `POLISH_PREFS_DOC`, in the shell's own part of the store, which is
 *                                 the signed-in person's own view), lays only what changed on top of it and saves it
 *                                 (prefs.ts: last save wins, per key). Nothing is kept anywhere else.
 *
 * What the device says (less motion asked for, able to buzz) is the device's: `env.lessMotion` / `env.canBuzz` when
 * the caller knows; left out (a host drawing for a page it cannot see) the rows carry `device` so the page decides:
 * `motion.lessMotion.shown: null` = show the line while the device asks for less motion; the buzz row's
 * `device: 'can-buzz'` = show it only where the device can buzz.
 *
 * The root follows at once: the panel carries `root` (apply-prefs.ts `rootOfPrefs`), what the document's root wears
 * for these preferences; a page that runs the library gets it by itself (apply-prefs.ts calls `setPolish` on every
 * change), and a page drawn from a host puts `root` on its root with every answer.
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from '../../core/amberx-desktop';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from '../../core/amberx-shell';
import type { SettingsAction, SettingsItem } from '../../core/amberx-settings';
import { cleanPhrase } from '../../core/engines/console-control-voice.mjs';
import { POLISH_AMOUNTS, POLISH_ATTRS, POLISH_LEVELS, levelAt, polishRoot, type PolishRoot } from '../../core/engines/polish.mjs';
import { levelOfSlider, polishPersonOf, rootOfPrefs } from './apply-prefs';
import {
  POLISH_LEVEL, POLISH_PREFS_DOC, POLISH_PREFS_LABELS, POLISH_SOUND_KINDS, POLISH_VOLUME, applyPolishPatch, normalizePolishPrefs,
  type PolishPrefs, type PolishPrefsPatch, type PolishSoundKind,
} from './prefs';

export const POLISH_PANEL_FRAME = 'polish-panel@1';
/** The section's console-control@1 address: a part of the Settings place, next to Appearance. */
export const POLISH_PANEL_ADDRESS = `${DESKTOP_ADDRESS}/tab:screen=settings/part:polish`;
export const polishSettingAddress = (key: string) => `${POLISH_PANEL_ADDRESS}/setting:${key}`;
export const polishButtonAddress = (key: string) => `${POLISH_PANEL_ADDRESS}/button:${key}`;
/** The section is a part of the settings interface's mapped asset (asset map rule): `settings-page:amberx.app-settings#polish.<row>`. */
export const POLISH_PANEL_ASSET = 'settings-page:amberx.app-settings';
const part = (row: string) => `${POLISH_PANEL_ASSET}#polish.${row}`;

/** The shell's commands (registered as `amberx.<id>`). */
export const POLISH_SETTINGS_COMMANDS = Object.freeze({
  level: 'polish.level', calmer: 'polish.calmer', louder: 'polish.louder',
  motion: 'polish.motion', glow: 'polish.glow', sounds: 'polish.sounds', mute: 'polish.mute', unmute: 'polish.unmute',
  volume: 'polish.volume', kind: 'polish.kind', quiet: 'polish.quiet', buzz: 'polish.buzz',
  preview: 'polish.preview', reset: 'polish.reset',
} as const);
const C = POLISH_SETTINGS_COMMANDS;
const command = (id: string) => `amberx.${id}`;

/** The one line beside the motion switch when the phone or the computer asks for less motion. */
export const LESS_MOTION_LINE = 'Your device asks for less motion, so moves are short fades now. Nothing to do.';

/* ================================================================== the section */

/** The framework's slider (`fx-slider`): a number between `min` and `max`, saved when it is let go. */
export interface PolishRange {
  key: string; label: string; hint: string; kind: 'range'; value: number; min: number; max: number; step: number;
  /** what the value says in words (Lively, 50%) */
  valueText: string;
  /** the words of every stop, so the value is said while the slider moves */
  stops: Array<{ value: number; text: string }>;
  /** the ends and the middle, under the track */
  marks: Array<{ value: number; label: string }>;
  /** the command a change runs, with `value` added */
  change: SettingsAction;
  /**
   * The same scale in a few named steps, each a press of the same command (`args.value`), the one nearest the value
   * `on`: what a host draws where its page has no free slider (the desktop draws them as the framework's segmented
   * control, calm on the left, loud on the right). `preview` of a level step = the preview's stop to show on hover.
   */
  steps: Array<SettingsAction & { value: number; on: boolean }>;
  address: string; part: string; locked?: string;
}
export type PolishRow = (SettingsItem & { change?: SettingsAction; device?: 'can-buzz' }) | PolishRange;

export interface PolishPreview {
  label: string; address: string; part: string;
  /** what it shows now, in words */
  says: string;
  /** what the preview's frame wears: the person's level and switches (as the root does) and, under less motion, `data-fx-motion="reduced"` */
  attrs: Record<string, string>;
  /** its variables: the person's level and switches, and the amounts worked out again inside it */
  vars: Record<string, string>;
  /** the variables and level at every stop of the slider: the preview follows the slider while it moves */
  stops: Array<{ value: number; level: string; vars: Record<string, string> }>;
  /** a small card: the skin's depth (a card, it lifts under the pointer) and glow (picked) */
  card: { className: string; title: string; text: string };
  /** a small button: it presses in and springs back, glows when it has the focus; a press runs the preview command */
  button: { className: string; action: SettingsAction };
}

export interface PolishPanel {
  $axf: typeof POLISH_PANEL_FRAME;
  id: 'polish'; label: string; hint: string; address: string; part: string;
  /** the slider, Motion (with `lessMotion`), Glow */
  look: PolishRow[];
  /** the line beside Motion: `shown` true / false when the caller knows, null = the page shows it while the device asks */
  lessMotion: { text: string; shown: boolean | null; address: string };
  preview: PolishPreview;
  /** Sounds: the one switch for all, the volume, each kind, quiet hours, the buzz */
  sounds: PolishRow[];
  reset: SettingsAction;
  /** what the document's root wears for these preferences (apply-prefs.ts `rootOfPrefs`) */
  root: PolishRoot;
  prefs: PolishPrefs;
}

export interface PolishEnv {
  /** the phone or the computer asks for less motion (unknown = the page decides) */
  lessMotion?: boolean;
  /** the device can buzz (unknown = the page decides) */
  canBuzz?: boolean;
}

const LEVEL_WORDS: Record<string, string> = {
  calm: 'Calm: small, quiet moves, little depth and glow', soft: 'Soft: a little calmer than the skin',
  middle: 'As the skin says', lively: 'Lively: a little more than the skin', loud: 'Loud: big moves, deep shadows, strong glow',
};
const levelId = (value: number) => levelAt(levelOfSlider(value)).id;
const levelLabel = (value: number) => POLISH_LEVELS.find((l) => l.id === levelId(value))?.label ?? 'Middle';
const stopsOf = (min: number, max: number, step: number) => {
  const out: number[] = [];
  for (let v = min; v <= max + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
};
const percent = (v: number) => `${Math.round(v * 100)}%`;
/** A few named steps of a range, each a press of its command with that value; the one nearest `value` is on. */
const stepsOf = (change: SettingsAction, value: number, at: Array<{ value: number; label: string }>): Array<SettingsAction & { value: number; on: boolean }> => {
  const near = at.reduce((b, x) => (Math.abs(x.value - value) < Math.abs(b.value - value) ? x : b), at[0]!).value;
  return at.map((x) => ({ ...change, id: `${change.id}-${String(x.value).replace(/[^0-9a-z]/gi, '_')}`, label: x.label, hint: `${change.label}: ${x.label}`, args: { ...change.args, value: x.value }, address: `${change.address}/button:${String(x.value).replace(/[^0-9a-z.-]/gi, '_')}`, value: x.value, on: x.value === near }));
};
const SOUNDS_OFF = 'Sounds are off. Turn Sounds on to change this.';

/** What the preview shows, in words. */
export function previewWords(prefs: PolishPrefs, lessMotion: boolean | null): string {
  const p = polishPersonOf(prefs);
  const level = !prefs.motion && !prefs.glow ? 'Calm' : levelLabel(prefs.level);
  const moves = !p.motion ? 'Nothing moves.' : lessMotion === true ? 'Moves are short fades.' : 'Things move.';
  const glow = p.glow ? 'Things glow.' : 'Nothing glows.';
  return `${level}. ${moves} ${glow}`;
}

/** The section as a port draws it. Pure. */
export function polishPanel(raw: unknown, env: PolishEnv = {}): PolishPanel {
  const prefs = normalizePolishPrefs(raw);
  const root = rootOfPrefs(prefs);
  const flip = (id: string, key: string, label: string, on: boolean, extra: Record<string, unknown> = {}): SettingsAction => ({
    id: `${key}-${on ? 'on' : 'off'}`, label: `Turn ${label} ${on ? 'on' : 'off'}`, command: command(id), args: { ...extra, on }, address: polishButtonAddress(`${key}-${on ? 'on' : 'off'}`),
  });
  const sw = (id: string, key: string, label: string, hint: string, value: boolean, extra: Record<string, unknown> = {}, locked?: string): PolishRow => ({
    key: `polish.${key}`, label, hint, kind: 'switch', value, address: polishSettingAddress(key), part: part(key),
    flip: flip(id, key, label.toLowerCase(), !value, extra), ...(locked ? { locked } : {}),
  });

  const levelStops = stopsOf(POLISH_LEVEL.min, POLISH_LEVEL.max, POLISH_LEVEL.step);
  const levelChange: SettingsAction = { id: 'level', label: 'Change how lively everything is', command: command(C.level), args: {}, address: polishSettingAddress('level') };
  const volumeChange: SettingsAction = { id: 'volume', label: 'Change the sound volume', command: command(C.volume), args: {}, address: polishSettingAddress('volume') };
  const level: PolishRange = {
    key: 'polish.level', label: 'Calm to loud', kind: 'range',
    hint: 'On top of what the skin says: the middle is the skin as it is. Moves, depth, glow and sounds all follow.',
    value: prefs.level, min: POLISH_LEVEL.min, max: POLISH_LEVEL.max, step: POLISH_LEVEL.step,
    valueText: levelLabel(prefs.level),
    stops: levelStops.map((v) => ({ value: v, text: levelLabel(v) })),
    marks: [{ value: POLISH_LEVEL.min, label: 'Calm' }, { value: POLISH_LEVEL.default, label: 'As the skin says' }, { value: POLISH_LEVEL.max, label: 'Loud' }],
    change: levelChange,
    steps: stepsOf(levelChange, prefs.level, POLISH_LEVELS.map((l, i) => ({ value: POLISH_LEVEL.min + (i * (POLISH_LEVEL.max - POLISH_LEVEL.min)) / (POLISH_LEVELS.length - 1), label: l.label }))),
    address: polishSettingAddress('level'), part: part('level'),
    ...(!prefs.motion && !prefs.glow ? { locked: 'Motion and glow are both off, so everything is calm. Turn one on to use the slider.' } : {}),
  };
  const lessMotion = { text: LESS_MOTION_LINE, shown: env.lessMotion ?? null, address: `${polishSettingAddress('motion')}/part:less-motion` };
  const motion = sw(C.motion, 'motion', POLISH_PREFS_LABELS.motion, 'Windows, menus, lists and buttons move. Off: everything appears at once.', prefs.motion);
  const glow = sw(C.glow, 'glow', POLISH_PREFS_LABELS.glow, 'A soft glow on what has the focus, what is picked, running or new.', prefs.glow);

  // the preview: a small frame wearing the person's level and switches, the amounts worked out again inside it
  const frameAttrs = (r: PolishRoot): Record<string, string> => ({ ...r.attrs, ...(env.lessMotion ? { 'data-fx-motion': 'reduced' } : {}) });
  const frameVars = (r: PolishRoot): Record<string, string> => ({ ...r.vars, ...POLISH_AMOUNTS });
  const preview: PolishPreview = {
    label: 'Preview', address: `${POLISH_PANEL_ADDRESS}/part:preview`, part: part('preview'),
    says: previewWords(prefs, env.lessMotion ?? null),
    attrs: frameAttrs(root), vars: frameVars(root),
    stops: levelStops.map((v) => { const r = polishRoot({ ...polishPersonOf({ ...prefs, level: v }) }); return { value: v, level: r.attrs[POLISH_ATTRS.level]!, vars: frameVars(r) }; }),
    card: { className: 'fx-card axf-depth-card axf-depth-lift axf-glow-picked', title: 'A card', text: 'It has the skin\'s depth, lifts under the pointer and glows while it is picked.' },
    button: {
      className: 'fx-btn fx-btn--primary axf-depth-sink axf-glow-focus axf-polish-press',
      action: { id: 'preview', label: 'Press me', hint: 'Shows how a press feels now', command: command(C.preview), args: {}, address: polishButtonAddress('preview') },
    },
  };

  // sounds: the one switch for all, then what it holds (greyed out while it is off)
  const off = prefs.sounds ? undefined : SOUNDS_OFF;
  const all = sw(C.sounds, 'sounds', 'All sounds', 'The one switch for every little sound. Say "mute the sounds" or "unmute the sounds".', prefs.sounds);
  const volume: PolishRange = {
    key: 'polish.volume', label: POLISH_PREFS_LABELS.volume, kind: 'range', hint: 'How loud the little sounds are. The loudest is still quiet.',
    value: prefs.volume, min: POLISH_VOLUME.min, max: POLISH_VOLUME.max, step: POLISH_VOLUME.step, valueText: percent(prefs.volume),
    stops: stopsOf(POLISH_VOLUME.min, POLISH_VOLUME.max, POLISH_VOLUME.step).map((v) => ({ value: v, text: percent(v) })),
    marks: [{ value: POLISH_VOLUME.min, label: 'Silent' }, { value: POLISH_VOLUME.max, label: 'Loudest' }],
    change: volumeChange,
    steps: stepsOf(volumeChange, prefs.volume, [0.1, 0.25, 0.5, 0.75, 1].map((v) => ({ value: v, label: percent(v) }))),
    address: polishSettingAddress('volume'), part: part('volume'), ...(off ? { locked: off } : {}),
  };
  const kinds = POLISH_SOUND_KINDS.map((k) => sw(C.kind, `kind-${k}`, POLISH_PREFS_LABELS.kinds[k], `A short sound when ${POLISH_PREFS_LABELS.kinds[k].toLowerCase()}.`, prefs.kinds[k], { kind: k }, off));
  const quiet = sw(C.quiet, 'quiet', POLISH_PREFS_LABELS.quiet, prefs.quiet.on ? `No sounds from ${prefs.quiet.from} to ${prefs.quiet.to}, on this device's clock.` : 'Off: sounds play at any hour. On: none between the hours you set.', prefs.quiet.on, {}, off);
  const time = (field: 'from' | 'to', label: string): PolishRow => ({
    key: `polish.quiet.${field}`, label, hint: field === 'from' ? 'Sounds stop at this time.' : 'Sounds come back at this time. Earlier than From means the next morning.',
    kind: 'time' as SettingsItem['kind'], value: prefs.quiet[field], address: polishSettingAddress(`quiet-${field}`), part: part(`quiet-${field}`),
    change: { id: `quiet-${field}`, label: `Change when quiet hours ${field === 'from' ? 'start' : 'end'}`, command: command(C.quiet), args: { field }, address: polishSettingAddress(`quiet-${field}`) },
    ...(off ? { locked: off } : {}),
  });
  const buzz: PolishRow | null = env.canBuzz === false ? null : {
    ...sw(C.buzz, 'buzz', POLISH_PREFS_LABELS.buzz, 'A light buzz with a few of the sounds (done, failed, removed), on a phone that can.', prefs.buzz, {}, off),
    ...(env.canBuzz === undefined ? { device: 'can-buzz' as const } : {}),
  };

  return {
    $axf: POLISH_PANEL_FRAME, id: 'polish', label: 'Polish', address: POLISH_PANEL_ADDRESS, part: part('section'),
    hint: 'How lively the whole desktop feels: moves, depth, glow and little sounds, on top of the skin. Yours only, kept on axHub, on every device.',
    look: [level, motion, glow],
    lessMotion,
    preview,
    sounds: [all, volume, ...kinds, quiet, ...(prefs.quiet.on ? [time('from', 'From'), time('to', 'To')] : []), ...(buzz ? [buzz] : [])],
    reset: { id: 'reset', label: 'Reset Polish', hint: 'Every Polish and sound setting back to its default', command: command(C.reset), args: {}, address: polishButtonAddress('reset'), confirm: 'Put every Polish and sound setting back to its default?' },
    root, prefs,
  };
}

/* ================================================================== what is said, in words */

const OFF_WORDS = /\b(?:off|no|stop|disable|disabled|without|never|mute|silent|silence|quiet)\b/;
const ON_WORDS = /\b(?:on|yes|start|enable|enabled|back|unmute)\b/;
/** on / off from what was said; null = it does not say. */
export function onOffOf(words: unknown): boolean | null {
  const w = cleanPhrase(words);
  if (!w) return null;
  if (/\b(?:unmute|turn (?:it |them )?back on)\b/.test(w)) return true;
  if (OFF_WORDS.test(w)) return false;
  if (ON_WORDS.test(w)) return true;
  return null;
}
/** A level from what was said: a level's name (calm … loud) or a number -1 .. 1. */
export function levelOfWords(words: unknown): number | null {
  const w = cleanPhrase(words);
  if (typeof words === 'number' && Number.isFinite(words)) return words;
  if (/^-?\d+(?:\.\d+)?$/.test(w)) return Number(w);
  if (/\b(?:middle|normal|default|skin|as the skin says|as it is)\b/.test(w)) return 0;
  const at = POLISH_LEVELS.findIndex((l) => new RegExp(`\\b${l.id}\\b`).test(w) || new RegExp(`\\b${l.label.toLowerCase()}\\b`).test(w));
  return at < 0 ? null : POLISH_LEVEL.min + (at * (POLISH_LEVEL.max - POLISH_LEVEL.min)) / (POLISH_LEVELS.length - 1);
}
/** A volume from what was said: 0 .. 1, or a percent (40, "40 percent"). */
export function volumeOfWords(words: unknown): number | null {
  if (typeof words === 'number' && Number.isFinite(words)) return words > 1 ? words / 100 : words;
  const w = cleanPhrase(words);
  const m = w.match(/(\d+(?:\.\d+)?)\s*(%|percent)?/);
  if (m) { const n = Number(m[1]); return m[2] || n > 1 ? n / 100 : n; }
  if (/\b(?:max|maximum|loudest|full)\b/.test(w)) return 1;
  if (/\b(?:half|middle)\b/.test(w)) return 0.5;
  return null;
}
const KIND_WORDS: Record<PolishSoundKind, RegExp> = {
  'window-open': /\bwindows? (?:open|opens|opening)\b|\bopen(?:ing)? (?:a )?windows?\b/,
  'window-close': /\bwindows? (?:close|closes|closing)\b|\bclos(?:e|ing) (?:a )?windows?\b/,
  switch: /\bswitch(?:es)?\b/, done: /\bdone\b|\bfinished\b/, failed: /\bfail(?:ed|s|ure)?\b|\berrors?\b/,
  notice: /\bnotices?\b|\bnotifications?\b/, removed: /\bremove(?:d|s)?\b|\bdelete(?:d|s)?\b/,
};
export function kindOfWords(words: unknown): PolishSoundKind | null {
  if (typeof words === 'string' && (POLISH_SOUND_KINDS as readonly string[]).includes(words)) return words as PolishSoundKind;
  const w = cleanPhrase(words).replace(/-/g, ' ');
  return POLISH_SOUND_KINDS.find((k) => KIND_WORDS[k].test(w)) ?? null;
}
const TIME = /^([01]?\d|2[0-3])(?::([0-5]\d))?$/;
const timeOf = (v: unknown): string | null => {
  const m = String(v ?? '').trim().match(TIME);
  return m ? `${m[1]!.padStart(2, '0')}:${m[2] ?? '00'}` : null;
};

/* ================================================================== the commands */

export interface PolishSettings {
  frame: typeof POLISH_PANEL_FRAME;
  /** the signed-in person's preferences, read from axHub now */
  prefs(): Promise<PolishPrefs>;
  /** the section for the signed-in person */
  panel(env?: PolishEnv): Promise<PolishPanel>;
  /** the commands it added (full ids) */
  commands: readonly string[];
}

/**
 * Add the Polish commands to the shell (each `amberx.polish.*`, with its phrases). `store` is where the shell's own
 * part of the store is (the signed-in person's own view of it on axHub); none = the shell's database.
 */
export function createPolishSettings(o: { shell: AmberxShell; store?: ShellStoreSource; now?: () => number }): PolishSettings {
  const { shell } = o;
  const now = o.now ?? Date.now;
  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  const prefs = async (): Promise<PolishPrefs> => {
    let d: unknown = null;
    try { d = await store()?.value(POLISH_PREFS_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    return normalizePolishPrefs(d);
  };
  /** read what is on axHub, lay only this change on top, save (prefs.ts: last save wins, per key) */
  const save = async (patch: PolishPrefsPatch | 'reset'): Promise<PolishPrefs> => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'The store on axHub is not available here, so Polish cannot be saved. Try again in a moment.');
    const there = normalizePolishPrefs(await s.value(POLISH_PREFS_DOC, null));
    const next = { ...(patch === 'reset' ? normalizePolishPrefs(null) : applyPolishPatch(there, patch)), at: now() };
    await s.set(POLISH_PREFS_DOC, next);
    return next;
  };
  const answer = async (p: PolishPrefs, message: string) => ({ polish: polishPanel(p), message });
  const onOf = (args: Record<string, unknown>, was: boolean): boolean => (typeof args.on === 'boolean' ? args.on : onOffOf(args.words) ?? !was);
  const onOff = (on: boolean) => (on ? 'on' : 'off');

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:polish-${fn}`;
  const step = (dir: 1 | -1) => async () => {
    const was = await prefs();
    const lvl = Math.min(POLISH_LEVEL.max, Math.max(POLISH_LEVEL.min, was.level + dir * POLISH_LEVEL.step * 2));
    const p = await save({ level: lvl });
    const edge = lvl === was.level ? (dir > 0 ? ' It is as loud as it goes.' : ' It is as calm as it goes.') : '';
    return answer(p, `Polish is ${levelLabel(p.level)} now.${edge}`);
  };
  const specs: ShellCommandSpec[] = [
    {
      id: C.level, label: 'Set how lively everything is, calm to loud', group: 'Appearance', address: at('level'), takes: 'value: -1 (calm) .. 1 (loud), or a level\'s name',
      phrases: ['polish *', 'set the polish to *', 'make the polish *', 'make everything *'],
      run: async (args) => {
        const v = levelOfWords(args.value ?? args.level ?? args.words);
        if (v === null || !Number.isFinite(v)) throw new ShellError('invalid', `Say a level: ${POLISH_LEVELS.map((l) => l.label).join(', ')}.`);
        const p = await save({ level: v });
        return answer(p, `Polish is ${levelLabel(p.level)} now.`);
      },
    },
    { id: C.calmer, label: 'Make everything calmer', group: 'Appearance', address: at('calmer'), phrases: ['calmer', 'make it calmer', 'make everything calmer', 'polish calmer', 'less polish', 'tone it down'], run: step(-1) },
    { id: C.louder, label: 'Make everything louder', group: 'Appearance', address: at('louder'), phrases: ['louder', 'make it louder', 'make everything louder', 'polish louder', 'more polish', 'liven it up'], run: step(1) },
    {
      id: C.motion, label: 'Turn motion on or off', group: 'Appearance', address: at('motion'), takes: 'on: true | false',
      phrases: ['motion on', 'motion off', 'turn motion on', 'turn motion off', 'turn the motion on', 'turn the motion off', 'turn on motion', 'turn off motion', 'no motion', 'motion *'],
      run: async (args) => { const was = await prefs(); const on = onOf(args, was.motion); const p = await save({ motion: on }); return answer(p, on ? 'Things move again.' : 'Motion is off: everything appears at once.'); },
    },
    {
      id: C.glow, label: 'Turn glow on or off', group: 'Appearance', address: at('glow'), takes: 'on: true | false',
      phrases: ['glow on', 'glow off', 'turn glow on', 'turn glow off', 'turn the glow on', 'turn the glow off', 'turn on glow', 'turn off glow', 'no glow', 'glow *'],
      run: async (args) => { const was = await prefs(); const on = onOf(args, was.glow); const p = await save({ glow: on }); return answer(p, on ? 'Things glow again.' : 'Glow is off.'); },
    },
    {
      id: C.sounds, label: 'Turn all sounds on or off', group: 'Appearance', address: at('sounds'), takes: 'on: true | false',
      phrases: ['sounds on', 'sounds off', 'turn sounds on', 'turn sounds off', 'turn the sounds on', 'turn the sounds off', 'turn on the sounds', 'turn off the sounds', 'little sounds *', 'sounds *'],
      run: async (args) => { const was = await prefs(); const on = onOf(args, was.sounds); const p = await save({ sounds: on }); return answer(p, on ? 'Sounds are on.' : 'Sounds are off.'); },
    },
    {
      id: C.mute, label: 'Mute the sounds', group: 'Appearance', address: at('mute'),
      phrases: ['mute the sounds', 'mute sounds', 'mute the little sounds', 'mute all sounds', 'mute all the sounds', 'silence the sounds'],
      run: async () => answer(await save({ sounds: false }), 'Sounds are muted. Say "unmute the sounds" to bring them back.'),
    },
    {
      id: C.unmute, label: 'Unmute the sounds', group: 'Appearance', address: at('unmute'),
      phrases: ['unmute the sounds', 'unmute sounds', 'unmute the little sounds', 'unmute all sounds', 'unmute all the sounds'],
      run: async () => answer(await save({ sounds: true }), 'Sounds are on again.'),
    },
    {
      id: C.volume, label: 'Set the sound volume', group: 'Appearance', address: at('volume'), takes: 'value: 0 .. 1 (or a percent)',
      phrases: ['sound volume *', 'sounds volume *', 'set the sound volume to *', 'make the sounds *'],
      run: async (args) => {
        const was = await prefs();
        const w = cleanPhrase(args.words ?? '');
        let v = volumeOfWords(args.value ?? args.volume ?? args.words);
        if (v === null && /\b(?:louder|up|more)\b/.test(w)) v = was.volume + 0.2;
        if (v === null && /\b(?:quieter|softer|down|less)\b/.test(w)) v = was.volume - 0.2;
        if (v === null || !Number.isFinite(v)) throw new ShellError('invalid', 'Say a volume from 0 to 100 percent.');
        const p = await save({ volume: Math.min(POLISH_VOLUME.max, Math.max(POLISH_VOLUME.min, Math.round(v / POLISH_VOLUME.step) * POLISH_VOLUME.step)) });
        return answer(p, `The sound volume is ${percent(p.volume)}.`);
      },
    },
    {
      id: C.kind, label: 'Turn one kind of sound on or off', group: 'Appearance', address: at('kind'), takes: `kind: ${POLISH_SOUND_KINDS.join(' | ')}; on: true | false`,
      phrases: ['sound for *', 'sounds for *', 'the sound when *'],
      run: async (args) => {
        const kind = kindOfWords(args.kind ?? args.words);
        if (!kind) throw new ShellError('invalid', `Say which sound: ${POLISH_SOUND_KINDS.map((k) => POLISH_PREFS_LABELS.kinds[k].toLowerCase()).join(', ')}.`);
        const was = await prefs();
        const on = onOf(args, was.kinds[kind]);
        const p = await save({ kinds: { [kind]: on } });
        return answer(p, `The sound when ${POLISH_PREFS_LABELS.kinds[kind].toLowerCase()} is ${onOff(on)}.`);
      },
    },
    {
      id: C.quiet, label: 'Quiet hours: on or off, and from when to when', group: 'Appearance', address: at('quiet'), takes: 'on: true | false; or field: from | to with value: HH:MM',
      phrases: ['quiet hours on', 'quiet hours off', 'turn quiet hours on', 'turn quiet hours off', 'quiet at night', 'no quiet hours', 'quiet hours *', 'quiet from *'],
      run: async (args) => {
        const was = await prefs();
        const w = cleanPhrase(args.words ?? '');
        // "quiet from 22 to 7" / "quiet hours from 10 30 to 6": the two times
        const span = w.match(/(?:from )?(\d{1,2}(?:[: ]\d{2})?)\s*(?:to|until|till)\s*(\d{1,2}(?:[: ]\d{2})?)/);
        if (args.field === 'from' || args.field === 'to') {
          const t = timeOf(args.value);
          if (!t) throw new ShellError('invalid', 'A time is hours and minutes, like 22:00.');
          const p = await save({ quiet: { [args.field]: t } });
          return answer(p, `Quiet hours ${args.field === 'from' ? 'start' : 'end'} at ${t}.`);
        }
        if (span) {
          const from = timeOf(span[1]!.replace(' ', ':')), to = timeOf(span[2]!.replace(' ', ':'));
          if (!from || !to) throw new ShellError('invalid', 'A time is hours and minutes, like 22:00.');
          const p = await save({ quiet: { on: true, from, to } });
          return answer(p, `Quiet hours are on, from ${from} to ${to}.`);
        }
        const said = typeof args.on === 'boolean' ? args.on : /\bno quiet\b/.test(w) ? false : /\bquiet at night\b/.test(w) ? true : onOffOf(args.words);
        const on = said ?? !was.quiet.on;
        const p = await save({ quiet: { on } });
        return answer(p, on ? `Quiet hours are on: no sounds from ${p.quiet.from} to ${p.quiet.to}.` : 'Quiet hours are off.');
      },
    },
    {
      id: C.buzz, label: 'Turn the buzz on the phone on or off', group: 'Appearance', address: at('buzz'), takes: 'on: true | false',
      phrases: ['buzz on', 'buzz off', 'turn the buzz on', 'turn the buzz off', 'turn buzz on', 'turn buzz off', 'no buzz', 'phone buzz *'],
      run: async (args) => { const was = await prefs(); const on = onOf(args, was.buzz); const p = await save({ buzz: on }); return answer(p, on ? 'A light buzz goes with a few of the sounds, on a phone that can.' : 'No buzz.'); },
    },
    {
      id: C.preview, label: 'Show how Polish feels now', group: 'Appearance', address: at('preview'), effect: 'read',
      phrases: ['polish preview', 'show the polish preview', 'how does polish feel'],
      run: async () => { const p = await prefs(); return answer(p, `That is how a press feels now: ${previewWords(p, null)}`); },
    },
    {
      id: C.reset, label: 'Reset Polish', group: 'Appearance', address: at('reset'),
      phrases: ['reset polish', 'reset the polish', 'polish back to default', 'reset the sounds'],
      run: async () => answer(await save('reset'), 'Polish and sounds are back to their defaults.'),
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `Polish could not add its commands: ${extended.message}`);

  return Object.freeze({
    frame: POLISH_PANEL_FRAME,
    prefs,
    panel: async (env?: PolishEnv) => polishPanel(await prefs(), env),
    commands: Object.freeze(specs.map((s) => command(s.id))),
  });
}
