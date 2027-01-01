#!/usr/bin/env node
/**
 * settings-iface@1 (core/engines/settings-iface-rules.mjs; build settings-iface-default-all, Nov 18 2026): replays
 * spec/fixtures/settings-iface.json through the reference rules (the Kotlin twin is deferred, spec/PORTING.md) and
 * checks the repo (framework/cli/settings-iface.mjs check): every asset type and console plugin ships its default,
 * every settings asset carries a valid builtFor, asset-types.json requires it. Also what every app must have: the
 * settings interface only (appDefaultsMissing; a landing screen or a menu is checked only when the app has one).
 * The long page (settings-long-page@1) and the settings library (framework/libs/settings/library.json, library@1) are
 * checked here too: the validator knows the long page and refuses any other layout; the library lists the interfaces it
 * offers, each with its asset and a look that is drawn; one long page with search; a section's title opens it as a tab
 * of the same settings window, expanded and in focus; its arrow only opens or closes it in place; a setting another
 * section owns is a hook, never edited in place, that opens the owning section's tab with that setting in focus; the
 * tab header names the linked tabs; no level bar and no "Where it opens".
 *   node framework/spec/check-settings-iface.mjs           check
 *   node framework/spec/check-settings-iface.mjs --write   regenerate the fixture's expected outputs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as si from '../core/engines/settings-iface-rules.mjs';
import { check as repoCheck, settingsFiles } from '../cli/settings-iface.mjs';

const root = new URL('../', import.meta.url).pathname;
const FIXTURE = join(root, 'spec/fixtures/settings-iface.json');
const TYPES = ['toolbar', 'settings', 'banner', 'tab-group'];
const ASSETS = [
  { id: 'default-toolbar', name: 'Toolbar settings (default)', data: { builtFor: 'asset:toolbar' } },
  { id: 'toolbar-compact', name: 'Compact', data: { builtFor: 'asset:toolbar' } },
  { id: 'toolbar-big', name: 'Big', data: { builtFor: 'asset:toolbar' } },
  { id: 'default-sample-notes', name: 'Sample notes settings (default)', data: { builtFor: 'plugin:sample-notes' } },
  { id: 'sample-notes-rows', name: 'Rows', data: { builtFor: 'plugin:sample-notes' } },
  { id: 'sample-rules-cards', name: 'Cards', data: { builtFor: 'plugin:sample-rules' } },
  { id: 'default-settings-plugin', name: 'Settings plugin (default)', data: { builtFor: 'plugin:settings' } },
  { id: 'chrome-toolbar', name: 'Toolbar dialog', data: { for: 'toolbar' } },
  { id: 'standard', name: 'Standard', data: {} },
];

/** Every gap the build engine can report on an app (appDefaultsReport / appShellReport `missing`). */
const GAPS = [
  { need: 'landing', message: 'no landing screen' },
  { need: 'loading', message: 'no loading screen' },
  { need: 'settings', message: 'the app does not install lib-settings' },
  { need: 'appMenu', message: 'no app menu' },
  { need: 'nav', message: 'no navigation menu' },
];

