/**
 * notify-engine@1: the one notification engine. Each app says what happened; the engine shows it.
 *
 * Brett, Dec 24 2026. Two halves, and this is the second:
 *   - each app's own notification store (notification-store@1): which types the app has and which are on. Nothing more.
 *   - this engine, which does all the sending and showing for every app: the banner in the console, the flag on the
 *     phone, the count badge, sound, vibration and web push.
 *
 * An app never draws, sounds or pushes a notification itself. It hands the engine the type and the words
 * (`send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', body: 'Plan p-123' })`); the engine reads
 * the app's types from its manifest, asks that app's store whether the type is on, and shows it down every channel
 * the host gave it. A type that is off, or one the app does not list, shows nothing anywhere. A type added to an
 * app's manifest can be sent at once, with no change here.
 *
 * How a notification looks comes from the asset maps (asset-map@1): the banner, the flag and the badge are mapped
 * assets (`NOTIFY_LOOK_ASSETS`, registered with `registerNotifyLooks`), so a skin changes them like anything else.
 * Every notice a channel gets carries its look: the ref a skin names, its parts and the tokens that style them. One
 * engine means every app's notifications look and act the same, and no app carries its own copy.
 *
 * What already existed is used, not copied: notification-store.mjs answers types and on / off; a notice has the
 * shape Phone Connect's `notify` command takes (kind fyi | fix | alert, title, body, url, notifyId: `phoneNotifyArgs`),
 * with its limits; the old console's Notifications plugin gave the rules kept here (quiet hours hold everything but
 * the banner and its count, an alert goes through; a muted type is never raised).
 *
 * Pure: no DOM, no Node, nothing stored. The host hands in the apps' manifests, each app's part of the store on
 * axHub and the channels (functions that show a notice). The open list is what is on screen now, not data: a host
 * that wants a history keeps it on axHub from `subscribe`. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

import { assetRef } from './asset-map.mjs';
import { createNotificationStore, notificationTypesOf } from './notification-store.mjs';

export const NOTIFY_ENGINE_CONTRACT = 'notify-engine@1';

/** Every way a notification is shown, in the order the engine works through them. */
export const NOTIFY_CHANNELS = Object.freeze(['banner', 'badge', 'flag', 'push', 'sound', 'vibrate']);
/** What a notification is (Phone Connect's kinds): something to know, something to fix, something urgent. */
export const NOTIFY_KINDS = Object.freeze(['fyi', 'fix', 'alert']);
/** The channels each kind uses. `fyi` is silent; `fix` makes a sound; `alert` also vibrates and goes through quiet hours. */
export const NOTIFY_KIND_CHANNELS = Object.freeze({
  fyi: Object.freeze(['banner', 'badge', 'flag', 'push']),
  fix: Object.freeze(['banner', 'badge', 'flag', 'push', 'sound']),
  alert: Object.freeze(['banner', 'badge', 'flag', 'push', 'sound', 'vibrate']),
});
/** The channels that still show in quiet hours for anything but an alert: the banner and its count. */
export const NOTIFY_QUIET_CHANNELS = Object.freeze(['banner', 'badge']);
/** The longest title, body, link and reference (Phone Connect's limits: the phone takes the same notice). */
export const NOTIFY_LIMITS = Object.freeze({ title: 120, body: 600, url: 2000, ref: 120, key: 60 });
/** The most notices kept on screen; the oldest goes when one more arrives. */
export const NOTIFY_OPEN_MAX = 100;

/** Why a notification was or was not shown. Each has plain words (`NOTIFY_WHY_TEXT`). */
export const NOTIFY_WHY = Object.freeze(['shown', 'off', 'not_available', 'invalid', 'store_away', 'no_channel', 'failed']);
export const NOTIFY_WHY_TEXT = Object.freeze({
  shown: 'Shown.',
  off: 'This notification is turned off in {app} settings.',
  not_available: '{app} has no notification of this type.',
  invalid: 'A notification needs a title.',
  store_away: 'Could not check {app} settings on axHub, so nothing was shown. Try again.',
  no_channel: 'Nothing here can show a notification right now.',
  failed: 'The notification could not be shown. Try again.',
});

/**
 * How a notification looks: three mapped assets, each a row for its map (asset-map@1). The banner in the console,
 * the flag on the phone and the count badge; the banner holds the badge. Parts are what a skin restyles and
 * rearranges. Ids never change.
 */
