#!/usr/bin/env node
/* axf-check@1 {"id":"spec-settings-sources","command":"node framework/spec/check-settings-sources.mjs","applies":["framework/core/settings-sources.mjs","framework/cli/check-settings-sources.mjs","framework/cli/settings-audit.mjs","apps/console-web/server/settings_sources.py","framework/spec/fixtures/settings-sources.json","framework/spec/settings-sources-baseline.json","framework/spec/check-settings-sources.mjs"],"rules":[{"text":"One stored key and one wording per setting: no alias registered or stored again, no key name in two stores, no screen keeping its own copy or bringing back a retired wording.","pattern":"framework/core/settings-sources.mjs"},{"text":"The resolver refuses a write to a key from any store that is not its owner; the Node and Python resolvers replay framework/spec/fixtures/settings-sources.json.","pattern":"apps/console-web/server/settings_sources.py"},{"text":"Ratchet: setting keys defined in two stores are listed in framework/spec/settings-sources-baseline.json and the count only goes down (--write-baseline lowers it).","pattern":"framework/spec/settings-sources-baseline.json"}],"generates":[]} */
/**
 * settings-sources@1 checks: the registry is sound, the tree passes, and the CI check (framework/cli/check-settings-sources.mjs)
 * fails on each thing it is there to stop: an alias registered or stored again, two settings with one wording, a key
 * name in two stores, a screen that keeps its own copy or brings back a retired wording.
 *
 * One true source (Dec 1 2026): the resolver (framework/core/settings-sources.mjs, Python twin
 * apps/console-web/server/settings_sources.py) refuses a write to a key from any store that is not its owner; both
 * replay fixtures/settings-sources.json. And the ratchet: a setting key defined in two stores fails unless
 * settings-sources-baseline.json lists it, and the baseline's count only goes down.
 *   node framework/spec/check-settings-sources.mjs                    check
 *   node framework/spec/check-settings-sources.mjs --write-baseline   lower the baseline to today's duplicates
 *                                                                     (refused when that would raise it)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { audit, wordKey } from '../cli/settings-audit.mjs';
import { check, loadRegistry, probe, screenSources } from '../cli/check-settings-sources.mjs';
import * as SS from '../core/settings-sources.mjs';

let n = 0; let failed = 0;
const ok = (cond, what) => { n++; if (!cond) { failed++; console.error(`FAIL ${what}`); } };
const rules = (f) => f.map((x) => x.rule);

const reg = loadRegistry(); const a = audit();
ok(reg.$axf === 'settings-sources@1' && reg.sources.length >= 4 && reg.files.length >= 2, 'the registry loads: the framework\'s file and the parts plugins ship');
ok(reg.sources.every((s) => s.id && s.label && s.store?.file && s.store?.key && s.meaning && s.edit?.length && s.read?.length), 'every source says where it is stored and how it is read and set without the UI');
ok(reg.sources.every((s) => (s.aliases ?? []).every((al) => al.key && al.store && al.module && al.migration)), 'every alias names its old store and its migration');
const real = check(reg, a, screenSources());
ok(real.length === 0, `the tree passes: ${JSON.stringify(real.slice(0, 3))}`);
ok(probe().length === 0, 'the engines never store an alias (probed in a scratch store)');
ok(a.counts.registry > 30 && a.counts.storeKeys > 200 && a.stores.some((s) => s.file === 'framework/cli/build-limit.mjs' && s.keys.includes('maxBuilds')), 'the audit finds the registry and the module stores');
ok(wordKey('Max parallel builds') === wordKey('Parallel builds (max)') && wordKey('Builds at once') !== wordKey('Sessions per account'), 'wording is compared by its content words');

const clone = (x) => JSON.parse(JSON.stringify(x));
// an alias comes back as a registered setting
{ const b = clone(a); b.registry.push({ key: 'builds.maxParallel', label: 'Parallel builds', file: 'registry.json' }); ok(rules(check(reg, b)).includes('registered-twice'), 'a retired alias registered again fails'); }
// a new key under the wording of a merged setting, or under a retired wording
{ const b = clone(a); b.registry.push({ key: 'builds.cap', label: 'Builds at once', file: 'registry.json' }); ok(rules(check(reg, b)).includes('registered-twice'), 'a second key with the one wording fails'); }
{ const b = clone(a); b.framework.push({ key: 'axf.agents.max', label: 'Max running agents', file: 'x.tsx' }); ok(rules(check(reg, b)).includes('registered-twice'), 'a retired wording on a new key fails'); }
// two registered settings with the same label
{ const b = clone(a); b.sameWords.push({ words: 'x', items: [{ key: 'a.one', label: 'Night starts', file: 'r' }, { key: 'b.two', label: 'Night starts', file: 'r' }] }); ok(rules(check(reg, b)).includes('registered-twice'), 'two keys with one label fail'); }
// a key name in two stores that nobody explained
{ const b = clone(a); b.sameName.push({ key: 'dailyCapUsd', stores: ['plugin:one', 'plugin:two'] }); ok(rules(check(reg, b)).includes('same-name'), 'a key name in two stores fails until it is an alias or explained'); }
{ const b = clone(a); b.sameName = [{ key: 'maxHeavy', stores: [reg.sameName.oneStore[0].stores[0], reg.sameName.oneStore[0].stores[1]] }, { key: 'enabled', stores: ['x', 'y'] }]; ok(!rules(check(reg, b)).includes('same-name'), 'one store in two files and listed different settings pass'); }
// an alias back in a server allow-list
{ const b = clone(a); b.stores.push({ file: 'apps/console-web/server/caps.py', decl: 'SETTING_KEYS', keys: ['maxAgents', 'maxHeavy'] }); ok(rules(check(reg, b)).includes('alias-stored'), 'an alias back in an allow-list fails'); }
// a screen keeps its own copy / a retired wording
ok(rules(check(reg, a, { 'x/Cap.tsx': "consoleApi.writeLocal('maxBuilds', String(v));" })).includes('screen-copy'), 'a screen persisting the key itself fails');
ok(rules(check(reg, a, { 'x/Cap.tsx': "localStorage.setItem('agent-cap.parallelPerAccount', v)" })).includes('screen-copy'), 'a screen persisting an alias fails');
ok(rules(check(reg, a, { 'x/Cap.tsx': '<NumberSetting label="Max running agents" />' })).includes('wording'), 'a retired wording on a screen fails');
ok(rules(check(reg, a, { 'x/Cap.tsx': "const title = `Agent slots · VPS limit ${n}`;" })).includes('wording'), 'the old counter wording fails');
ok(check(reg, a, { 'x/Cap.tsx': "// was: Max running agents\nconst t = 'VPS build limits'; localStorage.setItem('agent-cap.open', '1');" }).length === 0, 'comments, other wording and unrelated local state pass');
// the registry contradicting itself
{ const r = clone(reg); r.sources.push({ ...clone(r.sources[0]), id: 'again', label: 'Builds at once' }); ok(rules(check(r, a)).includes('registry'), 'two sources with one label fail'); }


// ------------------------------------------------------------------ the resolver: only the owner writes a key
const fx = JSON.parse(readFileSync(new URL('./fixtures/settings-sources.json', import.meta.url), 'utf8'));
for (const c of fx.cases) {
  const r = SS.checkWrite(fx.registry, { key: c.key, store: c.store });
  ok(r.ok === c.ok && r.code === c.code && r.known === c.known && (r.owner?.id ?? '') === c.owner, `resolver: ${c.name} (${JSON.stringify({ ok: r.ok, code: r.code, known: r.known, owner: r.owner?.id ?? '' })})`);
}
for (const c of fx.scopeOf ?? []) ok(SS.scopeOf(fx.registry, c.file, c.decl) === c.scope, `resolver: the table ${c.decl} of ${c.file} is ${c.scope ? `scope ${c.scope}` : 'not scoped'}`);
for (const c of fx.resolve) { const r = SS.resolveKey(fx.registry, c.key, { store: c.store }); ok(r.key === c.to && r.module === c.module && r.alias === c.alias, `resolver: ${c.key} resolves to ${c.to}`); }
{ let e = null; try { SS.guardWrite(fx.registry, { key: 'maxBuilds', store: 'plugin:agent-slots/server/routes.py' }); } catch (x) { e = x; }
  ok(e instanceof SS.SettingsSourceError && e.code === 'not_owner' && /framework\/cli\/build-limit\.mjs/.test(e.message), 'guardWrite throws on a write from a store that is not the owner, naming the owner'); }
for (const s of reg.sources) {
  // the name the setting goes by outside its own file: `<scope>.<key>` for a scoped store, else the key
  ok(SS.checkWrite(reg, { key: SS.ownedKey(s), store: s.store.module }).ok, `the real registry: ${s.id} is written by its owner`);
  ok(SS.checkWrite(reg, { key: SS.ownedKey(s), store: 'plugin:nobody/store.py' }).code === 'not_owner', `the real registry: ${s.id} is refused from another store`);
  if (s.store.scope) ok(SS.checkWrite(reg, { key: s.store.key, store: 'plugin:nobody/store.py' }).known === false || reg.sources.some((o) => !o.store.scope && o.store.key === s.store.key), `the real registry: the bare name ${s.store.key} of scoped ${s.id} stays free for other stores`);
  for (const al of s.aliases ?? []) ok(SS.checkWrite(reg, { key: al.key, store: al.module }).code === 'alias', `the real registry: alias ${al.key} is never written again`);
}

// ------------------------------------------------------------------ scopes: a store's namespace, one module each
ok((reg.scopes ?? []).length >= 10 && reg.scopes.some((x) => x.scope === 'lander' && x.declaredIn === 'deploy/lander/lander-core.mjs'), 'the registry carries the scopes, the framework\'s and the parts plugins ship');
ok(a.stores.some((st) => st.file === 'deploy/lander/lander-core.mjs' && st.scope === 'lander') && a.stores.some((st) => st.file === 'framework/cli/agent-slots.mjs' && !st.scope), 'the audit names a scoped store\'s keys by its scope and leaves the others bare');
ok(!a.sameName.some((d) => d.key === 'enabled') && !a.sameName.some((d) => /\.enabled$/.test(d.key)), 'two stores\' own `enabled` are two settings, each under its scope');
{ const twice = { ...reg, scopes: [...reg.scopes, { ...reg.scopes[0], module: 'framework/cli/other.mjs' }] }; ok(rules(check(twice, a)).includes('scope'), 'a scope declared twice fails'); }
{ const ghost = { ...reg, scopes: [...reg.scopes, { scope: 'ghost', module: 'framework/cli/no-such.mjs', label: 'Ghost', why: 'x' }] }; ok(rules(check(ghost, a)).includes('scope'), 'a scope that names no real defaults table fails'); }
{ const bare = { ...reg, scopes: [...reg.scopes, { scope: 'half', module: 'framework/cli/reaper.mjs' }] }; ok(rules(check(bare, a)).includes('scope'), 'a scope without a label and a reason fails'); }
{ // a second module that writes a scoped table out again is still a duplicate: scoping one of them does not hide it
  const b = clone(a); b.sameName.push({ key: 'maxHeavy', stores: ['plugin:agent-slots', 'framework/cli'] });
  ok(rules(check({ ...reg, sameName: { oneStore: [], differentSettings: {} } }, b)).includes('same-name'), 'a table written out a second time still fails');
}

// ------------------------------------------------------------------ the ratchet: a key in two stores, counts only go down
const BASELINE = fileURLToPath(new URL('./settings-sources-baseline.json', import.meta.url));
const now = SS.duplicatesOf(a);
let baseline = null; try { baseline = JSON.parse(readFileSync(BASELINE, 'utf8')); } catch { baseline = null; }
if (process.argv.includes('--write-baseline')) {
  const max = baseline ? (Number.isInteger(baseline.count) ? baseline.count : Object.keys(baseline.keys ?? {}).length) : Infinity;
  const grown = baseline ? SS.ratchet(now, baseline).findings : [];
  if (now.count > max || grown.length) { console.error(`settings-sources: the baseline only goes down (${max} → ${now.count} refused)\n${grown.map((f) => `  ${f.msg}`).join('\n')}`); process.exit(1); }
  writeFileSync(BASELINE, `${JSON.stringify({ $axf: 'settings-sources-baseline@1', readme: 'Setting key names defined in more than one store today (framework/cli/settings-audit.mjs sameName). A ratchet: check-settings-sources.mjs fails on a key that is not listed, on a listed key that gains a store, and on a count above `count`. It only goes down: `--write-baseline` after a duplicate got its one owner.', count: now.count, keys: now.keys }, null, 1)}\n`);
  console.log(`settings-sources: baseline written (${now.count} duplicate key name(s))`);
  baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
}
ok(!!baseline && baseline.$axf === 'settings-sources-baseline@1' && Number.isInteger(baseline.count), 'the duplicates baseline exists (framework/spec/settings-sources-baseline.json)');
if (baseline) {
  const r = SS.ratchet(now, baseline);
  for (const f of r.findings) console.error(`  ${f.rule}: ${f.msg}`);
  ok(r.ok, `no setting key is newly defined in two stores (${now.count} today, baseline ${baseline.count})`);
  if (r.ok && r.lowered) console.log(`settings-sources: ${baseline.count - now.count} duplicate(s) fewer than the baseline${r.stale.length ? ` (${r.stale.join(', ')})` : ''}: run --write-baseline to lower it`);
  // the ratchet fails on each thing it is there to stop
  const more = { keys: { ...now.keys, brandNewKey: ['plugin:one', 'plugin:two'] }, count: now.count + 1 };
  ok(SS.ratchet(more, baseline).findings.some((f) => f.rule === 'new-duplicate' && /brandNewKey/.test(f.msg)), 'a key newly defined in two stores fails');
  const first = Object.keys(now.keys)[0];
  if (first) ok(SS.ratchet({ keys: { ...now.keys, [first]: [...now.keys[first], 'plugin:third'] }, count: now.count }, baseline).findings.some((f) => f.rule === 'grew'), 'a listed duplicate that gains a store fails');
  ok(SS.ratchet(now, { ...baseline, count: now.count - 1 }).findings.some((f) => f.rule === 'count'), 'a count above the baseline fails');
  // with no duplicate left today, the lowering is shown against a baseline that still lists one
  const fewer = now.count ? { keys: Object.fromEntries(Object.entries(now.keys).slice(1)), count: now.count - 1 } : now;
  const listed = now.count ? baseline : { keys: { goneKey: ['plugin:one', 'plugin:two'] }, count: 1 };
  ok(SS.ratchet(fewer, listed).ok && SS.ratchet(fewer, listed).lowered, 'fewer duplicates pass and may lower the baseline');
}

console.log(`settings-sources: ${n - failed}/${n} checks passed`);
if (failed) process.exit(1);
