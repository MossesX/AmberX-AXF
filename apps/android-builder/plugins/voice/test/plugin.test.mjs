// register(host) against a small stand-in for the builder's plugin host
// (core/plugin-host): actions, menus, panes, services, events, settings.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from '../index.mjs';
import { createWebSpeechAdapter, pickAdapter } from '../speech.mjs';
import { actions as fixtureActions } from './fixtures.mjs';

function fakeHost({ settings = {} } = {}) {
  const actions = new Map();
  const subs = new Set();
  const menus = { nav: [], app: [], context: [] };
  const panes = new Map();
  const services = new Map();
  const events = [];
  const ran = [];
  const host = {
    actions: {
      add(id, def) {
        actions.set(id, { id, ...def });
        for (const fn of subs) fn({ type: 'add' });
        return () => actions.delete(id);
      },
      describe: () => [...actions.values()].map(({ run, enabled, ...rest }) => rest),
      isEnabled: (id) => actions.has(id) && actions.get(id).enabled !== false,
      subscribe: (fn) => (subs.add(fn), () => subs.delete(fn)),
      async run(id, params, ctx) {
        ran.push({ id, params, source: ctx?.source });
        const a = actions.get(id);
        return a.run ? a.run(params, ctx) : undefined;
      },
    },
    menus: { add: (menu, item) => menus[menu].push(item), raw: (menu) => menus[menu] },
    panes: { add: (id, def) => panes.set(id, def) },
    services: { provide: (n, impl) => services.set(n, impl), has: (n) => services.has(n), get: (n) => services.get(n) },
    events: { emit: (name, payload) => events.push([name, payload]), on: () => () => {} },
    settings: { get: (k) => settings[k] },
    log: { warn() {} },
  };
  for (const a of fixtureActions()) host.actions.add(a.id, { ...a, run: () => undefined });
  return { host, ran, menus, panes, services, events };
}

test('plugin.json declares what register() contributes', () => {
  const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
  const { host, menus, panes, services } = fakeHost();
  register(host);
  assert.equal(manifest.id, 'voice');
  for (const id of manifest.contributes.actions) assert.ok(host.actions.describe().some((a) => a.id === id), id);
  assert.deepEqual(menus.app.map((m) => m.id), manifest.contributes.menus.app);
  assert.deepEqual([...panes.keys()], manifest.contributes.panes);
  assert.deepEqual([...services.keys()], manifest.contributes.services);
});

test('the mic is offered on the shared toolbar', () => {
  const { host, menus } = fakeHost();
  register(host);
  const item = menus.app.find((m) => m.action === 'voice.listen');
  assert.ok(item.toolbar);
  assert.equal(item.checked(), false);
  assert.equal(host.actions.describe().find((a) => a.id === 'voice.listen').icon, 'mic');
});

test('voice.say drives any action with slot filling and confirmation (API, CLI, MCP path)', async () => {
  const { host, ran } = fakeHost();
  register(host);
  const say = (text) => host.actions.run('voice.say', { text }, { source: 'api' });
  const r1 = await say('add');
  assert.equal(r1.kind, 'ask');
  assert.equal(r1.pending.param.name, 'feature');
  const r2 = await say('GPS tracker');
  assert.equal(r2.kind, 'ran');
  assert.deepEqual(ran.at(-1), { id: 'features.add', params: { feature: 'gps-tracker' }, source: 'voice' });
  const r3 = await say('delete this project');
  assert.equal(r3.kind, 'confirm');
  assert.equal(ran.some((x) => x.id === 'project.delete'), false);
  await say('yes');
  assert.equal(ran.at(-1).id, 'project.delete');
});

test('menu danger flags and settings decide what needs a yes', async () => {
  const { host, ran, menus } = fakeHost({ settings: { alwaysConfirm: 'roll.all', neverConfirm: 'project.delete' } });
  register(host);
  menus.context.push({ action: 'wizard.next', danger: true });
  assert.equal((await host.actions.run('voice.say', { text: 'surprise me' })).kind, 'confirm');
  assert.equal((await host.actions.run('voice.say', { text: 'no' })).kind, 'cancelled');
  assert.equal((await host.actions.run('voice.say', { text: 'next' })).kind, 'confirm');
  assert.equal((await host.actions.run('voice.say', { text: 'cancel' })).kind, 'cancelled');
  assert.equal((await host.actions.run('voice.say', { text: 'delete this project' })).kind, 'ran');
  assert.equal(ran.at(-1).id, 'project.delete');
});

