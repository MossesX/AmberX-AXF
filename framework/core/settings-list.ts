/**
 * settings-list@1: how an app or a plugin says which settings it has.
 *
 * Brett, Dec 24 2026: "every app and every plugin has a full settings page. Nobody builds one by hand: each lists
 * its settings in its manifest, and the framework makes the page." This file is the list's contract; the page made
 * from it is `settings-page.ts`, and `settings-check.mjs` is the CI check that holds every manifest to it.
 *
 * A manifest (amberx-app@1 `app.manifest.json`, amberx-plugin@1 `plugin.json`) holds one of:
 *
 *   settings     a list of entries: key, label (its plain name), type, default, and optionally hint, section,
 *                options (choice), min / max / step / unit (number), max (list), accept (file), preview
 *   noSettings   one plain sentence saying why it has none (its page still has, for a plugin with a screen, Show on
 *                desktop; and Appearance where the app is opened on its own, never on the desktop)
 *
 * No levels (Brett, Dec 31 2026: "every settings interface has the simple basic developer and administrator. I don't
 * want that anymore. I just want everything."): a setting names no level and every setting always shows. A manifest
 * written before may still name one (`RETIRED_SETTING_LEVELS`): it is read, and the level is ignored. What only the
 * owner may see or change is decided by the person's rights, never by a level.
 *
 * No Where it opens either (Brett, Dec 31 2026: "rip out the where it opens. In every settings"): everything opens in
 * a floating window on the desktop, and no page has a setting for it.
 *
 * The kinds and the sections every page has are data: `schemas/settings-list.json`.
 *
 *   boolean  a switch                       color   #rrggbb                    file    a file of the owner's on axHub
 *   choice   one of its options             time    HH:MM, 24 hours            secret  a key kept on axHub, never
 *   number   inside min and max             list    words, `max` at most               sent back to a screen
 *   text     text
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import doc from '../schemas/settings-list.json';

export const SETTINGS_LIST_FRAME = 'settings-list@1';

export type SettingKind = 'boolean' | 'choice' | 'number' | 'text' | 'color' | 'time' | 'list' | 'file' | 'secret';
/** A level a setting could name before Dec 31 2026. Nothing reads it any more: it is only what an old manifest may still say. */
export type SettingLevel = 'simple' | 'basic' | 'developer' | 'administrator';
/** What a setting holds: on or off, a number, text (a choice, a color, a time, a file's id, a key) or a list of words. */
export type SettingValue = boolean | number | string | string[];

export const SETTING_KINDS = Object.freeze(Object.keys(doc.kinds)) as readonly SettingKind[];
/** The levels an old manifest may still name (retired Dec 31 2026): read and ignored, never asked for, never shown. */
export const RETIRED_SETTING_LEVELS = Object.freeze([...doc.retired.levels]) as readonly SettingLevel[];
/** The same list under the name it had while levels were in use (the plugin contract still reads an old manifest by it). */
export const SETTING_LEVELS = RETIRED_SETTING_LEVELS;
/** The manifest keys: the list, and the sentence that says why there is none. */
export const SETTINGS_LIST_KEY = doc.manifests.list as 'settings';
export const NO_SETTINGS_KEY = doc.manifests.none as 'noSettings';
/** The control a port draws for each kind. */
export const SETTING_CONTROLS = Object.freeze(Object.fromEntries(Object.entries(doc.kinds).map(([k, v]) => [k, v.control]))) as Readonly<Record<SettingKind, string>>;
export const SETTING_KIND_LABELS = Object.freeze(Object.fromEntries(Object.entries(doc.kinds).map(([k, v]) => [k, v.label]))) as Readonly<Record<SettingKind, string>>;
/** The section a setting sits in when it names none, and the sections every page gets. */
export const SETTINGS_SECTIONS = doc.sections;
/** The framework's own setting on the page of a plugin with a screen: its icon on the desktop, on or off. */
export const DESKTOP_ICON_KEY = doc.desktopIcon.key;
/**
 * The key Where it opens was saved under before Dec 31 2026 (in a plugin's page document on axHub). A row still there
 * is never read: everything opens in a floating window, and the row is removed when its owner's page is looked at.
 * No manifest may list a setting by this key.
 */
export const RETIRED_PLACEMENT_KEY = doc.retired.placementKey;
/** What the check reads as "it draws a settings page of its own". */
export const OWN_PAGE_SIGNS = doc.ownPage;

