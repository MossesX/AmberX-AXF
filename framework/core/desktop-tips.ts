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
 *   the card     a small widget on the desktop, never a dialog (Brett, Dec 27 2026, voice: "They're supposed to just
 *                come up over the desktop, bro. They're not supposed to take up the whole" screen; "the tips should
 *                be a widget, dude."). It is a desktop widget (desktop-widget@1, `TIPS_WIDGET`) the desktop draws like
 *                any other: over the wallpaper, under every window, blocking and dimming nothing, taking no keyboard
 *                focus. One tip at a time (`tipsCard`): the important ones first, then the ones the person has not
 *                seen, then the rest. On it: the tip's icon and words, Show me where it has one, the next and the one
 *                before (two presses, or a swipe), an X, and in its menu Don't show tips. Dragged, it stays where it
 *                was put (the widgets' own places, each person's, one for a narrow screen and one for a wide one).
 *   when         the page says the desktop opened (`amberx.tips.arrive`, with where it runs). The card comes up
 *                unless tips are off, something covers the desktop or a window is open (an approval, a dialog, work),
 *                or it already came up within the hour (`TIPS_QUIET_MS`). Asked for (the hold menu's Tips, "show me
 *                the tips") it always comes. The X puts it away until the desktop opens again under those rules.
 *   two switches each person's own, Show tips when the desktop opens (Desktop settings → Desktop, on by default), and
 *                the owner's, Tips for users (Administrator level of his own Desktop settings): each user chooses, or
 *                off for everybody else. Off there greys a user's own switch out and says why; tips asked for still open.
 *   shipped      the desktop's own (`DESK_TIPS`), and the ones an app or plugin lists in its manifest (`tips`,
 *                `shippedTips`): theirs show only while it is installed on this desktop.
 *   the check    `tipFindings`: a tip without plain words, with an icon the pack lacks, that names a command nobody
 *                has, or a spoken example nothing answers to, fails a build.
 *
 * What is kept is kept on axHub only: the person's own row (`DESK_TIPS_DOC`: the switch while off, the tips seen,
 * when the card last came up) and the owner's one row for everybody else (`DESK_TIPS_USERS_DOC`, only while off).
 *
 * Pure parts first, then the running half. No DOM. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import type { SettingsAction, SettingsItem } from './amberx-settings';
import type { SettingsLevel } from './engines/settingsui';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import { normalizeWidget, type DesktopWidget, type WidgetContent } from './engines/desktop-widget-rules.mjs';
import { type DeskTip, type TipMenu, type TipPerson, type TipSetting, type TipWhere } from './tips-list';

// what a tip is and its check, named one by one (a star re-export does not link under every loader the tests run in)
export { TIPS_LIST_FRAME, TIP_FOR, TIP_ICONS, TIP_ID_RE, TIP_MENUS, TIP_SETTINGS, TIP_WHERE, manifestTipProblems, shippedTips, tipFindings } from './tips-list';
export type { DeskTip, TipFinding, TipFor, TipMenu, TipNeeds, TipPerson, TipSetting, TipShow, TipWhere } from './tips-list';

export const DESK_TIPS_MODULE = 'desktop-tips@1';
/** The card, as the shell says it (what the widget shows is made from it). */
export const DESK_TIPS_FRAME = 'desk-tips-card@1';
/** The widget the card is (desktop-widget@1), and the mapped asset every desktop widget is drawn from (the skins' asset map). */
export const DESK_TIPS_WIDGET_ID = 'tips';
export const DESK_TIPS_ASSET = 'desktop-widget:amberx.widget';
/** console-control@1 addresses: the card (the widget's own address) and a button of it. */
export const DESK_TIPS_ADDRESS = `${DESKTOP_ADDRESS}/panel:widget-${DESK_TIPS_WIDGET_ID}`;
export const tipsButton = (id: string) => `${DESK_TIPS_ADDRESS}/button:${id}`;
/** Where a person's own tips are kept, and the owner's say for everybody else (the shell's part of the store on axHub). */
export const DESK_TIPS_DOC = 'desk-tips.json';
export const DESK_TIPS_USERS_DOC = 'desk-tips-users.json';