test('voice.say is never matched by voice itself; voice.help lists the registry', async () => {
  const { host } = fakeHost();
  register(host);
  const help = await host.actions.run('voice.help', {}, { source: 'api' });
  const ids = help.groups.flatMap((g) => g.items.map((i) => i.id));
  assert.ok(ids.includes('features.add'));
  assert.ok(ids.includes('voice.help'));
  assert.ok(!ids.includes('voice.say'));
  assert.equal(help.count, ids.length);
});

test('a newly registered action is understood straight away', async () => {
  const { host, ran } = fakeHost();
  register(host);
  host.actions.add('apk.build', { title: 'Build APK', voice: ['build the apk'], run: () => ({ say: 'Building.' }) });
  const r = await host.actions.run('voice.say', { text: 'build the APK' });
  assert.equal(r.say, 'Building.');
  assert.equal(ran.at(-1).id, 'apk.build');
});

test('without speech recognition the mic reports it and typing still works', async () => {
  const { host, services } = fakeHost();
  register(host);
  const voice = services.get('voice');
  assert.equal(voice.listen(), false);
  assert.equal(voice.state().available, false);
  assert.match(voice.state().transcript.at(-1).text, /not available/);
  assert.equal((await voice.handle('next')).kind, 'ran');
});

test('a provided speech-input service is used and feeds the session', async () => {
  const { host, services, ran } = fakeHost();
  let handlers = null;
  services.set('speech-input', { name: 'test-engine', available: true, start: (h) => ((handlers = h), true), stop: () => handlers.end('stopped') });
  register(host);
  const voice = services.get('voice');
  assert.equal(voice.listen(), true);
  assert.equal(voice.listening(), true);
  assert.equal(voice.state().engine, 'test-engine');
  handlers.partial('roll the');
  assert.equal(voice.state().partial, 'roll the');
  handlers.final('roll the colors');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(ran.at(-1), { id: 'roll.part', params: { part: 'colours' }, source: 'voice' });
  await host.actions.run('voice.say', { text: 'stop listening' });
  assert.equal(voice.listening(), false);
});

test('the Web Speech adapter wraps SpeechRecognition', () => {
  const made = [];
  class FakeRec {
    constructor() { made.push(this); }
    start() { this.started = true; }
    stop() { this.onerror({ error: 'aborted' }); this.onend(); }
  }
  const scope = { webkitSpeechRecognition: FakeRec, navigator: { language: 'en-GB' } };
  const a = createWebSpeechAdapter({ scope, continuous: true });
  assert.equal(a.available, true);
  const got = [];
  a.start({ partial: (t) => got.push(['p', t]), final: (t) => got.push(['f', t]), end: (w) => got.push(['end', w]), error: (m) => got.push(['err', m]) });
  const rec = made[0];
  assert.deepEqual([rec.lang, rec.continuous, rec.interimResults, a.listening], ['en-GB', true, true, true]);
  const res = (text, isFinal) => Object.assign([{ transcript: text }], { isFinal });
  rec.onresult({ resultIndex: 0, results: [res('add gps', false)] });
  rec.onresult({ resultIndex: 0, results: [res(' add GPS tracker ', true)] });
  rec.onerror({ error: 'not-allowed' });
  a.stop();
  assert.deepEqual(got, [['p', 'add gps'], ['f', 'add GPS tracker'], ['err', 'Microphone access is blocked. Allow it in the browser, or type the command.'], ['end', 'stopped']]);
  assert.equal(a.listening, false);
  const none = createWebSpeechAdapter({ scope: {} });
  const msgs = [];
  assert.equal(none.start({ error: (m) => msgs.push(m), end: (w) => msgs.push(w) }), false);
  assert.equal(msgs[1], 'unavailable');
  assert.equal(pickAdapter({ scope: {} }).name, 'none');
});
