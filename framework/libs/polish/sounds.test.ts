/**
 * The little sounds (framework/libs/polish/sounds.ts, sound-sets.ts), on a stand-in audio (no browser needed):
 *
 *   npx -y tsx framework/libs/polish/sounds.test.ts
 *
 * Every skin has a set under its own id with all seven kinds, and "middle" exists; every recipe is inside the
 * player's length and loudness caps; a signal plays the current skin's recipe; not user caused plays nothing; a kind
 * switched off plays nothing; the one switch off plays nothing; during a voice call or a recording nothing plays;
 * inside quiet hours nothing plays; no audio support breaks nothing; the buzz goes only with its switch on; a skin
 * change changes the set; an app's manifest turns a sound down or off and cannot bring its own.
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { MAX_LOUDNESS, MAX_PARTS, MAX_RECIPE_MS, clampRecipe, recipeLength, soundRecipeErrors, type AudioContextLike } from './sound-player';
import { SOUND_BUZZ_KINDS, SOUND_SETS, SOUND_SET_IDS, hasSoundSet, recipeFor, soundSet } from './sound-sets';
import {
  SIGNAL_EVENT, SOUND_PIECES, createSounds, setSoundSkin, setSoundsBusy, setSoundsBusyFromListeners, skinLoudness, soundsBusy,
  type SoundSkin,
} from './sounds';
import { POLISH_PREFS_DEFAULTS, normalizePolishPrefs, type PolishPrefs } from './prefs';
import { SIGNAL_KINDS, signal } from './signals';
import { appPolishProblems, getPiece, setPolish } from './index';
import { POLISH_SOUND_SET } from './tokens';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const proc = (globalThis as any).process;
let failed = 0;
let passed = 0;
function ok(cond: unknown, what: string) { if (cond) passed++; else { failed++; proc.stdout.write(`FAIL ${what}\n`); } }
function eq<T>(a: T, b: T, what: string) { ok(a === b, `${what} (got ${String(a)}, want ${String(b)})`); }

/* ------------------------------------------------------------------------------------------- stand-in audio */

