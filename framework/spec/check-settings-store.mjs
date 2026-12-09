#!/usr/bin/env node
/**
 * settings-store@1 checks (framework/core/settings-store.mjs, spec framework/spec/SETTINGS-STORE.md).
 *
 *   node framework/spec/check-settings-store.mjs            check
 *   node framework/spec/check-settings-store.mjs --write    regenerate framework/spec/fixtures/settings-store.json
 *
 * What it holds the engine to:
 *  - the pure parts answer the fixture (definitions, keys, values, actors, write verdicts, the migration plan);
 *  - the replay (register → set → refuse → reset → migrate → unregister) gives the same answers on two data-store@1
 *    clients: the real client over its memory backend, and a small stand-in written here from the data-store contract
 *    (get / put with `ifMatch` or `create` / update / delete / list). Two implementations, one answer: the engine
 *    leans on nothing but the contract;
 *  - last save wins per key, also when another save lands between the read and the write;
 *  - an owner-only key is refused from a session however the session describes itself.
 *
 * The `settings-store` namespace joins the data-store registry in the wiring step. Until then the real client is
 * replayed under `settings/settings-store` (the engine's `root` option) and the stand-in under `settings-store`;
 * once data-store.mjs lists the namespace the real client is replayed there too, with no change here.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as D from '../core/data-store.mjs';
import * as S from '../core/settings-store.mjs';

const WRITE = process.argv.includes('--write');
const FIX = fileURLToPath(new URL('./fixtures/settings-store.json', import.meta.url));
const clone = (x) => JSON.parse(JSON.stringify(x));
let n = 0;
const ok = (cond, what) => { n += 1; assert.ok(cond, what); };
const eq = (a, b, what) => { n += 1; assert.deepEqual(a, b, what); };
const codeOf = async (fn) => { try { await fn(); return ''; } catch (e) { if (e instanceof S.SettingsStoreError) return e.code; throw e; } };
const codeOfSync = (fn) => { try { fn(); return ''; } catch (e) { if (e instanceof S.SettingsStoreError) return e.code; throw e; } };

// ─── Actors ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const OWNER = { kind: 'owner', name: 'brett', via: 'console' };
const SERVICE = { kind: 'service', name: 'svc:console' };
const SESSION = { kind: 'session', name: 'claude-build-s26', via: 'mcp' };

// ─── A data-store@1 client written from the contract, independent of data-store.mjs's engine ─────────────────────────
function contractStore() {
  const recs = new Map(); // key → { rev, etag, data }
  const err = (code, msg) => Object.assign(new Error(msg || code), { code });
  const split = (key) => { const i = key.indexOf('/'); if (i < 1 || i === key.length - 1) throw err('invalid_key'); return { ns: key.slice(0, i), path: key.slice(i + 1) }; };
  const api = {
    async get(key) { split(key); const r = recs.get(key); return r ? { ...split(key), kind: 'record', rev: r.rev, etag: r.etag, data: clone(r.data) } : null; },
    async put(key, data, o = {}) {
      const { ns, path } = split(key);
      const cur = recs.get(key);
      if (!o.ifMatch && !o.create) throw err('precondition_required');
      if (o.create && cur) throw err('exists');
      if (o.ifMatch && (!cur || (o.ifMatch !== cur.etag && String(o.ifMatch) !== String(cur.rev)))) throw err('conflict');
      const rev = (api.revs.get(key) || 0) + 1;
      api.revs.set(key, rev);
      recs.set(key, { rev, etag: D.etagOf(rev, data), data: clone(data) });
      return { ns, path, kind: 'record', rev, etag: recs.get(key).etag };
    },
    async update(key, fn, o = {}) {
      for (let i = 0; ; i += 1) {
        const cur = await api.get(key);
        if (!cur && !o.create) throw err('not_found');
        const next = await fn(cur ? cur.data : undefined, cur);
        if (next === undefined) return cur;
        try { return await api.put(key, next, cur ? { ifMatch: cur.etag } : { create: true }); }
        catch (e) { if ((e.code === 'conflict' || e.code === 'exists') && i < 4) continue; throw e; }
      }
    },
    async delete(key, o = {}) { split(key); if (!o.ifMatch && !o.force) throw err('precondition_required'); if (!recs.has(key)) throw err('not_found'); api.revs.set(key, (api.revs.get(key) || 0) + 1); recs.delete(key); return {}; },
    async list(ns, o = {}) {
      const prefix = o.prefix || '';
      const items = [...recs.keys()].map(split).filter((k) => k.ns === ns && k.path.startsWith(prefix)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return { $axf: 'data-list@1', ns, prefix, items, next: '', total: items.length };
    },
    revs: new Map(),
    keys: () => [...recs.keys()].sort(),
  };
  return api;
}
const realStore = () => D.createDataStore({ backend: D.memoryBackend({ by: 'svc:console' }), sleep: async () => {} });
const REGISTERED = !!D.NAMESPACES[S.NAMESPACE];
const REAL_ROOT = REGISTERED ? S.NAMESPACE : `settings/${S.NAMESPACE}`;
/** A clock that ticks one second per call, so every replay stamps the same times. */
const clock = () => { let t = Date.parse('2026-12-08T00:00:00Z'); return () => { t += 1000; return new Date(t).toISOString(); }; };

