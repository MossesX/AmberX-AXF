/**
 * amberx-look@1: the look the AmberX shell draws with (build "AmberX shell", Dec 2026).
 *
 * The shell ships one skin of its own, the starter (`framework/assets/skin/amberx-starter.json`): plain, light and
 * dark, made of axHub's default theme (`HUB_DEFAULT_THEME`: the Hub style theme with the Hub Night colours, the two
 * assets every app inherits from axHub) and the framework's standard controls. It defines no colour, size or font itself: every value
 * is a token the framework's engines compile from those assets.
 *
 * Which skin is in force is axHub's to say. The shell reads the appearance@1 document from its store on axHub
 * (`LOOK_DOC`): the hub-wide skin when one is set, else the hub default skin, else the starter. A skin the port does
 * not ship, or one whose themes are missing, falls back to the starter, so there is always a full look. A colour theme
 * picked inside the skin pins that scheme; with no pick the look follows the device (light or dark).
 *
 * An app may wear a look of its own (amberx-app-settings@1: its Override axHub switch and the preset theme it picked):
 * `shellLook(assets, appearance, skinId)` is that app's look, and `lookCss(look, { scope })` writes it for the
 * app's window only, on top of the look everything else is drawn with.
 *
 * Where things sit is not the skin's to say (desktop-layout@1, Brett, Dec 31 2026: "make sure you remove that from the
 * skins, the layout thing"): the layout's sizes come from the desktop's one layout setting, never from the skin's
 * `layoutTheme` (that field is still in the skin files for the old console, and is not read here). Switching skins
 * moves nothing.
 *
 * This file is the pure half: it picks the skin, compiles both schemes to CSS variables with the theme, scale, layout
 * and component engines, and writes them as one stylesheet a web port serves. It stores nothing and reads no file: the
 * host hands in the assets and the document. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { normalizeAppearance } from './engines/appearance';
import { normalizeIconPack } from './engines/brand-rules.mjs';
import { componentTokenDefaults } from './engines/component-tokens.mjs';
import { DESK_WALL_SIDE, deskSkin } from './engines/desk-skin.mjs';
import { polishSkin } from './engines/polish.mjs';
import { desktopLayout } from './desktop-layout';
import skinFonts from '../libs/skins/fonts/fonts.json';
import { appMenuStyle, buttonStyle, containerStyle, contextMenuStyle, dialogStyle, navMenuStyle, popupStyle, tabGroupStyle, toolbarStyle } from './engines/components';
import { LAYOUT_VIEWPORTS, layoutVars, normalizeLayout } from './engines/layout';
import { navStyleOutput } from './engines/navstyle';
import { scaleThemeVars } from './engines/scale';
import { skinModePair } from './engines/skin-modes.mjs';
import { spacingOf } from './engines/spacing';
import { colorThemeVars, scrollbarVars, styleThemeVars, type VarMap } from './engines/theme';

export const LOOK_FRAME = 'amberx-look@1';
/** The skin the shell ships and starts on. */
export const STARTER_SKIN = 'amberx-starter';
/** axHub's default theme: the style theme and the colours every app inherits from axHub. The starter is made of them. */
export const HUB_DEFAULT_THEME = Object.freeze({ styleTheme: 'hub', colorTheme: 'hub-night' } as const);
/** Where the shell reads axHub's appearance@1 document, relative to its part of the store. */
export const LOOK_DOC = 'appearance.json';
/** The asset types a look is compiled from; a host loads these and no others. */
export const LOOK_ASSET_TYPES = Object.freeze(['skin', 'color-theme', 'style-theme', 'layout', 'typography', 'density', 'sizing', 'button', 'container', 'popup', 'dialog', 'context-menu', 'tab-group', 'toolbar', 'app-menu', 'nav-menu', 'nav-style', 'icon-pack'] as const);
/** How the dock (the desktop's one toolbar) is drawn when the skin picks no toolbar asset: icons with their labels, the engine's own density and surface. */
export const DOCK_TOOLBAR_STYLE = Object.freeze({ variant: 'icons-labels' } as const);
/**
 * How an app's own menu bar and nav are drawn inside its window (amberx-app@1 makes them from the app's manifest)
 * when the skin picks no asset for them: the engines' own density and surface, the nav as a list. Only the style of
 * an app-menu or nav-menu asset is read; what a menu holds is the app's, never an asset's.
 */