class FParam { value = 0; first = -1; setValueAtTime(v: number) { if (this.first < 0) this.first = v; this.value = v; } linearRampToValueAtTime() {} exponentialRampToValueAtTime() {} }
class FNode { to: FNode[] = []; connect(d: FNode) { this.to.push(d); return d; } disconnect() {} }
class FGain extends FNode { gain = new FParam(); }
class FOsc extends FNode { type = 'sine'; frequency = new FParam(); start() {} stop() {} }
class FSrc extends FNode { buffer: unknown = null; start() {} stop() {} }
class FFilter extends FNode { type = 'lowpass'; frequency = new FParam(); Q = new FParam(); }
class FCtx {
  state = 'running'; currentTime = 0; sampleRate = 8000; destination = new FNode();
  gains: FGain[] = []; oscs: FOsc[] = [];
  resume() { return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
  createGain() { const n = new FGain(); this.gains.push(n); return n; }
  createOscillator() { const n = new FOsc(); this.oscs.push(n); return n; }
  createBuffer(_c: number, len: number) { const d = new Float32Array(len); return { getChannelData: () => d }; }
  createBufferSource() { return new FSrc(); }
  createBiquadFilter() { return new FFilter(); }
  get sounds() { return this.gains.filter((g) => g.to.includes(this.destination)).length; }
  /** the pitches of the last sound's tones, in order */
  freqs(from: number) { return this.oscs.slice(from).map((o) => o.frequency.first); }
}

const NOON = new Date(2027, 0, 1, 12, 0).getTime();

function rig(o: { prefs?: Partial<PolishPrefs>; skin?: SoundSkin; manifest?: unknown; ctx?: FCtx | null; vibrate?: boolean } = {}) {
  const state = { prefs: normalizePolishPrefs({ ...POLISH_PREFS_DEFAULTS, ...o.prefs }), skin: o.skin ?? { set: POLISH_SOUND_SET, volume: 0.5, level: 1 }, manifest: o.manifest ?? null, at: NOON, busy: { call: false, recording: false } };
  const ctx = o.ctx === undefined ? new FCtx() : o.ctx;
  const buzzes: number[][] = [];
  const sounds = createSounds({
    prefs: () => state.prefs,
    skin: () => state.skin,
    manifest: () => state.manifest,
    isBusy: () => state.busy,
    rootOn: () => true,
    events: null,
    player: {
      createContext: () => ctx as unknown as AudioContextLike | null,
      vibrate: o.vibrate === false ? null : (p) => { buzzes.push(p); return true; },
      unlockTarget: null,
    },
    now: () => state.at,
  });
  /** move the clock past any sound still going */
  const later = () => { state.at += 2000; };
  return { sounds, state, ctx: ctx as FCtx, buzzes, later };
}

/* Nothing may ever reach the console. */
const spoken: string[] = [];
for (const k of ['error', 'warn', 'log', 'info'] as const) {
  const orig = console[k];
  console[k] = (...a: unknown[]) => { spoken.push(`${k}: ${a.map(String).join(' ')}`); if (k === 'error') orig(...a); };
}

async function main(): Promise<void> {
  const fs = await import('node:' + 'fs');
  const path = await import('node:' + 'path');
  const url = await import('node:' + 'url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const fw = path.join(here, '..', '..');
  const skinDir = path.join(fw, 'assets', 'skin');
  const skins = (fs.readdirSync(skinDir) as string[]).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(skinDir, f), 'utf8')));
  const presets: string[] = JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8')).skins.presets;

  // Every skin has a set under its own id, with all seven kinds; "middle" exists.
  ok(hasSoundSet('middle') && SOUND_SET_IDS[0] === 'middle', 'the set "middle" exists, first');
  ok(skins.length >= presets.length && presets.length > 0, 'the skins library has skins to check');
  for (const s of skins) ok(hasSoundSet(s.id), `skin "${s.id}" has a sound set under its own id`);
  for (const id of presets) ok(hasSoundSet(id), `preset "${id}" has a sound set`);
  for (const id of SOUND_SET_IDS) ok(id === 'middle' || skins.some((s) => s.id === id), `set "${id}" belongs to a skin there is`);
  for (const set of Object.values(SOUND_SETS)) {
    eq(Object.keys(set.recipes).sort().join(','), [...SIGNAL_KINDS].sort().join(','), `set "${set.id}" holds one recipe for each of the seven kinds`);
  }

  // Every recipe is inside the player's caps: short, few parts, quiet; nothing is cut by the cap.
  let longest = 0;
  for (const set of Object.values(SOUND_SETS)) {
    for (const kind of SIGNAL_KINDS) {
      const r = set.recipes[kind];
      const at = `${set.id}.${kind}`;
      eq(soundRecipeErrors(r).join('; '), '', `${at} has no problems`);
      ok(r.parts.length >= 1 && r.parts.length <= MAX_PARTS, `${at} has 1 to ${MAX_PARTS} parts`);
      const len = recipeLength(r);
      longest = Math.max(longest, len);
      ok(len > 0 && len <= MAX_RECIPE_MS && len <= 500, `${at} lasts ${len} ms (at most 500, the player caps at ${MAX_RECIPE_MS})`);
      ok(r.parts.every((p) => (p.gain ?? 1) <= 0.6), `${at}: every part is quiet (loudness at most 0.6 before the volume)`);
      eq(JSON.stringify(clampRecipe(r).parts.map((p) => [p.at, p.length, p.freq, p.gain])), JSON.stringify(r.parts.map((p) => [p.at ?? 0, p.length, p.freq, p.gain ?? 1])), `${at} plays as written (nothing cut by the caps)`);
    }
  }
  ok(longest < 500, `the longest sound is ${longest} ms`);
  // each set is its own: no two sets have the same done sound
  const dones = Object.values(SOUND_SETS).map((s) => JSON.stringify(s.recipes.done.parts));
  eq(new Set(dones).size, dones.length, 'every set has a sound of its own');

  // The pieces are registered, one per kind.
  for (const name of SOUND_PIECES) ok(getPiece(name)?.group === 'sound', `${name} is a registered piece`);
  ok(getPiece('sound.done')?.buzz === true && getPiece('sound.switch')?.buzz === false, 'done buzzes, a switch does not');
  eq(SOUND_BUZZ_KINDS.join(','), 'done,failed,removed', 'the buzz goes with done, failed and removed');

  // A signal plays the current skin's recipe.
  {
    const r = rig({ skin: { set: 'terminal', volume: 0.5, level: 1 } });
    eq(signal('done', { userCaused: true }) >= 1, true, 'the sounds listen to signals');
    eq(r.sounds.last, 'played', 'a user-caused signal plays');
    eq(r.ctx.freqs(0).join(','), recipeFor('terminal', 'done').parts.filter((p) => p.source === 'tone').map((p) => p.freq).join(','), 'it plays the terminal set\'s done');
    r.sounds.stop();
  }

  // Not user caused plays nothing (and no buzz).
  {
    const r = rig();
    signal('notice', { userCaused: false });
    eq(r.sounds.last, 'not-user', 'a live update he did not cause plays nothing');
    eq(r.sounds.play('done'), 'not-user', 'userCaused left out plays nothing');
    eq(r.ctx.sounds + r.buzzes.length, 0, 'not a sound, not a buzz');
    r.sounds.stop();
  }

  // A kind switched off plays nothing; the others still do.
  {
    const r = rig({ prefs: { kinds: { ...POLISH_PREFS_DEFAULTS.kinds, removed: false } } });
    eq(r.sounds.play('removed', { userCaused: true }), 'kind-off', 'a kind switched off plays nothing');
    eq(r.sounds.play('switch', { userCaused: true }), 'played', 'another kind still plays');
    r.sounds.stop();
  }

  // The one switch off plays nothing: the person's, and the library's root switch.
  {
    const r = rig({ prefs: { sounds: false } });
    eq(r.sounds.play('switch', { userCaused: true }), 'off', 'the one switch off plays nothing');
    eq(r.ctx.sounds, 0, 'no sound started');
    r.sounds.stop();
    const root = createSounds({ prefs: () => normalizePolishPrefs({}), skin: () => ({ set: 'middle', volume: 0.5, level: 1 }), rootOn: () => false, events: null, player: { createContext: () => new FCtx() as unknown as AudioContextLike, vibrate: null, unlockTarget: null } });
    eq(root.play('switch', { userCaused: true }), 'off', 'the library\'s root switch off (setPolish sounds: false) plays nothing');
    root.stop();
  }

  // During a voice call or a recording nothing plays.
  {
    const r = rig();
    r.state.busy = { call: true, recording: false };
    eq(r.sounds.play('done', { userCaused: true }), 'busy', 'a voice call: nothing plays');
    r.state.busy = { call: false, recording: true };
    eq(r.sounds.play('done', { userCaused: true }), 'busy', 'a recording: nothing plays');
    eq(r.ctx.sounds + r.buzzes.length, 0, 'not a sound, not a buzz');
    r.state.busy = { call: false, recording: false };
    eq(r.sounds.play('done', { userCaused: true }), 'played', 'once it is over, it plays');
    r.sounds.stop();
    // the framework's listener state: a call, a listener other than a wake listener holding the mic
    eq(JSON.stringify(setSoundsBusyFromListeners({ call: true, micHolder: null })), '{"call":true,"recording":false}', 'the phone in a call is busy');
    eq(JSON.stringify(setSoundsBusyFromListeners({ micHolder: 'recorder-mic' })), '{"call":false,"recording":true}', 'the recorder holding the mic is a recording');
    eq(JSON.stringify(setSoundsBusyFromListeners({ micHolder: 'handsfree' })), '{"call":false,"recording":false}', 'the wake listener is not a recording');
    setSoundsBusy({ call: false, recording: true });
    const page = createSounds({ prefs: () => normalizePolishPrefs({}), skin: () => ({ set: 'middle', volume: 0.5, level: 1 }), rootOn: () => true, events: null, player: { createContext: () => new FCtx() as unknown as AudioContextLike, vibrate: null, unlockTarget: null } });
    eq(page.play('done', { userCaused: true }), 'busy', 'the page\'s own busy state (setSoundsBusy) stops it');
    setSoundsBusy({ recording: false });
    eq(soundsBusy().recording, false, 'busy can be said over');
    page.stop();
  }

  // Inside quiet hours nothing plays.
  {
    const r = rig({ prefs: { quiet: { on: true, from: '22:00', to: '07:00' } } });
    r.state.at = new Date(2027, 0, 1, 23, 30).getTime();
    eq(r.sounds.play('done', { userCaused: true }), 'quiet-hours', 'at night inside the hours nothing plays');
    eq(r.buzzes.length, 0, 'not even the buzz');
    r.state.at = NOON;
    eq(r.sounds.play('done', { userCaused: true }), 'played', 'at noon it plays');
    r.sounds.stop();
    const offHours = rig({ prefs: { quiet: { on: false, from: '22:00', to: '07:00' } } });
    offHours.state.at = new Date(2027, 0, 1, 23, 30).getTime();
    eq(offHours.sounds.play('done', { userCaused: true }), 'played', 'quiet hours switched off: it plays at night');
    offHours.sounds.stop();
  }

  // No audio support breaks nothing.
  {
    const r = rig({ ctx: null, vibrate: false });
    let threw = false;
    try { eq(r.sounds.play('done', { userCaused: true }), 'unavailable', 'no audio: nothing plays'); signal('failed', { userCaused: true }); } catch { threw = true; }
    ok(!threw, 'no audio: nothing throws');
    r.sounds.stop();
    const broken = createSounds({ prefs: () => normalizePolishPrefs({}), skin: () => { throw new Error('no look'); }, rootOn: () => true, events: null, player: { createContext: () => { throw new Error('blocked'); }, vibrate: null, unlockTarget: null } });
    let threw2 = false;
    try { broken.play('done', { userCaused: true }); } catch { threw2 = true; }
    ok(!threw2, 'a look that cannot be read and an audio that throws break nothing');
    broken.stop();
  }

  // The buzz goes only with its switch on, and only with done, failed and removed.
  {
    const on = rig({ prefs: { buzz: true } });
    on.sounds.play('done', { userCaused: true });
    eq(on.buzzes.length, 1, 'done buzzes with the switch on');
    on.later();
    on.sounds.play('switch', { userCaused: true });
    eq(on.buzzes.length, 1, 'a switch never buzzes');
    on.sounds.stop();
    const off = rig({ prefs: { buzz: false } });
    off.sounds.play('failed', { userCaused: true });
    eq(off.buzzes.length, 0, 'the buzz switch off: no buzz');
    off.sounds.stop();
    const muted = rig({ prefs: { sounds: false, buzz: true } });
    eq(muted.sounds.play('removed', { userCaused: true }), 'buzzed', 'sounds off, buzz on: only the buzz');
    muted.sounds.stop();
  }

  // A skin change changes the set at once.
  {
    const r = rig({ skin: { set: 'terminal', volume: 0.5, level: 1 } });
    const n0 = r.ctx.oscs.length;
    r.sounds.play('notice', { userCaused: true });
    const terminal = r.ctx.freqs(n0).join(',');
    r.later();
    r.state.skin = { set: 'brass', volume: 0.5, level: 1 };
    const n1 = r.ctx.oscs.length;
    r.sounds.play('notice', { userCaused: true });
    const brass = r.ctx.freqs(n1).join(',');
    ok(terminal && brass && terminal !== brass, `a skin change plays the new skin's set (${terminal} → ${brass})`);
    eq(brass, recipeFor('brass', 'notice').parts.filter((p) => p.source === 'tone').map((p) => p.freq).join(','), 'it is brass\'s notice');
    r.later();
    r.state.skin = { set: 'no-such-skin', volume: 0.5, level: 1 };
    const n2 = r.ctx.oscs.length;
    r.sounds.play('notice', { userCaused: true });
    eq(r.ctx.freqs(n2).join(','), recipeFor('middle', 'notice').parts.filter((p) => p.source === 'tone').map((p) => p.freq).join(','), 'an unknown set falls back to "middle"');
    eq(soundSet('nope').id, 'middle', 'soundSet of an unknown name is middle');
    r.sounds.stop();
    // setSoundSkin reads a skin asset's own tokens; one that says nothing is the middle
    const said = setSoundSkin({ data: { polish: { level: 'loud', sound: { set: 'neon', volume: 0.8 } } } });
    ok(said?.set === 'neon' && said.volume === 0.8 && said.level > 1, 'setSoundSkin reads the skin\'s set, loudness and level');
    eq(setSoundSkin({ data: {} })?.set, 'middle', 'a skin that says nothing plays the middle');
    eq(setSoundSkin('terminal')?.set, 'terminal', 'a set can be named');
    setSoundSkin(null);
  }

  // How loud: the person's volume × the skin's loudness; the middle skin changes nothing.
  {
    eq(skinLoudness({ set: 'middle', volume: 0.5, level: 1 }), 1, 'the middle skin leaves the volume as the person set it');
    ok(skinLoudness({ set: 'x', volume: 0.5, level: 0.4 }) < 1 && skinLoudness({ set: 'x', volume: 0.5, level: 1.6 }) > 1, 'a calm skin is quieter, a loud one louder');
    const quiet = rig({ prefs: { volume: 0.5 }, skin: { set: 'middle', volume: 0.5, level: 0.4 } });
    quiet.sounds.play('done', { userCaused: true });
    const loud = rig({ prefs: { volume: 0.5 }, skin: { set: 'middle', volume: 0.5, level: 1.6 } });
    loud.sounds.play('done', { userCaused: true });
    const master = (c: FCtx) => c.gains.filter((g) => g.to.includes(c.destination))[0]?.gain.first ?? -1;
    ok(master(quiet.ctx) > 0 && master(quiet.ctx) < master(loud.ctx) && master(loud.ctx) <= MAX_LOUDNESS, 'the skin\'s loudness sets how loud it plays, under the player\'s cap');
    quiet.sounds.stop(); loud.sounds.stop();
  }

  // An app's manifest turns a sound off or down, and can never bring its own.
  {
    const r = rig({ manifest: { polish: { 'sound.done': 'off' } } });
    eq(r.sounds.play('done', { userCaused: true }), 'app-off', 'an app turned its done sound off');
    eq(r.sounds.play('switch', { userCaused: true }), 'played', 'its other sounds still play');
    r.sounds.stop();
    const g = rig({ manifest: { polish: { sound: 'off' } } });
    eq(g.sounds.play('switch', { userCaused: true }), 'app-off', 'an app turned all its sounds off');
    g.sounds.stop();
    ok(appPolishProblems({ 'sound.done': 'down' }).length === 0, 'turning a sound down is allowed');
    ok(appPolishProblems({ 'sound.my-own': 'up' }).length > 0, 'a sound of the app\'s own is refused');
    ok(appPolishProblems({ 'sound.done': { parts: [] } }).length > 0, 'a recipe in a manifest is refused');
  }

  // A page script without the library sends a signal with an event.
  {
    const fns = new Map<string, (e: unknown) => void>();
    const target = { addEventListener: (t: string, fn: (e: unknown) => void) => { fns.set(t, fn); }, removeEventListener: (t: string) => { fns.delete(t); } };
    const ctx = new FCtx();
    const s = createSounds({ prefs: () => normalizePolishPrefs({}), skin: () => ({ set: 'middle', volume: 0.5, level: 1 }), rootOn: () => true, events: target, player: { createContext: () => ctx as unknown as AudioContextLike, vibrate: null, unlockTarget: null } });
    fns.get(SIGNAL_EVENT)?.({ detail: { kind: 'notice', userCaused: true } });
    eq(s.last, 'played', `a "${SIGNAL_EVENT}" event plays`);
    s.stop();
    ok(!fns.has(SIGNAL_EVENT), 'stopping takes the event listener off');
  }

  // The library's switch (setPolish) reaches the page's sounds by default.
  {
    setPolish({ sounds: false }, null);
    const s = createSounds({ prefs: () => normalizePolishPrefs({}), skin: () => ({ set: 'middle', volume: 0.5, level: 1 }), events: null, player: { createContext: () => new FCtx() as unknown as AudioContextLike, vibrate: null, unlockTarget: null } });
    eq(s.play('done', { userCaused: true }), 'off', 'setPolish({ sounds: false }) silences the sounds');
    s.stop();
    setPolish({ sounds: true }, null);
  }

  eq(spoken.length, 0, `nothing written to the console (${spoken.join(' | ')})`);
  proc.stdout.write(`sounds: ${passed} passed, ${failed} failed\n`);
  if (failed) proc.exit(1);
}

main().catch((e) => { proc.stdout.write(`FAIL threw: ${String(e?.stack ?? e)}\n`); proc.exit(1); });
