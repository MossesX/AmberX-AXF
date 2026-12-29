/**
 * notify-engine@1 test: one engine shows every app's notifications; each app only says what happened.
 * Runs on the real registries (asset-types.json, token-registry.json) so the looks are checked in the real maps.
 *   node framework/core/engines/notify-engine.test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrameworkMaps, skinRead, skinRefErrors } from './asset-maps.mjs';
import { NOTIFICATIONS_DOC, createNotificationStore, notificationTypesOf, notificationValues } from './notification-store.mjs';
import { COMMANDS as PHONE_COMMANDS, LIMITS as PHONE_LIMITS } from '../phone-connect.mjs';
import {
  NOTIFY_CHANNELS, NOTIFY_ENGINE_CONTRACT, NOTIFY_KINDS, NOTIFY_KIND_CHANNELS, NOTIFY_LIMITS, NOTIFY_LOOK_ASSETS, NOTIFY_LOOK_REFS, NOTIFY_OPEN_MAX,
  NOTIFY_WHY, NOTIFY_WHY_TEXT, createNotifyEngine, notifyLook, notifyLookProblems, phoneNotifyArgs, registerNotifyLooks,
} from './notify-engine.mjs';

const fw = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const assetTypes = read(join(fw, 'schemas', 'asset-types.json')).types;
const tokens = read(join(fw, 'schemas', 'token-registry.json')).tokens;

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok ${n} ${name}`); };

/** An app's own part of the store on axHub, in memory. `away` = axHub does not answer. */
const memory = () => {
  const docs = new Map();
  const s = { away: false, docs };
  const up = () => { if (s.away) throw new Error('axHub is away'); };
  s.value = async (rel, fallback = null) => { up(); return docs.has(rel) ? docs.get(rel) : fallback; };
  s.set = async (rel, data) => { up(); docs.set(rel, data); };
  s.delete = async (rel) => { up(); docs.delete(rel); };
  return s;
};

/** A host: two apps with their manifests and stores, every channel recording what it was handed. */
const host = (opts = {}) => {
  const manifests = {
    'build-studio': { id: 'build-studio', name: 'Build Studio', notifications: [{ id: 'build-failed', label: 'Build failed' }, { id: 'build-done', label: 'Build finished', default: false }] },
    notes: { id: 'notes', name: 'Notes', notifications: [{ id: 'note-shared', label: 'Note shared' }] },
    plain: { id: 'plain', name: 'Plain' },
  };
  const stores = { 'build-studio': memory(), notes: memory(), plain: memory() };
  const got = Object.fromEntries(NOTIFY_CHANNELS.map((c) => [c, []]));
  const channels = Object.fromEntries(NOTIFY_CHANNELS.map((c) => [c, async (x) => { await opts.slow?.(c); if (opts.broken?.includes(c)) throw new Error(`${c} is broken`); got[c].push(x); }]));
  for (const c of opts.without ?? []) delete channels[c];
  const { maps } = createFrameworkMaps({ assetTypes, tokens });
  if (opts.looks !== false) assert.deepEqual(registerNotifyLooks(maps).problems, []);
  const state = { quiet: false };
  const engine = createNotifyEngine({ apps: (id) => manifests[id] ?? null, store: (id) => stores[id], channels, maps, quiet: () => state.quiet, now: () => Date.UTC(2026, 11, 24, 12) });
  const shown = () => Object.values(got).flat().length;
  return { manifests, stores, got, channels, maps, engine, state, shown };
};

await test('an app hands over the type and the words; the engine shows it on the banner, the flag, push and the count', async () => {
  const h = host();
  const r = await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', body: 'Plan p-123', ref: 'plan p-123' });
  assert.equal(r.shown, true); assert.equal(r.why, 'shown');
  assert.deepEqual(r.channels, { banner: 'shown', flag: 'shown', push: 'shown', badge: 'shown' });
  assert.equal(h.got.banner.length, 1); assert.equal(h.got.flag.length, 1); assert.equal(h.got.push.length, 1);
  assert.equal(h.got.sound.length, 0, 'an fyi is silent');
  const b = h.got.banner[0];
  assert.deepEqual({ app: b.app, appName: b.appName, type: b.type, typeLabel: b.typeLabel, kind: b.kind, title: b.title, body: b.body, ref: b.ref, at: b.at },
    { app: 'build-studio', appName: 'Build Studio', type: 'build-failed', typeLabel: 'Build failed', kind: 'fyi', title: 'Build failed', body: 'Plan p-123', ref: 'plan p-123', at: '2026-12-24T12:00:00.000Z' });
  assert.deepEqual(h.got.badge.at(-1).count, 1);
  assert.deepEqual(h.engine.open().map((x) => x.id), [r.notice.id]);
  assert.equal(h.engine.contract, NOTIFY_ENGINE_CONTRACT);
});

