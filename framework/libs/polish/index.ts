/**
 * lib-polish (ai.amberx.axf.polish, polish@1): motion, depth, glow, loading looks and little sounds for every app
 * (Brett, Dec 31 2026: "Why did they look so bland ... Everything looks very bland." / "Whoa. Yo, I need that right
 * now."). One library every app and plugin gets by itself: its tokens join the look every app wears
 * (framework/core/amberx-look.ts), so there is nothing to add in an app.
 *
 *   tokens.ts    the ONE token contract: how long, how springy, how far, how deep a shadow, how strong a glow, which
 *                sound; each skin sets its own (`data.polish`), a skin that says nothing gets the middle
 *   signals.ts   `signal(kind, { userCaused })` and `onSignal(handler)`: what the shared drawing code says happened
 *   index.ts     this file: the named pieces (`registerPiece`), the one keyframe set, and `setPolish`
 *
 * The pieces are files of their own beside these (motion.ts, depth.ts, loading.ts, sounds.ts). Each registers what
 * it holds when it is loaded, and never edits this file:
 *
 *   import { registerKeyframes, registerPiece } from './index';
 *   registerKeyframes({ 'axf-polish-rise': '@keyframes axf-polish-rise{from{opacity:0;transform:translateY(var(--fx-motion-travel))}}' });
 *   registerPiece({ name: 'motion.window-open', label: 'A window slides and fades open', tokens: ['--fx-motion-long', '--fx-motion-travel', '--fx-motion-amount'], keyframes: ['axf-polish-rise'], css: '…' });
 *
 * A piece is named `<group>.<name>` (groups: motion, depth, glow, loading, sound), reads only tokens of the contract
 * and of the look, and draws only with keyframes of the one set (`registerKeyframes` adds to it; a name is never
 * defined twice). `polishCss()` is every piece's stylesheet with the keyframes they use, once.
 *
 * What a piece ends up with, in this order: the skin's value (or the middle), then the app's manifest turning a piece
 * up or down (`polish` in app.manifest.json; `applyPolishScope` on the app's root), then the person's level and
 * switches (`setPolish`).
 *
 * The root attributes and variables `setPolish` sets, which every piece obeys:
 *
 *   data-fx-polish-level="calm|soft|middle|lively|loud"   the person's level        --fx-polish-person     its number (middle = 1)
 *   data-fx-polish-motion="on|off"                        off = nothing moves       --fx-polish-motion-on  1 | 0
 *   data-fx-polish-glow="on|off"                          off = nothing glows       --fx-polish-glow-on    1 | 0
 *   data-fx-polish-sounds="on|off"                        off = nothing plays       --fx-polish-sound-on   1 | 0
 *
 * A piece's rule for a switch: `[data-fx-polish-motion='off'] .x { animation: none; transition: none; }`; its size
 * follows the group's amount (`--fx-motion-amount` …), which is 0 where the group is off. A piece that moves also
 * stands still under the framework's reduced motion (`[data-fx-motion='reduced']`, `prefers-reduced-motion`).
 *
 * On an app's root (`applyPolishScope`): `data-fx-polish-off`, `-down`, `-up` hold the names of the pieces the app
 * turned, separated by spaces (`[data-fx-polish-off~='glow.new'] .x { … }`), and `--fx-polish-app-<group>` the
 * number of a whole group it turned.
 *
 * Its settings (the person's level and the three switches) are listed in library.json; the page that shows them
 * calls `setPolish`. Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import type { AxfWebLibrary } from '../../react/library';
import {
  POLISH_ATTRS, POLISH_GROUPS, POLISH_KEYFRAMES, POLISH_PIECE_NAME, POLISH_TURN_ATTRS, POLISH_VARS,
  manifestPolishProblems, pieceAmount, polishRoot, polishScope,
  type PolishGroup, type PolishPerson, type PolishRoot, type PolishScope,
} from '../../core/engines/polish.mjs';
import { SIGNAL_KINDS, type SignalKind } from './signals';
import library from './library.json';

export * from './tokens';
export { SIGNAL_KINDS, isSignalKind, onSignal, signal, signalListeners, type PolishSignal, type SignalHandler, type SignalKind } from './signals';
export { POLISH_KEYFRAMES, POLISH_KEYFRAME_NAMES, keyframesCss, keyframesOf } from '../../core/engines/polish.mjs';

export const POLISH_LIBRARY_ID = 'ai.amberx.axf.polish';

/* ================================================================== the one keyframe set */

const KEYFRAME_NAME = /^axf-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** The set: the framework's ready-made ones first, then what the pieces added, in the order they came. */
const frames = new Map<string, string>(Object.entries(POLISH_KEYFRAMES));
const squeeze = (s: string) => s.replace(/\s+/g, '');

/**
 * Add keyframes to the one set: `{ name: '@keyframes name{…}' }`. A name that is there already with the same steps
 * is left alone; with other steps it is refused, so nothing is ever defined twice.
 */