/** How long after the card came up a newly opened desktop does not bring it back. */
export const TIPS_QUIET_MS = 60 * 60_000;
/** How long the owner's say for everybody else is remembered before it is read again. */
export const TIPS_POLICY_FRESH_MS = 10_000;

/** The commands it adds to the shell (registered as `amberx.<id>`). `users` is in the owner's shell only. */
export const DESK_TIPS_COMMANDS = Object.freeze({
  arrive: 'tips.arrive', show: 'tips.show', more: 'tips.more', previous: 'tips.previous', widget: 'tips.widget', close: 'tips.close', on: 'tips.on', do: 'tips.do', password: 'tips.password', users: 'tips.users',
} as const);
const command = (id: string) => `amberx.${id}`;

/**
 * The card as a desktop widget (desktop-widget@1), the desktop's own: an asset@1 document of the type, read like any
 * other. It names no look and no code: what it shows is what `amberx.tips.widget` answers. Tall first (a narrow card
 * two cells wide, on a phone held upright and on a computer), wide where a tall one has no room (a phone on its side).
 */
export const TIPS_WIDGET_ASSET = Object.freeze({
  $axf: 'asset@1', type: 'desktop-widget', id: DESK_TIPS_WIDGET_ID, name: 'Tips', version: '1.0.0',
  description: 'The tips, one at a time, as a small card on the desktop.',
  data: Object.freeze({ icon: 'star', sizes: Object.freeze(['tall', 'wide']), read: Object.freeze({ command: command(DESK_TIPS_COMMANDS.widget) }), starts: 'on' }),
} as const);
export const TIPS_WIDGET: DesktopWidget = Object.freeze(normalizeWidget(TIPS_WIDGET_ASSET.data, TIPS_WIDGET_ASSET)!);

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

/** The tip the card is on: one at a time. `at` past either end goes round to the other. Pure. */
export function pickTip(ordered: readonly DeskTip[], at: number): { tip: DeskTip | null; at: number; total: number } {
  const total = ordered.length;
  if (!total) return { tip: null, at: 0, total };
  const i = ((Math.round(Number(at) || 0) % total) + total) % total;
  return { tip: ordered[i]!, at: i, total };
}

/**
 * The tip a card starts on: the first in the order the person has not seen; when they have seen them all, the one
 * they saw longest ago (`seen` is kept in the order they were last shown), so the same tip is not the first every
 * time. Pure.
 */
export function firstTip(ordered: readonly DeskTip[], seen: readonly string[]): number {
  const fresh = ordered.findIndex((t) => !seen.includes(t.id));
  if (fresh >= 0 || !ordered.length) return Math.max(0, fresh);
  let at = 0;
  ordered.forEach((t, i) => { if (seen.indexOf(t.id) < seen.indexOf(ordered[at]!.id)) at = i; });
  return at;
}

/* ================================================================== what is kept */

export interface DeskTipsPrefs { $axf: 'desk-tips@1'; on: boolean; seen: string[]; shownAt: string }
export const DESK_TIPS_DEFAULTS: Readonly<DeskTipsPrefs> = Object.freeze({ $axf: 'desk-tips@1', on: true, seen: [] as string[], shownAt: '' });

/** Any saved value as desk-tips@1: what is unknown is its default (`seen`: the tips shown, the one shown last at the end). Pure. */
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

/* ================================================================== the card, the menu item, the settings */

export interface TipRow {
  id: string; text: string; icon: string;
  /** Show me: the button that does it or opens the menu the tip is about */
  show?: SettingsAction & { menu?: TipMenu };
}
export interface TipsCard {
  $axf: typeof DESK_TIPS_FRAME;
  asset: typeof DESK_TIPS_ASSET;
  /** the widget it is, and where it is addressed */
  widget: typeof DESK_TIPS_WIDGET_ID;
  address: string;
  label: string;
  /** the tip it is on; none when no tip works here (`empty` is said in its place) */
  tip: TipRow | null;
  /** which of how many it is: 2 of 9, and the same in words */
  at: number; of: number; count: string;
  empty?: string;
  /** the X (also "close the tips"): away until the desktop opens again, or it is asked for */
  close: SettingsAction;
  /** the next and the one before; left out when there is one tip or none */
  next?: SettingsAction; previous?: SettingsAction;
  /** in its menu: Don't show tips (the person's own switch, off), or the way back on while it is off */
  off?: SettingsAction; on?: SettingsAction;
}