export const APP_MENU_STYLE = Object.freeze({ menus: [] } as const);
export const APP_NAV_STYLE = Object.freeze({ style: 'list', sections: [] } as const);
/**
 * What a nav colour, size or weight is where the nav style leaves it to the theme: the theme's own token, so every
 * token the nav reads is filled whatever the style sets.
 */
export const NAV_THEME_VARS: Readonly<Record<string, string>> = Object.freeze({
  '--fx-navs-background': 'var(--fx-surface)',
  '--fx-navs-text': 'var(--fx-muted)',
  '--fx-navs-hover': 'var(--fx-surface3)',
  '--fx-navs-active': 'var(--fx-surface3)',
  '--fx-navs-active-text': 'var(--fx-text)',
  '--fx-navs-submenu': 'var(--fx-surface2)',
  '--fx-navs-accent': 'var(--fx-accent)',
  '--fx-navs-size': 'var(--fx-type-scale-md)',
  '--fx-navs-weight': 'var(--fx-type-weights-medium)',
});
/**
 * The shell's own screen is the desktop alone: it has no menu bar or navigation, and its one toolbar (the dock) sits
 * under the layout, not in it, so the layout compiles without them. The dock's own style, and the style of the menu
 * bar and nav an app has inside its window, are compiled below.
 */
export const LOOK_NO_CHROME = Object.freeze(['app-menu', 'nav-menu', 'toolbar'] as const);
export const LOOK_SCHEMES = Object.freeze(['light', 'dark'] as const);
export type LookScheme = (typeof LOOK_SCHEMES)[number];
export type LookMode = LookScheme | 'system';

/** An asset@1 as a host hands it in (only what the look reads). */
export interface LookAsset { type: string; id: string; name?: string; data: Record<string, unknown> }
/** The host's assets: null when it does not ship that one. */
export type LookAssets = (type: string, id: string) => LookAsset | null | undefined;

export interface ShellLook {
  $axf: typeof LOOK_FRAME;
  /** the skin in force */
  skin: { id: string; name: string };
  /**
   * who named it: axHub's document, the app itself (its Override axHub switch), the skin preview (amberx-skin-preview@1:
   * the skin being tried on, until the preview is closed), or nobody (the starter the shell ships)
   */
  source: 'axhub' | 'app' | 'preview' | 'starter';
  /** `system` follows the device; a colour pick inside the skin pins its scheme */
  mode: LookMode;
  /** the colour theme of each scheme */
  themes: Record<LookScheme, string>;
  styleTheme: string;
  /** root attributes the stylesheet keys off (button fill, card variant …), without the scheme */
  attrs: Record<string, string>;
  /** the layout the sizes come from: the one the desktop's layout setting names (desktop-layout@1), never the skin's */
  layout: string;
  /** the layout's viewport cut-offs, widest last: a port stamps `attr` on the root while the viewport is that narrow */
  viewports: Array<{ attr: string; maxWidth: number }>;
  /**
   * the icons the skin draws with (its icon pack, icon-pack@1): the glyph paths on their grid, for a port that draws
   * them itself. A skin that names no pack, or one the host does not ship, has no glyphs.
   */
  icons: { pack: string | null; style: string; grid: number; stroke: number; linecap: string; glyphs: Record<string, { d: string; fill: boolean }> };
  /**
   * the desktop's parts the skin sets (desk-skin@1), each field as it is worn, and whose each part is: the skin's, or
   * the framework's where the skin sets none. Their tokens are in `vars.base`, their root attributes in `attrs`.
   */
  desk: { parts: Record<string, Record<string, string>>; from: Record<string, 'skin' | 'framework'> };
  /**
   * what the phone app's own pieces are drawn with on each side (desk-skin@1 phone): its tab bar, and behind the
   * phone's status and navigation bars, as plain values under the names its theme bridge reads (`PHONE_THEME_TOKENS`)
   */
  phone: Record<LookScheme, Record<string, string>>;
  /**
   * the bundled fonts the look's style theme names (skin-fonts@1, framework/libs/skins/fonts/fonts.json), by family:
   * `lookCss` writes an @font-face for each, so the type ships with the app and never comes from the device or the web
   */
  fonts: string[];
  /** the variables every scheme shares (style, scale, controls) and each scheme's colours */
  vars: { base: VarMap; light: VarMap; dark: VarMap };
}