// ─── Inputs (the fixture carries them with the answers, so a port replays the same cases) ────────────────────────────
const WATCH = [
  { id: 'deadHolderMinutes', type: 'number', default: 5, min: 1, max: 120, integer: true, ownerOnly: false, rules: ['dead-holder'], label: 'Dead holder gives way after (minutes)', legacy: [{ file: 'settings.json', key: 'deadHolderMinutes' }, { file: 'watchdog.json', key: 'holder.minutes' }] },
  { id: 'enabled', type: 'switch', default: true, 'owner-only': true, rules: ['dead-holder', 'ghost-step'], label: 'Watchdog on', legacy: [{ file: 'settings.json', key: 'enabled' }, { file: 'watchdog.json', key: 'on' }] },
  { id: 'ghostStep.action', type: 'choice', default: 'flag', options: ['flag', 'restart', 'off'], ownerOnly: false, rules: ['ghost-step'], legacy: [{ file: 'settings.json', key: 'ghostAction' }] },
  { id: 'notify', type: 'list', default: ['banner'], options: ['banner', 'push', 'voice'], ownerOnly: false, rules: [] },
  { id: 'maxRestarts', type: 'number', default: 2, min: 0, max: 10, integer: true, ownerOnly: true, rules: ['ghost-step'], legacy: [{ file: 'settings.json', key: 'maxRestarts' }] },
];
const OTHER = [
  { id: 'enabled', plugin: 'sample-plugin', type: 'switch', default: false, ownerOnly: false, rules: [] },
  { id: 'title', type: 'text', default: 'Hello', maxLength: 20, ownerOnly: false, rules: ['dead-holder'] },
  { id: 'layout', type: 'json', default: { columns: 2 }, ownerOnly: false, rules: [] },
];
const BAD_DEFS = [
  { why: 'no rules list', plugin: 'watchdog', def: { id: 'a', type: 'switch', default: true, ownerOnly: false } },
  { why: 'no owner-only answer', plugin: 'watchdog', def: { id: 'a', type: 'switch', default: true, rules: [] } },
  { why: 'default outside the range', plugin: 'watchdog', def: { id: 'a', type: 'number', default: 0, min: 1, ownerOnly: false, rules: [] } },
  { why: 'default not an option', plugin: 'watchdog', def: { id: 'a', type: 'choice', default: 'x', options: ['y'], ownerOnly: false, rules: [] } },
  { why: 'unknown type', plugin: 'watchdog', def: { id: 'a', type: 'slider', default: 1, ownerOnly: false, rules: [] } },
  { why: 'bad id', plugin: 'watchdog', def: { id: 'a/b', type: 'switch', default: true, ownerOnly: false, rules: [] } },
  { why: 'bad rule id', plugin: 'watchdog', def: { id: 'a', type: 'switch', default: true, ownerOnly: false, rules: ['Dead Holder'] } },
  { why: 'rule listed twice', plugin: 'watchdog', def: { id: 'a', type: 'switch', default: true, ownerOnly: false, rules: ['x', 'x'] } },
  { why: 'names another plugin', plugin: 'watchdog', def: { id: 'a', plugin: 'sample-plugin', type: 'switch', default: true, ownerOnly: false, rules: [] } },
  { why: 'legacy file outside the data folder', plugin: 'watchdog', def: { id: 'a', type: 'switch', default: true, ownerOnly: false, rules: [], legacy: [{ file: '../x.json', key: 'a' }] } },
  { why: 'no default', plugin: 'watchdog', def: { id: 'a', type: 'switch', ownerOnly: false, rules: [] } },
];
const KEYS = ['watchdog.enabled', 'watchdog.ghostStep.action', 'sample-plugin.title', 'watchdog', '.enabled', 'Watchdog.enabled', 'watchdog.a/b', 'watchdog..x', ''];
const VALUES = [
  ['enabled', true], ['enabled', 'true'], ['enabled', 1],
  ['deadHolderMinutes', 30], ['deadHolderMinutes', 0], ['deadHolderMinutes', 121], ['deadHolderMinutes', 2.5], ['deadHolderMinutes', '5'],
  ['ghostStep.action', 'restart'], ['ghostStep.action', 'delete'],
  ['notify', ['push', 'voice']], ['notify', ['email']], ['notify', 'push'], ['notify', []],
];
const ACTORS = [
  OWNER, { kind: 'owner', name: 'brett', via: 'local' }, { kind: 'owner', name: 'brett', via: 'mcp' }, { kind: 'owner', name: 'brett' },
  { kind: 'owner', name: 'brett', via: 'console', nonHuman: true },
  SERVICE, { kind: 'service', name: 'svc:plugin:watchdog/boot' }, { kind: 'service', name: 'console' }, { kind: 'service', name: 'svc:console', nonHuman: true },
  SESSION, { kind: 'session' }, { kind: 'admin', name: 'x', via: 'console' }, null, 'owner',
];
const WRITES = [
  { id: 'enabled', actor: OWNER, value: false, current: true },
  { id: 'enabled', actor: SESSION, value: false, current: true },
  { id: 'enabled', actor: SERVICE, value: false, current: true },
  { id: 'enabled', actor: SESSION, value: true, current: true },
  { id: 'enabled', actor: { kind: 'owner', name: 'brett', via: 'console', nonHuman: true }, value: false, current: true },
  { id: 'enabled', actor: OWNER, value: 'off', current: true },
  { id: 'deadHolderMinutes', actor: SESSION, value: 10, current: 5 },
  { id: 'deadHolderMinutes', actor: SESSION, value: 500, current: 5 },
  { id: 'maxRestarts', actor: SESSION, value: 1, current: 2 },
];
const MIGRATIONS = [
  { name: 'the copy saved last is kept', found: [{ file: 'settings.json', key: 'deadHolderMinutes', value: 10, savedAt: '2026-11-01T00:00:00Z' }, { file: 'watchdog.json', key: 'holder.minutes', value: 15, savedAt: '2026-11-20T00:00:00Z' }], saved: [] },
  { name: 'an owner-only key comes from its own file only', found: [{ file: 'settings.json', key: 'enabled', value: true, savedAt: '2026-11-01T00:00:00Z' }, { file: 'watchdog.json', key: 'on', value: false, savedAt: '2026-11-20T00:00:00Z' }], saved: [] },
  { name: 'an owner-only key with only a copy is not moved', found: [{ file: 'watchdog.json', key: 'on', value: false, savedAt: '2026-11-20T00:00:00Z' }], saved: [] },
  { name: 'a value already in the store stays', found: [{ file: 'settings.json', key: 'deadHolderMinutes', value: 10, savedAt: '2026-11-01T00:00:00Z' }], saved: ['deadHolderMinutes'] },
  { name: 'a value the type refuses is not moved', found: [{ file: 'settings.json', key: 'ghostAction', value: 'explode', savedAt: '2026-11-01T00:00:00Z' }, { file: 'settings.json', key: 'maxRestarts', value: 3, savedAt: '2026-11-01T00:00:00Z' }], saved: [] },
  { name: 'nothing found, nothing moved', found: [], saved: [] },
];
/** The replay: one list of steps, run in order on a fresh store. `fail` = the code the step must be refused with. */
const STEPS = [
  { op: 'register', plugin: 'watchdog', defs: WATCH, actor: SESSION, fail: 'not_service' },
  { op: 'register', plugin: 'watchdog', defs: WATCH, actor: SERVICE },
  { op: 'register', plugin: 'watchdog', defs: WATCH, actor: SERVICE },
  { op: 'register', plugin: 'sample-plugin', defs: OTHER, actor: SERVICE },
  { op: 'get', key: 'watchdog.deadHolderMinutes' },
  { op: 'set', key: 'watchdog.deadHolderMinutes', value: 10, actor: SESSION },
  { op: 'set', key: 'watchdog.deadHolderMinutes', value: 20, actor: OWNER },
  { op: 'set', key: 'watchdog.deadHolderMinutes', value: 15, actor: SESSION },
  { op: 'get', key: 'watchdog.deadHolderMinutes' },
  { op: 'set', key: 'watchdog.deadHolderMinutes', value: 999, actor: OWNER, fail: 'invalid_value' },
  { op: 'set', key: 'watchdog.enabled', value: false, actor: SESSION, fail: 'owner_only' },
  { op: 'set', key: 'watchdog.enabled', value: false, actor: SERVICE, fail: 'owner_only' },
  { op: 'set', key: 'watchdog.enabled', value: false, actor: { kind: 'owner', name: 'brett', via: 'console', nonHuman: true }, fail: 'owner_only' },
  { op: 'set', key: 'watchdog.enabled', value: true, actor: SESSION },
  { op: 'set', key: 'watchdog.enabled', value: false, actor: OWNER },
  { op: 'reset', key: 'watchdog.enabled', actor: SESSION, fail: 'owner_only' },
  { op: 'get', key: 'watchdog.enabled' },
  { op: 'set', key: 'sample-plugin.enabled', value: true, actor: SESSION },
  { op: 'get', key: 'watchdog.enabled' },
  { op: 'set', key: 'watchdog.nope', value: 1, actor: OWNER, fail: 'unknown_key' },
  { op: 'set', key: 'unregistered.enabled', value: true, actor: OWNER, fail: 'unknown_key' },
  { op: 'set', key: 'not a key', value: true, actor: OWNER, fail: 'invalid_key' },
  { op: 'register', plugin: 'watchdog', defs: WATCH.map((d) => (d.id === 'enabled' ? { ...d, 'owner-only': false } : d)), actor: SERVICE, fail: 'owner_only_lowered' },
  { op: 'migrate', plugin: 'watchdog', actor: SESSION, found: [], fail: 'not_service' },
  { op: 'migrate', plugin: 'watchdog', actor: SERVICE, found: [
    { file: 'settings.json', key: 'deadHolderMinutes', value: 45, savedAt: '2026-11-01T00:00:00Z' },
    { file: 'settings.json', key: 'ghostAction', value: 'restart', savedAt: '2026-11-01T00:00:00Z' },
    { file: 'settings.json', key: 'maxRestarts', value: 4, savedAt: '2026-11-01T00:00:00Z' },
    { file: 'watchdog.json', key: 'on', value: true, savedAt: '2026-11-20T00:00:00Z' },
  ] },
  { op: 'migrate', plugin: 'watchdog', actor: SERVICE, found: [{ file: 'settings.json', key: 'ghostAction', value: 'off', savedAt: '2026-12-01T00:00:00Z' }] },
  { op: 'set', key: 'watchdog.maxRestarts', value: 9, actor: SESSION, fail: 'owner_only' },
  { op: 'all', filter: { rule: 'ghost-step' } },
  { op: 'all', filter: { rule: 'dead-holder' } },
  { op: 'reset', key: 'watchdog.deadHolderMinutes', actor: SESSION },
  { op: 'register', plugin: 'watchdog', defs: WATCH.filter((d) => d.id !== 'notify').map((d) => (d.id === 'deadHolderMinutes' ? { ...d, max: 60 } : d)), actor: SERVICE },
  { op: 'all', filter: {} },
  { op: 'unregister', plugin: 'sample-plugin', actor: SESSION, fail: 'not_service' },
  { op: 'unregister', plugin: 'sample-plugin', actor: SERVICE },
  { op: 'get', key: 'sample-plugin.enabled', fail: 'unknown_key' },
  { op: 'all', filter: {} },
];

