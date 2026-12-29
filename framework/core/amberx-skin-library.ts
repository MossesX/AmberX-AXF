/**
 * amberx-skin-library@1: every person's own skins. What the Skin Manager (the desktop plugin `skins`) draws, and what
 * the desktop wears.
 *
 * The shell ships its preset skins (`PRESET_SKINS`, framework/libs/skins) and the skin preview that picks one
 * (amberx-skin-preview@1, `amberx-skins.ts`). This engine adds, for whoever's shell it runs in (the owner's, or a
 * user's own: every user has a shell of their own, and everything below is saved under their own id):
 *
 *   groups        the presets in Professional and Fun, then the copies shared with everybody, then their own copies
 *   favorites     marked, and listed first in their group
 *   hidden        a skin they do not want in the list; the Skin list in Appearance leaves it out too. Back in one press
 *   try it on     the real desktop and every open window wear the skin at once (`trying()`, read by the host when it
 *                 compiles the look). Nothing is saved: Keep uses it, Put it back (or closing the Skin Manager's
 *                 window, or signing out) goes back to the skin in use
 *                 Picking a skin any way (Use, the Skin list in Settings, by voice, back to the default, a side)
 *                 ends the try-on (`settle()`), so what was picked is on the desktop at once
 *   a copy        of any skin (amberx-skin-copy@1): its own name and up to six changes, each one of a list or a colour
 *                 (main color, corners, spacing, table rows plain or shaded, icon style, wallpaper). A copy is a recipe,
 *                 not a file: `copyAssets` turns the recipes into skin, colour theme and style theme assets on top of the
 *                 ones that ship, so the framework's own engines compile it like any skin. The skins that ship are never
 *                 changed or deleted. A copy deleted while in use (or while tried on) falls back to the skin it came from
 *   shared        the owner can offer a copy of his to everybody (it shows in every user's list, read-only, and can be
 *                 copied), and pick the skin an account starts with until it picks one of its own (`starter()`)
 *
 * The rows (all Postgres on axHub, through the shell's store; nothing in a file, nothing in the browser):
 *   the person's own    `skin-library.json` (favorites, hidden, the ids of their copies) and one row per copy
 *                       (`tables/skin-copies/<id>.json`), in the shell's own part of the store, under their own id
 *   everybody's         `skin-shared.json` (the copies offered, the starter skin) and one row per offered copy
 *                       (`tables/skin-offers/<id>.json`), in the console's own rows: written by the owner's shell, read
 *                       by every shell (`createSharedSkins`)
 *
 * What is on the Skin Manager's screen (the search, the side the cards are shown in, the card opened, the copy being
 * changed, a question asked) is the running shell's, like its windows: per person, never saved.
 *
 * Every press is a command of the shell (`amberx.skins.*`, the preview's family: a user may run them, except the two
 * that are the owner's, `skins.offer` and `skins.starter`, registered in the owner's shell only), with an address and
 * words to say, so it works by voice, REST and MCP the same as by a tap.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import skinsLibrary from '../libs/skins/library.json';
import { DESKTOP_ADDRESS } from './amberx-desktop';
import { LOOK_DOC, lookCss, previewLook, shellLook, skinCardScope, skinShips, type LookAsset, type LookAssets, type LookMode, type LookScheme } from './amberx-look';
import { PRESET_SKINS } from './amberx-settings';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellContext, type ShellStore } from './amberx-shell';
import { SKIN_COMMANDS, SKIN_PREVIEW_SCHEMES, skinDeskWords, type SkinDeskPart } from './amberx-skins';
import { normalizeAppearance } from './engines/appearance';
import { SPACINGS } from './engines/spacing';
import { DESK_WALL_STYLES } from './engines/desk-skin.mjs';
import { skinModePair } from './engines/skin-modes.mjs';

export const SKIN_LIBRARY_FRAME = 'amberx-skin-library@1';
export const SKIN_COPY_FRAME = 'amberx-skin-copy@1';
/** The app id of the Skin Manager on the desktop (the plugin folder `skins`): the dock's Skins button opens it. */
export const SKIN_MANAGER_APP = 'skins';
/** The person's own rows, in the shell's own part of the store. */
export const SKIN_LIBRARY_DOC = 'skin-library.json';
export const SKIN_COPIES_TABLE = 'skin-copies';
export const skinCopyPath = (id: string) => `tables/${SKIN_COPIES_TABLE}/${id}.json`;
/** Everybody's: the console's own rows. */
export const SKIN_SHARED_DOC = 'skin-shared.json';
export const SKIN_OFFERS_TABLE = 'skin-offers';
export const skinOfferPath = (id: string) => `tables/${SKIN_OFFERS_TABLE}/${id}.json`;
/** How many copies a person may keep, and how many the owner may offer. */
export const SKIN_COPIES_MAX = 24;
export const SKIN_OFFERS_MAX = 24;
export const SKIN_NAME_MAX = 40;
/** A copy's id: `copy-` and a slug of its name, then four letters or digits so two copies of one name differ. */
export const SKIN_COPY_ID_RE = /^copy-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The commands this engine adds (registered as `amberx.<id>`, the preview's family). */
export const SKIN_LIBRARY_COMMANDS = Object.freeze({
  library: 'skins.library', find: 'skins.find', look: 'skins.look', card: 'skins.card', cardClose: 'skins.card.close',
  tryOn: 'skins.try', keep: 'skins.keep', putBack: 'skins.putback', favorite: 'skins.favorite', hide: 'skins.hide', unhideAll: 'skins.unhide',
  copy: 'skins.copy', edit: 'skins.edit', editClose: 'skins.edit.close', rename: 'skins.rename', change: 'skins.change', changeReset: 'skins.change.reset',
  remove: 'skins.delete', ask: 'skins.ask', askClose: 'skins.ask.close', offer: 'skins.offer', starter: 'skins.starter',
} as const);
/** The two that are the owner's alone (amberx-access@1 lists them as his). */
export const SKIN_OWNER_COMMANDS = Object.freeze([SKIN_LIBRARY_COMMANDS.offer, SKIN_LIBRARY_COMMANDS.starter]);

/** The groups of the list, in order. */
export const SKIN_GROUPS = Object.freeze([
  { id: 'professional', label: 'Professional', hint: 'Calm skins for work' },
  { id: 'fun', label: 'Fun', hint: 'Bolder colours and shapes' },
  { id: 'shared', label: 'Shared with everybody', hint: 'Copies the owner offers to every account' },
  { id: 'copies', label: 'Your copies', hint: 'Skins you copied and changed' },
] as const);
export type SkinGroup = (typeof SKIN_GROUPS)[number]['id'];
/** Which group each preset is in: the skins library's Fun group (framework/libs/skins/library.json); any other preset is Professional. */
export const SKIN_FUN: readonly string[] = Object.freeze([...skinsLibrary.skins.groups.fun]);

/* ================================================================== a copy: a recipe of changes */

/** The corners a copy can have, as the style theme's radii (small, medium, large) and the window edge's corners. */
export const SKIN_CORNERS = Object.freeze({
  square: { label: 'Square', radius: { sm: 2, md: 2, lg: 4 } },
  soft: { label: 'Soft', radius: { sm: 4, md: 6, lg: 10 } },
  round: { label: 'Round', radius: { sm: 8, md: 12, lg: 16 } },
  xl: { label: 'Very round', radius: { sm: 12, md: 18, lg: 24 } },
} as const);
export const SKIN_SPACING_WORDS: Readonly<Record<string, string>> = Object.freeze({ tight: 'Tight', compact: 'Compact', regular: 'Roomy' });
export const SKIN_ROWS = Object.freeze({ plain: 'Plain', shaded: 'Every other row shaded' } as const);
/** The icon packs a copy can pick, by their style. */
export const SKIN_ICON_PACKS: ReadonlyArray<{ id: string; label: string }> = Object.freeze([
  { id: 'amberx-outline', label: 'Outline' }, { id: 'pack-021', label: 'Two-tone' }, { id: 'pack-053', label: 'Sharp' },
]);
const WALL_WORDS: Record<string, string> = { aurora: 'Aurora', mesh: 'Mesh', horizon: 'Horizon', grid: 'Grid', dots: 'Dots', solid: 'Plain colour', scan: 'Scan lines', dune: 'Dunes', paper: 'Paper', glass: 'Glass' };

/** The parts of a skin a copy can change, in the order the editor shows them. */
export const SKIN_COPY_PARTS = Object.freeze([
  { id: 'accent', label: 'Main color', hint: 'Buttons, links, the one in use, the focus ring. Pick one or type a colour like #2563eb.' },
  { id: 'corners', label: 'Corners', hint: 'How round buttons, cards, windows and dialogs are' },
  { id: 'spacing', label: 'Spacing', hint: 'How much room there is between things' },
  { id: 'rows', label: 'Table rows', hint: 'Plain, or every other row shaded' },
  { id: 'icons', label: 'Icon style', hint: 'How the icons are drawn' },
  { id: 'wallpaper', label: 'Wallpaper', hint: 'The skin\'s own wallpaper, light and dark (a wallpaper of your own still wins)' },
] as const);
export type SkinCopyPart = (typeof SKIN_COPY_PARTS)[number]['id'];
export const SKIN_COPY_PART_IDS: readonly SkinCopyPart[] = Object.freeze(SKIN_COPY_PARTS.map((p) => p.id));

export interface SkinCopy {
  $axf: typeof SKIN_COPY_FRAME;
  id: string;
  name: string;
  /** the skin it was copied from: a preset, or another copy's own `from` (a copy is always of a skin that ships) */
  from: string;
  changes: Partial<Record<SkinCopyPart, string>>;
  at: string;
  by: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const HEX = /^#[0-9a-f]{6}$/i;
const clean = (v: unknown, cap = SKIN_NAME_MAX): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);

/** What a part may be set to (a colour is checked on its own). */
export function copyPartChoices(part: SkinCopyPart, assets?: LookAssets): Array<{ id: string; label: string }> {
  switch (part) {
    case 'corners': return Object.entries(SKIN_CORNERS).map(([id, c]) => ({ id, label: c.label }));
    case 'spacing': return SPACINGS.map((id) => ({ id, label: SKIN_SPACING_WORDS[id] ?? id }));
    case 'rows': return Object.entries(SKIN_ROWS).map(([id, label]) => ({ id, label }));
    case 'icons': return SKIN_ICON_PACKS.filter((p) => !assets || !!assets('icon-pack', p.id));
    case 'wallpaper': return DESK_WALL_STYLES.map((id: string) => ({ id, label: WALL_WORDS[id] ?? id }));
    case 'accent': {
      // the main colours of every colour theme that ships with a preset: picked from assets, never made up here
      if (!assets) return [];
      const out: Array<{ id: string; label: string }> = [];
      for (const id of PRESET_SKINS) {
        const s = assets('skin', id);
        if (!s) continue;
        const pair = skinModePair(s);
        for (const t of [pair.light, pair.dark]) {
          const theme = assets('color-theme', t);
          const accent = String((theme?.data.tokens as Record<string, string> | undefined)?.accent ?? '').toLowerCase();
          if (HEX.test(accent) && !out.some((x) => x.id === accent)) out.push({ id: accent, label: `${theme!.name ?? t} (${accent})` });
        }
      }
      return out;
    }
    default: return [];
  }
}

/** What is wrong with a value for a part ('' = nothing). */
export function copyPartProblem(part: unknown, value: unknown, assets?: LookAssets): string {
  if (!SKIN_COPY_PART_IDS.includes(part as SkinCopyPart)) return `A copy changes one of: ${SKIN_COPY_PARTS.map((p) => p.label).join(', ')}.`;
  const p = part as SkinCopyPart;
  if (p === 'accent') return typeof value === 'string' && HEX.test(value.trim()) ? '' : 'A main color is written like #2563eb (a # and six letters or digits).';
  const choices = copyPartChoices(p, assets);
  return choices.some((c) => c.id === value) ? '' : `${SKIN_COPY_PARTS.find((x) => x.id === p)!.label} is one of: ${choices.map((c) => c.label).join(', ')}.`;
}

/** A saved row read back as a copy, or null when it is not one. Unknown changes are dropped. */
export function skinCopyOf(raw: unknown): SkinCopy | null {
  if (!isObj(raw) || raw.$axf !== SKIN_COPY_FRAME || typeof raw.id !== 'string' || !SKIN_COPY_ID_RE.test(raw.id) || raw.id.length > 48) return null;
  if (typeof raw.from !== 'string' || !/^[a-z0-9][a-z0-9-]{1,47}$/.test(raw.from) || SKIN_COPY_ID_RE.test(raw.from)) return null;
  const name = clean(raw.name);
  if (!name) return null;
  const changes: SkinCopy['changes'] = {};
  if (isObj(raw.changes)) for (const k of SKIN_COPY_PART_IDS) { const v = raw.changes[k]; if (typeof v === 'string' && !copyPartProblem(k, v)) changes[k] = k === 'accent' ? v.toLowerCase() : v; }
  return { $axf: SKIN_COPY_FRAME, id: raw.id, name, from: raw.from, changes, at: typeof raw.at === 'string' ? raw.at : '', by: typeof raw.by === 'string' ? raw.by : '' };
}

/** A new copy's id from its name: `copy-<slug>-<four>`. */
export function copyIdOf(name: string, taken: (id: string) => boolean, salt: () => string): string {
  const slug = clean(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'skin';
  for (let i = 0; i < 50; i++) {
    const id = `copy-${slug}-${salt().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4).padEnd(4, '0')}`;
    if (!taken(id)) return id;
  }
  throw new ShellError('failed', 'a new copy could not be given an id');
}

const hexRgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const lum = (hex: string): number => {
  const c = hexRgb(hex).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** The alpha of a theme's own soft accent (`rgba(…, a)`), so a new main colour keeps the theme's own softness. */
const softAlpha = (soft: unknown): number => { const m = /rgba?\([^)]*,\s*([0-9.]+)\s*\)$/.exec(String(soft ?? '')); const a = m ? Number(m[1]) : NaN; return Number.isFinite(a) && a > 0 && a < 1 ? a : 0.12; };

/** The colour theme of a copy on one side: the skin's own, with the copy's main colour and table rows. */
function copyTheme(theme: LookAsset, copy: SkinCopy, id: string): LookAsset {
  const tokens = { ...((theme.data.tokens ?? {}) as Record<string, string>) };
  const accent = copy.changes.accent;
  if (accent) {
    tokens.accent = accent;
    tokens.focus = accent;
    // the words on the main colour: whichever of the theme's own text and page colours reads better on it
    const words = [tokens.accentText, tokens.text, tokens.bg, tokens.surface].filter((c): c is string => typeof c === 'string' && HEX.test(c));
    if (words.length) tokens.accentText = words.reduce((best, c) => (contrast(c, accent) > contrast(best, accent) ? c : best), words[0]!);
    const [r, g, b] = hexRgb(accent);
    tokens.accentSoft = `rgba(${r},${g},${b},${softAlpha(tokens.accentSoft)})`;
  }
  if (copy.changes.rows === 'shaded') tokens.gridRowAltBg = tokens.surface2 ?? tokens.surface3 ?? tokens.surface ?? 'transparent';
  else if (copy.changes.rows === 'plain') tokens.gridRowAltBg = 'transparent';
  return { ...theme, id, name: `${copy.name} (${String(theme.data.scheme ?? '')})`, data: { ...theme.data, tokens } };
}

/** The corners a style theme has, as one of the copy's words. */
const cornersOf = (style: LookAsset | null | undefined): keyof typeof SKIN_CORNERS => {
  const md = Number((style?.data.radius as { md?: unknown } | undefined)?.md);
  return !Number.isFinite(md) ? 'round' : md <= 3 ? 'square' : md <= 7 ? 'soft' : md <= 13 ? 'round' : 'xl';
};

/** What a part of a copy is now: its change, or what the skin it came from has. */
export function copyPartValue(assets: LookAssets, copy: Pick<SkinCopy, 'from' | 'changes'>, part: SkinCopyPart): string {
  const changed = copy.changes[part];
  if (changed) return changed;
  const skin = assets('skin', copy.from);
  if (!skin) return '';
  const pair = skinModePair(skin);
  const light = assets('color-theme', pair.light);
  const tokens = (light?.data.tokens ?? {}) as Record<string, string>;
  switch (part) {
    case 'accent': return String(tokens.accent ?? '').toLowerCase();
    case 'corners': return cornersOf(assets('style-theme', String(skin.data.styleTheme ?? '')));
    case 'spacing': { const s = String((skin.data.extras as { spacing?: unknown } | undefined)?.spacing ?? ''); return (SPACINGS as readonly string[]).includes(s) ? s : 'regular'; }
    case 'rows': return tokens.gridRowAltBg && tokens.gridRowAltBg !== 'transparent' ? 'shaded' : 'plain';
    case 'icons': return String(skin.data.iconPack ?? '');
    case 'wallpaper': return String((((skin.data.desktop ?? {}) as Record<string, unknown>).wallpaper as { light?: unknown } | undefined)?.light ?? '');
    default: return '';
  }
}

/** The assets a copy comes to: its skin, its two colour themes and its style theme. Null when its skin does not ship. */
export function copyAssetsOf(base: LookAssets, copy: SkinCopy): LookAsset[] | null {
  const from = base('skin', copy.from);
  if (!from || !skinShips(base, copy.from)) return null;
  const pair = skinModePair(from);
  const ids = { light: `${copy.id}--light`, dark: `${copy.id}--dark`, style: `${copy.id}--style` };
  const light = copyTheme(base('color-theme', pair.light)!, copy, ids.light);
  const dark = copyTheme(base('color-theme', pair.dark)!, copy, ids.dark);
  const style0 = base('style-theme', String(from.data.styleTheme ?? ''))!;
  const corners = copy.changes.corners as keyof typeof SKIN_CORNERS | undefined;
  const style: LookAsset = { ...style0, id: ids.style, name: `${copy.name} style`, data: { ...style0.data, ...(corners && SKIN_CORNERS[corners] ? { radius: { ...SKIN_CORNERS[corners].radius } } : {}) } };
  const desktop = { ...((from.data.desktop ?? {}) as Record<string, Record<string, string>>) };
  if (corners) {
    desktop.frame = { ...(desktop.frame ?? {}), corners };
    // menus and dialogs follow the radii of the style theme
    desktop.menus = { ...(desktop.menus ?? {}), corners: 'asset' };
    desktop.dialogs = { ...(desktop.dialogs ?? {}), corners: 'asset' };
  }
  if (copy.changes.wallpaper) desktop.wallpaper = { light: copy.changes.wallpaper, dark: copy.changes.wallpaper };
  const skin: LookAsset = {
    ...from, id: copy.id, name: copy.name,
    data: {
      ...from.data, colorTheme: ids.light, colorThemes: { light: ids.light, dark: ids.dark }, styleTheme: ids.style, desktop,
      ...(copy.changes.spacing ? { extras: { ...((from.data.extras ?? {}) as Record<string, unknown>), spacing: copy.changes.spacing } } : {}),
      ...(copy.changes.icons ? { iconPack: copy.changes.icons } : {}),
      preview: { caption: `A copy of ${from.name ?? copy.from}` },
    },
  };
  return [skin, light, dark, style];
}

/**
 * The host's assets with every copy on top: each copy is a skin with its own colour and style themes, compiled by the
 * framework's own engines like any other. A copy can never stand in for an asset that ships. Pure.
 */
export function copyAssets(base: LookAssets, copies: readonly SkinCopy[]): LookAssets {
  const extra = new Map<string, LookAsset>();
  for (const c of copies) for (const a of copyAssetsOf(base, c) ?? []) extra.set(`${a.type}/${a.id}`, a);
  return (type, id) => base(type, id) ?? extra.get(`${type}/${id}`) ?? null;
}

/* ================================================================== everybody's: what the owner offers */

export interface SharedSkinsState { offered: SkinCopy[]; starter: string | null }
/** The copies the owner offers and the skin an account starts with: the console's own rows. */
export interface SharedSkins {
  read(): Promise<SharedSkinsState>;
  /** only the owner's shell writes */
  offer?(copy: SkinCopy, on: boolean): Promise<void>;
  setStarter?(skin: string | null): Promise<void>;
}

/**
 * The shared rows, read and written as the console (`asConsole`): every shell reads them, only the owner's is handed
 * the writes. No store = nothing is shared.
 */
export function createSharedSkins(o: { store: () => ShellStore | null | undefined; asConsole: <T>(run: () => Promise<T>) => Promise<T>; owner: boolean }): SharedSkins {
  const doc = async (s: ShellStore) => { const d = await s.value(SKIN_SHARED_DOC, null); return isObj(d) ? d : {}; };
  const read = () => o.asConsole(async (): Promise<SharedSkinsState> => {
    const s = o.store();
    if (!s) return { offered: [], starter: null };
    const d = await doc(s);
    const offered: SkinCopy[] = [];
    for (const id of Array.isArray(d.offered) ? d.offered.slice(0, SKIN_OFFERS_MAX) : []) {
      if (typeof id !== 'string' || !SKIN_COPY_ID_RE.test(id)) continue;
      const c = skinCopyOf(await s.value(skinOfferPath(id), null));
      if (c) offered.push(c);
    }
    return { offered, starter: typeof d.starter === 'string' && /^[a-z0-9][a-z0-9-]{1,47}$/.test(d.starter) ? d.starter : null };
  });
  const need = (): ShellStore => { const s = o.store(); if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: nothing can be shared'); return s; };
  if (!o.owner) return { read };
  return {
    read,
    offer: (copy, on) => o.asConsole(async () => {
      const s = need();
      const d = await doc(s);
      const ids = (Array.isArray(d.offered) ? d.offered : []).filter((x): x is string => typeof x === 'string' && x !== copy.id);
      if (on) {
        if (ids.length >= SKIN_OFFERS_MAX) throw new ShellError('invalid', `${SKIN_OFFERS_MAX} copies are offered already: stop offering one first.`);
        await s.set(skinOfferPath(copy.id), copy);
        ids.push(copy.id);
      } else await s.delete(skinOfferPath(copy.id));
      await s.set(SKIN_SHARED_DOC, { ...d, $axf: SKIN_LIBRARY_FRAME, offered: ids });
    }),
    setStarter: (skin) => o.asConsole(async () => {
      const s = need();
      const d = await doc(s);
      await s.set(SKIN_SHARED_DOC, { ...d, $axf: SKIN_LIBRARY_FRAME, starter: skin });
    }),
  };
}

/* ================================================================== the view the Skin Manager draws */

export interface SkinLibraryCard {
  id: string; name: string; caption: string; group: SkinGroup;
  kind: 'preset' | 'copy' | 'shared';
  /** where it is in the order the skins ship in (favorites aside) */
  order: number;
  /** for a copy: the skin it came from */
  from?: { id: string; name: string };
  inUse: boolean; favorite: boolean; hidden: boolean; trying: boolean;
  /** a copy of the owner's that every account sees */
  offered: boolean;
  /** what a new account starts with */
  starter: boolean;
  /** who offered it (a shared copy) */
  by?: string;
}
export interface SkinLibraryEdit {
  copy: SkinCopy;
  parts: Array<{ id: SkinCopyPart; label: string; hint: string; value: string; changed: boolean; options: Array<{ id: string; label: string }> }>;
  inUse: boolean;
}
export interface SkinLibraryView {
  $axf: typeof SKIN_LIBRARY_FRAME;
  /** the owner's shell: he can offer copies and pick what a new account starts with */
  owner: boolean;
  search: string;
  /** the side the cards (and a skin tried on) are shown in */
  side: LookMode;
  sides: Array<{ id: LookMode; label: string; hint: string; on: boolean }>;
  inForce: { id: string; name: string; mode: LookMode; picked: boolean; source: string };
  trying: { skin: string; name: string; mode: LookMode } | null;
  groups: ReadonlyArray<{ id: SkinGroup; label: string; hint: string }>;
  /** every skin, favorites first in their group; hidden ones are here with `hidden` (the list leaves them out) */
  cards: SkinLibraryCard[];
  /** the card opened for a bigger look */
  open: (SkinLibraryCard & { description: string; themes: { light: string; dark: string }; styleTheme: string; desk: SkinDeskPart[] }) | null;
  edit: SkinLibraryEdit | null;
  /** a question asked before something that destroys */
  ask: { kind: 'delete'; copy: string; name: string; inUse: boolean; from: string } | null;
  starter: string | null;
  copies: { count: number; max: number };
  /** what the cards' pictures are drawn with: `/skins.css?k=<key>` (it changes when a copy does) */
  sheet: string;
}

export interface SkinLibrary {
  readonly frame: typeof SKIN_LIBRARY_FRAME;
  /** the host's assets with this person's copies and the offered ones on top (call `load` first for the latest) */
  assets: LookAssets;
  /** read the rows again (at most once a second unless something here changed) */
  load(force?: boolean): Promise<void>;
  /** the skin tried on and its side, or null */
  trying(): { skin: string; mode: LookMode } | null;
  /**
   * A skin was picked (Use, the Skin list in Settings, by voice, back to the default, a side): the try-on ends, so
   * the desktop wears what was picked at once instead of the skin that was being tried on.
   */
  settle(): void;
  /** the skin an account starts with until it picks one (a user's shell only; null in the owner's) */
  starter(): Promise<string | null>;
  /** the skins the Skin list in Appearance offers: every one not hidden, presets first then copies */
  listed(): Array<{ id: string; name: string; caption: string; group: string }>;
  /** the ids of the skins this person hid */
  hidden(): ReadonlySet<string>;
  view(): Promise<SkinLibraryView>;
  /** the stylesheet the cards' pictures wear: every skin in the list, each side, scoped to its card */
  cardCss(): string;
  /** changes whenever a copy, a pick or the list changes: the host adds it to the look's key */
  rev(): string;
  dispose(): void;
}

const SIDE_OF = (v: unknown): LookMode | undefined => {
  const w = String(v ?? '').toLowerCase().replace(/\s+(?:mode|side)$/, '').trim();
  return w === 'light' || w === 'dark' ? w : w === 'system' || w === 'device' || w === 'follow the device' ? 'system' : undefined;
};
const command = (id: string) => `amberx.${id}`;
export const SKIN_LIBRARY_ADDRESS = `${DESKTOP_ADDRESS}/function:skins-library`;

export function createSkinLibrary(o: {
  shell: AmberxShell;
  /** the assets the host ships */
  assets: LookAssets;
  /** the shell's own part of the store; none = the shell's database */
  store?: () => ShellStore | null | undefined;
  /** everybody's rows (what the owner offers, the starter skin); none = nothing is shared */
  shared?: SharedSkins;
  /** the owner's shell (offers and the starter are his) */
  owner?: boolean;
  presets?: readonly string[];
  now?: () => string;
  /** four letters or digits for a new copy's id */
  salt?: () => string;
}): SkinLibrary {
  const { shell } = o;
  const owner = o.owner === true;
  const now = o.now ?? (() => new Date().toISOString());
  const salt = o.salt ?? (() => Math.random().toString(36).slice(2, 6));
  const presets = (o.presets ?? PRESET_SKINS).filter((id) => skinShips(o.assets, id));

  /* ---------------- the rows, held between reads ---------------- */

  let mine: { favorites: string[]; hidden: string[]; copies: string[] } = { favorites: [], hidden: [], copies: [] };
  let copies: SkinCopy[] = [];
  let shared: SharedSkinsState = { offered: [], starter: null };
  let overlay: LookAssets = o.assets;
  let readAt = 0;
  let revN = 0;
  const rebuild = () => { overlay = copyAssets(o.assets, [...shared.offered, ...copies]); revN += 1; };

  const storeOf = (): ShellStore | null => {
    try { return o.store ? o.store() ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null; } catch { return null; }
  };
  const need = (): ShellStore => { const s = storeOf(); if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: nothing about skins can be saved'); return s; };
  const ids = (v: unknown, max = 200): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{1,47}$/.test(x)).slice(0, max) : []);

  const load = async (force = false): Promise<void> => {
    if (!force && Date.now() - readAt < 1000) return;
    const s = storeOf();
    let nextMine = { favorites: [] as string[], hidden: [] as string[], copies: [] as string[] };
    const nextCopies: SkinCopy[] = [];
    if (s) {
      try {
        const d = await s.value(SKIN_LIBRARY_DOC, null);
        if (isObj(d)) nextMine = { favorites: ids(d.favorites), hidden: ids(d.hidden), copies: ids(d.copies, SKIN_COPIES_MAX) };
        for (const id of nextMine.copies) { const c = skinCopyOf(await s.value(skinCopyPath(id), null)); if (c) nextCopies.push(c); }
      } catch { return; }
    }
    let nextShared: SharedSkinsState = { offered: [], starter: null };
    try { if (o.shared) nextShared = await o.shared.read(); } catch { nextShared = shared; }
    const changed = JSON.stringify([nextMine, nextCopies, nextShared]) !== JSON.stringify([mine, copies, shared]);
    mine = nextMine; copies = nextCopies; shared = nextShared; readAt = Date.now();
    if (changed) rebuild();
  };
  const saveMine = async () => { await need().set(SKIN_LIBRARY_DOC, { $axf: SKIN_LIBRARY_FRAME, ...mine }); readAt = 0; };

  /* ---------------- what is on screen (the running shell's; never saved) ---------------- */

  let trying: { skin: string; mode: LookMode } | null = null;
  const ui = { search: '', side: 'system' as LookMode, open: '', edit: '', ask: null as SkinLibraryView['ask'] };
  const reset = () => { trying = null; ui.search = ''; ui.open = ''; ui.edit = ''; ui.ask = null; };

  /* ---------------- reading ---------------- */

  const appearance = async (): Promise<unknown> => { const s = storeOf(); if (!s) return null; try { return await s.value(LOOK_DOC, null); } catch { return null; } };
  const inForce = async (): Promise<SkinLibraryView['inForce']> => {
    let doc = await appearance();
    const st = !owner && !normalizeAppearance(doc)?.skin ? shared.starter : null;
    if (st && skinShips(overlay, st)) doc = { $axf: 'appearance@1', skin: { id: st } };
    const look = shellLook(overlay, doc);
    return { id: look.skin.id, name: look.skin.name, mode: look.mode, picked: !st && look.source === 'axhub' && normalizeAppearance(doc)?.skin?.id === look.skin.id, source: st ? 'starter-pick' : look.source };
  };
  const all = (): Array<{ id: string; name: string; caption: string; kind: SkinLibraryCard['kind']; group: SkinGroup; copy?: SkinCopy }> => [
    ...presets.map((id) => { const a = o.assets('skin', id)!; const p = isObj(a.data.preview) ? a.data.preview : {}; return { id, name: a.name ?? id, caption: typeof p.caption === 'string' ? p.caption : '', kind: 'preset' as const, group: (SKIN_FUN.includes(id) ? 'fun' : 'professional') as SkinGroup }; }),
    ...shared.offered.filter((c) => skinShips(overlay, c.id) && !copies.some((m) => m.id === c.id)).map((c) => ({ id: c.id, name: c.name, caption: `Shared by ${c.by || 'the owner'}: a copy of ${o.assets('skin', c.from)?.name ?? c.from}`, kind: 'shared' as const, group: 'shared' as SkinGroup, copy: c })),
    ...copies.filter((c) => skinShips(overlay, c.id)).map((c) => ({ id: c.id, name: c.name, caption: `A copy of ${o.assets('skin', c.from)?.name ?? c.from}`, kind: 'copy' as const, group: 'copies' as SkinGroup, copy: c })),
  ];
  const nameOf = (id: string) => all().find((s) => s.id === id)?.name ?? overlay('skin', id)?.name ?? id;
  const words = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();
  /** The skin a command names: its id, its name, or the start of its name. */
  const skinOf = (asked: unknown) => {
    const w = words(asked).replace(/\s+(?:skin|theme)$/, '').replace(/^the\s+/, '');
    const list = all();
    const hit = list.find((s) => s.id === asked) ?? list.find((s) => words(s.name) === w || s.id === w) ?? (w ? list.find((s) => words(s.name).startsWith(w)) : undefined);
    if (!hit) throw new ShellError('not_available', `No skin called "${String(asked ?? '')}" is here: ${list.map((s) => s.name).join(', ')}.`);
    return hit;
  };
  const copyOfMine = (asked: unknown): SkinCopy => {
    const hit = skinOf(asked);
    if (hit.kind !== 'copy' || !hit.copy) throw new ShellError('invalid', `${hit.name} ${hit.kind === 'preset' ? 'ships with AmberX and is never changed or deleted' : 'is shared by the owner and is read-only'}. Make a copy of it to change it.`);
    return hit.copy;
  };

  const view = async (): Promise<SkinLibraryView> => {
    await load();
    const force = await inForce();
    // a tried-on or opened skin that went away (its copy was deleted somewhere else) is let go of
    if (trying && !skinShips(overlay, trying.skin)) trying = null;
    if (ui.open && !all().some((s) => s.id === ui.open)) ui.open = '';
    if (ui.edit && !copies.some((c) => c.id === ui.edit)) ui.edit = '';
    const fav = new Set(mine.favorites);
    const hid = new Set(mine.hidden);
    const order = SKIN_GROUPS.map((g) => g.id);
    const cards: SkinLibraryCard[] = all().map((s, order) => ({
      id: s.id, name: s.name, caption: s.caption, group: s.group, kind: s.kind, order,
      ...(s.copy ? { from: { id: s.copy.from, name: o.assets('skin', s.copy.from)?.name ?? s.copy.from } } : {}),
      inUse: force.id === s.id, favorite: fav.has(s.id), hidden: hid.has(s.id), trying: trying?.skin === s.id,
      offered: shared.offered.some((c) => c.id === s.id), starter: shared.starter === s.id,
      ...(s.kind === 'shared' && s.copy?.by ? { by: s.copy.by } : {}),
    }));
    const q = words(ui.search);
    const shown = cards
      .filter((c) => !q || q.split(' ').every((w) => words(`${c.name} ${c.caption} ${SKIN_GROUPS.find((g) => g.id === c.group)!.label}`).includes(w)))
      .map((c, i) => ({ c, i }))
      .sort((a, b) => order.indexOf(a.c.group) - order.indexOf(b.c.group) || Number(b.c.favorite) - Number(a.c.favorite) || a.i - b.i)
      .map((x) => x.c);
    const openCard = ui.open ? cards.find((c) => c.id === ui.open) ?? null : null;
    const look = openCard ? shellLook(overlay, null, openCard.id) : null;
    const editing = ui.edit ? copies.find((c) => c.id === ui.edit) ?? null : null;
    return {
      $axf: SKIN_LIBRARY_FRAME, owner, search: ui.search, side: ui.side,
      sides: SKIN_PREVIEW_SCHEMES.map((m) => ({ id: m.id, label: m.id === 'system' ? 'Follow the device' : m.label, hint: m.hint, on: m.id === ui.side })),
      inForce: force,
      trying: trying ? { skin: trying.skin, name: nameOf(trying.skin), mode: trying.mode } : null,
      groups: SKIN_GROUPS,
      cards: shown,
      open: openCard && look ? {
        ...openCard, description: String((overlay('skin', openCard.id) as { description?: unknown } | null)?.description ?? openCard.caption),
        themes: { light: overlay('color-theme', look.themes.light)?.name ?? look.themes.light, dark: overlay('color-theme', look.themes.dark)?.name ?? look.themes.dark },
        styleTheme: overlay('style-theme', look.styleTheme)?.name ?? look.styleTheme, desk: skinDeskWords(look.desk),
      } : null,
      edit: editing ? {
        copy: editing, inUse: force.id === editing.id,
        parts: SKIN_COPY_PARTS.map((p) => ({ id: p.id, label: p.label, hint: p.hint, value: copyPartValue(o.assets, editing, p.id), changed: editing.changes[p.id] !== undefined, options: copyPartChoices(p.id, o.assets) })),
      } : null,
      ask: ui.ask,
      starter: shared.starter,
      copies: { count: copies.length, max: SKIN_COPIES_MAX },
      sheet: `skins.css?k=${revN}`,
    };
  };

  /* ---------------- writing ---------------- */

  const userName = (ctx: ShellContext) => ctx.user()?.name ?? SKIN_LIBRARY_FRAME;
  const answer = async (said: string, more: Record<string, unknown> = {}) => ({ library: await view(), said, ...more });
  const use = async (ctx: ShellContext, skin: string, side: LookMode) => {
    const r = await ctx.run(command(SKIN_COMMANDS.use), { skin, scheme: side }) as { ok?: boolean; message?: string; code?: string };
    if (r && r.ok === false) throw new ShellError((r.code as never) ?? 'failed', r.message ?? 'The skin could not be picked.');
  };
  const saveCopy = async (c: SkinCopy) => { await need().set(skinCopyPath(c.id), c); readAt = 0; };
  /** The copy is also the one offered: what everybody sees follows each change. */
  const reoffer = async (c: SkinCopy) => { if (owner && o.shared?.offer && shared.offered.some((x) => x.id === c.id)) await o.shared.offer(c, true); };
  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:skins-${fn}`;
  const C = SKIN_LIBRARY_COMMANDS;

  const specs: ShellCommandSpec[] = [
    {
      id: C.library, label: 'Every skin, as the Skin Manager shows it', group: 'Skins', address: at('library'), effect: 'read',
      phrases: ['show every skin', 'what skins do i have', 'list my skins'],
      run: async () => { const v = await view(); return { library: v, said: `${v.cards.filter((c) => !c.hidden).length} skins. In use: ${v.inForce.name}.${v.trying ? ` Trying on ${v.trying.name}.` : ''}` }; },
    },
    {
      id: C.find, label: 'Search the skins', group: 'Skins', address: at('find'),
      phrases: ['find the skin *', 'search the skins for *', 'search skins *', 'clear the skin search'],
      run: async (args) => { ui.search = clean(args.text ?? args.words, 60); return answer(ui.search ? `Skins matching "${ui.search}".` : 'Every skin.'); },
    },
    {
      id: C.look, label: 'Show the skins light, dark or as the device is', group: 'Skins', address: at('look'),
      phrases: ['show the skins in *', 'skins in * mode', 'show the skins *'],
      run: async (args) => {
        const side = SIDE_OF(args.side ?? args.words);
        if (!side) throw new ShellError('invalid', 'It is one of: Light, Dark, Follow the device.');
        ui.side = side;
        // a skin being tried on is shown on that side too
        if (trying) trying = { ...trying, mode: side };
        return answer(side === 'system' ? 'The skins follow the device.' : `The skins are shown ${side}.`);
      },
    },
    {
      id: C.card, label: 'Open a skin for a bigger look', group: 'Skins', address: at('card'),
      phrases: ['open the * skin', 'look at the * skin', 'bigger look at *'],
      run: async (args) => { const s = skinOf(args.skin ?? args.words); ui.open = s.id; ui.edit = ''; return answer(`${s.name}: windows, a table, a menu, a dialog, fields and icons.`); },
    },
    {
      id: C.cardClose, label: 'Close the bigger look', group: 'Skins', address: at('card-close'),
      phrases: ['close the bigger look', 'back to every skin'],
      run: async () => { ui.open = ''; return answer('Back to every skin.'); },
    },
    {
      id: C.tryOn, label: 'Try a skin on', group: 'Skins', address: at('try'),
      phrases: ['try on the * skin', 'try on *', 'try the * skin on'],
      run: async (args) => {
        const s = skinOf(args.skin ?? args.words);
        trying = { skin: s.id, mode: SIDE_OF(args.side) ?? ui.side };
        return answer(`Trying on ${s.name}: the desktop and every window wear it now. Say "keep it" to use it, or "put it back".`);
      },
    },
    {
      id: C.keep, label: 'Keep the skin tried on', group: 'Skins', address: at('keep'),
      phrases: ['keep it', 'keep this skin', 'keep the skin'],
      run: async (_args, ctx) => {
        if (!trying) throw new ShellError('invalid', 'No skin is being tried on. Try one on first.');
        const t = trying;
        await use(ctx, t.skin, t.mode);
        trying = null;
        return answer(`${nameOf(t.skin)} is in use${t.mode === 'system' ? '' : `, ${t.mode}`}. Saved on axHub.`);
      },
    },
    {
      id: C.putBack, label: 'Put back the skin in use', group: 'Skins', address: at('putback'),
      phrases: ['put it back', 'put the skin back', 'stop trying on the skin'],
      run: async () => {
        if (!trying) return answer('Nothing is being tried on.');
        trying = null;
        const f = await inForce();
        return answer(`Put back: ${f.name}.`);
      },
    },
    {
      id: C.favorite, label: 'Make a skin a favorite, or not', group: 'Skins', address: at('favorite'),
      phrases: ['favorite the * skin', 'add * to my favorite skins', 'unfavorite the * skin'],
      run: async (args) => {
        await load(true);
        const s = skinOf(args.skin ?? args.words);
        const on = typeof args.on === 'boolean' ? args.on : !mine.favorites.includes(s.id);
        mine = { ...mine, favorites: on ? [...mine.favorites.filter((x) => x !== s.id), s.id] : mine.favorites.filter((x) => x !== s.id) };
        await saveMine();
        return answer(on ? `${s.name} is a favorite: it is listed first.` : `${s.name} is not a favorite any more.`);
      },
    },
    {
      id: C.hide, label: 'Hide a skin from the list, or show it again', group: 'Skins', address: at('hide'),
      phrases: ['hide the * skin', 'show the hidden * skin', 'unhide the * skin'],
      run: async (args) => {
        await load(true);
        const s = skinOf(args.skin ?? args.words);
        const on = typeof args.on === 'boolean' ? args.on : !mine.hidden.includes(s.id);
        if (on && (await inForce()).id === s.id) throw new ShellError('invalid', `${s.name} is in use: pick another skin before hiding it.`);
        mine = { ...mine, hidden: on ? [...mine.hidden.filter((x) => x !== s.id), s.id] : mine.hidden.filter((x) => x !== s.id) };
        await saveMine();
        return answer(on ? `${s.name} is hidden: it is not in your list or in Appearance. "Show hidden skins" brings it back.` : `${s.name} is in the list again.`);
      },
    },
    {
      id: C.unhideAll, label: 'Show every hidden skin again', group: 'Skins', address: at('unhide'),
      phrases: ['show hidden skins', 'show every hidden skin', 'unhide every skin'],
      run: async () => { await load(true); const n = mine.hidden.length; mine = { ...mine, hidden: [] }; if (n) await saveMine(); return answer(n ? `${n} hidden ${n === 1 ? 'skin is' : 'skins are'} back in the list.` : 'No skin is hidden.'); },
    },
    {
      id: C.copy, label: 'Copy a skin to change it', group: 'Skins', address: at('copy'),
      phrases: ['copy the * skin', 'duplicate the * skin', 'make a copy of *'],
      run: async (args, ctx) => {
        await load(true);
        const s = skinOf(args.skin ?? args.words);
        if (copies.length >= SKIN_COPIES_MAX) throw new ShellError('invalid', `You have ${SKIN_COPIES_MAX} copies, the most there can be. Delete one first.`);
        const base = s.copy ? s.copy : null;
        const name = clean(args.name) || `${s.name} copy`;
        const taken = (id: string) => copies.some((c) => c.id === id) || shared.offered.some((c) => c.id === id) || !!o.assets('skin', id);
        const c: SkinCopy = { $axf: SKIN_COPY_FRAME, id: copyIdOf(name, taken, salt), name, from: base ? base.from : s.id, changes: base ? { ...base.changes } : {}, at: now(), by: userName(ctx) };
        await saveCopy(c);
        mine = { ...mine, copies: [...mine.copies, c.id] };
        await saveMine();
        await load(true);
        ui.edit = c.id; ui.open = '';
        return answer(`${c.name} is made: change its parts here. ${s.name} itself stays as it is.`, { made: c.id });
      },
    },
    {
      id: C.edit, label: 'Change a copy', group: 'Skins', address: at('edit'),
      phrases: ['change the * copy', 'edit the * skin', 'change my * skin'],
      run: async (args) => { const c = copyOfMine(args.copy ?? args.skin ?? args.words); ui.edit = c.id; ui.open = ''; return answer(`Changing ${c.name}.`); },
    },
    {
      id: C.editClose, label: 'Done changing the copy', group: 'Skins', address: at('edit-close'),
      phrases: ['done changing the skin', 'close the skin editor'],
      run: async () => { ui.edit = ''; return answer('Done. Every change is saved.'); },
    },
    {
      id: C.rename, label: 'Rename a copy', group: 'Skins', address: at('rename'),
      phrases: ['rename the skin copy to *', 'call this skin *'],
      run: async (args) => {
        await load(true);
        const c = copyOfMine(args.copy ?? ui.edit);
        // a name said comes in small letters: it starts with a capital, as a typed one would
        const said = clean(args.name ?? args.words);
        const name = args.name === undefined && said === said.toLowerCase() ? said.charAt(0).toUpperCase() + said.slice(1) : said;
        if (!name) throw new ShellError('invalid', `Give it a name (${SKIN_NAME_MAX} letters at most).`);
        const next = { ...c, name, at: now() };
        await saveCopy(next); await reoffer(next); await load(true);
        return answer(`It is called ${name} now.`);
      },
    },
    {
      id: C.change, label: 'Change a part of a copy', group: 'Skins', address: at('change'),
      phrases: ['make the main color *', 'set the corners to *', 'set the skin spacing to *', 'make the table rows *', 'set the icon style to *', 'set the skin wallpaper to *'],
      run: async (args) => {
        await load(true);
        const c = copyOfMine(args.copy ?? ui.edit);
        let part = String(args.part ?? '') as SkinCopyPart;
        let value = typeof args.value === 'string' ? args.value.trim() : '';
        // said ("make the main color meadow", "set the corners to square"): the phrase hands over only the value, and
        // the value names its part (each choice's words are on one part's list only): a colour code or a colour
        // theme's name is the main color, else the part one of whose choices is called that
        if (!part && !value && typeof args.words === 'string' && args.words.trim()) {
          const w = words(args.words);
          const hex = w.replace(/\s+/g, '').match(/^#?([0-9a-f]{6})$/);
          const accent = copyPartChoices('accent', o.assets).find((x) => words(x.label.replace(/\s*\(#[0-9a-f]{6}\)$/i, '')) === w);
          if (hex) { part = 'accent'; value = `#${hex[1]}`; }
          else if (accent) { part = 'accent'; value = accent.id; }
          else {
            const hit = SKIN_COPY_PART_IDS.filter((p) => p !== 'accent').map((p) => ({ p, x: copyPartChoices(p, o.assets).find((x) => x.id === w || words(x.label) === w) })).find((h) => h.x);
            if (!hit) throw new ShellError('invalid', `"${args.words.trim()}" is none of the choices. Say a colour theme's name or a colour code for the main color, or one of the corners, spacing, table rows, icon style or wallpaper choices.`);
            part = hit.p; value = hit.x!.id;
          }
        }
        if (part !== 'accent' && value) {
          // a value said in words: the label of one of its choices
          const hit = copyPartChoices(part, o.assets).find((x) => x.id === value || words(x.label) === words(value));
          if (hit) value = hit.id;
        }
        if (part === 'accent') value = value.toLowerCase();
        const bad = copyPartProblem(part, value, o.assets);
        if (bad) throw new ShellError('invalid', bad);
        const next = { ...c, changes: { ...c.changes, [part]: value }, at: now() };
        await saveCopy(next); await reoffer(next); await load(true);
        const label = SKIN_COPY_PARTS.find((p) => p.id === part)!.label;
        return answer(`${label} of ${c.name}: ${copyPartChoices(part, o.assets).find((x) => x.id === value)?.label ?? value}.`);
      },
    },
    {
      id: C.changeReset, label: 'Put a part of a copy back as its skin has it', group: 'Skins', address: at('change-reset'),
      phrases: ['reset the * of the skin', 'reset every part of the skin'],
      run: async (args) => {
        await load(true);
        const c = copyOfMine(args.copy ?? ui.edit);
        const part = args.part === undefined || args.part === '' ? null : String(args.part) as SkinCopyPart;
        if (part && !SKIN_COPY_PART_IDS.includes(part)) throw new ShellError('invalid', `A part is one of: ${SKIN_COPY_PARTS.map((p) => p.label).join(', ')}.`);
        const changes = { ...c.changes };
        if (part) delete changes[part]; else for (const k of SKIN_COPY_PART_IDS) delete changes[k];
        const next = { ...c, changes, at: now() };
        await saveCopy(next); await reoffer(next); await load(true);
        const from = o.assets('skin', c.from)?.name ?? c.from;
        return answer(part ? `${SKIN_COPY_PARTS.find((p) => p.id === part)!.label} is as ${from} has it again.` : `Every part is as ${from} has it again.`);
      },
    },
    {
      id: C.ask, label: 'Ask before deleting a copy', group: 'Skins', address: at('ask'),
      phrases: ['delete the * skin', 'delete my * copy'],
      run: async (args) => {
        const c = copyOfMine(args.copy ?? args.skin ?? args.words);
        const f = await inForce();
        ui.ask = { kind: 'delete', copy: c.id, name: c.name, inUse: f.id === c.id, from: o.assets('skin', c.from)?.name ?? c.from };
        return answer(`Delete ${c.name}? ${ui.ask.inUse ? `It is in use: the desktop goes back to ${ui.ask.from}. ` : ''}Say "confirm delete the skin" to delete it.`);
      },
    },
    {
      id: C.askClose, label: 'Keep the copy (close the question)', group: 'Skins', address: at('ask-close'),
      phrases: ['keep the copy', 'do not delete the skin'],
      run: async () => { ui.ask = null; return answer('Nothing was deleted.'); },
    },
    {
      id: C.remove, label: 'Delete a copy', group: 'Skins', address: at('delete'), effect: 'remove',
      takes: '{ copy, confirm: true }',
      // (said, "confirm" or "yes" comes as the phrase's words: an exact phrase would hand over none, and be asked again)
      phrases: ['* delete the skin', '* delete the skin copy'],
      run: async (args, ctx) => {
        await load(true);
        const c = copyOfMine(args.copy ?? ui.ask?.copy ?? ui.edit);
        if (args.confirm !== true && !/^confirm|^yes/.test(words(args.words ?? ''))) {
          ui.ask = { kind: 'delete', copy: c.id, name: c.name, inUse: (await inForce()).id === c.id, from: o.assets('skin', c.from)?.name ?? c.from };
          throw new ShellError('invalid', `Deleting ${c.name} is asked first: send it again with "confirm": true.`);
        }
        const f = await inForce();
        // in use: the desktop goes back to the skin it came from, on the side it was worn
        // (a fallback, not a pick of the person's: another skin being tried on stays on)
        if (f.id === c.id) { const held = trying; await use(ctx, c.from, f.mode); trying = held; }
        if (trying?.skin === c.id) trying = { ...trying, skin: c.from };
        if (owner && o.shared?.offer && shared.offered.some((x) => x.id === c.id)) await o.shared.offer(c, false);
        if (shared.starter === c.id && o.shared?.setStarter) await o.shared.setStarter(null);
        await need().delete(skinCopyPath(c.id));
        mine = { ...mine, copies: mine.copies.filter((x) => x !== c.id), favorites: mine.favorites.filter((x) => x !== c.id), hidden: mine.hidden.filter((x) => x !== c.id) };
        await saveMine();
        if (ui.edit === c.id) ui.edit = '';
        if (ui.open === c.id) ui.open = '';
        ui.ask = null;
        await load(true);
        return answer(`${c.name} is deleted.${f.id === c.id ? ` The desktop wears ${nameOf(c.from)} again.` : ''}`);
      },
    },
  ];
  if (owner) specs.push(
    {
      id: C.offer, label: 'Offer a copy to everybody, or stop', group: 'Skins', address: at('offer'),
      phrases: ['offer the * skin to everybody', 'share the * skin with everybody', 'stop offering the * skin'],
      run: async (args) => {
        if (!o.shared?.offer) throw new ShellError('not_available', 'Nothing can be shared on this console.');
        await load(true);
        const c = copyOfMine(args.copy ?? args.skin ?? args.words);
        const on = typeof args.on === 'boolean' ? args.on : !shared.offered.some((x) => x.id === c.id);
        await o.shared.offer(c, on);
        await load(true);
        return answer(on ? `${c.name} is offered to everybody: it is in every account's list under Shared with everybody.` : `${c.name} is not offered any more.${shared.starter === c.id ? '' : ''}`);
      },
    },
    {
      id: C.starter, label: 'Pick the skin a new account starts with', group: 'Skins', address: at('starter'),
      phrases: ['new accounts start with the * skin', 'start new accounts on *', 'new accounts start with the default skin'],
      run: async (args) => {
        if (!o.shared?.setStarter) throw new ShellError('not_available', 'Nothing can be shared on this console.');
        await load(true);
        const asked = args.skin ?? args.words;
        const none = asked === null || asked === '' || ['default', 'the default', 'none'].includes(words(asked));
        const s = none ? null : skinOf(asked);
        if (s && s.kind === 'copy' && !shared.offered.some((x) => x.id === s.id)) throw new ShellError('invalid', `${s.name} is yours alone: offer it to everybody first, then a new account can start with it.`);
        await o.shared.setStarter(s ? s.id : null);
        await load(true);
        return answer(s ? `A new account starts with ${s.name} until it picks a skin of its own.` : 'A new account starts with the default skin.');
      },
    },
  );
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the skin library could not add its commands: ${extended.message}`);

  // nothing is tried on after signing out, or once the Skin Manager's window is closed
  const offs = [
    shell.on('signed.out', () => reset()),
    shell.on('window.closed', (d) => { if ((d as { app?: unknown } | null)?.app === SKIN_MANAGER_APP) { trying = null; ui.ask = null; } }),
  ];

  // (each with the words of its group, so the Skin list in Appearance shows them under Professional, Fun and the copies)
  const listed = () => { const hid = new Set(mine.hidden); return all().filter((s) => !hid.has(s.id)).map((s) => ({ id: s.id, name: s.name, caption: s.caption, group: SKIN_GROUPS.find((g) => g.id === s.group)?.label ?? '' })); };
  const cardCss = () => {
    const out: string[] = [];
    for (const s of all()) for (const side of ['light', 'dark'] as LookScheme[]) {
      const l = previewLook(overlay, s.id, side);
      if (l) out.push(lookCss(l, { scope: skinCardScope(s.id, side) }));
    }
    return out.join('');
  };

  return Object.freeze({
    frame: SKIN_LIBRARY_FRAME,
    get assets() { return overlay; },
    load,
    trying: () => (trying && skinShips(overlay, trying.skin) ? { ...trying } : null),
    settle: () => { trying = null; },
    starter: async () => { if (owner) return null; await load(); return shared.starter && skinShips(overlay, shared.starter) ? shared.starter : null; },
    listed,
    hidden: () => new Set(mine.hidden),
    view,
    cardCss,
    rev: () => String(revN),
    dispose: () => { for (const off of offs) off(); },
  }) as SkinLibrary;
}
