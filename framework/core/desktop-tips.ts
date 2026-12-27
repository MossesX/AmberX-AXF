/**
 * desktop-tips@1: tips when the desktop opens (Brett, Dec 26 2026, voice: "Make sure every time you open the desktop,
 * some tips will pop up. In the administrator settings, and every user's settings, you'll be able to enable or disable
 * the tips. And when you log in and the desktop opens, it will show a list of important tips such as triple tap
 * exiting. Other stuff that you come up with too that you think should be there.").
 *
 *   a tip        data, never code: one plain line (`text`, and `mouse` where a computer does it another way), an icon,
 *                what Show me does (`show`: a command of the shell, or one of the desktop's menus opened), who it is
 *                for (`for`: everybody, or the owner), where it works (`where`: the phone app, a browser) and what it
 *                needs (`needs`: commands this desktop has, features the phone app announces, apps installed, a
 *                touch screen, a setting that is on). `tipWorks` says whether a tip may show to this person on this
 *                device; one that names something the desktop does not have is never shown.
 *   the dialog   at most `TIPS_PER_PAGE` tips at a time (`pickTips`): the important ones first, then the ones the
 *                person has not seen, then the rest. Buttons: Got it, More tips (the next ones), Don't show tips.
 *   when         the page says the desktop opened (`amberx.tips.arrive`, with where it runs). The dialog comes up
 *                unless tips are off, something covers the desktop or a window is open (an approval, a dialog, work),
 *                or it already came up within the hour (`TIPS_QUIET_MS`). Asked for (the hold menu's Tips, "show me
 *                the tips") it always opens.
 *   two switches each person's own, Show tips when the desktop opens (Desktop settings → Desktop, on by default), and
 *                the owner's, Tips for users (Administrator level of his own Desktop settings): each user chooses, or
 *                off for everybody else. Off there greys a user's own switch out and says why; tips asked for still open.
 *   shipped      the desktop's own (`DESK_TIPS`), and the ones an app or plugin lists in its manifest (`tips`,
 *                `shippedTips`): theirs show only while it is installed on this desktop.
 *   the check    `tipFindings`: a tip without plain words, with an icon the pack lacks, that names a command nobody
 *                has, or a spoken example nothing answers to, fails a build.
 *
 * What is kept is kept on axHub only: the person's own row (`DESK_TIPS_DOC`: the switch while off, the tips seen,
 * when the dialog last came up) and the owner's one row for everybody else (`DESK_TIPS_USERS_DOC`, only while off).
 *
 * Pure parts first, then the running half. No DOM. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import type { SettingsAction, SettingsItem } from './amberx-settings';
import type { SettingsLevel } from './engines/settingsui';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import { type DeskTip, type TipMenu, type TipPerson, type TipSetting, type TipWhere } from './tips-list';

// what a tip is and its check, named one by one (a star re-export does not link under every loader the tests run in)
export { TIPS_LIST_FRAME, TIP_FOR, TIP_ICONS, TIP_ID_RE, TIP_MENUS, TIP_SETTINGS, TIP_WHERE, manifestTipProblems, shippedTips, tipFindings } from './tips-list';
export type { DeskTip, TipFinding, TipFor, TipMenu, TipNeeds, TipPerson, TipSetting, TipShow, TipWhere } from './tips-list';

export const DESK_TIPS_MODULE = 'desktop-tips@1';
/** The dialog as a port draws it. */
export const DESK_TIPS_FRAME = 'desk-tips-dialog@1';
/** The mapped asset of the dialog (the skins' asset map). */
export const DESK_TIPS_ASSET = 'dialog:amberx.desktop-tips';
/** console-control@1 addresses: the dialog, a button of it, a tip in it. */
export const DESK_TIPS_ADDRESS = `${DESKTOP_ADDRESS}/dialog:tips`;
export const tipsButton = (id: string) => `${DESK_TIPS_ADDRESS}/button:${id}`;
export const tipAddress = (id: string) => `${DESK_TIPS_ADDRESS}/row:${id.replace(/[^A-Za-z0-9]+/g, '-')}`;
/** Where a person's own tips are kept, and the owner's say for everybody else (the shell's part of the store on axHub). */
export const DESK_TIPS_DOC = 'desk-tips.json';
export const DESK_TIPS_USERS_DOC = 'desk-tips-users.json';

/** How many tips show at a time, and how long after the dialog came up a newly opened desktop does not bring it back. */
export const TIPS_PER_PAGE = 5;
export const TIPS_QUIET_MS = 60 * 60_000;
/** How long the owner's say for everybody else is remembered before it is read again. */
export const TIPS_POLICY_FRESH_MS = 10_000;

