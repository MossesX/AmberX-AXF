#!/usr/bin/env node
/**
 * Rules first in the build rules store (build-rules@1): the read-only group `ci-conventions` made at read time from the
 * checks CI runs, the built-in session rule `preflight`, and the brief the store builds (the rules list for the step's
 * declared files first, the pre-flight line last). Everything runs on a temp store; nothing is written to the repo.
 *
 * The parts that read the real checks need framework/core/check-rules.mjs; a checkout without it runs the rest and
 * says what it left out.
 *   node apps/console-web/plugins/gate/build-rules.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const TMP = mkdtempSync(join(tmpdir(), 'axf-build-rules-first-'));
const STORE = join(TMP, 'store');
process.env.AXF_BUILD_RULES_DIR = STORE; process.env.AXF_BUILD_RULES_TEST = '1';
process.env.AXF_GATE_DIR = join(TMP, 'gate');

const BR = await import('../../../../framework/core/build-rules.mjs');
const { createBuildRulesOps } = await import('./build-rules-api.mjs');
const HAVE_CHECKS = existsSync(join(ROOT, 'framework/core/check-rules.mjs'));

const AT = '2026-12-06T12:00:00.000Z';
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const reset = () => rmSync(STORE, { recursive: true, force: true });
const tokens = new Map();
const confirms = { issueConfirm: (op, id) => { tokens.set(`${op}:${id}`, 'tok'); return 'tok'; }, takeConfirm: (op, id, tok) => tokens.get(`${op}:${id}`) === tok && tokens.delete(`${op}:${id}`) };
const ops = createBuildRulesOps({ confirms });

/** A check-rules@1 list as collect() answers it: the two checks the X Gallery slip ran into, and one about other paths. */
const LIST = {
  $axf: 'check-rules@1', missing: [], unlisted: [], problems: [], notes: [], generators: [],
  checks: [
    { id: 'plugin-pages', file: 'framework/cli/check-plugin-pages.mjs', line: 2, command: 'node framework/cli/check-plugin-pages.mjs', applies: ['apps/console-web/plugins/**'], heavy: false, inCi: true,
      rules: [{ text: "A console plugin's page lives under web/, never in the plugin's top folder.", pattern: 'apps/console-web/plugins/*/web/**/*.tsx' }], generates: [] },
    { id: 'settings-iface.defaults', file: 'framework/cli/settings-iface.mjs', line: 2, command: 'node framework/cli/settings-iface.mjs check', applies: ['apps/console-web/plugins/**', 'framework/assets/**'], heavy: false, inCi: true,
      rules: [{ text: 'Every plugin setting has its generated default committed.', pattern: 'apps/console-web/plugins/*/settings.json' }],
      generates: [{ command: 'node framework/cli/settings-iface.mjs defaults --write', outputs: ['framework/assets/settings/**'] }] },
    { id: 'kotlin-kernel', file: 'framework/spec/check-kotlin-kernel.mjs', line: 2, command: 'node framework/spec/check-kotlin-kernel.mjs', applies: ['android/**'], heavy: true, inCi: true,
      rules: [{ text: 'The Kotlin kernel replays every fixture.', pattern: 'android/**' }], generates: [] },
  ],
};

// ------------------------------------------------------------------ the generated group (pure)