async function replay(store, root) {
  const ss = S.createSettingsStore({ store, root, now: clock() });
  const out = [];
  for (const s of STEPS) {
    let result; let code = '';
    try {
      if (s.op === 'register') result = await ss.register(s.plugin, s.defs, { actor: s.actor });
      else if (s.op === 'unregister') result = await ss.unregister(s.plugin, { actor: s.actor });
      else if (s.op === 'get') result = await ss.get(s.key);
      else if (s.op === 'set') result = await ss.set(s.key, s.value, { actor: s.actor });
      else if (s.op === 'reset') result = await ss.reset(s.key, { actor: s.actor });
      else if (s.op === 'migrate') result = await ss.migrate(s.plugin, s.found, { actor: s.actor });
      else if (s.op === 'all') result = await ss.all(s.filter);
      else throw new Error(`unknown op ${s.op}`);
    } catch (e) { if (!(e instanceof S.SettingsStoreError)) throw e; code = e.code; }
    out.push(code ? { code } : { result: clone(result) });
  }
  return out;
}

function pure() {
  const defs = S.normRegistration('watchdog', WATCH);
  const byId = (id) => defs.find((d) => d.id === id);
  return {
    definitions: { plugin: 'watchdog', in: WATCH, out: defs },
    badDefinitions: BAD_DEFS.map((b) => ({ ...b, code: codeOfSync(() => S.normDef(b.plugin, b.def)) })),
    keys: KEYS.map((key) => { try { return { key, out: S.splitKey(key) }; } catch (e) { return { key, code: e.code }; } }),
    values: VALUES.map(([id, value]) => ({ id, value, ok: S.checkValue(byId(id), value).ok })),
    actors: ACTORS.map((a) => ({ in: a, out: S.actorOf(a) })),
    writes: WRITES.map((w) => { const r = S.checkWrite(byId(w.id), w.actor, w.value, w.current); return { ...w, out: { ok: r.ok, code: r.code, unchanged: r.unchanged } }; }),
    migrations: MIGRATIONS.map((m) => ({ ...m, out: S.planMigration(defs, m.found, m.saved) })),
  };
}

