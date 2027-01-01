/**
 * polish-prefs@1: one person's polish preferences, kept on axHub (build p-61bbc6a4, Polish library, Dec 31 2026).
 *
 * Brett (plan): "Polish, with a slider from calm to loud on top of what the skin says, a switch for motion, for glow
 * and for sounds [...]. Per person, kept on axHub, by voice too." Sounds: "The volume, each kind on or off, and one
 * switch for all", "quiet at night if he sets hours", "On a phone that can, a light buzz goes with a few of them, with
 * its own switch."
 *
 * This file is data only: no screen, no sound, no DOM. The settings screen, the voice commands and the sounds are
 * later steps and read everything they need from here.
 *
 * THE SHAPE (`PolishPrefs`, every field always there after `normalizePolishPrefs`)
 *
 *   $axf      'polish-prefs@1'
 *   level     the slider from calm to loud, on top of what the skin says: POLISH_LEVEL.min (-1, calmest) ..
 *             POLISH_LEVEL.max (1, loudest); 0, the middle, is the default and changes nothing of the skin's own.
 *   motion    boolean, motion on / off (a device asking for less motion still gets less, whatever this says)
 *   glow      boolean, glow on / off
 *   sounds    boolean, the one switch for all sounds
 *   volume    0 .. 1 (default 0.5)
 *   kinds     { 'window-open', 'window-close', 'switch', 'done', 'failed', 'notice', 'removed': boolean } (POLISH_SOUND_KINDS)
 *   quiet     { on: boolean, from: 'HH:MM', to: 'HH:MM' }  quiet hours; off by default; the times are kept while off.
 *             from > to runs over midnight (22:00 .. 07:00 is the default).
 *   buzz      boolean, the light buzz on a phone that can, its own switch
 *   at        when it was last saved (ms since 1970), 0 for never; used to tell which device saved last
 *
 * THE API
 *
 *   The one shared set, for the page the person is on:
 *     startPolishPrefs({ store, person })  hand it the person's store; it loads at once (see below). Call again
 *                                          when someone else signs in; `store: null` = nothing saved (still works).
 *     getPrefs()                           the current preferences (the defaults until the load finishes)
 *     setPrefs(patch)                      change some of them: `{ glow: false }`, `{ kinds: { done: false } }`,
 *                                          `{ quiet: { on: true } }`. Bad values in a patch are ignored. Returns the
 *                                          new preferences at once; the save to axHub runs behind it.
 *     onPrefsChange(handler)               handler(prefs, why) on every change: why = 'set' | 'loaded' | 'remote'
 *                                          | 'reset'; returns the function that stops it.
 *     refreshPrefs()                       read axHub again now (the page calls it on focus; it is also done when
 *                                          the device comes back online, and every `pollMs` if given)
 *     resetPrefs()                         everything back to the defaults, saved
 *   Several sets (a host serving several people, tests): `createPolishPrefs(options)` answers an object with the same
 *   functions (get, set, onChange, refresh, reset, flush, ready, pending, stop).
 *
 *   Helpers the sounds and motion steps use, pure:
 *     polishLevel(prefs)                   the level, 0 when motion and glow are both off (all off = calm)
 *     isQuietNow(prefs, date?)             inside quiet hours now
 *     soundAllowed(prefs, kind, date?)     the one switch, that kind, volume above 0, not quiet hours
 *     buzzAllowed(prefs, kind, date?)      a sound that may play, and the buzz switch on
 *     normalizePolishPrefs(raw)            anything -> a full, valid set (unknown or broken values -> defaults)
 *
 * WHERE IT IS KEPT
 *
 *   The same way the desktop keeps a person's dock (dock-prefs@1, `framework/core/amberx-desktop.ts`): one row,
 *   `POLISH_PREFS_DOC`, in the shell's own part of the store on axHub (`SHELL_STORE_OWNER`, the signed-in person's
 *   view: the database reads who is asking for every statement). The store is a `ShellStore` (`value` / `set`). This
 *   file keeps nothing itself: no file, no browser storage, only the copy in memory.
 *
 *   Loads at start; works from the defaults before the load finishes. A failed save (offline) keeps the change in
 *   memory and tries again (on `online`, on the next change, on refresh, every `retryMs`). When it is saved, what is on
 *   axHub is read first and only the keys changed here go on top of it (last save wins, per key), so a change made on
 *   another device meanwhile is kept. A change on another device reaches this one on the next refresh.
 *
 * Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import type { ShellStore } from '../../core/amberx-shell';

export const POLISH_PREFS_FRAME = 'polish-prefs@1';
/** The row in the shell's own part of the store (the person's), next to dock-prefs.json. */
export const POLISH_PREFS_DOC = 'polish-prefs.json';

