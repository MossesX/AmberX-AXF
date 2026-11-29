/**
 * The console side of the Android console app (apps/console-droid), pure part: no DOM, no runtime, so
 * `node apps/console-web/src/native/nativeRules.test.mjs` checks it.
 *
 * Brett, Nov 13 2026: "make the console an Android app, just a wrapper for the web app, keep it floating on top".
 * The shell exposes `window.axfNativeHost` (Java `NativeBridge`, JSON-string answers); the console wraps it as
 * `window.axfNative` and turns every native feature into a console action (`native.*`), so REST, MCP, the CLI and voice
 * reach the phone the same way as everything else.
 */

/** The deep-link parameter the shell opens (`axf-console://open/<target>` → `?axf-open=<target>`). */
export const OPEN_PARAM = 'axf-open';

/** The overlay settings the shell reads (the console's own settings, Settings → Plugins → Approvals banner). */
export const OVERLAY_SETTING_PREFIX = 'approvals-banner.overlay.';
export const OVERLAY_SETTINGS = ['on', 'edge', 'top', 'size', 'expand', 'idleOpacity', 'show'];

/** The counter the overlay's approvals badge follows (toolbar items show it as `badge: approvals.waiting`). */
export const WAITING_BADGE = 'approvals.waiting';

/** The console-control@1 target whose `state` is the phone app's state (shell, permissions, overlay, insets). */
export const PHONE_APP_ADDRESS = 'panel:phone-app';

/** What the approval bar's "Open approvals" link runs. */
export const APPROVALS_TARGET = 'approvals.view';

/**
 * The action an `approvals.open` event runs. With the hub id of one call (a card the overlay popped for it) that
 * call opens; without one, or with anything that isn't an approval id, the first one waiting.
 */
export function approvalsOpenSpec(data) {
  const id = data && typeof data === 'object' ? data.id : undefined;
  return typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? `${APPROVALS_TARGET}:${id}` : APPROVALS_TARGET;
}

/** The --fx-* tokens the native toolbar takes its look from (= Java ShellTheme.TOKENS). */
export const THEME_TOKENS = ['--fx-surface', '--fx-text', '--fx-accent', '--fx-accent-text', '--fx-muted', '--fx-radius-md', '--fx-space', '--fx-font-size'];

/** The safe-area tokens the shell sets on <html> (= Java InsetsCss.TOKENS, framework/ui/axf.css). */
export const SAFE_TOKENS = ['--fx-safe-top', '--fx-safe-right', '--fx-safe-bottom', '--fx-safe-left'];

export const OVERLAY_VERBS = ['expand', 'collapse', 'toggle', 'approvals', 'dismiss'];
export const PERMISSIONS = ['mic', 'notifications', 'overlay'];
export const RECORDER_VERBS = ['start', 'stop', 'state'];
/** Web content updates (= Java UpdateRules.VERBS): check the live console now, reload into it now, or read the state. */
export const UPDATE_VERBS = ['check', 'reload', 'state'];

/**
 * The deep-link target on a URL and the URL without it: `{ target, kind, rest }` or null.
 * `kind`: 'address' for a console-control@1 address (`view:builds`, `settings:plugins/tab:x`), 'action' for an action
 * id (`approvals.view`, `settings.set:key:value`).
 */
export function openTarget(href) {
  let u;
  try { u = new URL(String(href)); } catch { return null; }
  const raw = u.searchParams.get(OPEN_PARAM);
  if (raw === null) return null;
  u.searchParams.delete(OPEN_PARAM);
  const target = raw.trim().slice(0, 500);
  if (!target) return { target: '', kind: 'none', rest: u.toString() };
  return { target, kind: isAddress(target) ? 'address' : 'action', rest: u.toString() };
}

/** The event a link handed to the running page is announced with (`detail.url`); plugins that own a parameter listen. */
export const DEEP_LINK_EVENT = 'axf-deep-link';
/** How long a deep-link target the console doesn't know yet is tried again (a plugin's screen arrives after the load). */
export const DEEP_LINK_WAIT_MS = 10_000;
export const DEEP_LINK_RETRY_MS = 400;

/** The screen a deep-link target starts on (`view:<id>` or `view:<id>/…`), or '' when it names no screen first. */
export function startView(t) {
  if (!t || t.kind !== 'address') return '';
  const first = String(t.target).split('/')[0];
  if (!first.startsWith('view:')) return '';
  try { return decodeURIComponent(first.slice(5)); } catch { return ''; }
}

/**
 * A link the page can open without being loaded again: the console's own root on this origin, carrying only hints
 * (`axf-open`, `axf-cmd=<queued command>`). → the absolute link, or '' when the shell must load it (another origin,
 * another path, the search palette's `axf-cmd=search`, a hard refresh).
 */
