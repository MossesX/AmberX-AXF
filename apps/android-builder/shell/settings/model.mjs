/**
 * Shell settings model (pure, no DOM): the settings the IDE shell itself owns, their defaults, and how the
 * appearance settings resolve to asset tokens. Values live in host.settings under these keys, so the API, CLI
 * and voice can change them through the `shell.setting.set` action like everything else.
 */

export const KEYS = {
  themeMode: 'shell.appearance.mode',            // 'system' | 'light' | 'dark' | 'custom'
  lightTheme: 'shell.appearance.lightTheme',     // colour-theme asset id used in light mode
  darkTheme: 'shell.appearance.darkTheme',       // colour-theme asset id used in dark mode
  customTheme: 'shell.appearance.customTheme',   // colour-theme asset id used in custom mode
  styleTheme: 'shell.appearance.styleTheme',     // style-theme asset id
  reduceMotion: 'shell.appearance.reduceMotion', // 'system' | 'always' | 'never'
  navVisible: 'shell.nav.visible',
  navStyle: 'shell.nav.style',                   // 'rail' | 'list'
  toolbarVisible: 'shell.toolbar.visible',
  statusVisible: 'shell.status.visible',
  shortcuts: 'shell.shortcuts',                  // { [actionId]: 'Mod+J' | '' } overrides
  recent: 'shell.palette.recent',                // action ids, newest first
};

/** Sections of the Settings dialog the shell provides; plugins add theirs through host.menus.add('settings', …). */
export const SECTIONS = [
  { id: 'appearance', title: 'Appearance', icon: 'palette', description: 'Colours, style and motion of the builder.' },
  { id: 'workspace', title: 'Workspace', icon: 'layout', description: 'The IDE layout and which bars are shown.' },
  { id: 'keyboard', title: 'Keyboard', icon: 'keyboard', description: 'Shortcuts for every command.' },
  { id: 'plugins', title: 'Plugins', icon: 'package', description: 'What is installed in the builder.' },
  { id: 'about', title: 'About', icon: 'info', description: 'This builder.' },
];

/** The shell's own settings. `section` places a field; choices are filled from the baked asset lists at run time. */
export function settingsSchema({ colorThemes = [], styleThemes = [], defaults = {} } = {}) {
  const themeOptions = (scheme) => colorThemes.filter((t) => !scheme || t.scheme === scheme).map((t) => ({ value: t.id, label: t.name }));
  return [
    { key: KEYS.themeMode, section: 'appearance', type: 'segmented', label: 'Theme', description: 'Follow the device, or always use light, dark or one theme you pick.', default: 'system',
      options: [{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'custom', label: 'Custom' }] },
    { key: KEYS.lightTheme, section: 'appearance', type: 'select', label: 'Light theme', default: defaults.lightTheme ?? '', options: themeOptions('light'), showWhen: (v) => v[KEYS.themeMode] !== 'custom' && v[KEYS.themeMode] !== 'dark' },
    { key: KEYS.darkTheme, section: 'appearance', type: 'select', label: 'Dark theme', default: defaults.darkTheme ?? '', options: themeOptions('dark'), showWhen: (v) => v[KEYS.themeMode] !== 'custom' && v[KEYS.themeMode] !== 'light' },
    { key: KEYS.customTheme, section: 'appearance', type: 'select', label: 'Colour theme', default: defaults.colorTheme ?? '', options: themeOptions(), showWhen: (v) => v[KEYS.themeMode] === 'custom' },
    { key: KEYS.styleTheme, section: 'appearance', type: 'select', label: 'Style', description: 'Fonts, corners, spacing and shadows.', default: defaults.styleTheme ?? '', options: styleThemes.map((t) => ({ value: t.id, label: t.name })) },
    { key: KEYS.reduceMotion, section: 'appearance', type: 'segmented', label: 'Animations', description: 'Reduce motion follows the device setting unless you choose.', default: 'system',
      options: [{ value: 'system', label: 'System' }, { value: 'never', label: 'On' }, { value: 'always', label: 'Reduced' }] },
    { key: KEYS.navVisible, section: 'workspace', type: 'switch', label: 'Navigation menu', description: 'The rail at the side (bottom bar on a phone).', default: true },
    { key: KEYS.navStyle, section: 'workspace', type: 'segmented', label: 'Navigation style', default: 'rail', options: [{ value: 'rail', label: 'Icons' }, { value: 'list', label: 'Icons and names' }], showWhen: (v) => v[KEYS.navVisible] !== false },
    { key: KEYS.toolbarVisible, section: 'workspace', type: 'switch', label: 'Toolbar', default: true },
    { key: KEYS.statusVisible, section: 'workspace', type: 'switch', label: 'Status bar', default: true },
  ];
}

