/**
 * Sound player (polish library, framework/libs/polish): short, quiet, made sounds for a few things that happen on
 * screen, and a light buzz with some of them. It knows nothing of skins, assets or settings storage: everything comes
 * in as arguments, so the caller (the desktop, a skin's sound set) decides what plays and where the settings live.
 *
 * ---------------------------------------------------------------------------------------------------------- API
 *
 *   import { createSoundPlayer, type SoundRecipe } from './sound-player';
 *
 *   const player = createSoundPlayer({
 *     getSettings: () => ({ enabled, volume, kinds, quietHours, buzz }),   // read fresh on every play
 *     isBusy:      () => ({ call: voiceCallGoing, recording: recordingGoing }),   // or just a boolean
 *     now:         () => Date.now(),                                     // ms; local time of day is read from it
 *   });
 *   player.play('done', recipe, { userCaused: true, buzz: true });      // → a PlayResult word, never throws
 *   player.unlock();                                                    // optional: call from a tap handler
 *   player.dispose();                                                   // stop listening, close the audio
 *
 * Settings (SoundSettings, read on every play):
 *   enabled     the one switch for every sound ("mute the sounds" turns it off). Off = no sound at all.
 *   volume      0..1. Scaled under the player's own loudness cap (MAX_LOUDNESS), so 1 is still quiet. 0 = silent.
 *   kinds       { [kind]: boolean } each kind on or off; a kind not listed is on.
 *   quietHours  { from: 'HH:MM', to: 'HH:MM' } or null. Inside the hours nothing plays (no sound, no buzz). The hours
 *               may cross midnight (22:00 to 07:00). from == to means no quiet hours.
 *   buzz        the buzz's own switch (light vibration on a phone that can). Independent of `enabled` and `volume`,
 *               so muting the sounds leaves the buzz to its own switch.
 *
 * The rules, each enforced here (play returns the word that stopped it):
 *   'not-user'     userCaused is not true: never a sound or a buzz for a live update he did not cause.
 *   'busy'         isBusy() says a voice call or a recording is going.
 *   'quiet-hours'  now() falls inside the quiet hours.
 *   'kind-off'     this kind is switched off.
 *   'overlap'      a sound (or buzz) is still going: never two at once. The new one is dropped, never layered.
 *   'off'          the one switch is off (a buzz may still go when its own switch is on and buzz: true was asked).
 *   'silent'       volume is 0 (same as 'off' for the sound; the buzz follows its own switch).
 *   'unavailable'  no audio in this browser or phone. Nothing breaks.
 *   'locked'       the browser has not allowed sound yet (no tap yet). Nothing breaks; after his first tap
 *                  (pointerdown / keydown / touchend anywhere on the page, or player.unlock()) sounds work.
 *   'error'        starting the audio failed. Swallowed: no thrown error, no console output.
 *   'played'       the sound started (and the buzz, when asked and allowed).
 *   'buzzed'       only the buzz went (sounds off, buzz on).
 *
 * Recipes (SoundRecipe): a sound is made, not recorded: a few parts, each a tone (sine / triangle / square /
 * sawtooth) or a noise burst, with a pitch (and an optional glide to another pitch), a start and a length in ms, an
 * envelope (attack, release), a loudness 0..1 and an optional filter. No audio files, nothing copied from anywhere.
 * The player caps every recipe: at most MAX_PARTS parts, nothing past MAX_RECIPE_MS, pitches inside 20..12000 Hz,
 * loudness inside 0..1 per part and the whole sound under MAX_LOUDNESS. `clampRecipe` shows what will really play,
 * `soundRecipeErrors` lists what is wrong with a recipe in plain words (for a skin's check).
 *
 * Buzz: play(kind, recipe, { buzz: true }) also vibrates briefly (BUZZ_PATTERN, or the recipe's own `buzz` pattern,
 * capped at MAX_BUZZ_MS) when the buzz switch is on and the phone can (navigator.vibrate). Where it cannot, nothing
 * happens. The same rules as the sound apply, except the one sound switch and the volume.
 *
 * Testing: pass `createContext` (a stand-in AudioContext), `vibrate` and `unlockTarget` in the options.
 */