export const LIST_MAX = 50;
export const LIST_WORD_MAX = 200;
export const SECRET_MAX = 4096;
export const NO_SETTINGS_MIN = 12;

export interface ListedSetting {
  key: string;
  /** its plain name */
  label: string;
  type: SettingKind;
  default: SettingValue;
  /** one line under its name: what it does */
  hint?: string;
  /** the section it sits in; none = General */
  section?: string;
  /** a choice's values */
  options?: string[];
  /** a number's range and step; a list's `max` is how many words it holds */
  min?: number;
  max?: number;
  step?: number;
  /** what a number counts ("minutes") */
  unit?: string;
  /** a file: what may be picked, as a file input takes it ("image/*", ".csv") */
  accept?: string;
  /** words shown under it as it is changed; `{value}` is what is picked */
  preview?: string;
}

const KEY_RE = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
const COLOR_RE = /^#[0-9a-f]{6}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isWords = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Two values of a setting are the same (a list by what it holds). Pure. */
export const sameSettingValue = (a: unknown, b: unknown): boolean => (Array.isArray(a) || Array.isArray(b) ? JSON.stringify(a) === JSON.stringify(b) : a === b);

/** What is wrong with a value for a setting ('' = nothing). Pure. */
export function listedValueProblem(spec: Pick<ListedSetting, 'key' | 'type'> & Partial<ListedSetting>, value: unknown): string {
  const name = `"${spec.key}"`;
  switch (spec.type) {
    case 'boolean': return typeof value === 'boolean' ? '' : `${name} is on or off`;
    case 'number': {
      if (!isNum(value)) return `${name} is a number`;
      if (isNum(spec.min) && value < spec.min) return `${name} is ${spec.min} at least`;
      if (isNum(spec.max) && value > spec.max) return `${name} is ${spec.max} at most`;
      return '';
    }
    case 'text': return typeof value === 'string' ? '' : `${name} is text`;
    case 'choice': return typeof value === 'string' && (spec.options ?? []).includes(value) ? '' : `${name} is one of: ${(spec.options ?? []).join(', ')}`;
    case 'color': return typeof value === 'string' && COLOR_RE.test(value) ? '' : `${name} is a color like #2266cc`;
    case 'time': return typeof value === 'string' && TIME_RE.test(value) ? '' : `${name} is a time of day like 07:30`;
    case 'list': {
      if (!Array.isArray(value) || value.some((w) => typeof w !== 'string' || !w.trim() || w.length > LIST_WORD_MAX)) return `${name} is a list of words`;
      const most = isNum(spec.max) ? spec.max : LIST_MAX;
      if (value.length > most) return `${name} holds ${most} at most`;
      return new Set(value).size === value.length ? '' : `${name} holds something twice`;
    }
    case 'file': return typeof value === 'string' && (value === '' || FILE_RE.test(value)) ? '' : `${name} is a file picked on its settings page`;
    case 'secret': return typeof value === 'string' && value.length <= SECRET_MAX ? '' : `${name} is a key (${SECRET_MAX} characters at most)`;
    default: return `${name} is of a kind this framework does not know`;
  }
}