/** The commands it adds to the shell (registered as `amberx.<id>`). `users` is in the owner's shell only. */
export const DESK_TIPS_COMMANDS = Object.freeze({
  arrive: 'tips.arrive', show: 'tips.show', more: 'tips.more', close: 'tips.close', on: 'tips.on', do: 'tips.do', password: 'tips.password', users: 'tips.users',
} as const);
const command = (id: string) => `amberx.${id}`;

/**
 * The desktop's own tips, the most useful first. Each says only what works on this desktop: its `needs` name the
 * commands and the phone app's features it stands on, so it is never shown where that is missing.
 */
export const DESK_TIPS: readonly DeskTip[] = Object.freeze([
  {
    id: 'leave', icon: 'home', important: true, where: ['app'], needs: { features: ['leave'], commands: ['amberx.desktop.leave'], setting: 'tripleTap' },
    text: 'Tap an empty spot of the desktop three times, quickly, to put the app away. Back does the same once nothing is open.',
  },
  {
    id: 'desktop-menu', icon: 'menu', important: true, needs: { commands: ['amberx.desktop.settings'] }, show: { menu: 'desktop' },
    text: 'Hold an empty spot of the desktop for its menu: appearance, wallpaper, settings and these tips.',
    mouse: 'Right-click an empty spot of the desktop for its menu: appearance, wallpaper, settings and these tips.',
  },
  {
    id: 'look', icon: 'layers', needs: { commands: ['amberx.appearance'] }, show: { command: 'amberx.appearance' },
    text: 'The look is set in one place: Appearance, at the top of Settings. Every app on the desktop wears it.',
  },
  {
    id: 'icon-menu', icon: 'grid', needs: { commands: ['amberx.open', 'amberx.settings.all'], anApp: true },
    text: 'Hold an icon for its menu: open it, or go straight to its settings.',
    mouse: 'Right-click an icon for its menu: open it, or go straight to its settings.',
  },
  {
    id: 'dock', icon: 'settings', needs: { commands: ['amberx.dock.settings'] }, show: { menu: 'dock' },
    text: 'Hold the bottom bar to set it up: icon size, what is on it, and whether it hides by itself.',
    mouse: 'Right-click the bottom bar to set it up: icon size, what is on it, and whether it hides by itself.',
  },
  {
    id: 'voice', icon: 'bell', for: 'owner', say: ['desktop settings', 'show me the tips'],
    text: 'Anything on screen can be said out loud. Try "desktop settings" or "show me the tips".',
  },
  {
    id: 'edit-entry', icon: 'star', for: 'owner', needs: { commands: ['amberx.edit.this'] },
    text: 'Hold an entry of an app\'s menu or its navigation and pick Edit this to move it, rename it or hide it.',
    mouse: 'Right-click an entry of an app\'s menu or its navigation and pick Edit this to move it, rename it or hide it.',
  },
  {
    id: 'opens', icon: 'package', for: 'owner', where: ['app'], needs: { features: ['opens'] },
    text: 'Hold the app\'s icon on the phone, or its floating button, to go between the new desktop and the old console.',
  },
  {
    id: 'wallpaper', icon: 'star', needs: { commands: ['amberx.wallpaper.settings'] }, show: { command: 'amberx.wallpaper.settings' },
    text: 'The wallpaper can be a colour, a gradient or one of your own pictures.',
  },
  {
    id: 'app-settings', icon: 'settings', needs: { commands: ['amberx.settings.all'] }, show: { command: 'amberx.settings.all' },
    text: 'The gear in a window\'s bar opens that app\'s settings. All settings lists every page in one place.',
  },
  {
    id: 'password', icon: 'check', needs: { commands: [command(DESK_TIPS_COMMANDS.password)] }, show: { command: command(DESK_TIPS_COMMANDS.password) },
    text: 'Your password is changed on axHub, under Account. It asks for the one you have now.',
  },
  {
    id: 'tips-again', icon: 'search', needs: { commands: [command(DESK_TIPS_COMMANDS.show)] },
    text: 'These tips are always in the desktop\'s menu, under Tips.',
  },
]);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);

/* ================================================================== where a tip works */

/** Where the desktop is open, as the page says it: the phone app or a browser, with a touch screen or not, and what the app can do. */
export interface TipDevice { where: TipWhere; touch: boolean; features: string[] }
/** With nothing said the desktop is taken to be in a browser with no touch screen: only what works everywhere shows. */
export const TIP_DEVICE_DEFAULT: Readonly<TipDevice> = Object.freeze({ where: 'browser', touch: false, features: [] });