export function registerKeyframes(more: Record<string, string>): void {
  for (const [name, css] of Object.entries(more)) {
    if (!KEYFRAME_NAME.test(name)) throw new Error(`keyframes "${name}": a name is axf-<words> in lower case`);
    if (typeof css !== 'string' || !squeeze(css).startsWith(`@keyframes${name}{`) || (css.match(/@keyframes/g) ?? []).length !== 1) throw new Error(`keyframes "${name}": its text is one "@keyframes ${name}{…}"`);
    const have = frames.get(name);
    if (have !== undefined && squeeze(have) !== squeeze(css)) throw new Error(`keyframes "${name}" are in the set already with other steps: use them, or pick another name`);
    if (have === undefined) frames.set(name, css);
  }
}
/** Every name in the set. */
export const keyframeNames = (): string[] => [...frames.keys()];
export const hasKeyframes = (name: string): boolean => frames.has(name);
/** The keyframes of these names from the whole set (all when none is given), each once. */
export function keyframes(names: readonly string[] = keyframeNames()): string {
  return [...new Set(names)].map((n) => frames.get(n)).filter((x): x is string => !!x).join('\n');
}

/* ================================================================== the named pieces */

export interface PolishPiece {
  /** `<group>.<name>`: motion.window-open, depth.card, glow.new, loading.shimmer, sound.done */
  name: string;
  /** what it does, in plain words */
  label: string;
  /** the tokens it reads: the contract's (tokens.ts) and the look's; never one of its own */
  tokens?: readonly string[];
  /** the keyframes of the one set it draws with */
  keyframes?: readonly string[];
  /** its stylesheet; no `@keyframes` (they are in the set) and no token defined */
  css?: string;
  /** the signals it answers (a sound, mostly) */
  signals?: readonly SignalKind[];
  /** anything more the piece's own file hands to whoever uses it (a function that puts it on, a sound's notes …) */
  [more: string]: unknown;
}
export interface RegisteredPiece extends PolishPiece { group: PolishGroup }