interface Parts { skin: LookAsset; light: LookAsset; dark: LookAsset; style: LookAsset }

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const schemeOf = (theme: LookAsset | null | undefined): string => text(theme?.data?.scheme);

/** Everything a skin needs to draw, or null when the host lacks a piece of it. */
function partsOf(assets: LookAssets, skinId: string): Parts | null {
  const skin = assets('skin', skinId);
  if (!skin) return null;
  const pair = skinModePair(skin);
  const light = assets('color-theme', pair.light);
  const dark = assets('color-theme', pair.dark);
  const style = assets('style-theme', text(skin.data.styleTheme));
  if (!light || !dark || !style || schemeOf(light) !== 'light' || schemeOf(dark) !== 'dark') return null;
  return { skin, light, dark, style };
}

/** Whether the host ships a skin whole: the skin, both of its colour themes and its style theme. */
export const skinShips = (assets: LookAssets, skinId: string): boolean => !!partsOf(assets, skinId);

/**
 * The look in force. `appearance` is whatever the shell's store holds at `LOOK_DOC` (anything that is not an
 * appearance@1 document counts as none). `own` is the skin an app picked for itself with Override axHub on: it is
 * drawn instead of what axHub names, with nothing of axHub's document applied; one the host does not ship counts as
 * none. `o.layout` is the desktop's layout setting as stored (`DESKTOP_LAYOUT_SETTING`); none = its default.
 * Throws only when the starter itself does not ship, which is a broken build.
 */
