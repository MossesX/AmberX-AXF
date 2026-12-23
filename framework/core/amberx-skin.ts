/**
 * amberx-skin@1: the skin the AmberX shell and every app on it wear (build "AmberX shell", Dec 2026).
 *
 * The shell ships one skin of its own, the starter skin (`STARTER_SKIN`): a plain skin@1 asset with a light and a
 * dark mode, made only of assets the framework ships (the framework's default look: Fresh Light / Fresh Dark, the
 * Fresh style, the standard controls). It carries no colour, size or font of its own; every value comes from those
 * assets through the engines' tokens.
 *
 * Which skin is the default, and in which mode, is set on axHub: one saved document (`SKIN_DOC`) in the shell's part
 * of the store, a row in Postgres. The shell and every app read it from there (`shell.skin()`, `ctx.skin()`); nothing
 * about the look is kept in the shell, an app or a browser. While axHub names no skin, or names one that is not
 * shipped here, the starter skin is the default. More skins are handed to the shell by its host (`skins`); the
 * starter is always there.
 *
 * Every action is a command (`SKIN_COMMANDS`) with an address and spoken phrases, so it runs by voice, REST and MCP
 * the same way it runs by a tap.
 *
 * Pure: no DOM, no React, no storage. The skin and mode rules are the framework's engines (`skin`, `skin-modes`),
 * taken from the shell's engine host, never a copy. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import type { EngineHost } from './amberx-engines';

export const AMBERX_SKIN_FRAME = 'amberx-skin@1';
/** Where the default skin is kept, relative to the shell's part of the store on axHub. Only an address: no file. */
export const SKIN_DOC = 'skin.json';
export const STARTER_SKIN_ID = 'amberx-starter';
/** The mode a shell is in until axHub says otherwise: follow the device, light when the device does not say. */
export const SKIN_DEFAULT_MODE = 'system';

export type SkinMode = 'light' | 'dark' | 'system';
export type SkinScheme = 'light' | 'dark';

/** A skin as the shell holds it: an asset@1 of type `skin` (skin@1 data). */
export interface SkinAsset {
  $axf: 'asset@1';
  type: 'skin';
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  tags?: readonly string[];
  data: Readonly<Record<string, unknown>>;
}

const freeze = <T>(v: T): T => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freeze(x); }
  return v;
};

/**
 * The starter skin. Every id in it is an asset in `framework/assets` (the test fails on one that is not), and the
 * light and dark colour themes are the framework default's own pair.
 */
export const STARTER_SKIN: SkinAsset = freeze({
  $axf: 'asset@1',
  type: 'skin',
  id: STARTER_SKIN_ID,
  name: 'AmberX Starter',
  version: '1.0.0',
  description: 'The plain skin AmberX starts on: the framework\'s default look in a light and a dark mode (Fresh Light by day, Fresh Dark by night), the Fresh style and the standard controls, compact. The default until axHub names another.',
  author: 'AmberX AXF',
  tags: ['amberx', 'starter', 'default', 'plain', 'skin'],
  data: {
    layoutTheme: 'classic-ide',
    colorTheme: 'fresh-light',
    colorThemes: { light: 'fresh-light', dark: 'fresh-dark' },
    styleTheme: 'fresh',
    behaviorTheme: 'standard',
    assets: {
      'app-menu': 'standard-desktop',
      toolbar: 'standard-icons',
      'nav-menu': 'sidebar-list',
      'context-menu': 'compact-classic',
      'tab-group': 'underline',
      dialog: 'centered-modal',
      popup: 'corner-solid',
      button: 'rounded-solid',
      slider: 'classic-round',
      container: 'soft-card',
      'theme-switch': 'fresh-day-night',
      settings: 'standard',
      typography: 'compact',
      density: 'compact',
      sizing: 'compact',
    },
    preview: { caption: 'Plain and quiet: neutral greys, one accent, light and dark.' },
    extras: { spacing: 'compact' },
  },
} satisfies SkinAsset);

/** The saved default: which skin, in which mode. */
export interface SkinDefault {
  $axf: typeof AMBERX_SKIN_FRAME;
  skin: string;
  mode: SkinMode;
}

