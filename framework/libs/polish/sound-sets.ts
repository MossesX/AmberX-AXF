/**
 * lib-polish: the sound sets. One set for every skin in the skins library, named by the skin's id (a skin's
 * `--fx-sound-set` token is its own id), plus the set "middle" for a skin that names none. Each set holds one recipe
 * for each of the seven kinds of signal (signals.ts): window-open, window-close, switch, done, failed, notice, removed.
 *
 * Every sound is made for the framework, here, as numbers: a few tones or a short burst of noise with a pitch, a start,
 * a length and a loudness (a SoundRecipe, sound-player.ts). No audio file, nothing recorded or copied from anywhere.
 * They are short (the longest well under half a second) and quiet (each part at most 0.6 before the volume, and the
 * player caps the whole sound again).
 *
 * A set is a character played at the skin's own pitch and pace:
 *
 *   click   short dry clicks and blips (square waves, ticks of noise): Terminal, Ticker, Steel, Ledger, Station …
 *   soft    round sine tones that glide: the middle, Harbor, Arctic, Lens, Clinic …
 *   bright  rounder and brighter, a little fuller (triangle waves with an octave on top): Neon, Web Ring, Diner …
 *   chip    stepped square arpeggios: 8-Bit
 *   bell    a sine with one quiet, inharmonic partial above it, rung: Brass, Boardroom, Folio, AmberX
 *   wood    a knock: a tone that drops fast, with a tick of filtered noise: Meadow, Sandstone, Rosewood, Crayon …
 *
 *   soundSet(name)          the set of that name, or "middle" for a name there is no set for
 *   recipeFor(name, kind)   that set's recipe for the kind
 *   SOUND_SET_IDS           every set's name ("middle" first)
 *   SOUND_BUZZ_KINDS        the kinds a light buzz goes with on a phone that can (done, failed, removed)
 *
 * A new skin gets its set by adding one line to SKIN_SOUNDS below (sounds.test.ts fails a skin without one).
 */
import type { SoundPart, SoundRecipe } from './sound-player';
import { SIGNAL_KINDS, type SignalKind } from './signals';
import { POLISH_SOUND_SET } from './tokens';

export type SoundCharacter = 'click' | 'soft' | 'bright' | 'chip' | 'bell' | 'wood';
export const SOUND_CHARACTERS: readonly SoundCharacter[] = Object.freeze(['click', 'soft', 'bright', 'chip', 'bell', 'wood']);

/** How one set is played: its character, its root pitch (Hz), its pace (1 = as written) and its loudness (at most 1). */
export interface SoundVoice {
  character: SoundCharacter;
  root: number;
  pace: number;
  gain: number;
  /** what it sounds like, in plain words */
  about: string;
}

export type SoundSetRecipes = Readonly<Record<SignalKind, SoundRecipe>>;
export interface SoundSet { id: string; voice: SoundVoice; recipes: SoundSetRecipes }

/** The kinds a light buzz goes with, on a phone that can and with the buzz switch on. */
export const SOUND_BUZZ_KINDS: readonly SignalKind[] = Object.freeze(['done', 'failed', 'removed']);

/* ------------------------------------------------------------------------------------------- the characters */

type Part = SoundPart;
type Kit = Record<SignalKind, Part[]>;

const tone = (wave: Part['wave'], freq: number, at: number, length: number, gain: number, more: Partial<Part> = {}): Part => ({ source: 'tone', wave, freq, at, length, gain, ...more });
const hiss = (at: number, length: number, gain: number, filter: Part['filter'], more: Partial<Part> = {}): Part => ({ source: 'noise', at, length, gain, filter, ...more });

