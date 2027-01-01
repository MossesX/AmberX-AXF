/**
 * polish-panel@1 (framework/libs/polish/settings-panel.ts) and apply-prefs.ts: the Polish section of the desktop's
 * Appearance settings, its voice commands, and the page following the person's preferences.
 *
 *   npx -y tsx framework/libs/polish/settings-panel.test.ts
 *
 *   the section     the slider from calm to loud, Motion, Glow, the preview, then Sounds: the one switch for all, the
 *                   volume, each kind, quiet hours and the buzz (only on a phone that can); every row has an address,
 *                   a plain name and the command it runs, and that command is the shell's, with words to say
 *   saving          the slider and each switch save to the person's row on axHub and the root follows at once (by the
 *                   commands the desktop runs, and on a page that runs the library: apply-prefs.ts calls setPolish)
 *   the preview     changes with the slider (at every stop) and with each switch
 *   sounds          volume, each kind, the one switch for all, quiet hours and the buzz save
 *   voice           "mute the sounds" turns all sounds off, "unmute the sounds" on; calmer, louder, motion, glow
 *   people          two people have their own settings
 *   less motion     with less motion asked for, the line shows beside Motion (and the page decides when unknown)
 *   every skin      the person's level scales every skin's pieces, calm to loud, and all off is nothing moving or glowing
 *   quick           making the section and the root is cheap: far under a frame, so opening the settings and
 *                   scrolling are not slower than before
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from '../../core/amberx-shell';
import { POLISH_AMOUNTS, POLISH_ATTRS, POLISH_LEVELS, POLISH_PERSON_VARS, pieceAmount } from '../../core/engines/polish.mjs';
import { getPolish, setPolish, type PolishElement } from './index';
import './depth';
import { applyPrefs, wearPolish, levelOfSlider, polishPersonOf, rootOfPrefs, startApplyPrefs, stopApplyPrefs } from './apply-prefs';
import { POLISH_PREFS_DOC, POLISH_SOUND_KINDS, createPolishPrefs, normalizePolishPrefs, type PolishPrefs } from './prefs';
import {
  LESS_MOTION_LINE, POLISH_PANEL_ADDRESS, POLISH_PANEL_FRAME, POLISH_SETTINGS_COMMANDS, createPolishSettings, kindOfWords, levelOfWords,
  onOffOf, polishPanel, volumeOfWords, type PolishPanel, type PolishRange, type PolishRow,
} from './settings-panel';

/* eslint-disable @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
const proc = (globalThis as any).process;
const here = path.dirname(url.fileURLToPath(import.meta.url));
const fw = path.join(here, '..', '..');

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${String(detail).slice(0, 600)}`}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A stand-in for an element: what the library sets on it. */
function fakeEl(): PolishElement & { attrs: Map<string, string>; vars: Map<string, string> } {
  const attrs = new Map<string, string>(); const vars = new Map<string, string>();
  return {
    attrs, vars,
    setAttribute: (n, v) => { attrs.set(n, v); }, removeAttribute: (n) => { attrs.delete(n); },
    style: { setProperty: (n, v) => { vars.set(n, v); }, removeProperty: (n) => { vars.delete(n); } },
  };
}

/** axHub's store: the shell's own part of it answers for whoever is signed in (`as(person)`). */
function hub() {
  const rows = new Map<string, unknown>();
  let who = 'brett';
  const store = (owner: string): ShellStore => ({
    value: async (rel, fallback = null) => { const k = `${who}|${owner}|${rel}`; return rows.has(k) ? structuredClone(rows.get(k)) : fallback; },
    set: async (rel, v) => { rows.set(`${who}|${owner}|${rel}`, structuredClone(v)); },
    delete: async (rel) => { rows.delete(`${who}|${owner}|${rel}`); },
  });
  const row = (person = who) => rows.get(`${person}|${SHELL_STORE_OWNER}|${POLISH_PREFS_DOC}`) as PolishPrefs | undefined;
  return { rows, store, row, as: (p: string) => { who = p; } };
}

const rowsOf = (p: PolishPanel): PolishRow[] => [...p.look, ...p.sounds];
const rowAt = (p: PolishPanel, key: string) => rowsOf(p).find((r) => r.key === key) as any;

/* ------------------------------------------------------------------ the section */

