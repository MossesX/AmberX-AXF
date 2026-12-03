/**
 * Applies the shell's appearance to the document root: the picked colour theme and style theme as --fx-* tokens
 * (the same variables the framework's theme engine sets), the viewport attributes the framework's responsive
 * rules select on (data-fx-tiny … data-fx-large) and the chrome variants (dialog as a sheet on a phone).
 */
import { COLOR_THEMES, STYLE_THEMES, DEFAULTS, VIEWPORTS } from './tokens/themes.mjs';
import { resolveAppearance, viewportAttrs } from './model.mjs';

export const ASSETS = { colorThemes: COLOR_THEMES, styleThemes: STYLE_THEMES, defaults: DEFAULTS };

export function createAppearance(root = document.documentElement) {
  let applied = new Set();
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new Set();

  function applyViewport() {
    const attrs = viewportAttrs(VIEWPORTS, window.innerWidth);
    let changed = false;
    for (const [attr, on] of Object.entries(attrs)) {
      if (root.hasAttribute(attr) !== on) { root.toggleAttribute(attr, on); changed = true; }
    }
    root.setAttribute('data-fx-dialog', attrs['data-fx-narrow'] ? 'sheet' : 'modal');
    if (changed) listeners.forEach((fn) => fn('viewport'));
  }

  function apply(values) {
    const res = resolveAppearance(values, ASSETS, { prefersDark: darkQuery.matches, prefersReducedMotion: motionQuery.matches });
    const next = new Set(Object.keys(res.vars));
    for (const name of applied) if (!next.has(name)) root.style.removeProperty(name);
    for (const [name, value] of Object.entries(res.vars)) root.style.setProperty(name, value);
    applied = next;
    root.style.colorScheme = res.scheme;
    root.setAttribute('data-fx-scheme', res.scheme);
    root.setAttribute('data-fx-backdrop', 'dim');
    root.setAttribute('data-fx-dialog-anim', res.reduced ? 'none' : 'scale');
    root.setAttribute('data-fx-color-theme', res.colorTheme);
    root.setAttribute('data-fx-style-theme', res.styleTheme);
    return res;
  }

  let current = () => {};
  function watch(getValues) {
    current = () => apply(getValues());
    darkQuery.addEventListener('change', current);
    motionQuery.addEventListener('change', current);
    window.addEventListener('resize', applyViewport);
    applyViewport();
    return current();
  }

  return { apply, watch, refresh: () => current(), applyViewport, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
}