export const NOTIFY_LOOK_ASSETS = Object.freeze([
  Object.freeze({
    channel: 'badge', map: 'badge', id: 'notify.badge', label: 'Notification count', owner: 'framework', parts: Object.freeze([]), holds: Object.freeze([]),
  }),
  Object.freeze({
    channel: 'banner', map: 'banner', id: 'notify.banner', label: 'Notification banner', owner: 'framework',
    holds: Object.freeze(['badge:notify.badge']),
    parts: Object.freeze([
      Object.freeze({ id: 'app', label: 'Which app it is from', control: 'eyebrow' }),
      Object.freeze({ id: 'title', label: 'What happened', element: 'banner', part: 'title' }),
      Object.freeze({ id: 'body', label: 'The details', control: 'text' }),
      Object.freeze({ id: 'open', label: 'Open it', control: 'button' }),
      Object.freeze({ id: 'dismiss', label: 'Dismiss', control: 'icon-button' }),
    ]),
  }),
  Object.freeze({
    channel: 'flag', map: 'popup', id: 'notify.flag', label: 'Notification flag', owner: 'framework', control: 'toast', element: 'toast',
    holds: Object.freeze([]),
    parts: Object.freeze([
      Object.freeze({ id: 'app', label: 'Which app it is from', control: 'eyebrow' }),
      Object.freeze({ id: 'title', label: 'What happened', element: 'toast', part: 'title' }),
      Object.freeze({ id: 'body', label: 'The details', control: 'text' }),
      Object.freeze({ id: 'open', label: 'Open it', element: 'toast', part: 'action' }),
      Object.freeze({ id: 'dismiss', label: 'Dismiss', element: 'toast', part: 'close' }),
    ]),
  }),
]);
/** The look each channel draws with (`<map>:<id>`); sound, vibration and web push have nothing to draw. */
export const NOTIFY_LOOK_REFS = Object.freeze(Object.fromEntries(NOTIFY_LOOK_ASSETS.map((a) => [a.channel, assetRef(a.map, a.id)])));

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const APP_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
/** Text cut to what fits, on one line when `oneLine`; overlong text ends in an ellipsis instead of being refused. */
const words = (v, max, oneLine = false) => {
  if (typeof v !== 'string') return '';
  const s = (oneLine ? v.replace(/\s+/g, ' ') : v).trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
const fill = (s, app) => String(s).replace(/\{app\}/g, app || 'This app');

/** The look assets as entries to register in the maps (the same rows, without the channel). */
export function notifyLookEntries() {
  return NOTIFY_LOOK_ASSETS.map(({ channel: _c, ...e }) => ({ ...e, parts: e.parts.map((p) => ({ ...p })), holds: [...e.holds] }));
}

/** Put the notification looks in the maps (`maps` = createAssetMaps / createFrameworkMaps). Answers `{ ok, problems, refs }`. */
export function registerNotifyLooks(maps) {
  return maps.register(notifyLookEntries());
}

/**
 * The look a channel draws with, read from the maps: `{ ref, mapped, tokens, parts: [{ id, ref, label, tokens }] }`.
 * A renamed asset still answers. With no maps, or a look that is in no map, `mapped` is false and the parts come
 * from the table here (`notifyLookProblems` names it); null for a channel with nothing to draw.
 */
export function notifyLook(maps, channel) {
  const row = NOTIFY_LOOK_ASSETS.find((a) => a.channel === channel);
  if (!row) return null;
  const want = assetRef(row.map, row.id);
  const hit = maps?.resolve?.(want) ?? null;
  const ref = hit?.ref ?? want;
  const [map, id] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
  const parts = (hit ? hit.entry.parts : row.parts).map((p) => {
    const pref = assetRef(map, id, p.id);
    return Object.freeze({ id: p.id, ref: pref, label: p.label, tokens: Object.freeze(hit ? maps.tokensOf(pref) : []) });
  });
  return Object.freeze({
    ref, mapped: !!hit, tokens: Object.freeze(hit ? maps.tokensOf(ref) : []), parts: Object.freeze(parts),
    holds: Object.freeze(hit ? [...hit.entry.holds] : [...row.holds]),
  });
}

/** The notification looks that are in no map (empty = a skin can change every one). */
export function notifyLookProblems(maps) {
  const out = [];
  for (const a of NOTIFY_LOOK_ASSETS) {
    const ref = assetRef(a.map, a.id);
    if (!maps?.has?.(ref)) { out.push(`${ref}: the notification ${a.channel} is not in the ${a.map} map (registerNotifyLooks)`); continue; }
    for (const p of a.parts) if (!maps.has(assetRef(a.map, a.id, p.id))) out.push(`${ref}#${p.id}: the part is not in the map`);
  }
  return out;
}

/** A notice as Phone Connect's `notify` command takes it (the flag on the phone). */
export function phoneNotifyArgs(notice) {
  return {
    kind: notice.kind, title: notice.title, notifyId: notice.id.slice(0, NOTIFY_LIMITS.title),
    priority: notice.kind === 'alert' ? 'high' : 'normal',
    ...(notice.body ? { body: notice.body } : {}), ...(notice.url ? { url: notice.url } : {}),
  };
}

/**
 * The engine.
 *   apps      the app's manifest by id: a function `(appId) => manifest | null`, or an object of them. Read on every
 *             send, so a type added to a manifest is there at once.
 *   store     `(appId) => the app's own part of the store on axHub` (`value / set / delete` by path): where its
 *             notification store keeps what is on.
 *   channels  the ways to show one, by channel id: `banner`, `flag`, `push`, `sound`, `vibrate` get the notice,
 *             `badge` gets `{ count, byApp, look }`. A channel the host has none of is simply not used.
 *   maps      the asset maps the looks are read from (optional; without them a notice names the refs only).
 *   quiet     `() => boolean`: quiet hours now? Then only the banner and its count show, unless it is an alert.
 *   now       `() => ms` (tests).
 */
export function createNotifyEngine(o = {}) {
  const channels = isObj(o.channels) ? o.channels : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const manifestOf = (appId) => {
    try { return (typeof o.apps === 'function' ? o.apps(appId) : isObj(o.apps) ? o.apps[appId] : null) ?? null; } catch { return null; }
  };
  /** notices on screen, oldest first */
  let open = [];
  let seq = 0;
  const listeners = new Set();
  const tell = (event) => { for (const fn of [...listeners]) { try { fn(event); } catch { /* a listener never stops a notification */ } } };

  const counts = () => {
    const byApp = {};
    for (const n of open) byApp[n.app] = (byApp[n.app] ?? 0) + 1;
    return { count: open.length, byApp };
  };
  const badge = async () => {
    if (typeof channels.badge !== 'function') return 'none';
    try { await channels.badge(Object.freeze({ ...counts(), look: notifyLook(o.maps, 'badge') })); return 'shown'; } catch { return 'failed'; }
  };

  const refuse = (why, app, extra = {}) => Object.freeze({ shown: false, why, text: fill(NOTIFY_WHY_TEXT[why], app), notice: null, channels: Object.freeze({}), ...extra });

  /**
   * Show one notification. `input` = `{ app, type, title, body?, kind?, url?, ref?, key? }`: the app, the type from
   * its manifest, and the words. `key` names the thing it is about ("p-123"): a second notice with the same app,
   * type and key takes the place of the first instead of stacking. Never throws: answers
   * `{ shown, why, text, notice, channels }`, `channels` saying what each did (shown / failed / held).
   */
  async function send(input) {
    const i = isObj(input) ? input : {};
    const app = typeof i.app === 'string' && APP_ID.test(i.app) ? i.app : '';
    const manifest = app ? manifestOf(app) : null;
    const appName = isObj(manifest) && typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : app;
    if (!app || manifest === null) return refuse('not_available', appName);
    const type = notificationTypesOf(manifest).find((t) => t.id === i.type);
    if (!type) return refuse('not_available', appName);
    const title = words(i.title, NOTIFY_LIMITS.title, true);
    if (!title) return refuse('invalid', appName);

    // the app's own store says whether this type is on; when it cannot be asked, nothing is shown
    let on = false;
    try {
      on = await createNotificationStore({ store: o.store(app), types: () => manifest }).allowed(type.id);
    } catch { return refuse('store_away', appName); }
    if (!on) return refuse('off', appName);

    const kind = NOTIFY_KINDS.includes(i.kind) ? i.kind : 'fyi';
    const key = typeof i.key === 'string' && KEY.test(i.key) && i.key.length <= NOTIFY_LIMITS.key ? i.key : '';
    const url = typeof i.url === 'string' && /^https:\/\/\S+$/.test(i.url) && i.url.length <= NOTIFY_LIMITS.url ? i.url : '';
    const base = {
      id: `${app}.${type.id}.${key || `n${++seq}`}`, app, appName, type: type.id, typeLabel: type.label, kind, title,
      body: words(i.body, NOTIFY_LIMITS.body), url, ref: words(i.ref, NOTIFY_LIMITS.ref, true), at: new Date(now()).toISOString(),
    };

    const quiet = kind !== 'alert' && (() => { try { return o.quiet?.() === true; } catch { return false; } })();
    const done = {};
    const jobs = [];
    for (const ch of NOTIFY_KIND_CHANNELS[kind]) {
      if (ch === 'badge' || typeof channels[ch] !== 'function') continue;
      if (quiet && !NOTIFY_QUIET_CHANNELS.includes(ch)) { done[ch] = 'held'; continue; }
      const notice = Object.freeze({ ...base, channel: ch, look: notifyLook(o.maps, ch) });
      jobs.push((async () => { try { await channels[ch](notice); done[ch] = 'shown'; } catch { done[ch] = 'failed'; } })());
    }
    await Promise.all(jobs);

    const states = Object.values(done);
    if (!states.includes('shown')) return refuse(states.includes('failed') ? 'failed' : 'no_channel', appName, { channels: Object.freeze(done) });

    const notice = Object.freeze({ ...base, look: notifyLook(o.maps, 'banner') });
    open = [...open.filter((n) => n.id !== notice.id), notice].slice(-NOTIFY_OPEN_MAX);
    if (typeof channels.badge === 'function') done.badge = await badge();
    tell({ event: 'shown', notice, ...counts() });
    return Object.freeze({ shown: true, why: 'shown', text: NOTIFY_WHY_TEXT.shown, notice, channels: Object.freeze(done) });
  }

  /** Take notices off the screen and bring the count up to date. Answers how many went. */
  async function drop(keep, event) {
    const gone = open.filter((n) => !keep(n));
    if (!gone.length) return 0;
    open = open.filter(keep);
    await badge();
    tell({ event, gone: gone.map((n) => n.id), ...counts() });
    return gone.length;
  }

  const api = {
    contract: NOTIFY_ENGINE_CONTRACT,
    send,
    /** The notices on screen now, newest first; `appId` narrows it to one app. */
    open: (appId) => open.filter((n) => !appId || n.app === appId).reverse(),
    /** How many are on screen, and per app. */
    count: counts,
    /** Dismiss one notice by its id. Answers whether it was there. */
    dismiss: async (id) => (await drop((n) => n.id !== id, 'dismissed')) > 0,
    /** Dismiss them all, or all of one app (an app being uninstalled leaves none behind). Answers how many went. */
    clear: (appId) => drop((n) => !!appId && n.app !== appId, 'cleared'),
    /** The look each channel draws with, as the maps say now. */
    looks: () => Object.fromEntries(NOTIFY_LOOK_ASSETS.map((a) => [a.channel, notifyLook(o.maps, a.channel)])),
    /** The looks that are in no map (empty = sound). */
    problems: () => notifyLookProblems(o.maps),
    /** Hear every change (`{ event: shown | dismissed | cleared, … , count, byApp }`). Answers the way to stop. */
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    /**
     * What a person can do with notifications, as commands a shell registers (voice, REST, MCP): list them, dismiss
     * one, clear them. `{ id, label, phrases, run(args) }`.
     */
    commands: () => [
      { id: 'notify.list', label: 'Show notifications', phrases: ['show notifications', 'what are my notifications', 'any notifications'],
        run: async (args = {}) => ({ ...counts(), notices: api.open(args.app) }) },
      { id: 'notify.dismiss', label: 'Dismiss a notification', phrases: ['dismiss notification', 'dismiss that notification', 'dismiss the last notification'],
        run: async (args = {}) => {
          const id = typeof args.id === 'string' && args.id ? args.id : open[open.length - 1]?.id;
          return { dismissed: id ? await api.dismiss(id) : false, ...counts() };
        } },
      { id: 'notify.clear', label: 'Clear notifications', phrases: ['clear notifications', 'clear all notifications', 'dismiss all notifications'],
        run: async (args = {}) => ({ cleared: await api.clear(typeof args.app === 'string' ? args.app : undefined), ...counts() }) },
    ],
  };
  return Object.freeze(api);
}