/** Each character's seven sounds at root pitch r, before the pace and loudness are put on. */
const KITS: Record<SoundCharacter, (r: number) => Kit> = {
  click: (r) => ({
    'window-open': [tone('square', r * 2, 0, 18, 0.35, { attack: 1, filter: { type: 'lowpass', freq: r * 6 } }), tone('square', r * 3, 24, 16, 0.3, { attack: 1, filter: { type: 'lowpass', freq: r * 6 } })],
    'window-close': [tone('square', r * 3, 0, 16, 0.3, { attack: 1, filter: { type: 'lowpass', freq: r * 6 } }), tone('square', r * 2, 22, 18, 0.35, { attack: 1, filter: { type: 'lowpass', freq: r * 6 } })],
    switch: [hiss(0, 8, 0.5, { type: 'highpass', freq: r * 6 }, { attack: 1, release: 6 })],
    done: [tone('square', r * 2, 0, 30, 0.35, { attack: 1, filter: { type: 'lowpass', freq: r * 5 } }), tone('square', r * 3, 40, 40, 0.35, { attack: 1, filter: { type: 'lowpass', freq: r * 5 } })],
    failed: [tone('square', r, 0, 45, 0.4, { attack: 1, filter: { type: 'lowpass', freq: r * 4 } }), tone('square', r * 0.75, 55, 60, 0.35, { attack: 1, filter: { type: 'lowpass', freq: r * 3 } })],
    notice: [tone('square', r * 2.5, 0, 22, 0.3, { attack: 1, filter: { type: 'lowpass', freq: r * 6 } }), tone('square', r * 2.5, 60, 22, 0.3, { attack: 1, filter: { type: 'lowpass', freq: r * 6 } })],
    removed: [hiss(0, 40, 0.4, { type: 'bandpass', freq: r * 4, q: 2 }, { attack: 2 }), tone('square', r * 2, 10, 60, 0.25, { freqEnd: r, attack: 2, filter: { type: 'lowpass', freq: r * 4 } })],
  }),
  soft: (r) => ({
    'window-open': [tone('sine', r, 0, 110, 0.5, { freqEnd: r * 1.5, attack: 12 })],
    'window-close': [tone('sine', r * 1.5, 0, 100, 0.45, { freqEnd: r, attack: 10 })],
    switch: [tone('sine', r * 2, 0, 35, 0.4, { attack: 3 }), hiss(0, 10, 0.15, { type: 'lowpass', freq: r * 4 }, { attack: 1 })],
    done: [tone('sine', r, 0, 120, 0.5, { attack: 6 }), tone('sine', r * 1.25, 70, 140, 0.5, { attack: 6 }), tone('sine', r * 1.5, 140, 160, 0.5, { attack: 6 })],
    failed: [tone('sine', r * 0.8, 0, 150, 0.5, { attack: 6 }), tone('triangle', r * 0.6, 110, 190, 0.45, { attack: 8, filter: { type: 'lowpass', freq: r * 2 } })],
    notice: [tone('sine', r * 1.5, 0, 90, 0.45, { attack: 6 }), tone('sine', r * 2, 100, 130, 0.45, { attack: 6 })],
    removed: [hiss(0, 120, 0.25, { type: 'lowpass', freq: r * 3 }, { attack: 20 }), tone('sine', r * 1.2, 0, 140, 0.35, { freqEnd: r * 0.7, attack: 8 })],
  }),
  bright: (r) => ({
    'window-open': [tone('triangle', r, 0, 120, 0.5, { freqEnd: r * 2, attack: 8 }), tone('sine', r * 2, 0, 100, 0.3, { freqEnd: r * 3, attack: 8 })],
    'window-close': [tone('triangle', r * 2, 0, 120, 0.5, { freqEnd: r, attack: 8 }), tone('sine', r * 3, 0, 100, 0.3, { freqEnd: r * 2, attack: 8 })],
    switch: [tone('triangle', r * 2.5, 0, 40, 0.45, { attack: 2 }), tone('sine', r * 5, 0, 25, 0.2, { attack: 2 })],
    done: [tone('triangle', r, 0, 90, 0.5), tone('triangle', r * 1.25, 60, 90, 0.5), tone('triangle', r * 1.5, 120, 110, 0.5), tone('sine', r * 2, 180, 180, 0.45)],
    failed: [tone('triangle', r * 0.75, 0, 140, 0.5, { freqEnd: r * 0.7 }), tone('triangle', r * 0.56, 120, 200, 0.45, { filter: { type: 'lowpass', freq: r * 3 } })],
    notice: [tone('triangle', r * 2, 0, 80, 0.45), tone('triangle', r * 2.5, 90, 80, 0.45), tone('sine', r * 3, 180, 120, 0.3)],
    removed: [tone('triangle', r * 1.5, 0, 200, 0.45, { freqEnd: r * 0.5, attack: 6 }), hiss(0, 160, 0.2, { type: 'bandpass', freq: r * 2, q: 1.5 }, { attack: 10 })],
  }),
  chip: (r) => {
    const f = { filter: { type: 'lowpass' as const, freq: r * 8 }, attack: 1 };
    return {
      'window-open': [tone('square', r, 0, 35, 0.3, f), tone('square', r * 1.5, 40, 35, 0.3, f), tone('square', r * 2, 80, 35, 0.3, f)],
      'window-close': [tone('square', r * 2, 0, 35, 0.3, f), tone('square', r * 1.5, 40, 35, 0.3, f), tone('square', r, 80, 35, 0.3, f)],
      switch: [tone('square', r * 2, 0, 25, 0.3, f)],
      done: [tone('square', r, 0, 40, 0.3, f), tone('square', r * 1.25, 45, 40, 0.3, f), tone('square', r * 1.5, 90, 40, 0.3, f), tone('square', r * 2, 135, 90, 0.3, f)],
      failed: [tone('square', r * 0.75, 0, 70, 0.32, f), tone('square', r * 0.5, 80, 120, 0.32, { ...f, filter: { type: 'lowpass', freq: r * 4 } })],
      notice: [tone('square', r * 2, 0, 40, 0.3, f), tone('square', r * 2, 60, 40, 0.3, f), tone('square', r * 2.5, 120, 60, 0.3, f)],
      removed: [tone('square', r * 2, 0, 180, 0.28, { ...f, freqEnd: r * 0.5 }), hiss(0, 60, 0.2, { type: 'highpass', freq: r * 4 }, { attack: 1 })],
    };
  },
  bell: (r) => {
    const ring = (freq: number, at: number, length: number, gain: number): Part[] => [tone('sine', freq, at, length, gain, { attack: 3 }), tone('sine', freq * 2.76, at, Math.round(length * 0.45), gain * 0.25, { attack: 2 })];
    return {
      'window-open': ring(r, 0, 160, 0.45),
      'window-close': ring(r * 0.84, 0, 150, 0.4),
      switch: [tone('sine', r * 2, 0, 40, 0.4, { attack: 2 }), tone('sine', r * 5.4, 0, 20, 0.1, { attack: 1 })],
      done: [...ring(r, 0, 220, 0.45), ...ring(r * 1.5, 110, 260, 0.45)],
      failed: [...ring(r * 0.67, 0, 300, 0.45), tone('sine', r * 0.5, 130, 260, 0.3, { attack: 6 })],
      notice: [...ring(r * 1.33, 0, 200, 0.4), ...ring(r * 1.33, 160, 200, 0.3)],
      removed: [tone('sine', r * 1.2, 0, 200, 0.35, { freqEnd: r * 0.8, attack: 6 }), hiss(0, 90, 0.15, { type: 'lowpass', freq: r * 2 }, { attack: 8 })],
    };
  },
  wood: (r) => {
    const knock = (freq: number, at: number, length: number, gain: number): Part[] => [tone('sine', freq, at, length, gain, { freqEnd: freq * 0.7, attack: 1 }), hiss(at, 12, gain * 0.4, { type: 'bandpass', freq: freq * 3, q: 4 }, { attack: 1 })];
    return {
      'window-open': [tone('sine', r * 1.2, 0, 60, 0.45, { freqEnd: r * 1.6, attack: 2 }), hiss(0, 20, 0.2, { type: 'bandpass', freq: r * 3, q: 3 }, { attack: 1 })],
      'window-close': [tone('sine', r * 1.6, 0, 60, 0.45, { freqEnd: r * 1.1, attack: 2 }), hiss(0, 20, 0.2, { type: 'bandpass', freq: r * 3, q: 3 }, { attack: 1 })],
      switch: [hiss(0, 14, 0.5, { type: 'bandpass', freq: r * 4, q: 4 }, { attack: 1 }), tone('sine', r * 3, 0, 20, 0.3, { freqEnd: r * 2, attack: 1 })],
      done: [...knock(r * 1.5, 0, 60, 0.5), ...knock(r * 2, 80, 70, 0.5)],
      failed: [...knock(r, 0, 70, 0.5), ...knock(r * 0.75, 90, 90, 0.5)],
      notice: [...knock(r * 2, 0, 50, 0.45), ...knock(r * 2, 70, 50, 0.4)],
      removed: [hiss(0, 110, 0.3, { type: 'bandpass', freq: r * 2, q: 1 }, { attack: 10 }), tone('sine', r * 1.5, 0, 90, 0.35, { freqEnd: r * 0.8, attack: 2 })],
    };
  },
};