function compute() {
  const owners = ['asset:toolbar', 'plugin:sample-notes', 'plugin:sample-rules', 'plugin:settings', 'asset:settings', 'chrome:toolbar', 'app', 'plugin:nope'];
  return {
    contract: si.SETTINGS_IFACE_CONTRACT,
    kinds: si.SETTINGS_IFACE_KINDS,
    parse: Object.fromEntries(['app', 'asset:toolbar', 'plugin:sample-notes', 'chrome:tab-group', 'plugin:', 'nope:x', 'asset:Bad Name', 'plugin:a:b', ''].map((v) => [v || '(empty)', si.parseBuiltFor(v)])),
    errors: Object.fromEntries([['missing', undefined], ['ok', 'plugin:sample-rules'], ['bad', 'plugin'], ['number', 3]].map(([k, v]) => [k, si.builtForErrors(v)])),
    pluginNames: Object.fromEntries(['ai.amberx.axf.console.sample-notes', 'ai.amberx.axf.settings', 'Weird_Name!!', '', 'x'].map((m) => [m || '(empty)', si.pluginIfaceName(m)])),
    defaultIds: Object.fromEntries(owners.map((o) => [o, si.ifaceDefaultId(o, TYPES)])),
    keys: Object.fromEntries(owners.map((o) => [o, si.ifaceKey(o)])),
    keyOwners: Object.fromEntries(['axf.settings.iface.plugin.sample-notes', 'axf.settings.iface.asset.tab-group', 'axf.settings.iface.app', 'axf.settings.iface.nope', 'axf.other'].map((k) => [k, si.ownerOfIfaceKey(k)])),
    builtForOf: Object.fromEntries(ASSETS.map((a) => [a.id, si.builtForOf(a, TYPES)])),
    defaultAsset: si.ifaceDefaultAsset('plugin:sample-notes', { label: 'Sample notes', assetTypes: TYPES }),
    defaultAssetClash: si.ifaceDefaultAsset('plugin:settings', { assetTypes: TYPES })?.id ?? null,
    choices: Object.fromEntries(owners.map((o) => [o, si.ifaceChoices(o, ASSETS, TYPES)])),
    picks: {
      none: si.ifacePick(undefined, 'asset:toolbar', ASSETS, TYPES),
      picked: si.ifacePick('toolbar-big', 'asset:toolbar', ASSETS, TYPES),
      otherOwner: si.ifacePick('sample-notes-rows', 'asset:toolbar', ASSETS, TYPES),
      gone: si.ifacePick('toolbar-gone', 'asset:toolbar', ASSETS, TYPES),
      theDefault: si.ifacePick('default-toolbar', 'asset:toolbar', ASSETS, TYPES),
    },
    sets: {
      default: si.ifaceSet('asset:toolbar', 'default', ASSETS, TYPES),
      empty: si.ifaceSet('asset:toolbar', '', ASSETS, TYPES),
      defaultId: si.ifaceSet('asset:toolbar', 'default-toolbar', ASSETS, TYPES),
      pick: si.ifaceSet('asset:toolbar', 'toolbar-compact', ASSETS, TYPES),
      shared: si.ifaceSet('plugin:sample-rules', 'sample-notes-rows', ASSETS, TYPES),
      badOwner: si.ifaceSet('plugin:', 'x', ASSETS, TYPES),
    },
    args: {
      plugin: si.parseIfaceArgs(['plugin', 'sample-notes', 'sample-notes-rows']),
      asset: si.parseIfaceArgs(['asset', 'toolbar', 'default']),
      app: si.parseIfaceArgs(['app', 'standard']),
      bad: si.parseIfaceArgs(['nope', 'x', 'y']),
      noWhich: si.parseIfaceArgs(['plugin', 'sample-rules']),
    },
    layer: {
      plain: si.layerIface({ layout: 'tabs-side', header: 'full', search: true, descriptions: true, hide: ['a'], levelOf: { a: 'basic' }, levels: true }, { layout: 'list', descriptions: false, hide: ['b', 'a'], levelOf: { b: 'developer' } }),
      empty: si.layerIface(null, null),
    },
    appDefaults: {
      mustHave: si.APP_MUST_HAVE,
      mayHave: si.APP_MAY_HAVE,
      hasLanding: Object.fromEntries([['named', { startView: 'home' }], ['empty', { startView: ' ' }], ['none', {}], ['null', null]].map(([k, m]) => [k, si.appHasLanding(m)])),
      settingsOnly: si.appDefaultsMissing(GAPS.filter((x) => x.need !== 'settings'), {}),
      noSettings: si.appDefaultsMissing(GAPS, {}),
      deadLanding: si.appDefaultsMissing(GAPS.filter((x) => x.need === 'landing'), { startView: 'nowhere' }),
      complete: si.appDefaultsMissing([], { startView: 'home' }),
      junk: si.appDefaultsMissing(null, null),
    },
    pickList: si.ifacePickList({ 'axf.settings.iface.plugin.sample-rules': 'sample-rules-cards', 'axf.settings.iface.asset.toolbar': 'toolbar-big', 'axf.settings.iface.asset.banner': '', 'axf.other': 'x' }),
  };
}

const write = process.argv.includes('--write');
const got = JSON.parse(JSON.stringify(compute()));
if (write) {
  writeFileSync(FIXTURE, `${JSON.stringify({ $comment: 'settings-iface@1 golden outputs (node framework/spec/check-settings-iface.mjs --write). Inputs live in the check.', ...got }, null, 2)}\n`);
  console.log('wrote', FIXTURE);
  process.exit(0);
}
const want = JSON.parse(readFileSync(FIXTURE, 'utf8'));
delete want.$comment;
let checks = 0;
for (const k of Object.keys(got)) { assert.deepEqual(got[k], want[k], `fixture ${k}`); checks++; }
assert.deepEqual(Object.keys(want).sort(), Object.keys(got).sort(), 'fixture keys'); checks++;