{
  const p = polishPanel(null);
  check('the section: polish-panel@1, at its own address next to Appearance', p.$axf === POLISH_PANEL_FRAME && p.address === POLISH_PANEL_ADDRESS && p.label === 'Polish' && !!p.hint);
  check('…on top: the slider from calm to loud, Motion, Glow', same(p.look.map((r) => [r.key, r.kind]), [['polish.level', 'range'], ['polish.motion', 'switch'], ['polish.glow', 'switch']]));
  const lvl = p.look[0] as PolishRange;
  check('…the slider runs -1 (calm) .. 1 (loud), the middle (0) is what the skin says', lvl.min === -1 && lvl.max === 1 && lvl.value === 0 && lvl.valueText === 'Middle' && lvl.marks.some((m) => m.value === 0 && /skin/.test(m.label)));
  check('…every stop has its words (Calm … Loud)', lvl.stops[0]!.text === 'Calm' && lvl.stops[lvl.stops.length - 1]!.text === 'Loud' && lvl.stops.length === 9);
  const kinds = POLISH_SOUND_KINDS.map((k) => `polish.kind-${k}`);
  check('…the slider in five named steps too (Calm, Soft, Middle, Lively, Loud), each the slider\'s command with its value, the middle on', same(lvl.steps.map((x) => [x.label, x.value, x.on]), [['Calm', -1, false], ['Soft', -0.5, false], ['Middle', 0, true], ['Lively', 0.5, false], ['Loud', 1, false]]) && lvl.steps.every((x) => x.command === lvl.change.command && x.args.value === x.value && x.address.startsWith(lvl.address)));
  check('…a value between two steps lights the nearest one', polishPanel({ level: 0.75 }).look[0]!.kind === 'range' && (polishPanel({ level: 0.25 }).look[0] as any).steps.filter((x: any) => x.on).length === 1);
  check('…the volume in steps too, the nearest one on', same(((p.sounds.find((r) => r.key === 'polish.volume') as any).steps as any[]).map((x) => [x.label, x.on]), [['10%', false], ['25%', false], ['50%', true], ['75%', false], ['100%', false]]));
  check('…under Sounds: the one switch for all, the volume, each kind, quiet hours, the buzz', same(p.sounds.map((r) => r.key), ['polish.sounds', 'polish.volume', ...kinds, 'polish.quiet', 'polish.buzz']));
  check('…every row has a plain name, a hint, an address under the section and a part of the settings asset', rowsOf(p).every((r) => r.label && r.hint && r.address.startsWith(`${POLISH_PANEL_ADDRESS}/setting:`) && r.part.startsWith('settings-page:amberx.app-settings#polish.')));
  check('…no two rows share an address', new Set(rowsOf(p).map((r) => r.address)).size === rowsOf(p).length);
  check('…the buzz: the page decides (only where the device can buzz) when the host cannot tell', rowAt(p, 'polish.buzz').device === 'can-buzz');
  check('…on a phone that can buzz it shows as it is; where it cannot, it is not there', !('device' in rowAt(polishPanel(null, { canBuzz: true }), 'polish.buzz')) && !rowAt(polishPanel(null, { canBuzz: false }), 'polish.buzz'));
  const quietOn = polishPanel({ quiet: { on: true, from: '23:00', to: '06:30' } });
  check('…quiet hours on: From and To, as times', same(quietOn.sounds.filter((r) => r.key.startsWith('polish.quiet.')).map((r) => [r.key, r.kind, r.value]), [['polish.quiet.from', 'time', '23:00'], ['polish.quiet.to', 'time', '06:30']]));
  check('…quiet hours off: no times (off)', !p.sounds.some((r) => r.key.startsWith('polish.quiet.')));
  const muted = polishPanel({ sounds: false });
  check('…with all sounds off, what they hold is greyed out and says why', muted.sounds.slice(1).every((r) => /Sounds are off/.test(String((r as any).locked))) && !(muted.sounds[0] as any).locked);
  const still = polishPanel({ motion: false, glow: false });
  check('…motion and glow both off: everything is calm, the slider says why it does nothing', /calm/i.test(String((still.look[0] as any).locked)) && still.root.level === 'calm');
  check('…Reset asks first', !!p.reset.confirm && p.reset.command === `amberx.${POLISH_SETTINGS_COMMANDS.reset}`);
}

/* ------------------------------------------------------------------ the root and apply-prefs */

