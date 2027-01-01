/**
 * lib-polish (ai.amberx.axf.polish, polish@1): the foundation's test.
 *
 *   npx -y tsx framework/libs/polish/polish.test.ts
 *
 *   the library     listed like the skins library (library@1, its description file and web entry, every field the
 *                   skins library is listed with, found by the build engine's list of libraries); its parts are the
 *                   engine's groups and what it says about levels, turns and signals is what the code holds
 *   the tokens      one complete contract: every group has its tokens, a middle for light and for dark, no one-off
 *                   motion over about a third of a second, the loading placeholder's own tokens reused, every token
 *                   in the framework's token registry
 *   a skin          one that says nothing gets the middle; its own value wins; a value off its list or range is the
 *                   middle; one side may differ; every shipped preset's look carries every token on both sides
 *   the manifest    an app turns a group or a piece up and down and cannot define a piece of its own
 *   the person      setPolish: the level and the switches on the root; everything off
 *   the keyframes   exist once: the customize and look tokens engines read the one set and write what they wrote
 *                   before; a name is never defined twice
 *   the pieces      registered and looked up by name; a piece never brings a token or keyframes of its own
 *   signals         reach listeners; no listener, nothing happens
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  POLISH_AMOUNTS, POLISH_AMOUNT_VARS, POLISH_APP_VARS, POLISH_ATTRS, POLISH_CHOICES, POLISH_FRAME, POLISH_GROUPS, POLISH_KEYFRAMES, POLISH_KEYFRAME_NAMES, POLISH_LEVELS, POLISH_LEVEL_IDS,
  POLISH_LEVEL_VAR, POLISH_LIBRARY_ID, POLISH_MAX_MS, POLISH_MIDDLE, POLISH_PERSON_VARS, POLISH_SOUND_SET, POLISH_TOKENS, POLISH_TOKEN_IDS, POLISH_TURN_ATTRS, POLISH_TURN_IDS, POLISH_VARS, SIGNAL_KINDS,
  amountOf, appPolishProblems, applyPolishScope, getPiece, getPolish, hasKeyframes, hasPiece, keyframeNames, keyframes, keyframesCss, keyframesOf, levelAt, listPieces, manifestPolish,
  onPieces, onPolish, onSignal, pieceAmount, pieceNames, pieceProblems, polishCss, polishLibrary, polishProblems, polishRoot, polishScope, polishSkin, polishToken, polishValues,
  polishVars, registerKeyframes, registerPiece, setPolish, signal, signalListeners, tokensOf,
  type PolishElement, type PolishSignal,
} from './index';
import { appManifestProblems } from '../../core/amberx-apps';
import { lookCss, shellLook, type LookAssets } from '../../core/amberx-look';
import { CUSTOM_KEYFRAMES } from '../../core/engines/customize';
import { lookCss as lookTokensCss } from '../../core/engines/looktokens';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
const proc = (globalThis as any).process;

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fw = path.join(here, '..', '..');
const root = path.join(fw, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
const json = (rel: string) => JSON.parse(read(rel));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : String(detail)}`}`);
}
const throws = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } };

/** A stand-in for an element: just what the library touches. */
class Node implements PolishElement {
  attrs: Record<string, string> = {};
  vars: Record<string, string> = {};
  setAttribute(n: string, v: string) { this.attrs[n] = v; }
  removeAttribute(n: string) { delete this.attrs[n]; }
  style = { setProperty: (n: string, v: string) => { this.vars[n] = v; }, removeProperty: (n: string) => { delete this.vars[n]; } };
}

/* ================================================================== the library, listed like the skins library */