export const TIPS_WORDS = Object.freeze({
  label: 'Tips',
  empty: 'There is no tip for this device right now.',
  offSaid: 'Tips will not come up when the desktop opens. They are still in the desktop\'s menu, under Tips, and Desktop settings turns them back on.',
  onSaid: 'Tips come up when the desktop opens, at most once an hour.',
  lockedByOwner: 'Tips are turned off for everybody. You can still open them from the desktop\'s menu, under Tips.',
} as const);

/** The card on one tip. Pure. */
export function tipsCard(ordered: readonly DeskTip[], at: number, device: TipDevice, o: { on: boolean } = { on: true }): TipsCard {
  const p = pickTip(ordered, at);
  const t = p.tip;
  const flip = (on: boolean): SettingsAction => ({
    id: on ? 'on' : 'off', label: on ? 'Show tips when the desktop opens' : 'Don\'t show tips',
    hint: on ? 'Tips come up when the desktop opens again, at most once an hour' : 'Tips stop coming up when the desktop opens. They stay in the desktop\'s menu',
    command: command(DESK_TIPS_COMMANDS.on), args: { on }, address: tipsButton(on ? 'on' : 'off'),
  });
  return {
    $axf: DESK_TIPS_FRAME, asset: DESK_TIPS_ASSET, widget: DESK_TIPS_WIDGET_ID, address: DESK_TIPS_ADDRESS, label: TIPS_WORDS.label,
    tip: t ? {
      id: t.id, text: tipText(t, device), icon: t.icon,
      ...(t.show ? { show: {
        id: 'show-me', label: t.show.label ?? 'Show me', hint: 'menu' in t.show ? `Opens the ${t.show.menu === 'dock' ? 'bottom bar\'s' : 'desktop\'s'} menu` : 'Shows what the tip is about',
        command: command(DESK_TIPS_COMMANDS.do), args: { tip: t.id }, address: tipsButton('show-me'), ...('menu' in t.show ? { menu: t.show.menu } : {}),
      } } : {}),
    } : null,
    at: t ? p.at + 1 : 0, of: p.total, count: t ? `${p.at + 1} of ${p.total}` : '', ...(t ? {} : { empty: TIPS_WORDS.empty }),
    close: { id: 'close', label: 'Close the tips', hint: 'Puts the tips away until the desktop opens again', command: command(DESK_TIPS_COMMANDS.close), args: {}, address: tipsButton('close') },
    ...(p.total > 1 ? {
      next: { id: 'next', label: 'Next tip', command: command(DESK_TIPS_COMMANDS.more), args: {}, address: tipsButton('next') },
      previous: { id: 'previous', label: 'The tip before', command: command(DESK_TIPS_COMMANDS.previous), args: {}, address: tipsButton('previous') },
    } : {}),
    ...(o.on ? { off: flip(false) } : { on: flip(true) }),
  };
}

/**
 * What the widget shows for a card (what `amberx.tips.widget` answers): the tip's icon and words, Show me, its pages,
 * its X and its menu's own line; a small card that hugs what it shows. No card: it is away, and nothing is drawn. Pure.
 */
