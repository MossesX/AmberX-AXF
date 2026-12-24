/**
 * amberx-page-errors@1: what goes wrong on the AmberX desktop's page is logged on axHub, so a crash on a phone can be
 * read afterwards instead of guessed at.
 *
 * Two halves in one file, both plain data in and out (nothing here touches the page or a file by itself):
 *
 *   the page   `createPageErrorLog` listens for the browser's own `error` and `unhandledrejection` events, takes what
 *              the page reports itself (`report`: a draw that threw, a shell that did not answer) and sends each one
 *              as the shell command `amberx.page.error`. One that cannot be sent (the shell is away) waits in memory
 *              and goes when the shell answers again (`flush`). The same error is sent once per load, and a load sends
 *              `PAGE_ERRORS_PER_LOAD` at most, so a page that throws in a loop cannot flood the log.
 *   the shell  `pageErrorCommands` are the two commands the host adds: `amberx.page.error` saves one error as a row
 *              in the shell's part of the store on axHub (Postgres, table `page-errors`: a ring of
 *              `PAGE_ERRORS_KEPT` rows, the oldest written over), `amberx.page.errors` reads the newest back
 *              ("show the page errors").
 *
 * Nothing is kept in the browser or in a file: the waiting list is a variable that ends with the page, and a row is
 * written only through the store the shell hands the command. No credential, cookie or body of a request is logged:
 * an error is its message, where in the script it was thrown, the page's path and the browser it ran in.
 */
export const PAGE_ERRORS_FRAME = 'amberx-page-errors@1';
export const PAGE_ERROR_FRAME = 'amberx-page-error@1';
/** The commands as the shell registers them (`amberx.<id>`). */
export const PAGE_ERROR_COMMAND = 'amberx.page.error';
export const PAGE_ERRORS_COMMAND = 'amberx.page.errors';
export const PAGE_ERRORS_TABLE = 'page-errors';
/** How many rows the log holds: the next one after that is written over the oldest. */
export const PAGE_ERRORS_KEPT = 200;
/** How many different errors one load of the page sends. */
export const PAGE_ERRORS_PER_LOAD = 20;
/** `error` an uncaught exception, `rejection` an unhandled promise, `draw` the page could not draw, `shell` the shell did not answer. */
export const PAGE_ERROR_KINDS = Object.freeze(['error', 'rejection', 'draw', 'shell']);

const INDEX = `tables/${PAGE_ERRORS_TABLE}/index.json`;
const rowPath = (slot) => `tables/${PAGE_ERRORS_TABLE}/e${slot}.json`;