/* ------------------------------------------------------------------------------------------------------- types */

/** The things that make a sound. Open: a caller may use any other kind name too. */
export const SOUND_KINDS = ['window-open', 'window-close', 'switch', 'done', 'failed', 'notice', 'removed'] as const;
export type SoundKind = (typeof SOUND_KINDS)[number] | (string & {});

export type SoundWave = 'sine' | 'triangle' | 'square' | 'sawtooth';
export type SoundFilterType = 'lowpass' | 'highpass' | 'bandpass';

export interface SoundPart {
  /** A tone (an oscillator) or a burst of noise. */
  source: 'tone' | 'noise';
  /** Tone shape; sine when left out. Ignored for noise. */
  wave?: SoundWave;
  /** Pitch in Hz at the start (tones). For noise it is ignored unless a filter uses it. */
  freq?: number;
  /** Pitch in Hz at the end: the tone glides to it over the part's length. */
  freqEnd?: number;
  /** When the part starts, ms after the sound starts (0 when left out). */
  at?: number;
  /** How long the part lasts, ms. */
  length: number;
  /** Fade in, ms (a few ms when left out, so it never clicks). */
  attack?: number;
  /** Fade out, ms, at the end of the part (most of the part when left out). */
  release?: number;
  /** Loudness of this part, 0..1 (before the volume and the player's cap). */
  gain?: number;
  /** Optional filter. */
  filter?: { type: SoundFilterType; freq: number; q?: number };
}

export interface SoundRecipe {
  /** Optional name, for a skin's list of sounds. */
  name?: string;
  parts: SoundPart[];
  /** Optional buzz pattern (ms on, off, on…) used instead of BUZZ_PATTERN when buzz is asked. */
  buzz?: number[];
}

export interface QuietHours { from: string; to: string }

export interface SoundSettings {
  enabled: boolean;
  volume: number;
  kinds?: Partial<Record<string, boolean>>;
  quietHours?: QuietHours | null;
  buzz?: boolean;
}

export type BusyState = boolean | { call?: boolean; recording?: boolean };

export interface PlayOptions {
  /** True only when he caused it (a tap, a key, a voice command). Anything else plays nothing. */
  userCaused?: boolean;
  /** Ask for a light buzz with this one too (only where the buzz switch is on and the phone can). */
  buzz?: boolean;
}

export type PlayResult =
  | 'played' | 'buzzed' | 'not-user' | 'busy' | 'quiet-hours' | 'kind-off' | 'overlap' | 'off' | 'silent'
  | 'unavailable' | 'locked' | 'error';

/* The few pieces of Web Audio the player uses, typed here so a stand-in can take its place. */
export interface AudioParamLike {
  value: number;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
  exponentialRampToValueAtTime(v: number, t: number): unknown;
}
export interface AudioNodeLike { connect(dest: AudioNodeLike): unknown; disconnect?(): unknown }
export interface GainNodeLike extends AudioNodeLike { gain: AudioParamLike }
export interface OscillatorLike extends AudioNodeLike { type: string; frequency: AudioParamLike; start(t: number): unknown; stop(t: number): unknown }
export interface BufferLike { getChannelData(ch: number): Float32Array }
export interface BufferSourceLike extends AudioNodeLike { buffer: BufferLike | null; start(t: number): unknown; stop(t: number): unknown }
export interface FilterLike extends AudioNodeLike { type: string; frequency: AudioParamLike; Q: AudioParamLike }
export interface AudioContextLike {
  state: string;
  currentTime: number;
  sampleRate: number;
  destination: AudioNodeLike;
  resume(): Promise<unknown> | unknown;
  close?(): Promise<unknown> | unknown;
  createGain(): GainNodeLike;
  createOscillator(): OscillatorLike;
  createBuffer(channels: number, length: number, rate: number): BufferLike;
  createBufferSource(): BufferSourceLike;
  createBiquadFilter(): FilterLike;
}