{
  check('the slider over the library\'s level: -1 = calm (0), 0 = middle (0.5), 1 = loud (1)', levelOfSlider(-1) === 0 && levelOfSlider(0) === 0.5 && levelOfSlider(1) === 1 && levelOfSlider(Number.NaN) === 0.5);
  check('…each end and the middle land on their level', rootOfPrefs(normalizePolishPrefs({ level: -1 })).level === 'calm' && rootOfPrefs(normalizePolishPrefs({})).level === 'middle' && rootOfPrefs(normalizePolishPrefs({ level: 1 })).level === 'loud');
  check('…all of motion and glow off is calm, whatever the slider says', polishPersonOf(normalizePolishPrefs({ level: 1, motion: false, glow: false })).level === 0);
  const el = fakeEl();
  const r = applyPrefs(normalizePolishPrefs({ level: 0.5, glow: false, sounds: false }), el);
  check('applyPrefs: setPolish puts the level and the switches on the root', el.attrs.get(POLISH_ATTRS.level) === 'lively' && el.attrs.get(POLISH_ATTRS.glow) === 'off' && el.attrs.get(POLISH_ATTRS.sounds) === 'off' && el.attrs.get(POLISH_ATTRS.motion) === 'on' && el.vars.get(POLISH_PERSON_VARS.glow) === '0' && r.level === 'lively' && getPolish().glow === false);

  const frame = fakeEl();
  const before = JSON.stringify(getPolish());
  const loudStop = polishPanel({}).preview.stops.at(-1)!;
  wearPolish(frame, { attrs: { [POLISH_ATTRS.level]: loudStop.level, 'onclick': 'x' }, vars: { ...loudStop.vars, 'not-polish': 'x' } });
  check('wearPolish: the preview frame wears a stop, and only polish@1\'s own names', frame.attrs.get(POLISH_ATTRS.level) === 'loud' && frame.vars.get(POLISH_PERSON_VARS.level) === loudStop.vars[POLISH_PERSON_VARS.level] && !frame.attrs.has('onclick') && !frame.vars.has('not-polish'));
  check('…and the person\'s own setting is left as it is', JSON.stringify(getPolish()) === before);

  // a page that runs the library: its set of preferences, the root following every change at once
  const h = hub();
  const set = createPolishPrefs({ store: h.store(SHELL_STORE_OWNER), person: 'brett', retryMs: 0, onWake: () => () => {} });
  await set.ready;
  stopApplyPrefs();
  const root = fakeEl();
  const stop = startApplyPrefs({ prefs: set, root });
  check('startApplyPrefs: at start the root wears the person\'s preferences', root.attrs.get(POLISH_ATTRS.level) === 'middle' && root.attrs.get(POLISH_ATTRS.motion) === 'on');
  set.set({ level: 1 });
  check('…the slider moved: the root follows at once (before the save is back)', root.attrs.get(POLISH_ATTRS.level) === 'loud' && root.vars.get(POLISH_PERSON_VARS.level) === String(POLISH_LEVELS.find((l) => l.id === 'loud')!.k));
  for (const k of ['motion', 'glow', 'sounds'] as const) {
    set.set({ [k]: false });
    check(`…${k} off: the root follows at once`, root.attrs.get(POLISH_ATTRS[k]) === 'off');
    set.set({ [k]: true });
    check(`…${k} on again`, root.attrs.get(POLISH_ATTRS[k]) === 'on');
  }
  await set.flush();
  check('…and it is saved on axHub, in the person\'s own row', h.row()?.level === 1 && h.row()?.motion === true);
  stop();
  set.set({ glow: false });
  check('…stopped: the root no longer follows', root.attrs.get(POLISH_ATTRS.glow) === 'on');
  set.stop();
  setPolish({ level: 'middle', motion: true, glow: true, sounds: true }, null);
}

/* ------------------------------------------------------------------ the commands: by a tap, by voice */

const h = hub();
const shell = createAmberxShell({ store: h.store });
const polish = createPolishSettings({ shell, store: h.store, now: () => 1000 });
const known = new Map(shell.commands().map((c) => [c.id, c]));
check('every command is the shell\'s, with an address and words to say', polish.commands.length === Object.keys(POLISH_SETTINGS_COMMANDS).length && polish.commands.every((id) => known.get(id)?.address.startsWith('view:amberx-desktop/function:polish-') && (known.get(id)?.phrases.length ?? 0) > 0));
{
  const p = polishPanel(null);
  const runs = [...rowsOf(p).flatMap((r: any) => [r.flip?.command, r.change?.command]), p.reset.command, p.preview.button.action.command].filter(Boolean);
  check('every row, the preview\'s button and Reset run one of those commands', runs.every((c) => known.has(c)), runs.filter((c) => !known.has(c)).join(', '));
}