// ─── Run ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const onContract = await replay(contractStore(), S.NAMESPACE);
const onReal = await replay(realStore(), REAL_ROOT);
eq(onReal, onContract, 'the replay answers alike on the real data-store client and on the contract stand-in');
STEPS.forEach((s, i) => eq(onContract[i].code || '', s.fail || '', `step ${i + 1} (${s.op} ${s.key || s.plugin || ''}): ${s.fail ? `refused with ${s.fail}` : 'allowed'}`));

const fixture = {
  $axf: 'settings-store-fixture@1',
  note: 'settings-store@1 (framework/core/settings-store.mjs). `pure`: inputs and answers of the pure parts. `replay`: steps run in order on an empty store with a clock that starts at 2026-12-08T00:00:00Z and ticks one second per stamp; `answers[i]` is step i\'s result or refusal code. Generated by framework/spec/check-settings-store.mjs --write.',
  registry: S.registry(),
  keys: { registration: 'settings-store/registry/<plugin>', value: 'settings-store/values/<plugin>/<id>', migration: 'settings-store/migrations/<plugin>' },
  pure: pure(),
  replay: { steps: STEPS, answers: onContract },
};
if (WRITE) { writeFileSync(FIX, `${JSON.stringify(fixture, null, 2)}\n`); console.log(`wrote ${FIX}`); }
const fx = JSON.parse(readFileSync(FIX, 'utf8'));
eq(fx, clone(fixture), 'fixtures/settings-store.json is what the engine answers today (regenerate with --write)');