const lib = json('framework/libs/polish/library.json');
const skinsLib = json('framework/libs/skins/library.json');
check('the library has its id, module, a name, a version and a description', lib.$axf === 'library@1' && lib.id === 'ai.amberx.axf.polish' && lib.module === 'lib-polish' && /^\d+\.\d+\.\d+$/.test(lib.version) && typeof lib.name === 'string' && !!lib.name && String(lib.description).length > 200);
check('it carries every field the skins library is listed with', same(Object.keys(skinsLib).filter((k) => !['skins', 'settingsNone'].includes(k) && !(k in lib)), []), Object.keys(skinsLib).filter((k) => !(k in lib)));
check('it has its description file (README.md) and its web entry (index.ts), as the skins library has', ['README.md', 'index.ts', 'library.json'].every((f) => fs.existsSync(path.join(here, f))) && ['README.md', 'index.ts', 'library.json'].every((f) => fs.existsSync(path.join(fw, 'libs', 'skins', f))));
check('the library file and the code name the same library', POLISH_LIBRARY_ID === lib.id && polishLibrary.id === lib.id && polishLibrary.version === lib.version);
check('it lists its settings: the level and the three switches', same(lib.settings.map((s: { key: string }) => s.key), ['axf.polish.level', 'axf.polish.motion', 'axf.polish.glow', 'axf.polish.sounds']) && lib.settings.every((s: { label?: string; kind?: string; default?: unknown; level?: string }) => !!s.label && !!s.kind && s.default !== undefined && !!s.level));
check('the level setting offers the levels, the middle by default', same(lib.settings[0].options, POLISH_LEVEL_IDS) && lib.settings[0].default === POLISH_MIDDLE);
check('every part the library lists is a group of the engine, in the same order', same(lib.parts.map((p: { id: string }) => p.id), POLISH_GROUPS));
for (const [k, f] of Object.entries(lib.engines)) check(`the library's ${k} is where it says (${f})`, fs.existsSync(path.join(root, String(f))));
check('what it says about levels, turns, signals, the sound set and the longest motion is what the code holds', lib.polish.frame === POLISH_FRAME && same(lib.polish.levels, POLISH_LEVEL_IDS) && lib.polish.middle === POLISH_MIDDLE && same(lib.polish.turns, POLISH_TURN_IDS) && same(lib.polish.signals, SIGNAL_KINDS) && lib.polish.soundSet === POLISH_SOUND_SET && lib.polish.maxMotionMs === POLISH_MAX_MS);
{
  const { listLibraries } = await import(path.join(fw, 'cli', 'libraries.mjs'));
  const listed = listLibraries() as Array<{ id: string; module: string; ports?: Record<string, unknown> }>;
  const mine = listed.find((l) => l.id === lib.id);
  const skins = listed.find((l) => l.id === skinsLib.id);
  check('the build engine lists it, the way it lists the skins library', !!mine && !!skins && mine.module === 'lib-polish' && same(Object.keys(mine.ports ?? {}), Object.keys(skins.ports ?? {})));
}
check('every app gets it by itself: the look every app wears is compiled with it', /from '\.\/engines\/polish\.mjs'/.test(read('framework/core/amberx-look.ts')) && /polishSkin\(skin\)/.test(read('framework/core/amberx-look.ts')));

/* ================================================================== the tokens: one complete contract */

