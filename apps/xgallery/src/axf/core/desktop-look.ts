/**
 * desktop-look@1: how the desktop's windows, icons and wallpaper look, each person's own (Brett, Dec 26 2026, voice):
 *
 *   "I also want to move the close and minimize buttons and windows all the way to one side because right now the
 *    home button is on the corner, which makes no sense to me ... change the size of the icons on the desktop. Change
 *    the size of the bar at the top that has the X and the minus." And: "definitely wallpaper, of course."
 *
 *   window buttons   Close is in the corner, then Minimize, then Maximize, with nothing outside them: on the left
 *                    (the default) or on the right; Settings and Pin sit at the other end of the bar. The way back
 *                    to the desktop is on the dock, so a window's bar has it only while the dock cannot be seen
 *                    (it hides by itself, or its Desktop button is off), at the Settings end (a port draws that).
 *   the window bar   Small, Medium (as it was) or Large: its buttons and its name grow with it; on a phone a button
 *                    is never smaller than a finger.
 *   desktop icons    Small, Medium (as it was), Large or Extra large, with or without their names; the grid makes
 *                    room by itself.
 *   wallpaper        the look's own (the default), one plain colour of the look, a gradient of two of its colours,
 *                    or a picture of the person's own from their files on axHub (amberx-files@1), with how it
 *                    fills the screen and how dim it is; the same for light and dark, or one of each.
 *
 * What is kept is desk-look@1: one row in the shell's own part of the store on axHub (`DESK_LOOK_DOC`), which is the
 * signed-in person's own, none while everything is as it starts. Every change is a command (`amberx.window.buttons`,
 * `amberx.window.bar`, `amberx.desktop.icons`, `amberx.desktop.names`, `amberx.wallpaper*`), with spoken phrases, so
 * it works by a tap, by voice, REST and MCP. The settings are parts of Desktop settings (desktop-settings@1): the
 * Windows section starts with the window's buttons and bar, the Desktop section has the icons, and the Wallpaper
 * section is its own.
 *
 * Colours are the look's own tokens by name (a port maps each to `--fx-*`), never a value: another skin repaints a
 * colour or a gradient wallpaper with no edit. A picture is named by its owner and id in the file store; the link a
 * port shows it with runs out and is made again by the running half, and a picture that is gone shows the look's own
 * wallpaper and says so. Nothing is uploaded here and no file manager is drawn: the pictures offered are the ones
 * already in the person's files.
 *
 * Pure parts first, then the running half. No DOM. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import { isFileId, isFileOwner } from './amberx-files';
import type { SettingsAction, SettingsItem, SettingsOption } from './amberx-settings';
import type { SettingsLevel } from './engines/settingsui';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';

export const DESK_LOOK_MODULE = 'desktop-look@1';
export const DESK_LOOK_FRAME = 'desk-look@1';
/** Where it is kept, relative to the shell's own part of the store (one row on axHub, the signed-in person's). */
export const DESK_LOOK_DOC = 'desk-look.json';

export const WINDOW_BUTTON_SIDES = Object.freeze(['left', 'right'] as const);
export const WINDOW_BAR_SIZES = Object.freeze(['small', 'medium', 'large'] as const);
export const DESK_ICON_SIZES = Object.freeze(['small', 'medium', 'large', 'xlarge'] as const);
export const WALL_KINDS = Object.freeze(['look', 'color', 'gradient', 'picture'] as const);
/** The look's colours a plain wallpaper can be: each the name of a colour token (`--fx-<id>`; `surface2` the raised surface). */
export const WALL_COLORS = Object.freeze(['accent', 'info', 'success', 'warning', 'danger', 'surface2', 'bg'] as const);
/** Gradients of two of the look's colours. */
export const WALL_GRADIENTS = Object.freeze(['dawn', 'sea', 'ember', 'dusk', 'mist'] as const);
export const WALL_FITS = Object.freeze(['fill', 'fit', 'center'] as const);
export const WALL_DIMS = Object.freeze(['none', 'light', 'medium', 'strong'] as const);
export const WALL_SIDES = Object.freeze(['light', 'dark'] as const);
export type WindowButtonSide = (typeof WINDOW_BUTTON_SIDES)[number];
export type WindowBarSize = (typeof WINDOW_BAR_SIZES)[number];
export type DeskIconSize = (typeof DESK_ICON_SIZES)[number];
export type WallKind = (typeof WALL_KINDS)[number];
export type WallColor = (typeof WALL_COLORS)[number];
export type WallGradient = (typeof WALL_GRADIENTS)[number];
export type WallFit = (typeof WALL_FITS)[number];
export type WallDim = (typeof WALL_DIMS)[number];
export type WallSide = (typeof WALL_SIDES)[number];

/** A picture of the person's own in the file store: who keeps it (`apps/<id>` or `plugins/<id>`), its id and its name. */
export interface WallPicture { owner: string; id: string; name: string }
/** One wallpaper: the look's own, a colour, a gradient or a picture, with how it fills the screen and how dim it is. */
export interface Wall {
  kind: WallKind;
  color: WallColor;
  gradient: WallGradient;
  picture: WallPicture | null;
  fit: WallFit;
  dim: WallDim;
}
export interface DeskLook {
  $axf: typeof DESK_LOOK_FRAME;
  /** which end of a window's bar Close, Minimize and Maximize sit at (Close in the corner) */
  buttons: WindowButtonSide;
  bar: WindowBarSize;
  icons: DeskIconSize;
  /** the names under the desktop's icons */
  names: boolean;
  /** the wallpaper, for light (and for dark too while `dark` is null) */
  wall: Wall;
  /** a wallpaper of its own for dark, or null: the same one for both */
  dark: Wall | null;
}