export const POLISH_SOUND_KINDS = Object.freeze(['window-open', 'window-close', 'switch', 'done', 'failed', 'notice', 'removed'] as const);
export type PolishSoundKind = (typeof POLISH_SOUND_KINDS)[number];

/** The slider: calm (-1) .. loud (1); 0 is the middle and changes nothing of what the skin says. */
export const POLISH_LEVEL = Object.freeze({ min: -1, max: 1, step: 0.25, default: 0 });
export const POLISH_VOLUME = Object.freeze({ min: 0, max: 1, step: 0.05, default: 0.5 });

export interface PolishQuiet { on: boolean; from: string; to: string }
export interface PolishPrefs {
  $axf: typeof POLISH_PREFS_FRAME;
  level: number;
  motion: boolean;
  glow: boolean;
  sounds: boolean;
  volume: number;
  kinds: Record<PolishSoundKind, boolean>;
  quiet: PolishQuiet;
  buzz: boolean;
  at: number;
}
export interface PolishPrefsPatch {
  level?: number;
  motion?: boolean;
  glow?: boolean;
  sounds?: boolean;
  volume?: number;
  kinds?: Partial<Record<PolishSoundKind, boolean>>;
  quiet?: Partial<PolishQuiet>;
  buzz?: boolean;
}
export type PolishPrefsWhy = 'set' | 'loaded' | 'remote' | 'reset';
export type PolishPrefsHandler = (prefs: PolishPrefs, why: PolishPrefsWhy) => void;

export const POLISH_PREFS_DEFAULTS: Readonly<PolishPrefs> = Object.freeze({
  $axf: POLISH_PREFS_FRAME,
  level: POLISH_LEVEL.default,
  motion: true,
  glow: true,
  sounds: true,
  volume: POLISH_VOLUME.default,
  kinds: Object.freeze(Object.fromEntries(POLISH_SOUND_KINDS.map((k) => [k, true]))) as Record<PolishSoundKind, boolean>,
  quiet: Object.freeze({ on: false, from: '22:00', to: '07:00' }),
  buzz: true,
  at: 0,
}) as Readonly<PolishPrefs>;

/** The plain words for each preference (the settings screen and voice use the same). */
export const POLISH_PREFS_LABELS = Object.freeze({
  level: 'Polish, calm to loud', motion: 'Motion', glow: 'Glow', sounds: 'Sounds', volume: 'Sound volume',
  quiet: 'Quiet hours', buzz: 'Buzz on the phone',
  kinds: Object.freeze({
    'window-open': 'A window opens', 'window-close': 'A window closes', switch: 'A switch is turned', done: 'Something is done',
    failed: 'Something failed', notice: 'A notice comes in', removed: 'Something is removed',
  } as Record<PolishSoundKind, string>),
});

/* ------------------------------------------------------------------------------------------------ pure parts */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const num = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const time = (v: unknown): string | undefined => (typeof v === 'string' && TIME.test(v) ? v : undefined);