check('every group has its tokens', POLISH_GROUPS.every((g) => tokensOf(g).length > 0) && POLISH_TOKENS.every((t) => POLISH_GROUPS.includes(t.group)));
check('no token and no field is there twice', new Set(POLISH_TOKEN_IDS).size === POLISH_TOKEN_IDS.length && new Set(POLISH_TOKENS.map((t) => `${t.group}.${t.key}`)).size === POLISH_TOKENS.length && new Set(POLISH_VARS).size === POLISH_VARS.length);
check('every token is named like --fx-motion', POLISH_VARS.every((v) => /^--fx-(motion|depth|glow|skeleton|sound|polish)-[a-z0-9]+(-[a-z0-9]+)*$/.test(v)), POLISH_VARS.filter((v) => !/^--fx-(motion|depth|glow|skeleton|sound|polish)-/.test(v)));
check('every token has a good middle for light and for dark', POLISH_TOKENS.every((t) => (['light', 'dark'] as const).every((s) => t.kind === 'choice' ? Object.hasOwn(POLISH_CHOICES[t.choices!]!, String(t.middle[s])) : t.kind === 'word' ? typeof t.middle[s] === 'string' : typeof t.middle[s] === 'number' && (t.middle[s] as number) >= t.min! && (t.middle[s] as number) <= t.max!)));
check('motion: short, medium and long, in that order, none over about a third of a second', (() => {
  const ms = (id: string) => polishToken(id)!;
  const [s, m, l] = [ms('--fx-motion-short'), ms('--fx-motion-medium'), ms('--fx-motion-long')];
  return (s.middle.dark as number) < (m.middle.dark as number) && (m.middle.dark as number) < (l.middle.dark as number) && [s, m, l].every((t) => t.max === POLISH_MAX_MS) && POLISH_MAX_MS <= 340
    && POLISH_TOKENS.filter((t) => t.kind === 'ms' && !t.loop).every((t) => t.max! <= POLISH_MAX_MS);
})());
check('motion: how springy, how far, press depth, scale amounts and the stagger gap', ['--fx-motion-spring', '--fx-motion-travel', '--fx-motion-press', '--fx-motion-scale', '--fx-motion-scale-hover', '--fx-motion-stagger'].every((id) => polishToken(id)?.group === 'motion'));
check('depth: one shadow, edge light and background for page, card, raised card, menu and window; lift and sink', ['page', 'card', 'raised', 'menu', 'window'].every((l) => ['shadow', 'edge', 'bg'].every((p) => polishToken(`--fx-depth-${l}-${p}`)?.group === 'depth')) && !!polishToken('--fx-depth-lift') && !!polishToken('--fx-depth-sink'));
check('glow: how strong, for focused, picked, running and new', ['focus', 'picked', 'running', 'new'].every((k) => polishToken(`--fx-glow-${k}`)?.kind === 'number' && polishToken(`--fx-glow-${k}-color`)?.kind === 'choice'));
check('loading: the loading placeholder\'s own tokens are reused, with the angle, the delay and the blur', ['--fx-skeleton-bg', '--fx-skeleton-shine-color', '--fx-skeleton-radius', '--fx-skeleton-motion', '--fx-skeleton-angle', '--fx-skeleton-delay', '--fx-skeleton-blur'].every((id) => polishToken(id)?.group === 'loading'));
{
  const { tokenMapIds } = await import(path.join(fw, 'core', 'engines', 'token-registry.mjs'));
  const map = new Set<string>(tokenMapIds());
  check('the reused ones are the token map\'s loading placeholder tokens, not new names for them', ['--fx-skeleton-bg', '--fx-skeleton-shine-color', '--fx-skeleton-radius', '--fx-skeleton-motion'].every((id) => map.has(id)));
}
check('sound: which set (middle unless the skin names one) and the skin\'s loudness', polishToken('--fx-sound-set')?.middle.dark === 'middle' && polishToken('--fx-sound-volume')?.kind === 'number');
check('one overall loudness from calm to loud, the middle as the skin says', same(POLISH_LEVEL_IDS, ['calm', 'soft', 'middle', 'lively', 'loud']) && POLISH_LEVELS.every((l, i) => i === 0 || l.k > POLISH_LEVELS[i - 1]!.k) && POLISH_LEVELS.find((l) => l.id === POLISH_MIDDLE)?.k === 1 && POLISH_VARS.includes(POLISH_LEVEL_VAR));
check('every group has one amount, worked out from the skin, the app and the person', POLISH_GROUPS.every((g) => { const f = POLISH_AMOUNTS[POLISH_AMOUNT_VARS[g]]!; return f.includes(`var(${POLISH_LEVEL_VAR})`) && f.includes(`var(${POLISH_APP_VARS[g]})`) && f.includes(`var(${POLISH_PERSON_VARS.level})`); })
  && POLISH_AMOUNTS['--fx-motion-amount']!.includes(POLISH_PERSON_VARS.motion) && POLISH_AMOUNTS['--fx-glow-amount']!.includes(POLISH_PERSON_VARS.glow) && POLISH_AMOUNTS['--fx-sound-amount']!.includes(POLISH_PERSON_VARS.sounds));
check('no choice is a colour, a size or a font of its own: each comes to the look\'s tokens', Object.values(POLISH_CHOICES).every((list) => Object.values(list).every((v) => !/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\d(px|rem|em)\b/i.test(v))));
{
  const registry = new Set<string>((json('framework/schemas/token-registry.json').tokens as Array<{ id: string }>).map((t) => t.id));
  const missing = POLISH_VARS.filter((v) => !registry.has(v));
  check('every token is in the framework\'s token registry', missing.length === 0, missing);
}

/* ================================================================== a skin: the middle, or its own */

const nothing = polishValues({ id: 'plain', data: {} }, 'dark');
check('a skin that says nothing gets the middle setting, every token', nothing.level === 'middle' && nothing.k === 1 && POLISH_TOKENS.every((t) => nothing.from[t.id] === 'middle' && nothing.values[t.id] === t.middle.dark));
check('no skin at all is the middle too, light and dark', same(polishVars(null, 'light'), polishVars({ data: {} }, 'light')) && same(polishVars(undefined, 'dark'), polishVars({ data: { polish: {} } }, 'dark')));
check('its variables are every token, the loudness, the person\'s and the app\'s at "as it is", and the amounts', same(Object.keys(polishVars(null)).sort(), [...POLISH_VARS].sort()) && polishVars(null)[POLISH_LEVEL_VAR] === '1' && [...Object.values(POLISH_PERSON_VARS), ...Object.values(POLISH_APP_VARS)].every((v) => polishVars(null)[v] === '1'));
check('the middle differs between light and dark where it should (the edge light, the shimmer\'s light)', (() => { const p = polishSkin(null); return Object.keys(p.light).length > 0 && same(Object.keys(p.light), Object.keys(p.dark)) && '--fx-skeleton-shine-color' in p.light && '--fx-depth-card-edge' in p.dark && '--fx-motion-short' in p.base; })());

