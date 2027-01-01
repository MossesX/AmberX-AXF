/**
 * Sound player (framework/libs/polish/sound-player.ts), on a stand-in audio (no browser needed):
 *
 *   npx -y tsx framework/libs/polish/sound-player.test.ts
 *
 * Each rule one by one: never two at once, never when he did not cause it, never in a voice call or a recording,
 * quiet hours (also across midnight), a kind switched off, the one switch off, volume (scaled under the cap, 0 silent);
 * recipes are capped in length, parts and loudness; no audio support, audio not unlocked yet and audio that throws
 * never throw and never write to the console, and sound starts after his first tap; the buzz goes only with its own
 * switch on, only when asked, and only where the phone can.
 */
import {
  BUZZ_PATTERN, GAP_MS, MAX_LOUDNESS, MAX_PARTS, MAX_RECIPE_MS, SOUND_KINDS, clampRecipe, createSoundPlayer,
  inQuietHours, recipeLength, soundRecipeErrors,
  type AudioContextLike, type BusyState, type SoundPlayerOptions, type SoundRecipe, type SoundSettings, type UnlockTarget,
} from './sound-player';

/* --------------------------------------------------------------------------------------------- tiny harness */

/* Node is reached through globalThis, so this file type-checks inside an app that bakes the framework. */
const proc = (globalThis as unknown as { process: { stdout: { write(s: string): void }; exit(code: number): never } }).process;

let failed = 0;
let passed = 0;
function ok(cond: unknown, what: string) {
  if (cond) passed++;
  else { failed++; proc.stdout.write(`FAIL ${what}\n`); }
}
function eq<T>(a: T, b: T, what: string) { ok(a === b, `${what} (got ${String(a)}, want ${String(b)})`); }

/* ------------------------------------------------------------------------------------------- stand-in audio */