export function tipsWidgetContent(card: TipsCard | null): Record<string, unknown> {
  if (!card) return { away: true };
  const press = (a: SettingsAction) => ({ command: a.command, args: a.args ?? {} });
  const own = card.off ?? card.on;
  return {
    snug: true, text: card.tip?.text ?? card.empty ?? TIPS_WORDS.empty, icon: card.tip?.icon ?? 'search',
    ...(card.tip?.show ? { buttons: [{ id: 'show-me', label: card.tip.show.label, ...press(card.tip.show) }] } : {}),
    ...(card.next && card.previous ? { pages: { at: card.at, of: card.of, next: press(card.next), previous: press(card.previous) } } : {}),
    close: { ...press(card.close), label: card.close.label },
    ...(own ? { menu: [{ id: own.id, label: own.label, ...(own.hint ? { hint: own.hint } : {}), ...press(own) }] } : {}),
  } satisfies WidgetContent | Record<string, unknown>;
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
    hint: locked ? TIPS_WORDS.lockedByOwner : s.on ? 'On: a small card of tips comes up on the desktop when it opens, at most once an hour. It covers nothing you cannot reach.' : 'Off: tips do not come up by themselves. They are still in the desktop\'s menu, under Tips.',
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
  /** the card while it is on the desktop, else null */
  card: TipsCard | null;
  /** the person's own switch, and whether tips come up by themselves for them (off too while the owner has them off for everybody) */
  on: boolean; auto: boolean;
}
export interface DeskTipsRunning {
  readonly frame: typeof DESK_TIPS_MODULE;
  prefs(): Promise<DeskTipsPrefs>;
  /** what Desktop settings is made from */
  settings(): Promise<TipsSettingsState>;
  view(): Promise<DeskTipsView>;
  /** whether the card is on the desktop (nothing is read for it) */
  isOpen(): boolean;
  /** the tip the card is on ('' = it is away, or it has no tip): a page knows by it that the card changed somewhere else */
  showing(): string;
  /** the card as a desktop widget (desktop-widget@1): the desktop draws it with its other widgets */
  readonly widget: DesktopWidget;
  /** every tip this desktop has: its own, then the ones its apps and plugins ship */
  tips(): DeskTip[];
  /** put the card away (the person signed out) */
  reset(): void;
  dispose(): void;
}

