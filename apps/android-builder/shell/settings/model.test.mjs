import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEYS, SECTIONS, checkSetting, readSettings, resolveAppearance, settingsSchema, viewportAttrs } from './model.mjs';
import { COLOR_THEMES, STYLE_THEMES, DEFAULTS, VIEWPORTS } from './tokens/themes.mjs';

const assets = { colorThemes: COLOR_THEMES, styleThemes: STYLE_THEMES, defaults: DEFAULTS };
const schema = settingsSchema(assets);
const store = (init = {}) => (key, fallback) => (key in init ? init[key] : fallback);

test('the baked assets carry a light and a dark default and every viewport cut-off', () => {
  assert.equal(COLOR_THEMES.find((t) => t.id === DEFAULTS.lightTheme).scheme, 'light');
  assert.equal(COLOR_THEMES.find((t) => t.id === DEFAULTS.darkTheme).scheme, 'dark');
  assert.ok(STYLE_THEMES.some((t) => t.id === DEFAULTS.styleTheme));
  assert.deepEqual(VIEWPORTS.map((v) => v.attr), ['data-fx-tiny', 'data-fx-small', 'data-fx-narrow', 'data-fx-medium', 'data-fx-large']);
  for (const t of COLOR_THEMES) assert.ok(t.vars['--fx-bg'] && t.vars['--fx-text'] && t.vars['--fx-accent'], t.id);
});

test('every field belongs to a section and has a valid default', () => {
  const ids = new Set(SECTIONS.map((s) => s.id));
  for (const f of schema) {
    assert.ok(ids.has(f.section), f.key);
    if (f.options) assert.ok(f.options.some((o) => o.value === f.default), `${f.key} default`);
  }
});

test('readSettings falls back to defaults for missing and invalid values', () => {
  const v = readSettings(schema, store({ [KEYS.themeMode]: 'neon', [KEYS.navVisible]: false, [KEYS.navStyle]: 'list' }));
  assert.deepEqual([v[KEYS.themeMode], v[KEYS.navVisible], v[KEYS.navStyle], v[KEYS.statusVisible]], ['system', false, 'list', true]);
});

test('checkSetting validates switches and choices (by value or label)', () => {
  assert.deepEqual(checkSetting(schema, KEYS.navVisible, 'off'), { ok: true, value: false });
  assert.deepEqual(checkSetting(schema, KEYS.themeMode, 'Dark'), { ok: true, value: 'dark' });
  assert.equal(checkSetting(schema, KEYS.themeMode, 'neon').ok, false);
  assert.equal(checkSetting(schema, 'nope', 1).ok, false);
  assert.equal(checkSetting(schema, KEYS.navVisible, 'maybe').ok, false);
});

test('appearance follows the device in system mode and the pick otherwise', () => {
  const base = readSettings(schema, store());
  assert.equal(resolveAppearance(base, assets, { prefersDark: false }).colorTheme, DEFAULTS.lightTheme);
  const dark = resolveAppearance(base, assets, { prefersDark: true });
  assert.deepEqual([dark.colorTheme, dark.scheme], [DEFAULTS.darkTheme, 'dark']);
  assert.equal(resolveAppearance({ ...base, [KEYS.themeMode]: 'light' }, assets, { prefersDark: true }).scheme, 'light');
  const custom = resolveAppearance({ ...base, [KEYS.themeMode]: 'custom', [KEYS.customTheme]: 'deep-ocean' }, assets, {});
  assert.equal(custom.colorTheme, 'deep-ocean');
  assert.equal(custom.vars['--fx-bg'], COLOR_THEMES.find((t) => t.id === 'deep-ocean').vars['--fx-bg']);
});

test('appearance carries the style theme and honours reduce motion', () => {
  const base = readSettings(schema, store({ [KEYS.styleTheme]: 'swiss' }));
  const res = resolveAppearance(base, assets, { prefersReducedMotion: false });
  assert.equal(res.styleTheme, 'swiss');
  assert.equal(res.vars['--fx-font'], STYLE_THEMES.find((t) => t.id === 'swiss').vars['--fx-font']);
  assert.notEqual(res.vars['--fx-motion'], '0ms');
  assert.equal(resolveAppearance(base, assets, { prefersReducedMotion: true }).vars['--fx-motion'], '0ms');
  assert.equal(resolveAppearance({ ...base, [KEYS.reduceMotion]: 'never' }, assets, { prefersReducedMotion: true }).reduced, false);
  assert.equal(resolveAppearance({ ...base, [KEYS.reduceMotion]: 'always' }, assets, {}).reduced, true);
});

test('unknown theme ids fall back to the defaults instead of an unstyled page', () => {
  const res = resolveAppearance({ [KEYS.themeMode]: 'custom', [KEYS.customTheme]: 'gone', [KEYS.styleTheme]: 'gone' }, assets, {});
  assert.deepEqual([res.colorTheme, res.styleTheme], [DEFAULTS.colorTheme, DEFAULTS.styleTheme]);
});

test('viewportAttrs flags every cut-off at or above the width', () => {
  const at = (w) => Object.entries(viewportAttrs(VIEWPORTS, w)).filter(([, on]) => on).map(([a]) => a);
  assert.deepEqual(at(390), VIEWPORTS.map((v) => v.attr));
  assert.deepEqual(at(800), ['data-fx-medium', 'data-fx-large']);
  assert.deepEqual(at(1440), []);
});