export const WALL_DEFAULT: Readonly<Wall> = Object.freeze({ kind: 'look', color: 'accent', gradient: 'dawn', picture: null, fit: 'fill', dim: 'none' }) as Readonly<Wall>;
export const DESK_LOOK_DEFAULTS: Readonly<DeskLook> = Object.freeze({
  $axf: DESK_LOOK_FRAME, buttons: 'left', bar: 'medium', icons: 'medium', names: true, wall: WALL_DEFAULT, dark: null,
}) as Readonly<DeskLook>;

/** The words a person sees for each choice, and what it does. */
export const DESK_LOOK_WORDS = Object.freeze({
  buttons: {
    left: ['On the left', 'Close in the top-left corner, then Minimize and Maximize. Settings and Pin on the right'],
    right: ['On the right', 'Close in the top-right corner, then Minimize and Maximize. Settings and Pin on the left'],
  },
  bar: {
    small: ['Small', 'A slim bar: more room for the app'],
    medium: ['Medium', 'The size the bar starts at'],
    large: ['Large', 'A tall bar with bigger buttons and name: easy to hit'],
  },
  icons: {
    small: ['Small', 'More icons fit on the desktop'],
    medium: ['Medium', 'The size the icons start at'],
    large: ['Large', 'Bigger icons, fewer to a row'],
    xlarge: ['Extra large', 'The biggest: easy to see and to hit'],
  },
  kind: {
    look: ['The look\'s own', 'The wallpaper the skin comes with'],
    color: ['A colour', 'One plain colour of the look'],
    gradient: ['A gradient', 'Two colours of the look, blended'],
    picture: ['A picture', 'One of your own pictures, from your files on axHub'],
  },
  color: {
    accent: ['Accent', 'The look\'s accent colour'],
    info: ['Cool', 'The look\'s cool colour (the one it uses for information)'],
    success: ['Fresh', 'The look\'s fresh colour (the one it uses for done)'],
    warning: ['Warm', 'The look\'s warm colour (the one it uses for warnings)'],
    danger: ['Bold', 'The look\'s bold colour (the one it uses for danger)'],
    surface2: ['Soft', 'The look\'s raised surface'],
    bg: ['Plain', 'The look\'s page colour'],
  },
  gradient: {
    dawn: ['Dawn', 'The accent into the cool colour'],
    sea: ['Sea', 'The cool colour into the fresh one'],
    ember: ['Ember', 'The warm colour into the bold one'],
    dusk: ['Dusk', 'The accent into the bold colour'],
    mist: ['Mist', 'The raised surface into the page colour'],
  },
  fit: {
    fill: ['Fill', 'It covers the whole screen; its edges may be cut off'],
    fit: ['Fit', 'All of it shows, with the look\'s page colour around it'],
    center: ['Centre', 'At its own size, in the middle'],
  },
  dim: {
    none: ['None', 'As it is'],
    light: ['A little', 'A little darker or lighter, so the icons stand out'],
    medium: ['Half', 'Half-way to the page colour'],
    strong: ['A lot', 'Mostly the page colour, the wallpaper only a hint'],
  },
} as const);
type WordKey = keyof typeof DESK_LOOK_WORDS;
const words = (k: WordKey, v: string): readonly [string, string] => (DESK_LOOK_WORDS[k] as Record<string, readonly [string, string]>)[v]!;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const pick = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : fallback);

/** A saved picture as one, or null when it is not one. Pure. */
export function normalizePicture(raw: unknown): WallPicture | null {
  if (!isObj(raw) || !isFileOwner(raw.owner) || !/^(?:apps|plugins)\//.test(raw.owner) || !isFileId(raw.id)) return null;
  return { owner: raw.owner, id: raw.id, name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : 'Picture' };
}

/** A saved wallpaper as one: what is unknown is its default, and a picture wallpaper with no picture is the look's own. Pure. */
export function normalizeWall(raw: unknown): Wall {
  const r = isObj(raw) ? raw : {};
  const picture = normalizePicture(r.picture);
  let kind = pick(r.kind, WALL_KINDS, WALL_DEFAULT.kind);
  if (kind === 'picture' && !picture) kind = 'look';
  return {
    kind, color: pick(r.color, WALL_COLORS, WALL_DEFAULT.color), gradient: pick(r.gradient, WALL_GRADIENTS, WALL_DEFAULT.gradient),
    picture, fit: pick(r.fit, WALL_FITS, WALL_DEFAULT.fit), dim: pick(r.dim, WALL_DIMS, WALL_DEFAULT.dim),
  };
}

/** Any saved value as desk-look@1: what is unknown is its default. Pure. */
export function normalizeDeskLook(raw: unknown): DeskLook {
  const r = isObj(raw) ? raw : {};
  return {
    $axf: DESK_LOOK_FRAME,
    buttons: pick(r.buttons, WINDOW_BUTTON_SIDES, DESK_LOOK_DEFAULTS.buttons), bar: pick(r.bar, WINDOW_BAR_SIZES, DESK_LOOK_DEFAULTS.bar),
    icons: pick(r.icons, DESK_ICON_SIZES, DESK_LOOK_DEFAULTS.icons), names: r.names !== false,
    wall: normalizeWall(r.wall), dark: isObj(r.dark) ? normalizeWall(r.dark) : null,
  };
}

const wallDiff = (w: Wall): Partial<Wall> => {
  const out: Partial<Wall> = {};
  for (const k of ['kind', 'color', 'gradient', 'fit', 'dim'] as const) if (w[k] !== WALL_DEFAULT[k]) (out as Record<string, unknown>)[k] = w[k];
  if (w.picture) out.picture = { ...w.picture };
  return out;
};

/** What differs from the defaults, by name: the row that is saved (nothing = no row). Pure. */
export function deskLookDiff(p: DeskLook): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ['buttons', 'bar', 'icons'] as const) if (p[k] !== DESK_LOOK_DEFAULTS[k]) out[k] = p[k];
  if (!p.names) out.names = false;
  const w = wallDiff(p.wall);
  if (Object.keys(w).length) out.wall = w;
  if (p.dark) out.dark = wallDiff(p.dark);
  return out;
}