export function shellLook(assets: LookAssets, appearance: unknown = null, own: string | null = null, o: { layout?: unknown } = {}): ShellLook {
  const mine = own ? partsOf(assets, own) : null;
  const doc = mine ? null : normalizeAppearance(appearance);
  const pointer = doc?.skin ?? doc?.defaultSkin ?? null;
  const named = pointer ? partsOf(assets, pointer.id) : null;
  const parts = mine ?? named ?? partsOf(assets, STARTER_SKIN);
  if (!parts) throw new Error(`the starter skin "${STARTER_SKIN}" or one of its themes does not ship`);
  const { skin, style } = parts;
  let { light, dark } = parts;

  // a colour theme picked inside the skin takes its scheme's place and pins the look to it
  let mode: LookMode = 'system';
  const picked = named && pointer?.colorTheme ? assets('color-theme', pointer.colorTheme) : null;
  if (picked && schemeOf(picked) === 'light') { light = picked; mode = 'light'; }
  else if (picked && schemeOf(picked) === 'dark') { dark = picked; mode = 'dark'; }

  const slots = { ...((skin.data.assets ?? {}) as Record<string, string>), ...(named ? pointer?.overrides ?? {} : {}) };
  const slot = (type: string) => assets(type, text(slots[type]))?.data;
  const extras = (skin.data.extras ?? {}) as { spacing?: unknown };
  const spacing = spacingOf(doc?.spacing ?? extras.spacing);
  const button = slot('button');
  const container = slot('container');
  const popup = slot('popup');
  const dialog = slot('dialog');
  const contextMenu = slot('context-menu');
  const controls = [
    button ? buttonStyle(button as never) : null, container ? containerStyle(container as never) : null, popup ? popupStyle(popup as never) : null,
    dialog ? dialogStyle(dialog as never) : null, contextMenu ? contextMenuStyle(contextMenu as never) : null,
    // every row of tabs: the skin's tab-group asset, the engine's own underline where it names none
    tabGroupStyle(slot('tab-group') as never),
    toolbarStyle((slot('toolbar') ?? DOCK_TOOLBAR_STYLE) as never),
    // an app's menu bar and nav, inside its window
    appMenuStyle((slot('app-menu') ?? APP_MENU_STYLE) as never), navMenuStyle((slot('nav-menu') ?? APP_NAV_STYLE) as never), navStyleOutput(slot('nav-style') ?? {}),
  ];
  // the layout's size tokens (page padding, content width, viewport cut-offs): the desktop's one layout setting, the
  // same under every skin (a skin's own `layoutTheme` is the old console's and is not read)
  const inForce = desktopLayout(assets, o.layout);
  const layout = inForce.data as never;
  const cutoffs = normalizeLayout(layout) as unknown as Record<string, number>;

  const base: VarMap = {
    ...styleThemeVars(style.data as never, spacing),
    ...scrollbarVars(style.data as never),
    ...scaleThemeVars({ typography: slot('typography'), density: slot('density'), sizing: slot('sizing') }),
    ...layoutVars(layout, LOOK_NO_CHROME),
    ...NAV_THEME_VARS,
  };
  const attrs: Record<string, string> = {};
  for (const c of controls) if (c) { Object.assign(base, c.vars); Object.assign(attrs, c.attrs); }
  // the desktop's own parts (desk-skin@1: title bar, window buttons and edge, icons, dock, menus, dialogs, scroll bars,
  // status bar, the phone's bars, wallpaper): the skin's, the framework's where it sets none
  const desk = deskSkin(skin);
  Object.assign(base, desk.vars);
  Object.assign(attrs, desk.attrs);
  // motion, depth, glow, loading looks and sounds (polish@1, the polish library): the skin's own, the middle where it
  // says nothing; the tokens join the look, so every app and plugin has them with nothing to add
  const polish = polishSkin(skin);
  Object.assign(base, polish.base);

  const packAsset = assets('icon-pack', text(skin.data.iconPack));
  const pack = normalizeIconPack(packAsset?.data);
  const glyphs: ShellLook['icons']['glyphs'] = {};
  for (const [name, g] of Object.entries(pack.glyphs)) glyphs[name] = { d: g.d, fill: g.fill || pack.style === 'filled' };

  return {
    $axf: LOOK_FRAME,
    skin: { id: skin.id, name: skin.name ?? skin.id },
    source: mine ? 'app' : named ? 'axhub' : 'starter',
    mode,
    themes: { light: light.id, dark: dark.id },
    styleTheme: style.id,
    attrs,
    layout: inForce.id,
    viewports: LAYOUT_VIEWPORTS.map((v) => ({ attr: v.attr, maxWidth: cutoffs[v.field]! })),
    icons: { pack: packAsset?.id ?? null, style: pack.style, grid: pack.grid, stroke: pack.stroke, linecap: pack.linecap, glyphs },
    desk: { parts: desk.parts, from: desk.from },
    phone: phoneTheme(base, { light: colorThemeVars(light.data as never), dark: colorThemeVars(dark.data as never) }),
    fonts: fontsOf(style.data),
    // each side lays its own wallpaper (desk-skin@1), with its own colours
    vars: { base, light: { ...colorThemeVars(light.data as never), ...DESK_WALL_SIDE.light, ...polish.light }, dark: { ...colorThemeVars(dark.data as never), ...DESK_WALL_SIDE.dark, ...polish.dark } },
  };
}

