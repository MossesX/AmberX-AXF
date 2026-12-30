/**
 * default-settings@1: the default settings interface, the asset every app gets.
 *
 * No app builds a settings page. An app lists what it has (its notification types, in its manifest) and the
 * framework makes the page from this asset. It is kept lean, four sections and nothing else:
 *
 *   Appearance      exactly two things: Skin, one compact dropdown listing every skin the host ships (first in it:
 *                   Default, the skin axHub names), and Light / Dark. A pick applies at once, in the mode picked.
 *   Notifications   the app's own notification types (notification-store@1), each on or off. A type the app adds
 *                   later shows up by itself. An app with none says so in plain words.
 *   About           the app's name, version and build number.
 *   Reset           put this app's settings back to their defaults, after a question.
 *
 * On the desktop the look is not an app's to pick (Brett, Dec 26 2026: "when I'm using the desktop, I don't need the
 * appearance sections in every settings interface"): it is set once, in the Appearance box at the top of the
 * desktop's Settings, and everything on the desktop wears it. There the page is this layout without its two look
 * settings (`desktopSettingsLayoutOf`): Notifications, About, Reset. An app opened on its own keeps all four.
 *
 * This file is the asset's data and its rules: the layout (sections, the settings each holds, in order), the words
 * (`{app}` = the app's name), the part ids the settings-page map lists, and the checker that reads a layout an asset
 * or a skin carries (`defaultSettingsLayoutOf`: anything unsound falls back to the default, so an app is never left
 * without its settings). `amberx-settings.ts` builds the screen from it; a port draws that with the framework's
 * controls (`DEFAULT_SETTINGS_CONTROLS` says which control each kind of setting is).
 *
 * Pure: no DOM, no Node, no storage. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

export const DEFAULT_SETTINGS_CONTRACT = 'default-settings@1';

/** The setting keys of the default interface. `notify.<type id>` is one per notification type of the app. */
export const DEFAULT_SETTING_KEYS = Object.freeze({
  skin: 'appearance.skin', mode: 'appearance.mode',
  aboutName: 'about.name', aboutVersion: 'about.version', aboutBuild: 'about.build',
  reset: 'reset',
});
/**
 * The shared look settings: the skin and light or dark. An app opened on its own has them on its settings page; on
 * the desktop no app or plugin does (the desktop's own Appearance box sets the look for everything on it).
 */
export const DEFAULT_LOOK_SETTINGS = Object.freeze(['appearance.skin', 'appearance.mode']);
/** In a section's list this stands for "every notification type of the app, in the order its manifest lists them". */
export const NOTIFICATION_SETTINGS = 'notify.*';
export const NOTIFICATION_KEY_PREFIX = 'notify.';
export const notificationSettingKey = (typeId) => `${NOTIFICATION_KEY_PREFIX}${typeId}`;
/** The two sides of a skin, in the order the Light / Dark switch shows them. */
export const DEFAULT_SETTINGS_MODES = Object.freeze(['light', 'dark']);
/** The dropdown's first entry: no skin of the app's own, it wears the skin axHub names. */
export const DEFAULT_SKIN_OPTION = 'default';

/** Which framework control each kind of setting is drawn with (a port draws nothing else). */
export const DEFAULT_SETTINGS_CONTROLS = Object.freeze({
  select: 'select', segmented: 'segmented', switch: 'switch', info: 'field', action: 'button', choice: 'choice-grid',
});
/** The kind of each fixed setting; a `notify.<type>` is a switch. */
export const DEFAULT_SETTING_KINDS = Object.freeze({
  'appearance.skin': 'select', 'appearance.mode': 'segmented',
  'about.name': 'info', 'about.version': 'info', 'about.build': 'info',
  reset: 'action',
});

const frozen = (o) => Object.freeze(o);

/**
 * The default layout and words. A section lists the settings it holds by key, in order; `empty` is what it says when
 * it holds none (an app with no notification types).
 */
