/**
 * desktop-leave@1: another way out of the desktop in the AXF Console app (Brett, Dec 26 2026, voice: "I want another
 * way to exit out of the desktop." He weighed a button in the bottom bar, no room there, and a double tap, then:
 * "Triple. Triple tap.").
 *
 *   triple tap   three quick taps on an empty spot of the desktop put the app away, whichever way it was opened: the
 *                floating full screen folds to its small floating button, the ordinary app goes to what was behind
 *                it. Tabs, voice and open windows stay as they were. Only an empty spot counts: never an icon, a
 *                window, the dock, or while something is dragged or held. One or two taps do nothing there; taps
 *                too slow or too far apart start the count again (`createTapCounter`).
 *   Back         the phone's Back does the same once the desktop has nothing left to close: it closes a menu, then a
 *                dialog, then puts away the window on top, then leaves (`backStep`). The app asks the page first
 *                (`LEAVE_BRIDGE.backHook`); a page that does not answer keeps the app's own Back.
 *   the menu     the desktop's hold menu has Leave the desktop (`leaveMenuItem`).
 *   voice        "leave the desktop" (`amberx.desktop.leave`): run from anywhere (voice, REST, MCP), the page in the
 *                app hears it (`view().asked`) and leaves within a moment; a page asks again only while it is new.
 *   the setting  Desktop settings → Desktop → Triple tap leaves the desktop (on by default), each person's own, one row
 *                on axHub (`DESK_LEAVE_DOC`), none while it is on.
 *
 * It goes over the bridge the page and the app already share (`window.axfNativeHost`): the app announces feature
 * `leave` and answers `leave()`; an older app that does not know it gets a plain answer instead of nothing
 * (`leaveSupport`). In a plain browser there is nothing to leave to, so none of it is offered there: the menu item and
 * the setting carry `onlyIn: 'app'` and a port drops them outside the app. This is not the triple tap on the Phone
 * Connect bubble, which mutes the console, and not the tab bar's button, which stays the way out for pages that are
 * not the desktop.
 *
 * Pure parts first, then the running half. No DOM. Kotlin twin deferred (Android on hold, spec/PORTING.md); the
 * Android app's own half is `apps/console-droid` (`LeaveRules`).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import type { SettingsAction, SettingsItem } from './amberx-settings';
import type { SettingsLevel } from './engines/settingsui';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';

export const DESK_LEAVE_MODULE = 'desktop-leave@1';
/** Where it is kept, relative to the shell's own part of the store (one row on axHub, the signed-in person's). */
export const DESK_LEAVE_DOC = 'desk-leave.json';

/** What the page and the app say to each other over `window.axfNativeHost`. */
export const LEAVE_BRIDGE = Object.freeze({
  /** the feature `info()` lists when the app can put the desktop away */
  feature: 'leave',
  /** the bridge call: `leave()` → `{ ok: true, left: 'fold' | 'away' }`, or `{ ok: false, error }` */
  method: 'leave',
  /** what the page answers when the app asks it about Back: `window.axfDesktopBack()` → a `BackStep` */
  backHook: 'axfDesktopBack',
} as const);

/** The taps: how many, how long between two at most, and how far apart (in the port's own pixels, a finger's width by default). */
export const TRIPLE_TAP = Object.freeze({ taps: 3, gapMs: 450, slop: 48 });

/** The commands it adds to the shell (registered as `amberx.<id>`). */
export const DESK_LEAVE_COMMANDS = Object.freeze({ leave: 'desktop.leave', tripleTap: 'desktop.tripletap' } as const);

/** How long a leave asked from somewhere else is still news for a page in the app (it was asked while the app was away: too late). */
export const LEAVE_FRESH_MS = 10_000;