/** The wallpaper worn on a side: the dark one where there is one, else the one for both. Pure. */
export const wallOn = (p: DeskLook, side: WallSide): Wall => (side === 'dark' && p.dark ? p.dark : p.wall);

/** A wallpaper as a port shows it: a picture with the link to it, or the look's own when its picture cannot be shown. */
export interface ShownWall { kind: WallKind; color: WallColor; gradient: WallGradient; fit: WallFit; dim: WallDim; /** a picture: the link it shows from (it runs out; the next view has a fresh one) */ url?: string; name?: string; /** its picture is gone or cannot be shown: the look's own shows, and why */ gone?: string }
export interface DeskLookView {
  $axf: typeof DESK_LOOK_MODULE;
  prefs: DeskLook;
  /** the wallpaper for each side, as it shows */
  walls: Record<WallSide, ShownWall>;
}

/** A wallpaper as it shows, given the link to its picture (null: there is none, with why). Pure. */
export function shownWall(w: Wall, link: { url: string } | { gone: string } | null): ShownWall {
  const base = { kind: w.kind, color: w.color, gradient: w.gradient, fit: w.fit, dim: w.dim };
  if (w.kind !== 'picture' || !w.picture) return base;
  if (link && 'url' in link) return { ...base, url: link.url, name: w.picture.name };
  return { ...base, kind: 'look', name: w.picture.name, gone: link && 'gone' in link ? link.gone : `"${w.picture.name}" cannot be shown here: the look's own wallpaper shows instead.` };
}

/** The confirm Put the wallpaper back asks. */
export const WALL_RESET_CONFIRM = 'Put the wallpaper back as it was? The look\'s own wallpaper shows again, for light and dark. Your pictures stay in your files.';

/* ================================================================== the settings (parts of Desktop settings) */

/** What the settings are made from, besides the preferences. */
export interface DeskLookState {
  prefs: DeskLook;
  /** the pictures in the person's files that can be a wallpaper; null = there is no file store here */
  pictures: WallPicture[] | null;
  /** a side whose picture is gone: why */
  gone: Partial<Record<WallSide, string>>;
}

/** Where a setting and a button of a section are addressed, and the fields every setting shares (from Desktop settings). */
export interface DeskLookAt {
  setting(key: string): string;
  button(id: string): string;
  base(key: string, level: SettingsLevel, section: 'desktop' | 'windows' | 'wallpaper'): Pick<SettingsItem, 'key' | 'level' | 'shown' | 'address' | 'part'> & Record<string, unknown>;
}

const command = (id: string) => `amberx.${id}`;
const dashed = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-');
/** The shell's commands for how the desktop looks (registered as `amberx.<id>`). */
export const DESK_LOOK_COMMANDS = Object.freeze({
  buttons: 'window.buttons', bar: 'window.bar', icons: 'desktop.icons', names: 'desktop.names',
  wall: 'wallpaper', wallDark: 'wallpaper.dark', split: 'wallpaper.split', fit: 'wallpaper.fit', dim: 'wallpaper.dim',
  pictures: 'wallpaper.pictures', wallReset: 'wallpaper.reset', settings: 'wallpaper.settings',
} as const);
const C = DESK_LOOK_COMMANDS;

/** A choice among a few (`segmented`) or many (`select`), with what differs and its Reset. Pure. */
function choiceItem(o: {
  at: DeskLookAt; section: 'desktop' | 'windows' | 'wallpaper'; key: string; level: SettingsLevel; kind?: 'segmented' | 'select';
  label: string; hint: string; words: WordKey; list: readonly string[]; now: string; byDefault: string; cmd: string; arg: string; args?: Record<string, unknown>;
}): SettingsItem {
  const changed = o.now !== o.byDefault;
  return {
    ...o.at.base(o.key, o.level, o.section), kind: o.kind ?? 'segmented', label: o.label, hint: o.hint, value: o.now, changed, default: words(o.words, o.byDefault)[0],
    options: o.list.map((v): SettingsOption => ({ id: v, label: words(o.words, v)[0], hint: words(o.words, v)[1], on: v === o.now, command: command(o.cmd), args: { ...(o.args ?? {}), [o.arg]: v }, address: o.at.button(`${dashed(o.key)}-${v}`) })),
    ...(changed ? { reset: { id: `reset-${dashed(o.key)}`, label: 'Reset', hint: `Back to ${words(o.words, o.byDefault)[0].toLowerCase()}`, command: command(o.cmd), args: { ...(o.args ?? {}), [o.arg]: o.byDefault }, address: o.at.button(`reset-${dashed(o.key)}`) } } : {}),
  } as unknown as SettingsItem;
}

/** The Windows section's first settings: where the window's buttons sit, and how tall its bar is. Pure. */
export function windowLookSettings(p: DeskLook, at: DeskLookAt): SettingsItem[] {
  return [
    choiceItem({ at, section: 'windows', key: 'window.buttons', level: 'simple', label: 'Close, Minimize and Maximize', hint: `${words('buttons', p.buttons)[1]}. The way back to the desktop is on the dock.`, words: 'buttons', list: WINDOW_BUTTON_SIDES, now: p.buttons, byDefault: DESK_LOOK_DEFAULTS.buttons, cmd: C.buttons, arg: 'side' }),
    choiceItem({ at, section: 'windows', key: 'window.bar', level: 'simple', label: 'Window bar', hint: `${words('bar', p.bar)[1]}. Its buttons and name grow with it; on a phone a button is never smaller than a finger.`, words: 'bar', list: WINDOW_BAR_SIZES, now: p.bar, byDefault: DESK_LOOK_DEFAULTS.bar, cmd: C.bar, arg: 'size' }),
  ];
}