const pieces = new Map<string, RegisteredPiece>();
const listeners = new Set<() => void>();
const OWN_PREFIX = /^--fx-(?:motion|depth|glow|skeleton|sound|polish)-/;
const TOKEN = /^--fx-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** What is wrong with a piece (empty = it may be registered). */
export function pieceProblems(p: PolishPiece): string[] {
  const out: string[] = [];
  const name = String(p?.name ?? '');
  if (!POLISH_PIECE_NAME.test(name)) out.push(`"${name}" is not a piece's name: <group>.<name>, the group one of ${POLISH_GROUPS.join(', ')}`);
  if (typeof p?.label !== 'string' || !p.label.trim()) out.push(`${name}: label says what it does, in plain words`);
  for (const t of p?.tokens ?? []) {
    if (!TOKEN.test(t)) out.push(`${name}: "${t}" is not a token`);
    else if (OWN_PREFIX.test(t) && !POLISH_VARS.includes(t)) out.push(`${name}: ${t} is not in the token contract (tokens.ts); a piece never adds a token`);
  }
  for (const k of p?.keyframes ?? []) if (!frames.has(k)) out.push(`${name}: keyframes "${k}" are not in the set (registerKeyframes adds them)`);
  for (const s of p?.signals ?? []) if (!(SIGNAL_KINDS as readonly string[]).includes(s)) out.push(`${name}: "${s}" is not a signal (${SIGNAL_KINDS.join(', ')})`);
  if (p?.css !== undefined) {
    if (typeof p.css !== 'string') out.push(`${name}: css is the text of its stylesheet`);
    else {
      if (/@keyframes/.test(p.css)) out.push(`${name}: its keyframes go in the one set (registerKeyframes), not in its stylesheet`);
      const defined = [...p.css.matchAll(/(?:^|[;{\s])(--fx-[a-z0-9-]+)\s*:/g)].map((m) => m[1]);
      if (defined.length) out.push(`${name}: its stylesheet sets ${[...new Set(defined)].join(', ')}; the tokens are the skin's, a piece only reads them`);
      for (const m of p.css.matchAll(/animation(?:-name)?\s*:\s*([a-z][a-z0-9-]*)/g)) if (m[1] !== 'none' && m[1]!.startsWith('axf-') && !frames.has(m[1]!)) out.push(`${name}: keyframes "${m[1]}" are not in the set (registerKeyframes adds them)`);
    }
  }
  return out;
}

/**
 * Register a named piece. Its own file calls this when it is loaded. A name is registered once (the same piece
 * again is left alone; another piece under a name that is taken is refused). Returns what takes it out again.
 */
export function registerPiece(piece: PolishPiece): () => void {
  const problems = pieceProblems(piece);
  if (problems.length) throw new Error(`polish: ${problems.join('; ')}`);
  const have = pieces.get(piece.name);
  if (have && have.source !== piece) throw new Error(`polish: the piece "${piece.name}" is registered already; a name holds one piece`);
  if (!have) {
    pieces.set(piece.name, Object.freeze({ ...piece, group: piece.name.split('.')[0] as PolishGroup, source: piece }));
    for (const l of [...listeners]) l();
  }
  return () => { if (pieces.get(piece.name)?.source === piece) { pieces.delete(piece.name); for (const l of [...listeners]) l(); } };
}
/** The piece of this name, or null. */
export const getPiece = (name: string): RegisteredPiece | null => pieces.get(name) ?? null;
export const hasPiece = (name: string): boolean => pieces.has(name);
/** The registered pieces, in the order they were registered; of one group when it is named. */
export const listPieces = (group?: PolishGroup): RegisteredPiece[] => [...pieces.values()].filter((p) => !group || p.group === group);
export const pieceNames = (group?: PolishGroup): string[] => listPieces(group).map((p) => p.name);
/** Hear when a piece is registered or taken out (a page that has the stylesheet up draws it again). Returns what stops it. */
export function onPieces(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The stylesheet of the registered pieces: the keyframes they draw with, each once, then each piece's own rules. */
export function polishCss(): string {
  const all = listPieces();
  const used = all.flatMap((p) => [...(p.keyframes ?? [])]);
  return [keyframes(used), ...all.map((p) => p.css ?? '')].filter(Boolean).join('\n');
}

/* ================================================================== the app's manifest */

/** What is wrong with an app manifest's `polish`, a piece nobody registered included. */
export const appPolishProblems = (raw: unknown): string[] => manifestPolishProblems(raw, pieceNames());

/** The smallest part of an element this library touches (a page's element is one; so is a test's stand-in). */
export interface PolishElement {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown };
}

/**
 * Put an app's turns on its root element (its window, or the page when it runs by itself): the numbers of the groups
 * it turned and the names of the pieces it turned off, down or up. What it does not turn is taken off again, so
 * calling it with another manifest leaves nothing behind. Only turns of pieces that are registered count.
 */
export function applyPolishScope(el: PolishElement, manifest: unknown): PolishScope {
  const scope = polishScope(manifest, pieceNames());
  for (const a of Object.values(POLISH_TURN_ATTRS)) if (a in scope.attrs) el.setAttribute(a, scope.attrs[a]!); else el.removeAttribute(a);
  for (const v of SCOPE_VARS) if (v in scope.vars) el.style.setProperty(v, scope.vars[v]!); else el.style.removeProperty(v);
  return scope;
}
const SCOPE_VARS = POLISH_VARS.filter((v) => /^--fx-polish-app-|-amount$/.test(v));

/* ================================================================== the person's level and switches */

let person: Required<PolishPerson> = { level: 'middle', motion: true, glow: true, sounds: true };
const personListeners = new Set<(p: PolishRoot) => void>();
const rootOf = (): PolishElement | null => {
  const doc = (globalThis as { document?: { documentElement?: PolishElement } }).document;
  return doc?.documentElement ?? null;
};

/**
 * Set the person's level (calm to loud: its name, or a number from 0 = calm to 1 = loud) and the three switches.
 * They go on the document root as the attributes and variables the pieces obey (listed at the top of this file).
 * What is left out stays as it was; before anything was set it is the middle, with everything on.
 * Returns what is in force. `root` is the page's root element; left out, it is the document's.
 */
export function setPolish(o: PolishPerson = {}, root: PolishElement | null = rootOf()): PolishRoot {
  const next = polishRoot({ ...person, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) });
  person = { level: next.level, motion: next.motion, glow: next.glow, sounds: next.sounds };
  if (root) {
    for (const [a, v] of Object.entries(next.attrs)) root.setAttribute(a, v);
    for (const [k, v] of Object.entries(next.vars)) root.style.setProperty(k, v);
  }
  for (const l of [...personListeners]) l(next);
  return next;
}
/** What the person has set (the middle with everything on, until `setPolish` is called). */
export const getPolish = (): PolishRoot => polishRoot(person);
/** Hear when the person's level or a switch changes (the sounds do). Returns what stops it. */
export function onPolish(listener: (p: PolishRoot) => void): () => void {
  personListeners.add(listener);
  return () => { personListeners.delete(listener); };
}

/**
 * How much of a registered piece shows, as one number, with what the person has set: the skin's loudness times the
 * app's turn times the person's level, 0 where its switch is off or the piece is not registered. For what has no
 * stylesheet to multiply in (a sound's loudness, a motion run by code).
 */
export function amountOf(name: string, o: { skin?: { data?: Record<string, unknown> } | null; manifest?: unknown } = {}): number {
  if (!pieces.has(name)) return 0;
  return pieceAmount(name, { skin: o.skin ?? null, manifest: o.manifest ?? null, person, pieces: pieceNames() });
}

export { POLISH_ATTRS };

export const polishLibrary: AxfWebLibrary = {
  id: library.id,
  label: 'Polish',
  version: library.version,
};

export default polishLibrary;
