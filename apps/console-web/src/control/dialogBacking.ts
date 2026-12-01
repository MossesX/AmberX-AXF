/**
 * Dialog backing: the console-control dialog registry hook. A dialog whose meaning depends on live data (an approval
 * pop-up is only "open" while an approval is pending) registers a backing here; console-control state then reports the
 * dialog as open only while its backing says so, with the backing's detail next to it.
 *
 * A dialog without a backing is reported as before: open while the runtime shows it. The backing is pure and
 * synchronous (it reads what its owner already knows); the owner refreshes that on load and when the tab regains focus
 * (`onConsoleWake`).
 */

export interface DialogBackingState {
  /** the dialog is open and live data backs it; false (closed or unknown) is never reported as open */
  open: boolean;
  /** 'unknown' when the owner could not read its data */
  status?: 'open' | 'closed' | 'unknown';
  /** read-only detail reported next to the dialog (ids, counts) */
  detail?: Record<string, unknown>;
}

export type DialogBacking = () => DialogBackingState;

const backings = new Map<string, DialogBacking>();

/** Register the backing of a dialog id; returns its unregister. */
export function registerDialogBacking(dialogId: string, backing: DialogBacking): () => void {
  backings.set(dialogId, backing);
  return () => { if (backings.get(dialogId) === backing) backings.delete(dialogId); };
}

export interface ReportedDialog { id: string; detail?: Record<string, unknown> }

/**
 * The dialog console-control state reports for the dialog the runtime shows: null when none is shown, or when its
 * backing says nothing live backs it (closed or unknown). A backing that throws reads as unknown.
 */
export function reportedDialog(dialogId: string | null | undefined): ReportedDialog | null {
  if (!dialogId) return null;
  const backing = backings.get(dialogId);
  if (!backing) return { id: dialogId };
  let b: DialogBackingState;
  try { b = backing(); } catch { return null; }
  if (!b || b.open !== true || b.status === 'unknown') return null;
  return { id: dialogId, ...(b.detail ? { detail: b.detail } : {}) };
}

/**
 * Calls `fn` when the console wakes: once now (mount) and each time the tab becomes visible or the window regains
 * focus. Returns its stop. Bursts (focus + visibilitychange together) are folded into one call.
 */
export function onConsoleWake(fn: () => void, foldMs = 250): () => void {
  let last = 0;
  const run = () => { const now = Date.now(); if (now - last < foldMs) return; last = now; try { fn(); } catch { /* the owner reports its own failures */ } };
  const onVisible = () => { if (typeof document === 'undefined' || document.visibilityState === 'visible') run(); };
  run();
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('focus', run);
  window.addEventListener('pageshow', run);
  document.addEventListener('visibilitychange', onVisible);
  return () => { window.removeEventListener('focus', run); window.removeEventListener('pageshow', run); document.removeEventListener('visibilitychange', onVisible); };
}