/** The Desktop section's settings for the icons: their size, and their names. Pure. */
export function iconLookSettings(p: DeskLook, at: DeskLookAt): SettingsItem[] {
  const flip = (on: boolean): SettingsAction => ({ id: 'desktop-names', label: on ? 'Show the names under the icons' : 'Hide the names under the icons', command: command(C.names), args: { on }, address: at.setting('desktop.names') });
  return [
    choiceItem({ at, section: 'desktop', key: 'desktop.icons', level: 'simple', label: 'Icon size', hint: `${words('icons', p.icons)[1]}. The icons make room for each other by themselves.`, words: 'icons', list: DESK_ICON_SIZES, now: p.icons, byDefault: DESK_LOOK_DEFAULTS.icons, cmd: C.icons, arg: 'size' }),
    {
      ...at.base('desktop.names', 'basic', 'desktop'), kind: 'switch', label: 'Names under the icons', value: p.names, changed: !p.names, default: 'On',
      hint: p.names ? 'Each icon has its name under it.' : 'Icons only. A name still shows on a long press or when the pointer is over it, and a screen reader says it.',
      flip: flip(!p.names), ...(!p.names ? { reset: { ...flip(true), id: 'reset-desktop-names', label: 'Reset', hint: 'Show the names again', address: at.button('reset-desktop-names') } } : {}),
    } as unknown as SettingsItem,
  ];
}

/** The settings of one side's wallpaper (both sides while there is one for both). Pure. */
function wallItems(s: DeskLookState, at: DeskLookAt, side: WallSide | 'both'): SettingsItem[] {
  const w = side === 'dark' ? s.prefs.dark ?? s.prefs.wall : s.prefs.wall;
  const args = side === 'dark' ? { side: 'dark' } : {};
  const cmd = side === 'dark' ? C.wallDark : C.wall;
  const pre = side === 'dark' ? 'wall.dark' : 'wall';
  const name = (label: string) => (side === 'dark' ? `${label} (dark)` : side === 'light' ? `${label} (light)` : label);
  const out: SettingsItem[] = [];
  const gone = s.gone[side === 'dark' ? 'dark' : 'light'];
  out.push(choiceItem({
    at, section: 'wallpaper', key: `${pre}.kind`, level: 'simple', label: name('Wallpaper'),
    hint: gone ?? `${words('kind', w.kind)[1]}. A pick shows on the desktop at once.`,
    words: 'kind', list: WALL_KINDS, now: w.kind, byDefault: WALL_DEFAULT.kind, cmd, arg: 'kind', args,
  }));
  if (w.kind === 'color') out.push(choiceItem({ at, section: 'wallpaper', key: `${pre}.color`, level: 'simple', kind: 'select', label: name('Colour'), hint: `${words('color', w.color)[1]}. Another skin brings its own colour.`, words: 'color', list: WALL_COLORS, now: w.color, byDefault: WALL_DEFAULT.color, cmd, arg: 'color', args: { ...args, kind: 'color' } }));
  if (w.kind === 'gradient') out.push(choiceItem({ at, section: 'wallpaper', key: `${pre}.gradient`, level: 'simple', kind: 'select', label: name('Gradient'), hint: `${words('gradient', w.gradient)[1]}. Another skin brings its own colours.`, words: 'gradient', list: WALL_GRADIENTS, now: w.gradient, byDefault: WALL_DEFAULT.gradient, cmd, arg: 'gradient', args: { ...args, kind: 'gradient' } }));
  if (w.kind === 'picture' || (gone && w.picture)) {
    const pics = s.pictures ?? [];
    const now = w.picture ? `${w.picture.owner}:${w.picture.id}` : '';
    if (!pics.length && !w.picture) {
      out.push({ ...at.base(`${pre}.picture`, 'simple', 'wallpaper'), kind: 'info', label: name('Picture'), value: 'None yet', changed: false, default: '',
        hint: s.pictures === null ? 'There is no file store here, so there is no picture to pick.' : 'No picture is in your files on axHub yet. Keep a photo with any app that keeps files, then pick it here.' } as unknown as SettingsItem);
    } else {
      const list = [...pics];
      if (w.picture && !list.some((x) => x.owner === w.picture!.owner && x.id === w.picture!.id)) list.unshift(w.picture);
      out.push({
        ...at.base(`${pre}.picture`, 'simple', 'wallpaper'), kind: 'select', label: name('Picture'), value: now, changed: false, default: '',
        hint: gone ?? `From your files on axHub${pics.length ? ` (${pics.length} picture${pics.length === 1 ? '' : 's'})` : ''}. Only you see it.`,
        options: list.map((x) => ({ id: `${x.owner}:${x.id}`, label: x.name, hint: x.owner, on: `${x.owner}:${x.id}` === now, command: command(cmd), args: { ...args, kind: 'picture', owner: x.owner, picture: x.id }, address: at.button(`${dashed(pre)}-picture-${dashed(x.id)}`) })),
      } as unknown as SettingsItem);
    }
    if (w.kind === 'picture') out.push(choiceItem({ at, section: 'wallpaper', key: `${pre}.fit`, level: 'basic', label: name('How it fills the screen'), hint: words('fit', w.fit)[1], words: 'fit', list: WALL_FITS, now: w.fit, byDefault: WALL_DEFAULT.fit, cmd: C.fit, arg: 'fit', args }));
  }
  if (w.kind !== 'look') out.push(choiceItem({ at, section: 'wallpaper', key: `${pre}.dim`, level: 'basic', label: name('How dim'), hint: `${words('dim', w.dim)[1]}. The icons and their names stay readable whatever is picked.`, words: 'dim', list: WALL_DIMS, now: w.dim, byDefault: WALL_DEFAULT.dim, cmd: C.dim, arg: 'dim', args }));
  return out;
}

