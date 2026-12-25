/**
 * notification-store@1: every app has a notification store of its own.
 *
 * An app's manifest lists the types of notifications it has (`notifications: [{ id, label, hint?, default? }]`); the
 * framework reads that list and nothing else. Each type is on or off for that app, and the picks are the app's own:
 * one saved thing (`NOTIFICATIONS_DOC`) under the app's own owner in the store on axHub, holding only the types that
 * differ from their default, so a type the app adds later is simply there at its default with no build of anything.
 * A type the app no longer lists is dropped from what is saved the next time something changes.
 *
 * The default settings interface (default-settings@1) draws its Notifications section from `notificationTypesOf` and
 * `notificationValues`; whoever sends a notification for an app asks `notificationAllowed` first.
 *
 * Pure: no DOM, no Node, no storage of its own (the host hands in the app's part of the store). Kotlin twin deferred
 * (Android on hold, spec/PORTING.md).
 */

export const NOTIFICATION_STORE_CONTRACT = 'notification-store@1';
/** Where an app's picks are saved, relative to its own part of the store on axHub (an address, never a file). */
export const NOTIFICATIONS_DOC = 'notifications.json';
/** The key of an app manifest that lists its notification types. */
export const NOTIFICATIONS_MANIFEST_KEY = 'notifications';
/** The most types one app may list; more than this is a manifest mistake. */
export const NOTIFICATION_TYPES_MAX = 64;
/** Every key a notification type may hold. Anything else is refused. */
export const NOTIFICATION_TYPE_KEYS = Object.freeze(['id', 'label', 'hint', 'default']);

const ID = /^[a-z][a-z0-9-]{0,47}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/**
 * What is wrong with a manifest's notification list (empty = fine). `undefined` is fine: an app with no list has no
 * notifications.
 */
export function notificationTypeProblems(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return ['notifications is the list of the notification types the app has'];
  const out = [];
  if (raw.length > NOTIFICATION_TYPES_MAX) out.push(`notifications lists more than ${NOTIFICATION_TYPES_MAX} types`);
  const seen = new Set();
  raw.forEach((t, i) => {
    const at = `notifications[${i}]`;
    if (!isObj(t)) { out.push(`${at} is not a notification type ({ id, label })`); return; }
    for (const k of Object.keys(t)) if (!NOTIFICATION_TYPE_KEYS.includes(k)) out.push(`${at}: "${k}" is not something a notification type holds`);
    if (typeof t.id !== 'string' || !ID.test(t.id)) out.push(`${at}: id must be lower case letters, digits and dashes`);
    else if (seen.has(t.id)) out.push(`${at}: "${t.id}" is listed twice`);
    else seen.add(t.id);
    if (!text(t.label, 64)) out.push(`${at}: label is required (64 characters at most)`);
    if (t.hint !== undefined && !text(t.hint, 200)) out.push(`${at}: hint is text (200 characters at most)`);
    if (t.default !== undefined && typeof t.default !== 'boolean') out.push(`${at}: default is true (on) or false (off)`);
  });
  return out;
}

/**
 * The notification types of an app, from its manifest (or the list itself): `{ id, label, hint, default }` in the
 * order the app lists them. Anything that is not a sound type is left out, so a broken entry never hides the rest.
 */
export function notificationTypesOf(manifest) {
  const raw = Array.isArray(manifest) ? manifest : isObj(manifest) ? manifest[NOTIFICATIONS_MANIFEST_KEY] : null;
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const t of raw.slice(0, NOTIFICATION_TYPES_MAX)) {
    if (!isObj(t) || typeof t.id !== 'string' || !ID.test(t.id) || seen.has(t.id) || !text(t.label, 64)) continue;
    seen.add(t.id);
    out.push({ id: t.id, label: t.label.trim(), hint: text(t.hint, 200) ? t.hint.trim() : '', default: t.default !== false });
  }
  return out;
}

/** On or off for every type: what was saved where it is a boolean for a listed type, else the type's default. */
export function notificationValues(types, saved) {
  const doc = isObj(saved) ? saved : {};
  const out = {};
  for (const t of types ?? []) out[t.id] = typeof doc[t.id] === 'boolean' ? doc[t.id] : t.default !== false;
  return out;
}

/** What is saved for these values: only the listed types that differ from their default (`{}` = nothing to keep). */
export function notificationRows(types, values) {
  const v = isObj(values) ? values : {};
  const out = {};
  for (const t of types ?? []) if (typeof v[t.id] === 'boolean' && v[t.id] !== (t.default !== false)) out[t.id] = v[t.id];
  return out;
}

/** May a notification of this type be sent? A type the app does not list is never sent. */
export function notificationAllowed(types, saved, typeId) {
  const t = (types ?? []).find((x) => x.id === typeId);
  return t ? notificationValues([t], saved)[t.id] === true : false;
}

/**
 * One app's notification store. `store` is the app's own part of the store on axHub (`value / set / delete` by
 * path); `types` answers the app's types as its manifest lists them now, so a type added later is there at once.
 * Only what differs from a default is kept; all defaults = nothing saved at all.
 */
export function createNotificationStore(o) {
  const typesNow = () => notificationTypesOf(typeof o.types === 'function' ? o.types() : o.types);
  const saved = async () => o.store.value(NOTIFICATIONS_DOC, null);
  const write = async (types, values) => {
    const rows = notificationRows(types, values);
    if (Object.keys(rows).length) await o.store.set(NOTIFICATIONS_DOC, rows);
    else if ((await saved()) !== null) await o.store.delete(NOTIFICATIONS_DOC);
    return notificationValues(types, rows);
  };
  return Object.freeze({
    contract: NOTIFICATION_STORE_CONTRACT,
    types: typesNow,
    values: async () => notificationValues(typesNow(), await saved()),
    allowed: async (typeId) => notificationAllowed(typesNow(), await saved(), typeId),
    /** switch one type on or off; a type the app does not list is refused */
    set: async (typeId, on) => {
      const types = typesNow();
      if (!types.some((t) => t.id === typeId)) throw Object.assign(new Error(`"${String(typeId)}" is not a notification this app has`), { code: 'not_available' });
      return write(types, { ...notificationValues(types, await saved()), [typeId]: on === true });
    },
    /** every type back to its default: nothing stays saved */
    reset: async () => write(typesNow(), {}),
    /** whether anything is still saved */
    saved: async () => (await saved()) !== null,
    /** remove what is saved (the app is leaving) */
    clear: async () => { await o.store.delete(NOTIFICATIONS_DOC); },
  });
}
