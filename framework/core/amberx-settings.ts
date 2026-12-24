/**
 * amberx-app-settings@1: every app on the AmberX shell has a settings screen of its own.
 *
 * Nobody writes it: an app is installed and its settings screen is there, opened from its window, its app menu or by
 * saying "<app> settings". The screen is data (`AppSettingsScreen`) a port draws with the framework's controls:
 *
 *   level toolbar   Simple / Basic / Developer / Administrator (the framework's settings levels, `engines/settingsui`),
 *                   on by default and hideable. A setting shows from its level up; the rest are listed apart.
 *   Appearance      the first section, always:
 *                     Override axHub   off (the default) = the app wears the look axHub names, like everything else
 *                                      on the shell. On = the app wears the preset theme picked here, in its own
 *                                      window only.
 *                     Theme            the preset themes (`PRESET_SKINS`: the ten skins the framework ships, each
 *                                      light and dark). Greyed out with a note while the look comes from axHub: it
 *                                      is one or the other.
 *   This screen     whether the level toolbar shows.
 *
 * Everything on the screen is a command of the shell (`amberx.settings.*`) with an address and spoken phrases, so it
 * works by voice, REST and MCP the same way it works by a tap. A command that names no app means the app on top.
 *
 * What is picked is saved on axHub and nowhere else: one row per setting in Postgres (`amberx_settings`), under the
 * app's own owner `apps/<app id>`; only what differs from the default is kept. Uninstalling the app removes its rows
 * (`leftovers` says what is still there). Which settings screen is open is the running shell's, like its windows.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS, findApp, windowAddress } from './amberx-desktop';
import { skinShips, type LookAssets } from './amberx-look';
import { ShellError, type AmberxShell, type ShellApp, type ShellCommandSpec, type ShellContext, type ShellStore, type ShellStoreSource } from './amberx-shell';
import type { SettingsLevel } from './engines/settingsui';

export const APP_SETTINGS_FRAME = 'amberx-app-settings@1';
/** An app's settings are rows under its own owner in the store on axHub (its plugins keep theirs under `plugins/<id>`). */
export const appSettingsOwner = (appId: string) => `apps/${appId}`;
/** The path that means "this owner's settings" (amberx-db@1: one row per key in `amberx_settings`). */
export const APP_SETTINGS_DOC = 'settings.json';
/**
 * The preset themes an app may pick, in the order they are offered: the ten skins the framework ships for it
 * (`framework/assets/skin/`), each with a light and a dark side. The skin preview (amberx-skin-preview@1) tries the
 * same ten on. A preset is added here and nowhere else. The starter is not one of them: it is what the shell wears
 * until axHub names a skin, and what an app wears while it follows axHub and none is named.
 */
export const PRESET_SKINS: readonly string[] = Object.freeze(['harbor', 'meadow', 'sandstone', 'rosewood', 'arctic', 'daybreak', 'sage', 'coral', 'terminal', 'neon']);
export const APP_SETTING_KEYS = Object.freeze({ override: 'appearance.override', theme: 'appearance.theme', level: 'level', levelBar: 'levelBar' } as const);
/** The level a settings screen opens at until one is picked. */
export const APP_SETTINGS_LEVEL: SettingsLevel = 'basic';
/** The shell's commands for settings (registered as `amberx.<id>`). */
export const SETTINGS_COMMANDS = Object.freeze({
  open: 'settings.open', close: 'settings.close', override: 'settings.override', follow: 'settings.follow', theme: 'settings.theme',
  reset: 'settings.reset', level: 'settings.level', levelBar: 'settings.levelbar',
} as const);
/** The event told when a setting of an app changes (`amberx.app.settings.changed`: `{ app, values }`). */
export const APP_SETTINGS_EVENT = 'app.settings.changed';