/** The look in force, as the shell tells an app or a port. */
export interface SkinState {
  $axf: typeof AMBERX_SKIN_FRAME;
  /** the skin in force */
  skin: string;
  name: string;
  /** what was asked for (`system` follows the device) and the scheme it lands on */
  mode: SkinMode;
  scheme: SkinScheme;
  /** the colour theme of that scheme, and the skin's pair */
  colorTheme: string;
  colorThemes: { light: string; dark: string };
  styleTheme: string;
  layoutTheme: string;
  behaviorTheme: string;
  /** every other slot the skin sets: asset type → asset id */
  assets: Record<string, string>;
  /** is the starter skin in force */
  starter: boolean;
  /** `axhub` = axHub names this skin; `starter` = axHub names none, or one that is not shipped here */
  from: 'axhub' | 'starter';
  /** the skin axHub names when it is not shipped here */
  missing?: string;
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Any saved value as a default: an unknown shape is "no skin named, follow the device". Pure. */
export function normalizeSkinDefault(engines: EngineHost, raw: unknown): SkinDefault {
  const { isSkinMode } = engines.get('skin-modes');
  const r = isObj(raw) ? raw : {};
  return {
    $axf: AMBERX_SKIN_FRAME,
    skin: typeof r.skin === 'string' && ID_RE.test(r.skin) ? r.skin : '',
    mode: isSkinMode(r.mode) ? (r.mode as SkinMode) : SKIN_DEFAULT_MODE,
  };
}

/** What is wrong with a saved default (empty = sound). */
export function skinDefaultProblems(engines: EngineHost, raw: unknown): string[] {
  const { isSkinMode, SKIN_MODES } = engines.get('skin-modes');
  if (!isObj(raw)) return ['the default skin is an object'];
  const out: string[] = [];
  if (raw.$axf !== AMBERX_SKIN_FRAME) out.push(`$axf must be "${AMBERX_SKIN_FRAME}"`);
  if (typeof raw.skin !== 'string' || (raw.skin !== '' && !ID_RE.test(raw.skin))) out.push('skin must be a skin id, or empty for the starter skin');
  if (!isSkinMode(raw.mode)) out.push(`mode must be one of ${SKIN_MODES.join(', ')}`);
  return out;
}

/** What is wrong with a skin the shell is asked to ship (empty = it may). The framework's own skin rules decide. */
export function skinAssetProblems(engines: EngineHost, raw: unknown): string[] {
  if (!isObj(raw)) return ['a skin is an asset@1 object of type "skin"'];
  const out: string[] = [];
  if (raw.$axf !== 'asset@1') out.push('$axf must be "asset@1"');
  if (raw.type !== 'skin') out.push('type must be "skin"');
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) out.push('id must be lower case letters, digits and dashes');
  if (typeof raw.name !== 'string' || !raw.name.trim()) out.push('name is required');
  out.push(...engines.get('skin').skinErrors(raw.data));
  // every skin has a light and a dark mode; whether the two themes ship is the port's check, it holds the assets
  const pair = engines.get('skin-modes').skinModePair(raw);
  for (const scheme of ['light', 'dark'] as const) if (!pair[scheme]) out.push(`no ${scheme} colour theme (data.colorThemes.${scheme})`);
  const own = isObj(raw.data) ? raw.data.colorTheme : '';
  if (pair.light && pair.dark && own !== pair.light && own !== pair.dark) out.push('its colorTheme is neither its light nor its dark theme');
  return out;
}

/** The skins a shell has: the starter first, then the host's, one of each id. A skin that breaks the rules is refused. */
export function skinList(engines: EngineHost, more: readonly unknown[] = []): SkinAsset[] {
  const out: SkinAsset[] = [STARTER_SKIN];
  for (const s of more) {
    const problems = skinAssetProblems(engines, s);
    if (problems.length) throw new Error(`skin "${String((s as { id?: unknown } | null)?.id ?? '')}" may not ship: ${problems.join('; ')}`);
    const skin = s as SkinAsset;
    if (out.some((x) => x.id === skin.id)) throw new Error(`skin "${skin.id}" is there twice`);
    out.push(skin);
  }
  return out;
}

/** Find a skin by what was said or typed: its id, its name, or the start of its name. */
export function findSkin(skins: readonly SkinAsset[], words: unknown): SkinAsset | null {
  const q = String(words ?? '').trim().toLowerCase().replace(/^the\s+/, '').replace(/\s+skin$/, '');
  if (!q) return null;
  const dashed = q.replace(/\s+/g, '-');
  return skins.find((s) => s.id === q || s.id === dashed)
    ?? skins.find((s) => s.name.toLowerCase() === q)
    ?? skins.find((s) => s.name.toLowerCase().startsWith(q) || s.id.replace(/^amberx-/, '') === dashed)
    ?? null;
}