/** A bundled font (skin-fonts@1): its family, its files (one per weight, or one variable file) and its licence beside it. */
export interface SkinFont { id: string; family: string; licence: string; licenceFile: string; source: string; variable: boolean; faces: Array<{ file: string; weight: string; style: string }> }
/** Every font the framework bundles for the skins, in the order the registry lists them. */
export const SKIN_FONTS: readonly SkinFont[] = Object.freeze((skinFonts as { fonts: SkinFont[] }).fonts.map((f) => Object.freeze({ ...f })));
/** Where a port serves the bundled fonts from, relative to its stylesheets (`/fonts/<file>` on the desktop). */
export const SKIN_FONTS_PATH = 'fonts/';
const FAMILY_RE = /'([^']+)'|"([^"]+)"|([^,'"]+)/g;
/** The bundled families a style theme's font stacks name (its body, display and monospace fonts). */
export function fontsOf(style: Record<string, unknown> | null | undefined): string[] {
  const named = new Set<string>();
  for (const k of ['fontFamily', 'fontDisplay', 'fontMono']) {
    for (const m of text(style?.[k]).matchAll(FAMILY_RE)) { const f = (m[1] ?? m[2] ?? m[3] ?? '').trim(); if (f) named.add(f.toLowerCase()); }
  }
  return SKIN_FONTS.filter((f) => named.has(f.family.toLowerCase())).map((f) => f.family);
}
const SAFE_FONT_FILE = /^[a-z0-9-]+\/[a-z0-9-]+\.woff2$/;
/** The @font-face rules of some bundled families (unknown names are left out), served from `SKIN_FONTS_PATH`. */
export function fontFaceCss(families: readonly string[]): string {
  const want = new Set(families.map((f) => f.toLowerCase()));
  const out: string[] = [];
  for (const f of SKIN_FONTS) {
    if (!want.has(f.family.toLowerCase())) continue;
    for (const face of f.faces) {
      if (!SAFE_FONT_FILE.test(face.file) || !/^\d{3,4}( \d{3,4})?$/.test(face.weight)) continue;
      out.push(`@font-face { font-family: '${f.family}'; src: url('${SKIN_FONTS_PATH}${face.file}') format('woff2'); font-weight: ${face.weight}; font-style: normal; font-display: swap; }`);
    }
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

/**
 * The names the phone app's theme bridge reads (`axfNative.theme`: its tab bar, its floating toolbar and the colour
 * behind the phone's status and navigation bars), each with the look's token it is worked out from: the tab bar's
 * fill and words are the skin's phone part.
 */
export const PHONE_THEME_TOKENS: Readonly<Record<string, string>> = Object.freeze({
  '--fx-surface': '--fx-desk-phone-tabs', '--fx-text': '--fx-desk-phone-tabs-text', '--fx-accent': '--fx-accent', '--fx-accent-text': '--fx-accent-text',
  '--fx-muted': '--fx-muted', '--fx-radius-md': '--fx-radius-md', '--fx-space': '--fx-space', '--fx-font-size': '--fx-font-size',
});
const VAR_REF = /^var\((--fx-[a-z0-9-]+)\)$/;
/** The phone app's values on each side: every `var(--fx-…)` followed to the plain value it comes to. */
function phoneTheme(base: VarMap, schemes: Record<LookScheme, VarMap>): Record<LookScheme, Record<string, string>> {
  const out = {} as Record<LookScheme, Record<string, string>>;
  for (const scheme of LOOK_SCHEMES) {
    const all: VarMap = { ...base, ...schemes[scheme] };
    const value = (name: string): string => {
      let v = all[name] ?? '';
      for (let i = 0; i < 8; i += 1) { const m = VAR_REF.exec(v.trim()); if (!m) break; v = all[m[1]!] ?? ''; }
      return v;
    };
    out[scheme] = Object.fromEntries(Object.entries(PHONE_THEME_TOKENS).map(([k, from]) => [k, value(from)]).filter(([, v]) => v && !v.includes('var(')));
  }
  return out;
}

/** A value that could close a declaration or a rule never reaches the stylesheet. */
const SAFE_VALUE = /^[^;{}<>\\]*$/;
const SAFE_NAME = /^--fx-[a-z0-9-]+$/;
const block = (vars: VarMap, scheme?: LookScheme): string =>
  [...Object.entries(vars).filter(([k, v]) => SAFE_NAME.test(k) && SAFE_VALUE.test(v)).map(([k, v]) => `${k}: ${v};`), ...(scheme ? [`color-scheme: ${scheme};`] : [])].join(' ');

/**
 * What a scoped look sets besides its variables. The page's text colour and font are set on the body from the look
 * on the root and inherited as they were worked out there, and the grid and tab tokens (component-tokens@1) default
 * to the root's colours the same way; a window that wears another skin names them again, so they are worked out from
 * its own colours.
 */
const SCOPE_INHERITED = 'color: var(--fx-text); font-family: var(--fx-font); font-size: var(--fx-font-size);';

/** Where an app's own look applies: its window, as a port marks it (`data-axf-window="<app id>"`). */
export const windowScope = (appId: string): string => `[data-axf-window="${appId}"]`;
/**
 * Where a skin card's small picture of a desktop applies (amberx-skin-library@1): the card, on one side. The card
 * wears that skin's own tokens there, so the picture is drawn from the skin itself and is never out of date.
 */
export const skinCardScope = (skinId: string, side: LookScheme): string => `[data-axf-skin-card="${skinId}"][data-axf-skin-side="${side}"]`;
const SAFE_SCOPE = /^(?:\[data-axf-window="[a-z][a-z0-9-]*"\]|\[data-axf-skin-card="[a-z0-9][a-z0-9-]*"\]\[data-axf-skin-side="(?:light|dark)"\])$/;

/**
 * The look as one stylesheet, served after the framework's base stylesheet: the shared variables and the first
 * scheme on the root, the other scheme where the device asks for it. A pinned mode writes that scheme only.
 *
 * With `scope` (`windowScope(app)`) the same is written for one app's window instead of the root: the look an app
 * picked for itself, on top of the one the rest of the page is drawn with. A variable only the other skin sets (a
 * control asset this skin does not name) still reaches the window from the root.
 */
export function lookCss(look: ShellLook, o: { scope?: string } = {}): string {
  if (o.scope !== undefined && !SAFE_SCOPE.test(o.scope)) return '';
  const at = o.scope ?? ':root';
  const { light, dark } = look.vars;
  // in a scope the component tokens are named again under the skin's own (a style theme that sets one still wins)
  const base = o.scope ? { ...componentTokenDefaults(), ...look.vars.base } : look.vars.base;
  const out = [`/* ${LOOK_FRAME}: skin ${look.skin.id} (${look.source}), ${look.mode}${o.scope ? `, ${o.scope}` : ''} */`, `${at} { ${block(base)}${o.scope ? ` ${SCOPE_INHERITED}` : ''} }`];
  if (look.mode === 'dark') out.push(`${at} { ${block(dark, 'dark')} }`);
  else out.push(`${at} { ${block(light, 'light')} }`);
  if (look.mode === 'system') out.push(`@media (prefers-color-scheme: dark) { ${at} { ${block(dark, 'dark')} } }`);
  return `${fontFaceCss(look.fonts ?? [])}${out.join('\n')}\n`;
}

/**
 * A skin tried on (amberx-skin-preview@1): the skin whole, as it ships, pinned to one scheme or following the device.
 * Null when the host does not ship it whole. Nothing of axHub's document is applied: it is the skin itself.
 */
export function previewLook(assets: LookAssets, skinId: string, mode: LookMode = 'system', o: { layout?: unknown } = {}): ShellLook | null {
  if (!skinShips(assets, skinId)) return null;
  return { ...shellLook(assets, null, skinId, o), source: 'preview', mode: mode === 'light' || mode === 'dark' ? mode : 'system' };
}

/** What a page needs to know of the look without its variables (those are the stylesheet's). */
export function lookSummary(look: ShellLook): Omit<ShellLook, 'vars'> {
  const { vars: _vars, ...rest } = look;
  return rest;
}
