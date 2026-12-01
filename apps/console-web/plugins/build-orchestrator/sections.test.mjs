#!/usr/bin/env node
/**
 * Collapsible sections of the Build orchestrator screen (build build-orchestrator-collapsible): the section inventory
 * (web/sections.ts), the collapse-state store with its name lookup and actions (web/collapseState.ts), and that the
 * screen, the toolbar, the voice actions and the control targets are wired to them.
 *   node apps/console-web/plugins/build-orchestrator/sections.test.mjs
 * The two modules are TypeScript with no dependencies but each other; esbuild (the console's own) bundles them to run.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, 'web');
const APP = resolve(HERE, '../..');

const out = mkdtempSync(join(tmpdir(), 'orch-sections-'));
process.on('exit', () => rmSync(out, { recursive: true, force: true }));
async function load() {
  const file = join(out, 'collapseState.mjs');
  const local = join(APP, 'node_modules/.bin/esbuild');
  const [cmd, pre] = existsSync(local) ? [local, []] : ['npx', ['-y', 'esbuild']];
  const r = spawnSync(cmd, [...pre, join(WEB, 'collapseState.ts'), join(WEB, 'sections.ts'), '--bundle', '--format=esm', '--platform=node', `--outdir=${out}`, '--out-extension:.js=.mjs', '--log-level=error'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `esbuild: ${r.stderr || r.stdout}`);
  return { C: await import(pathToFileURL(file).href), S: await import(pathToFileURL(join(out, 'sections.mjs')).href) };
}
const { C, S } = await load();

/** A stand-in for the runtime's SettingsRegistry: values by key, every write recorded. */
function registry(initial = {}) {
  const values = { ...initial }; const writes = []; const subs = new Set();
  return { values, writes, get: (k) => (k in values ? values[k] : null), set: (k, v) => { values[k] = v; writes.push([k, v]); for (const fn of subs) fn(); }, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); } };
}
const src = (f) => readFileSync(join(WEB, f), 'utf8');

