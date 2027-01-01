/**
 * polish-prefs@1 (framework/libs/polish/prefs.ts): one person's polish preferences, kept on axHub.
 *
 *   npx -y tsx framework/libs/polish/prefs.test.ts
 *
 * On a stand-in for axHub's store (one row per person, the way the shell's own part of the store answers for the
 * signed-in person): the defaults; a patch saved and read back (also by a fresh load, as on another device); two
 * people, two sets; listeners hear every change; broken stored data gives the defaults; all off (motion, glow and
 * sounds) stored and read back; working from the defaults before the load finishes; offline changes saved when back,
 * without losing what another device saved meanwhile; a change on one device reaching the other; quiet hours and the
 * sound / buzz helpers; the page's one set (getPrefs / setPrefs / onPrefsChange).
 */
// Node is reached through a computed import, so this file type-checks inside an app that bakes the framework.
type StrictAssert = { equal(actual: unknown, expected: unknown, message?: string): void; deepEqual(actual: unknown, expected: unknown, message?: string): void; ok(value: unknown, message?: string): void };
let assert: StrictAssert; // loaded before the first case runs (the runner at the end)
const proc = (globalThis as unknown as { process: { exitCode?: number } }).process;
import {
  POLISH_PREFS_DEFAULTS, POLISH_PREFS_DOC, POLISH_PREFS_FRAME, POLISH_SOUND_KINDS, buzzAllowed, createPolishPrefs, getPrefs, isQuietNow,
  normalizePolishPrefs, onPrefsChange, polishLevel, setPrefs, soundAllowed, startPolishPrefs, type PolishPrefs, type PolishPrefsWhy,
} from './prefs';

/** axHub's store, as the host hands each person their own view of it. */
function hub() {
  const rows = new Map<string, unknown>();
  let offline = false;
  const viewOf = (person: string) => ({
    async value(rel: string, fallback?: unknown) {
      if (offline) throw new Error('offline');
      const k = `${person}/${rel}`;
      return rows.has(k) ? structuredClone(rows.get(k)) : fallback;
    },
    async set(rel: string, data: unknown) {
      if (offline) throw new Error('offline');
      rows.set(`${person}/${rel}`, structuredClone(data));
      return { ok: true };
    },
  });
  return { rows, viewOf, offline: (v: boolean) => { offline = v; } };
}
const noWake = () => () => {};
const open = (h: ReturnType<typeof hub>, person: string) => createPolishPrefs({ store: h.viewOf(person), person, retryMs: 0, onWake: noWake });
const tick = () => new Promise((r) => setTimeout(r, 0));

let passed = 0;
const cases: Array<[string, () => Promise<void> | void]> = [];
const test = (name: string, run: () => Promise<void> | void) => cases.push([name, run]);

test('defaults: the middle level, everything on, every kind on, quiet hours off', async () => {
  const d = normalizePolishPrefs(undefined);
  assert.equal(d.$axf, POLISH_PREFS_FRAME);
  assert.equal(d.level, 0);
  assert.equal(d.motion && d.glow && d.sounds && d.buzz, true);
  assert.deepEqual(Object.keys(d.kinds), [...POLISH_SOUND_KINDS]);
  assert.deepEqual(POLISH_SOUND_KINDS, ['window-open', 'window-close', 'switch', 'done', 'failed', 'notice', 'removed']);
  assert.ok(Object.values(d.kinds).every((v) => v === true));
  assert.equal(d.quiet.on, false);
  assert.deepEqual(d, { ...POLISH_PREFS_DEFAULTS, kinds: { ...POLISH_PREFS_DEFAULTS.kinds }, quiet: { ...POLISH_PREFS_DEFAULTS.quiet } });
  const h = hub();
  const p = open(h, 'brett');
  await p.ready;
  assert.deepEqual({ ...p.get(), at: 0 }, d, 'a person with nothing saved gets the defaults');
  p.stop();
});

test('a patch is saved on axHub and read back, also by a fresh load', async () => {
  const h = hub();
  const p = open(h, 'brett');
  await p.ready;
  const now = p.set({ level: 0.5, volume: 0.2, kinds: { done: false }, quiet: { on: true, from: '23:00' } });
  assert.equal(now.level, 0.5, 'the change shows at once');
  await p.flush();
  assert.equal(p.pending(), false);
  const row = h.rows.get(`brett/${POLISH_PREFS_DOC}`) as PolishPrefs;
  assert.equal(row.level, 0.5);
  assert.equal(row.kinds.done, false);
  assert.equal(row.kinds.switch, true);
  assert.deepEqual(row.quiet, { on: true, from: '23:00', to: '07:00' });
  const again = open(h, 'brett');
  await again.ready;
  assert.equal(again.get().volume, 0.2);
  assert.equal(again.get().kinds.done, false);
  assert.equal(again.get().quiet.from, '23:00');
  p.stop(); again.stop();
});