/** Anything -> a full, valid set. A field that is missing, of the wrong kind or out of reach takes its default. */
export function normalizePolishPrefs(raw: unknown): PolishPrefs {
  const r = isObj(raw) ? raw : {};
  const d = POLISH_PREFS_DEFAULTS;
  const k = isObj(r.kinds) ? r.kinds : {};
  const q = isObj(r.quiet) ? r.quiet : {};
  const at = num(r.at, 0, Number.MAX_SAFE_INTEGER);
  return {
    $axf: POLISH_PREFS_FRAME,
    level: num(r.level, POLISH_LEVEL.min, POLISH_LEVEL.max) ?? d.level,
    motion: bool(r.motion) ?? d.motion,
    glow: bool(r.glow) ?? d.glow,
    sounds: bool(r.sounds) ?? d.sounds,
    volume: num(r.volume, POLISH_VOLUME.min, POLISH_VOLUME.max) ?? d.volume,
    kinds: Object.fromEntries(POLISH_SOUND_KINDS.map((kind) => [kind, bool(k[kind]) ?? d.kinds[kind]])) as Record<PolishSoundKind, boolean>,
    quiet: { on: bool(q.on) ?? d.quiet.on, from: time(q.from) ?? d.quiet.from, to: time(q.to) ?? d.quiet.to },
    buzz: bool(r.buzz) ?? d.buzz,
    at: at === undefined ? 0 : Math.floor(at),
  };
}

/** Only the valid parts of a patch, in patch shape (so it can be laid on top of another set later). */
export function cleanPolishPatch(patch: unknown): PolishPrefsPatch {
  const p = isObj(patch) ? patch : {};
  const out: PolishPrefsPatch = {};
  const level = num(p.level, POLISH_LEVEL.min, POLISH_LEVEL.max); if (level !== undefined) out.level = level;
  const volume = num(p.volume, POLISH_VOLUME.min, POLISH_VOLUME.max); if (volume !== undefined) out.volume = volume;
  for (const key of ['motion', 'glow', 'sounds', 'buzz'] as const) { const b = bool(p[key]); if (b !== undefined) out[key] = b; }
  if (isObj(p.kinds)) {
    const kinds: Partial<Record<PolishSoundKind, boolean>> = {};
    for (const kind of POLISH_SOUND_KINDS) { const b = bool((p.kinds as Record<string, unknown>)[kind]); if (b !== undefined) kinds[kind] = b; }
    if (Object.keys(kinds).length) out.kinds = kinds;
  }
  if (isObj(p.quiet)) {
    const quiet: Partial<PolishQuiet> = {};
    const on = bool(p.quiet.on); if (on !== undefined) quiet.on = on;
    const from = time(p.quiet.from); if (from !== undefined) quiet.from = from;
    const to = time(p.quiet.to); if (to !== undefined) quiet.to = to;
    if (Object.keys(quiet).length) out.quiet = quiet;
  }
  return out;
}

/** Lay two patches together (the later one wins, per key). */
function mergePatch(a: PolishPrefsPatch, b: PolishPrefsPatch): PolishPrefsPatch {
  const out: PolishPrefsPatch = { ...a, ...b };
  if (a.kinds || b.kinds) out.kinds = { ...a.kinds, ...b.kinds };
  if (a.quiet || b.quiet) out.quiet = { ...a.quiet, ...b.quiet };
  return out;
}