/**
 * The desktop's tips. The card (which tips, which one it is on) is the running shell's; what is kept is the person's
 * own row on axHub. `changed` is told whenever what the card shows changed (the desktop reads its widget again). `who` is whose desktop this is; `policy` is the owner's say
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
  changed?: () => void;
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

  /** the card while it is on the desktop: the tips of this sitting in their order, and the one it is on */
  let open: { order: DeskTip[]; at: number } | null = null;
  const told = () => { try { o.changed?.(); } catch { /* the listener's own trouble */ } };
  const away = () => { if (open) { open = null; told(); } };
  const usersSay = async (): Promise<TipsForUsers> => { try { return await policy.get(); } catch { return 'choice'; } };
  const auto = async (p: DeskTipsPrefs) => p.on && (who === 'owner' || (await usersSay()) !== 'off');
  const cardNow = async (p?: DeskTipsPrefs): Promise<TipsCard | null> => (open ? tipsCard(open.order, open.at, device, { on: (p ?? await prefs()).on }) : null);
  const view = async (): Promise<DeskTipsView> => { const p = await prefs(); return { $axf: DESK_TIPS_MODULE, card: await cardNow(p), on: p.on, auto: await auto(p) }; };
  const answer = async (more: Record<string, unknown> = {}) => ({ ...more, tipsView: await view() });

  /** put the card on a tip; that tip counts as seen from now */
  const showAt = async (p: DeskTipsPrefs, order: DeskTip[], at: number, arrived: boolean) => {
    const pick = pickTip(order, at);
    open = { order, at: pick.at };
    told();
    const known = new Set(all().map((t) => t.id));
    // (the one shown last is last: `firstTip` starts the next card on what was seen longest ago)
    const seen = [...p.seen.filter((id) => id !== pick.tip?.id), ...(pick.tip ? [pick.tip.id] : [])].filter((id) => known.has(id));
    const next = { ...p, seen, ...(arrived ? { shownAt: new Date(now()).toISOString() } : {}) };
    if (arrived || seen.join() !== p.seen.join()) await keep(next);
    return pick;
  };
  /** go to the next tip or the one before; with the card away it comes back on the first */
  const step = async (by: number) => {
    const p = await prefs();
    const order = open?.order ?? orderTips(all(), await context(), p.seen);
    const pick = await showAt(p, order, open ? open.at + by : firstTip(order, p.seen), false);
    return answer({ message: pick.tip ? tipText(pick.tip, device) : TIPS_WORDS.empty });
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
        // (it takes no keyboard focus: the card comes up beside what the person is doing)
        await showAt(p, order, firstTip(order, p.seen), true);
        return answer({ tips: { shown: true } });
      },
    },
    {
      id: DESK_TIPS_COMMANDS.show, label: 'Show the tips', group: 'Tips', address: at('show'),
      phrases: ['show me the tips', 'show the tips', 'tips', 'open the tips', 'what are the tips', 'give me some tips', 'desktop tips'],
      run: async (args) => {
        if (isObj(args.device)) device = normalizeTipDevice(args.device);
        const p = await prefs();
        const order = orderTips(all(), await context(), p.seen);
        const pick = await showAt(p, order, firstTip(order, p.seen), false);
        return answer({ message: pick.tip ? `The tips are on the desktop. ${tipText(pick.tip, device)}` : TIPS_WORDS.empty });
      },
    },
    {
      id: DESK_TIPS_COMMANDS.more, label: 'Show the next tip', group: 'Tips', address: at('more'),
      phrases: ['next tip', 'the next tip', 'more tips', 'show more tips', 'next tips', 'the next tips', 'another tip'],
      run: async () => step(1),
    },
    {
      id: DESK_TIPS_COMMANDS.previous, label: 'Show the tip before', group: 'Tips', address: at('previous'),
      phrases: ['previous tip', 'the previous tip', 'the tip before', 'go back a tip', 'last tip'],
      run: async () => step(-1),
    },
    {
      id: DESK_TIPS_COMMANDS.close, label: 'Close the tips', group: 'Tips', address: at('close'),
      phrases: ['close the tips', 'got it', 'hide the tips', 'put the tips away', 'thanks for the tips'],
      run: async () => { away(); return answer(); },
    },
    {
      // what the card shows now, as a desktop widget's read (desktop-widget@1): away while it is not on the desktop
      id: DESK_TIPS_COMMANDS.widget, label: 'Say what the tips card shows', group: 'Tips', address: at('widget'), effect: 'read',
      run: async () => ({ widget: tipsWidgetContent(await cardNow()) }),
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
        if (!on) away(); else told();
        return answer({ tipsOn: on, said: on ? TIPS_WORDS.onSaid : TIPS_WORDS.offSaid, message: on ? TIPS_WORDS.onSaid : TIPS_WORDS.offSaid, ...(on ? {} : { undo: { command: DESK_TIPS_COMMANDS.on, args: { on: true }, label: 'Undo' } }) });
      },
    },
    {
      // Show me: the tip's own command runs, or the page opens the menu the tip is about; the card stays where it is
      id: DESK_TIPS_COMMANDS.do, label: 'Show me what a tip is about', group: 'Tips', address: at('do'),
      phrases: ['show me the * tip', 'show me tip *'],
      run: async (args) => {
        const asked = String(args.tip ?? args.words ?? '').trim();
        const works = orderTips(all(), await context(), []);
        const tip = works.find((t) => t.id === asked) ?? works.find((t) => cleanPhrase(t.id.replace(/[.-]+/g, ' ')) === cleanPhrase(asked));
        if (!tip) throw new ShellError('not_available', `There is no tip called "${asked}" for this desktop.`);
        if (!tip.show) throw new ShellError('invalid', `${tipText(tip, device)} There is nothing more to show for it.`);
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
  const reset = () => { away(); device = { ...TIP_DEVICE_DEFAULT }; };
  const offs = [shell.on('signed.out', reset)];

  return Object.freeze({
    frame: DESK_TIPS_MODULE, prefs,
    settings: async (): Promise<TipsSettingsState> => ({ on: (await prefs()).on, who, users: await usersSay() }),
    view, isOpen: () => open !== null, showing: () => (open ? pickTip(open.order, open.at).tip?.id ?? '' : ''), widget: TIPS_WIDGET, tips: all, reset,
    dispose: () => { for (const off of offs) off(); },
  });
}