export interface UnlockTarget {
  addEventListener(type: string, fn: () => void, opts?: unknown): void;
  removeEventListener(type: string, fn: () => void, opts?: unknown): void;
}

export interface SoundPlayerOptions {
  getSettings: () => SoundSettings;
  isBusy: () => BusyState;
  now: () => number;
  /** Makes the audio context. Default: the browser's AudioContext (null where there is none). */
  createContext?: () => AudioContextLike | null;
  /** Whether the page may start audio yet. Default: navigator.userActivation (true where the browser can't tell). */
  canStart?: () => boolean;
  /** Vibrates. Default: navigator.vibrate where the phone has it, else null (no buzz). */
  vibrate?: ((pattern: number[]) => unknown) | null;
  /** Where his first tap is heard to unlock audio. Default: document. null = don't listen. */
  unlockTarget?: UnlockTarget | null;
}

export interface SoundPlayer {
  play(kind: SoundKind, recipe: SoundRecipe, opts?: PlayOptions): PlayResult;
  /** Start (or resume) the audio. Safe to call any time; best from a tap handler. */
  unlock(): void;
  /** True once sounds can play. */
  readonly ready: boolean;
  dispose(): void;
}

/* ------------------------------------------------------------------------------------------------------- caps */

/** No sound lasts longer than this, whatever its recipe says (ms). */
export const MAX_RECIPE_MS = 700;
/** At most this many parts in one sound. */
export const MAX_PARTS = 6;
/** The loudest the whole sound ever gets (volume 1 lands here): quiet by nature. */
export const MAX_LOUDNESS = 0.22;
/** The default light buzz (ms). */
export const BUZZ_PATTERN: number[] = [12];
/** No buzz pattern runs longer than this in total (ms). */
export const MAX_BUZZ_MS = 60;
/** After a sound ends, a short gap before the next may start (ms), so two never run into each other. */
export const GAP_MS = 30;

const MIN_HZ = 20;
const MAX_HZ = 12000;
const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchend'];

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

/** The recipe as it will really play: capped in parts, length, pitch and loudness. */
export function clampRecipe(recipe: SoundRecipe): SoundRecipe {
  const parts: SoundPart[] = [];
  for (const p of (recipe?.parts ?? []).slice(0, MAX_PARTS)) {
    if (!p || (p.source !== 'tone' && p.source !== 'noise')) continue;
    const at = clamp(p.at ?? 0, 0, MAX_RECIPE_MS);
    const length = clamp(p.length, 0, MAX_RECIPE_MS - at);
    if (length <= 0) continue;
    const attack = clamp(p.attack ?? 4, 1, length);
    const release = clamp(p.release ?? length - attack, 1, Math.max(1, length - attack));
    const part: SoundPart = { source: p.source, at, length, attack, release, gain: clamp(p.gain ?? 1, 0, 1) };
    if (p.source === 'tone') {
      part.wave = p.wave && ['sine', 'triangle', 'square', 'sawtooth'].includes(p.wave) ? p.wave : 'sine';
      part.freq = clamp(p.freq ?? 440, MIN_HZ, MAX_HZ);
      if (p.freqEnd !== undefined) part.freqEnd = clamp(p.freqEnd, MIN_HZ, MAX_HZ);
    }
    if (p.filter && ['lowpass', 'highpass', 'bandpass'].includes(p.filter.type)) {
      part.filter = { type: p.filter.type, freq: clamp(p.filter.freq, MIN_HZ, MAX_HZ), q: clamp(p.filter.q ?? 1, 0.1, 30) };
    }
    parts.push(part);
  }
  const out: SoundRecipe = { parts };
  if (recipe?.name) out.name = recipe.name;
  if (recipe?.buzz) out.buzz = clampBuzz(recipe.buzz);
  return out;
}