test('inventory: stable ids, one settings key and one address per section', () => {
  assert.deepEqual(S.SECTIONS.map((s) => s.id), ['summary', 'slots', 'rejected', 'filters', 'builds', 'status', 'fix-prs', 'details', 'steps', 'deps']);
  for (const s of S.SECTIONS) {
    assert.match(s.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(s.title && s.icon && s.what, `${s.id} has a title, an icon and a line`);
    assert.ok(['page', 'build'].includes(s.scope));
    assert.equal(S.sectionKey(s.id), `axf.orchestrator.section.${s.id}.collapsed`);
    assert.equal(S.sectionAddress(s.id), `view:build-orchestrator/panel:section:${s.id}`);
    assert.equal(S.sectionDeepLink(s.id), `build-orchestrator/section:${s.id}`);
    assert.equal(S.sectionById(s.id), s);
  }
  assert.equal(new Set(S.SECTIONS.map((s) => s.title.toLowerCase())).size, S.SECTIONS.length, 'titles are unique');
});

test('inventory: no name means two sections', () => {
  const seen = new Map();
  for (const s of S.SECTIONS) for (const n of [s.id, s.title, ...s.aliases].map(C.normalizeSectionName)) {
    assert.ok(!seen.has(n) || seen.get(n) === s.id, `"${n}" names both ${seen.get(n)} and ${s.id}`);
    seen.set(n, s.id);
  }
});

test('store: open by default, saved through the settings registry under the section key', () => {
  const reg = registry(); const st = C.createCollapseState(reg);
  for (const s of S.SECTIONS) assert.equal(st.get(s.id), false);
  assert.equal(st.collapse('steps'), true);
  assert.deepEqual(reg.writes, [['axf.orchestrator.section.steps.collapsed', true]]);
  assert.equal(st.get('steps'), true);
  assert.equal(st.collapse('steps'), true);
  assert.equal(reg.writes.length, 1, 'no write when nothing changes');
  assert.equal(st.toggle('steps'), false);
  assert.equal(st.toggle('steps'), true);
  assert.equal(st.expand('steps'), false);
  assert.equal(reg.values['axf.orchestrator.section.steps.collapsed'], false);
  assert.equal(st.collapsedCount(), 0);
});

test('store: reads what was saved before, ignores an unknown section', () => {
  const reg = registry({ 'axf.orchestrator.section.builds.collapsed': true, 'axf.orchestrator.section.slots.collapsed': 'yes' });
  const st = C.createCollapseState(reg);
  assert.equal(st.get('builds'), true);
  assert.equal(st.get('slots'), false, 'only true folds');
  assert.equal(st.set('nope', true), false);
  assert.equal(st.get('nope'), false);
  assert.deepEqual(reg.writes, []);
  assert.equal(st.snapshot().builds, true);
  assert.deepEqual(Object.keys(st.snapshot()), S.SECTION_IDS);
});

test('store: expand all and collapse all, whole screen or one scope, and subscribers hear it', () => {
  const reg = registry(); const st = C.createCollapseState(reg);
  let heard = 0; const off = st.subscribe(() => { heard += 1; });
  assert.deepEqual(st.collapseAll(), S.SECTION_IDS);
  assert.equal(st.collapsedCount(), S.SECTIONS.length);
  assert.equal(heard, S.SECTIONS.length);
  assert.deepEqual(st.collapseAll(), [], 'nothing left to change');
  const build = S.SECTIONS.filter((s) => s.scope === 'build').map((s) => s.id);
  assert.deepEqual(st.expandAll('build'), build);
  assert.equal(st.get('steps'), false);
  assert.equal(st.get('builds'), true);
  assert.deepEqual(st.expandAll(), S.SECTIONS.filter((s) => s.scope === 'page').map((s) => s.id));
  off(); st.collapse('steps');
  assert.equal(heard, S.SECTIONS.length * 2);
});

test('names: id, title and aliases, filler words and case ignored', () => {
  const id = (said) => { const s = C.findSection(said); return s && s !== C.ALL_SECTIONS ? s.id : s; };
  assert.equal(id('queue'), 'builds');
  assert.equal(id('the Queue section'), 'builds');
  assert.equal(id('pending'), 'builds');
  assert.equal(id('Builds'), 'builds');
  assert.equal(id('steps'), 'steps');
  assert.equal(id('The steps grid, please'), 'steps');
  assert.equal(id('Fix PRs'), 'fix-prs');
  assert.equal(id('fix-prs'), 'fix-prs');
  assert.equal(id('section:fix-prs'), 'fix-prs');
  assert.equal(id('fix%20prs'), 'fix-prs');
  assert.equal(id('building'), 'slots');
  assert.equal(id('agent slots'), 'slots');
  assert.equal(id('header'), 'summary');
  assert.equal(id('step dependencies'), 'deps');
  assert.equal(id('dependencies'), 'deps');
  assert.equal(id('filters'), 'filters');
  assert.equal(id('rejected builds'), 'rejected');
  assert.equal(id('details'), 'details');
  assert.equal(id('status'), 'status');
  assert.equal(id('all'), C.ALL_SECTIONS);
  assert.equal(id('everything'), C.ALL_SECTIONS);
  assert.equal(id('all sections'), C.ALL_SECTIONS);
  assert.equal(id('weather'), null);
  assert.equal(id(''), null);
});

test('names: a word that could be two sections picks none and lists them', () => {
  const hits = C.matchSections('build').map((s) => s.id);
  assert.ok(hits.length > 1 && hits.includes('builds') && hits.includes('details'), hits.join(','));
  assert.equal(C.findSection('build'), null);
});

test('actions: expand, collapse and toggle by name, with the line to say', () => {
  const st = C.createCollapseState(registry());
  let r = C.runSectionAction('collapse', 'the queue', st);
  assert.deepEqual([r.ok, r.sections, r.changed, r.collapsed, r.say], [true, ['builds'], ['builds'], { builds: true }, 'Builds collapsed.']);
  r = C.runSectionAction('collapse', 'queue', st);
  assert.deepEqual([r.ok, r.changed, r.say], [true, [], 'Builds was already collapsed.']);
  r = C.runSectionAction('toggle', 'Builds', st);
  assert.deepEqual([r.collapsed, r.say], [{ builds: false }, 'Builds expanded.']);
  r = C.runSectionAction('expand', 'steps', st);
  assert.equal(r.say, 'Steps was already expanded.');
});

test('actions: all, unknown and ambiguous names', () => {
  const st = C.createCollapseState(registry());
  let r = C.runSectionAction('collapse-all', '', st);
  assert.deepEqual([r.ok, r.action, r.changed.length, r.say], [true, 'collapse-all', S.SECTIONS.length, 'Every section is collapsed.']);
  r = C.runSectionAction('expand', 'all', st);
  assert.deepEqual([r.action, r.changed.length, st.collapsedCount()], ['expand-all', S.SECTIONS.length, 0]);
  r = C.runSectionAction('expand-all', '', st);
  assert.equal(r.say, 'Every section was already expanded.');
  r = C.runSectionAction('collapse', 'weather', st);
  assert.equal(r.ok, false); assert.match(r.say, /No section is called "weather"/); assert.equal(st.collapsedCount(), 0);
  r = C.runSectionAction('collapse', 'build', st);
  assert.equal(r.ok, false); assert.ok(r.candidates.length > 1); assert.match(r.say, /could be/);
  r = C.runSectionAction('toggle', '', st);
  assert.equal(r.ok, false); assert.match(r.say, /^Name a section/);
  r = C.runSectionAction('toggle', 'all', st);
  assert.equal(r.ok, false);
});

test('actions: the words an action can be said as', () => {
  assert.equal(C.parseSectionAction('expandAll'), 'expand-all');
  assert.equal(C.parseSectionAction('Collapse all'), 'collapse-all');
  assert.equal(C.parseSectionAction('expand_all'), 'expand-all');
  assert.equal(C.parseSectionAction('toggle'), 'toggle');
  assert.equal(C.parseSectionAction('open'), 'expand');
  assert.equal(C.parseSectionAction('fold'), 'collapse');
  assert.equal(C.parseSectionAction('delete'), null);
});

test('the plugin store keeps state in memory until a registry is bound, then uses the registry', () => {
  assert.equal(C.collapseState().get('steps'), false);
  C.collapseState().collapse('steps');
  assert.equal(C.collapseState().get('steps'), true);
  const reg = registry();
  C.bindCollapseState(reg);
  assert.equal(C.collapseState().get('steps'), false);
  C.runSectionAction('collapse', 'steps');
  assert.deepEqual(reg.writes, [['axf.orchestrator.section.steps.collapsed', true]]);
});

test('screen: every section of the inventory is drawn as a Section, and nothing else is', () => {
  const drawn = new Set();
  for (const f of readdirSync(WEB).filter((x) => x.endsWith('.tsx'))) for (const m of src(f).matchAll(/<Section id="([^"]+)"/g)) drawn.add(m[1]);
  assert.deepEqual([...drawn].sort(), [...S.SECTION_IDS].sort());
});

test('screen: the section is the framework Container with a named, addressable toggle', () => {
  const s = src('Section.tsx');
  assert.match(s, /<Container [^>]*collapsible/);
  assert.match(s, /data-axf-target', sectionToggleTarget\(id\)/);
  assert.match(s, /aria-label', `\$\{collapsed \? 'Expand' : 'Collapse'\} \$\{title\}`/);
  assert.match(s, /\[SECTION_ATTR\]: id/);
  assert.match(s, /role="toolbar" aria-label="[^"]+" data-axf-toolbar=\{SECTIONS_TOOLBAR\}/);
  assert.match(s, />Expand all</); assert.match(s, />Collapse all</);
  assert.equal(S.SECTIONS_TOOLBAR, 'build-orchestrator.sections');
  assert.match(src('ui.tsx'), /<SectionsToolbar \/>\s*<Section id="summary">/, 'the toolbar sits outside every section');
});

test('actions and targets: the voice actions, the deep link and one control target per section are registered', () => {
  const a = src('actions.ts');
  for (const id of ['orchestrator.section.expand', 'orchestrator.section.collapse', 'orchestrator.section.toggle', 'orchestrator.section.expandAll', 'orchestrator.section.collapseAll', 'build-orchestrator.section']) assert.ok(a.includes(`rt.actions.register('${id}'`), id);
  assert.match(a, /bindCollapseState\(rt\.settings\)/);
  assert.match(a, /addDerivedTargets\(rt/);
  assert.match(a, /can: \['open', 'state', 'press', 'set', 'focus'\]/);
  const i = src('index.tsx');
  assert.match(i, /registerSectionActions\(rt\)/);
  assert.match(i, /sectionOfLink\(id\)/);
  assert.match(i, /key: sectionKey\(s\.id\)/, 'each section is a setting of the plugin');
});

test('styles: the section rules use tokens only and give the header a full-row tap target', () => {
  const css = src('orchestrator.css');
  const block = css.slice(css.indexOf('/* Collapsible sections'));
  assert.ok(block.length > 200);
  assert.match(block, /\.fx-card__head \{ min-height: var\(--fx-row-h\)/);
  assert.match(block, /data-fx-small\]\) \.oc-sec > \.oc-sec__card > \.fx-card__head \{ width: 100%/);
  const rules = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|\b\d+(px|rem|em)\b|rgba?\(/i, 'no literal colours or sizes');
  assert.doesNotMatch(rules, /var\(--fx-[a-z0-9-]+\s*,/, 'no var() fallbacks');
});