/** A spoken or typed value as the setting's own kind; what it cannot read comes back unchanged and fails the check. Pure. */
export function coerceListedValue(spec: Pick<ListedSetting, 'type'> & Partial<ListedSetting>, raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const s = raw.trim();
  const low = s.toLowerCase();
  switch (spec.type) {
    case 'boolean': return ['on', 'true', 'yes', 'enabled'].includes(low) ? true : ['off', 'false', 'no', 'disabled'].includes(low) ? false : raw;
    case 'number': return s !== '' && Number.isFinite(Number(s)) ? Number(s) : raw;
    case 'choice': return (spec.options ?? []).find((o) => o.toLowerCase() === low) ?? raw;
    case 'color': {
      const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(low);
      if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
      return /^#?[0-9a-f]{6}$/.test(low) ? `#${low.replace('#', '')}` : raw;
    }
    case 'time': {
      // "7:30", "7 30", "19:05", "7:30 pm", "7 pm"
      const m = /^(\d{1,2})(?:[:. ](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(low);
      if (!m) return raw;
      let h = Number(m[1]);
      const half = (m[3] ?? '').replace(/\./g, '');
      if (half && (h < 1 || h > 12)) return raw;
      if (half === 'pm' && h < 12) h += 12;
      if (half === 'am' && h === 12) h = 0;
      return h <= 23 ? `${String(h).padStart(2, '0')}:${m[2] ?? '00'}` : raw;
    }
    case 'list': {
      const words = s === '' || ['nothing', 'none', 'empty'].includes(low) ? [] : s.split(/\s*(?:,|\n|\band\b)\s*/).map((w) => w.trim()).filter(Boolean);
      return [...new Set(words)];
    }
    case 'secret': return s;
    case 'file': return s;
    default: return raw;
  }
}

/** What a setting says of its value in words (a switch: On or Off; a list: its words; a key: never the key). Pure. */
export function settingValueWords(spec: Pick<ListedSetting, 'type'> & Partial<ListedSetting>, value: unknown): string {
  if (spec.type === 'boolean') return value === true ? 'On' : 'Off';
  if (spec.type === 'secret') return value ? 'Set' : 'Not set';
  if (spec.type === 'file') return value ? 'A file is picked' : 'No file';
  if (spec.type === 'list') return Array.isArray(value) && value.length ? value.join(', ') : 'Nothing';
  if (spec.type === 'number') return `${String(value)}${spec.unit ? ` ${spec.unit}` : ''}`;
  // a choice's value reads as a word, the way its control shows it
  if (spec.type === 'choice' && typeof value === 'string' && value) return value[0]!.toUpperCase() + value.slice(1);
  return String(value ?? '') || 'Empty';
}

/** A label that is a plain name: words a person reads, not the key or a name out of the code. Pure. */
export function plainNameProblem(label: unknown, key = ''): string {
  if (!isWords(label)) return 'needs a plain name (label)';
  const l = label.trim();
  if (l === key || /^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(l) || /^[A-Za-z0-9]+(?:[._][A-Za-z0-9]+)+$/.test(l)) return `needs a plain name: "${l}" is a name out of the code`;
  if (l.length > 80) return 'has a name longer than 80 characters: the name is short, the rest goes in its hint';
  return '';
}

export interface SettingEntryOptions {
  /** the CI check: the name must be plain. A loader is lenient. Neither asks for a level: one of the old four is ignored. */
  strict?: boolean;
}

/** What is wrong with one entry of a settings list (empty = nothing). Pure. */
export function settingEntryProblems(raw: unknown, o: SettingEntryOptions = {}): string[] {
  const key = isObj(raw) && typeof raw.key === 'string' ? raw.key : '';
  if (!isObj(raw) || !KEY_RE.test(key)) return [`setting key "${key}" must be letters and digits, dots between parts`];
  const out: string[] = [];
  const add = (m: string) => out.push(`setting "${key}" ${m}`);
  const named = o.strict ? plainNameProblem(raw.label, key) : isWords(raw.label) ? '' : 'needs a label';
  if (named) add(named);
  if (!(SETTING_KINDS as readonly unknown[]).includes(raw.type)) { add(`is one of: ${SETTING_KINDS.join(', ')}`); return out; }
  const type = raw.type as SettingKind;
  // a level an old manifest still names is read and ignored: the setting always shows. One that never was a level is a mistake
  if (raw.level !== undefined && !(RETIRED_SETTING_LEVELS as readonly unknown[]).includes(raw.level)) add('names a level that never was one. There are no levels any more: take it out');
  if (type === 'choice' && (!Array.isArray(raw.options) || !raw.options.length || raw.options.some((x) => !isWords(x)) || new Set(raw.options).size !== raw.options.length)) { add('needs its options'); return out; }
  if (type !== 'choice' && raw.options !== undefined) add('has options, and only a choice has them');
  for (const k of ['min', 'max', 'step'] as const) if (raw[k] !== undefined && !isNum(raw[k])) add(`has a ${k} that is not a number`);
  if (isNum(raw.min) && isNum(raw.max) && raw.min > raw.max) add('has a min above its max');
  if (raw.step !== undefined && isNum(raw.step) && raw.step <= 0) add('has a step that is not above zero');
  for (const k of ['hint', 'section', 'unit', 'accept', 'preview'] as const) if (raw[k] !== undefined && !isWords(raw[k])) add(`has a ${k} that is not words`);
  if (raw.default === undefined || listedValueProblem({ ...(raw as unknown as ListedSetting), key, type }, raw.default)) add('needs a default of its own type');
  // a key never ships in a manifest, and a file is picked on the page
  else if ((type === 'secret' || type === 'file') && raw.default !== '') add(`starts empty: a ${type === 'secret' ? 'key is typed on its settings page and kept on axHub' : 'file is picked on its settings page'}`);
  return out;
}

/** One entry as the framework uses it: what a manifest left out is filled in. Pure; the entry must have passed. */
export function listedSetting(raw: Record<string, unknown>): ListedSetting {
  const s = raw as unknown as ListedSetting;
  return {
    key: s.key, label: String(s.label).trim(), type: s.type, default: Array.isArray(s.default) ? [...s.default] : s.default,
    ...(s.hint ? { hint: s.hint.trim() } : {}), ...(s.section ? { section: s.section.trim() } : {}), ...(s.options ? { options: [...s.options] } : {}),
    ...(isNum(s.min) ? { min: s.min } : {}), ...(isNum(s.max) ? { max: s.max } : {}), ...(isNum(s.step) ? { step: s.step } : {}),
    ...(s.unit ? { unit: s.unit.trim() } : {}), ...(s.accept ? { accept: s.accept.trim() } : {}), ...(s.preview ? { preview: s.preview.trim() } : {}),
  };
}

export interface SettingsList {
  /** the settings it lists (the ones that are sound) */
  settings: ListedSetting[];
  /** why it has none ('' = it did not say) */
  none: string;
}

/** The settings a manifest lists, and why it has none when it says so. Entries that are not sound are left out. Pure. */
export function settingsListOf(manifest: unknown): SettingsList {
  const m = isObj(manifest) ? manifest : {};
  const seen = new Set<string>();
  const settings: ListedSetting[] = [];
  for (const raw of Array.isArray(m[SETTINGS_LIST_KEY]) ? m[SETTINGS_LIST_KEY] : []) {
    if (settingEntryProblems(raw).length) continue;
    const s = listedSetting(raw as Record<string, unknown>);
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    settings.push(s);
  }
  return { settings, none: isWords(m[NO_SETTINGS_KEY]) ? m[NO_SETTINGS_KEY].trim() : '' };
}

/**
 * What in a manifest breaks the rule (empty = it keeps it): it lists its settings or says why it has none, never
 * both; every setting has a plain name and a default. Pure.
 */
export function settingsListProblems(manifest: unknown, o: SettingEntryOptions = { strict: true }): string[] {
  if (!isObj(manifest)) return ['the manifest is not an object'];
  const out: string[] = [];
  const list = manifest[SETTINGS_LIST_KEY];
  const none = manifest[NO_SETTINGS_KEY];
  if (list !== undefined && !Array.isArray(list)) out.push(`${SETTINGS_LIST_KEY} is a list`);
  const entries = Array.isArray(list) ? list : [];
  if (none !== undefined && (!isWords(none) || none.trim().length < NO_SETTINGS_MIN || !/\s/.test(none.trim()))) out.push(`${NO_SETTINGS_KEY} is one plain sentence saying why it has no settings`);
  if (entries.length && none !== undefined) out.push(`it lists settings and says it has none (${NO_SETTINGS_KEY}): keep one`);
  if (!entries.length && none === undefined && o.strict) out.push(`it lists no settings and does not say why: list them in "${SETTINGS_LIST_KEY}", or say why it has none in "${NO_SETTINGS_KEY}"`);
  const keys = new Set<string>();
  for (const raw of entries) {
    out.push(...settingEntryProblems(raw, o));
    const key = isObj(raw) && typeof raw.key === 'string' ? raw.key : '';
    if (key && keys.has(key)) out.push(`setting "${key}" is there twice`);
    keys.add(key);
    if (key === DESKTOP_ICON_KEY) out.push(`setting "${key}" is the framework's own (Show on desktop): every plugin with a screen has it already`);
    if (key === RETIRED_PLACEMENT_KEY) out.push(`setting "${key}": there is no setting for where it opens. Everything opens in a floating window on the desktop`);
  }
  return out;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || SETTINGS_SECTIONS.default.id;

/** The settings in their sections, in the order the list names them; one that names none sits in General. Pure. */
export function settingSections(settings: readonly ListedSetting[]): Array<{ id: string; label: string; settings: ListedSetting[] }> {
  const out: Array<{ id: string; label: string; settings: ListedSetting[] }> = [];
  for (const s of settings) {
    const label = s.section ?? SETTINGS_SECTIONS.default.label;
    const id = s.section ? slug(s.section) : SETTINGS_SECTIONS.default.id;
    let section = out.find((x) => x.id === id);
    if (!section) out.push((section = { id, label, settings: [] }));
    section.settings.push(s);
  }
  return out;
}
