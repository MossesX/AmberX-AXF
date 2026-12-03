#!/usr/bin/env node
/**
 * build-tokens: bakes the framework's assets into the files the Android Builder shell reads at run time, so the
 * peeled module carries no build step and no console dependency while every visible value is still an asset token.
 *
 *   node apps/android-builder/shell/settings/tokens/build-tokens.mjs
 *
 * Writes, next to this file (generated, never hand-edited; re-run after a framework asset or token changes):
 *   fx-tokens.css   the default --fx-* sheet: axf.css :root defaults, the scale tokens (typography / density /
 *                   sizing), the layout tokens, the default style theme and the default colour theme
 *   themes.mjs      every colour-theme asset as { id, name, scheme, vars }, the default ids, the style themes, the
 *                   viewport cut-offs (root attributes data-fx-tiny … data-fx-large) and the motion easings
 *   icons.mjs       the framework's built-in icon paths (24 grid, stroke) plus the default icon pack's glyphs
 *
 * The mappings mirror framework/core/engines/theme.ts (colorThemeVars, styleThemeVars) and behavior.ts (MOTION_EASE).
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../../..');
const FW = join(ROOT, 'framework');
const { SCALE_TYPES, scaleVars } = await import(join(FW, 'core/engines/scale-rules.mjs'));
const { layoutTokenVars, normalizeLayout, LAYOUT_VIEWPORTS } = await import(join(FW, 'core/engines/layout-rules.mjs'));

const kebab = (s) => s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const assets = (type) => readdirSync(join(FW, 'assets', type)).filter((f) => f.endsWith('.json')).sort()
  .map((f) => readJson(join(FW, 'assets', type, f)));

/* theme-ok-begin: this generator mirrors the theme engine, so it names the engine's tokens */
/** theme.ts colorThemeVars */
export const colorThemeVars = (data) => Object.fromEntries(Object.entries(data.tokens).map(([k, v]) => [`--fx-${kebab(k)}`, v]));

const DENSITY = { compact: 0.78, comfortable: 1, spacious: 1.22 };
const ROW_MIN = 22;
/** theme.ts styleThemeVars at the 'regular' spacing choice */
export function styleThemeVars(s) {
  const d = DENSITY[s.density] ?? 1;
  const vars = {
    '--fx-font': s.fontFamily, '--fx-font-display': s.fontDisplay, '--fx-font-mono': s.fontMono,
    '--fx-font-size': `${s.fontSize}px`,
    '--fx-radius-sm': `${s.radius.sm}px`, '--fx-radius-md': `${s.radius.md}px`, '--fx-radius-lg': `${s.radius.lg}px`,
    '--fx-space': `${Math.round(s.space * d * 10) / 10}px`, '--fx-border-w': `${s.borderWidth}px`,
    '--fx-shadow-sm': s.shadow.sm, '--fx-shadow-md': s.shadow.md, '--fx-shadow-lg': s.shadow.lg,
    '--fx-motion': `${s.motion}ms`, '--fx-blur': `${s.blur}px`,
    '--fx-heading-weight': String(s.headingWeight), '--fx-tracking': `${s.tracking}em`,
    '--fx-row-h': `${Math.max(ROW_MIN, Math.round(34 * d))}px`, '--fx-density-k': String(d),
  };
  for (const k of ['Disabled', 'Muted', 'Hover', 'Tint', 'Scrim', 'Glass']) {
    if (typeof s[`opacity${k}`] === 'number') vars[`--fx-opacity-${k.toLowerCase()}`] = String(s[`opacity${k}`]);
  }
  return vars;
}

/* theme-ok-end */

