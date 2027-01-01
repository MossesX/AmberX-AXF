/**
 * lib-polish: the person's preferences, put on the page (build p-61bbc6a4, Polish library, Dec 31 2026).
 *
 * Brett (plan): "Polish, with a slider from calm to loud on top of what the skin says, a switch for motion, for glow
 * and for sounds [...]. Per person, kept on axHub". This file is what makes the whole page follow them: at start and
 * on every change of the person's preferences (prefs.ts, polish-prefs@1, kept on axHub), it calls `setPolish` with
 * their level and switches, so every piece on the page (motion, depth, glow, loading, sound) follows at once. On
 * every device of his: each device reads the same row on axHub, and a change made on another one reaches this one
 * on the next refresh of the preferences (prefs.ts: on focus, on coming back online, or `pollMs`).
 *
 * Started with the library: loaded in a page, this file starts itself (like sounds.ts), on the page's one set of
 * preferences and the document's root, so there is nothing to add in any app (page.ts, the page's one module, loads
 * it). A page whose preferences come another way (the desktop's page, drawn from what its host says) hands the
 * person's `root` (`rootOfPrefs(prefs)`) to `setPolish` with every answer; the page's own script writes no style.
 *
 *   polishPersonOf(prefs)         the preferences as `setPolish` takes them: { level, motion, glow, sounds }
 *   rootOfPrefs(prefs)            what the root wears for them (polish@1 `polishRoot`: attributes and variables)
 *   applyPrefs(prefs, root?)      put them on the root now (calls `setPolish`)
 *   startApplyPrefs({ prefs?, root? })   apply now and on every change; returns what stops it. `prefs` is any set
 *                                 with `get()` and `onChange()` (prefs.ts `createPolishPrefs`); none = the page's one set
 *   stopApplyPrefs()              stop the page's own (the one this file started by itself)
 *   wearPolish(el, { attrs, vars })   put a level and switches on one element only (the settings panel's live
 *                                 preview), nothing else: only polish@1's own attribute and variable names are taken
 *
 * The slider (prefs `level`) runs from -1 (calmest) through 0 (the middle: what the skin says, unchanged) to 1
 * (loudest); `setPolish` takes 0 (calm) .. 1 (loud), so it is moved over by half. With motion and glow both off,
 * everything is calm, whatever the slider says (prefs.ts: "all off = calm").
 *
 * Less motion asked for by the phone or the computer (prefers-reduced-motion) needs nothing here: the motion pieces
 * read it live and make every move a short fade (motion.ts `lessMotion`); `deviceAsksLessMotion()` says whether it is
 * asked now (the settings panel says so beside the motion switch).
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import { setPolish, type PolishElement } from './index';
import { polishRoot, type PolishPerson, type PolishRoot } from '../../core/engines/polish.mjs';
import { POLISH_LEVEL, getPrefs, onPrefsChange, type PolishPrefs, type PolishPrefsHandler } from './prefs';

/** The slider's value (-1 .. 1) as the library's level (0 = calm .. 1 = loud). */
export function levelOfSlider(value: number): number {
  const v = Number.isFinite(value) ? Math.min(POLISH_LEVEL.max, Math.max(POLISH_LEVEL.min, value)) : POLISH_LEVEL.default;
  return (v - POLISH_LEVEL.min) / (POLISH_LEVEL.max - POLISH_LEVEL.min);
}

/** The person's preferences as `setPolish` takes them. All of motion and glow off is calm. */
export function polishPersonOf(prefs: Pick<PolishPrefs, 'level' | 'motion' | 'glow' | 'sounds'>): Required<Pick<PolishPerson, 'motion' | 'glow' | 'sounds'>> & { level: number } {
  return {
    level: !prefs.motion && !prefs.glow ? 0 : levelOfSlider(prefs.level),
    motion: prefs.motion !== false,
    glow: prefs.glow !== false,
    sounds: prefs.sounds !== false,
  };
}

/** What the document's root wears for these preferences: the attributes the pieces obey and the variables. Pure. */
export function rootOfPrefs(prefs: Pick<PolishPrefs, 'level' | 'motion' | 'glow' | 'sounds'>): PolishRoot {
  return polishRoot(polishPersonOf(prefs));
}

/** Put these preferences on the root now (the document's unless another is given). Returns what is in force. */
export function applyPrefs(prefs: Pick<PolishPrefs, 'level' | 'motion' | 'glow' | 'sounds'>, root?: PolishElement | null): PolishRoot {
  return root === undefined ? setPolish(polishPersonOf(prefs)) : setPolish(polishPersonOf(prefs), root);
}

/**
 * Put a level and switches (polish-panel@1 preview `attrs` / `vars`, or one of its `stops`) on one element only, so
 * what is inside it wears them: the live preview. The person's own setting and the root are left as they are.
 */
export function wearPolish(el: PolishElement | null | undefined, o: { attrs?: Record<string, string>; vars?: Record<string, string> } = {}): void {
  if (!el) return;
  for (const [k, v] of Object.entries(o.attrs ?? {})) if (/^data-fx-[a-z-]+$/.test(k)) el.setAttribute(k, String(v));
  for (const [k, v] of Object.entries(o.vars ?? {})) if (/^--fx-[a-z0-9-]+$/.test(k)) el.style.setProperty(k, String(v));
}

/** Whether the phone or the computer asks for less motion right now (moves are short fades then). */
export function deviceAsksLessMotion(): boolean {
  const g = globalThis as { matchMedia?: (q: string) => { matches: boolean } };
  try { return typeof g.matchMedia === 'function' && g.matchMedia('(prefers-reduced-motion: reduce)').matches === true; } catch { return false; }
}

export interface ApplyPrefsOptions {
  /** the person's set of preferences; none = the page's one set (prefs.ts getPrefs / onPrefsChange) */
  prefs?: { get(): PolishPrefs; onChange(handler: PolishPrefsHandler): () => void } | null;
  /** the root the pieces read; none = the document's */
  root?: PolishElement | null;
}

/** Apply the preferences now and on every change. Returns what stops it. */
export function startApplyPrefs(o: ApplyPrefsOptions = {}): () => void {
  const get = o.prefs ? () => o.prefs!.get() : getPrefs;
  const apply = (p: PolishPrefs) => { applyPrefs(p, o.root); };
  apply(get());
  const off = o.prefs ? o.prefs.onChange((p) => apply(p)) : onPrefsChange((p) => apply(p));
  return off;
}

/* ------------------------------------------------------------------ started with the library */

let own: (() => void) | null = null;
/** Stop the page's own (started when this file was loaded in a page). */
export function stopApplyPrefs(): void { own?.(); own = null; }
/** Start the page's own again (after `stopApplyPrefs`); a second call does nothing. */
export function startPageApplyPrefs(): void { if (!own) own = startApplyPrefs(); }

// loaded in a page: the page follows the person's preferences from now on (nothing to add in any app)
if ((globalThis as { document?: { documentElement?: unknown } }).document?.documentElement) startPageApplyPrefs();