function clampBuzz(pattern: number[]): number[] {
  const out: number[] = [];
  let total = 0;
  for (const v of pattern.slice(0, 5)) {
    const ms = clamp(v, 0, MAX_BUZZ_MS - total);
    if (ms <= 0) break;
    out.push(Math.round(ms));
    total += ms;
  }
  return out;
}

/** How long the recipe lasts once capped (ms). */
export function recipeLength(recipe: SoundRecipe): number {
  return clampRecipe(recipe).parts.reduce((m, p) => Math.max(m, (p.at ?? 0) + p.length), 0);
}

/** What is wrong with a recipe, in plain words (empty = fine). A skin's sound set can be checked with it. */
export function soundRecipeErrors(recipe: unknown): string[] {
  const errs: string[] = [];
  const r = recipe as SoundRecipe | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.parts)) return ['a sound needs a list of parts'];
  if (r.parts.length === 0) errs.push('a sound needs at least one part');
  if (r.parts.length > MAX_PARTS) errs.push(`a sound has at most ${MAX_PARTS} parts (this one has ${r.parts.length})`);
  r.parts.forEach((p, i) => {
    const n = `part ${i + 1}`;
    if (!p || (p.source !== 'tone' && p.source !== 'noise')) { errs.push(`${n}: source must be tone or noise`); return; }
    if (!(p.length > 0)) errs.push(`${n}: needs a length in ms above 0`);
    if ((p.at ?? 0) + (p.length || 0) > MAX_RECIPE_MS) errs.push(`${n}: ends after ${MAX_RECIPE_MS} ms, the longest a sound may be`);
    if (p.gain !== undefined && !(p.gain >= 0 && p.gain <= 1)) errs.push(`${n}: loudness must be between 0 and 1`);
    if (p.source === 'tone' && p.freq !== undefined && !(p.freq >= MIN_HZ && p.freq <= MAX_HZ)) errs.push(`${n}: pitch must be ${MIN_HZ} to ${MAX_HZ} Hz`);
    if (p.freqEnd !== undefined && !(p.freqEnd >= MIN_HZ && p.freqEnd <= MAX_HZ)) errs.push(`${n}: end pitch must be ${MIN_HZ} to ${MAX_HZ} Hz`);
    if (p.wave !== undefined && !['sine', 'triangle', 'square', 'sawtooth'].includes(p.wave)) errs.push(`${n}: wave must be sine, triangle, square or sawtooth`);
    if (p.filter && !['lowpass', 'highpass', 'bandpass'].includes(p.filter.type)) errs.push(`${n}: filter must be lowpass, highpass or bandpass`);
  });
  if (r.buzz !== undefined && (!Array.isArray(r.buzz) || r.buzz.some((v) => !(v >= 0)))) errs.push('buzz must be a list of ms');
  return errs;
}

/* ------------------------------------------------------------------------------------------------ quiet hours */