// invariants the fixture alone doesn't pin
for (const o of ['asset:toolbar', 'plugin:sample-notes']) {
  const c = si.ifaceChoices(o, ASSETS, TYPES);
  assert.ok(c.every((x) => si.builtForOf(ASSETS.find((a) => a.id === x.id), TYPES) === o), `${o}: only its own interfaces (no sharing)`); checks++;
  assert.equal(c[0]?.isDefault, true, `${o}: default first`); checks++;
}
assert.equal(si.ifaceDefaultId('plugin:settings', TYPES) === si.ifaceDefaultId('asset:settings', TYPES), false, 'a plugin named like an asset type never shares its default id'); checks++;
// What every app must have (Brett, Dec 24 2026): the settings interface, and nothing else.
assert.deepEqual(si.APP_MUST_HAVE, ['settings'], 'the settings interface is the only thing every app must have'); checks++;
assert.deepEqual(got.appDefaults.settingsOnly, [], 'an app that is only a settings interface (no landing screen, no menus) passes'); checks++;
assert.deepEqual(got.appDefaults.noSettings.map((x) => x.need), ['settings'], 'an app with no settings interface fails, and only for that'); checks++;
assert.deepEqual(got.appDefaults.deadLanding.map((x) => x.need), ['landing'], 'a landing screen the app names but does not have still fails'); checks++;
const spec = JSON.parse(readFileSync(join(root, 'schemas/asset-types.json'), 'utf8'));
assert.ok(spec.types.settings.required.includes(si.SETTINGS_IFACE_FIELD), 'asset-types.json: settings requires builtFor'); checks++;

const problems = repoCheck();
assert.deepEqual(problems, [], `repo: ${problems.join('; ')}`); checks++;

/* ================================================================== the long page and the settings library */

const repo = join(root, '..');
const read = (rel) => readFileSync(join(repo, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));
const ok = (cond, what) => { assert.ok(cond, what); checks++; };
const same = (a, b, what) => { assert.deepEqual(a, b, what); checks++; };
const LONG = { layout: 'list', header: 'compact', search: true, descriptions: true, builtFor: 'app', page: { layout: 'long-page', style: 'pills' } };

// --- the validator knows the new layout and refuses any other
same(si.SETTINGS_IFACE_LAYOUTS, ['tabs-top', 'tabs-side', 'list', 'long-page'], 'the layouts a settings interface may have: the three and the long page');
same(si.SETTINGS_BASE_LAYOUTS, json('framework/schemas/asset-types.json').types.settings.enums.layout, 'the three are the asset type\'s own (asset-types.json)');
same(si.ifacePageErrors(LONG), [], 'a long page is a sound settings asset');
same(si.ifaceLayoutOf(LONG), 'long-page', 'its layout is the long page');
same(si.ifacePageOf(LONG), { layout: 'long-page', style: 'pills' }, 'with its look');
for (const l of si.SETTINGS_BASE_LAYOUTS) { same(si.ifacePageErrors({ ...LONG, layout: l, page: undefined, search: false }).filter((e) => !e.includes('data.page must')), [], `${l} is still known`); same(si.ifaceLayoutOf({ layout: l }), l, `${l} is drawn as ${l}`); }
for (const bad of ['grid', 'wizard', 'long', 'LONG-PAGE', '', 3, null]) {
  ok(si.ifacePageErrors({ ...LONG, page: { layout: bad } }).some((e) => e.includes('data.page.layout must be long-page')), `a page layout ${JSON.stringify(bad)} is refused`);
  ok(si.ifacePageOf({ ...LONG, page: { layout: bad } }) === null, `and ${JSON.stringify(bad)} is never drawn as a long page`);
  ok(si.ifacePageErrors({ layout: bad, header: 'full', search: false, descriptions: true }).length === 1 && si.ifaceLayoutOf({ layout: bad }) === null, `data.layout ${JSON.stringify(bad)} is refused`);
}
ok(si.ifacePageErrors({ ...LONG, layout: 'long-page' }).some((e) => e.includes('data.layout stays list')), 'the long page is named in data.page, never in data.layout (the asset type refuses it there)');
ok(si.ifacePageErrors({ ...LONG, page: { layout: 'long-page', style: 'bubbles' } }).some((e) => e.includes('style must be one of')) && si.ifacePageOf({ ...LONG, page: { layout: 'long-page', style: 'bubbles' } }) === null, 'a look nobody draws is refused');
ok(si.ifacePageErrors({ ...LONG, page: 'long-page' }).length === 1 && si.ifacePageErrors({ ...LONG, page: { layout: 'long-page', opens: 'dialog' } }).some((e) => e.includes('page.opens is not a field')), 'a page that is not an object, or carries a field the long page does not have ("Where it opens"), is refused');
ok(si.ifacePageErrors({ ...LONG, levels: true }).some((e) => e.includes('no level bar')), 'a long page with a level bar is refused');
ok(si.ifacePageErrors({ ...LONG, search: false }).some((e) => e.includes('search bar')), 'a long page without its search bar is refused');
ok(si.ifacePageErrors({ ...LONG, layout: 'tabs-top' }).some((e) => e.includes('must be list on a long page')), 'a long page says what an older page draws: a list');
ok(si.ifacePageErrors({ ...LONG, page: { ...LONG.page, hooks: { general: ['voice.speed'] } } }).length === 0 && si.ifacePageErrors({ ...LONG, page: { ...LONG.page, hooks: ['x'] } }).length === 1, 'hooks on the asset are { section: [setting keys] }');
// every settings asset in the repo passes it (the three layouts, or a sound long page)
const layoutProblems = settingsFiles().flatMap((f) => si.ifacePageErrors(JSON.parse(readFileSync(f, 'utf8')).data).map((e) => `${f.slice(repo.length + 1)}: ${e}`));
same(layoutProblems, [], `every settings asset has a layout the validator knows: ${layoutProblems.join('; ')}`);