export interface DeskLeavePrefs { $axf: 'desk-leave@1'; tripleTap: boolean }
export const DESK_LEAVE_DEFAULTS: Readonly<DeskLeavePrefs> = Object.freeze({ $axf: 'desk-leave@1', tripleTap: true });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Any saved value as desk-leave@1: what is unknown is its default. Pure. */
export function normalizeDeskLeave(raw: unknown): DeskLeavePrefs {
  const r = isObj(raw) ? raw : {};
  return { $axf: 'desk-leave@1', tripleTap: r.tripleTap !== false };
}

/* ================================================================== the taps */

/** One tap as a port sees it: where, when, and whether it landed on an empty spot of the desktop with nothing dragged or held. */
export interface DeskTap { x: number; y: number; at: number; empty: boolean }
export interface TapCounter {
  /** count a tap: true on the third quick one in a row (the count then starts again) */
  tap(t: DeskTap): boolean;
  /** forget the taps so far (something was dragged or held, a menu opened) */
  reset(): void;
  /** how many quick taps in a row so far */
  count(): number;
}

/**
 * The triple tap: three taps on empty desktop, each within `gapMs` of the one before and within `slop` of the first.
 * A tap anywhere else, a slow one or one too far away starts the count again (a slow or far one counts as the first
 * of a new run). Pure: time comes in with each tap.
 */
export function createTapCounter(o: Partial<typeof TRIPLE_TAP> = {}): TapCounter {
  const taps = Math.max(2, Math.round(o.taps ?? TRIPLE_TAP.taps));
  const gap = Math.max(1, o.gapMs ?? TRIPLE_TAP.gapMs);
  const slop = Math.max(0, o.slop ?? TRIPLE_TAP.slop);
  let run: DeskTap[] = [];
  return {
    tap(t) {
      if (!t.empty || !Number.isFinite(t.at)) { run = []; return false; }
      const last = run[run.length - 1];
      const first = run[0];
      if (!last || t.at - last.at > gap || t.at < last.at || Math.hypot(t.x - first!.x, t.y - first!.y) > slop) run = [];
      run.push(t);
      if (run.length < taps) return false;
      run = [];
      return true;
    },
    reset() { run = []; },
    count: () => run.length,
  };
}

/* ================================================================== Back */

/** What the desktop does with the phone's Back: closes a menu, a dialog, puts the window on top away, or leaves. */
export type BackStep = 'menu' | 'dialog' | 'window' | 'leave';
/** What is open on the desktop when Back is pressed. */
export interface BackState { menu: boolean; dialog: boolean; windows: number }

/** The first thing Back closes: the menu, then a dialog, then the window on top; with nothing left, it leaves. Pure. */
export function backStep(s: BackState): BackStep {
  if (s.menu) return 'menu';
  if (s.dialog) return 'dialog';
  if (s.windows > 0) return 'window';
  return 'leave';
}

/* ================================================================== the bridge, from the page's side */

/** Whether the page can put the desktop away, and if not, why (in plain words). */
export type LeaveSupport = { can: true } | { can: false; where: 'browser' | 'old-app'; why: string };
export const LEAVE_WORDS = Object.freeze({
  browser: 'This is a browser: there is nothing to leave the desktop to. In the AXF Console app a triple tap or Back puts it away.',
  oldApp: 'This AXF Console app is too old to put the desktop away. Install the newest one from the Apps page on axHub, then try again.',
  failed: 'The AXF Console app did not put the desktop away',
} as const);

/**
 * From what the page sees of the bridge: whether it is in the app at all (`host`: `window.axfNativeHost` is there) and
 * what `info()` answered (its `features`). An app without feature `leave` or the call is an older one. Pure.
 */
export function leaveSupport(host: { present: boolean; hasCall: boolean; info: unknown }): LeaveSupport {
  if (!host.present) return { can: false, where: 'browser', why: LEAVE_WORDS.browser };
  const info = isObj(host.info) ? host.info : {};
  const features = Array.isArray(info.features) ? info.features : [];
  if (!host.hasCall || !features.includes(LEAVE_BRIDGE.feature)) return { can: false, where: 'old-app', why: LEAVE_WORDS.oldApp };
  return { can: true };
}