/* ------------------------------------------------------------------------------------------- one set per skin */

const v = (character: SoundCharacter, root: number, pace: number, gain: number, about: string): SoundVoice => ({ character, root, pace, gain, about });

/** The voice of each set: "middle" first, then every skin in framework/assets/skin, by its id. */
export const SKIN_SOUNDS: Readonly<Record<string, SoundVoice>> = Object.freeze({
  [POLISH_SOUND_SET]: v('soft', 660, 1, 0.9, 'Round, soft tones in the middle of everything'),
  'amberx-house': v('bell', 660, 1, 0.9, 'A small warm bell, gold on carbon'),
  'amberx-starter': v('soft', 640, 1, 0.85, 'Plain round tones'),
  arctic: v('soft', 990, 1, 0.8, 'High glassy tones that glide'),
  atelier: v('soft', 740, 1.1, 0.85, 'Airy studio tones, a little slower'),
  blocks: v('bright', 440, 0.9, 0.9, 'Bold, full tones, quick'),
  boardroom: v('bell', 520, 1.1, 0.8, 'A low, unhurried bell'),
  brass: v('bell', 440, 1.15, 0.85, 'A deep brass bell'),
  clinic: v('soft', 580, 1.15, 0.75, 'Calm, gentle tones, never sharp'),
  'control-room': v('click', 540, 1, 0.9, 'Low, firm console blips'),
  coral: v('soft', 560, 1.1, 0.9, 'Big rounded tones for fingers'),
  crayon: v('wood', 600, 1, 0.9, 'Light knocks, like a crayon on paper'),
  daybreak: v('soft', 780, 0.85, 0.85, 'Crisp, quick round tones'),
  diner: v('bright', 590, 1, 0.95, 'A bright little diner ding'),
  eightbit: v('chip', 523, 1, 0.85, 'Stepped eight-bit arpeggios'),
  folio: v('bell', 740, 0.95, 0.75, 'A fine, light bell'),
  funnies: v('bright', 560, 1.05, 0.95, 'Bouncy, cartoon-bright tones'),
  graphite: v('soft', 600, 0.9, 0.7, 'Quiet grey tones, barely there'),
  harbor: v('soft', 660, 1, 0.85, 'Dependable round tones'),
  ledger: v('click', 760, 0.9, 0.8, 'Precise, tidy ticks'),
  lens: v('soft', 880, 1.05, 0.8, 'Clear, glassy tones'),
  meadow: v('wood', 500, 1.1, 0.85, 'Soft wooden knocks'),
  neon: v('bright', 660, 1, 1, 'Loud, bright and round, with a shine on top'),
  newsroom: v('wood', 680, 0.9, 0.75, 'Dry paper taps'),
  pitch: v('soft', 520, 0.9, 0.7, 'Low, dark tones, nothing lit'),
  rosewood: v('wood', 560, 1.05, 0.85, 'Warm rosewood knocks'),
  sage: v('click', 700, 0.85, 0.8, 'Hard-edged, exact ticks'),
  sandstone: v('wood', 440, 1.1, 0.85, 'Low, warm stone knocks'),
  station: v('click', 600, 1, 0.85, 'Crisp workstation blips'),
  steel: v('click', 620, 0.9, 0.75, 'Quiet steel ticks for long days'),
  terminal: v('click', 880, 0.8, 0.85, 'Short, dry clicks and blips'),
  ticker: v('click', 1040, 0.8, 0.8, 'Fast, exact trading-floor ticks'),
  webring: v('bright', 700, 1.05, 1, 'Loud nineties boops'),
  windows: v('soft', 700, 0.95, 0.8, 'Neutral round desktop tones'),
});

