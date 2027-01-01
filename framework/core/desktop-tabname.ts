/**
 * desktop-tabname@1: the browser tab says what is in front on the desktop (Brett, Dec 31 2026, voice: "in the tabs in
 * the app, they all say AmberX. I want it to say what app they're in, a plugin or screen or whatever.").
 *
 *   the name   the app or plugin's name, then what is open in it: "Build Studio: Polish library", "Rules: My rules";
 *              the app alone when nothing in particular is open ("X Gallery"); "Desktop" when no window is open. The
 *              most telling words come first, since a tab cuts off the end.
 *   the sandbox  the sandbox's tabs start with "Sandbox" ("Sandbox – Build Studio: Polish library"), so a test copy
 *              is never taken for the live console.
 *   the picture  the tab's little picture is the app's own icon: its glyph on its tone (the same tone it wears on the
 *              desktop, the dock and its title bar); the Desktop's is the home glyph on the system tone.
 *
 * Each browser tab is a page of its own and keeps its own name: nothing is stored, nothing is shared between tabs
 * (`createTabName` is one tab's state). The separator is never " · ": the AXF Console app writes the part of a page's
 * title before " · " on its own tab strip (`apps/console-droid` TabRules.label), so the name must not carry one.
 *
 * Pure: no DOM. The page's half is `apps/devconsole/desk/tab-name.mjs` (`setFront`), which follows this file rule for
 * rule (the test runs both on the same cases). Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

export const TAB_NAME_MODULE = 'desktop-tabname@1';

/** What the tab says when no window is open. */
export const DESKTOP_NAME = 'Desktop';
/** What the sandbox's tabs start with. */
export const SANDBOX_NAME = 'Sandbox';
/** Between the app and what is open in it. */
export const OPEN_SEP = ': ';
/** After "Sandbox". Never " · " (see above). */
export const SANDBOX_SEP = ' – ';
/** A tab never says more than this; past it the end is cut with an ellipsis (the front is what matters). */
export const TAB_NAME_MAX = 120;

/** The glyph the tab shows when the app names none, and the Desktop's own. */
export const DEFAULT_GLYPH = 'grid';
export const DESKTOP_GLYPH = 'home';
/** The tones an app's tile can wear (the desktop's `toneOf`: the same hash, so an app keeps its colour everywhere). */
export const TAB_TONES = Object.freeze(['accent', 'info', 'success', 'warning', 'danger', 'sea', 'ember', 'plum'] as const);
export type TabTone = (typeof TAB_TONES)[number] | 'system';

/** What is in front: the app's id, its name, what is open in it (a screen, plan, photo, file) and its icon's glyph. */
export interface Front { app?: string | null; name?: string | null; open?: string | null; icon?: string | null }
export interface TabPicture { glyph: string; tone: TabTone }
export interface TabName { title: string; picture: TabPicture; front: boolean }
export interface TabNameOptions { sandbox?: boolean }

/** The tone of an app's tile, from its id (the desktop's `toneOf`, look.mjs). */
export function toneOf(id: string): (typeof TAB_TONES)[number] {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return TAB_TONES[h % TAB_TONES.length] ?? TAB_TONES[0];
}

/** One line of plain words: spaces folded, ends trimmed, no " · " (it would cut the name on the app's tab strip). */
export function clean(text: unknown): string {
  return String(text ?? '').replace(/\s+/g, ' ').replace(/ · /g, SANDBOX_SEP).trim();
}

/** The name as long as a tab may be: the front kept, the end cut with an ellipsis. */
export function clip(text: string, max = TAB_NAME_MAX): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…` : text;
}

/** Is this the sandbox? Its host name (sandbox.amberxai.com, or any sandbox.<domain>) says so. */
export function isSandboxHost(host: unknown): boolean {
  return /^sandbox\./i.test(String(host ?? '').trim());
}

/** What the tab says and shows for what is in front (`null` = no window open: the Desktop). */
export function tabName(front: Front | null | undefined, o: TabNameOptions = {}): TabName {
  const name = clean(front?.name);
  const app = clean(front?.app);
  let open = clean(front?.open);
  if (open && name && open.toLowerCase() === name.toLowerCase()) open = '';
  const shown = name || app;
  const inFront = Boolean(shown);
  const what = !inFront ? DESKTOP_NAME : open ? `${shown}${OPEN_SEP}${open}` : shown;
  const title = clip(o.sandbox ? `${SANDBOX_NAME}${SANDBOX_SEP}${what}` : what);
  const picture: TabPicture = inFront
    ? { glyph: clean(front?.icon) || DEFAULT_GLYPH, tone: toneOf(app || shown) }
    : { glyph: DESKTOP_GLYPH, tone: 'system' };
  return { title, picture, front: inFront };
}

/** Two fronts that read the same on the tab. */
export function sameFront(a: Front | null | undefined, b: Front | null | undefined): boolean {
  const k = (f: Front | null | undefined) => (f ? [clean(f.app), clean(f.name), clean(f.open), clean(f.icon)].join('\u0000') : '');
  return k(a) === k(b);
}

/**
 * One tab's name as it goes: `set(front)` from the desktop's own calls (a window or a screen switched), `seen(front)`
 * from what the page shows (the window on top, the screen marked current). A call wins until what is seen changes;
 * when the call and the page agree on the app, the call's words stay (it knows the plan or photo that is open).
 * Every change answers the new name at once, or null when nothing changed.
 */
export function createTabName(o: TabNameOptions = {}) {
  let said: Front | null = null;
  let saw: Front | null = null;
  let current = tabName(null, o);
  const pick = (): Front | null => {
    if (said === null && saw === null) return null;
    if (said && saw && clean(said.app || said.name) === clean(saw.app || saw.name)) return { ...saw, ...Object.fromEntries(Object.entries(said).filter(([, v]) => clean(v))) };
    return said;
  };
  const update = (front: Front | null): TabName | null => {
    const next = tabName(front, o);
    if (next.title === current.title && next.picture.glyph === current.picture.glyph && next.picture.tone === current.picture.tone) return null;
    current = next;
    return next;
  };
  return {
    get current(): TabName { return current; },
    /** The desktop says what is in front (`null` = no window). */
    set(front: Front | null): TabName | null { said = front ? { ...front } : null; return update(said); },
    /** What the page shows changed: it is in front now, unless it is what was already seen. */
    seen(front: Front | null): TabName | null {
      if (sameFront(front, saw) && (front === null) === (saw === null)) return null;
      saw = front ? { ...front } : null;
      if (said && saw && clean(said.app || said.name) !== clean(saw.app || saw.name)) said = null;
      if (said && !saw) said = null;
      return update(pick() ?? saw);
    },
  };
}
