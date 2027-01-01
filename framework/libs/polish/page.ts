/**
 * lib-polish in a page: the one module a page script imports to have the whole library (the new console's desktop
 * imports it as `/polish.mjs`, bundled whole like the window library). Loading it:
 *
 *   - registers every piece (motion, depth and glow, loading looks, sounds) and puts their stylesheet on the page once,
 *     as a constructed stylesheet (the page's own CSP allows no inline style), again whenever a piece is registered;
 *   - starts the sounds (they listen to every signal, and to `axf-polish-signal` events of a script without the library);
 *   - installs the controls' listeners once (controls.ts: presses, a switch's own signal, focus glow, closing sections).
 *
 * The page then calls `sweepControls(document, { userCaused })` after every draw, and `pageLoading` where a page is
 * loading. Everything else is the library's own, re-exported for the page.
 */
import { onPieces, polishCss } from './index';
import './motion';
import './depth';
import './loading';
import './sounds';
import { installControls } from './controls';
// the person's preferences, put on the page's root at start and on every change (apply-prefs.ts starts itself)
import './apply-prefs';

export { setPolish, getPolish, signal, onSignal } from './index';
export { sweepControls, polishClass, pageLoading, pageLoaded, switchFlipped, tabChanged, sectionOpened, sectionClosing, statusChanged, badgeChanged, progressTo, resetControls } from './controls';
export { press, settle } from './motion';
export { wearPolish, deviceAsksLessMotion } from './apply-prefs';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const G = globalThis as any;

/** Put the pieces' stylesheet on the page (once; replaced when a piece is registered later). Returns whether it is on. */
export function putPolishSheet(doc: { adoptedStyleSheets?: unknown[] } | null = G.document ?? null): boolean {
  if (!doc || typeof G.CSSStyleSheet !== 'function') return false;
  try {
    const sheet = new G.CSSStyleSheet();
    sheet.replaceSync(polishCss());
    doc.adoptedStyleSheets = [...(doc.adoptedStyleSheets ?? []), sheet];
    onPieces(() => { try { sheet.replaceSync(polishCss()); } catch { /* the sheet stands as it was */ } });
    return true;
  } catch { return false; }
}

let started = false;
/** Start the library on this page (loading the module does it; calling it again does nothing). */
export function startPolishPage(): void {
  if (started || !G.document) return;
  started = true;
  putPolishSheet();
  installControls(G.document);
}

startPolishPage();