/** Anything a page sent as a device. Pure. */
export function normalizeTipDevice(raw: unknown): TipDevice {
  const r = isObj(raw) ? raw : {};
  return { where: r.where === 'app' ? 'app' : 'browser', touch: r.touch === true, features: strings(r.features).slice(0, 40) };
}

/** Who is looking and what their desktop has. */
export interface TipContext {
  who: TipPerson;
  device: TipDevice;
  /** the full ids of the commands this desktop has */
  commands: ReadonlySet<string>;
  /** the apps and plugins installed on it */
  apps: ReadonlySet<string>;
  /** the person's settings a tip can depend on */
  settings: Partial<Record<TipSetting, boolean>>;
}

/**
 * Whether a tip may show to this person on this device: it is for them, it works where the desktop is open, and
 * everything it needs is there (so is the command Show me runs, and the app that shipped it). Pure.
 */
export function tipWorks(t: DeskTip, c: TipContext): boolean {
  if ((t.for ?? 'everybody') === 'owner' && c.who !== 'owner') return false;
  if (t.where?.length && !t.where.includes(c.device.where)) return false;
  if (t.owner && !c.apps.has(t.owner)) return false;
  const n = t.needs ?? {};
  if ((n.commands ?? []).some((id) => !c.commands.has(id))) return false;
  if ((n.features ?? []).some((f) => !c.device.features.includes(f))) return false;
  if ((n.apps ?? []).some((a) => !c.apps.has(a))) return false;
  if (n.anApp && !c.apps.size) return false;
  if (n.touch !== undefined && n.touch !== c.device.touch) return false;
  if (n.setting && c.settings[n.setting] !== true) return false;
  if (t.show && 'command' in t.show && !c.commands.has(t.show.command)) return false;
  return true;
}

/** The line a tip says on this device: its `mouse` words where there is no touch screen and it has them. Pure. */
export const tipText = (t: DeskTip, device: TipDevice): string => (!device.touch && t.mouse ? t.mouse : t.text);

/**
 * The tips of one sitting, in the order they are shown: the important ones first, then the ones the person has not
 * seen, then the rest; each group keeps the order the tips were written in. Pure.
 */
export function orderTips(tips: readonly DeskTip[], c: TipContext, seen: readonly string[]): DeskTip[] {
  const was = new Set(seen);
  const works = tips.filter((t) => tipWorks(t, c));
  return [...works.filter((t) => t.important), ...works.filter((t) => !t.important && !was.has(t.id)), ...works.filter((t) => !t.important && was.has(t.id))];
}

/** One page of the dialog: at most `TIPS_PER_PAGE` tips. `page` past the end starts again at the first. Pure. */
export function pickTips(ordered: readonly DeskTip[], page: number): { tips: DeskTip[]; page: number; pages: number; from: number; total: number } {
  const total = ordered.length;
  const pages = Math.max(1, Math.ceil(total / TIPS_PER_PAGE));
  const at = ((Math.round(Number(page) || 0) % pages) + pages) % pages;
  const from = at * TIPS_PER_PAGE;
  return { tips: ordered.slice(from, from + TIPS_PER_PAGE), page: at, pages, from, total };
}

/* ================================================================== what is kept */

export interface DeskTipsPrefs { $axf: 'desk-tips@1'; on: boolean; seen: string[]; shownAt: string }
export const DESK_TIPS_DEFAULTS: Readonly<DeskTipsPrefs> = Object.freeze({ $axf: 'desk-tips@1', on: true, seen: [] as string[], shownAt: '' });

/** Any saved value as desk-tips@1: what is unknown is its default. Pure. */
export function normalizeDeskTips(raw: unknown): DeskTipsPrefs {
  const r = isObj(raw) ? raw : {};
  const at = typeof r.shownAt === 'string' && Number.isFinite(Date.parse(r.shownAt)) ? r.shownAt : '';
  return { $axf: 'desk-tips@1', on: r.on !== false, seen: [...new Set(strings(r.seen))].slice(0, 400), shownAt: at };
}