/** The Wallpaper section: the wallpaper (for both, or for light then dark), a different one for dark, all of it back. Pure. */
export function wallpaperSettings(s: DeskLookState, at: DeskLookAt): SettingsItem[] {
  const p = s.prefs;
  const split = Boolean(p.dark);
  const out: SettingsItem[] = [
    // what it looks like with a sample icon on it, before the dialog is closed (a phone covers the desktop)
    { ...at.base('wall.preview', 'simple', 'wallpaper'), kind: 'info', label: 'Preview', value: '', changed: false, default: '', hint: 'How the wallpaper looks with an icon on it, on the side the desktop wears now (light or dark).', preview: { light: wallOn(p, 'light'), dark: wallOn(p, 'dark') } } as unknown as SettingsItem,
    ...wallItems(s, at, split ? 'light' : 'both'),
  ];
  const flip = (on: boolean): SettingsAction => ({ id: 'wall-split', label: on ? 'A different wallpaper for dark' : 'The same wallpaper for light and dark', command: command(C.split), args: { on }, address: at.setting('wall.split') });
  out.push({
    ...at.base('wall.split', 'basic', 'wallpaper'), kind: 'switch', label: 'A different one for dark', value: split, changed: split, default: 'Off',
    hint: split ? 'On: the desktop wears the dark wallpaper whenever it is dark.' : 'Off: the same wallpaper for light and dark.',
    flip: flip(!split), ...(split ? { reset: { ...flip(false), id: 'reset-wall-split', label: 'Reset', hint: 'The same wallpaper for light and dark', address: at.button('reset-wall-split') } } : {}),
  } as unknown as SettingsItem);
  if (split) out.push(...wallItems(s, at, 'dark'));
  const any = Boolean(deskLookDiff(p).wall || deskLookDiff(p).dark);
  out.push({
    ...at.base('wall.reset', 'simple', 'wallpaper'), kind: 'action', label: 'Put the wallpaper back as it was', value: '', changed: false, default: '',
    hint: any ? 'The look\'s own wallpaper, for light and dark.' : 'The desktop wears the look\'s own wallpaper.',
    action: { id: 'wall-reset', label: 'Put the wallpaper back as it was', hint: 'The look\'s own wallpaper, for light and dark', command: command(C.wallReset), args: {}, address: at.button('wall-reset'), confirm: WALL_RESET_CONFIRM },
  } as unknown as SettingsItem);
  return out;
}

/* ================================================================== the running half */

export interface DeskLookRunning {
  readonly frame: typeof DESK_LOOK_MODULE;
  prefs(): Promise<DeskLook>;
  /** what the settings are made from: lists the pictures in the person's files (only asked while the settings show) */
  state(): Promise<DeskLookState>;
  /** how the desktop looks now, each side's wallpaper with a fresh link where it is a picture */
  view(o?: { /** the owner looking at somebody's desktop: their pictures are not handed to anybody else */ noPictures?: boolean }): Promise<DeskLookView>;
  dispose(): void;
}

/** How long a picture's link is asked for, and how long before it runs out a fresh one is made. */
const LINK_SECONDS = 60 * 60;
const LINK_SPARE_MS = 10 * 60 * 1000;

/**
 * The desktop's look commands, kept in the shell's part of the store. The pictures are read through the file store's
 * own commands (`amberx.files.list`, `amberx.files.link`), as the person asking: a host without a file store simply
 * has none to offer. `now` is for tests.
 */
