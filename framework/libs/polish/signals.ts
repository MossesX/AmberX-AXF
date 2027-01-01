/**
 * lib-polish: signals. The shared drawing code says what just happened (`signal`), and whoever cares listens
 * (`onSignal`): the sounds listen, a motion may too. A signal nobody listens to does nothing, so the drawing code
 * never has to know whether the sounds are there.
 *
 *   signal('window-open', { userCaused: true });
 *   const off = onSignal((s) => { if (s.kind === 'done') … });
 *
 * `userCaused` says whether the person did it themselves (a tap, a key, a word said) or it happened by itself (a
 * build that finished, a notice that arrived): a listener may answer the two differently, and a browser only lets a
 * sound start after the person has done something.
 */

/** The kinds of signal, exactly. */
export const SIGNAL_KINDS = Object.freeze(['window-open', 'window-close', 'switch', 'done', 'failed', 'notice', 'removed'] as const);
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export interface PolishSignal {
  kind: SignalKind;
  /** the person did it themselves; false = it happened by itself */
  userCaused: boolean;
}
export type SignalHandler = (signal: PolishSignal) => void;

const handlers = new Set<SignalHandler>();

export const isSignalKind = (kind: unknown): kind is SignalKind => (SIGNAL_KINDS as readonly unknown[]).includes(kind);

/**
 * Say that something happened. Every listener hears it, in the order they started listening; one that throws does
 * not stop the others or the caller. Returns how many heard it: 0 with no listener, and for a kind that is not one.
 */
export function signal(kind: SignalKind, o: { userCaused?: boolean } = {}): number {
  if (!isSignalKind(kind) || handlers.size === 0) return 0;
  const s: PolishSignal = Object.freeze({ kind, userCaused: o.userCaused === true });
  let heard = 0;
  for (const h of [...handlers]) {
    try { h(s); heard++; } catch { /* a listener's own trouble never reaches the drawing code */ }
  }
  return heard;
}

/** Listen to every signal. Returns what stops listening. */
export function onSignal(handler: SignalHandler): () => void {
  handlers.add(handler);
  return () => { handlers.delete(handler); };
}

/** How many are listening (a test's, and a report's). */
export const signalListeners = (): number => handlers.size;