t('ci-conventions rows: one read-only build-rule@1 row per check, with the command CI runs and where the rule came from', () => {
  const rows = BR.ciConventionRules(LIST, AT);
  assert.deepEqual(rows.map((r) => r.id), ['ci-conv-plugin-pages', 'ci-conv-settings-iface-defaults', 'ci-conv-kotlin-kernel']);
  for (const r of rows) {
    assert.deepEqual(BR.ruleErrors(r), [], `${r.id} is a valid build-rule@1`);
    assert.equal(r.group, BR.CI_GROUP); assert.equal(r.readOnly, true); assert.equal(BR.groupOf(r), BR.CI_GROUP); assert.ok(BR.isGeneratedId(r.id));
    assert.equal(r.doer, 'session'); assert.equal(r.kind, 'mechanical'); assert.equal(r.phase, 'gate'); assert.equal(BR.checkKind(r), 'command');
  }
  const [pages, defaults] = rows;
  assert.equal(pages.check, 'node framework/cli/check-plugin-pages.mjs');
  assert.match(pages.text, /lives under web\//); assert.match(pages.text, /`apps\/console-web\/plugins\/\*\/web\/\*\*\/\*\.tsx`/);
  assert.deepEqual(pages.generated.applies, ['apps/console-web/plugins/**']); assert.equal(pages.generated.file, 'framework/cli/check-plugin-pages.mjs');
  assert.equal(pages.sources[0].source, 'framework/cli/check-plugin-pages.mjs:2');
  assert.match(defaults.text, /Generated, commit the output: `node framework\/cli\/settings-iface\.mjs defaults --write`/);
  assert.deepEqual(BR.ciConventionRules(LIST, AT), rows, 'the same list gives the same rows');
});

t('the group is never stored: normStore and a write leave it out, and no change may name a generated id', () => {
  const store = { $axf: BR.STORE_FRAME, rev: 1, at: AT, updatedBy: 'x', rules: [] };
  const gen = BR.ciConventions({ list: LIST, at: AT });
  assert.equal(gen.available, true); assert.equal(gen.rules.length, 3); assert.equal(gen.readOnly, true);
  Object.defineProperty(store, 'generated', { value: gen, enumerable: false });
  assert.equal(JSON.stringify(store).includes('ci-conv-'), false); assert.equal(BR.normStore(store).generated, undefined);
  assert.equal(BR.rows(store).filter((r) => r.group === BR.CI_GROUP).length, 3);
  for (const change of [
    { action: 'add', rule: { ...gen.rules[0] }, reason: 'x' }, { action: 'edit', id: gen.rules[0].id, patch: { text: 'x' }, reason: 'x' },
    { action: 'toggle', id: gen.rules[0].id, enabled: false, reason: 'x' }, { action: 'remove', id: gen.rules[0].id, reason: 'x' }, { action: 'restore', id: gen.rules[0].id, to: gen.rules[0], reason: 'x' },
  ]) assert.match(BR.apply(store, change, { at: AT }).errors.join(' '), /read-only group ci-conventions/, change.action);
});

// ------------------------------------------------------------------ the built-in rule

t('preflight is a built-in session rule of every store: read first, run the pre-flight, fix red in the session, never finish red', () => {
  const [p] = BR.nativeMissing({ rules: [] }, AT);
  assert.equal(p.id, 'preflight'); assert.equal(p.doer, 'session'); assert.equal(p.enabled, true); assert.equal(p.native, true); assert.deepEqual(BR.ruleErrors(p), []);
  assert.match(p.text, /^Read the rules list first, before any code/);
  assert.ok(p.text.includes('`node framework/cli/preflight.mjs run --build <id> --step <sN>`'));
  assert.match(p.text, /fixed in this same session/); assert.match(p.text, /never finish red/);
  assert.deepEqual(BR.nativeMissing({ rules: [{ id: 'preflight' }] }), [], 'a stored row with the id wins');
  assert.match(BR.apply(BR.withNative(BR.emptyStore(AT), AT), { action: 'remove', id: 'preflight', reason: 'x' }, { at: AT }).errors.join(' '), /built in: switch it off/);
});

t('load() keeps store.rules to what is stored and carries the built-in rule and the group beside it', () => {
  reset();
  const l = BR.load();
  assert.equal(l.store.rules.some((r) => r.id === 'preflight'), false); assert.equal(Object.keys(l.store).includes('native'), false);
  assert.deepEqual(l.store.native.map((r) => r.id), ['preflight']);
  assert.equal(l.store.generated.group, BR.CI_GROUP); assert.equal(l.store.generated.available, HAVE_CHECKS);
  if (!HAVE_CHECKS) assert.match(l.store.generated.problems.join(' '), /check-rules\.mjs is not in this checkout/);
});

// ------------------------------------------------------------------ the brief

const SEED = JSON.parse(readFileSync(BR.seedPath(), 'utf8'));
const GEN = BR.ciConventions({ list: LIST, at: AT });
const brief = (build, opts = {}) => BR.briefBlocks(SEED, build, { at: AT, native: BR.nativeMissing(SEED, AT), generated: GEN, ...opts });

t('a brief ends with the pre-flight line, the build and the step filled in', () => {
  const b = brief({ id: 'x-gallery', title: 'X Gallery plugin', step: 's3', files: ['apps/console-web/plugins/xgallery/index.tsx'] });
  const want = '`node framework/cli/preflight.mjs run --build x-gallery --step s3`';
  assert.ok(b.picked.includes('preflight')); assert.equal(b.step, 's3');
  assert.ok(b.last.includes(want)); assert.ok(b.text.endsWith(b.last)); assert.ok(b.blocks.rules.endsWith(b.last));
  assert.equal(b.blocks.rules.split('\n')[0], BR.RULES_HEADING);
  assert.equal(b.blocks.rules.split(want).length, 2, 'said once');
  // the step is read from the brief's words when the build does not carry it; with neither, the placeholder stays
  assert.equal(brief({ id: 'b', title: 'T: step s12', text: 'Build b (Pipeline 2.0), step s12 of 15.' }).step, 's12');
  assert.ok(brief({ id: 'b', title: 'T' }).last.includes('--build b --step <sN>'));
});

t('switched off, the pre-flight line leaves the brief; a plain list or store with no read-time parts renders as before', () => {
  const off = BR.briefBlocks([...SEED.rules, { ...BR.NATIVE_RULES[0], when: {}, enabled: false }], { id: 'b' }, { at: AT });
  assert.equal(off.last, ''); assert.deepEqual(off.skipped.find((s) => s.id === 'preflight'), { id: 'preflight', why: 'switched off' });
  const plain = BR.briefBlocks(SEED, { id: 'b', title: 'a settings screen' }, { at: AT });
  assert.equal(plain.first, ''); assert.equal(plain.last, ''); assert.equal(plain.rulesList.mode, 'none'); assert.ok(plain.blocks.rules.startsWith(`${BR.RULES_HEADING}\n- `));
});

t('with no declared files the brief still starts with the rules list: where it is and how to print it', () => {
  const b = brief({ id: 'b', title: 'T' });
  assert.equal(b.rulesList.mode, 'pointer');
  assert.ok(b.text.startsWith('Rules first: read the rules list below before any code is written.'));
  assert.ok(b.first.includes('`_claude/rules/CHECK-RULES.md`')); assert.ok(b.first.includes('node framework/cli/check-rules.mjs for'));
  assert.ok(b.blocks.rules.indexOf(b.first) < b.blocks.rules.indexOf('### Standing rules'));
});

t('declared files: a list, a comma list, the brief\'s "Files:" line; a folder stands in for a file under it', () => {
  assert.deepEqual(BR.filesOf({ files: ['a/b.mjs', ' `c/d.md` '] }), ['a/b.mjs', 'c/d.md']);
  assert.deepEqual(BR.filesOf({ files: 'a/b.mjs, c/*' }), ['a/b.mjs', 'c/*', 'c/_']);
  assert.deepEqual(BR.filesOf({ text: 'Do it.\n\nFiles: framework/core/build-rules.mjs, apps/console-web/plugins/gate/build-rules*, framework/spec/BUILD-RULES.md. Other steps work on other files: stay inside yours.\n' }),
    ['framework/core/build-rules.mjs', 'apps/console-web/plugins/gate/build-rules*', 'framework/spec/BUILD-RULES.md']);
  assert.deepEqual(BR.filesOf({ text: 'Files: none of note' }), []);
  assert.deepEqual(BR.filesOf({ files: ['apps/console-web/plugins/xgallery/'] }), ['apps/console-web/plugins/xgallery/', 'apps/console-web/plugins/xgallery/_']);
});

if (HAVE_CHECKS) {
  const CR = await import('../../../../framework/core/check-rules.mjs');

  t('the brief starts with the rules list for the step\'s declared files (selectFor), and only those', () => {
    const files = ['apps/console-web/plugins/xgallery/index.tsx'];
    const b = brief({ id: 'x-gallery', step: 's3', files });
    assert.equal(b.rulesList.mode, 'full');
    assert.deepEqual(b.rulesList.checks, CR.selectFor(files, LIST).checks.map((c) => c.id)); assert.deepEqual(b.rulesList.checks, ['plugin-pages', 'settings-iface.defaults']);
    assert.ok(b.text.startsWith('Rules first:')); assert.ok(b.first.includes("A console plugin's page lives under web/")); assert.ok(b.first.includes('node framework/cli/settings-iface.mjs defaults --write'));
    assert.equal(b.first.includes('Kotlin kernel'), false, 'a check about other paths stays out');
    // what the list says is what renderRules says, one heading level down
    for (const line of CR.renderRules(LIST, { paths: files }).split('\n').filter((l) => l && !l.startsWith('#'))) assert.ok(b.first.includes(line), line);
    const rules = b.blocks.rules;
    assert.ok(rules.indexOf('lives under web/') < rules.indexOf('### Standing rules') && rules.indexOf('### Standing rules') < rules.indexOf(b.last));
    assert.equal(/^## /m.test(b.first), false, 'the list sits inside the rules block');
  });

  t('a list over the size limit goes out in the short form: the checks about the declared paths first, the rest by name, the generators', () => {
    const files = ['apps/console-web/plugins/xgallery/web/index.tsx'];
    const rl = BR.rulesListFor(GEN, files, { max: 760 });
    assert.equal(rl.mode, 'short'); assert.ok(rl.chars <= 760);
    assert.ok(rl.text.includes("A console plugin's page lives under web/")); assert.ok(rl.text.includes('`settings-iface.defaults`')); assert.ok(rl.text.includes('defaults --write'));
    assert.deepEqual(rl.checks, ['plugin-pages', 'settings-iface.defaults']);
  });

  t('the real checks: every check CI runs is a row, made now from its own header', () => {
    const list = CR.collect(ROOT);
    const gen = BR.ciConventions({ root: ROOT, at: AT });
    assert.equal(gen.available, true); assert.equal(gen.rules.length, list.checks.length);
    assert.equal(new Set(gen.rules.map((r) => r.id)).size, gen.rules.length, 'ids are unique');
    for (const r of gen.rules) assert.deepEqual(BR.ruleErrors(r), [], r.id);
    for (const c of list.checks) { const row = gen.rules.find((r) => r.generated.check === c.id); assert.equal(row.check, c.command); for (const rule of c.rules) assert.ok(row.text.includes(rule.text.slice(0, 3000)), `${c.id}: ${rule.text.slice(0, 60)}`); }
    // the X Gallery slip: a plugin page outside web/. The step that declares it is told the rule before it writes any code.
    if (list.checks.some((c) => c.id === 'plugin-pages')) {
      const b = BR.briefBlocks(BR.load().store, { id: 'x-gallery', step: 's3', files: ['apps/console-web/plugins/xgallery/index.tsx'] }, { at: AT });
      assert.ok(b.rulesList.checks.includes('plugin-pages')); assert.match(b.first, /plugin-pages|web\//);
      assert.ok(b.rulesList.chars <= BR.RULES_LIST_MAX, 'the list stays inside its size limit');
      assert.match(b.first, /never in the plugin's top folder|lives under/, 'the rule the slip broke is spelled out, not only named');
    }
  });
}

// ------------------------------------------------------------------ the ops (REST, MCP, CLI and voice all run these)

t('list: the built-in rule and the group ride with the stored rules; group and the other filters pick', () => {
  reset();
  const all = ops.build_rules_list({});
  assert.equal(all.ok, true); assert.deepEqual(all.groups.map((g) => g.id), ['store', 'ci-conventions']); assert.deepEqual(all.enums.groups, ['store', 'ci-conventions']);
  const pre = all.rules.find((r) => r.id === 'preflight');
  assert.equal(pre.group, 'store'); assert.equal(pre.native, true); assert.equal(pre.enabled, true);
  const store = ops.build_rules_list({ group: 'store' });
  assert.equal(store.rules.every((r) => r.group === 'store'), true); assert.equal(store.rules.length, store.counts.total); assert.equal(store.counts.total, SEED.rules.length + 1);
  const gen = ops.build_rules_list({ group: 'ci-conventions' });
  assert.equal(gen.rules.every((r) => r.group === 'ci-conventions' && r.readOnly === true), true); assert.equal(gen.rules.length, gen.counts.generated);
  assert.equal(gen.groups[1].readOnly, true); assert.equal(gen.groups[1].available, HAVE_CHECKS); assert.equal(gen.groups[1].count, gen.rules.length);
  if (HAVE_CHECKS) { assert.ok(gen.rules.length > 0); assert.ok(gen.rules[0].generated.applies.length > 0); assert.equal(gen.rules[0].generated.rules, undefined); assert.ok(gen.rules[0].generated.ruleCount > 0); }
  assert.equal(ops.build_rules_list({ doer: 'vps' }).rules.some((r) => r.group === 'ci-conventions'), false);
  assert.equal(ops.build_rules_list({ group: 'nope' }).code, 'invalid');
});

t('preflight is edited and switched like any rule (the first write stores it) and cannot be deleted or added twice', () => {
  reset();
  assert.equal(ops.build_rules_get({ id: 'preflight' }).rule.native, true);
  const off = ops.build_rules_toggle({ id: 'preflight', enabled: false, by: 'test' });
  assert.equal(off.ok, true); assert.equal(off.rule.enabled, false);
  const l = BR.load();
  assert.equal(l.store.rules.find((r) => r.id === 'preflight').enabled, false); assert.deepEqual(l.store.native, []);
  assert.equal(BR.briefBlocks(l.store, { id: 'b' }, { at: AT }).last, '', 'off: the line leaves the brief');
  assert.equal(ops.build_rules_toggle({ id: 'preflight', enabled: true, by: 'test' }).rule.enabled, true);
  assert.ok(BR.briefBlocks(BR.load().store, { id: 'b', step: 's2' }, { at: AT }).last.includes('--build b --step s2'));
  const del = ops.build_rules_delete({ id: 'preflight' });
  assert.equal(del.ok, false); assert.equal(del.code, 'invalid'); assert.match(del.message, /switch it off/);
  assert.equal(ops.build_rules_add({ id: 'preflight', title: 'x', text: 'x', doer: 'session', kind: 'judgement', phase: 'dispatch' }).code, 'invalid');
});

t('a ci-conventions row is read, never written: every write says whose header to change', () => {
  reset();
  assert.equal(ops.build_rules_add({ id: 'ci-conv-mine', title: 'x', text: 'x', doer: 'session', kind: 'judgement', phase: 'dispatch' }).code, 'invalid');
  for (const r of [ops.build_rules_edit({ id: 'ci-conv-plugin-pages', text: 'x' }), ops.build_rules_toggle({ id: 'ci-conv-plugin-pages', enabled: false }), ops.build_rules_delete({ id: 'ci-conv-plugin-pages' })]) {
    assert.equal(r.ok, false); assert.equal(r.code, 'invalid'); assert.equal(r.readOnly, true); assert.match(r.message, /read-only group ci-conventions/);
  }
  assert.equal(existsSync(join(STORE, 'store.json')), false, 'nothing was written');
  const row = ops.build_rules_list({ group: 'ci-conventions' }).rules[0];
  if (row) { const g = ops.build_rules_get({ id: row.id }); assert.equal(g.ok, true); assert.equal(g.readOnly, true); assert.ok(g.rule.generated.rules.length > 0); assert.match(ops.build_rules_toggle({ id: row.id }).message, new RegExp(g.rule.generated.file.replace(/[.]/g, '\\.'))); }
  else assert.equal(ops.build_rules_get({ id: 'ci-conv-plugin-pages' }).code, 'not_found');
});

t('brief: the op takes the step and its files and answers the brief the store builds', () => {
  reset();
  const r = ops.build_rules_brief({ build: 'x-gallery', step: 's3', files: 'apps/console-web/plugins/xgallery/index.tsx', title: 'X Gallery plugin page' });
  assert.equal(r.ok, true); assert.equal(r.$axf, BR.BLOCKS_FRAME); assert.equal(r.step, 's3'); assert.deepEqual(r.rulesList.files, ['apps/console-web/plugins/xgallery/index.tsx']);
  assert.ok(r.text.startsWith('Rules first:')); assert.ok(r.text.trimEnd().endsWith(r.last)); assert.ok(r.last.includes('--build x-gallery --step s3'));
  assert.equal(r.rulesList.mode, HAVE_CHECKS ? r.rulesList.mode : 'pointer'); assert.notEqual(r.rulesList.mode, 'none');
});

let n = 0;
try {
  for (const [name, fn] of tests) { await fn(); n += 1; console.log(`  ✓ ${name}`); }
  console.log(`✓ gate build rules: rules first — ${n} checks${HAVE_CHECKS ? '' : ' (framework/core/check-rules.mjs is not in this checkout: the parts that read the real checks were left out)'}`);
} finally { rmSync(TMP, { recursive: true, force: true }); }
