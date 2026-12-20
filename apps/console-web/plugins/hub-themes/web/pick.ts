/*
 * The pure part of James's themes (no React, no runtime): which of the shipped assets are his colour themes, in what
 * order they are listed, and which saved pick still holds. test.mts runs it with plain Node.
 */

/** The app these themes are made for: hub-app@1 marks the page root with this id (APP_ATTR) while it is in force. */
export const APP_ID = 'axhub-james-web';
/** The attribute a hub-app@1 page root carries while an app config is in force (its value: the app's id). */
export const APP_ATTR = 'data-axp-hub-app';
/** Every theme of this plugin carries this tag: the app config accepts colour themes tagged for the app (look.from). */
export const APP_TAG = `app:${APP_ID}`;
/** Where the pick is saved (the browser's settings, like every other saved choice of the app). */
export const PICK_KEY = 'axf.hub-themes.pick';

export interface ThemeAsset {
  $axf: 'asset@1';
  type: 'color-theme';
  id: string;
  name: string;
  description?: string;
  tags?: string[];
  data: { scheme: 'light' | 'dark'; tokens: Record<string, string> };
}

export interface ThemeLists { light: ThemeAsset[]; dark: ThemeAsset[] }

/** James's themes out of whatever was shipped: colour themes tagged for his app, light and dark, each sorted by name. */
export function themeLists(raw: readonly unknown[]): ThemeLists {
  const out: ThemeLists = { light: [], dark: [] };
  for (const r of raw) {
    const a = r as Partial<ThemeAsset> | null;
    if (!a || a.$axf !== 'asset@1' || a.type !== 'color-theme' || typeof a.id !== 'string' || !a.tags?.includes(APP_TAG)) continue;
    const scheme = a.data?.scheme;
    if (scheme === 'light' || scheme === 'dark') out[scheme].push(a as ThemeAsset);
  }
  for (const l of [out.light, out.dark]) l.sort((x, y) => x.name.localeCompare(y.name));
  return out;
}

/** The saved pick, when it is still one of the themes; anything else means the app's own default. */
export function pickOf(saved: unknown, ids: readonly string[]): string | null {
  return typeof saved === 'string' && ids.includes(saved) ? saved : null;
}

/** "Ember (dark)" → "Ember": the scheme is the section the button sits in. */
export const shortName = (t: ThemeAsset): string => t.name.replace(/\s*\((light|dark)\)$/, '');