/** The owner's say for everybody else: each user chooses, or tips are off for them all. */
export const TIPS_FOR_USERS = Object.freeze(['choice', 'off'] as const);
export type TipsForUsers = (typeof TIPS_FOR_USERS)[number];
export const TIPS_FOR_USERS_WORDS: Readonly<Record<TipsForUsers, readonly [label: string, hint: string]>> = Object.freeze({
  choice: ['Each user chooses', 'Everybody else has the switch Show tips when the desktop opens in their own Desktop settings.'],
  off: ['Off for everybody', 'Nobody else gets tips when their desktop opens, and their own switch is greyed out. Tips they ask for still open.'],
});
export const normalizeTipsForUsers = (raw: unknown): TipsForUsers => (isObj(raw) && raw.users === 'off' ? 'off' : 'choice');

/** The owner's say, kept as one row of the console's own; a user's desktop only reads it. */
export interface TipsPolicy { get(): Promise<TipsForUsers>; set(next: TipsForUsers): Promise<TipsForUsers> }

/**
 * The owner's Tips for users, as one row in the shell's part of the store (only while it is off). `asConsole` runs a
 * read or a save as the console itself: it is the console's row whoever asks. What was read is remembered for
 * `TIPS_POLICY_FRESH_MS`, so a user's page does not ask the database with every draw.
 */
export function createTipsPolicy(o: { store: () => ShellStore | null | undefined; asConsole?: <T>(run: () => Promise<T>) => Promise<T>; now?: () => number }): TipsPolicy {
  const asConsole = o.asConsole ?? (<T>(run: () => Promise<T>) => run());
  const now = o.now ?? Date.now;
  let last: TipsForUsers = 'choice';
  let readAt = Number.NEGATIVE_INFINITY;
  return {
    async get() {
      if (now() - readAt < TIPS_POLICY_FRESH_MS) return last;
      const s = o.store();
      if (!s) return 'choice';
      try { last = normalizeTipsForUsers(await asConsole(() => s.value(DESK_TIPS_USERS_DOC, null))); readAt = now(); } catch { /* the store is away: what was last read stands */ }
      return last;
    },
    async set(next) {
      const s = o.store();
      if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: Tips for users cannot be saved');
      const to: TipsForUsers = next === 'off' ? 'off' : 'choice';
      await asConsole(async () => {
        if (to === 'off') await s.set(DESK_TIPS_USERS_DOC, { $axf: 'desk-tips-users@1', users: 'off' });
        else if ((await s.value(DESK_TIPS_USERS_DOC, null)) !== null) await s.delete(DESK_TIPS_USERS_DOC);
      });
      last = to;
      readAt = now();
      return to;
    },
  };
}

/* ================================================================== the dialog, the menu item, the settings */

export interface TipRow {
  id: string; text: string; icon: string; address: string;
  /** Show me: the button that does it or opens the menu the tip is about */
  show?: SettingsAction & { menu?: TipMenu };
}
export interface TipsScreen {
  $axf: typeof DESK_TIPS_FRAME;
  asset: typeof DESK_TIPS_ASSET;
  address: string;
  label: string;
  /** what the dialog says under its title */
  text: string;
  tips: TipRow[];
  /** which of them these are: "1 to 5 of 9" */
  count: string;
  /** said in place of the list when no tip works here */
  empty?: string;
  /** Got it (also Escape, Back, a press beside the dialog) */
  close: SettingsAction;
  /** the next ones; left out when every tip is on this page */
  more?: SettingsAction;
  /** Don't show tips: the person's own switch, off */
  off?: SettingsAction;
  /** the page it came up for when the desktop opened there (another page of the same person does not draw it); '' = asked for */
  for: string;
}

export const TIPS_WORDS = Object.freeze({
  label: 'Tips',
  text: 'A few things worth knowing about this desktop.',
  empty: 'There is no tip for this device right now.',
  offSaid: 'Tips will not come up when the desktop opens. They are still in the desktop\'s menu, under Tips, and Desktop settings turns them back on.',
  onSaid: 'Tips come up when the desktop opens, at most once an hour.',
  lockedByOwner: 'Tips are turned off for everybody. You can still open them from the desktop\'s menu, under Tips.',
} as const);