const SHARP = { id: 'sharp', data: { polish: { level: 'calm', motion: { short: 60, medium: 100, long: 140, spring: 0, travel: 0.5 }, depth: { cardShadow: 'none' }, glow: { focus: 0.1, freshColor: 'warning' }, loading: { speed: 900 }, sound: { set: 'clicks', volume: 0.2 }, light: { depth: { cardEdge: 'none' } } } } };
const sharpDark = polishValues(SHARP, 'dark');
const sharpVars = polishVars(SHARP, 'dark');
check('a skin\'s value wins over the middle', sharpDark.values['--fx-motion-short'] === 60 && sharpDark.from['--fx-motion-short'] === 'skin' && sharpVars['--fx-motion-short'] === '60ms' && sharpVars['--fx-motion-long'] === '140ms' && sharpVars['--fx-depth-card-shadow'] === POLISH_CHOICES.shadow!.none && sharpVars['--fx-glow-new-color'] === 'var(--fx-warning)' && sharpVars['--fx-skeleton-motion'] === '900ms' && sharpVars['--fx-sound-set'] === '"clicks"' && sharpVars['--fx-sound-volume'] === '0.2');
check('what it does not set stays the middle', sharpDark.from['--fx-motion-stagger'] === 'middle' && sharpVars['--fx-motion-stagger'] === polishVars(null)['--fx-motion-stagger'] && sharpVars['--fx-glow-picked'] === polishVars(null)['--fx-glow-picked']);
check('the skin\'s loudness is its own: calm is under the middle, loud over it', sharpDark.level === 'calm' && Number(sharpVars[POLISH_LEVEL_VAR]) < 1 && Number(polishVars({ data: { polish: { level: 'loud' } } })[POLISH_LEVEL_VAR]) > 1);
check('no spring is a plain ease out, a full one overshoots', sharpVars['--fx-motion-spring'] === 'cubic-bezier(.34, 1, .64, 1)' && polishVars({ data: { polish: { motion: { spring: 1 } } } })['--fx-motion-spring'] === 'cubic-bezier(.34, 2.12, .64, 1)');
check('a value for one side only is that side\'s', polishVars(SHARP, 'light')['--fx-depth-card-edge'] === POLISH_CHOICES.edge!.none && polishVars(SHARP, 'dark')['--fx-depth-card-edge'] === polishVars(null, 'dark')['--fx-depth-card-edge']);
const BAD = { data: { polish: { level: 'deafening', motion: { long: 900, short: '60ms', travel: -1 }, depth: { cardShadow: '0 0 9px red', windowBg: '#fff' }, sound: { set: 'My Set!' }, extra: { x: 1 }, glow: { shine: 1 } } } }; // theme-ok: what the library must refuse
check('a value off its list or out of its range is the middle (a motion over a third of a second, a colour of its own)', same(polishVars(BAD, 'dark'), polishVars(null, 'dark')));
check('and the skin is told what is wrong with it', (() => { const p = polishProblems(BAD); return p.length === 9 && p.some((x) => x.includes('polish.motion.long') && x.includes(String(POLISH_MAX_MS))) && p.some((x) => x.includes('polish.extra')) && p.some((x) => x.includes('polish.glow.shine')) && p.some((x) => x.includes('polish.level')); })(), polishProblems(BAD));
check('a sound skin has nothing wrong with it; a skin that says nothing has nothing wrong either', same(polishProblems(SHARP), []) && same(polishProblems({ data: {} }), []));

{
  const assetFile = (type: string, id: string) => path.join(fw, 'assets', type, `${id}.json`);
  const assets: LookAssets = (type, id) => (id && fs.existsSync(assetFile(type, id)) ? JSON.parse(fs.readFileSync(assetFile(type, id), 'utf8')) : null);
  const presets: string[] = ['amberx-starter', ...skinsLib.skins.presets];
  const short: string[] = [];
  for (const id of presets) {
    const look = shellLook(assets, null, id);
    if (look.skin.id !== id) { short.push(`${id}: not worn`); continue; }
    for (const side of ['light', 'dark'] as const) {
      const all = { ...look.vars.base, ...look.vars[side] };
      const miss = POLISH_VARS.filter((v) => !all[v]);
      if (miss.length) short.push(`${id} ${side}: ${miss.join(', ')}`);
    }
    const css = lookCss(look);
    if (!POLISH_VARS.every((v) => css.includes(`${v}: `))) short.push(`${id}: its stylesheet leaves a token out`);
    const said = polishProblems(assets('skin', id) as never);
    if (said.length) short.push(`${id}: ${said.join('; ')}`);
  }
  check(`the look of every shipped skin (${presets.length}) carries every token, light and dark, with nothing to add in an app`, short.length === 0, short);
  const terminal = shellLook(assets, null, 'terminal');
  check('a shipped skin that says nothing wears the middle', assets('skin', 'terminal')?.data?.polish !== undefined || same(Object.fromEntries(POLISH_VARS.map((v) => [v, { ...terminal.vars.base, ...terminal.vars.dark }[v]])), polishVars(null, 'dark')));
}

