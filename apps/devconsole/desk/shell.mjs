/* ------------------------------------------------------------------ what goes wrong is logged on axHub */

/** Every error of this page: sent to the shell as a command, straight away or once the shell answers again. */
const pageErrors = createPageErrorLog({
  where: () => ({ page: `${location.pathname}${location.search}`, agent: navigator.userAgent, shell: root.getAttribute('data-axf-shell') ?? '', width: window.innerWidth, height: window.innerHeight }),
  // not through `run`: logging draws nothing and never waits behind a command
  send: async (error) => {
    const res = await fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ command: PAGE_ERROR_COMMAND, args: error }), credentials: 'same-origin', cache: 'no-store', keepalive: true });
    return res.ok;
  },
});
pageErrors.watch(window);

/**
 * A framework-classed element: `el('button', 'fx-btn', { type: 'button' }, 'Open')`. A control gets its polish looks
 * as it is made (polish@1 `polishClass`: a button's lift and focus glow, a toolbar's layer, a header's and a
 * divider's accent; `polishMade`, desk/polish-lists.mjs: a card's layer), so they cost the draw nothing more.
 */
function el(tag, className, attrs = {}, ...children) {
  const node = document.createElement(tag);
  if (className) { node.className = polishClass(className); polishMade(node, tag, className, attrs); }
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  for (const c of children) node.append(c);
  return node;
}

/** What `ask` answers when the shell could not be reached at all (`away`: the page asks again by itself). */
const AWAY = Object.freeze({ ok: false, code: 'failed', away: true, message: 'The shell did not answer. Trying again.' });

/**
 * Ask the shell. Always answers, never throws: with no network, a request cut off or the host away (a deploy), the
 * answer is `AWAY`. A phone does all three, and a tab of the Android console app has no reload button to get out of
 * a page that stopped there.
 */
/**
 * The owner looking at somebody's desktop as they see it (amberx-people@1): the page was opened with a pass
 * (`/?as=<pass>`), and everything it asks the host carries it. The host answers from that person's desktop, read only.
 */
const VIEW_PASS = (() => { try { const pass = new URLSearchParams(window.location?.search ?? '').get('as') ?? ''; return /^[A-Za-z0-9_-]{24,96}$/.test(pass) ? pass : ''; } catch { return ''; } })();
const viaPass = (path) => (VIEW_PASS ? `${path}${path.includes('?') ? '&' : '?'}as=${VIEW_PASS}` : path);

async function ask(path, body) {
  let res;
  try {
    res = await fetch(viaPass(path), {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch { return AWAY; }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON: the sign-in wall's own page, or the host is away */ }
  if (data && typeof data === 'object') return data;
  return res.status === 401 || res.status === 403 ? { ok: false, code: 'not_signed_in', message: 'Sign in on axHub, then load this page again.' } : AWAY;
}