// the contract, said by hand, so the fixture cannot simply agree with itself
const P = fx.pure;
const A = fx.replay.answers;
ok(fx.registry.namespace === 'settings-store' && fx.registry.namespaceEntry.kinds.join() === 'record', 'the store is the data-store namespace settings-store, records only');
ok(P.definitions.out.every((d) => d.id && d.plugin === 'watchdog' && S.TYPES.includes(d.type) && 'default' in d && typeof d.ownerOnly === 'boolean' && Array.isArray(d.rules)), 'every definition carries id, plugin, type, default, ownerOnly and rules');
ok(P.definitions.out.find((d) => d.id === 'enabled').ownerOnly === true, '`owner-only` is read as ownerOnly');
ok(P.badDefinitions.every((b) => b.code === (b.why === 'names another plugin' ? 'wrong_plugin' : 'invalid_definition')), 'every malformed definition is refused');
ok(P.keys.filter((k) => k.out).map((k) => k.key).join() === 'watchdog.enabled,watchdog.ghostStep.action,sample-plugin.title', 'a key is <plugin>.<id>');
eq(P.values.map((v) => v.ok), [true, false, false, true, false, false, false, false, true, false, true, false, false, true], 'values are checked against the type, never coerced');
eq(P.actors.map((a) => a.out.kind), ['owner', 'owner', 'session', 'session', 'session', 'service', 'service', 'session', 'session', 'session', 'session', 'session', 'session', 'session'], 'an actor is the owner or a service only when the transport says so: everything else is a session');
eq(P.writes.map((w) => w.out.code), ['', 'owner_only', 'owner_only', '', 'owner_only', 'invalid_value', '', 'invalid_value', 'owner_only'], 'owner-only keys are the owner\'s alone');
ok(P.writes[3].out.unchanged === true, 'a session sending the value in force writes nothing and is not failed');
const M = P.migrations.map((m) => m.out);
ok(M[0].moves[0].value === 15 && M[0].dropped[0].value === 10, 'migration keeps the copy saved last and lists the one it dropped');
ok(M[1].moves[0].value === true && M[1].dropped[0].why === 'owner-only-copy', 'an owner-only value is never taken from a second copy');
ok(M[2].moves.length === 0 && M[2].skipped[0].why === 'owner-only-no-primary', 'an owner-only key with no value in its own file keeps its default');
ok(M[3].moves.length === 0 && M[3].skipped[0].why === 'already-saved', 'a migration never overwrites a saved value');
ok(M[4].moves.length === 1 && M[4].moves[0].id === 'maxRestarts' && M[4].skipped[0].why === 'invalid-value', 'a value the type refuses is left behind');
ok(M[5].moves.length + M[5].dropped.length + M[5].skipped.length === 0, 'nothing found, nothing moved');