/* ================================================================== the app's manifest: up or down, never its own */

const APP = { $axf: 'amberx-app@1', id: 'notes', name: 'Notes', icon: 'notes', plugins: [], noSettings: 'Nothing to set: it is a test of the manifest and holds no settings of its own.' };
check('an app manifest may turn a group and a piece up or down', same(appManifestProblems({ ...APP, polish: { motion: 'down', glow: 'up', 'sound.done': 'off', 'motion.window-open': 'normal' } }), []), appManifestProblems({ ...APP, polish: { motion: 'down', glow: 'up', 'sound.done': 'off' } }));
check('an app manifest with no polish is as it was', same(appManifestProblems(APP), []));
const OWN = [
  { 'motion.wobble': { keyframes: '@keyframes wobble{50%{transform:rotate(3deg)}}', ms: 900 } },
  { motion: 2 },
  { motion: '900ms' },
  { wobble: 'up' },
  { keyframes: 'up' },
  { '--fx-motion-long': 'up' }, // theme-ok: what the library must refuse
  { 'sound.done': 'https://example.com/ding.mp3' },
];
check('it cannot define a piece of its own: a time, keyframes, a token, a sound file are all refused', OWN.every((polish) => appManifestProblems({ ...APP, polish }).some((p) => p.startsWith('polish'))) && appManifestProblems({ ...APP, polish: 'loud' }).length === 1, OWN.map((polish) => appManifestProblems({ ...APP, polish }).join(' | ')));
check('and nothing of such a block is read: the app stays as the skin says', OWN.every((polish) => { const t = manifestPolish({ ...APP, polish }); return POLISH_GROUPS.every((g) => t.groups[g] === 1) && Object.keys(t.pieces).length === 0 && same(polishScope({ ...APP, polish }).vars, {}); }));
{
  const down = polishScope({ ...APP, polish: { motion: 'down', sound: 'off', glow: 'up' } });
  check('turning a group down, up and off sets its number on the app\'s root, and the amounts are worked out again there', Number(down.vars[POLISH_APP_VARS.motion]) < 1 && Number(down.vars[POLISH_APP_VARS.glow]) > 1 && down.vars[POLISH_APP_VARS.sound] === '0' && !(POLISH_APP_VARS.depth in down.vars) && Object.keys(POLISH_AMOUNTS).every((a) => down.vars[a] === POLISH_AMOUNTS[a]));
  check('an app that turns nothing puts nothing on its root', same(polishScope(APP).vars, {}) && same(polishScope(APP).attrs, {}));
  check('in numbers: down is less than as it is, up is more, off is nothing', pieceAmount('motion.x', { manifest: { ...APP, polish: { motion: 'down' } } }) < pieceAmount('motion.x') && pieceAmount('motion.x', { manifest: { ...APP, polish: { motion: 'up' } } }) > pieceAmount('motion.x') && pieceAmount('motion.x', { manifest: { ...APP, polish: { motion: 'off' } } }) === 0 && pieceAmount('motion.x') === 1);
  check('the order: the skin\'s loudness, then the app\'s turn, then the person\'s level', pieceAmount('glow.x', { skin: { data: { polish: { level: 'loud' } } }, manifest: { polish: { glow: 'down' } }, person: { level: 'calm' } }) === Math.round(1.6 * 0.5 * 0.4 * 10000) / 10000);
}

/* ================================================================== the person: setPolish */