// --- the settings library (library@1), listed like the skins library, lists the interfaces it offers
const lib = json('framework/libs/settings/library.json');
const skinsLib = json('framework/libs/skins/library.json');
ok(lib.$axf === 'library@1' && lib.id === 'ai.amberx.axf.settings' && lib.module === 'lib-settings' && /^\d+\.\d+\.\d+$/.test(lib.version) && typeof lib.name === 'string' && lib.name && typeof lib.description === 'string' && lib.description.length > 100, 'the settings library has its id, a name, a version and a description');
same(Object.keys(skinsLib).filter((k) => !['skins', 'settingsNone'].includes(k) && !(k in lib)), [], 'it carries every field the skins library is listed with');
ok(Array.isArray(lib.settings) && (lib.settings.length > 0 || (typeof lib.settingsNone === 'string' && lib.settingsNone.length > 20)), 'it lists its settings, or says why it has none');
ok(read('framework/libs/settings/index.tsx').includes(`SETTINGS_LIBRARY_ID = '${lib.id}'`), 'the library file and the code name the same library');
same(lib.layouts.known, si.SETTINGS_IFACE_LAYOUTS, 'the library lists the layouts the validator knows');
same(lib.layouts['long-page'], { contract: si.LONG_PAGE_CONTRACT, styles: si.LONG_PAGE_STYLES, fallback: si.LONG_PAGE_FALLBACK }, 'and the long page\'s looks');
same(lib.interfaces.map((i) => ({ id: i.id, label: i.label, asset: i.asset, layout: i.layout, style: i.style, aliases: i.aliases })), si.SETTINGS_INTERFACES.map((i) => ({ ...i, aliases: [...i.aliases] })), 'the interfaces the library lists are the ones registered (settings-iface-rules.mjs SETTINGS_INTERFACES)');
ok(lib.interfaces.some((i) => i.id === 'replay' && i.aliases.includes('agent-x')) && si.settingsInterface('agent-x')?.id === 'replay' && si.settingsInterface('replay')?.style === 'pills' && si.settingsInterface('nope') === null && si.settingsInterface(3) === null, 'Replay is offered, under its id and its mock-up name; an unknown one is not');
const drawn = read('framework/libs/settings/iface.tsx');
const looks = drawn.slice(drawn.indexOf('export const LONG_PAGE_LOOKS'), drawn.indexOf('export function longPageOfAsset'));
const tabGroups = (id) => existsSync(join(repo, 'framework/assets/tab-group', `${id}.json`));
for (const i of lib.interfaces) {
  ok(i.file === `framework/assets/${i.asset}.json` && existsSync(join(repo, i.file)), `${i.id}: its asset file is there (one copy, in framework/assets/settings)`);
  const a = json(i.file);
  ok(a.$axf === 'asset@1' && a.type === 'settings' && a.id === i.asset.split('/')[1] && a.data.builtFor === 'app', `${i.id}: a settings asset built for the Settings page`);
  same(si.ifacePageErrors(a.data), [], `${i.id}: its layout is sound`);
  same({ layout: si.ifaceLayoutOf(a.data), style: si.ifacePageOf(a.data)?.style }, { layout: i.layout, style: i.style }, `${i.id}: the asset has the layout and the look the library says`);
  ok(!('levels' in a.data) && !('levelOf' in a.data) && !('defaultLevel' in a.data) && !/opens/i.test(JSON.stringify(a.data)), `${i.id}: no level bar and no "Where it opens" on the asset`);
  ok(a.tags.includes('amberx-only'), `${i.id}: not baked into the older apps (nothing of theirs changes)`);
  const look = new RegExp(`\\b${i.style}: \\{ tabs: '([a-z-]+)', subs: '([a-z-]+)', className: '[a-z-]+' \\}`).exec(looks);
  ok(look && tabGroups(look[1]) && tabGroups(look[2]), `${i.id}: its look (${i.style}) is drawn, with tab-group assets that exist`);
}
for (const st of si.LONG_PAGE_STYLES) ok(new RegExp(`\\b${st}: \\{ tabs:`).test(looks), `the look ${st} has its entry where the page is drawn`);
const shell = read('framework/core/amberx-settings.ts');
ok(/export \{ SETTINGS_INTERFACES, settingsInterface, type SettingsInterface \};/.test(shell) && shell.includes('export function settingsInterfaceOf(') && shell.includes('export function longPageSections(') && !/libs\/settings/.test(shell.replace(/\/\*[\s\S]*?\*\//g, '')), 'the interfaces are registered for the shell\'s apps (amberx-settings.ts), from the rules, with no import from the library folder');

// --- the behaviour: what an app supplies
const APP = [
  { id: 'general', label: 'General', icon: 'settings', settings: [{ key: 'name', label: 'Name', description: 'What the app is called' }, { key: 'autosave', label: 'Save by itself' }], hooks: ['voice.speed'] },
  { id: 'voice', label: 'Voice', subs: [{ id: 'speak', label: 'Speaking', settings: [{ key: 'voice.speed', label: 'Speed' }, { key: 'voice.pitch', label: 'Pitch' }] }, { id: 'listen', label: 'Listening', settings: [{ key: 'voice.wake', label: 'Wake word', text: 'hey amber' }] }] },
  { id: 'recording', label: 'Recording', collapsed: true, settings: [{ key: 'rec.quality', label: 'Quality' }, { key: 'autosave' }, { key: 'voice.wake' }] },
  { id: 'about', label: 'About', settings: [] },
];
const ix = si.longPageIndex(APP);
const start = si.longPageStart(ix);
const v0 = si.longPageView(ix, start);
const sec = (v, id) => v.sections.find((x) => x.id === id);
const rows = (v, id) => sec(v, id).rows.map((r) => `${r.kind}:${r.key}`);

// one long page with search
same(v0.sections.map((x) => x.id), ['general', 'voice', 'recording', 'about'], 'one long page: every section is on it, in the app\'s order');
ok(v0.sections.every((x) => x.collapsible) && v0.tabs.length === 1 && v0.tabs[0].page && v0.tabs[0].active && v0.tabs[0].label === 'All settings' && v0.header === null, 'every section is a collapsible container, and the only tab is the long page itself');
same(v0.sections.map((x) => x.open), [true, true, false, true], 'a section is open unless the app folded it');
ok(v0.search.query === '' && !v0.search.searching, 'the search bar is on top, empty');
const found = si.longPageView(ix, si.longPageSearch(ix, start, 'wake'));
same([found.search.searching, found.search.matches, found.sections.map((x) => x.id), rows(found, 'voice'), rows(found, 'recording'), sec(found, 'recording').open], [true, 2, ['voice', 'recording'], ['setting:voice.wake'], ['hook:voice.wake'], true], 'search finds a setting wherever it is (on a sub tab, in a folded section), and shows only what matches');
same(si.longPageView(ix, si.longPageSearch(ix, start, 'hey AMBER')).sections.map((x) => x.id), ['voice', 'recording'], 'search reads a setting\'s words too, whatever the case');
same(si.longPageView(ix, si.longPageSearch(ix, start, 'about')).sections.map((x) => x.id), ['about'], 'and a section by its name');
ok(si.longPageView(ix, si.longPageSearch(ix, start, 'zzz')).sections.length === 0, 'nothing matches = no section (the page says so)');
same(si.longPageView(ix, si.longPageSearch(ix, si.longPageSearch(ix, start, 'wake'), '')), v0, 'clearing the search puts the page back as it was');
const fromTab = si.longPageSearch(ix, si.longPageOpenTab(ix, start, 'voice'), 'name');
ok(fromTab.active === si.LONG_PAGE_ALL && fromTab.tabs.includes('voice'), 'searching from a tab searches the whole page; the tab stays open');

// a click on a section's title opens it as a tab of the same settings window, expanded and in focus
const t1 = si.longPageOpenTab(ix, start, 'recording');
const v1 = si.longPageView(ix, t1);
same([t1.tabs, t1.active, v1.tabs.map((t) => [t.id, t.active]), v1.sections.map((x) => x.id)], [['recording'], 'recording', [['', false], ['recording', true]], ['recording']], 'the title opens the section as a tab beside All settings, and the tab shows that section');
ok(sec(v1, 'recording').open === true && sec(v1, 'recording').collapsible === false && t1.open.recording === true, 'expanded, even when it was folded on the page');
same(v1.focus, { section: 'recording', key: '', n: 1 }, 'and in focus');
const t1b = si.longPageOpenTab(ix, si.longPageSelect(ix, t1, si.LONG_PAGE_ALL), 'recording');
ok(t1b.tabs.length === 1 && t1b.active === 'recording' && t1b.focus.n === 2, 'a second click goes to the tab that is there (never two tabs of one section), in focus again');
const t2 = si.longPageOpenTab(ix, t1, 'general');
same([t2.tabs, t2.active], [['recording', 'general'], 'general'], 'another title is another tab of the same window');
same([si.longPageCloseTab(ix, t2, 'general').active, si.longPageCloseTab(ix, t2, 'recording').active, si.longPageCloseTab(ix, t1, 'recording').active, si.longPageCloseTab(ix, t1, 'recording').open.recording], ['recording', 'general', '', true], 'a tab closes: the one beside it comes on top, or the long page; the section stays as it was');
same(si.longPageOpenTab(ix, start, 'nope'), start, 'a section that is not there opens nothing');

// the arrow only opens or closes it in place
const a1 = si.longPageToggle(ix, start, 'general');
same([a1.open.general, a1.tabs, a1.active, a1.focus, a1.query], [false, [], '', null, ''], 'the arrow closes the section where it is: no tab opens, nothing else moves');
same(si.longPageToggle(ix, a1, 'general'), start, 'and opens it again in place');
const a2 = si.longPageToggle(ix, t2, 'voice');
same([a2.tabs, a2.active, a2.focus, a2.open.voice], [t2.tabs, t2.active, t2.focus, false], 'with tabs open the arrow still only folds its own section');
ok(!sec(si.longPageView(ix, a1), 'general').open && sec(si.longPageView(ix, a1), 'voice').open, 'the other sections are not touched');

// a setting owned by another section shows as a hook, never edited in place
same(ix.owner, { name: 'general', autosave: 'general', 'voice.speed': 'voice', 'voice.pitch': 'voice', 'voice.wake': 'voice', 'rec.quality': 'recording' }, 'every setting has one owning section: the first that lists it');
same(rows(v0, 'general'), ['setting:name', 'setting:autosave', 'hook:voice.speed'], 'a setting another section owns is a hook here (named in hooks)');
const recOpen = si.longPageView(ix, si.longPageToggle(ix, start, 'recording'));
same(rows(recOpen, 'recording'), ['setting:rec.quality', 'hook:autosave', 'hook:voice.wake'], 'and a setting listed twice is a hook in the second section');
const kinds = Object.values(ix.sections.flatMap((x) => x.rows).reduce((m, r) => { (m[r.key] ??= []).push(r.kind); return m; }, {}));
ok(kinds.every((k) => k.filter((x) => x === 'setting').length === 1), 'so every setting is edited in exactly one place');
const hook = sec(recOpen, 'recording').rows[2];
same([hook.owner, hook.ownerLabel, hook.ownerSub, hook.label], ['voice', 'Voice', 'listen', 'Wake word'], 'a hook names the section (and the sub tab) that owns the setting, and carries its name');
same(si.longPageIndex([{ id: 'a', settings: ['x'], hooks: ['ghost', 'x'] }]).sections[0].rows.map((r) => r.kind), ['setting'], 'a hook to a setting nobody owns, or to its own, is dropped');
// … and opens the owning section's tab with that setting in focus
const h1 = si.longPageHook(ix, start, 'voice.wake');
const vh = si.longPageView(ix, h1);
same([h1.tabs, h1.active, vh.focus, sec(vh, 'voice').sub, rows(vh, 'voice')], [['voice'], 'voice', { section: 'voice', key: 'voice.wake', n: 1 }, 'listen', ['setting:voice.wake']], 'a hook opens the owning section\'s tab, on the sub tab that holds the setting, with that setting in focus');
same(si.longPageHook(ix, t1, 'autosave').tabs, ['recording', 'general'], 'from a tab it opens the owner beside it');
same(si.longPageHook(ix, start, 'ghost'), start, 'a hook to nothing does nothing');
same(si.longPageIndex(APP, { about: ['name'] }).sections[3].rows.map((r) => `${r.kind}:${r.key}`), ['hook:name'], 'the asset may add hooks (page.hooks)');

// the tab header shows which tabs are linked
same(ix.links, { general: ['voice', 'recording'], voice: ['general', 'recording'], recording: ['general', 'voice'], about: [] }, 'sections are linked by their hooks, either way');
same(vh.header, { id: 'voice', label: 'Voice', icon: '', description: '', linked: [{ id: 'general', label: 'General', open: false }, { id: 'recording', label: 'Recording', open: false }] }, 'the tab header names the linked tabs');
const vl = si.longPageView(ix, si.longPageOpenTab(ix, t1, 'voice'));
same([vl.header.linked.map((l) => [l.id, l.open]), vl.tabs.filter((t) => t.linked).map((t) => t.id)], [[['general', false], ['recording', true]], ['recording']], 'and marks the ones that are open, in the header and on the tab');
ok(si.longPageView(ix, si.longPageOpenTab(ix, start, 'about')).header.linked.length === 0 && v0.header === null, 'a section with no hooks has none; the long page has no header');

// sub tabs: one bar inside the section
same([sec(v0, 'voice').subs.map((x) => [x.id, x.active]), rows(v0, 'voice')], [[['speak', true], ['listen', false]], ['setting:voice.speed', 'setting:voice.pitch']], 'a section\'s sub tabs are one bar inside it; the first shows');
same(rows(si.longPageView(ix, si.longPageSub(ix, start, 'voice', 'listen')), 'voice'), ['setting:voice.wake'], 'picking a sub tab shows its settings');
same(si.longPageSub(ix, start, 'voice', 'nope'), start, 'a sub tab that is not there is not picked');
ok(sec(v0, 'about').empty && sec(v0, 'about').rows.length === 0, 'a section with nothing to set says so');
same(si.longPageState(ix, { tabs: ['gone', 'voice', 'voice'], active: 'gone', open: { gone: true, voice: false }, sub: { voice: 'nope' }, focus: { section: 'gone' }, query: 5 }), { ...start, tabs: ['voice'], open: { ...start.open, voice: false } }, 'a state handed in is made sound: a section that is gone takes its tab with it');

// no level bar and no "Where it opens"
const seen = JSON.stringify([v0, vh, found, recOpen, ix]);
ok(!/level/i.test(seen) && !/opens?In|whereItOpens|"opens"/i.test(seen), 'what is drawn has no level and no "Where it opens"');
const long = drawn.slice(drawn.indexOf('the long page (settings-long-page@1) */'));
ok(long.length > 2000 && !/SETTINGS_LEVEL|settingsLevel|levelbar|level bar|LevelToolbar/i.test(long) && !/settingsOpenRoute|OPENS_IN|Where it opens/i.test(long), 'the piece that draws it has no level bar and no "Where it opens"');
ok(!/SETTINGS_LEVELS|SETTINGS_LEVEL_KEY|SETTINGS_LEVEL_BAR_KEY|SETTINGS_VISIBLE_KEY/.test(read('framework/libs/settings/index.tsx').replace(/\/\*[\s\S]*?\*\//g, '')), 'and neither has the settings page');
ok(!si.LONG_PAGE_STYLES.some((st) => /level/i.test(st)) && !Object.keys(si.longPageStart(ix)).some((k) => /level|opens/i.test(k)), 'nor the state the page keeps');

// the drawing is only a drawing: every press is one of the rules' moves (so a new look changes nothing it does)
const press = (attr) => new RegExp(`${attr}[^>]*onClick=\\{\\(\\) => move\\(\\(i, s\\) => (longPage[A-Za-z]+)\\(`).exec(long)?.[1];
same([press('data-axf-longpage-open='), press('data-axf-longpage-toggle='), press('Open it there'), press('data-axf-longpage-link=')], ['longPageOpenTab', 'longPageToggle', 'longPageHook', 'longPageOpenTab'], 'the title opens the tab, the arrow toggles in place, a hook goes to its owner, a linked tab opens');
ok(/r\.kind === 'hook' \? hookRow\(r\) : <div[^>]*>\{row\(r\.key, sec\.id\)\}<\/div>/.test(long) && !/row\(/.test(long.slice(long.indexOf('const hookRow'), long.indexOf('return (', long.indexOf('const hookRow') + 400))), 'a hook never draws the setting\'s control');
ok(!/longPage(Index|View|State)\b[^;]*=>\s*\{[^}]*\.(tabs|open|active)\s*=/.test(long) && !/look\.[a-z]+\s*===/.test(long) && !/style === '/.test(long), 'the behaviour is apart from the look: no rule of the page depends on the style');
for (const a of ['open', 'toggle', 'hook', 'show', 'close', 'sub', 'search']) ok(new RegExp(`${a}: 'settings\\.page\\.${a}'`).test(long) && new RegExp(`rt\\.actions\\.register\\(A\\.${a},`).test(long), `settings.page.${a} is a registered action (voice, REST, MCP)`);
ok(!/<select|<datalist|confirm\(|alert\(|prompt\(/.test(long) && !/#[0-9a-f]{3,8}\b|\d+px|\d+rem/i.test(long.slice(long.indexOf('export const LONG_PAGE_CSS'))), 'no browser pop-ups, and its CSS is tokens only');

// the shell side (amberx-settings.ts): an app names its interface, its screen says so, its sections feed the long page
const tsx = spawnSync('npx', ['-y', 'tsx', '-e', `
  import { appSettingsScreen, settingsInterfaceOf, longPageSections, SETTINGS_INTERFACES } from ${JSON.stringify(join(root, 'core/amberx-settings.ts'))};
  import { longPageIndex, longPageView, longPageOpenTab, longPageStart } from ${JSON.stringify(join(root, 'core/engines/settings-iface-rules.mjs'))};
  const values = { skin: '', mode: '', notifications: {} };
  const screen = (info) => appSettingsScreen({ id: 'replay', label: 'Replay' }, values, [], true, undefined, [], undefined, settingsInterfaceOf(info));
  const named = screen({ settingsInterface: 'agent-x' });
  const ix = longPageIndex(longPageSections(named));
  const tab = longPageView(ix, longPageOpenTab(ix, longPageStart(ix), named.sections[0].id));
  console.log(JSON.stringify({ offered: SETTINGS_INTERFACES.map((i) => i.id), named: named.interface, byId: screen({ settingsInterface: 'replay' }).interface, none: 'interface' in screen({}), unknown: 'interface' in screen({ settingsInterface: 'nope' }), same: JSON.stringify(screen({}).sections) === JSON.stringify(named.sections), sections: ix.sections.map((s) => s.id), keys: ix.sections.flatMap((s) => s.rows.map((r) => r.key)).length, items: named.sections.flatMap((s) => s.settings).length, tab: [tab.tabs.length, tab.sections.length, tab.focus?.section === named.sections[0].id] }));
`], { encoding: 'utf8', cwd: repo });
ok(tsx.status === 0, `the shell's settings run: ${tsx.stderr}`);
const sh = JSON.parse(tsx.stdout.trim().split('\n').pop());
const replay = { id: 'replay', asset: 'settings/replay', layout: 'long-page', style: 'pills' };
same([sh.offered, sh.named, sh.byId], [['replay'], replay, replay], 'an app that names Replay (by its id or its mock-up name) gets a screen that says so');
ok(sh.none === false && sh.unknown === false && sh.same === true, 'an app that names none, or one nobody offers, keeps the default page; the app\'s sections and settings are the same either way');
ok(sh.sections.length > 0 && sh.keys === sh.items && sh.tab[0] === 2 && sh.tab[1] === 1 && sh.tab[2] === true, 'the screen\'s sections feed the long page: every setting once, and a title opens its section as a tab');

console.log(`settings-iface: ${checks} checks ok`);