ok(A[1].result.added.length === 5 && A[2].result.unchanged === true, 'registering twice changes nothing the second time');
ok(A[4].result.value === 5 && A[4].result.source === 'default', 'an unsaved key reads as its default');
ok(A[8].result.value === 15 && A[8].result.by === SESSION.name && A[8].result.source === 'saved', 'last save wins: the third save is the value, whoever made the earlier ones');
ok(A[13].result.unchanged === true && A[16].result.value === false && A[16].result.by === 'brett', 'the owner saved the owner-only switch; the session\'s no-change save wrote nothing');
ok(A[18].result.value === false, 'a save to another plugin\'s `enabled` leaves this one alone: one record per key');
ok(A[24].result.moved.map((m) => m.id).join() === 'ghostStep.action,maxRestarts' && A[24].result.skipped.some((s) => s.id === 'deadHolderMinutes' && s.why === 'already-saved') && A[24].result.skipped.some((s) => s.id === 'enabled' && s.why === 'already-saved'), 'the migration moves what has no saved value and reports the rest');
ok(A[25].result.moved.length === 0, 'the migration is safe to run twice');
ok(A[27].result.map((v) => v.key).join() === 'watchdog.enabled,watchdog.ghostStep.action,watchdog.maxRestarts' && A[27].result.find((v) => v.id === 'maxRestarts').via === 'migration', 'settings are found by the rule they tune');
ok(A[28].result.map((v) => v.key).join() === 'sample-plugin.title,watchdog.deadHolderMinutes,watchdog.enabled', 'a rule\'s settings come from every plugin that names it');
ok(A[30].result.removed.join() === 'notify' && A[30].result.changed.join() === 'deadHolderMinutes', 'a new registration replaces the old one');
ok(A[35].result.every((v) => v.plugin === 'watchdog') && A[33].result.removed === 1, 'a removed plugin takes its registration and its values with it');