function minutesOf(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** True when the moment (ms, read in local time) falls inside the quiet hours; the hours may cross midnight. */
export function inQuietHours(at: number, hours: QuietHours | null | undefined): boolean {
  if (!hours) return false;
  const from = minutesOf(hours.from);
  const to = minutesOf(hours.to);
  if (from === null || to === null || from === to) return false;
  const d = new Date(at);
  const t = d.getHours() * 60 + d.getMinutes();
  return from < to ? t >= from && t < to : t >= from || t < to;
}

function isBusyNow(b: BusyState): boolean {
  if (typeof b === 'boolean') return b;
  return !!(b && (b.call || b.recording));
}

/* ------------------------------------------------------------------------------------------------- defaults */

const g = globalThis as unknown as {
  AudioContext?: new () => AudioContextLike;
  webkitAudioContext?: new () => AudioContextLike;
  navigator?: { vibrate?: (p: number[]) => boolean; userActivation?: { hasBeenActive?: boolean } };
  document?: UnlockTarget;
};

function defaultCreateContext(): AudioContextLike | null {
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  return Ctor ? new Ctor() : null;
}
function defaultCanStart(): boolean {
  const ua = g.navigator?.userActivation;
  return ua && typeof ua.hasBeenActive === 'boolean' ? ua.hasBeenActive : true;
}
function defaultVibrate(): ((p: number[]) => unknown) | null {
  const nav = g.navigator;
  return nav && typeof nav.vibrate === 'function' ? (p: number[]) => nav.vibrate!.call(nav, p) : null;
}

/* ---------------------------------------------------------------------------------------------------- player */

export function createSoundPlayer(opts: SoundPlayerOptions): SoundPlayer {
  const makeContext = opts.createContext ?? defaultCreateContext;
  const canStart = opts.canStart ?? (opts.createContext ? () => true : defaultCanStart);
  const vibrate = opts.vibrate === undefined ? defaultVibrate() : opts.vibrate;
  const target = opts.unlockTarget === undefined ? g.document ?? null : opts.unlockTarget;

  let ctx: AudioContextLike | null = null;
  let unsupported = false;
  let noise: BufferLike | null = null;
  let busyUntil = -Infinity;
  let listening = false;
  let disposed = false;

  const safe = <T>(fn: () => T): T | undefined => { try { return fn(); } catch { return undefined; } };
  const quietPromise = (v: unknown) => { if (v && typeof (v as Promise<unknown>).then === 'function') (v as Promise<unknown>).then(onResumed, () => {}); };

  function onResumed() { if (ctx && ctx.state === 'running') stopListening(); }
  function onGesture() { unlock(); }
  function startListening() {
    if (listening || !target || disposed) return;
    listening = true;
    for (const t of UNLOCK_EVENTS) safe(() => target.addEventListener(t, onGesture, { capture: true, passive: true }));
  }
  function stopListening() {
    if (!listening || !target) return;
    listening = false;
    for (const t of UNLOCK_EVENTS) safe(() => target.removeEventListener(t, onGesture, { capture: true }));
  }

  /** Make the context if allowed; try to resume it. Returns it only when it is running. */
  function ensure(fromGesture: boolean): AudioContextLike | 'unavailable' | 'locked' | 'error' {
    if (disposed || unsupported) return 'unavailable';
    if (!ctx) {
      if (!fromGesture && !safe(canStart)) { startListening(); return 'locked'; }
      let made: AudioContextLike | null | undefined;
      try { made = makeContext(); } catch { startListening(); return 'error'; }
      if (!made) { unsupported = true; stopListening(); return 'unavailable'; }
      ctx = made;
    }
    if (ctx.state === 'running') { stopListening(); return ctx; }
    if (ctx.state === 'closed') { ctx = null; noise = null; startListening(); return 'locked'; }
    try { quietPromise(ctx.resume()); } catch { /* not allowed yet */ }
    if ((ctx.state as string) === 'running') { stopListening(); return ctx; }
    startListening();
    return 'locked';
  }

  function unlock() { ensure(true); }

  function noiseBuffer(c: AudioContextLike): BufferLike {
    if (noise) return noise;
    const len = Math.max(1, Math.ceil((c.sampleRate * MAX_RECIPE_MS) / 1000));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    let seed = 0x2f6b3a1d; // a fixed, made-up seed: the same hiss every time, nothing recorded
    for (let i = 0; i < data.length; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      data[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
    }
    noise = buf;
    return buf;
  }

  function render(c: AudioContextLike, recipe: SoundRecipe, volume: number): void {
    const t0 = c.currentTime + 0.005;
    const master = c.createGain();
    master.gain.setValueAtTime(clamp(volume, 0, 1) * MAX_LOUDNESS, t0);
    master.connect(c.destination);
    const share = 1 / Math.max(1, Math.min(recipe.parts.length, 3)); // a few parts together never add up louder
    for (const p of recipe.parts) {
      const start = t0 + (p.at ?? 0) / 1000;
      const len = p.length / 1000;
      const end = start + len;
      const peak = Math.max(0.0001, (p.gain ?? 1) * share);
      const env = c.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(peak, start + (p.attack ?? 4) / 1000);
      env.gain.setValueAtTime(peak, Math.max(start + (p.attack ?? 4) / 1000, end - (p.release ?? 1) / 1000));
      env.gain.exponentialRampToValueAtTime(0.0001, end);
      let src: OscillatorLike | BufferSourceLike;
      if (p.source === 'tone') {
        const o = c.createOscillator();
        o.type = p.wave ?? 'sine';
        o.frequency.setValueAtTime(p.freq ?? 440, start);
        if (p.freqEnd !== undefined) o.frequency.exponentialRampToValueAtTime(p.freqEnd, end);
        src = o;
      } else {
        const b = c.createBufferSource();
        b.buffer = noiseBuffer(c);
        src = b;
      }
      let head: AudioNodeLike = src;
      if (p.filter) {
        const f = c.createBiquadFilter();
        f.type = p.filter.type;
        f.frequency.setValueAtTime(p.filter.freq, start);
        f.Q.setValueAtTime(p.filter.q ?? 1, start);
        head.connect(f);
        head = f;
      }
      head.connect(env);
      env.connect(master);
      src.start(start);
      src.stop(end + 0.01);
    }
  }

  /** Buzz once; returns how long it runs (ms), 0 when it could not. */
  function buzz(recipe: SoundRecipe): number {
    if (!vibrate) return 0;
    const pattern = recipe.buzz && recipe.buzz.length ? recipe.buzz : BUZZ_PATTERN;
    try { return vibrate(pattern) === false ? 0 : pattern.reduce((a, b) => a + b, 0); } catch { return 0; }
  }

  function play(kind: SoundKind, recipe: SoundRecipe, po: PlayOptions = {}): PlayResult {
    try {
      if (disposed) return 'unavailable';
      if (po.userCaused !== true) return 'not-user';
      if (isBusyNow(safe(opts.isBusy) ?? false)) return 'busy';
      const s = safe(opts.getSettings);
      if (!s) return 'off';
      const at = safe(opts.now) ?? Date.now();
      if (inQuietHours(at, s.quietHours)) return 'quiet-hours';
      if (s.kinds && s.kinds[kind] === false) return 'kind-off';
      if (at < busyUntil) return 'overlap';

      const shaped = clampRecipe(recipe);
      const wantBuzz = po.buzz === true && s.buzz === true;
      const soundOn = s.enabled === true && shaped.parts.length > 0;
      const loud = clamp(Number(s.volume), 0, 1) > 0;

      if (!soundOn || !loud) {
        const ms = wantBuzz ? buzz(shaped) : 0;
        if (ms > 0) { busyUntil = at + ms + GAP_MS; return 'buzzed'; }
        return s.enabled === true && !loud ? 'silent' : 'off';
      }

      const c = ensure(false);
      if (typeof c === 'string') {
        const ms = wantBuzz ? buzz(shaped) : 0;
        if (ms > 0) { busyUntil = at + ms + GAP_MS; return 'buzzed'; }
        return c;
      }
      // Held before the audio starts: if starting fails half way, a part that did start is never layered over.
      busyUntil = at + recipeLength(shaped) + GAP_MS;
      try { render(c, shaped, Number(s.volume)); } catch { return 'error'; }
      if (wantBuzz) buzz(shaped);
      return 'played';
    } catch {
      return 'error';
    }
  }

  return {
    play,
    unlock,
    get ready() { return !!ctx && ctx.state === 'running' && !disposed; },
    dispose() {
      disposed = true;
      stopListening();
      const c = ctx;
      ctx = null;
      if (c?.close) { try { quietPromise(c.close()); } catch { /* already gone */ } }
    },
  };
}