function motionEase() {
  const src = readFileSync(join(FW, 'core/engines/behavior.ts'), 'utf8');
  const block = src.match(/export const MOTION_EASE[^{]*\{([\s\S]*?)\};/);
  const out = {};
  if (block) for (const m of block[1].matchAll(/(\w+):\s*'([^']+)'/g)) out[m[1]] = m[2];
  return out;
}

function iconPaths(defaults) {
  const src = readFileSync(join(FW, 'react/components/Icon.tsx'), 'utf8');
  const block = src.match(/const PATHS[^{]*\{([\s\S]*?)\n\};/);
  const out = {};
  if (block) for (const m of block[1].matchAll(/^\s*'?([\w-]+)'?:\s*'([^']+)'/gm)) out[m[1]] = m[2];
  return out;
}

function main() {
  const defaults = readJson(join(FW, 'defaults.json'));
  const css = readFileSync(join(FW, 'ui/axf.css'), 'utf8');
  const root = css.match(/:root\s*\{([\s\S]*?)\n\}/);
  if (!root) throw new Error('framework/ui/axf.css has no :root block');
  const base = root[1].split('\n').map((l) => l.replace(/\/\*.*?\*\//g, '').trim()).filter(Boolean);

  const colorThemes = assets('color-theme').map((a) => ({ id: a.id, name: a.name, scheme: a.data.scheme, description: a.description ?? '', vars: colorThemeVars(a.data) }));
  const styleThemes = assets('style-theme').map((a) => ({ id: a.id, name: a.name, description: a.description ?? '', vars: styleThemeVars(a.data) }));
  const color = colorThemes.find((t) => t.id === defaults['color-theme']) ?? colorThemes[0];
  const style = styleThemes.find((t) => t.id === defaults['style-theme']) ?? styleThemes[0];
  const ease = motionEase();
  const layout = normalizeLayout(null);

  const scale = [];
  for (const t of SCALE_TYPES) for (const [k, v] of Object.entries(scaleVars(t, null))) scale.push(`${k}: ${v};`);
  const line = (vars) => Object.entries(vars).map(([k, v]) => `${k}: ${v};`);
  const sheet = `/* Generated by apps/android-builder/shell/settings/tokens/build-tokens.mjs. Do not edit; re-run it instead.
   The framework's default --fx-* tokens for the Android Builder shell. main.mjs layers the picked colour theme,
   style theme and motion over these at run time, so nothing below is a design decision of the shell.
   theme-ok-begin: baked asset values, generated from framework/assets and the engines' defaults */
:root {
  ${[...base, ...scale, ...line(layoutTokenVars(null)), ...line(style.vars), ...line(color.vars), `--fx-ease: ${ease.standard};`].join('\n  ')}
}
/* theme-ok-end */
`;
  writeFileSync(join(HERE, 'fx-tokens.css'), sheet);

  const dark = colorThemes.find((t) => t.scheme === 'dark' && t.id.startsWith(color.id.split('-')[0])) ?? colorThemes.find((t) => t.scheme === 'dark');
  const light = colorThemes.find((t) => t.scheme === 'light' && t.id.startsWith(color.id.split('-')[0])) ?? colorThemes.find((t) => t.scheme === 'light');
  const rows = (list) => `[\n${list.map((t) => `  ${JSON.stringify(t)},`).join('\n')}\n]`;
  const themes = `/* Generated by build-tokens.mjs from framework/assets. Do not edit; re-run it instead.
   theme-ok-begin: baked asset values (colour-theme and style-theme assets compiled to their tokens) */
export const DEFAULTS = ${JSON.stringify({ colorTheme: color.id, styleTheme: style.id, lightTheme: light?.id ?? color.id, darkTheme: dark?.id ?? color.id }, null, 2)};
export const COLOR_THEMES = ${rows(colorThemes)};
export const STYLE_THEMES = ${rows(styleThemes)};
/* theme-ok-end */
export const MOTION_EASE = ${JSON.stringify(ease, null, 2)};
/** Viewport cut-offs in ascending order: the root gets \`attr\` while the viewport is at most \`maxWidth\` px wide. */
export const VIEWPORTS = ${JSON.stringify(LAYOUT_VIEWPORTS.map((v) => ({ attr: v.attr, maxWidth: layout[v.field] })), null, 2)};
`;
  writeFileSync(join(HERE, 'themes.mjs'), themes);

  const paths = iconPaths(defaults);
  const pack = assets('icon-pack').find((a) => a.id === 'amberx-outline');
  const icons = `/* Generated by build-tokens.mjs from the framework icon set. Do not edit; re-run it instead. */
export const ICON_GRID = 24;
export const ICON_STROKE = ${pack?.data?.stroke ?? 2};
export const ICON_PATHS = ${JSON.stringify(paths, null, 2)};
`;
  writeFileSync(join(HERE, 'icons.mjs'), icons);
  console.log(`fx-tokens.css: ${base.length + scale.length} token line(s); themes.mjs: ${colorThemes.length} colour, ${styleThemes.length} style; icons.mjs: ${Object.keys(paths).length} icon(s)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