/** A set with a patch laid on top of it. */
export function applyPolishPatch(prefs: PolishPrefs, patch: PolishPrefsPatch): PolishPrefs {
  const p = cleanPolishPatch(patch);
  return normalizePolishPrefs({ ...prefs, ...p, kinds: { ...prefs.kinds, ...p.kinds }, quiet: { ...prefs.quiet, ...p.quiet } });
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const same = (a: PolishPrefs, b: PolishPrefs) => JSON.stringify({ ...a, at: 0 }) === JSON.stringify({ ...b, at: 0 });

/** The level to draw with: all of motion and glow off is calm, whatever the slider says. */
export function polishLevel(prefs: PolishPrefs): number {
  return !prefs.motion && !prefs.glow ? 0 : prefs.level;
}
/** Inside the quiet hours (the device's own clock). from == to is no quiet hours at all. */
export function isQuietNow(prefs: PolishPrefs, now: Date = new Date()): boolean {
  if (!prefs.quiet.on) return false;
  const from = minutes(prefs.quiet.from), to = minutes(prefs.quiet.to), at = now.getHours() * 60 + now.getMinutes();
  if (from === to) return false;
  return from < to ? at >= from && at < to : at >= from || at < to;
}
export function soundAllowed(prefs: PolishPrefs, kind: PolishSoundKind, now?: Date): boolean {
  return prefs.sounds && prefs.volume > 0 && prefs.kinds[kind] === true && !isQuietNow(prefs, now);
}
export function buzzAllowed(prefs: PolishPrefs, kind: PolishSoundKind, now?: Date): boolean {
  return prefs.buzz && soundAllowed(prefs, kind, now);
}

/* ------------------------------------------------------------------------------------------------ the live set */

export interface PolishPrefsOptions {
  /** the signed-in person's view of the store on axHub (the shell's own part); null = nothing is saved */
  store: Pick<ShellStore, 'value' | 'set'> | null | undefined;
  /** who it is for (a new person starts from the defaults, never from someone else's) */
  person?: string;
  /** try a failed save again after this long (ms); 0 = only on the next change, refresh or online. Default 30000. */
  retryMs?: number;
  /** read axHub again this often (ms) so a change on another device comes here; 0 = only on refresh. Default 0. */
  pollMs?: number;
  /** the clock (tests) */
  now?: () => number;
  /** how it hears that the device is back online or the page came back; default: the page's `online` and `focus` */
  onWake?: (wake: () => void) => () => void;
}
export interface PolishPrefsSet {
  get(): PolishPrefs;
  set(patch: PolishPrefsPatch): PolishPrefs;
  onChange(handler: PolishPrefsHandler): () => void;
  /** read axHub again; settles after the read (and any save that was waiting) */
  refresh(): Promise<PolishPrefs>;
  reset(): PolishPrefs;
  /** save what is waiting now; true when nothing is left waiting */
  flush(): Promise<boolean>;
  /** settles when the first load is done (or failed: then it works from the defaults) */
  ready: Promise<PolishPrefs>;
  /** a change made here that is not on axHub yet */
  pending(): boolean;
  person(): string;
  /** stop the timers and listeners; handlers are dropped */
  stop(): void;
}

function defaultWake(wake: () => void): () => void {
  const g = globalThis as { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
  if (typeof g.addEventListener !== 'function') return () => {};
  g.addEventListener('online', wake);
  g.addEventListener('focus', wake);
  return () => { g.removeEventListener?.('online', wake); g.removeEventListener?.('focus', wake); };
}

export function createPolishPrefs(options: PolishPrefsOptions): PolishPrefsSet {
  const store = options.store ?? null;
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? 30000;
  const handlers = new Set<PolishPrefsHandler>();
  let prefs = normalizePolishPrefs(null);
  /** what was changed here and is not on axHub yet (null = nothing; `reset` = everything back to defaults first) */
  let waiting: PolishPrefsPatch | null = null;
  let resetWaiting = false;
  let loaded = false;
  let stopped = false;
  let busy: Promise<unknown> = Promise.resolve();
  let retry: ReturnType<typeof setTimeout> | null = null;

  const tell = (why: PolishPrefsWhy) => {
    for (const h of [...handlers]) { try { h(prefs, why); } catch { /* one listener breaking never stops the others */ } }
  };
  const take = (next: PolishPrefs, why: PolishPrefsWhy) => {
    const changed = !same(next, prefs);
    prefs = next;
    if (changed) tell(why);
  };
  /** one read or save at a time, in order */
  const queue = <T>(run: () => Promise<T>): Promise<T> => {
    const p = busy.then(run, run);
    busy = p.catch(() => undefined);
    return p;
  };
  const read = async (): Promise<PolishPrefs | null> => {
    if (!store) return null;
    try { return normalizePolishPrefs(await store.value(POLISH_PREFS_DOC, null)); } catch { return null; }
  };
  const armRetry = () => {
    if (stopped || !retryMs || retry || (!waiting && !resetWaiting)) return;
    retry = setTimeout(() => { retry = null; void flush(); }, retryMs);
    (retry as { unref?: () => void }).unref?.();
  };

  /** read axHub, lay what is waiting on top, save; what is on axHub then is what this device shows */
  const sync = async (why: PolishPrefsWhy): Promise<boolean> => {
    if (!store) { loaded = true; return waiting === null; }
    const there = await read();
    // never read yet and axHub not answering (offline): keep what waits, try again later
    if (there === null && !loaded) { armRetry(); return waiting === null && !resetWaiting; }
    loaded = true;
    const patch = waiting;
    const wasReset = resetWaiting;
    if (!patch && !wasReset) {
      if (there && there.at >= prefs.at) take(there, why);
      return true;
    }
    const base = wasReset ? normalizePolishPrefs(null) : (there ?? prefs);
    const next = { ...applyPolishPatch(base, patch ?? {}), at: now() };
    try { await store.set(POLISH_PREFS_DOC, next); } catch { armRetry(); return false; }
    // only what was waiting when the save started is done; a change made meanwhile still waits
    if (waiting === patch && resetWaiting === wasReset) { waiting = null; resetWaiting = false; }
    take(waiting ? { ...applyPolishPatch(next, waiting), at: next.at } : next, why);
    return waiting === null;
  };
  const flush = () => queue(() => sync('remote'));

  const ready = queue(async () => {
    if (!store) return prefs;
    const there = await read();
    if (there) { loaded = true; if (!waiting && !resetWaiting) take(there, 'loaded'); else await sync('loaded'); }
    return prefs;
  });

  const set = (patch: PolishPrefsPatch) => {
    const clean = cleanPolishPatch(patch);
    if (!Object.keys(clean).length) return prefs;
    waiting = mergePatch(waiting ?? {}, clean);
    take({ ...applyPolishPatch(prefs, clean), at: prefs.at }, 'set');
    void queue(() => sync('set'));
    return prefs;
  };
  const reset = () => {
    waiting = null;
    resetWaiting = true;
    take(normalizePolishPrefs(null), 'reset');
    void queue(() => sync('reset'));
    return prefs;
  };

  const stopWake = (options.onWake ?? defaultWake)(() => { if (!stopped) void flush(); });
  const poll = options.pollMs ? setInterval(() => { if (!stopped) void flush(); }, options.pollMs) : null;
  (poll as { unref?: () => void } | null)?.unref?.();

  return {
    get: () => prefs,
    set,
    onChange(handler) { handlers.add(handler); return () => { handlers.delete(handler); }; },
    refresh: async () => { await flush(); return prefs; },
    reset,
    flush: () => flush(),
    ready,
    pending: () => waiting !== null || resetWaiting,
    person: () => options.person ?? '',
    stop() {
      stopped = true;
      handlers.clear();
      stopWake();
      if (poll) clearInterval(poll);
      if (retry) { clearTimeout(retry); retry = null; }
    },
  };
}

/* ------------------------------------------------------------------------------------------------ the page's one set */

let current: PolishPrefsSet = createPolishPrefs({ store: null, onWake: () => () => {} });
const shared = new Set<PolishPrefsHandler>();
let unhook = current.onChange((p, why) => { for (const h of [...shared]) h(p, why); });

/**
 * Hand the page's set the person's store; it loads at once. Someone else signing in gets their own set (the last
 * person's is stopped); listeners hear the new person's preferences.
 */
export function startPolishPrefs(options: PolishPrefsOptions): PolishPrefsSet {
  const before = current.get();
  unhook();
  current.stop();
  current = createPolishPrefs(options);
  unhook = current.onChange((p, why) => { for (const h of [...shared]) { try { h(p, why); } catch { /* keep going */ } } });
  if (!same(before, current.get())) for (const h of [...shared]) { try { h(current.get(), 'loaded'); } catch { /* keep going */ } }
  return current;
}
export const getPrefs = (): PolishPrefs => current.get();
export const setPrefs = (patch: PolishPrefsPatch): PolishPrefs => current.set(patch);
export const resetPrefs = (): PolishPrefs => current.reset();
export const refreshPrefs = (): Promise<PolishPrefs> => current.refresh();
export function onPrefsChange(handler: PolishPrefsHandler): () => void {
  shared.add(handler);
  return () => { shared.delete(handler); };
}