export function createDeskLook(o: { shell: AmberxShell; store?: ShellStoreSource; now?: () => number; /** opens Desktop settings (its Wallpaper section is where the wallpaper is picked) */ openSettings?: () => Promise<unknown> }): DeskLookRunning {
  const { shell } = o;
  const now = o.now ?? Date.now;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  const prefs = async (): Promise<DeskLook> => {
    let d: unknown = null;
    try { d = await store()?.value(DESK_LOOK_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    return normalizeDeskLook(d);
  };
  const save = async (next: DeskLook) => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: how the desktop looks cannot be saved');
    const rows = deskLookDiff(next);
    if (Object.keys(rows).length) await s.set(DESK_LOOK_DOC, { $axf: next.$axf, ...rows });
    else if ((await s.value(DESK_LOOK_DOC, null)) !== null) await s.delete(DESK_LOOK_DOC);
  };

  /* ---- the pictures: the person's own, from the owners on their desktop ---- */
  const has = (id: string) => shell.commands().some((c) => c.id === id);
  const owners = () => shell.apps().map((a) => (a.kind === 'plugin' ? `plugins/${a.id}` : `apps/${a.id}`));
  const pictures = async (): Promise<WallPicture[] | null> => {
    if (!has('amberx.files.list')) return null;
    const out: WallPicture[] = [];
    for (const owner of owners()) {
      const r = await shell.run('amberx.files.list', { owner });
      if (!r.ok) continue;
      for (const f of (Array.isArray(r.files) ? r.files : []) as Array<{ id?: unknown; name?: unknown; kind?: unknown; state?: unknown }>) {
        if (f.kind !== 'image' || f.state !== 'ready') continue;
        const pic = normalizePicture({ owner, id: f.id, name: f.name });
        if (pic) out.push(pic);
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  };
  /** the link to a picture, kept until shortly before it runs out (the wallpaper does not load again on every draw) */
  const links = new Map<string, { url: string; until: number }>();
  const linkOf = async (p: WallPicture): Promise<{ url: string } | { gone: string }> => {
    const key = `${p.owner}:${p.id}`;
    const kept = links.get(key);
    if (kept && kept.until - LINK_SPARE_MS > now()) return { url: kept.url };
    if (!has('amberx.files.link')) return { gone: `"${p.name}" cannot be shown: there is no file store here. The look's own wallpaper shows instead.` };
    // the large version where it was made (it loads fast on a phone), else the picture itself
    let r = await shell.run('amberx.files.link', { owner: p.owner, id: p.id, version: 'large', seconds: LINK_SECONDS });
    if (!r.ok) r = await shell.run('amberx.files.link', { owner: p.owner, id: p.id, seconds: LINK_SECONDS });
    if (!r.ok || typeof r.url !== 'string') {
      links.delete(key);
      return { gone: r.ok || r.code === 'not_available' ? `"${p.name}" is no longer in your files: the look's own wallpaper shows instead. Pick another picture, or put the wallpaper back.` : `"${p.name}" cannot be shown just now (${r.message}). The look's own wallpaper shows until it can.` };
    }
    const until = typeof r.expires === 'number' ? r.expires * 1000 : now() + LINK_SECONDS * 1000;
    links.set(key, { url: r.url, until });
    return { url: r.url };
  };
  const shownOf = async (w: Wall, noPictures: boolean) => shownWall(w, w.kind === 'picture' && w.picture ? (noPictures ? { gone: 'Only its owner sees a picture wallpaper.' } : await linkOf(w.picture)) : null);

  const view = async (v: { noPictures?: boolean } = {}): Promise<DeskLookView> => {
    const p = await prefs();
    const light = await shownOf(p.wall, Boolean(v.noPictures));
    const dark = p.dark ? await shownOf(p.dark, Boolean(v.noPictures)) : light;
    return { $axf: DESK_LOOK_MODULE, prefs: p, walls: { light, dark } };
  };
  const state = async (): Promise<DeskLookState> => {
    const v = await view();
    const gone: DeskLookState['gone'] = {};
    if (v.walls.light.gone) gone.light = v.walls.light.gone;
    if (v.prefs.dark && v.walls.dark.gone) gone.dark = v.walls.dark.gone;
    return { prefs: v.prefs, pictures: await pictures(), gone };
  };
  const answer = async (message: string, more: Record<string, unknown> = {}) => ({ ...more, deskLook: await view(), message });

  /** One of the choices from what was picked or said ("large", "make the window bar big"). */
  const chosen = <T extends string>(key: WordKey, list: readonly T[], raw: unknown, said: unknown, aliases: Record<string, T> = {}): T => {
    if (typeof raw === 'string' && (list as readonly string[]).includes(raw)) return raw as T;
    const w = cleanPhrase(raw ?? said);
    const split = w.split(' ');
    // what it is called in full first ("extra large"), then the longest other words that mean it, then any word of it
    const hit = list.find((v) => w === v || cleanPhrase(words(key, v)[0]) === w)
      ?? list.find((v) => ` ${w} `.includes(` ${cleanPhrase(words(key, v)[0])} `) && cleanPhrase(words(key, v)[0]).includes(' '))
      ?? Object.entries(aliases).sort((a, b) => b[0].length - a[0].length).find(([k]) => ` ${w} `.includes(` ${k} `))?.[1]
      ?? list.find((v) => split.includes(v) || split.includes(cleanPhrase(words(key, v)[0])));
    if (!hit) throw new ShellError('invalid', `It is one of: ${list.map((v) => words(key, v)[0]).join(', ')}.`);
    return hit;
  };
  const onOff = (args: Record<string, unknown>, was: boolean) => {
    if (typeof args.on === 'boolean') return args.on;
    const w = cleanPhrase(args.on ?? args.words);
    if (!w) return !was;
    return !/^(?:turn off|switch off|off|hide|no|without|dont|do not|stop|same)\b/.test(w);
  };

  // the look's own names for its colours: a hue ("blue") is never promised, since every skin has its own
  const COLOR_ALIASES: Record<string, WallColor> = { cool: 'info', fresh: 'success', warm: 'warning', bold: 'danger', soft: 'surface2', raised: 'surface2', plain: 'bg', page: 'bg', accent: 'accent' };
  const LOOK_WORDS = ['look', 'the look', 'the looks own', 'looks own', 'default', 'the default', 'normal', 'skin', 'the skin', 'the skins own', 'original', 'back'];
  /** A wallpaper from what was picked (`kind`, `color`, `gradient`, `owner` + `picture`) or said ("blue", "the sea gradient", "picture beach"). */
  const wallFrom = async (was: Wall, args: Record<string, unknown>): Promise<Wall> => {
    const next: Wall = { ...was };
    let kind = typeof args.kind === 'string' && (WALL_KINDS as readonly string[]).includes(args.kind) ? (args.kind as WallKind) : null;
    const said = cleanPhrase(args.words ?? '').replace(/^(?:to |the |a |an )+/, '').replace(/\s+(?:wallpaper|background)$/, '');
    if (!kind && said) {
      if (LOOK_WORDS.includes(said)) kind = 'look';
      else if (/^(?:a )?(?:picture|photo|image)\b/.test(said) || /\b(?:picture|photo|image)$/.test(said)) kind = 'picture';
      else if (/\bgradient\b/.test(said) || WALL_GRADIENTS.some((g) => said.split(' ').includes(g))) kind = 'gradient';
      else kind = 'color';
    }
    if (!kind) throw new ShellError('invalid', `Say which wallpaper: ${WALL_KINDS.map((k) => words('kind', k)[0].toLowerCase()).join(', ')}.`);
    next.kind = kind;
    // nothing named (A colour or A gradient pressed, "a colour wallpaper"): the one it had; the list shows to change it
    const colorSaid = said.replace(/\b(?:colou?r|plain)\b/g, '').trim() || (/^colou?r$/.test(said) ? '' : said);
    if (kind === 'color') next.color = args.color === undefined && !colorSaid ? was.color : chosen('color', WALL_COLORS, args.color, colorSaid, COLOR_ALIASES);
    const gradientSaid = said.replace(/\bgradient\b/g, '').trim();
    if (kind === 'gradient') next.gradient = args.gradient === undefined && !gradientSaid ? was.gradient : chosen('gradient', WALL_GRADIENTS, args.gradient, gradientSaid);
    if (kind === 'picture') {
      const pics = (await pictures()) ?? [];
      let pic: WallPicture | null = null;
      if (typeof args.picture === 'string') {
        pic = pics.find((x) => x.id === args.picture && (args.owner === undefined || x.owner === args.owner)) ?? null;
        if (!pic) throw new ShellError('not_available', 'That picture is not in your files.');
      } else {
        const name = said.replace(/^(?:a )?(?:picture|photo|image)\s*(?:of |called |named )?/, '').replace(/\s*(?:picture|photo|image)$/, '').trim();
        const plain = (n: string) => cleanPhrase(n.replace(/\.[A-Za-z0-9]{1,5}$/, ''));
        // nothing named (A picture pressed): the one it had, else the first of the person's pictures; the list shows to change it
        pic = name ? pics.find((x) => plain(x.name) === name || cleanPhrase(x.name) === name) ?? null : was.picture ?? pics[0] ?? null;
        if (!pic) {
          if (!pics.length) throw new ShellError('not_available', 'No picture is in your files on axHub yet. Keep a photo with any app that keeps files, then pick it as the wallpaper.');
          throw new ShellError(name ? 'not_available' : 'invalid', `${name ? `No picture called "${name}" is in your files.` : 'Say which picture.'} Your pictures: ${pics.slice(0, 8).map((x) => x.name).join(', ')}${pics.length > 8 ? ', …' : ''}.`);
        }
      }
      next.picture = pic;
    }
    return next;
  };
  const said = (w: Wall) => (w.kind === 'look' ? 'the look\'s own wallpaper' : w.kind === 'color' ? `the ${words('color', w.color)[0].toLowerCase()} colour` : w.kind === 'gradient' ? `the ${words('gradient', w.gradient)[0]} gradient` : `"${w.picture?.name ?? 'Picture'}"`);
  /** Change the wallpaper of a side: `dark` changes the dark one (it gets one of its own first); else the light one (both while there is one). */
  const setWall = async (side: WallSide | null, change: (w: Wall) => Promise<Wall> | Wall) => {
    const p = await prefs();
    if (side === 'dark') {
      const next = await change(p.dark ?? p.wall);
      await save({ ...p, dark: next });
      return answer(`The dark wallpaper is ${said(next)}.`, { side: 'dark' });
    }
    const next = await change(p.wall);
    await save({ ...p, wall: next });
    return answer(`The wallpaper${p.dark ? ' for light' : ''} is ${said(next)}.`, { side: p.dark ? 'light' : 'both' });
  };
  const sideOf = (args: Record<string, unknown>): WallSide | null => (args.side === 'dark' ? 'dark' : null);

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:look-${fn}`;
  const specs: ShellCommandSpec[] = [
    ...(o.openSettings ? [{
      id: C.settings, label: 'Open the wallpaper settings', group: 'Wallpaper', address: at('wallpaper-settings'),
      phrases: ['wallpaper settings', 'change the wallpaper', 'pick a wallpaper', 'open the wallpaper settings', 'set the wallpaper'],
      // the keyboard lands on the kind of wallpaper in force: the Wallpaper section's first choice
      run: async () => { await o.openSettings!(); const p = await prefs(); return { focus: `${DESKTOP_ADDRESS}/dialog:desktop-settings/button:wall-kind-${p.wall.kind}`, deskLook: await view(), message: 'The wallpaper is in Desktop settings, under Wallpaper.' }; },
    } satisfies ShellCommandSpec] : []),
    {
      id: C.buttons, label: 'Put a window\'s Close, Minimize and Maximize on the left or the right', group: 'Windows', address: at('window-buttons'),
      phrases: ['put the window buttons on the *', 'window buttons on the *', 'move the window buttons to the *', 'put the close button on the *', 'move the close button to the *', 'window buttons *'],
      run: async (args) => {
        const side = chosen('buttons', WINDOW_BUTTON_SIDES, args.side, args.words);
        await save({ ...(await prefs()), buttons: side });
        return answer(`Close, Minimize and Maximize are on the ${side} of every window, Close in the corner.`, { side });
      },
    },
    {
      id: C.bar, label: 'Pick how tall a window\'s bar is', group: 'Windows', address: at('window-bar'),
      phrases: ['window bar *', 'make the window bar *', 'title bar *', 'make the title bar *', 'window bar size *', 'make the window bars *'],
      run: async (args) => {
        const size = chosen('bar', WINDOW_BAR_SIZES, args.size, args.words, { big: 'large', bigger: 'large', tall: 'large', taller: 'large', huge: 'large', little: 'small', smaller: 'small', slim: 'small', thin: 'small', short: 'small', normal: 'medium', regular: 'medium', middle: 'medium' });
        await save({ ...(await prefs()), bar: size });
        return answer(`Every window's bar is ${words('bar', size)[0].toLowerCase()}.`, { size });
      },
    },
    {
      id: C.icons, label: 'Pick the size of the desktop\'s icons', group: 'Desktop', address: at('desktop-icons'),
      phrases: ['desktop icons *', 'make the desktop icons *', 'desktop icon size *', 'make the icons on the desktop *', 'make the icons *'],
      run: async (args) => {
        const size = chosen('icons', DESK_ICON_SIZES, args.size, args.words, { 'extra large': 'xlarge', 'extra big': 'xlarge', 'very big': 'xlarge', 'very large': 'xlarge', biggest: 'xlarge', huge: 'xlarge', big: 'large', bigger: 'large', little: 'small', smaller: 'small', tiny: 'small', normal: 'medium', regular: 'medium', middle: 'medium' });
        await save({ ...(await prefs()), icons: size });
        return answer(`The desktop's icons are ${words('icons', size)[0].toLowerCase()}.`, { size });
      },
    },
    {
      id: C.names, label: 'Show or hide the names under the desktop\'s icons', group: 'Desktop', address: at('desktop-names'),
      phrases: ['* icon names', '* the icon names', '* the names under the icons', '* names on the desktop', 'icons * names'],
      run: async (args) => {
        const was = await prefs();
        const on = onOff(args, was.names);
        await save({ ...was, names: on });
        return answer(on ? 'Each icon has its name under it.' : 'The desktop shows icons only. A screen reader still says each name.', { names: on });
      },
    },
    {
      id: C.wall, label: 'Pick the desktop\'s wallpaper', group: 'Wallpaper', address: at('wallpaper'),
      phrases: ['wallpaper *', 'set the wallpaper to *', 'make the wallpaper *', 'change the wallpaper to *', 'use * as the wallpaper', 'background *', 'set the background to *'],
      run: async (args) => setWall(sideOf(args), (w) => wallFrom(w, args)),
    },
    {
      id: C.wallDark, label: 'Pick the desktop\'s wallpaper for dark', group: 'Wallpaper', address: at('wallpaper-dark'),
      phrases: ['dark wallpaper *', 'set the dark wallpaper to *', 'make the dark wallpaper *', 'wallpaper for dark *', 'night wallpaper *'],
      run: async (args) => setWall('dark', (w) => wallFrom(w, args)),
    },
    {
      id: C.split, label: 'A different wallpaper for dark, or the same for both', group: 'Wallpaper', address: at('wallpaper-split'),
      // "use a different wallpaper for dark", "the same wallpaper for light and dark"
      phrases: ['* wallpaper for dark', '* wallpaper for light and dark', '* a separate dark wallpaper'],
      run: async (args) => {
        const p = await prefs();
        const w = cleanPhrase(args.words ?? '');
        const on = typeof args.on === 'boolean' ? args.on : w ? !/\b(?:same|one|no|off|stop|dont|without|not)\b/.test(w) : !p.dark;
        if (on && !p.dark) { await save({ ...p, dark: { ...p.wall } }); return answer('The dark side has a wallpaper of its own now (the same one to start with). Pick it under Wallpaper (dark).', { split: true }); }
        if (!on && p.dark) { await save({ ...p, dark: null }); return answer('The same wallpaper for light and dark.', { split: false }); }
        return answer(on ? 'The dark side already has a wallpaper of its own.' : 'Light and dark already share one wallpaper.', { split: on });
      },
    },
    {
      id: C.fit, label: 'Pick how a picture wallpaper fills the screen', group: 'Wallpaper', address: at('wallpaper-fit'),
      // "centre the wallpaper", "wallpaper fit the screen"
      phrases: ['wallpaper fit *', 'make the wallpaper * the screen', 'wallpaper * the screen', '* the wallpaper'],
      run: async (args) => {
        const fit = chosen('fit', WALL_FITS, args.fit, args.words, { cover: 'fill', fills: 'fill', whole: 'fit', fits: 'fit', all: 'fit', centre: 'center', middle: 'center' });
        return setWall(sideOf(args), (w) => {
          if (w.kind !== 'picture') throw new ShellError('invalid', 'Only a picture wallpaper fills the screen one way or another. Pick a picture first.');
          return { ...w, fit };
        });
      },
    },
    {
      id: C.dim, label: 'Pick how dim the wallpaper is', group: 'Wallpaper', address: at('wallpaper-dim'),
      phrases: ['dim the wallpaper *', 'wallpaper dim *', 'make the wallpaper dim *', 'dim the wallpaper', 'do not dim the wallpaper'],
      run: async (args) => {
        const w0 = cleanPhrase(args.dim ?? args.words ?? '');
        const dim = typeof args.dim === 'string' || w0 ? chosen('dim', WALL_DIMS, args.dim, w0, { not: 'none', no: 'none', off: 'none', little: 'light', bit: 'light', some: 'light', slightly: 'light', half: 'medium', more: 'strong', lot: 'strong', very: 'strong', much: 'strong' }) : 'medium';
        return setWall(sideOf(args), (w) => {
          if (w.kind === 'look') throw new ShellError('invalid', 'The look\'s own wallpaper is made to be read on: pick a colour, a gradient or a picture to dim it.');
          return { ...w, dim };
        });
      },
    },
    {
      id: C.pictures, label: 'List the pictures that can be a wallpaper', group: 'Wallpaper', address: at('wallpaper-pictures'),
      phrases: ['which pictures can be the wallpaper', 'list my wallpaper pictures', 'wallpaper pictures'],
      run: async () => {
        const pics = await pictures();
        if (pics === null) throw new ShellError('not_available', 'There is no file store here, so there is no picture to pick.');
        return { pictures: pics, message: pics.length ? `${pics.length} picture${pics.length === 1 ? '' : 's'}: ${pics.slice(0, 8).map((x) => x.name).join(', ')}${pics.length > 8 ? ', …' : ''}.` : 'No picture is in your files on axHub yet.' };
      },
    },
    {
      id: C.wallReset, label: 'Put the wallpaper back as it was', group: 'Wallpaper', address: at('wallpaper-reset'),
      phrases: ['put the wallpaper back', 'reset the wallpaper', 'put the wallpaper back as it was', 'default wallpaper'],
      run: async () => { await save({ ...(await prefs()), wall: { ...WALL_DEFAULT }, dark: null }); return answer('The desktop wears the look\'s own wallpaper again, light and dark.'); },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `how the desktop looks could not add its commands: ${extended.message}`);
  // an app that leaves takes its files with it: a link kept for one of its pictures goes too
  const offs = [shell.on('app.uninstalled', (d) => { const id = isObj(d) && typeof d.id === 'string' ? d.id : ''; for (const k of [...links.keys()]) if (k.startsWith(`apps/${id}:`) || k.startsWith(`plugins/${id}:`)) links.delete(k); }), shell.on('signed.out', () => links.clear())];

  return Object.freeze({ frame: DESK_LOOK_MODULE, prefs, state, view, dispose: () => { for (const off of offs) off(); links.clear(); } });
}