/**
 * The look in force: the skin axHub names (`saved`), or the starter skin while it names none or one that is not
 * shipped here, in the saved mode. `prefersDark` is the device's preference, for `system`. Pure.
 */
export function skinState(engines: EngineHost, saved: unknown, skins: readonly SkinAsset[] = [STARTER_SKIN], prefersDark?: unknown): SkinState {
  const want = normalizeSkinDefault(engines, saved);
  const named = want.skin ? skins.find((s) => s.id === want.skin) : undefined;
  const skin = named ?? skins.find((s) => s.id === STARTER_SKIN_ID) ?? STARTER_SKIN;
  const { skinModeColor, skinModePair } = engines.get('skin-modes');
  const color = skinModeColor(skin, want.mode, prefersDark === true || prefersDark === 'dark');
  const data = engines.get('skin').normalizeSkin(skin.data);
  return {
    $axf: AMBERX_SKIN_FRAME,
    skin: skin.id,
    name: skin.name,
    mode: want.mode,
    scheme: color.scheme as SkinScheme,
    colorTheme: color.theme,
    colorThemes: skinModePair(skin),
    styleTheme: data.styleTheme,
    layoutTheme: data.layoutTheme,
    behaviorTheme: data.behaviorTheme ?? '',
    assets: { ...data.assets },
    starter: skin.id === STARTER_SKIN_ID,
    from: named ? 'axhub' : 'starter',
    ...(want.skin && !named ? { missing: want.skin } : {}),
  };
}

/** A skin command, as the shell registers it. A phrase holding ` * ` takes those words as its argument. */
export interface SkinCommandSpec {
  id: string;
  label: string;
  /** console-control@1 address */
  address: string;
  /** spoken phrases, lower case */
  phrases: string[];
  /** the argument the command takes, if any */
  arg?: 'skin';
  /** the mode the command sets, if it sets one */
  mode?: SkinMode;
  /** the submenu the command sits in, where a menu lists it */
  group: string;
}

/** The look is switched from the desktop, the shell's one screen. */
const SKIN_ADDRESS = `${DESKTOP_ADDRESS}/function:skin`;

/** Every action on the look. The shell registers them all; a port's buttons and menus only run these. */
export const SKIN_COMMANDS: readonly SkinCommandSpec[] = Object.freeze([
  { id: 'amberx.skin', label: 'Say which skin is on', address: SKIN_ADDRESS, phrases: ['what skin is this', 'what skin is on', 'which skin is on', 'what is the look'], group: 'Look' },
  { id: 'amberx.skins', label: 'List the skins', address: `${SKIN_ADDRESS}-list`, phrases: ['list the skins', 'what skins are there', 'what skins do i have'], group: 'Look' },
  { id: 'amberx.skin.use', label: 'Use a skin', address: `${SKIN_ADDRESS}-use`, phrases: ['use the * skin', 'switch to the * skin', 'set the skin to *', 'make * the default skin'], arg: 'skin', group: 'Look' },
  { id: 'amberx.skin.light', label: 'Light mode', address: `${SKIN_ADDRESS}-light`, phrases: ['light mode', 'go light', 'switch to light mode', 'turn on light mode', 'turn off dark mode'], mode: 'light', group: 'Look' },
  { id: 'amberx.skin.dark', label: 'Dark mode', address: `${SKIN_ADDRESS}-dark`, phrases: ['dark mode', 'go dark', 'switch to dark mode', 'turn on dark mode', 'turn off light mode'], mode: 'dark', group: 'Look' },
  { id: 'amberx.skin.system', label: 'Follow the device', address: `${SKIN_ADDRESS}-system`, phrases: ['follow the device', 'match the device', 'system mode', 'automatic mode'], mode: 'system', group: 'Look' },
  { id: 'amberx.skin.reset', label: 'Back to the starter skin', address: `${SKIN_ADDRESS}-reset`, phrases: ['reset the skin', 'back to the starter skin', 'use the default skin', 'reset the look'], group: 'Look' },
]);