export const DEFAULT_SETTINGS_LAYOUT = frozen({
  title: '{app} settings',
  sections: frozen([
    frozen({ id: 'appearance', label: 'Appearance', settings: frozen(['appearance.skin', 'appearance.mode']) }),
    frozen({ id: 'notifications', label: 'Notifications', settings: frozen([NOTIFICATION_SETTINGS]) }),
    frozen({ id: 'about', label: 'About', settings: frozen(['about.name', 'about.version', 'about.build']) }),
    frozen({ id: 'reset', label: 'Reset', settings: frozen(['reset']) }),
  ]),
  text: frozen({
    'appearance.skin': frozen({
      label: 'Skin', hint: 'How {app} looks. A pick applies at once.',
      default: 'Default', defaultHint: 'The skin axHub names',
      none: 'No skin ships here, so {app} wears the skin axHub names.',
    }),
    'appearance.mode': frozen({
      label: 'Light or dark', hint: 'Which side of the skin {app} wears. Until one is picked it follows the device.',
      light: 'Light', dark: 'Dark', lightHint: 'The light side of the skin', darkHint: 'The dark side of the skin',
    }),
    notifications: frozen({
      empty: '{app} sends no notifications.',
      on: 'On: {app} may send this.', off: 'Off: {app} never sends this.',
      flipOn: 'Turn on {type}', flipOff: 'Turn off {type}',
    }),
    'about.name': frozen({ label: 'Name' }),
    'about.version': frozen({ label: 'Version', none: 'Not set' }),
    'about.build': frozen({ label: 'Build', none: 'Not set' }),
    reset: frozen({
      label: 'Reset settings', hint: 'Put every setting of {app} back to its default.',
      confirm: 'Reset the settings of {app}? Its skin, light or dark, notifications and settings level go back to their defaults.',
      // on the desktop the look is the desktop's: a reset there leaves what the app picked for itself as it is
      confirmDesktop: 'Reset the settings of {app}? Its notifications and settings level go back to their defaults.',
      done: 'The settings of {app} are back to their defaults.',
      clean: 'Every setting of {app} is already at its default.',
    }),
    close: frozen({ label: 'Back', hint: 'Back to {app}' }),
  }),
});