export function inPageLink(url, here) {
  let u, h;
  try { h = new URL(String(here)); u = new URL(String(url), h); } catch { return ''; }
  if (u.origin !== h.origin || u.pathname !== '/') return '';
  if (u.searchParams.get('axf-cmd') === 'search' || u.searchParams.has('axf-refresh')) return '';
  return u.toString();
}

/** `kind:id` segments joined by `/`, the first kind a word (an action id has no `:` before its first `.`). */
export function isAddress(s) {
  const first = String(s).split('/')[0];
  const at = first.indexOf(':');
  if (at <= 0) return false;
  const kind = first.slice(0, at);
  return /^[a-z][a-z-]*$/.test(kind) && !kind.includes('.') && !ACTION_KINDS.includes(kind);
}

/** Words that look like an address kind but are the runtime's actions: `dialog:<id>` opens a dialog (ui-api@1 deep links). */
export const ACTION_KINDS = ['dialog'];

/** The overlay settings for the shell from a settings getter: `{ on, edge, … }`, only the ones that are set. */
export function overlayConfig(get) {
  const out = {};
  for (const k of OVERLAY_SETTINGS) {
    const v = get(OVERLAY_SETTING_PREFIX + k);
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

/** The theme tokens from a computed-style getter, only non-empty values. */
export function themeTokens(read) {
  const out = {};
  for (const t of THEME_TOKENS) { const v = String(read(t) ?? '').trim(); if (v) out[t] = v; }
  return out;
}

/** True when the page's CSS declares the safe-area tokens (so it pads itself and the shell may stop padding it). */
export function pageHandlesInsets(read) {
  return SAFE_TOKENS.every((t) => String(read(t) ?? '').trim() !== '');
}

/** A JSON answer from the host (`{"ok":true,…}`), never throws. */
export function parseAnswer(s) {
  if (typeof s !== 'string') return { ok: false, error: 'no answer' };
  try { const j = JSON.parse(s); return j && typeof j === 'object' ? j : { ok: false, error: 'bad answer' }; } catch { return { ok: false, error: 'bad answer' }; }
}

/**
 * One `native.*` action → what to ask the host: `{ call, args }` or `{ error }`.
 *   native.overlay:<expand|collapse|toggle|approvals|dismiss>
 *   native.permission:<mic|notifications|overlay>
 *   native.notify:<title>[:<text>]
 *   native.open:<url>[|app|overlay|browser]   (the url carries its own colons: "where" is after a final "|")
 *   native.wake
 *   native.recorder:<start|stop|state>
 *   native.update:<check|reload|state>
 *   native.tabs:<state|new|switch|close>[:<tab id, or for new a console link>]   (the app's tab strip; default state)
 *   native.state
 */
export function nativeCall(id, args) {
  const a = (args ?? []).map(String);
  const joined = a.join(':');
  switch (id) {
    case 'native.overlay': return OVERLAY_VERBS.includes(a[0]) ? { call: 'overlay', args: [a[0]] } : { error: `native.overlay takes ${OVERLAY_VERBS.join(', ')}` };
    case 'native.permission': return PERMISSIONS.includes(a[0]) ? { call: 'requestPermission', args: [a[0]] } : { error: `native.permission takes ${PERMISSIONS.join(', ')}` };
    case 'native.notify': {
      const [title = '', ...text] = a;
      if (!title.trim()) return { error: 'native.notify:<title>[:<text>]' };
      return { call: 'notify', args: [JSON.stringify({ id: `console-${title.trim().slice(0, 40)}`, title: title.trim(), text: text.join(':').trim() })] };
    }
    case 'native.open': {
      const bar = joined.lastIndexOf('|');
      const url = (bar >= 0 ? joined.slice(0, bar) : joined).trim();
      const where = bar >= 0 ? joined.slice(bar + 1).trim() : 'app';
      if (!url) return { error: 'native.open:<url>[|app|overlay|browser]' };
      if (!['app', 'overlay', 'browser'].includes(where)) return { error: 'where is app, overlay or browser' };
      return { call: 'openUrl', args: [url, where] };
    }
    case 'native.wake': return { call: 'wake', args: [] };
    case 'native.recorder': return RECORDER_VERBS.includes(a[0]) ? { call: 'recorder', args: [a[0]] } : { error: `native.recorder takes ${RECORDER_VERBS.join(', ')}` };
    case 'native.update': return UPDATE_VERBS.includes(a[0] ?? 'check') ? { call: 'update', args: [a[0] ?? 'check'] } : { error: `native.update takes ${UPDATE_VERBS.join(', ')}` };
    case 'native.tabs': {
      const verb = a[0] ?? 'state';
      const arg = a.slice(1).join(':').trim(); // a link carries its own colons
      if (!TAB_VERBS.includes(verb)) return { error: `native.tabs takes ${TAB_VERBS.join(', ')}` };
      if ((verb === 'switch' || verb === 'close') && !arg) return { error: `native.tabs:${verb}:<tab id> (native.tabs:state lists them)` };
      return { call: 'tabs', args: [verb, verb === 'state' ? '' : arg] };
    }
    case 'native.state': return { call: 'state', args: [] };
    default: return { error: `unknown native action ${id}` };
  }
}

/** The console app's tab strip (console-droid TabRules): what `native.tabs` may ask, and the bridge feature that says the app has tabs. */
export const TAB_VERBS = ['state', 'new', 'switch', 'close'];
export const TABS_FEATURE = 'tabs';
/** One line for an answer of the host's `tabs` call: "3 tabs, Plan Studio on screen". */
export function tabsLine(r) {
  const t = r && typeof r === 'object' && r.tabs && typeof r.tabs === 'object' ? r.tabs : null;
  const list = Array.isArray(t?.tabs) ? t.tabs : [];
  if (!list.length) return 'No tabs';
  const did = typeof r.opened === 'string' ? `Opened tab ${r.opened}. ` : typeof r.closed === 'string' ? `Closed tab ${r.closed}. ` : typeof r.shown === 'string' ? `Showing tab ${r.shown}. ` : '';
  return `${did}${list.length} tab${list.length === 1 ? '' : 's'}: ${list.map((x) => `${x.id} ${x.title}${x.active ? ' (on screen)' : ''}`).join(', ')}`.replace(/\s+/g, ' ').trim();
}

/** Every native action, for registration and the docs (id, label, takes params). */
export const NATIVE_ACTIONS = [
  { id: 'native.overlay', label: 'Phone overlay: expand, collapse, toggle, approvals, dismiss (native.overlay:<verb>)', params: true },
  { id: 'native.permission', label: 'Ask the phone for a permission: mic, notifications, overlay (native.permission:<name>)', params: true },
  { id: 'native.notify', label: 'Phone notification (native.notify:<title>:<text>)', params: true },
  { id: 'native.open', label: 'Open a page on the phone (native.open:<url>|app|overlay|browser)', params: true },
  { id: 'native.wake', label: 'Bring the console to the front on the phone and turn the screen on', params: false },
  { id: 'native.recorder', label: 'Phone recorder: start, stop, state (native.recorder:<verb>; AmberX records until its capture service moves to the console app)', params: true },
  { id: 'native.update', label: 'Phone app web content: check for a new console, reload into it, or state (native.update:<verb>)', params: true },
  { id: 'native.tabs', label: 'Phone app tabs: list them, open a new one, switch to one or close one (native.tabs:<state|new|switch|close>:<tab id>)', params: true },
  { id: 'native.state', label: 'Phone app state: shell version, permissions, overlay, insets', params: false },
];

/**
 * The page's own questions (confirm, prompt). A console app before 0.2.0 has no `dialogs` feature: in the expanded
 * overlay its WebView cancels the dialog without drawing it, so confirm() answers false in the same tick and the
 * press ends in silence. No person answers that fast: a "no" inside UNSEEN_MS was never seen, and the console says so.
 */
export const DIALOG_FEATURE = 'dialogs';
export const UNSEEN_MS = 40;
export const DIALOG_UNSEEN = "The question for that press couldn't be shown in the floating console, so nothing was done. Open the console app itself and press again, or update the console app.";
export const dialogUnseen = (answer, ms) => (answer === false || answer === null) && ms < UNSEEN_MS;
export const hasDialogs = (info) => Array.isArray(info?.features) && info.features.includes(DIALOG_FEATURE);

/**
 * The alert the console raises from inside a shell without `dialogs` (one per key, so it is pushed once), and resolves
 * from a shell that has it. `version` is the shell's own.
 */
export const DIALOG_ALERT_KEY = 'console-app.dialogs';
export const DIALOG_MIN_APP = '0.2.0';
export const dialogAlert = (version) => ({
  source: 'console-app', severity: 'warning', key: DIALOG_ALERT_KEY,
  title: `Update the AXF Console app to ${DIALOG_MIN_APP}`,
  body: `This phone runs AXF Console ${version || '?'}. In the floating console it cannot show a "Sure?" question, so buttons that ask one (delete, remove, uninstall) do nothing there. Approval rules is not affected. Install the new app over the old one: axHub → Apps → AXF Console → Download.`,
  link: 'https://axhub.amberxai.com/apps',
});
