/**
 * lib-polish: the little sounds. Short, quiet, made sounds for a few things that happen (a window opening and
 * closing, a switch, done, failed, a notice, something removed), each skin with a set of its own (sound-sets.ts),
 * and a light buzz with done, failed and removed on a phone that can.
 *
 * Started with the library: loaded in a page, this file starts itself (one player, listening to the signals), so
 * there is nothing to add in any app. The shared drawing code only says what happened:
 *
 *   signal('done', { userCaused: true });               // signals.ts
 *   document.dispatchEvent(new CustomEvent('axf-polish-signal', { detail: { kind: 'notice', userCaused: true } }));
 *                                                        // the same, from a page script that does not import the library
 *
 * What plays, worked out on every signal:
 *   the set      the skin's `--fx-sound-set` (its own id), read from the page's look at the moment it plays, so a skin
 *                change switches the set at once; `setSoundSkin(skin | id)` says it instead. A name with no set is
 *                "middle".
 *   how loud     the person's volume (prefs.ts) × the skin's loudness (`--fx-sound-volume` × its level calm to loud)
 *                × the app's turn (an app manifest turns `sound` or `sound.<kind>` off, down or up; it never brings a
 *                sound of its own). The player caps it again, so the loudest is still quiet.
 *   whether      the player's rules (sound-player.ts): never two at once, never for something he did not cause, never
 *                during a voice call or a recording, not in quiet hours, not a kind he switched off, not with the one
 *                switch off (prefs `sounds`, and the library's root switch from `setPolish`); where the phone or the
 *                browser does not allow a sound yet, nothing breaks.
 *   the buzz     done, failed and removed, with its own switch (prefs `buzz`).
 *
 * Busy (a voice call or a recording going) is the framework's listener state (framework/libs/listeners: the phone's
 * `MicScene.call`, and who holds the microphone): `setSoundsBusy({ call, recording })` or
 * `setSoundsBusyFromListeners(deviceDoc)` keeps it here; while either is on, nothing plays.
 *
 * Settings: the volume, each kind on or off, quiet hours and the buzz are the person's (prefs.ts, kept on axHub); the
 * one switch is `sounds` there (and "Little sounds" in library.json). Kotlin twin deferred (Android on hold).
 */
import { createSoundPlayer, type BusyState, type PlayResult, type SoundPlayer, type SoundPlayerOptions, type SoundSettings } from './sound-player';
import { SOUND_BUZZ_KINDS, recipeFor, soundSet } from './sound-sets';
import { getPrefs, type PolishPrefs } from './prefs';
import { SIGNAL_KINDS, isSignalKind, onSignal, signal, type SignalKind } from './signals';
import { getPolish, pieceNames, registerPiece } from './index';
import { POLISH_LEVELS, POLISH_LEVEL_VAR, POLISH_SOUND_SET, manifestPolish, pieceTurn, polishValues } from './tokens';

/* ------------------------------------------------------------------------------------------- the named pieces */

const KIND_WORDS: Record<SignalKind, string> = {
  'window-open': 'a window opens', 'window-close': 'a window closes', switch: 'a switch is turned', done: 'something is done',
  failed: 'something failed', notice: 'a notice comes in', removed: 'something is removed',
};
/** The piece of each kind: `sound.window-open` … `sound.removed`. */
export const SOUND_PIECES: readonly string[] = Object.freeze(SIGNAL_KINDS.map((k) => `sound.${k}`));
for (const kind of SIGNAL_KINDS) {
  registerPiece({
    name: `sound.${kind}`,
    label: `A short sound when ${KIND_WORDS[kind]}${SOUND_BUZZ_KINDS.includes(kind) ? ', with a light buzz on a phone' : ''}`,
    tokens: ['--fx-sound-set', '--fx-sound-volume', POLISH_LEVEL_VAR],
    signals: [kind],
    buzz: SOUND_BUZZ_KINDS.includes(kind),
  });
}

/* ------------------------------------------------------------------------------------------- the skin */

/** What the skin says about its sounds: its set, its loudness (0..1) and its level's number (middle = 1). */
export interface SoundSkin { set: string; volume: number; level: number }
const MIDDLE_LEVEL = POLISH_LEVELS.find((l) => l.id === 'middle')!.k;
const MIDDLE_SKIN: SoundSkin = Object.freeze({ set: POLISH_SOUND_SET, volume: 0.5, level: MIDDLE_LEVEL });
let skinSaid: SoundSkin | null = null;