/** console-control@1 addresses: the settings screen inside an app's window, a setting on it, a button of it. */
export const settingsAddress = (appId: string) => `${windowAddress(appId)}/tab:screen=settings`;
export const settingAddress = (appId: string, key: string) => `${settingsAddress(appId)}/setting:${key}`;
export const settingsButtonAddress = (appId: string, button: string) => `${settingsAddress(appId)}/button:${button}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/* ================================================================== types */

export interface AppSettingsValues {
  /** Override axHub: the app wears its own preset theme instead of the look axHub names */
  override: boolean;
  /** the preset theme (a skin id) the app wears while Override axHub is on */
  theme: string;
  level: SettingsLevel;
  levelBar: boolean;
}

/** A preset theme as the screen offers it. */
export interface PresetTheme { id: string; name: string; caption: string }

/** Something on the screen that is pressed: the registered command it runs, and where it is addressed. */
export interface SettingsAction {
  id: string; label: string; hint?: string; command: string; args: Record<string, unknown>; address: string;
  /** it removes something: the first press says this and arms it, the second runs the command with `confirm` */
  confirm?: string;
  /** a press picks a file first; the command starts its upload (amberx-files@1) and a port sends the pieces */
  file?: true;
}
export interface SettingsOption extends SettingsAction { on: boolean }

export interface SettingsItem {
  key: string;
  label: string;
  hint: string;
  /** `info` is words (and buttons); `list` is rows of words, each with its buttons */
  kind: 'switch' | 'choice' | 'info' | 'list';
  /** the level it shows from */
  level: SettingsLevel;
  /** whether it shows at the level picked; one that does not is listed apart, under "More settings" */
  shown: boolean;
  value: boolean | string;
  address: string;
  /** a switch: the command a flip runs (its `args.on` is the value it flips to) */
  flip?: SettingsAction;
  /** a choice: one option per value */
  options?: SettingsOption[];
  /** set while it cannot be changed, with the reason; a port greys it out and shows the note */
  locked?: string;
  /** info and list: what can be pressed beside it */
  actions?: SettingsAction[];
  /** list: its rows */
  rows?: Array<{ id: string; label: string; text: string; actions: SettingsAction[] }>;
}

export interface SettingsSection { id: string; label: string; settings: SettingsItem[]; reset?: SettingsAction }

export interface AppSettingsScreen {
  $axf: typeof APP_SETTINGS_FRAME;
  app: string;
  /** "<app name> settings" */
  label: string;
  address: string;
  /** whether the screen is showing in the app's window */
  open: boolean;
  level: SettingsLevel;
  /** the level toolbar: shown or hidden, and a button per level */
  levelBar: boolean;
  levels: SettingsOption[];
  /** Appearance first, always */
  sections: SettingsSection[];
  close: SettingsAction;
  /** the skin the app wears by its own pick, or null: the look axHub names */
  skin: string | null;
}

export interface AppSettingsLeftovers { id: string; clean: boolean; open: boolean; /** rows still saved (null = no store here to hold any) */ saved: boolean | null }

export interface AppSettings {
  readonly frame: typeof APP_SETTINGS_FRAME;
  /** the preset themes this host ships, in the order they are offered */
  presets(): PresetTheme[];
  /** an app's settings as saved on axHub; what was never picked is its default */
  values(appId: string): Promise<AppSettingsValues>;
  /** an app's settings screen, or null for something that is not an installed app */
  screen(appId: string): Promise<AppSettingsScreen | null>;
  /** the settings screen of every app that has a window, as a port draws it inside that window */
  views(windows: ReadonlyArray<{ app: string }>): Promise<Record<string, AppSettingsScreen>>;
  /** the skin each installed app wears by its own pick (Override axHub on); an app following axHub is not named */
  skins(): Promise<Record<string, string>>;
  leftovers(appId: string): Promise<AppSettingsLeftovers>;
  /** resolves once nothing is being removed in the background */
  idle(): Promise<void>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== the screen (pure) */

const command = (id: string) => `amberx.${id}`;

/**
 * The settings screen of one app, from its saved values. Pure: the same values always give the same screen.
 * `levels` are the framework's settings levels in rank order with their labels and hints (`engines/settingsui`).
 */
export function appSettingsScreen(
  app: { id: string; label: string }, values: AppSettingsValues, presets: readonly PresetTheme[], open: boolean,
  levels: ReadonlyArray<{ id: SettingsLevel; label: string; hint: string }>,
): AppSettingsScreen {
  const rank = (l: SettingsLevel) => levels.findIndex((x) => x.id === l);
  const top = levels.length - 1;
  // the last level shows everything, always
  const shown = (l: SettingsLevel) => rank(values.level) >= top || rank(l) <= rank(values.level);
  const button = (id: string) => settingsButtonAddress(app.id, id);
  const item = (key: string, label: string, hint: string, kind: SettingsItem['kind'], level: SettingsLevel, value: boolean | string): SettingsItem =>
    ({ key, label, hint, kind, level, shown: shown(level), value, address: settingAddress(app.id, key) });

  const override: SettingsItem = {
    ...item(APP_SETTING_KEYS.override, 'Override axHub', values.override
      ? `${app.label} wears the theme picked here, in its own window. Switch it off to follow axHub again.`
      : `${app.label} wears the look axHub names, like every app. Switch it on to pick a theme for ${app.label} alone.`, 'switch', 'simple', values.override),
    flip: {
      id: 'override', label: values.override ? 'Follow axHub' : 'Override axHub', command: command(SETTINGS_COMMANDS.override),
      args: { app: app.id, on: !values.override }, address: settingAddress(app.id, APP_SETTING_KEYS.override),
    },
  };
  const theme: SettingsItem = {
    ...item(APP_SETTING_KEYS.theme, 'Theme', 'The preset themes. Each one has a light and a dark side and follows the device.', 'choice', 'simple', values.theme),
    options: presets.map((p) => ({
      id: p.id, label: p.name, ...(p.caption ? { hint: p.caption } : {}), on: p.id === values.theme,
      command: command(SETTINGS_COMMANDS.theme), args: { app: app.id, theme: p.id }, address: button(`theme-${p.id}`),
    })),
    ...(values.override ? {} : { locked: `The look comes from axHub. Switch on Override axHub to pick a theme for ${app.label}.` }),
  };
  const levelBar: SettingsItem = {
    ...item(APP_SETTING_KEYS.levelBar, 'Level toolbar', 'The Simple / Basic / Developer / Administrator toolbar at the top of this screen.', 'switch', 'basic', values.levelBar),
    flip: {
      id: 'levelbar', label: values.levelBar ? 'Hide the level toolbar' : 'Show the level toolbar', command: command(SETTINGS_COMMANDS.levelBar),
      args: { app: app.id, show: !values.levelBar }, address: settingAddress(app.id, APP_SETTING_KEYS.levelBar),
    },
  };

  return {
    $axf: APP_SETTINGS_FRAME,
    app: app.id,
    label: `${app.label} settings`,
    address: settingsAddress(app.id),
    open,
    level: values.level,
    levelBar: values.levelBar,
    levels: levels.map((l) => ({
      id: l.id, label: l.label, hint: l.hint, on: l.id === values.level,
      command: command(SETTINGS_COMMANDS.level), args: { app: app.id, level: l.id }, address: button(`level-${l.id}`),
    })),
    sections: [
      {
        id: 'appearance', label: 'Appearance', settings: [override, theme],
        reset: { id: 'reset-appearance', label: 'Restore to default', hint: `${app.label} follows axHub again and its theme pick is forgotten.`, command: command(SETTINGS_COMMANDS.reset), args: { app: app.id }, address: button('reset-appearance') },
      },
      { id: 'screen', label: 'This screen', settings: [levelBar] },
    ],
    close: { id: 'close', label: 'Back', hint: `Back to ${app.label}`, command: command(SETTINGS_COMMANDS.close), args: { app: app.id }, address: button('close') },
    skin: values.override ? values.theme : null,
  };
}

/* ================================================================== the settings of every app */

/** Sections other parts of the framework add to every app's settings screen (the file store's Files), after Appearance. */
export type AppSettingsSections = (app: ShellApp, shown: (level: SettingsLevel) => boolean) => Promise<SettingsSection[]>;

export function createAppSettings(o: { shell: AmberxShell; assets?: LookAssets; presets?: readonly string[]; store?: ShellStoreSource; sections?: AppSettingsSections }): AppSettings {
  const { shell } = o;
  // the shell's engines, never a copy: the levels are the framework's, phrases are cleaned the way the shell cleans them
  const { SETTINGS_LEVELS, SETTINGS_LEVEL_LABEL, SETTINGS_LEVEL_HINT, settingsLevelOf } = shell.engines.get('settingsui');
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const levels = SETTINGS_LEVELS.map((id) => ({ id, label: SETTINGS_LEVEL_LABEL[id], hint: SETTINGS_LEVEL_HINT[id] }));

  // the presets this host ships whole; one it lacks is never offered
  const presets: PresetTheme[] = [];
  for (const id of o.presets ?? PRESET_SKINS) {
    if (!o.assets || presets.some((p) => p.id === id) || !skinShips(o.assets, id)) continue;
    const skin = o.assets('skin', id)!;
    const preview = isObj(skin.data.preview) ? skin.data.preview : {};
    presets.push({ id, name: skin.name ?? id, caption: typeof preview.caption === 'string' ? preview.caption : '' });
  }
  const defaults = (): AppSettingsValues => ({ override: false, theme: presets[0]?.id ?? '', level: APP_SETTINGS_LEVEL, levelBar: true });

  /** apps whose settings screen is showing */
  const open = new Set<string>();
  /** every id this has seen installed as an app: what an uninstall has rows to clear for */
  const known = new Set<string>();
  let clearing: Promise<void> = Promise.resolve();

  const apps = (): ShellApp[] => shell.apps().filter((a) => a.kind === 'app');
  for (const a of apps()) known.add(a.id);

  /* ---------------- the rows on axHub ---------------- */

  const store = (appId: string): ShellStore => {
    const owner = appSettingsOwner(appId);
    const s = o.store ? o.store(owner) : shell.db ? shell.db.store(owner) : null;
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: settings cannot be saved');
    return s;
  };
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  /** Any saved value as settings: a key that is missing or not of its type is its default. */
  const read = (doc: unknown): AppSettingsValues => {
    const d = defaults();
    if (!isObj(doc)) return d;
    const theme = doc[APP_SETTING_KEYS.theme];
    return {
      override: doc[APP_SETTING_KEYS.override] === true,
      theme: typeof theme === 'string' && presets.some((p) => p.id === theme) ? theme : d.theme,
      level: settingsLevelOf(doc[APP_SETTING_KEYS.level]) ?? d.level,
      levelBar: doc[APP_SETTING_KEYS.levelBar] !== false,
    };
  };
  const values = async (appId: string): Promise<AppSettingsValues> => {
    await clearing;
    try { return read(await store(appId).value(APP_SETTINGS_DOC, null)); } catch (e) {
      if (unavailable(e)) return defaults();
      throw e;
    }
  };
  /** Save an app's settings: only what differs from the default is a row; all defaults = no row at all. */
  const write = async (appId: string, next: AppSettingsValues): Promise<void> => {
    await clearing;
    const d = defaults();
    const rows: Record<string, unknown> = {};
    if (next.override !== d.override) rows[APP_SETTING_KEYS.override] = next.override;
    if (next.theme !== d.theme) rows[APP_SETTING_KEYS.theme] = next.theme;
    if (next.level !== d.level) rows[APP_SETTING_KEYS.level] = next.level;
    if (next.levelBar !== d.levelBar) rows[APP_SETTING_KEYS.levelBar] = next.levelBar;
    const s = store(appId);
    if (Object.keys(rows).length) await s.set(APP_SETTINGS_DOC, rows);
    else if ((await s.value(APP_SETTINGS_DOC, null)) !== null) await s.delete(APP_SETTINGS_DOC);
  };

  const plain = (app: ShellApp, v: AppSettingsValues) => appSettingsScreen(app, v, presets, open.has(app.id), levels);
  /** The screen with the sections others add (only while it shows: they ask the store and its service). */
  const screenOf = async (app: ShellApp, v: AppSettingsValues): Promise<AppSettingsScreen> => {
    const screen = plain(app, v);
    if (!o.sections || !open.has(app.id)) return screen;
    const rank = (l: SettingsLevel) => levels.findIndex((x) => x.id === l);
    let extra: SettingsSection[] = [];
    try { extra = await o.sections(app, (l) => rank(v.level) >= levels.length - 1 || rank(l) <= rank(v.level)); } catch { extra = []; }
    return { ...screen, sections: [screen.sections[0]!, ...extra, ...screen.sections.slice(1)] };
  };

  /* ---------------- commands ---------------- */

  /** The app a command is about: the one named, else the one on top. */
  const target = (named: unknown): ShellApp => {
    if (named !== undefined && named !== null && String(named).trim()) {
      const app = findApp(apps(), named);
      if (!app) throw new ShellError('not_available', `no app called "${String(named)}" is installed`);
      return app;
    }
    const top = shell.state().app;
    const app = top ? apps().find((a) => a.id === top) : undefined;
    if (!app) throw new ShellError('invalid', 'Say which app: no app is open on top.');
    return app;
  };
  /** Change an app's settings, save them, tell everyone, and answer the screen as it is now. */
  const change = async (app: ShellApp, ctx: ShellContext, patch: (v: AppSettingsValues) => AppSettingsValues) => {
    const next = patch(await values(app.id));
    await write(app.id, next);
    ctx.emit(APP_SETTINGS_EVENT, { app: app.id, values: next });
    return { app: app.id, settings: await screenOf(app, next) };
  };
  const yes = (v: unknown, fallback: boolean): boolean => {
    if (typeof v === 'boolean') return v;
    const w = cleanPhrase(v);
    return ['on', 'true', 'yes', 'show', 'shown'].includes(w) ? true : ['off', 'false', 'no', 'hide', 'hidden'].includes(w) ? false : fallback;
  };
  const presetOf = (asked: unknown): PresetTheme => {
    const w = cleanPhrase(asked).replace(/\s+(?:theme|skin)$/, '');
    const name = (p: PresetTheme) => cleanPhrase(p.name);
    const hit = presets.find((p) => p.id === asked) ?? presets.find((p) => name(p) === w || cleanPhrase(p.id) === w)
      ?? (w ? presets.find((p) => name(p).split(' ').includes(w) || name(p).startsWith(w)) : undefined);
    if (!hit) throw new ShellError('not_available', `no preset theme called "${String(asked ?? '')}" is here${presets.length ? `: ${presets.map((p) => p.name).join(', ')}` : ''}`);
    return hit;
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:app-settings-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: SETTINGS_COMMANDS.open, label: 'Open an app\'s settings', group: 'Settings', address: at('open'),
      phrases: ['settings', 'open settings', 'open the settings', '* settings', 'open * settings', 'settings for *', 'open the settings for *'],
      run: async (args) => {
        const app = target(args.app ?? args.words);
        // the screen shows inside the app's window: the window opens, or comes back to the top
        const r = await shell.run('amberx.open', { app: app.id });
        if (!r.ok) throw new ShellError(r.code, r.message);
        open.add(app.id);
        return { app: app.id, settings: await screenOf(app, await values(app.id)) };
      },
    },
    {
      id: SETTINGS_COMMANDS.close, label: 'Close an app\'s settings', group: 'Settings', address: at('close'),
      phrases: ['close settings', 'close the settings', 'leave settings', 'close * settings', 'close the settings for *'],
      run: async (args) => {
        const app = target(args.app ?? args.words);
        open.delete(app.id);
        return { app: app.id, settings: await screenOf(app, await values(app.id)) };
      },
    },
    {
      id: SETTINGS_COMMANDS.override, label: 'Override axHub', group: 'Settings', address: at('override'),
      phrases: ['override axhub', 'turn on override axhub', 'override axhub for *', 'pick a theme for *'],
      run: async (args, ctx) => change(target(args.app ?? args.words), ctx, (v) => ({ ...v, override: yes(args.on, true) })),
    },
    {
      id: SETTINGS_COMMANDS.follow, label: 'Follow axHub', group: 'Settings', address: at('follow'),
      phrases: ['follow axhub', 'turn off override axhub', 'stop overriding axhub', 'follow axhub for *'],
      run: async (args, ctx) => change(target(args.app ?? args.words), ctx, (v) => ({ ...v, override: false })),
    },
    {
      id: SETTINGS_COMMANDS.theme, label: 'Pick a preset theme', group: 'Settings', address: at('theme'),
      phrases: ['use the * theme', 'switch to the * theme', 'pick the * theme'],
      run: async (args, ctx) => {
        const app = target(args.app);
        const preset = presetOf(args.theme ?? args.words);
        // it is one or the other: while the look comes from axHub a theme cannot be picked
        if (!(await values(app.id)).override) throw new ShellError('invalid', `The look of ${app.label} comes from axHub. Switch on Override axHub first ("override axhub for ${app.label}").`);
        return change(app, ctx, (v) => ({ ...v, theme: preset.id }));
      },
    },
    {
      id: SETTINGS_COMMANDS.reset, label: 'Restore an app\'s appearance to default', group: 'Settings', address: at('reset'),
      phrases: ['reset appearance', 'restore the appearance', 'reset the appearance of *', 'restore the appearance of *'],
      run: async (args, ctx) => change(target(args.app ?? args.words), ctx, (v) => ({ ...v, override: defaults().override, theme: defaults().theme })),
    },
    {
      id: SETTINGS_COMMANDS.level, label: 'Pick the settings level', group: 'Settings', address: at('level'),
      phrases: ['settings level *', 'set the settings level to *', 'show * level settings'],
      run: async (args, ctx) => {
        const level = settingsLevelOf(args.level ?? args.words);
        if (!level) throw new ShellError('invalid', `The settings level is one of: ${levels.map((l) => l.label).join(', ')}.`);
        return change(target(args.app), ctx, (v) => ({ ...v, level }));
      },
    },
    {
      id: SETTINGS_COMMANDS.levelBar, label: 'Show or hide the level toolbar', group: 'Settings', address: at('levelbar'),
      phrases: ['* the level toolbar', '* the settings level toolbar'],
      run: async (args, ctx) => {
        const app = target(args.app);
        const now = (await values(app.id)).levelBar;
        const show = yes(args.show ?? args.words, !now);
        return change(app, ctx, (v) => ({ ...v, levelBar: show }));
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the app settings could not add their commands: ${extended.message}`);

  /* ---------------- an app that leaves takes its settings with it ---------------- */

  const idOf = (d: unknown) => (isObj(d) && typeof d.id === 'string' ? d.id : '');
  const offs = [
    shell.on('app.installed', (d) => { const id = idOf(d); if (apps().some((a) => a.id === id)) known.add(id); }),
    shell.on('app.uninstalled', (d) => {
      const id = idOf(d);
      open.delete(id);
      if (!known.delete(id)) return;
      // its rows go; with no store there was nothing saved to clear
      clearing = clearing.then(async () => { try { await store(id).delete(APP_SETTINGS_DOC); } catch { /* no store, or it is away: leftovers says what stayed */ } });
    }),
    // signed out of axHub every window is closed: no settings screen stays open behind it
    shell.on('signed.out', () => open.clear()),
  ];

  async function leftovers(appId: string): Promise<AppSettingsLeftovers> {
    await clearing;
    let saved: boolean | null = null;
    try { saved = (await store(appId).value(APP_SETTINGS_DOC, null)) !== null; } catch (e) {
      if (!unavailable(e)) throw e;
    }
    return { id: appId, clean: !open.has(appId) && !saved, open: open.has(appId), saved };
  }

  return Object.freeze({
    frame: APP_SETTINGS_FRAME,
    presets: () => presets.map((p) => ({ ...p })),
    values,
    screen: async (appId: string) => { const app = apps().find((a) => a.id === appId); return app ? screenOf(app, await values(appId)) : null; },
    views: async (windows: ReadonlyArray<{ app: string }>) => {
      // a window that was closed takes its settings screen with it: the app opens on its own screen next time
      const have = new Set(windows.map((w) => w.app));
      for (const id of [...open]) if (!have.has(id)) open.delete(id);
      const out: Record<string, AppSettingsScreen> = {};
      for (const app of apps()) if (have.has(app.id)) out[app.id] = await screenOf(app, await values(app.id));
      return out;
    },
    skins: async () => {
      const out: Record<string, string> = {};
      for (const app of apps()) { const v = await values(app.id); if (v.override && v.theme) out[app.id] = v.theme; }
      return out;
    },
    leftovers,
    idle: async () => { await clearing; },
    dispose: () => { for (const off of offs) off(); },
  });
}