// last save wins when another save lands between the read and the write (the data-store answers `conflict`)
for (const [name, make, root] of [['contract stand-in', contractStore, S.NAMESPACE], ['real client', realStore, REAL_ROOT]]) {
  const store = make();
  const ss = S.createSettingsStore({ store, root, now: clock() });
  await ss.register('watchdog', WATCH, { actor: SERVICE });
  await ss.set('watchdog.deadHolderMinutes', 7, { actor: SESSION });
  let raced = 0;
  const racing = { ...store, async put(key, data, o) { if (key.endsWith('/values/watchdog/deadHolderMinutes') && !raced) { raced = 1; await store.update(key, (cur) => ({ ...cur, value: 8, by: 'other' })); } return store.put(key, data, o); } };
  racing.update = async (key, fn, o = {}) => { for (let i = 0; ; i += 1) { const cur = await racing.get(key); const next = await fn(cur ? cur.data : undefined, cur); try { return await racing.put(key, next, cur ? { ifMatch: cur.etag } : { create: true }); } catch (e) { if ((e.code === 'conflict' || e.code === 'exists') && i < 4) continue; throw e; } } };
  const late = S.createSettingsStore({ store: racing, root, now: clock() });
  const r = await late.set('watchdog.deadHolderMinutes', 9, { actor: SESSION });
  ok(raced === 1 && r.value === 9 && (await ss.get('watchdog.deadHolderMinutes')).value === 9, `${name}: a save that meets a conflict is written again and wins`);
  const both = await Promise.all([ss.set('watchdog.deadHolderMinutes', 11, { actor: SESSION }), ss.set('watchdog.ghostStep.action', 'off', { actor: SESSION }), ss.set('watchdog.deadHolderMinutes', 12, { actor: OWNER })]);
  ok(both.every((x) => x.source === 'saved') && [11, 12].includes((await ss.get('watchdog.deadHolderMinutes')).value) && (await ss.get('watchdog.ghostStep.action')).value === 'off', `${name}: saves at the same moment all succeed, and different keys never meet`);
  // a session cannot talk its way to an owner-only key
  for (const actor of [{ kind: 'owner' }, { kind: 'owner', via: 'session' }, { kind: 'owner', name: 'brett', via: 'console', nonHuman: true }, { kind: 'service', name: 'brett' }, { owner: true }, undefined]) {
    ok(await codeOf(() => ss.set('watchdog.enabled', false, { actor })) === 'owner_only', `${name}: owner-only refused for ${JSON.stringify(actor)}`);
  }
  ok((await ss.get('watchdog.enabled')).value === true, `${name}: the owner-only value did not move`);
  // a stale saved value (the definition tightened) reads as the default until the next save
  await ss.set('watchdog.deadHolderMinutes', 100, { actor: SESSION });
  await ss.register('watchdog', WATCH.map((d) => (d.id === 'deadHolderMinutes' ? { ...d, max: 60 } : d)), { actor: SERVICE });
  const stale = await ss.get('watchdog.deadHolderMinutes');
  ok(stale.value === 5 && stale.source === 'default' && stale.stale === true, `${name}: a saved value the definition no longer accepts gives way to the default`);
}

// everything the store wrote sits under the namespace, one record per key
{
  const store = contractStore();
  await replay(store, S.NAMESPACE);
  ok(store.keys().length > 0 && store.keys().every((k) => /^settings-store\/(registry\/[a-z0-9-]+|values\/[a-z0-9-]+\/[A-Za-z0-9._-]+|migrations\/[a-z0-9-]+)$/.test(k)), `every key is under settings-store/: ${store.keys().join(' ')}`);
  ok(store.keys().every((k) => { try { D.parseKey(k.replace(/^settings-store\//, 'settings/')); return true; } catch { return false; } }), 'every path is a valid data-store@1 path');
}
ok(S.CODES.owner_only && Object.keys(S.CODES).length === 8 && S.FRAMES.length === 4, 'the codes and frames are the ones the spec lists');
const spec = readFileSync(new URL('./SETTINGS-STORE.md', import.meta.url), 'utf8');
ok(Object.keys(S.CODES).every((c) => spec.includes(`\`${c}\``)) && S.FRAMES.every((f) => spec.includes(f)) && S.TYPES.every((t) => spec.includes(`\`${t}\``)), 'the spec names every code, frame and type');

console.log(`settings-store@1: ${n} checks passed${REGISTERED ? '' : ' (namespace not yet in the data-store registry: real client replayed under settings/settings-store)'}`);