/** What the app answered to `leave()`, read plainly: how it left, or why it did not. Pure. */
export function leaveAnswer(raw: unknown): { ok: true; left: 'fold' | 'away' } | { ok: false; why: string } {
  let r: unknown = raw;
  if (typeof raw === 'string') { try { r = JSON.parse(raw); } catch { r = null; } }
  if (!isObj(r)) return { ok: false, why: `${LEAVE_WORDS.failed}: it gave no answer.` };
  if (r.ok === true && (r.left === 'fold' || r.left === 'away')) return { ok: true, left: r.left };
  const err = typeof r.error === 'string' && r.error ? r.error : 'it said no more';
  return { ok: false, why: `${LEAVE_WORDS.failed}: ${err}.` };
}

/** Whether a leave asked from somewhere else (`asked` in the view) is one this page has not acted on and is still news. Pure. */
export function leaveIsNews(asked: { n: number; agoMs: number } | null | undefined, seen: number): boolean {
  return !!asked && asked.n > seen && asked.agoMs >= 0 && asked.agoMs <= LEAVE_FRESH_MS;
}

/* ================================================================== the menu item and the setting */

/** An item of the desktop's menu offered only inside the app (a port drops it in a plain browser). */
export interface LeaveMenuItem { id: 'leave'; label: string; hint: string; command: string; args: Record<string, never>; onlyIn: 'app' }

/** Leave the desktop, as the hold menu has it. Pure. */
export function leaveMenuItem(): LeaveMenuItem {
  return { id: 'leave', label: 'Leave the desktop', hint: 'Puts the app away: the floating full screen folds to its button, the app goes to what was behind it', command: `amberx.${DESK_LEAVE_COMMANDS.leave}`, args: {}, onlyIn: 'app' };
}

/** Where the setting and its button are addressed, and the fields every setting of Desktop settings shares. */
export interface LeaveAt {
  setting(key: string): string;
  button(id: string): string;
  base(key: string, level: SettingsLevel, section: 'desktop'): Pick<SettingsItem, 'key' | 'level' | 'shown' | 'address' | 'part'> & Record<string, unknown>;
}

/** Desktop settings → Desktop → Triple tap leaves the desktop: a switch, on by default, offered only inside the app. Pure. */
export function leaveSettings(p: DeskLeavePrefs, at: LeaveAt): SettingsItem[] {
  const flip = (on: boolean): SettingsAction => ({ id: 'desktop-tripletap', label: on ? 'Let a triple tap leave the desktop' : 'Stop a triple tap leaving the desktop', command: `amberx.${DESK_LEAVE_COMMANDS.tripleTap}`, args: { on }, address: at.setting('desktop.tripletap') });
  return [{
    ...at.base('desktop.tripletap', 'basic', 'desktop'), kind: 'switch', label: 'Triple tap leaves the desktop', value: p.tripleTap, changed: !p.tripleTap, default: 'On', onlyIn: 'app',
    hint: p.tripleTap
      ? 'On: three quick taps on an empty spot put the app away. Back and Leave the desktop in the hold menu work either way.'
      : 'Off: taps on the desktop do nothing. Back and Leave the desktop in the hold menu still put the app away.',
    flip: flip(!p.tripleTap), ...(!p.tripleTap ? { reset: { ...flip(true), id: 'reset-desktop-tripletap', label: 'Reset', hint: 'A triple tap leaves the desktop again', address: at.button('reset-desktop-tripletap') } } : {}),
  } as unknown as SettingsItem];
}

/* ================================================================== the running half */