/** The dialog for one page of tips. Pure. */
export function tipsScreen(ordered: readonly DeskTip[], page: number, device: TipDevice, o: { on: boolean; for?: string } = { on: true }): TipsScreen {
  const p = pickTips(ordered, page);
  const rows: TipRow[] = p.tips.map((t) => ({
    id: t.id, text: tipText(t, device), icon: t.icon, address: tipAddress(t.id),
    ...(t.show ? { show: {
      id: `show-${t.id.replace(/[^A-Za-z0-9]+/g, '-')}`, label: t.show.label ?? 'Show me', hint: 'menu' in t.show ? `Opens the ${t.show.menu === 'dock' ? 'bottom bar\'s' : 'desktop\'s'} menu` : 'Closes the tips and shows it',
      command: command(DESK_TIPS_COMMANDS.do), args: { tip: t.id }, address: `${tipAddress(t.id)}/button:show`, ...('menu' in t.show ? { menu: t.show.menu } : {}),
    } } : {}),
  }));
  return {
    $axf: DESK_TIPS_FRAME, asset: DESK_TIPS_ASSET, address: DESK_TIPS_ADDRESS, label: TIPS_WORDS.label, text: TIPS_WORDS.text, tips: rows,
    count: p.total ? `${p.from + 1} to ${p.from + rows.length} of ${p.total}` : '', ...(p.total ? {} : { empty: TIPS_WORDS.empty }),
    close: { id: 'close', label: 'Got it', hint: 'Close the tips', command: command(DESK_TIPS_COMMANDS.close), args: {}, address: tipsButton('close') },
    ...(p.pages > 1 ? { more: { id: 'more', label: 'More tips', hint: 'The next ones', command: command(DESK_TIPS_COMMANDS.more), args: {}, address: tipsButton('more') } } : {}),
    ...(o.on ? { off: { id: 'off', label: 'Don\'t show tips', hint: 'Tips stop coming up when the desktop opens. They stay in the desktop\'s menu', command: command(DESK_TIPS_COMMANDS.on), args: { on: false }, address: tipsButton('off') } } : {}),
    for: o.for ?? '',
  };
}

/** Tips, as the desktop's hold menu has it. Pure. */
export function tipsMenuItem(): { id: 'tips'; label: string; hint: string; command: string; args: Record<string, never> } {
  return { id: 'tips', label: 'Tips', hint: 'A few things worth knowing about this desktop', command: command(DESK_TIPS_COMMANDS.show), args: {} };
}

/** Where the settings and their buttons are addressed, and the fields every setting of Desktop settings shares. */
export interface TipsAt {
  setting(key: string): string;
  button(id: string): string;
  base(key: string, level: SettingsLevel, section: 'desktop'): Pick<SettingsItem, 'key' | 'level' | 'shown' | 'address' | 'part'> & Record<string, unknown>;
}
/** What the settings are made from: the person's switch, who they are, and the owner's say for everybody else. */
export interface TipsSettingsState { on: boolean; who: TipPerson; users: TipsForUsers }

/**
 * Desktop settings → Desktop: Show tips when the desktop opens (everybody's own, Simple level, on by default; greyed
 * out for a user while the owner has tips off for everybody), and for the owner Tips for users (Administrator level).
 * Pure.
 */
export function tipsSettings(s: TipsSettingsState, at: TipsAt): SettingsItem[] {
  const flip = (on: boolean): SettingsAction => ({ id: 'desktop-tips', label: on ? 'Show tips when the desktop opens' : 'Stop showing tips when the desktop opens', command: command(DESK_TIPS_COMMANDS.on), args: { on }, address: at.setting('desktop.tips') });
  const locked = s.who !== 'owner' && s.users === 'off';
  const own = {
    ...at.base('desktop.tips', 'simple', 'desktop'), kind: 'switch', label: 'Show tips when the desktop opens', value: s.on && !locked, changed: !s.on, default: 'On',
    hint: locked ? TIPS_WORDS.lockedByOwner : s.on ? 'On: a short list of tips comes up when the desktop opens, at most once an hour and never over something that is open.' : 'Off: tips do not come up by themselves. They are still in the desktop\'s menu, under Tips.',
    flip: flip(!s.on), ...(locked ? { locked: TIPS_WORDS.lockedByOwner } : {}),
    ...(!s.on && !locked ? { reset: { ...flip(true), id: 'reset-desktop-tips', label: 'Reset', hint: 'Tips come up when the desktop opens again', address: at.button('reset-desktop-tips') } } : {}),
  } as unknown as SettingsItem;
  if (s.who !== 'owner') return [own];
  const pick = (v: TipsForUsers): SettingsAction => ({ id: `tips-users-${v}`, label: TIPS_FOR_USERS_WORDS[v][0], hint: TIPS_FOR_USERS_WORDS[v][1], command: command(DESK_TIPS_COMMANDS.users), args: { users: v }, address: at.button(`tips-users-${v}`) });
  const users = {
    ...at.base('desktop.tips.users', 'administrator', 'desktop'), kind: 'segmented', label: 'Tips for users', value: s.users, changed: s.users !== 'choice', default: TIPS_FOR_USERS_WORDS.choice[0],
    hint: TIPS_FOR_USERS_WORDS[s.users][1],
    options: TIPS_FOR_USERS.map((v) => ({ ...pick(v), id: v, on: v === s.users })),
    ...(s.users !== 'choice' ? { reset: { ...pick('choice'), id: 'reset-desktop-tips-users', label: 'Reset', hint: 'Each user chooses again', address: at.button('reset-desktop-tips-users') } } : {}),
  } as unknown as SettingsItem;
  return [own, users];
}