{
  const page = new Node();
  const heard: string[] = [];
  const off = onPolish((p) => heard.push(`${p.level}:${p.motion}:${p.glow}:${p.sounds}`));
  check('before anything is set: the middle, everything on', same([getPolish().level, getPolish().motion, getPolish().glow, getPolish().sounds], ['middle', true, true, true]));
  const loud = setPolish({ level: 'loud' }, page);
  check('setPolish puts the level on the root as an attribute and a number', loud.level === 'loud' && page.attrs[POLISH_ATTRS.level] === 'loud' && Number(page.vars[POLISH_PERSON_VARS.level]) > 1 && page.attrs[POLISH_ATTRS.motion] === 'on' && page.vars[POLISH_PERSON_VARS.motion] === '1');
  const allOff = setPolish({ level: 'calm', motion: false, glow: false, sounds: false }, page);
  check('setPolish with everything off: three switches off on the root, as attributes and as 0', !allOff.motion && !allOff.glow && !allOff.sounds
    && same([page.attrs[POLISH_ATTRS.motion], page.attrs[POLISH_ATTRS.glow], page.attrs[POLISH_ATTRS.sounds], page.attrs[POLISH_ATTRS.level]], ['off', 'off', 'off', 'calm'])
    && same([page.vars[POLISH_PERSON_VARS.motion], page.vars[POLISH_PERSON_VARS.glow], page.vars[POLISH_PERSON_VARS.sounds]], ['0', '0', '0']) && Number(page.vars[POLISH_PERSON_VARS.level]) < 1);
  check('with everything off nothing moves, glows or plays, and depth and loading looks stay (calmer)', pieceAmount('motion.x', { person: getPolish() }) === 0 && pieceAmount('glow.x', { person: getPolish() }) === 0 && pieceAmount('sound.x', { person: getPolish() }) === 0 && pieceAmount('depth.x', { person: getPolish() }) === 0.4 && pieceAmount('loading.x', { person: getPolish() }) === 0.4);
  check('it sets only the person\'s own: no token of the skin is touched', Object.keys(page.vars).every((v) => Object.values(POLISH_PERSON_VARS).includes(v)) && Object.keys(page.attrs).every((a) => Object.values(POLISH_ATTRS).includes(a)));
  setPolish({ sounds: true }, page);
  check('what is left out stays as it was', getPolish().level === 'calm' && getPolish().sounds && !getPolish().motion && page.attrs[POLISH_ATTRS.sounds] === 'on' && page.attrs[POLISH_ATTRS.motion] === 'off');
  check('a level may be a number from calm (0) to loud (1)', levelAt(0).id === 'calm' && levelAt(0.5).id === 'middle' && levelAt(1).id === 'loud' && levelAt(7).id === 'loud' && setPolish({ level: 0.75 }, page).level === 'lively' && polishRoot({ level: 'nonsense' as never }).level === 'middle');
  check('whoever listens hears each change', heard.length === 4 && heard[1] === 'calm:false:false:false');
  off();
  check('with no page it still answers (a server, a test)', setPolish({ level: 'middle', motion: true, glow: true, sounds: true }, null).level === 'middle' && heard.length === 4);
}

/* ================================================================== the keyframes exist once */