test('bad values in a patch are ignored, out-of-reach numbers are held to the slider', async () => {
  const h = hub();
  const p = open(h, 'brett');
  await p.ready;
  p.set({ level: 9, volume: -3, motion: 'no' as unknown as boolean, quiet: { from: '25:99' }, kinds: { nope: false } as never });
  assert.equal(p.get().level, 1);
  assert.equal(p.get().volume, 0);
  assert.equal(p.get().motion, true);
  assert.equal(p.get().quiet.from, '22:00');
  p.stop();
});

test('per person: two people, two sets', async () => {
  const h = hub();
  const brett = open(h, 'brett');
  const sam = open(h, 'sam');
  await Promise.all([brett.ready, sam.ready]);
  brett.set({ glow: false, level: -1 });
  sam.set({ sounds: false });
  await Promise.all([brett.flush(), sam.flush()]);
  const b2 = open(h, 'brett'), s2 = open(h, 'sam');
  await Promise.all([b2.ready, s2.ready]);
  assert.equal(b2.get().glow, false); assert.equal(b2.get().sounds, true); assert.equal(b2.get().level, -1);
  assert.equal(s2.get().glow, true); assert.equal(s2.get().sounds, false); assert.equal(s2.get().level, 0);
  assert.equal(b2.person(), 'brett');
  [brett, sam, b2, s2].forEach((p) => p.stop());
});

test('a change is announced to listeners; no change, no announcement; a broken listener stops nobody', async () => {
  const h = hub();
  const p = open(h, 'brett');
  await p.ready;
  const heard: Array<[PolishPrefsWhy, boolean]> = [];
  p.onChange(() => { throw new Error('broken listener'); });
  const off = p.onChange((prefs, why) => heard.push([why, prefs.glow]));
  p.set({ glow: false });
  p.set({ glow: false });
  await p.flush();
  assert.deepEqual(heard, [['set', false]]);
  off();
  p.set({ glow: true });
  assert.equal(heard.length, 1, 'a stopped listener hears nothing');
  p.stop();
});

test('broken stored data gives the defaults, field by field', async () => {
  const h = hub();
  for (const broken of ['{not json', 42, null, [], { level: 'loud', motion: 3, kinds: 'all', quiet: { on: 'yes', from: 7 }, volume: NaN }]) {
    h.rows.set(`brett/${POLISH_PREFS_DOC}`, broken);
    const p = open(h, 'brett');
    await p.ready;
    assert.deepEqual({ ...p.get(), at: 0 }, normalizePolishPrefs(null), `broken: ${JSON.stringify(broken)}`);
    p.stop();
  }
  // one good field among broken ones is kept
  h.rows.set(`brett/${POLISH_PREFS_DOC}`, { glow: false, motion: 'x', kinds: { done: false, switch: 'x' } });
  const p = open(h, 'brett');
  await p.ready;
  assert.equal(p.get().glow, false); assert.equal(p.get().motion, true); assert.equal(p.get().kinds.done, false); assert.equal(p.get().kinds.switch, true);
  p.stop();
});

test('all off (motion, glow and sounds) is stored and read back, and draws calm and silent', async () => {
  const h = hub();
  const p = open(h, 'brett');
  await p.ready;
  p.set({ motion: false, glow: false, sounds: false, level: 1 });
  await p.flush();
  const again = open(h, 'brett');
  await again.ready;
  const got = again.get();
  assert.equal(got.motion, false); assert.equal(got.glow, false); assert.equal(got.sounds, false);
  assert.equal(polishLevel(got), 0, 'all off is calm, whatever the slider says');
  for (const kind of POLISH_SOUND_KINDS) { assert.equal(soundAllowed(got, kind), false); assert.equal(buzzAllowed(got, kind), false); }
  p.stop(); again.stop();
});

test('works from the defaults before the load finishes; a change made meanwhile is kept', async () => {
  const h = hub();
  h.rows.set(`brett/${POLISH_PREFS_DOC}`, { ...normalizePolishPrefs(null), volume: 0.9, at: 1 });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const slow = { ...h.viewOf('brett'), value: async (rel: string, f?: unknown) => { await gate; return h.viewOf('brett').value(rel, f); } };
  const p = createPolishPrefs({ store: slow, retryMs: 0, onWake: noWake });
  assert.equal(p.get().volume, 0.5, 'the defaults at once');
  p.set({ glow: false });
  release();
  await p.ready; await p.flush();
  assert.equal(p.get().volume, 0.9, 'the saved volume came in');
  assert.equal(p.get().glow, false, 'the change made before the load is kept');
  assert.equal((h.rows.get(`brett/${POLISH_PREFS_DOC}`) as PolishPrefs).glow, false);
  p.stop();
});