class FParam {
  value = 0;
  calls: Array<[string, number, number]> = [];
  setValueAtTime(v: number, t: number) { this.calls.push(['set', v, t]); this.value = v; }
  linearRampToValueAtTime(v: number, t: number) { this.calls.push(['lin', v, t]); }
  exponentialRampToValueAtTime(v: number, t: number) { this.calls.push(['exp', v, t]); }
}
class FNode { to: FNode[] = []; connect(d: FNode) { this.to.push(d); return d; } disconnect() {} }
class FGain extends FNode { gain = new FParam(); }
class FOsc extends FNode { type = 'sine'; frequency = new FParam(); started = -1; stopped = -1; start(t: number) { this.started = t; } stop(t: number) { this.stopped = t; } }
class FSrc extends FNode { buffer: unknown = null; started = -1; stopped = -1; start(t: number) { this.started = t; } stop(t: number) { this.stopped = t; } }
class FFilter extends FNode { type = 'lowpass'; frequency = new FParam(); Q = new FParam(); }
class FCtx {
  state: string;
  currentTime = 0;
  sampleRate = 8000;
  destination = new FNode();
  gains: FGain[] = [];
  oscs: FOsc[] = [];
  srcs: FSrc[] = [];
  filters: FFilter[] = [];
  resumes = 0;
  allowResume: boolean;
  constructor(state = 'running', allowResume = true) { this.state = state; this.allowResume = allowResume; }
  resume() { this.resumes++; if (this.allowResume) this.state = 'running'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
  createGain() { const n = new FGain(); this.gains.push(n); return n; }
  createOscillator() { const n = new FOsc(); this.oscs.push(n); return n; }
  createBuffer(_c: number, len: number) { const d = new Float32Array(len); return { getChannelData: () => d }; }
  createBufferSource() { const n = new FSrc(); this.srcs.push(n); return n; }
  createBiquadFilter() { const n = new FFilter(); this.filters.push(n); return n; }
  /** Sounds started = master gains made. */
  get sounds() { return this.gains.filter((g) => g.to.includes(this.destination)).length; }
  get masterGain() { const m = this.gains.filter((g) => g.to.includes(this.destination)); return m[m.length - 1]?.gain.calls[0]?.[1] ?? -1; }
}
class FTarget implements UnlockTarget {
  fns = new Map<string, Set<() => void>>();
  addEventListener(t: string, fn: () => void) { if (!this.fns.has(t)) this.fns.set(t, new Set()); this.fns.get(t)!.add(fn); }
  removeEventListener(t: string, fn: () => void) { this.fns.get(t)?.delete(fn); }
  fire(t: string) { for (const fn of [...(this.fns.get(t) ?? [])]) fn(); }
  get count() { let n = 0; for (const s of this.fns.values()) n += s.size; return n; }
}

const CLICK: SoundRecipe = { name: 'click', parts: [{ source: 'tone', wave: 'triangle', freq: 880, freqEnd: 660, length: 60, attack: 3, release: 50, gain: 0.8 }] };
const WHOOSH: SoundRecipe = { parts: [{ source: 'noise', length: 120, gain: 0.5, filter: { type: 'bandpass', freq: 1800, q: 2 } }, { source: 'tone', freq: 520, at: 40, length: 80 }] };

function rig(over: Partial<SoundSettings> = {}, more: Partial<SoundPlayerOptions> & { busy?: BusyState; at?: number; ctx?: FCtx | null } = {}) {
  const settings: SoundSettings = { enabled: true, volume: 1, kinds: {}, quietHours: null, buzz: false, ...over };
  const state = { busy: more.busy ?? (false as BusyState), at: more.at ?? new Date(2027, 0, 1, 12, 0).getTime() };
  const ctx = more.ctx === undefined ? new FCtx() : more.ctx;
  const buzzes: number[][] = [];
  const target = new FTarget();
  const player = createSoundPlayer({
    getSettings: () => settings,
    isBusy: () => state.busy,
    now: () => state.at,
    createContext: () => ctx as unknown as AudioContextLike | null,
    vibrate: (p) => { buzzes.push(p); return true; },
    unlockTarget: target,
    ...more,
  });
  return { player, settings, state, ctx: ctx as FCtx, buzzes, target };
}

/* Nothing may ever reach the console. */
const spoken: string[] = [];
for (const k of ['error', 'warn', 'log', 'info'] as const) {
  const orig = console[k];
  console[k] = (...a: unknown[]) => { spoken.push(`${k}: ${a.map(String).join(' ')}`); if (k === 'error') orig(...a); };
}

/* --------------------------------------------------------------------------------------------------- cases */

async function main() {
// It plays, with the browser's audio, from a recipe.
{
  const r = rig();
  eq(r.player.play('done', CLICK, { userCaused: true }), 'played', 'a user-caused sound plays');
  eq(r.ctx.oscs.length, 1, 'a tone part makes one oscillator');
  eq(r.ctx.oscs[0]!.type, 'triangle', 'the wave comes from the recipe');
  ok(r.ctx.oscs[0]!.frequency.calls.some((c) => c[0] === 'exp' && c[1] === 660), 'the pitch glides to freqEnd');
  ok(r.ctx.oscs[0]!.stopped > r.ctx.oscs[0]!.started, 'the tone stops after it starts');
  ok(r.player.ready, 'ready once running');
  const w = rig();
  eq(w.player.play('window-open', WHOOSH, { userCaused: true }), 'played', 'noise + tone plays');
  eq(w.ctx.srcs.length, 1, 'a noise part makes one buffer source');
  eq(w.ctx.filters.length, 1, 'the filter is made');
  eq(w.ctx.filters[0]!.type, 'bandpass', 'filter type from the recipe');
  ok(SOUND_KINDS.includes('removed') && SOUND_KINDS.length === 7, 'the seven kinds are named');
}

// Never two at once: a new one while one plays is dropped, never layered.
{
  const r = rig();
  eq(r.player.play('switch', CLICK, { userCaused: true }), 'played', 'first plays');
  r.state.at += 20;
  eq(r.player.play('done', CLICK, { userCaused: true }), 'overlap', 'second while the first plays is dropped');
  eq(r.ctx.sounds, 1, 'only one sound ever started');
  r.state.at += recipeLength(CLICK) + GAP_MS;
  eq(r.player.play('done', CLICK, { userCaused: true }), 'played', 'after it ends the next plays');
  eq(r.ctx.sounds, 2, 'two sounds, one after the other');
}

// Never for a live update he did not cause.
{
  const r = rig();
  eq(r.player.play('notice', CLICK, { userCaused: false }), 'not-user', 'userCaused false plays nothing');
  eq(r.player.play('notice', CLICK), 'not-user', 'userCaused left out plays nothing');
  eq(r.player.play('notice', CLICK, { userCaused: false, buzz: true }), 'not-user', 'and no buzz either');
  eq(r.ctx.sounds, 0, 'no sound started');
  eq(r.buzzes.length, 0, 'no buzz');
}

// Never while a voice call or a recording is going.
{
  const call = rig({ buzz: true }, { busy: { call: true } });
  eq(call.player.play('done', CLICK, { userCaused: true, buzz: true }), 'busy', 'voice call: nothing');
  const rec = rig({}, { busy: { recording: true } });
  eq(rec.player.play('done', CLICK, { userCaused: true }), 'busy', 'recording: nothing');
  const bool = rig({}, { busy: true });
  eq(bool.player.play('done', CLICK, { userCaused: true }), 'busy', 'isBusy() true: nothing');
  eq(call.ctx.sounds + rec.ctx.sounds + bool.ctx.sounds, 0, 'no sound in any');
  eq(call.buzzes.length, 0, 'no buzz in a call');
  rec.state.busy = { recording: false, call: false };
  eq(rec.player.play('done', CLICK, { userCaused: true }), 'played', 'plays again once the recording ends');
}

// Quiet hours, also across midnight.
{
  const hours = { from: '22:00', to: '07:00' };
  const at = (h: number, m = 0) => new Date(2027, 0, 1, h, m).getTime();
  ok(inQuietHours(at(23, 30), hours), '23:30 is inside 22:00-07:00');
  ok(inQuietHours(at(0, 15), hours), '00:15 is inside (after midnight)');
  ok(inQuietHours(at(6, 59), hours), '06:59 is inside');
  ok(!inQuietHours(at(7, 0), hours), '07:00 is outside (end is open)');
  ok(!inQuietHours(at(12, 0), hours), 'noon is outside');
  ok(inQuietHours(at(22, 0), hours), '22:00 is inside');
  ok(inQuietHours(at(13, 0), { from: '12:30', to: '14:00' }), 'daytime hours work');
  ok(!inQuietHours(at(15, 0), { from: '12:30', to: '14:00' }), 'outside daytime hours');
  ok(!inQuietHours(at(3, 0), null), 'no hours: never quiet');
  ok(!inQuietHours(at(3, 0), { from: '08:00', to: '08:00' }), 'from == to: no quiet hours');
  ok(!inQuietHours(at(3, 0), { from: 'bad', to: '07:00' }), 'bad hours: never quiet, no throw');
  const r = rig({ quietHours: hours, buzz: true }, { at: at(1, 0) });
  eq(r.player.play('done', CLICK, { userCaused: true, buzz: true }), 'quiet-hours', 'at night nothing plays');
  eq(r.buzzes.length, 0, 'and nothing buzzes');
  r.state.at = at(9, 0);
  eq(r.player.play('done', CLICK, { userCaused: true }), 'played', 'in the morning it plays');
}

// A kind switched off plays nothing; the others still do.
{
  const r = rig({ kinds: { removed: false, done: true } });
  eq(r.player.play('removed', CLICK, { userCaused: true }), 'kind-off', 'kind off: nothing');
  eq(r.player.play('done', CLICK, { userCaused: true }), 'played', 'a kind on plays');
  const u = rig({ kinds: {} });
  eq(u.player.play('failed', CLICK, { userCaused: true }), 'played', 'a kind not listed is on');
}

// The one switch off plays nothing.
{
  const r = rig({ enabled: false });
  eq(r.player.play('done', CLICK, { userCaused: true }), 'off', 'all off: nothing');
  eq(r.player.play('done', CLICK, { userCaused: true, buzz: true }), 'off', 'all off, buzz switch off: nothing');
  eq(r.ctx.sounds, 0, 'no sound started');
  eq(r.buzzes.length, 0, 'no buzz');
}

// Volume: scaled under the cap; 0 is silent.
{
  const full = rig({ volume: 1 });
  full.player.play('done', CLICK, { userCaused: true });
  eq(full.ctx.masterGain, MAX_LOUDNESS, 'volume 1 = the loudness cap');
  const half = rig({ volume: 0.5 });
  half.player.play('done', CLICK, { userCaused: true });
  ok(Math.abs(half.ctx.masterGain - MAX_LOUDNESS / 2) < 1e-9, 'volume 0.5 = half the cap');
  const loud = rig({ volume: 9 });
  loud.player.play('done', CLICK, { userCaused: true });
  eq(loud.ctx.masterGain, MAX_LOUDNESS, 'volume above 1 is held at the cap');
  const zero = rig({ volume: 0 });
  eq(zero.player.play('done', CLICK, { userCaused: true }), 'silent', 'volume 0: silent');
  eq(zero.ctx.sounds, 0, 'volume 0 starts no sound');
  const nan = rig({ volume: Number.NaN });
  eq(nan.player.play('done', CLICK, { userCaused: true }), 'silent', 'a bad volume is silent, no throw');
  ok(MAX_LOUDNESS <= 0.3, 'the cap is quiet');
}

// Recipes are capped: length, parts, loudness, pitch.
{
  const long: SoundRecipe = { parts: Array.from({ length: 10 }, (_, i) => ({ source: 'tone' as const, freq: 99999, at: i * 200, length: 5000, gain: 7 })) };
  const c = clampRecipe(long);
  ok(c.parts.length <= MAX_PARTS, 'at most MAX_PARTS parts');
  ok(recipeLength(long) <= MAX_RECIPE_MS, 'never longer than MAX_RECIPE_MS');
  ok(c.parts.every((p) => (p.gain ?? 0) <= 1 && (p.freq ?? 0) <= 12000), 'gain and pitch held in range');
  const r = rig();
  r.player.play('done', long, { userCaused: true });
  const lastStop = Math.max(...r.ctx.oscs.map((o) => o.stopped));
  ok(lastStop <= MAX_RECIPE_MS / 1000 + 0.05, 'what really plays stops inside the cap');
  ok(soundRecipeErrors(long).length > 0, 'the checker names what is wrong');
  eq(soundRecipeErrors(CLICK).length, 0, 'a good recipe has no errors');
  eq(soundRecipeErrors(WHOOSH).length, 0, 'noise + filter recipe has no errors');
  ok(soundRecipeErrors(null).length === 1 && soundRecipeErrors({}).length === 1, 'no parts is an error');
  const empty = rig();
  eq(empty.player.play('done', { parts: [] }, { userCaused: true }), 'off', 'an empty recipe plays nothing');
  eq(empty.player.play('done', null as unknown as SoundRecipe, { userCaused: true }), 'off', 'a missing recipe plays nothing, no throw');
}

// No audio support: nothing breaks.
{
  const r = rig({ buzz: true }, { ctx: null });
  let threw = false;
  try {
    eq(r.player.play('done', CLICK, { userCaused: true }), 'unavailable', 'no audio: unavailable');
    eq(r.player.play('done', CLICK, { userCaused: true, buzz: true }), 'buzzed', 'no audio: the buzz still goes');
    r.player.unlock();
  } catch { threw = true; }
  ok(!threw, 'no audio support does not throw');
  ok(!r.player.ready, 'not ready without audio');
  // The real default (no AudioContext in Node) does not throw either.
  const real = createSoundPlayer({ getSettings: () => ({ enabled: true, volume: 1 }), isBusy: () => false, now: () => 0 });
  let t2 = false;
  try { eq(real.play('done', CLICK, { userCaused: true, buzz: true }), 'unavailable', 'the default in a place with no audio'); real.dispose(); } catch { t2 = true; }
  ok(!t2, 'the default player in Node does not throw');
  // Context factory that throws, a context whose nodes throw, settings that throw.
  const bad = createSoundPlayer({ getSettings: () => ({ enabled: true, volume: 1 }), isBusy: () => false, now: () => 0, createContext: () => { throw new Error('nope'); }, unlockTarget: null });
  eq(bad.play('done', CLICK, { userCaused: true }), 'error', 'a context that fails to start: error, no throw');
  const broken = new FCtx();
  (broken as unknown as { createGain: () => never }).createGain = () => { throw new Error('boom'); };
  const b2 = rig({}, { ctx: broken });
  eq(b2.player.play('done', CLICK, { userCaused: true }), 'error', 'audio that throws while starting: error, no throw');
  const b3 = createSoundPlayer({ getSettings: () => { throw new Error('x'); }, isBusy: () => { throw new Error('y'); }, now: () => 0, createContext: () => new FCtx() as unknown as AudioContextLike, unlockTarget: null });
  eq(b3.play('done', CLICK, { userCaused: true }), 'off', 'settings that throw: nothing plays, no throw');
}

// Audio not unlocked yet: nothing breaks; after his first tap it works.
{
  const locked = new FCtx('suspended', false);
  const r = rig({}, { ctx: locked });
  eq(r.player.play('done', CLICK, { userCaused: true }), 'locked', 'suspended audio: locked');
  eq(locked.sounds, 0, 'nothing scheduled while locked');
  ok(r.target.count > 0, 'listens for his first tap');
  locked.allowResume = true; // the browser allows audio during a tap
  r.target.fire('pointerdown');
  ok(r.player.ready, 'the first tap unlocks it');
  await Promise.resolve(); await Promise.resolve();
  eq(r.target.count, 0, 'stops listening once unlocked');
  eq(r.player.play('done', CLICK, { userCaused: true }), 'played', 'after the tap it plays');
  // The browser says no tap yet: the context is not even made until the tap.
  let made = 0;
  const gate = { active: false };
  const t = new FTarget();
  const p = createSoundPlayer({
    getSettings: () => ({ enabled: true, volume: 1 }), isBusy: () => false, now: () => 0,
    createContext: () => { made++; return new FCtx('suspended') as unknown as AudioContextLike; },
    canStart: () => gate.active, unlockTarget: t, vibrate: null,
  });
  eq(p.play('done', CLICK, { userCaused: true }), 'locked', 'no tap yet: locked');
  eq(made, 0, 'no audio context made before a tap (no browser warning)');
  gate.active = true;
  t.fire('keydown');
  eq(made, 1, 'a key press makes it');
  ok(p.ready, 'and resumes it');
  eq(p.play('done', CLICK, { userCaused: true }), 'played', 'then it plays');
  p.dispose();
  ok(!p.ready, 'disposed: not ready');
  eq(p.play('done', CLICK, { userCaused: true }), 'unavailable', 'disposed: nothing, no throw');
}

// Buzz: only with its switch on, only when asked, only where the phone can.
{
  const off = rig({ buzz: false });
  off.player.play('done', CLICK, { userCaused: true, buzz: true });
  eq(off.buzzes.length, 0, 'buzz switch off: no buzz');
  const on = rig({ buzz: true });
  on.player.play('done', CLICK, { userCaused: true, buzz: true });
  eq(on.buzzes.length, 1, 'buzz switch on and asked: one buzz');
  eq(JSON.stringify(on.buzzes[0]), JSON.stringify(BUZZ_PATTERN), 'the default light buzz');
  const notAsked = rig({ buzz: true });
  notAsked.player.play('switch', CLICK, { userCaused: true });
  eq(notAsked.buzzes.length, 0, 'not asked for this kind: no buzz');
  const own = rig({ buzz: true });
  own.player.play('failed', { ...CLICK, buzz: [20, 30, 20, 500] }, { userCaused: true, buzz: true });
  ok((own.buzzes[0] ?? []).reduce((a, b) => a + b, 0) <= 60, 'a recipe buzz is capped short');
  const muted = rig({ enabled: false, buzz: true });
  eq(muted.player.play('done', CLICK, { userCaused: true, buzz: true }), 'buzzed', 'sounds muted, buzz on: buzz alone');
  eq(muted.ctx.sounds, 0, 'and no sound');
  const cant = rig({ buzz: true }, { vibrate: null });
  let threw = false;
  try { eq(cant.player.play('done', CLICK, { userCaused: true, buzz: true }), 'played', 'no vibration: the sound still plays'); } catch { threw = true; }
  ok(!threw, 'no vibration support does not throw');
  const mutedCant = rig({ enabled: false, buzz: true }, { vibrate: null });
  eq(mutedCant.player.play('done', CLICK, { userCaused: true, buzz: true }), 'off', 'muted and cannot buzz: nothing');
  const throws = rig({ buzz: true }, { vibrate: () => { throw new Error('denied'); } });
  eq(throws.player.play('done', CLICK, { userCaused: true, buzz: true }), 'played', 'a vibrate that throws: sound still plays, no throw');
}

}

main().then(() => {
eq(spoken.length, 0, `nothing written to the console (${spoken.join(' | ')})`);

proc.stdout.write(`sound-player: ${passed} passed, ${failed} failed\n`);
if (failed) proc.exit(1);
}, (e) => { proc.stdout.write(`FAIL threw: ${String(e)}\n`); proc.exit(1); });