/** Text as it is logged: one string, no control characters, `max` characters at most. */
function clip(value, max) {
  if (value === undefined || value === null) return '';
  let text = '';
  try { text = String(value); } catch { text = ''; }
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').slice(0, max);
}
const count = (value, max) => { const n = Math.round(Number(value)); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; };
/** A page's address without what follows `?` or `#`: a query can carry a token, and the log never holds one. */
const pathOnly = (value) => clip(value, 600).split(/[?#]/)[0].slice(0, 300);

/**
 * One error as it is logged, made of only what is known and safe to keep. `args` is not trusted (it comes from a
 * browser): every field is cut to size and anything else in it is dropped. Null when there is no message.
 */
export function cleanPageError(args) {
  const a = args && typeof args === 'object' ? args : {};
  const message = clip(a.message, 4000).trim().slice(0, 500);
  if (!message) return null;
  return {
    kind: PAGE_ERROR_KINDS.includes(a.kind) ? a.kind : 'error',
    message,
    source: pathOnly(a.source),
    line: count(a.line, 10_000_000),
    column: count(a.column, 10_000_000),
    stack: clip(a.stack, 2000),
    page: pathOnly(a.page),
    agent: clip(a.agent, 300),
    // the native shell the page runs in (`data-axf-shell`, set by the Android console app), or '' in a plain browser
    shell: clip(a.shell, 40),
    width: count(a.width, 100_000),
    height: count(a.height, 100_000),
    // how many times the page saw it before it could be sent
    times: count(a.times, 1_000_000) || 1,
  };
}

/**
 * What the browser handed over, as an error to log. `thing` is an `ErrorEvent`, a `PromiseRejectionEvent`, an `Error`
 * or any thrown value; `where` is what the page says about itself ({ page, agent, shell, width, height }).
 */
export function pageErrorOf(kind, thing, where = {}) {
  const t = thing && typeof thing === 'object' ? thing : null;
  // an unhandled promise carries the reason; an error event carries the error it is about
  const cause = t && 'reason' in t ? t.reason : t && t.error !== undefined && t.error !== null ? t.error : thing;
  const c = cause && typeof cause === 'object' ? cause : null;
  const message = (c && typeof c.message === 'string' && c.message) || (t && typeof t.message === 'string' && t.message) || (typeof cause === 'string' ? cause : '') || clip(cause, 500) || 'An error with no message';
  return cleanPageError({
    kind,
    message: c && typeof c.name === 'string' && c.name && c.name !== 'Error' && !message.startsWith(c.name) ? `${c.name}: ${message}` : message,
    source: t?.filename,
    line: t?.lineno,
    column: t?.colno,
    stack: c && typeof c.stack === 'string' ? c.stack : '',
    ...where,
  });
}

/** How long the page waits before it asks a shell that did not answer again: 2 s, 4 s, 8 s, 16 s, then every 30 s. */
export const retryDelay = (tries) => Math.min(30_000, 1000 * 2 ** Math.min(Math.max(1, Math.round(Number(tries)) || 1), 5));

/**
 * The page's half. `send(error)` answers true once the shell has it; anything else (false, a throw) leaves it waiting.
 * `where()` is read when an error happens. Nothing here throws: a log that fails must never be the next error.
 */
export function createPageErrorLog({ send, where = () => ({}), limit = PAGE_ERRORS_PER_LOAD }) {
  /** what was seen this load, by kind and message: each is sent once */
  const seen = new Map();
  let waiting = [];
  let sending = false;

  async function flush() {
    if (sending) return;
    sending = true;
    try {
      while (waiting.length) {
        let ok = false;
        try { ok = (await send(waiting[0])) === true; } catch { ok = false; }
        if (!ok) break;
        waiting.shift();
      }
    } finally { sending = false; }
  }

  function report(kind, thing) {
    try {
      let about = {};
      try { about = where() ?? {}; } catch { about = {}; }
      const error = pageErrorOf(kind, thing, about);
      if (!error) return;
      const key = `${error.kind}|${error.message}|${error.source}|${error.line}`;
      const before = seen.get(key);
      // the same one again: counted on the one still waiting, never sent twice
      if (before) { before.times += 1; return; }
      if (seen.size >= limit) return;
      seen.set(key, error);
      waiting.push(error);
      void flush();
    } catch { /* never the next error */ }
  }

  /** Listen for what the browser reports by itself: an exception nobody caught, a promise nobody handled. */
  function watch(target) {
    target.addEventListener('error', (e) => report('error', e));
    target.addEventListener('unhandledrejection', (e) => report('rejection', e));
  }

  return { report, flush, watch, waiting: () => waiting.length };
}

const refused = (message) => Object.assign(new Error(message), { code: 'invalid' });

/**
 * The shell's half: the two commands the host adds with `shell.extend` (so they are `amberx.page.error` and
 * `amberx.page.errors`, run by a tap's route, by voice, REST and MCP like every other). Rows go only through
 * `ctx.store`: the shell's part of the store on axHub. With no store the shell answers `not_available` itself.
 */
export function pageErrorCommands({ now = () => new Date() } = {}) {
  const nextOf = async (store) => {
    const index = await store.value(INDEX, null);
    return index && Number.isInteger(index.next) && index.next >= 0 ? index.next : 0;
  };
  return [
    {
      id: 'page.error',
      label: 'Log a page error',
      group: 'Shell',
      phrases: ['log a page error'],
      async run(args, ctx) {
        const error = cleanPageError(args);
        if (!error) throw refused('Say what went wrong: { "message": "…" }.');
        const n = await nextOf(ctx.store);
        let by = null;
        try { by = ctx.user()?.name ?? null; } catch { by = null; }
        await ctx.store.set(rowPath(n % PAGE_ERRORS_KEPT), { $axf: PAGE_ERROR_FRAME, n, at: now().toISOString(), by, ...error });
        await ctx.store.set(INDEX, { $axf: PAGE_ERRORS_FRAME, next: n + 1 });
        return { logged: true, n };
      },
    },
    {
      id: 'page.errors',
      label: 'Show the page errors',
      group: 'Shell',
      phrases: ['show the page errors', 'list the page errors', 'page errors', 'what broke on the page'],
      async run(args, ctx) {
        const next = await nextOf(ctx.store);
        const limit = Math.min(count(args?.limit, PAGE_ERRORS_KEPT) || 10, PAGE_ERRORS_KEPT);
        const errors = [];
        for (let n = next - 1; n >= Math.max(0, next - PAGE_ERRORS_KEPT) && errors.length < limit; n--) {
          const row = await ctx.store.value(rowPath(n % PAGE_ERRORS_KEPT), null);
          if (row && typeof row === 'object' && row.n === n) errors.push(row);
        }
        const kept = Math.min(next, PAGE_ERRORS_KEPT);
        const said = !errors.length
          ? 'No page errors are logged.'
          : `${kept} page error${kept === 1 ? ' is' : 's are'} logged. The last one, at ${errors[0].at}: ${errors[0].message}`;
        return { $axf: PAGE_ERRORS_FRAME, count: kept, errors, said };
      },
    },
  ];
}
