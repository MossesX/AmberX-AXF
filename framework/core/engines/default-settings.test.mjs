/**
 * default-settings@1 + notification-store@1 test: the default settings interface every app gets, and the
 * notification store its Notifications section is made from.
 *
 *   node framework/core/engines/default-settings.test.mjs
 *
 * Fails when the default interface is anything but Appearance (skin, light or dark), Notifications, About, Reset,
 * or the layout the desktop shows still holds Skin or Light or dark;
 * when a layout from an asset can lose a setting; when a notification type list is not checked; or when the
 * notification store keeps anything but what differs from a default, or keeps it anywhere but the store handed in.
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_LOOK_SETTINGS, DEFAULT_SETTINGS_LAYOUT, DEFAULT_SETTING_KEYS, NOTIFICATION_SETTINGS, aboutOf, defaultSettingKind, defaultSettingsLayoutOf, defaultSettingsPartId,
  defaultSettingsParts, desktopSettingsLayoutOf, fillSettingsText, notificationSettingKey,
} from './default-settings.mjs';
import {
  NOTIFICATIONS_DOC, createNotificationStore, notificationAllowed, notificationRows, notificationTypeProblems, notificationTypesOf, notificationValues,
} from './notification-store.mjs';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok ${n} ${name}`); };

await test('the default interface is four sections: Appearance holds exactly the skin and light or dark', () => {
  assert.deepEqual(DEFAULT_SETTINGS_LAYOUT.sections.map((s) => s.id), ['appearance', 'notifications', 'about', 'reset']);
  assert.deepEqual([...DEFAULT_SETTINGS_LAYOUT.sections[0].settings], [DEFAULT_SETTING_KEYS.skin, DEFAULT_SETTING_KEYS.mode]);
  assert.deepEqual([...DEFAULT_SETTINGS_LAYOUT.sections[1].settings], [NOTIFICATION_SETTINGS]);
  assert.equal(defaultSettingKind(DEFAULT_SETTING_KEYS.skin), 'select');
  assert.equal(defaultSettingKind(DEFAULT_SETTING_KEYS.mode), 'segmented');
  assert.equal(defaultSettingKind(notificationSettingKey('due')), 'switch');
  assert.equal(defaultSettingKind('nope'), '');
});

await test('every section and setting is a part with a control, each id once', () => {
  const parts = defaultSettingsParts();
  const ids = parts.map((p) => p[0]);
  assert.equal(new Set(ids).size, ids.length);
  for (const want of ['appearance.skin', 'appearance.mode', 'notifications.type', 'notifications.empty', 'about.name', 'about.version', 'about.build', 'reset', 'reset.button']) assert.ok(ids.includes(want), want);
  assert.equal(parts.find((p) => p[0] === 'appearance.skin')[2], 'select');
  assert.equal(defaultSettingsPartId('notifications', notificationSettingKey('due')), 'notifications.due');
  assert.ok(parts.every((p) => p[1] && p[2]));
});

await test('a layout from an asset can move and rename, never lose: a left-out setting goes back to its own section', () => {
  const moved = defaultSettingsLayoutOf({ meta: { layout: { title: 'Options', sections: [{ id: 'about', label: 'This app', settings: ['about.name', 'appearance.mode', 'nope'] }], text: { reset: { label: 'Start over', bogus: 'x' } } } } });
  assert.equal(moved.title, 'Options');
  assert.deepEqual(moved.sections.map((s) => [s.id, s.label, s.settings]), [
    ['about', 'This app', ['about.name', 'appearance.mode', 'about.version', 'about.build']],
    ['appearance', 'Appearance', ['appearance.skin']],
    ['notifications', 'Notifications', [NOTIFICATION_SETTINGS]],
    ['reset', 'Reset', ['reset']],
  ]);
  assert.equal(moved.text.reset.label, 'Start over');
  assert.equal(moved.text.reset.bogus, undefined);
  assert.equal(moved.text.reset.confirm, DEFAULT_SETTINGS_LAYOUT.text.reset.confirm);
  for (const broken of [null, {}, { sections: [] }, { sections: [{ id: 'Bad Id', label: 'x' }] }, { sections: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }]) assert.equal(defaultSettingsLayoutOf(broken), DEFAULT_SETTINGS_LAYOUT);
});

await test('on the desktop the layout has no Appearance: the look settings are gone wherever they were put, the rest stays', () => {
  assert.deepEqual([...DEFAULT_LOOK_SETTINGS], [DEFAULT_SETTING_KEYS.skin, DEFAULT_SETTING_KEYS.mode]);
  const desk = desktopSettingsLayoutOf();
  assert.deepEqual(desk.sections.map((s) => [s.id, s.settings]), [['notifications', [NOTIFICATION_SETTINGS]], ['about', ['about.name', 'about.version', 'about.build']], ['reset', ['reset']]]);
  // the default itself is untouched: an app opened on its own keeps all four
  assert.deepEqual(DEFAULT_SETTINGS_LAYOUT.sections.map((s) => s.id), ['appearance', 'notifications', 'about', 'reset']);
  // a layout a skin rearranged: Light or dark moved into About, Skin left in a renamed section of its own
  const moved = desktopSettingsLayoutOf(defaultSettingsLayoutOf({ sections: [{ id: 'about', label: 'This app', settings: ['about.name', 'appearance.mode'] }, { id: 'look', label: 'Look', settings: ['appearance.skin'] }] }));
  assert.deepEqual(moved.sections.map((s) => [s.id, s.settings]), [['about', ['about.name', 'about.version', 'about.build']], ['notifications', [NOTIFICATION_SETTINGS]], ['reset', ['reset']]]);
  for (const l of [desk, moved]) assert.ok(!l.sections.some((s) => s.settings.some((k) => DEFAULT_LOOK_SETTINGS.includes(k))));
  // Reset asks only about what it puts back there
  assert.match(desk.text.reset.confirm, /notifications and its own settings/);
  assert.doesNotMatch(desk.text.reset.confirm, /level/);
  assert.doesNotMatch(desk.text.reset.confirm, /skin|light or dark/i);
  assert.match(DEFAULT_SETTINGS_LAYOUT.text.reset.confirm, /skin, light or dark/);
});

await test('words fill in names; About never makes a number up', () => {
  assert.equal(fillSettingsText('{app} sends no {what}', { app: 'Notes' }), 'Notes sends no {what}');
  assert.deepEqual(aboutOf({ name: 'Notes', version: '2.4.1', build: '318' }, 'abc'), { name: 'Notes', version: '2.4.1', build: '318' });
  assert.deepEqual(aboutOf({ label: 'To Do' }, '0123456789abcdef0123456789abcdef01234567'), { name: 'To Do', version: '', build: '0123456' });
  assert.deepEqual(aboutOf(null), { name: '', version: '', build: '' });
  assert.equal(aboutOf({ name: 'X', version: '<b>' }).version, '');
});

const TYPES = [{ id: 'due', label: 'Due today', hint: 'A task is due.' }, { id: 'shared', label: 'Shared with me', default: false }];

await test('a manifest\'s notification list is checked', () => {
  assert.deepEqual(notificationTypeProblems(undefined), []);
  assert.deepEqual(notificationTypeProblems(TYPES), []);
  assert.equal(notificationTypeProblems('x').length, 1);
  const bad = notificationTypeProblems([{ id: 'Due', label: 'x' }, { id: 'a', label: '' }, { id: 'b', label: 'B', extra: 1 }, { id: 'b', label: 'B', default: 'yes' }, 7]);
  assert.equal(bad.length, 6);
  assert.deepEqual(notificationTypesOf({ notifications: [...TYPES, { id: 'due', label: 'Twice' }, { id: 'Bad', label: 'x' }, null] }), [
    { id: 'due', label: 'Due today', hint: 'A task is due.', default: true }, { id: 'shared', label: 'Shared with me', hint: '', default: false },
  ]);
  assert.deepEqual(notificationTypesOf({}), []);
});

await test('on or off is the saved pick, else the default; only what differs is kept', () => {
  const types = notificationTypesOf(TYPES);
  assert.deepEqual(notificationValues(types, null), { due: true, shared: false });
  assert.deepEqual(notificationValues(types, { due: false, shared: 'yes', gone: true }), { due: false, shared: false });
  assert.deepEqual(notificationRows(types, { due: true, shared: true, gone: false }), { shared: true });
  assert.equal(notificationAllowed(types, { due: false }, 'due'), false);
  assert.equal(notificationAllowed(types, null, 'due'), true);
  assert.equal(notificationAllowed(types, null, 'nope'), false);
});

await test('an app\'s notification store keeps its picks only in the store handed in, and nothing at its defaults', async () => {
  const kept = new Map();
  const calls = [];
  const backend = {
    value: async (rel, fallback = null) => { calls.push(['value', rel]); return kept.has(rel) ? kept.get(rel) : fallback; },
    set: async (rel, data) => { calls.push(['set', rel]); kept.set(rel, JSON.parse(JSON.stringify(data))); },
    delete: async (rel) => { calls.push(['delete', rel]); kept.delete(rel); },
  };
  let list = TYPES;
  const store = createNotificationStore({ store: backend, types: () => ({ notifications: list }) });
  assert.deepEqual(await store.values(), { due: true, shared: false });
  assert.equal(await store.saved(), false);
  assert.deepEqual(await store.set('due', false), { due: false, shared: false });
  assert.deepEqual(kept.get(NOTIFICATIONS_DOC), { due: false });
  assert.equal(await store.allowed('due'), false);
  await assert.rejects(() => store.set('nope', true), /not a notification this app has/);
  // the app adds a type later: it is there at its default, and the pick stays
  list = [...TYPES, { id: 'digest', label: 'Weekly digest' }];
  assert.deepEqual(await store.values(), { due: false, shared: false, digest: true });
  // the app drops a type: its pick goes with the next save
  list = [TYPES[1]];
  await store.set('shared', true);
  assert.deepEqual(kept.get(NOTIFICATIONS_DOC), { shared: true });
  assert.deepEqual(await store.reset(), { shared: false });
  assert.equal(kept.size, 0);
  assert.equal(await store.saved(), false);
  assert.ok(calls.every(([, rel]) => rel === NOTIFICATIONS_DOC));
});

console.log(`✓ default-settings@1 + notification-store@1: ${n} tests`);