/** Current values for a schema, read through get(key, fallback); anything invalid falls back to the default. */
export function readSettings(schema, get) {
  const out = {};
  for (const f of schema) {
    let v = get(f.key, f.default);
    if (f.type === 'switch') v = v === undefined || v === null ? f.default : v === true || v === 'true';
    else if (f.options && !f.options.some((o) => o.value === v)) v = f.options.some((o) => o.value === f.default) ? f.default : f.options[0]?.value ?? f.default;
    out[f.key] = v;
  }
  return out;
}

/** Validates one value against its field. Returns { ok, value, error }. */
export function checkSetting(schema, key, value) {
  const f = schema.find((s) => s.key === key);
  if (!f) return { ok: false, error: `Unknown setting: ${key}` };
  if (f.type === 'switch') {
    if (value === true || value === 'true' || value === 'on') return { ok: true, value: true };
    if (value === false || value === 'false' || value === 'off') return { ok: true, value: false };
    return { ok: false, error: `${f.label} is on or off` };
  }
  const hit = f.options?.find((o) => String(o.value) === String(value) || o.label.toLowerCase() === String(value).toLowerCase());
  if (!hit) return { ok: false, error: `${f.label} must be one of: ${f.options.map((o) => o.value).join(', ')}` };
  return { ok: true, value: hit.value };
}

/**
 * Resolves the appearance settings to what the root element needs.
 * env: { prefersDark, prefersReducedMotion }. Returns { scheme, colorTheme, styleTheme, vars, reduced }.
 */
export function resolveAppearance(values, { colorThemes = [], styleThemes = [], defaults = {} } = {}, env = {}) {
  const mode = values[KEYS.themeMode] ?? 'system';
  const byId = (list, id) => list.find((t) => t.id === id);
  let color;
  if (mode === 'custom') color = byId(colorThemes, values[KEYS.customTheme]);
  else {
    const dark = mode === 'dark' || (mode === 'system' && env.prefersDark === true);
    color = byId(colorThemes, dark ? values[KEYS.darkTheme] : values[KEYS.lightTheme]) ?? byId(colorThemes, dark ? defaults.darkTheme : defaults.lightTheme);
  }
  color = color ?? byId(colorThemes, defaults.colorTheme) ?? colorThemes[0] ?? null;
  const style = byId(styleThemes, values[KEYS.styleTheme]) ?? byId(styleThemes, defaults.styleTheme) ?? styleThemes[0] ?? null;
  const motion = values[KEYS.reduceMotion] ?? 'system';
  const reduced = motion === 'always' || (motion === 'system' && env.prefersReducedMotion === true);
  const vars = { ...(style?.vars ?? {}), ...(color?.vars ?? {}) };
  if (reduced) vars['--fx-motion'] = '0ms';
  return { scheme: color?.scheme ?? 'light', colorTheme: color?.id ?? '', styleTheme: style?.id ?? '', vars, reduced };
}

/** The viewport attributes for a width: { 'data-fx-narrow': true, … } for every cut-off at or above it. */
export function viewportAttrs(viewports, width) {
  const out = {};
  for (const v of viewports ?? []) out[v.attr] = width <= v.maxWidth;
  return out;
}