test('offline: keeps working, saves when back, keeps what the other device saved meanwhile', async () => {
  const h = hub();
  const phone = open(h, 'brett');
  const laptop = open(h, 'brett');
  await Promise.all([phone.ready, laptop.ready]);
  h.offline(true);
  phone.set({ buzz: false });
  await phone.flush();
  assert.equal(phone.get().buzz, false, 'still works offline');
  assert.equal(phone.pending(), true);
  h.offline(false);
  laptop.set({ volume: 0.1 });
  await laptop.flush();
  let wake!: () => void;
  const woken = createPolishPrefs({ store: h.viewOf('brett'), retryMs: 0, onWake: (w) => { wake = w; return () => {}; } });
  await woken.ready;
  // the phone comes back online
  await phone.flush();
  assert.equal(phone.pending(), false);
  const row = normalizePolishPrefs(h.rows.get(`brett/${POLISH_PREFS_DOC}`));
  assert.equal(row.buzz, false, 'the offline change is saved');
  assert.equal(row.volume, 0.1, 'the laptop\'s change is kept');
  assert.equal(phone.get().volume, 0.1);
  // a change on one device reaches the other (here on its wake: online or focus)
  const heard: PolishPrefsWhy[] = [];
  woken.onChange((_, why) => heard.push(why));
  wake();
  await tick(); await woken.flush();
  assert.equal(woken.get().buzz, false);
  assert.deepEqual(heard, ['remote']);
  await laptop.refresh();
  assert.equal(laptop.get().buzz, false);
  [phone, laptop, woken].forEach((p) => p.stop());
});

test('a save that fails is tried again by itself', async () => {
  const h = hub();
  const p = createPolishPrefs({ store: h.viewOf('brett'), retryMs: 5, onWake: noWake });
  await p.ready;
  h.offline(true);
  p.set({ motion: false });
  await tick();
  h.offline(false);
  await new Promise((r) => setTimeout(r, 30));
  await p.flush();
  assert.equal(normalizePolishPrefs(h.rows.get(`brett/${POLISH_PREFS_DOC}`)).motion, false);
  p.stop();
});

test('reset puts everything back to the defaults, saved', async () => {
  const h = hub();
  const p = open(h, 'brett');
  await p.ready;
  p.set({ glow: false, kinds: { failed: false } });
  await p.flush();
  p.reset();
  await p.flush();
  assert.deepEqual({ ...normalizePolishPrefs(h.rows.get(`brett/${POLISH_PREFS_DOC}`)), at: 0 }, normalizePolishPrefs(null));
  p.stop();
});

test('quiet hours: over midnight and inside a day; sounds and buzz follow them', () => {
  const at = (hh: number, mm = 0) => new Date(2027, 0, 1, hh, mm);
  const night = normalizePolishPrefs({ quiet: { on: true, from: '22:00', to: '07:00' } });
  assert.equal(isQuietNow(night, at(23)), true);
  assert.equal(isQuietNow(night, at(3)), true);
  assert.equal(isQuietNow(night, at(7)), false);
  assert.equal(isQuietNow(night, at(12)), false);
  const nap = normalizePolishPrefs({ quiet: { on: true, from: '13:00', to: '14:30' } });
  assert.equal(isQuietNow(nap, at(14, 15)), true);
  assert.equal(isQuietNow(nap, at(15)), false);
  assert.equal(isQuietNow(normalizePolishPrefs({ quiet: { on: false } }), at(23)), false, 'off is never quiet');
  assert.equal(soundAllowed(night, 'done', at(23)), false);
  assert.equal(soundAllowed(night, 'done', at(12)), true);
  const noBuzz = normalizePolishPrefs({ buzz: false });
  assert.equal(soundAllowed(noBuzz, 'notice', at(12)), true);
  assert.equal(buzzAllowed(noBuzz, 'notice', at(12)), false);
  assert.equal(soundAllowed(normalizePolishPrefs({ kinds: { removed: false } }), 'removed', at(12)), false);
  assert.equal(soundAllowed(normalizePolishPrefs({ volume: 0 }), 'done', at(12)), false);
});

test('the page\'s one set: getPrefs / setPrefs / onPrefsChange, and a new person gets their own', async () => {
  assert.equal(getPrefs().level, 0, 'defaults before anyone is started');
  const h = hub();
  h.rows.set(`sam/${POLISH_PREFS_DOC}`, { glow: false });
  const heard: boolean[] = [];
  const off = onPrefsChange((p) => heard.push(p.glow));
  const brett = startPolishPrefs({ store: h.viewOf('brett'), person: 'brett', retryMs: 0, onWake: noWake });
  await brett.ready;
  setPrefs({ level: 0.75 });
  await brett.flush();
  assert.equal(getPrefs().level, 0.75);
  assert.equal((h.rows.get(`brett/${POLISH_PREFS_DOC}`) as PolishPrefs).level, 0.75);
  const sam = startPolishPrefs({ store: h.viewOf('sam'), person: 'sam', retryMs: 0, onWake: noWake });
  await sam.ready;
  assert.equal(getPrefs().glow, false);
  assert.equal(getPrefs().level, 0, 'sam never gets brett\'s');
  assert.ok(heard.includes(false), 'listeners heard sam\'s set come in');
  off();
  sam.stop();
});

void (async () => {
  assert = ((await import('node:' + 'assert/strict')) as { default: StrictAssert }).default;
  for (const [name, run] of cases) {
    try { await run(); passed += 1; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}`); console.error(e); proc.exitCode = 1; }
  }
  console.log(`\npolish-prefs@1: ${passed}/${cases.length} passed`);
})();