export interface DeskLeaveView {
  $axf: typeof DESK_LEAVE_MODULE;
  /** whether a triple tap on empty desktop leaves it */
  tripleTap: boolean;
  /** the last leave asked by a command (voice, REST, MCP, the menu): how many so far, and how long ago the last one was */
  asked: { n: number; agoMs: number };
  /** how quick and how close the taps must be, and how long a leave asked elsewhere is still news (a port counts with these) */
  tap: typeof TRIPLE_TAP; freshMs: number;
  /** what a port says where the desktop cannot be left: a plain browser, an older app, a refusal */
  words: typeof LEAVE_WORDS;
  /** the bridge's names (the feature, the call, the page's answer to Back) */
  bridge: typeof LEAVE_BRIDGE;
}
export interface DeskLeaveRunning {
  readonly frame: typeof DESK_LEAVE_MODULE;
  prefs(): Promise<DeskLeavePrefs>;
  view(): Promise<DeskLeaveView>;
  dispose(): void;
}

/**
 * The desktop's leave commands. The setting is kept in the shell's part of the store (the signed-in person's own row
 * on axHub); a leave asked is only a count in memory (a moment's news for the page, never data). `now` is for tests.
 */
export function createDeskLeave(o: { shell: AmberxShell; store?: ShellStoreSource; now?: () => number }): DeskLeaveRunning {
  const { shell } = o;
  const now = o.now ?? Date.now;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  const prefs = async (): Promise<DeskLeavePrefs> => {
    let d: unknown = null;
    try { d = await store()?.value(DESK_LEAVE_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    return normalizeDeskLeave(d);
  };
  const save = async (next: DeskLeavePrefs) => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: the triple tap setting cannot be saved');
    if (!next.tripleTap) await s.set(DESK_LEAVE_DOC, { $axf: next.$axf, tripleTap: false });
    else if ((await s.value(DESK_LEAVE_DOC, null)) !== null) await s.delete(DESK_LEAVE_DOC);
  };

  let asked = 0;
  let askedAt = 0;
  const view = async (): Promise<DeskLeaveView> => ({ $axf: DESK_LEAVE_MODULE, tripleTap: (await prefs()).tripleTap, asked: { n: asked, agoMs: asked ? Math.max(0, now() - askedAt) : 0 }, tap: TRIPLE_TAP, freshMs: LEAVE_FRESH_MS, words: LEAVE_WORDS, bridge: LEAVE_BRIDGE });

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: DESK_LEAVE_COMMANDS.leave, label: 'Leave the desktop (put the AXF Console app away)', group: 'Desktop', address: at('leave'),
      phrases: ['leave the desktop', 'exit the desktop', 'get out of the desktop', 'put the desktop away', 'leave desktop', 'exit desktop'],
      run: async () => {
        asked += 1;
        askedAt = now();
        return { leave: { n: asked }, leaveView: await view(), message: 'Leaving the desktop: in the AXF Console app it is put away now. In a browser there is nothing to leave to.' };
      },
    },
    {
      id: DESK_LEAVE_COMMANDS.tripleTap, label: 'Let a triple tap on the desktop leave it, or not', group: 'Desktop', address: at('tripletap'),
      phrases: ['* triple tap', '* the triple tap', 'triple tap *', '* triple tap to leave', '* the triple tap to leave the desktop'],
      run: async (args) => {
        const was = await prefs();
        const w = cleanPhrase(args.on ?? args.words ?? '');
        const on = typeof args.on === 'boolean' ? args.on : w ? !/\b(?:off|no|stop|dont|do not|disable|without|never)\b/.test(w) : !was.tripleTap;
        await save({ ...was, tripleTap: on });
        return { tripleTap: on, leaveView: await view(), message: on ? 'Three quick taps on an empty spot of the desktop leave it.' : 'A triple tap on the desktop does nothing now. Back and Leave the desktop in its hold menu still leave it.' };
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `leaving the desktop could not add its commands: ${extended.message}`);
  const offs = [shell.on('signed.out', () => { asked = 0; askedAt = 0; })];

  return Object.freeze({ frame: DESK_LEAVE_MODULE, prefs, view, dispose: () => { for (const off of offs) off(); } });
}
