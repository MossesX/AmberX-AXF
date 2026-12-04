/**
 * The builds live channel's client (builds-events@1, GET /api/builds/events): one EventSource per page shared by every
 * subscriber, kept open while anyone listens, and a "read again" to every subscriber whenever it comes back.
 *
 * Why it is shaped like this (Dec 4 2026):
 * - A console restart behind the proxy answers the stream with a 502 or an HTML page; the browser then closes the
 *   EventSource for good (readyState CLOSED) and never retries. The old client also gave up after five errors in a row.
 *   Either way every screen on the page stayed on what it had until a manual refresh. Now a closed stream is opened
 *   again by this module, backing off from RETRY_MS to MAX_RETRY_MS, for as long as anyone is subscribed.
 * - Events sent while the stream was down are not replayed by the server. So every open that follows a drop (the
 *   browser's own reconnect or ours) tells every subscriber `{ reconnected: true }`: read the store again now.
 *
 * Node-testable on purpose (live.test.mjs): the EventSource constructor and the timers are passed in.
 */

export const BUILDS_EVENTS_URL = '/api/builds/events';
export const BUILDS_UPDATED = 'builds.updated';
export const RETRY_MS = 3000;
export const MAX_RETRY_MS = 30000;
const CLOSED = 2;

/**
 * @param {{ EventSource?: any, setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout, url?: string, event?: string, retryMs?: number, maxRetryMs?: number }} [env]
 */
export function createLive(env = {}) {
  const url = env.url ?? BUILDS_EVENTS_URL;
  const event = env.event ?? BUILDS_UPDATED;
  const retryMs = env.retryMs ?? RETRY_MS;
  const maxRetryMs = env.maxRetryMs ?? MAX_RETRY_MS;
  const later = env.setTimeout ?? globalThis.setTimeout;
  const cancel = env.clearTimeout ?? globalThis.clearTimeout;
  const ES = () => env.EventSource ?? globalThis.EventSource;

  /** @type {Set<(e: Record<string, unknown>) => void>} */
  const subs = new Set();
  let stream = null;
  let open = false;
  let dropped = false; // the stream went down since it was last open: the next open reads everything again
  let failures = 0; // reconnects in a row with no open in between (the backoff)
  let timer = null;

  const tell = (data) => { for (const f of [...subs]) { try { f(data); } catch { /* one screen's error never stops the others */ } } };

  function emit(ev) {
    open = true; failures = 0;
    let data = {};
    try { const j = JSON.parse(String(ev?.data ?? '')); if (j && typeof j === 'object') data = j; } catch { /* an event without JSON still means "re-read" */ }
    tell(data);
  }

  function schedule() {
    if (timer != null || !subs.size) return;
    const wait = Math.min(maxRetryMs, retryMs * 2 ** Math.min(failures, 10));
    failures += 1;
    timer = later(() => { timer = null; if (subs.size) connect(); }, wait);
  }

  function connect() {
    const Ctor = ES();
    if (stream || !Ctor) return;
    let es;
    try { es = new Ctor(url); } catch { schedule(); return; }
    stream = es;
    es.onopen = () => {
      if (stream !== es) return;
      open = true; failures = 0;
      if (dropped) { dropped = false; tell({ reconnected: true }); }
    };
    es.onerror = () => {
      if (stream !== es) return;
      open = false; dropped = true;
      // CONNECTING: the browser retries by itself. CLOSED: it never will; open a new one after the backoff.
      if (es.readyState === CLOSED) { es.close(); stream = null; schedule(); }
    };
    es.addEventListener(event, (ev) => { if (stream === es) emit(ev); });
  }

  function close() {
    if (timer != null) { cancel(timer); timer = null; }
    if (stream) { const s = stream; stream = null; s.close(); }
    open = false; dropped = false; failures = 0;
  }

  return {
    /** Is the channel connected right now (the table polls slowly while it is). */
    liveOpen: () => open,
    /** Call `fn` on every `builds.updated`, and with `{ reconnected: true }` after the stream came back; returns the
     * unsubscribe (the stream closes with the last subscriber). */
    onBuildsUpdated(fn) {
      subs.add(fn);
      connect();
      return () => { subs.delete(fn); if (!subs.size) close(); };
    },
  };
}