await test('a type that is off shows nothing, anywhere', async () => {
  const h = host();
  // off by its default
  let r = await h.engine.send({ app: 'build-studio', type: 'build-done', title: 'Build finished' });
  assert.equal(r.shown, false); assert.equal(r.why, 'off'); assert.equal(r.text, 'This notification is turned off in Build Studio settings.');
  // switched off in the app's own store
  await createNotificationStore({ store: h.stores['build-studio'], types: () => h.manifests['build-studio'] }).set('build-failed', false);
  r = await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', kind: 'alert' });
  assert.equal(r.shown, false); assert.equal(r.why, 'off');
  assert.equal(h.shown(), 0, 'no channel was touched');
  assert.deepEqual(h.engine.open(), []); assert.equal(h.engine.count().count, 0);
  // the other app is not touched by this app's switch
  assert.equal((await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' })).shown, true);
});

await test('switching a type back on in the app store shows it again, with no change to the engine', async () => {
  const h = host();
  const store = createNotificationStore({ store: h.stores['build-studio'], types: () => h.manifests['build-studio'] });
  await store.set('build-done', true);
  assert.equal((await h.engine.send({ app: 'build-studio', type: 'build-done', title: 'Build finished' })).shown, true);
  await store.reset();
  assert.equal((await h.engine.send({ app: 'build-studio', type: 'build-done', title: 'Build finished' })).why, 'off');
});

await test('a type added to an app manifest shows up in its settings and can be sent with no other change', async () => {
  const h = host();
  assert.equal((await h.engine.send({ app: 'notes', type: 'note-deleted', title: 'Note deleted' })).why, 'not_available');
  h.manifests.notes.notifications.push({ id: 'note-deleted', label: 'Note deleted', hint: 'When a note is removed' });
  // what the default settings interface draws its Notifications section from
  const types = notificationTypesOf(h.manifests.notes);
  assert.deepEqual(types.map((t) => t.id), ['note-shared', 'note-deleted']);
  assert.deepEqual(notificationValues(types, await h.stores.notes.value(NOTIFICATIONS_DOC, null)), { 'note-shared': true, 'note-deleted': true });
  const r = await h.engine.send({ app: 'notes', type: 'note-deleted', title: 'Note deleted' });
  assert.equal(r.shown, true); assert.equal(r.notice.typeLabel, 'Note deleted');
  assert.equal(h.stores.notes.docs.size, 0, 'sending saves nothing');
});

await test('two apps send at once and both show', async () => {
  let turn = 0;
  // every channel answers late and out of order
  const h = host({ slow: () => new Promise((res) => setTimeout(res, (turn++ % 3) * 3)) });
  const [a, b] = await Promise.all([
    h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', body: 'Plan p-123', kind: 'alert' }),
    h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared', kind: 'fix' }),
  ]);
  assert.equal(a.shown, true); assert.equal(b.shown, true); assert.notEqual(a.notice.id, b.notice.id);
  for (const c of ['banner', 'flag', 'push', 'sound']) assert.deepEqual(h.got[c].map((x) => x.app).sort(), ['build-studio', 'notes'], c);
  assert.deepEqual(h.got.vibrate.map((x) => x.app), ['build-studio'], 'only the alert vibrates');
  assert.deepEqual(h.engine.count(), { count: 2, byApp: { 'build-studio': 1, notes: 1 } });
  assert.equal(h.got.badge.at(-1).count, 2);
  assert.deepEqual(h.engine.open('notes').map((x) => x.title), ['Note shared']);
});

await test('an app the host does not know, a type it does not list, an app with no types, no title: nothing shows and it says why', async () => {
  const h = host();
  assert.equal((await h.engine.send({ app: 'nobody', type: 'x', title: 'Hi' })).why, 'not_available');
  assert.equal((await h.engine.send({ app: 'build-studio', type: 'nope', title: 'Hi' })).why, 'not_available');
  const plain = await h.engine.send({ app: 'plain', type: 'anything', title: 'Hi' });
  assert.equal(plain.why, 'not_available'); assert.equal(plain.text, 'Plain has no notification of this type.');
  assert.equal((await h.engine.send({ app: 'build-studio', type: 'build-failed', title: '   ' })).why, 'invalid');
  for (const bad of [undefined, null, 'x', [], {}]) assert.equal((await h.engine.send(bad)).shown, false);
  assert.equal(h.shown(), 0);
});

await test('when axHub cannot be asked nothing is shown, and it works again when axHub is back', async () => {
  const h = host();
  h.stores.notes.away = true;
  const r = await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  assert.equal(r.why, 'store_away'); assert.match(r.text, /Could not check Notes settings on axHub/); assert.equal(h.shown(), 0);
  h.stores.notes.away = false;
  assert.equal((await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' })).shown, true);
});

await test('one broken channel never stops the others; all broken or none at all says so', async () => {
  let h = host({ broken: ['flag'] });
  let r = await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared', kind: 'fix' });
  assert.equal(r.shown, true);
  assert.deepEqual(r.channels, { banner: 'shown', flag: 'failed', push: 'shown', sound: 'shown', badge: 'shown' });
  h = host({ broken: ['banner', 'flag', 'push'] });
  r = await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  assert.equal(r.why, 'failed'); assert.deepEqual(h.engine.open(), []);
  h = host({ without: NOTIFY_CHANNELS });
  r = await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  assert.equal(r.why, 'no_channel');
  // a console with no phone: the banner alone is enough
  h = host({ without: ['flag', 'push', 'sound', 'vibrate'] });
  assert.equal((await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared', kind: 'alert' })).shown, true);
});

await test('quiet hours hold everything but the banner and its count; an alert goes through', async () => {
  const h = host();
  h.state.quiet = true;
  let r = await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared', kind: 'fix' });
  assert.deepEqual(r.channels, { banner: 'shown', flag: 'held', push: 'held', sound: 'held', badge: 'shown' });
  assert.equal(h.got.flag.length + h.got.push.length + h.got.sound.length, 0);
  r = await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', kind: 'alert' });
  assert.deepEqual(r.channels, { banner: 'shown', flag: 'shown', push: 'shown', sound: 'shown', vibrate: 'shown', badge: 'shown' });
});

await test('very long words are cut to fit, never refused; the title stays on one line; only https links are kept', async () => {
  const h = host();
  const r = await h.engine.send({ app: 'notes', type: 'note-shared', title: `Line one\n${'x'.repeat(400)}`, body: 'y'.repeat(2000), url: 'javascript:alert(1)', ref: 'z'.repeat(500) });
  assert.equal(r.shown, true);
  assert.equal(r.notice.title.length, NOTIFY_LIMITS.title); assert.ok(r.notice.title.endsWith('…')); assert.ok(!r.notice.title.includes('\n'));
  assert.equal(r.notice.body.length, NOTIFY_LIMITS.body); assert.equal(r.notice.ref.length, NOTIFY_LIMITS.ref);
  assert.equal(r.notice.url, '');
  const ok = await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared', url: 'https://devconsole.amberxai.com/notes/1' });
  assert.equal(ok.notice.url, 'https://devconsole.amberxai.com/notes/1');
});

await test('a second notice about the same thing takes the place of the first; dismiss and clear bring the count down', async () => {
  const h = host();
  const a = await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', body: 'Step 2', key: 'p-123' });
  const b = await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', body: 'Step 5', key: 'p-123' });
  assert.equal(a.notice.id, 'build-studio.build-failed.p-123'); assert.equal(b.notice.id, a.notice.id);
  assert.deepEqual(h.engine.open().map((x) => x.body), ['Step 5']);
  await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', key: 'p-124' });
  await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  assert.equal(h.engine.count().count, 3);
  assert.deepEqual(h.engine.open().map((x) => x.app), ['notes', 'build-studio', 'build-studio'], 'newest first');
  const events = [];
  const stop = h.engine.subscribe((e) => events.push(e));
  assert.equal(await h.engine.dismiss(a.notice.id), true);
  assert.equal(await h.engine.dismiss(a.notice.id), false, 'already gone');
  assert.equal(h.got.badge.at(-1).count, 2);
  assert.equal(await h.engine.clear('build-studio'), 1, 'an app that leaves takes its notices with it');
  assert.deepEqual(h.engine.count(), { count: 1, byApp: { notes: 1 } });
  assert.equal(await h.engine.clear(), 1); assert.equal(h.got.badge.at(-1).count, 0);
  assert.deepEqual(events.map((e) => e.event), ['dismissed', 'cleared', 'cleared']);
  stop();
  await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  assert.equal(events.length, 3, 'unsubscribed');
});

await test(`the screen never holds more than ${NOTIFY_OPEN_MAX}; the oldest goes`, async () => {
  const h = host({ without: ['flag', 'push', 'sound', 'vibrate'] });
  for (let i = 0; i < NOTIFY_OPEN_MAX + 5; i++) await h.engine.send({ app: 'notes', type: 'note-shared', title: `Note ${i}` });
  assert.equal(h.engine.count().count, NOTIFY_OPEN_MAX);
  assert.equal(h.engine.open().at(-1).title, 'Note 5'); assert.equal(h.engine.open()[0].title, `Note ${NOTIFY_OPEN_MAX + 4}`);
});

await test('the looks are mapped assets: the banner, the flag and the badge are in the maps, with parts and tokens a skin can change', async () => {
  const h = host();
  assert.deepEqual(h.engine.problems(), []);
  assert.deepEqual(h.maps.check(), []);
  assert.deepEqual(NOTIFY_LOOK_REFS, { badge: 'badge:notify.badge', banner: 'banner:notify.banner', flag: 'popup:notify.flag' });
  const refs = NOTIFY_LOOK_ASSETS.flatMap((a) => [`${a.map}:${a.id}`, ...a.parts.map((p) => `${a.map}:${a.id}#${p.id}`)]);
  assert.deepEqual(skinRefErrors(h.maps, refs), [], 'a skin may name every one');
  const seen = skinRead(h.maps, { maps: ['banner', 'popup', 'badge'], tokens: false }).read;
  assert.ok(seen.banner.some((e) => e.ref === 'banner:notify.banner' && e.holds.includes('badge:notify.badge') && e.tokens.length > 0));
  assert.ok(seen.popup.some((e) => e.ref === 'popup:notify.flag' && e.tokens.length > 0));
  for (const ch of ['banner', 'flag', 'badge']) {
    const look = h.engine.looks()[ch];
    assert.equal(look.mapped, true, ch); assert.ok(look.tokens.length > 0, `${ch} has tokens`);
    assert.ok(look.tokens.every((t) => t.startsWith('--fx-')));
  }
  assert.ok(h.engine.looks().banner.parts.find((p) => p.id === 'title').tokens.length > 0);
  assert.equal(notifyLook(h.maps, 'sound'), null, 'sound has nothing to draw');
});

await test('every notice a channel gets carries the look of that channel, so the port draws from the map, not from code', async () => {
  const h = host();
  await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  assert.equal(h.got.banner[0].look.ref, 'banner:notify.banner'); assert.equal(h.got.banner[0].channel, 'banner');
  assert.equal(h.got.flag[0].look.ref, 'popup:notify.flag');
  assert.deepEqual(h.got.flag[0].look.parts.map((p) => p.id), ['app', 'title', 'body', 'open', 'dismiss']);
  assert.equal(h.got.badge[0].look.ref, 'badge:notify.badge');
  assert.equal(h.got.push[0].look, null);
  assert.ok(Object.isFrozen(h.got.banner[0]) && Object.isFrozen(h.got.banner[0].look), 'a channel cannot change a notice');
});

await test('a look that is in no map is named as a problem, and the notice still goes out', async () => {
  const h = host({ looks: false });
  assert.equal(notifyLookProblems(h.maps).length, 3);
  assert.match(h.engine.problems()[0], /badge:notify\.badge: the notification badge is not in the badge map/);
  assert.equal(notifyLookProblems(null).length, 3);
  const r = await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  assert.equal(r.shown, true); assert.equal(h.got.banner[0].look.mapped, false); assert.equal(h.got.banner[0].look.ref, 'banner:notify.banner');
});

await test('the flag is the notice Phone Connect already takes: its kinds, its required fields, its limits', async () => {
  const cmd = PHONE_COMMANDS.notify;
  assert.deepEqual([...NOTIFY_KINDS], cmd.arguments.kind.enum);
  assert.equal(NOTIFY_LIMITS.title, PHONE_LIMITS.title); assert.equal(NOTIFY_LIMITS.body, PHONE_LIMITS.body); assert.equal(NOTIFY_LIMITS.url, PHONE_LIMITS.url);
  const h = host();
  const r = await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Build failed', body: 'Plan p-123', kind: 'alert', key: 'p-123', url: 'https://devconsole.amberxai.com/build' });
  const args = phoneNotifyArgs(h.got.flag[0]);
  for (const k of cmd.required) assert.ok(args[k], k);
  for (const k of Object.keys(args)) assert.ok(k in cmd.arguments, `${k} is a Phone Connect notify argument`);
  assert.ok(args.notifyId.length <= PHONE_LIMITS.tool); assert.equal(args.notifyId, r.notice.id);
  assert.ok(cmd.arguments.priority.enum.includes(args.priority)); assert.equal(args.priority, 'high');
  assert.equal(phoneNotifyArgs((await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Hi' })).notice).priority, 'normal');
});

await test('every action is a command a shell can register, and each works by its spoken phrase', async () => {
  const h = host();
  const cmds = h.engine.commands();
  assert.deepEqual(cmds.map((c) => c.id), ['notify.list', 'notify.dismiss', 'notify.clear']);
  for (const c of cmds) { assert.ok(c.label && c.phrases.length > 0 && typeof c.run === 'function', c.id); }
  const said = (phrase) => cmds.find((c) => c.phrases.includes(phrase));
  await h.engine.send({ app: 'notes', type: 'note-shared', title: 'First' });
  await h.engine.send({ app: 'build-studio', type: 'build-failed', title: 'Second' });
  assert.deepEqual((await said('show notifications').run()).notices.map((x) => x.title), ['Second', 'First']);
  assert.deepEqual(await said('dismiss the last notification').run(), { dismissed: true, count: 1, byApp: { notes: 1 } });
  assert.deepEqual(await said('clear all notifications').run(), { cleared: 1, count: 0, byApp: {} });
  assert.deepEqual(await said('dismiss notification').run(), { dismissed: false, count: 0, byApp: {} }, 'nothing left: says so, breaks nothing');
});

await test('the tables agree: every kind names real channels, every reason has plain words', () => {
  for (const k of NOTIFY_KINDS) for (const c of NOTIFY_KIND_CHANNELS[k]) assert.ok(NOTIFY_CHANNELS.includes(c), `${k}: ${c}`);
  for (const w of NOTIFY_WHY) assert.ok(NOTIFY_WHY_TEXT[w], w);
  assert.deepEqual(Object.keys(NOTIFY_WHY_TEXT), [...NOTIFY_WHY]);
});

await test('the engine keeps nothing: no store write on send, dismiss or clear', async () => {
  const h = host();
  for (const s of Object.values(h.stores)) { s.set = async () => { throw new Error('the engine must not write'); }; s.delete = s.set; }
  await h.engine.send({ app: 'notes', type: 'note-shared', title: 'Note shared' });
  await h.engine.dismiss(h.engine.open()[0].id); await h.engine.clear();
  const src = readFileSync(join(fw, 'core', 'engines', 'notify-engine.mjs'), 'utf8');
  for (const bad of ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie', 'node:fs', 'writeFile']) assert.ok(!src.includes(bad), `${bad} in the engine`);
});

console.log(`\nnotify-engine: ${n} tests passed`);
