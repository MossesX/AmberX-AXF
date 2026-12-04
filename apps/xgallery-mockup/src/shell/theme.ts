import type { AxfRuntime } from '../axf/core';

export type ThemeMode = 'dark' | 'light';

/** The mockup's two colour themes (colour-theme assets) and the stock themes used until they are present. */
export const THEMES: Record<ThemeMode, { id: string; fallback: string }> = {
  dark: { id: 'xg-dark', fallback: 'fresh-dark' },
  light: { id: 'xg-light', fallback: 'fresh-light' },
};

export const DEFAULT_MODE: ThemeMode = 'dark';
const STORAGE_KEY = 'xgallery-mockup.theme';

export function storedMode(): ThemeMode {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : DEFAULT_MODE;
  } catch {
    return DEFAULT_MODE;
  }
}

const themeFor = (rt: AxfRuntime, mode: ThemeMode): string =>
  rt.registry.has('color-theme', THEMES[mode].id) ? THEMES[mode].id : THEMES[mode].fallback;

/** Which of the two modes the colour theme in force is. */
export function modeOf(rt: AxfRuntime, active: string | undefined): ThemeMode {
  return active === themeFor(rt, 'light') ? 'light' : 'dark';
}

/** Hot-swap to the mode's colour theme and remember the pick. */
export function setMode(rt: AxfRuntime, mode: ThemeMode): void {
  if (!rt.swap('color-theme', themeFor(rt, mode))) return;
  try { window.localStorage.setItem(STORAGE_KEY, mode); } catch { /* private mode: the pick lasts for this visit */ }
}

/** On start: the remembered pick, or dark. */
export function applyStoredMode(rt: AxfRuntime): void {
  rt.swap('color-theme', themeFor(rt, storedMode()));
}