/* ================================================================== the running half */

export interface DeskTipsView {
  $axf: typeof DESK_TIPS_MODULE;
  /** the dialog while it is open, else null */
  screen: TipsScreen | null;
  /** the person's own switch, and whether tips come up by themselves for them (off too while the owner has them off for everybody) */
  on: boolean; auto: boolean;
}
export interface DeskTipsRunning {
  readonly frame: typeof DESK_TIPS_MODULE;
  prefs(): Promise<DeskTipsPrefs>;
  /** what Desktop settings is made from */
  settings(): Promise<TipsSettingsState>;
  view(): Promise<DeskTipsView>;
  /** whether the dialog is open (nothing is read for it) */
  isOpen(): boolean;
  /** every tip this desktop has: its own, then the ones its apps and plugins ship */
  tips(): DeskTip[];
  /** close the dialog (the person signed out) */
  reset(): void;
  dispose(): void;
}

/**
 * The desktop's tips. The dialog (which tips, which page, which page of the browser it came up for) is the running
 * shell's; what is kept is the person's own row on axHub. `who` is whose desktop this is; `policy` is the owner's say
 * for everybody else (a user's desktop only reads it; with none the desktop keeps it in its own rows). `shipped` are
 * the tips of the apps and plugins on this desktop. `tripleTap` says whether the person's triple tap is on. `hub` is
 * the address of axHub, where a password is changed. `now` is for tests.
 */