const OLD_CUSTOM = [
  '@keyframes axf-cu-fade{from{opacity:0}}',
  '@keyframes axf-cu-slide-down{from{opacity:0;transform:translateY(-12px)}}',
  '@keyframes axf-cu-slide-up{from{opacity:0;transform:translateY(12px)}}',
  '@keyframes axf-cu-slide-start{from{opacity:0;transform:translateX(-16px)}}',
  '@keyframes axf-cu-scale{from{opacity:0;transform:scale(.92)}}',
  '@keyframes axf-cu-bounce{0%{opacity:0;transform:scale(.8)}60%{opacity:1;transform:scale(1.05)}100%{transform:scale(1)}}',
  '@keyframes axf-cu-flip{from{opacity:0;transform:perspective(400px) rotateX(-70deg)}}',
  '@keyframes axf-cu-blur{from{opacity:0;filter:blur(6px)}}',
  '@keyframes axf-cu-pulse{50%{transform:scale(1.06)}}',
  '@keyframes axf-cu-flash{from{background:var(--axf-cu-click)}}',
].join('\n');
const OLD_LOOK = [
  '@keyframes axf-look-fade{from{opacity:0}to{opacity:1}}',
  '@keyframes axf-look-slide{from{opacity:0;transform:translateY(calc(var(--fx-space) * -2))}to{opacity:1;transform:none}}',
  '@keyframes axf-look-pop{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:none}}',
];
check('the customize engine writes exactly the keyframes it wrote before, from the one set', CUSTOM_KEYFRAMES === OLD_CUSTOM && CUSTOM_KEYFRAMES === keyframesCss(keyframesOf('axf-cu-')));
{
  const css = lookTokensCss({ entrance: 'pop' }, { scope: '.s', base: '.b', p: 'x', for: 'banner' });
  check('the look tokens engine writes exactly the keyframes it wrote before, from the one set', css.endsWith(OLD_LOOK.join('\n')) && css.includes('animation:axf-look-pop var(--fx-motion) ease-out both') && !lookTokensCss({ compact: 50 }, { scope: '.s', base: '.b', p: 'x', for: 'banner' }).includes('@keyframes'));
}
check('the set holds each of them under its own name, once', same(POLISH_KEYFRAME_NAMES, [...keyframesOf('axf-cu-'), ...keyframesOf('axf-look-')]) && POLISH_KEYFRAME_NAMES.length === 13 && POLISH_KEYFRAME_NAMES.every((n) => POLISH_KEYFRAMES[n]!.startsWith(`@keyframes ${n}{`)) && keyframesCss(['axf-cu-fade', 'axf-cu-fade', 'nope']) === POLISH_KEYFRAMES['axf-cu-fade']);
{
  // nowhere else in the engines or the library is one of them written out: one set, not a second and not a third
  const where: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir) as string[]) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p); continue; }
      if (!/\.(ts|tsx|mjs|css)$/.test(name) || /\.test\.|\.d\.mts$/.test(name)) continue;
      const n = (fs.readFileSync(p, 'utf8').match(/@keyframes\s+axf-(cu|look)-/g) ?? []).length;
      if (n) where.push(`${path.relative(root, p)}: ${n}`);
    }
  };
  for (const d of ['core', 'react', 'ui', 'libs']) walk(path.join(fw, d));
  check('they are written out in one file only, the engine of the set', same(where, ['framework/core/engines/polish.mjs: 13']), where);
}
{
  registerKeyframes({ 'axf-polish-test-rise': '@keyframes axf-polish-test-rise{from{opacity:0}}' });
  registerKeyframes({ 'axf-polish-test-rise': '@keyframes axf-polish-test-rise { from { opacity: 0 } }' });
  check('a piece adds its keyframes to the set; the same ones again change nothing', hasKeyframes('axf-polish-test-rise') && keyframeNames().filter((n) => n === 'axf-polish-test-rise').length === 1 && keyframes(['axf-polish-test-rise', 'axf-polish-test-rise']) === '@keyframes axf-polish-test-rise{from{opacity:0}}');
  check('a name that is in the set is never defined a second time with other steps', throws(() => registerKeyframes({ 'axf-polish-test-rise': '@keyframes axf-polish-test-rise{from{opacity:.5}}' })).includes('already') && throws(() => registerKeyframes({ 'axf-cu-fade': '@keyframes axf-cu-fade{from{opacity:.2}}' })).includes('already') && keyframes(['axf-cu-fade']) === POLISH_KEYFRAMES['axf-cu-fade']); // theme-ok: what the library must refuse
  check('keyframes are one block under their own name', !!throws(() => registerKeyframes({ 'axf-polish-a': '@keyframes axf-polish-b{from{opacity:0}}' })) && !!throws(() => registerKeyframes({ wobble: '@keyframes wobble{from{opacity:0}}' })) && !!throws(() => registerKeyframes({ 'axf-polish-two': '@keyframes axf-polish-two{from{opacity:0}}@keyframes x{to{opacity:1}}' })) && !hasKeyframes('axf-polish-two'));
}

/* ================================================================== the named pieces */