const num = (v: unknown, fallback: number) => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '')); return Number.isFinite(n) ? n : fallback; };
const word = (v: unknown) => String(v ?? '').trim().replace(/^["']|["']$/g, '');

/**
 * Say which skin's sounds play: a skin asset (its `data.polish`, the middle where it says nothing), a set's name, or
 * null to go back to reading the page's look.
 */
export function setSoundSkin(skin: unknown): SoundSkin | null {
  if (skin === null || skin === undefined) { skinSaid = null; return null; }
  if (typeof skin === 'string') { skinSaid = { ...MIDDLE_SKIN, set: skin }; return skinSaid; }
  const at = polishValues(skin as Parameters<typeof polishValues>[0]);
  skinSaid = { set: word(at.values['--fx-sound-set']) || POLISH_SOUND_SET, volume: num(at.values['--fx-sound-volume'], 0.5), level: at.k };
  return skinSaid;
}

/** The skin's sounds as the page's look has them right now (the middle where there is no page). */
function skinOfPage(): SoundSkin {
  try {
    const g = globalThis as unknown as { document?: { documentElement?: unknown }; getComputedStyle?: (el: unknown) => { getPropertyValue(n: string): string } };
    const root = g.document?.documentElement;
    if (!root || typeof g.getComputedStyle !== 'function') return MIDDLE_SKIN;
    const cs = g.getComputedStyle(root);
    return {
      set: word(cs.getPropertyValue('--fx-sound-set')) || POLISH_SOUND_SET,
      volume: num(cs.getPropertyValue('--fx-sound-volume'), 0.5),
      level: num(cs.getPropertyValue(POLISH_LEVEL_VAR), MIDDLE_LEVEL),
    };
  } catch { return MIDDLE_SKIN; }
}
/** The skin in force: what `setSoundSkin` said, else the page's look. */
export const currentSoundSkin = (): SoundSkin => skinSaid ?? skinOfPage();

/* ------------------------------------------------------------------------------------------- the app's turn */

let manifestSaid: unknown = null;
/** The app the sounds are for (its manifest's `polish` turns `sound` or `sound.<kind>`); null = none. */
export function setSoundApp(manifest: unknown): void { manifestSaid = manifest ?? null; }

/** How much of this kind's sound an app lets through: 0 off, 0.5 down, 1 as it is, 1.5 up. */
function appTurn(kind: SignalKind, manifest: unknown): number {
  if (!manifest) return 1;
  try { return pieceTurn(manifestPolish(manifest, pieceNames()), `sound.${kind}`); } catch { return 1; }
}

/* ------------------------------------------------------------------------------------------- busy */

let busy = { call: false, recording: false };
/** Say a voice call or a recording is going (or over); while either is, nothing plays. */
export function setSoundsBusy(patch: { call?: boolean; recording?: boolean }): { call: boolean; recording: boolean } {
  busy = { call: patch.call ?? busy.call, recording: patch.recording ?? busy.recording };
  return { ...busy };
}
export const soundsBusy = (): { call: boolean; recording: boolean } => ({ ...busy });

/**
 * The listeners that only wait for a wake word: always on, they never count as a recording. Any other listener that
 * holds the microphone (talk mode, the recorder's mic, dictation, voice notes, a spoken command) does.
 */
export const WAKE_LISTENERS: readonly string[] = Object.freeze(['handsfree', 'browser-handsfree']);
/**
 * Busy from the framework's listener state (framework/libs/listeners): `call` from the phone's MicScene, `recording`
 * when a listener other than a wake listener holds the microphone (listener-state@1's `micHolder`).
 */
export function setSoundsBusyFromListeners(state: { call?: boolean; micHolder?: string | null } | null | undefined): { call: boolean; recording: boolean } {
  const holder = state?.micHolder ?? null;
  return setSoundsBusy({ call: state?.call === true, recording: !!holder && !WAKE_LISTENERS.includes(holder) });
}

/* ------------------------------------------------------------------------------------------- the player */

/** What a signal came to: the player's word, or `app-off` when the app turned that sound off. */
export type SoundResult = PlayResult | 'app-off';

export interface SoundsOptions {
  /** the person's preferences; default the page's (prefs.ts) */
  prefs?: () => PolishPrefs;
  /** the skin in force; default `currentSoundSkin` */
  skin?: () => SoundSkin;
  /** the app's manifest; default what `setSoundApp` said */
  manifest?: () => unknown;
  /** a voice call or a recording; default `soundsBusy` */
  isBusy?: () => BusyState;
  now?: () => number;
  /** the library's one root switch (setPolish); default `getPolish().sounds` */
  rootOn?: () => boolean;
  /** passed to the player: a stand-in audio, vibrate, where the first tap is heard */
  player?: Omit<SoundPlayerOptions, 'getSettings' | 'isBusy' | 'now'>;
  /** where `axf-polish-signal` events are heard (a page script's signals); default the document, null = nowhere */
  events?: { addEventListener(t: string, fn: (e: unknown) => void): void; removeEventListener(t: string, fn: (e: unknown) => void): void } | null;
}

export interface Sounds {
  /** Play what the current skin has for this kind, the way a signal does. */
  play(kind: SignalKind, o?: { userCaused?: boolean }): SoundResult;
  /** What the last signal came to. */
  readonly last: SoundResult | null;
  readonly player: SoundPlayer;
  stop(): void;
}

/** The event a page script without the library sends a signal with: `{ detail: { kind, userCaused } }`. */
export const SIGNAL_EVENT = 'axf-polish-signal';

const clamp = (n: number, lo: number, hi: number) => (Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo);

/** How loud the skin is, as a number the person's volume is multiplied by (1 at the middle). */
export const skinLoudness = (s: SoundSkin): number => clamp(2 * clamp(s.volume, 0, 1) * clamp(s.level, 0, 2), 0, 2);

/** Make the sounds: one player, listening to every signal. `startSounds` keeps one for the page. */
export function createSounds(o: SoundsOptions = {}): Sounds {
  const prefs = o.prefs ?? getPrefs;
  const skin = o.skin ?? currentSoundSkin;
  const manifest = o.manifest ?? (() => manifestSaid);
  const rootOn = o.rootOn ?? (() => getPolish().sounds);
  let turn = 1;
  let last: SoundResult | null = null;

  const getSettings = (): SoundSettings => {
    const p = prefs();
    return {
      enabled: p.sounds === true && rootOn() !== false,
      volume: clamp(p.volume * skinLoudness(skin()) * turn, 0, 1),
      kinds: { ...p.kinds },
      quietHours: p.quiet?.on ? { from: p.quiet.from, to: p.quiet.to } : null,
      buzz: p.buzz === true,
    };
  };
  const player = createSoundPlayer({ ...o.player, getSettings, isBusy: o.isBusy ?? soundsBusy, now: o.now ?? (() => Date.now()) });

  function play(kind: SignalKind, po: { userCaused?: boolean } = {}): SoundResult {
    try {
      if (!isSignalKind(kind)) return (last = 'off');
      turn = appTurn(kind, manifest());
      if (turn <= 0) return (last = 'app-off');
      const recipe = recipeFor(soundSet(skin().set).id, kind);
      return (last = player.play(kind, recipe, { userCaused: po.userCaused === true, buzz: SOUND_BUZZ_KINDS.includes(kind) }));
    } catch { return (last = 'error'); } finally { turn = 1; }
  }

  const offSignal = onSignal((s) => { play(s.kind, { userCaused: s.userCaused }); });
  const events = o.events === undefined ? ((globalThis as { document?: SoundsOptions['events'] }).document ?? null) : o.events;
  const onEvent = (e: unknown) => {
    const d = (e as { detail?: { kind?: unknown; userCaused?: unknown } })?.detail;
    if (d && isSignalKind(d.kind)) signal(d.kind, { userCaused: d.userCaused === true });
  };
  try { events?.addEventListener(SIGNAL_EVENT, onEvent); } catch { /* a page without events: signals still work */ }

  return {
    play,
    get last() { return last; },
    player,
    stop() {
      offSignal();
      try { events?.removeEventListener(SIGNAL_EVENT, onEvent); } catch { /* gone already */ }
      player.dispose();
    },
  };
}

let page: Sounds | null = null;
/** The page's sounds, started once (again after `stopSounds`). */
export function startSounds(o: SoundsOptions = {}): Sounds {
  if (!page) page = createSounds(o);
  return page;
}
export function stopSounds(): void { page?.stop(); page = null; }
export const pageSounds = (): Sounds | null => page;

// Started with the library: in a page, loading this file is all it takes.
if (typeof (globalThis as { document?: unknown }).document !== 'undefined') {
  try { startSounds(); } catch { /* no sounds is never a broken page */ }
}