export function createDeskTips(o: {
  shell: AmberxShell;
  store?: ShellStoreSource;
  who?: TipPerson;
  policy?: Pick<TipsPolicy, 'get'> & Partial<Pick<TipsPolicy, 'set'>>;
  shipped?: () => DeskTip[];
  tripleTap?: () => Promise<boolean>;
  /** whether a dialog or a place of the desktop is open over it, as the shell knows it (the page says the rest) */
  covered?: () => boolean;
  hub?: () => string;
  now?: () => number;
}): DeskTipsRunning {
  const { shell } = o;
  const now = o.now ?? Date.now;
  const who: TipPerson = o.who ?? 'owner';
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';
  const policy = o.policy ?? createTipsPolicy({ store, now });

  const prefs = async (): Promise<DeskTipsPrefs> => {
    let d: unknown = null;
    try { d = await store()?.value(DESK_TIPS_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    return normalizeDeskTips(d);
  };
  const save = async (next: DeskTipsPrefs) => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: the tips cannot be saved');
    const row: Record<string, unknown> = { $axf: next.$axf };
    if (!next.on) row.on = false;
    if (next.seen.length) row.seen = next.seen;
    if (next.shownAt) row.shownAt = next.shownAt;
    if (Object.keys(row).length > 1) await s.set(DESK_TIPS_DOC, row);
    else if ((await s.value(DESK_TIPS_DOC, null)) !== null) await s.delete(DESK_TIPS_DOC);
  };
  /** what was shown is kept where it can be; a desktop with no store still shows its tips */
  const keep = async (next: DeskTipsPrefs) => { try { await save(next); } catch (e) { if (!unavailable(e)) throw e; } };

  const all = (): DeskTip[] => {
    let more: DeskTip[] = [];
    try { more = o.shipped?.() ?? []; } catch { more = []; }
    return [...DESK_TIPS, ...more];
  };
  let device: TipDevice = { ...TIP_DEVICE_DEFAULT };
  const context = async (): Promise<TipContext> => ({
    who, device, commands: new Set(shell.commands().map((c) => c.id)), apps: new Set(shell.apps().map((a) => a.id)),
    settings: { tripleTap: o.tripleTap ? await o.tripleTap().catch(() => false) : false },
  });

  /** the open dialog: the tips of this sitting in their order, the page of them, and the browser page it came up for */
  let open: { order: DeskTip[]; page: number; for: string } | null = null;
  const usersSay = async (): Promise<TipsForUsers> => { try { return await policy.get(); } catch { return 'choice'; } };
  const auto = async (p: DeskTipsPrefs) => p.on && (who === 'owner' || (await usersSay()) !== 'off');
  const screenNow = async (p?: DeskTipsPrefs): Promise<TipsScreen | null> => (open ? tipsScreen(open.order, open.page, device, { on: (p ?? await prefs()).on, for: open.for }) : null);
  const view = async (): Promise<DeskTipsView> => { const p = await prefs(); return { $axf: DESK_TIPS_MODULE, screen: await screenNow(p), on: p.on, auto: await auto(p) }; };
  const answer = async (more: Record<string, unknown> = {}) => ({ ...more, tipsView: await view() });

  /** open the dialog on a page of tips; the ones on it count as seen from now */
  const showPage = async (p: DeskTipsPrefs, order: DeskTip[], page: number, forPage: string, arrived: boolean) => {
    open = { order, page: pickTips(order, page).page, for: forPage };
    const on = pickTips(order, open.page).tips.map((t) => t.id);
    const known = new Set(all().map((t) => t.id));
    const seen = [...new Set([...p.seen, ...on])].filter((id) => known.has(id));
    const next = { ...p, seen, ...(arrived ? { shownAt: new Date(now()).toISOString() } : {}) };
    if (arrived || seen.length !== p.seen.length) await keep(next);
    return next;
  };
  const windowsOpen = async () => { try { return (await shell.workspace()).windows.some((w) => !w.minimized); } catch { return false; } };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:tips-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      // what the page runs once when the desktop opened on it: where it runs, and whether anything covers the desktop
      id: DESK_TIPS_COMMANDS.arrive, label: 'The desktop opened: show the tips if it is time', group: 'Tips', address: at('arrive'),
      phrases: ['the desktop opened', 'i opened the desktop'],
      run: async (args) => {
        if (isObj(args.device) || args.where !== undefined) device = normalizeTipDevice(isObj(args.device) ? args.device : args);
        const p = await prefs();
        const why = open ? 'open' : !(await auto(p)) ? 'off' : args.covered === true || o.covered?.() || await windowsOpen() ? 'covered'
          : p.shownAt && now() - Date.parse(p.shownAt) < TIPS_QUIET_MS && now() >= Date.parse(p.shownAt) ? 'recent' : '';
        if (why) return answer({ tips: { shown: false, why } });
        const order = orderTips(all(), await context(), p.seen);
        if (!order.length) return answer({ tips: { shown: false, why: 'none' } });
        await showPage(p, order, 0, typeof args.page === 'string' ? args.page.slice(0, 64) : '', true);
        return answer({ tips: { shown: true }, focus: tipsButton('close') });
      },
    },
    {
      id: DESK_TIPS_COMMANDS.show, label: 'Show the tips', group: 'Tips', address: at('show'),
      phrases: ['show me the tips', 'show the tips', 'tips', 'open the tips', 'what are the tips', 'give me some tips', 'desktop tips'],
      run: async (args) => {
        if (isObj(args.device)) device = normalizeTipDevice(args.device);
        const p = await prefs();
        const order = orderTips(all(), await context(), p.seen);
        await showPage(p, order, 0, '', false);
        const first = pickTips(order, 0).tips.map((t) => tipText(t, device));
        return answer({ focus: tipsButton('close'), message: first.length ? `The tips are open. ${first.join(' ')}` : TIPS_WORDS.empty });
      },
    },
    {
      id: DESK_TIPS_COMMANDS.more, label: 'Show more tips', group: 'Tips', address: at('more'),
      phrases: ['more tips', 'show more tips', 'next tips', 'the next tips'],
      run: async () => {
        const p = await prefs();
        const order = open?.order ?? orderTips(all(), await context(), p.seen);
        const page = open ? open.page + 1 : 0;
        await showPage(p, order, page, open?.for ?? '', false);
        const said = pickTips(order, open!.page).tips.map((t) => tipText(t, device));
        return answer({ focus: tipsButton(pickTips(order, 0).pages > 1 ? 'more' : 'close'), message: said.length ? said.join(' ') : TIPS_WORDS.empty });
      },
    },
    {
      id: DESK_TIPS_COMMANDS.close, label: 'Close the tips', group: 'Tips', address: at('close'),
      phrases: ['got it', 'close the tips', 'hide the tips', 'thanks for the tips'],
      run: async () => { open = null; return answer(); },
    },
    {
      id: DESK_TIPS_COMMANDS.on, label: 'Show tips when the desktop opens, or not', group: 'Tips', address: at('on'),
      phrases: ['* the tips', 'tips *', '* showing tips', '* show tips', '* tips when the desktop opens'],
      run: async (args) => {
        const was = await prefs();
        const w = cleanPhrase(args.on ?? args.words ?? '');
        const on = typeof args.on === 'boolean' ? args.on : w ? !/\b(?:off|no|stop|dont|don t|do not|disable|without|never|hide)\b/.test(w) : !was.on;
        if (on && who !== 'owner' && (await usersSay()) === 'off') throw new ShellError('invalid', TIPS_WORDS.lockedByOwner);
        await save({ ...was, on });
        if (!on) open = null;
        return answer({ tipsOn: on, said: on ? TIPS_WORDS.onSaid : TIPS_WORDS.offSaid, message: on ? TIPS_WORDS.onSaid : TIPS_WORDS.offSaid, ...(on ? {} : { undo: { command: DESK_TIPS_COMMANDS.on, args: { on: true }, label: 'Undo' } }) });
      },
    },
    {
      // Show me: the dialog closes and the tip's own command runs, or the page opens the menu the tip is about
      id: DESK_TIPS_COMMANDS.do, label: 'Show me what a tip is about', group: 'Tips', address: at('do'),
      phrases: ['show me the * tip', 'show me tip *'],
      run: async (args) => {
        const asked = String(args.tip ?? args.words ?? '').trim();
        const works = orderTips(all(), await context(), []);
        const tip = works.find((t) => t.id === asked) ?? works.find((t) => cleanPhrase(t.id.replace(/[.-]+/g, ' ')) === cleanPhrase(asked));
        if (!tip) throw new ShellError('not_available', `There is no tip called "${asked}" for this desktop.`);
        if (!tip.show) throw new ShellError('invalid', `${tipText(tip, device)} There is nothing more to show for it.`);
        open = null;
        if ('menu' in tip.show) return answer({ tipsMenu: tip.show.menu, message: tipText(tip, device) });
        const r = await shell.run(tip.show.command, { ...(tip.show.args ?? {}) });
        if (!r.ok) throw new ShellError(r.code, r.message);
        const { $axf: _frame, ok: _ok, command: _command, ...data } = r as Record<string, unknown>;
        return { ...data, ...(await answer()) };
      },
    },
    {
      id: DESK_TIPS_COMMANDS.password, label: 'How to change your password', group: 'Tips', address: at('password'),
      phrases: ['how do i change my password', 'change my password', 'change password', 'i want to change my password', 'new password'],
      run: async () => {
        let hub = '';
        try { hub = o.hub?.() ?? ''; } catch { hub = ''; }
        const ok = /^https:\/\/[a-z0-9.-]+(?::\d+)?$/.test(hub);
        return { ...(ok ? { openUrl: hub } : {}), message: `Your password is changed on axHub, under Account: it asks for the one you have now.${ok ? ' axHub is opening.' : ''}` };
      },
    },
    ...(who === 'owner' ? [{
      id: DESK_TIPS_COMMANDS.users, label: 'Tips for users: each chooses, or off for everybody', group: 'Tips', address: at('users'),
      phrases: ['tips for users *', 'turn tips for users *', 'tips for everybody *', 'turn * tips for users', 'let each user choose their tips'],
      run: async (args: Record<string, unknown>) => {
        if (!policy.set) throw new ShellError('not_available', 'Tips for users cannot be changed from this desktop.');
        const w = cleanPhrase(args.users ?? args.words ?? '');
        const was = await usersSay();
        // said as a choice (`users`), as a switch (`on`: each chooses, or off for everybody), in words, or with nothing: the other one
        const to: TipsForUsers = args.users === 'off' || args.users === 'choice' ? args.users : typeof args.on === 'boolean' ? (args.on ? 'choice' : 'off') : w ? (/\b(?:off|no|stop|disable|never)\b/.test(w) ? 'off' : 'choice') : was === 'off' ? 'choice' : 'off';
        await policy.set(to);
        return answer({ tipsForUsers: to, message: to === 'off' ? 'Tips are off for everybody else. Yours follow your own switch.' : 'Each user chooses whether tips come up on their desktop.' });
      },
    } satisfies ShellCommandSpec] : []),
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the desktop's tips could not add their commands: ${extended.message}`);
  const reset = () => { open = null; device = { ...TIP_DEVICE_DEFAULT }; };
  const offs = [shell.on('signed.out', reset)];

  return Object.freeze({
    frame: DESK_TIPS_MODULE, prefs,
    settings: async (): Promise<TipsSettingsState> => ({ on: (await prefs()).on, who, users: await usersSay() }),
    view, isOpen: () => open !== null, tips: all, reset,
    dispose: () => { for (const off of offs) off(); },
  });
}