/** Run what a tap sends, then what the desktop page puts on its root from the answer. */
const page = fakeEl();
async function tap(id: string, args: Record<string, unknown>) {
  const r = await shell.run(id, args) as any;
  if (r.ok) for (const [k, v] of Object.entries(r.polish.root.attrs as Record<string, string>)) page.setAttribute(k, v);
  return r;
}

let r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.level}`, { value: 0.5 });
check('the slider saves to the person\'s preferences on axHub', r.ok && h.row()?.level === 0.5 && h.row()?.at === 1000, JSON.stringify(r).slice(0, 300));
check('…and the root follows at once (the answer carries it)', page.attrs.get(POLISH_ATTRS.level) === 'lively' && r.polish.root.level === 'lively');
const p0 = polishPanel(h.row());
for (const sw of ['motion', 'glow', 'sounds'] as const) {
  const row = rowAt(p0, `polish.${sw}`);
  r = await tap(row.flip.command, row.flip.args);
  check(`the ${sw} switch saves off`, r.ok && h.row()?.[sw] === false);
  check(`…the root follows at once (${sw} off)`, page.attrs.get(POLISH_ATTRS[sw]) === 'off');
  r = await tap(row.flip.command, { on: true });
  check(`…and on again`, r.ok && h.row()?.[sw] === true && page.attrs.get(POLISH_ATTRS[sw]) === 'on');
}
check('a save lays only what changed on top of what is there', h.row()?.level === 0.5);

/* ------------------------------------------------------------------ the preview */

{
  const at = (prefs: unknown) => polishPanel(prefs).preview;
  const mid = at({}); const loud = at({ level: 1 }); const calm = at({ level: -1 });
  check('the preview wears the person\'s level and switches, with the amounts worked out again inside it', mid.attrs[POLISH_ATTRS.level] === 'middle' && Object.keys(POLISH_AMOUNTS).every((k) => mid.vars[k] === POLISH_AMOUNTS[k]));
  check('…a small card and a button, drawn with the library\'s depth, glow and press pieces', /axf-depth-card/.test(mid.card.className) && /axf-glow-picked/.test(mid.card.className) && /axf-polish-press/.test(mid.button.className) && /fx-btn/.test(mid.button.className));
  check('…it changes with the slider', calm.attrs[POLISH_ATTRS.level] === 'calm' && loud.attrs[POLISH_ATTRS.level] === 'loud' && calm.vars[POLISH_PERSON_VARS.level] !== loud.vars[POLISH_PERSON_VARS.level] && calm.says !== loud.says);
  check('…while the slider moves: every stop has its own level for the preview', mid.stops.length === 9 && new Set(mid.stops.map((s) => s.level)).size === 5 && mid.stops[0]!.level === 'calm' && mid.stops[8]!.level === 'loud' && mid.stops[0]!.vars[POLISH_PERSON_VARS.level] !== mid.stops[8]!.vars[POLISH_PERSON_VARS.level]);
  for (const sw of ['motion', 'glow'] as const) {
    const off = at({ [sw]: false });
    check(`…it changes with the ${sw} switch`, off.attrs[POLISH_ATTRS[sw]] === 'off' && off.vars[POLISH_PERSON_VARS[sw]] === '0' && off.says !== mid.says);
  }
  check('…it changes with the sounds switch', at({ sounds: false }).attrs[POLISH_ATTRS.sounds] === 'off');
  check('…less motion: it says moves are short fades and wears the reduced motion of the framework', /short fades/.test(polishPanel({}, { lessMotion: true }).preview.says) && polishPanel({}, { lessMotion: true }).preview.attrs['data-fx-motion'] === 'reduced' && !('data-fx-motion' in mid.attrs));
}

/* ------------------------------------------------------------------ sounds */

r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.volume}`, { value: 0.8 });
check('the volume saves', r.ok && h.row()?.volume === 0.8 && (r.polish.sounds.find((x: any) => x.key === 'polish.volume') as PolishRange).valueText === '80%');
for (const kind of POLISH_SOUND_KINDS) {
  const row = rowAt(polishPanel(h.row()), `polish.kind-${kind}`);
  r = await tap(row.flip.command, row.flip.args);
  check(`each kind saves: ${kind} off`, r.ok && h.row()?.kinds[kind] === false && POLISH_SOUND_KINDS.filter((k) => k !== kind).every((k) => h.row()!.kinds[k] === (POLISH_SOUND_KINDS.indexOf(k) > POLISH_SOUND_KINDS.indexOf(kind))));
}
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.sounds}`, { on: false });
check('the one switch for all saves', r.ok && h.row()?.sounds === false && page.attrs.get(POLISH_ATTRS.sounds) === 'off');
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.sounds}`, { on: true });
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.quiet}`, { on: true });
check('quiet hours save: on', r.ok && h.row()?.quiet.on === true && r.polish.sounds.some((x: any) => x.key === 'polish.quiet.from'));
const from = rowAt(r.polish, 'polish.quiet.from');
r = await tap(from.change.command, { ...from.change.args, value: '21:30' });
check('…from, as a time', r.ok && h.row()?.quiet.from === '21:30');
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.quiet}`, { field: 'to', value: '6:15' });
check('…to, as a time', r.ok && h.row()?.quiet.to === '06:15');
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.quiet}`, { field: 'to', value: 'noon-ish' });
check('…a time that is not one is refused, and nothing changes', !r.ok && r.code === 'invalid' && h.row()?.quiet.to === '06:15');
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.quiet}`, { on: false });
check('…and off (the times are kept)', r.ok && h.row()?.quiet.on === false && h.row()?.quiet.from === '21:30');
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.buzz}`, { on: false });
check('the buzz switch saves', r.ok && h.row()?.buzz === false);

/* ------------------------------------------------------------------ by voice */

r = await shell.voice('mute the sounds');
check('"mute the sounds" by voice turns all sounds off', r.ok && r.command === `amberx.${POLISH_SETTINGS_COMMANDS.mute}` && h.row()?.sounds === false && /muted/.test(String(r.message)), JSON.stringify(r).slice(0, 300));
r = await shell.voice('Mute the sounds, please');
check('…said again (with politeness) it stays off', r.ok && h.row()?.sounds === false);
r = await shell.voice('unmute the sounds');
check('"unmute the sounds" turns them on', r.ok && r.command === `amberx.${POLISH_SETTINGS_COMMANDS.unmute}` && h.row()?.sounds === true);
const lvl0 = h.row()!.level;
r = await shell.voice('calmer');
check('"calmer" steps the slider one level down', r.ok && h.row()!.level === lvl0 - 0.5 && /Middle/.test(String(r.message)));
r = await shell.voice('louder');
check('"louder" steps it up again', r.ok && h.row()!.level === lvl0);
await shell.voice('louder'); await shell.voice('louder'); r = await shell.voice('make it louder');
check('…and stops at loud, saying so', r.ok && h.row()!.level === 1 && /as loud as it goes/.test(String(r.message)));
r = await shell.voice('polish calm');
check('"polish calm" sets the level by its name', r.ok && h.row()!.level === -1);
for (const [said, key, value] of [['motion off', 'motion', false], ['turn the motion on', 'motion', true], ['glow off', 'glow', false], ['turn on glow', 'glow', true], ['sounds off', 'sounds', false], ['turn on the sounds', 'sounds', true], ['buzz on', 'buzz', true]] as const) {
  r = await shell.voice(said);
  check(`by voice: "${said}"`, r.ok && (h.row() as any)[key] === value, JSON.stringify(r).slice(0, 200));
}
r = await shell.voice('sound volume 30 percent');
check('by voice: "sound volume 30 percent"', r.ok && Math.abs(h.row()!.volume - 0.3) < 1e-9);
r = await shell.voice('sounds for done off');
check('by voice: "sounds for done off"', r.ok && h.row()!.kinds.done === false);
r = await shell.voice('quiet hours from 22 to 7');
check('by voice: "quiet hours from 22 to 7"', r.ok && same(h.row()!.quiet, { on: true, from: '22:00', to: '07:00' }));
r = await shell.voice('no quiet hours');
check('by voice: "no quiet hours"', r.ok && h.row()!.quiet.on === false);
check('what is said, in words', onOffOf('turn it off') === false && onOffOf('on') === true && onOffOf('') === null && levelOfWords('lively') === 0.5 && levelOfWords('as the skin says') === 0
  && volumeOfWords('40 percent') === 0.4 && volumeOfWords(0.2) === 0.2 && kindOfWords('when a window opens') === 'window-open' && kindOfWords('errors') === 'failed');
r = await shell.run(`amberx.${POLISH_SETTINGS_COMMANDS.preview}`, {}) as any;
check('the preview\'s button is a command too: it changes nothing', r.ok && /press feels/.test(String(r.message)));
r = await tap(`amberx.${POLISH_SETTINGS_COMMANDS.reset}`, {});
check('Reset puts everything back to its defaults, saved', r.ok && same({ ...h.row(), at: 0 }, { ...normalizePolishPrefs(null), at: 0 }));

/* ------------------------------------------------------------------ two people */

await tap(`amberx.${POLISH_SETTINGS_COMMANDS.glow}`, { on: false });
h.as('casey');
check('two people: a second person starts from the defaults, not from Brett\'s', (await polish.prefs()).glow === true && (await polish.panel()).root.glow === true);
await shell.voice('mute the sounds');
await shell.voice('louder');
check('…what they change is theirs', h.row('casey')?.sounds === false && h.row('casey')?.level === 0.5 && h.row('brett')?.sounds === true && h.row('brett')?.level === 0);
h.as('brett');
check('…and Brett\'s are as he left them', (await polish.prefs()).glow === false && (await polish.prefs()).sounds === true);

/* ------------------------------------------------------------------ less motion */

check('less motion asked for: the line shows beside Motion', polishPanel({}, { lessMotion: true }).lessMotion.shown === true && polishPanel({}, { lessMotion: true }).lessMotion.text === LESS_MOTION_LINE);
check('…not asked for: it does not', polishPanel({}, { lessMotion: false }).lessMotion.shown === false);
check('…the host cannot tell: the page decides (null), the line is there to show', polishPanel({}).lessMotion.shown === null && /short fades/.test(polishPanel({}).lessMotion.text));
check('…the line is next to the motion switch', polishPanel({}).lessMotion.address.startsWith(rowAt(polishPanel({}), 'polish.motion').address));

/* ------------------------------------------------------------------ every skin */

{
  const dir = path.join(fw, 'assets', 'skin');
  const skins = fs.readdirSync(dir).filter((f: string) => f.endsWith('.json')).map((f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  const pieces = ['depth.card', 'glow.picked', 'motion.press'];
  const bad: string[] = [];
  for (const skin of skins) for (const side of ['light', 'dark']) {
    const amt = (name: string, prefs: unknown) => pieceAmount(name, { skin, person: polishPersonOf(normalizePolishPrefs(prefs)), pieces });
    const calm = amt('depth.card', { level: -1 }), mid = amt('depth.card', {}), loud = amt('depth.card', { level: 1 });
    if (!(calm < mid && mid < loud)) bad.push(`${skin.id} ${side}: depth calm ${calm} middle ${mid} loud ${loud}`);
    if (amt('glow.picked', { glow: false }) !== 0) bad.push(`${skin.id} ${side}: glow off still glows`);
    if (amt('motion.press', { motion: false }) !== 0) bad.push(`${skin.id} ${side}: motion off still moves`);
    if (amt('glow.picked', { motion: false, glow: false }) !== 0 || amt('motion.press', { motion: false, glow: false }) !== 0) bad.push(`${skin.id} ${side}: all off still moves or glows`);
  }
  check(`every skin (${skins.length}), light and dark: the slider scales it calm to loud; off is off; all off is still and flat`, skins.length > 10 && bad.length === 0, bad.join('; '));
}

/* ------------------------------------------------------------------ quick */

{
  const t0 = performance.now();
  for (let i = 0; i < 500; i += 1) polishPanel({ level: (i % 9) / 4 - 1, quiet: { on: i % 2 === 0 } }, { lessMotion: i % 3 === 0 });
  const each = (performance.now() - t0) / 500;
  check('making the section is far under a frame (opening the settings is not slower)', each < 2, `${each.toFixed(3)} ms each`);
  const el = fakeEl();
  const t1 = performance.now();
  for (let i = 0; i < 2000; i += 1) applyPrefs(normalizePolishPrefs({ level: (i % 9) / 4 - 1 }), el);
  const apply = (performance.now() - t1) / 2000;
  check('putting the preferences on the root is far under a frame (nothing runs while scrolling)', apply < 0.5, `${apply.toFixed(4)} ms each`);
}

console.log(`settings-panel.test: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
}

void main();