const round = (n: number) => Math.round(n * 100) / 100;

/** A set's recipes: the character at the set's pitch, its times stretched by its pace, its loudness put on. */
function makeSet(id: string, voice: SoundVoice): SoundSet {
  const kit = KITS[voice.character](voice.root);
  const recipes = {} as Record<SignalKind, SoundRecipe>;
  for (const kind of SIGNAL_KINDS) {
    const parts = kit[kind].map((p) => Object.freeze({
      ...p,
      at: Math.round((p.at ?? 0) * voice.pace),
      length: Math.max(1, Math.round(p.length * voice.pace)),
      gain: round((p.gain ?? 1) * voice.gain),
      ...(p.freq !== undefined ? { freq: round(p.freq) } : {}),
      ...(p.freqEnd !== undefined ? { freqEnd: round(p.freqEnd) } : {}),
      ...(p.filter ? { filter: Object.freeze({ ...p.filter, freq: round(p.filter.freq) }) } : {}),
    }));
    recipes[kind] = Object.freeze({ name: `${id}.${kind}`, parts: Object.freeze(parts) as unknown as SoundPart[] });
  }
  return Object.freeze({ id, voice, recipes: Object.freeze(recipes) });
}

export const SOUND_SETS: Readonly<Record<string, SoundSet>> = Object.freeze(Object.fromEntries(Object.entries(SKIN_SOUNDS).map(([id, voice]) => [id, makeSet(id, voice)])));
export const SOUND_SET_IDS: readonly string[] = Object.freeze(Object.keys(SOUND_SETS));

export const hasSoundSet = (name: unknown): boolean => typeof name === 'string' && Object.hasOwn(SOUND_SETS, name);
/** The set of that name; a name there is no set for (or none) gets "middle". */
export const soundSet = (name: unknown): SoundSet => (hasSoundSet(name) ? SOUND_SETS[name as string]! : SOUND_SETS[POLISH_SOUND_SET]!);
/** That set's recipe for one kind. */
export const recipeFor = (name: unknown, kind: SignalKind): SoundRecipe => soundSet(name).recipes[kind];