/** `{app}` (and any other `{name}`) filled in from `vars`; a name with no value stays as it is. */
export const fillSettingsText = (text, vars = {}) => String(text ?? '').replace(/\{([a-z]+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));

/** The part id of a section, or of a setting in it (the names the settings-page map lists them under). */
export const defaultSettingsPartId = (section, key = '') => {
  if (!key) return section;
  const tail = key === NOTIFICATION_SETTINGS ? 'type' : key.replace(/^[a-z]+\./, '');
  return (tail === section ? `${section}.button` : `${section}.${tail}`).toLowerCase().replace(/[^a-z0-9.-]+/g, '-');
};

/** The kind of a setting key (`notify.<type>` and the `notify.*` stand-in are switches). */
export const defaultSettingKind = (key) => DEFAULT_SETTING_KINDS[key] ?? (String(key).startsWith(NOTIFICATION_KEY_PREFIX) ? 'switch' : '');

/**
 * The parts of the settings page, as its map entry lists them: `[id, label, control]` rows: the heading, Back, the
 * level bar, then every section and every setting of the layout (one `notifications.type` part stands for each of
 * the app's notification switches, so a skin styles them all through it), and the "more settings" fold.
 */
export function defaultSettingsParts(layout = DEFAULT_SETTINGS_LAYOUT) {
  const out = [['heading', 'Title', 'heading'], ['close', 'Back', 'button'], ['level', 'Level', 'segmented']];
  for (const s of layout.sections) {
    out.push([s.id, s.label, 'section']);
    for (const key of s.settings) {
      const label = key === NOTIFICATION_SETTINGS ? 'Notification type' : layout.text[key]?.label ?? DEFAULT_SETTINGS_LAYOUT.text[key]?.label ?? key;
      out.push([defaultSettingsPartId(s.id, key), label, DEFAULT_SETTINGS_CONTROLS[defaultSettingKind(key)] ?? 'switch']);
    }
    if (s.settings.includes(NOTIFICATION_SETTINGS)) out.push([`${s.id}.empty`, 'No notifications', 'note']);
  }
  out.push(['more', 'More settings', 'section'], ['more.toggle', 'Show or hide more settings', 'button']);
  return out;
}

/** Every key a layout may place: the fixed settings and the notification stand-in. */
export const DEFAULT_SETTINGS_KNOWN = Object.freeze([...Object.keys(DEFAULT_SETTING_KINDS), NOTIFICATION_SETTINGS]);

/**
 * The layout a settings-page asset carries (the asset-map entry's `meta.layout`, or the layout itself), checked:
 * sections with ids and labels, each known key once. A key the asset left out is put back in a section of its own
 * kind at the end (nothing is ever lost: Reset and About cannot be skinned away); anything unsound gives the default.
 */
export function defaultSettingsLayoutOf(entry, known = DEFAULT_SETTINGS_KNOWN) {
  const D = DEFAULT_SETTINGS_LAYOUT;
  const raw = entry && typeof entry === 'object' ? entry.meta?.layout ?? entry : null;
  if (!raw || !Array.isArray(raw.sections) || !raw.sections.length) return D;
  if (raw === D) return D;
  const keys = new Set(known);
  const seen = new Set();
  const sections = [];
  const ids = new Set();
  for (const s of raw.sections) {
    if (!s || typeof s.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(s.id) || ids.has(s.id) || typeof s.label !== 'string' || !s.label.trim()) return D;
    ids.add(s.id);
    const settings = (Array.isArray(s.settings) ? s.settings : []).filter((k) => keys.has(k) && !seen.has(k) && seen.add(k));
    sections.push({ id: s.id, label: s.label.trim(), settings });
  }
  for (const d of D.sections) {
    const missing = d.settings.filter((k) => keys.has(k) && !seen.has(k));
    if (!missing.length) continue;
    const home = sections.find((s) => s.id === d.id);
    if (home) home.settings.push(...missing);
    else sections.push({ id: d.id, label: d.label, settings: missing });
    for (const k of missing) seen.add(k);
  }
  const text = {};
  for (const [k, v] of Object.entries(D.text)) {
    const mine = raw.text && raw.text[k] && typeof raw.text[k] === 'object' ? raw.text[k] : {};
    text[k] = { ...v, ...Object.fromEntries(Object.entries(mine).filter(([name, x]) => name in v && typeof x === 'string' && x.trim())) };
  }
  return { title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : D.title, sections, text };
}

/**
 * A layout as the desktop shows it: without the shared look settings (`DEFAULT_LOOK_SETTINGS`), and without a
 * section that held nothing else. Whatever a skin or an asset did to the layout (moved Light or dark into About,
 * renamed Appearance), neither setting is left on the page. Sections that never held one stay as they are, empty or
 * not. Reset asks only about what it puts back there (`reset.confirmDesktop`). Pure.
 */
export function desktopSettingsLayoutOf(layout = DEFAULT_SETTINGS_LAYOUT) {
  const look = new Set(DEFAULT_LOOK_SETTINGS);
  const sections = [];
  for (const s of layout.sections) {
    const settings = s.settings.filter((k) => !look.has(k));
    if (settings.length === s.settings.length) sections.push(s);
    else if (settings.length) sections.push({ ...s, settings });
  }
  // Reset asks about what it puts back, which on the desktop is not the look
  const reset = layout.text.reset ?? DEFAULT_SETTINGS_LAYOUT.text.reset;
  return { ...layout, sections, text: { ...layout.text, reset: { ...reset, confirm: reset.confirmDesktop ?? DEFAULT_SETTINGS_LAYOUT.text.reset.confirmDesktop } } };
}

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;

/**
 * What About shows for an app: its name, version and build number. The build is the app's own (`manifest.build`)
 * when its manifest carries one, else the build of the host it runs in (`hostBuild`, e.g. the commit the image was
 * made from, shortened). '' where nothing is known: the screen then says "Not set", never a made-up number.
 */
export function aboutOf(app, hostBuild = '') {
  const a = app && typeof app === 'object' ? app : {};
  const ok = (v) => (typeof v === 'string' && VERSION.test(v.trim()) ? v.trim() : '');
  const host = ok(hostBuild);
  return {
    name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : typeof a.label === 'string' ? a.label.trim() : '',
    version: ok(a.version),
    build: ok(a.build) || (/^[0-9a-f]{12,40}$/.test(host) ? host.slice(0, 7) : host),
  };
}