{
  let told = 0;
  const stop = onPieces(() => { told += 1; });
  check('no piece is registered by the foundation itself', listPieces().length === 0 && polishCss() === '');
  const rise = { name: 'motion.test-rise', label: 'A test thing rises in', tokens: ['--fx-motion-long', '--fx-motion-travel', '--fx-motion-amount', '--fx-surface'], keyframes: ['axf-polish-test-rise'], css: '.axf-polish-test{animation:axf-polish-test-rise var(--fx-motion-long) var(--fx-motion-spring) both}', run: () => 'ran' };
  const ding = { name: 'sound.test-done', label: 'A test sound when something is done', signals: ['done'] as const };
  const takeOut = registerPiece(rise);
  registerPiece(ding);
  check('a piece registers itself and is looked up by name', hasPiece('motion.test-rise') && getPiece('motion.test-rise')?.group === 'motion' && getPiece('motion.test-rise')?.label === rise.label && typeof getPiece('motion.test-rise')?.run === 'function' && getPiece('sound.test-done')?.group === 'sound' && getPiece('motion.nope') === null && told === 2);
  check('pieces are listed in the order they came, whole or by group', same(pieceNames(), ['motion.test-rise', 'sound.test-done']) && same(pieceNames('sound'), ['sound.test-done']) && same(pieceNames('depth'), []));
  check('the same piece again changes nothing; another under its name is refused', (registerPiece(rise), listPieces().length === 2) && throws(() => registerPiece({ ...rise })).includes('registered already'));
  check('the stylesheet is the pieces\' rules with the keyframes they use, once', polishCss() === `@keyframes axf-polish-test-rise{from{opacity:0}}\n${rise.css}`);
  check('a piece never brings a token of its own', pieceProblems({ name: 'motion.x', label: 'x', tokens: ['--fx-motion-extra-long'] }).length === 1 && pieceProblems({ name: 'motion.x', label: 'x', css: '.x{--fx-motion-long:2s}' }).length === 1 && pieceProblems({ name: 'glow.x', label: 'x', tokens: ['--fx-accent', '--fx-glow-new', '--fx-glow-amount'] }).length === 0 && !!throws(() => registerPiece({ name: 'motion.x', label: 'x', tokens: ['--fx-polish-mine'] }))); // theme-ok: what the library must refuse
  check('nor keyframes outside the set', pieceProblems({ name: 'motion.x', label: 'x', css: '@keyframes mine{to{opacity:1}}' }).length === 1 && pieceProblems({ name: 'motion.x', label: 'x', keyframes: ['axf-nope'] }).length === 1 && pieceProblems({ name: 'motion.x', label: 'x', css: '.x{animation:axf-nope 1s}' }).length === 1 && pieceProblems({ name: 'motion.x', label: 'x', css: '.x{animation:axf-cu-fade var(--fx-motion-short)}[data-fx-polish-motion=\'off\'] .x{animation:none}' }).length === 0);
  check('a piece has a name in a group, plain words, and answers only real signals', pieceProblems({ name: 'wobble', label: 'x' }).length === 1 && pieceProblems({ name: 'shine.x', label: 'x' }).length === 1 && pieceProblems({ name: 'motion.x', label: '' }).length === 1 && pieceProblems({ name: 'sound.x', label: 'x', signals: ['exploded' as never] }).length === 1);

  // the manifest, now that pieces are known
  check('an app may turn a registered piece; a piece nobody registered is not one it can name', same(appPolishProblems({ 'motion.test-rise': 'down', sound: 'off' }), []) && appPolishProblems({ 'motion.made-up': 'up' }).some((p) => p.includes('never writes its own')));
  const win = new Node();
  const scope = applyPolishScope(win, { ...APP, polish: { 'motion.test-rise': 'off', 'sound.test-done': 'up', 'motion.made-up': 'up', depth: 'down' } });
  check('the app\'s turns go on its root: the pieces by name, the group as a number; a made-up piece is left out', win.attrs[POLISH_TURN_ATTRS.off] === 'motion.test-rise' && win.attrs[POLISH_TURN_ATTRS.up] === 'sound.test-done' && !(POLISH_TURN_ATTRS.down in win.attrs) && win.vars[POLISH_APP_VARS.depth] === '0.5' && win.vars['--fx-depth-amount'] === POLISH_AMOUNTS['--fx-depth-amount'] && !('motion.made-up' in scope.turns.pieces));
  check('a piece turned off shows nothing, one turned up shows more, one that is not registered nothing', amountOf('motion.test-rise', { manifest: { ...APP, polish: { 'motion.test-rise': 'off' } } }) === 0 && amountOf('sound.test-done', { manifest: { ...APP, polish: { 'sound.test-done': 'up' } } }) === 1.5 && amountOf('motion.test-rise') === 1 && amountOf('motion.made-up') === 0);
  applyPolishScope(win, APP);
  check('another manifest leaves nothing of the first behind', same(win.attrs, {}) && same(win.vars, {}));
  takeOut();
  check('a piece can be taken out again', !hasPiece('motion.test-rise') && same(pieceNames(), ['sound.test-done']) && told === 3);
  stop();
}

/* ================================================================== signals */

check('the kinds, exactly', same(SIGNAL_KINDS, ['window-open', 'window-close', 'switch', 'done', 'failed', 'notice', 'removed']));
check('a signal with no listener does nothing', signalListeners() === 0 && SIGNAL_KINDS.every((k) => signal(k, { userCaused: true }) === 0));
{
  const a: PolishSignal[] = [];
  const b: string[] = [];
  const offA = onSignal((s) => a.push(s));
  const offBad = onSignal(() => { throw new Error('a listener of its own trouble'); });
  const offB = onSignal((s) => b.push(s.kind));
  const heard = signal('window-open', { userCaused: true });
  signal('done');
  check('signals reach every listener, with whether the person caused it', same(a, [{ kind: 'window-open', userCaused: true }, { kind: 'done', userCaused: false }]) && same(b, ['window-open', 'done']));
  check('a listener that throws stops neither the others nor the caller', heard === 2 && b.length === 2);
  check('a kind that is not one reaches nobody', signal('exploded' as never) === 0 && a.length === 2);
  for (const k of SIGNAL_KINDS) signal(k, { userCaused: false });
  check('every kind is heard', same(b.slice(2), SIGNAL_KINDS));
  offA(); offBad(); offB();
  check('one that stopped listening hears no more', signal('failed') === 0 && a.length === 2 + SIGNAL_KINDS.length && signalListeners() === 0);
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ polish library (polish@1): ${passed} checks, ${POLISH_TOKENS.length} tokens, ${POLISH_KEYFRAME_NAMES.length} keyframes, ${SIGNAL_KINDS.length} signals`);
if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
