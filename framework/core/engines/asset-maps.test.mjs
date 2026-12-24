/**
 * asset-maps@1 test: a map for each asset type, the token map one of them, the map of maps a skin reads.
 * Runs on the real registries (asset-types.json, token-registry.json) and the framework's own assets.
 *   node framework/core/engines/asset-maps.test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_MAPS, createFrameworkMaps, mapForAssetType, mapOfMapsErrors, skinRead, skinRefErrors, frameworkAssetEntries } from './asset-maps.mjs';

const fw = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const assetTypes = read(join(fw, 'schemas', 'asset-types.json')).types;
const tokens = read(join(fw, 'schemas', 'token-registry.json')).tokens;
const assets = readdirSync(join(fw, 'assets'), { withFileTypes: true }).filter((d) => d.isDirectory())
  .flatMap((d) => readdirSync(join(fw, 'assets', d.name)).filter((f) => f.endsWith('.json')).map((f) => read(join(fw, 'assets', d.name, f))));

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };

const { maps, problems, skipped } = createFrameworkMaps({ assetTypes, tokens, assets });

test('the framework set builds with no problems', () => assert.deepEqual(problems, []));

test('the map of maps lists every map the rule names, in order, then one per further asset type', () => {
  const ids = maps.mapOfMaps().maps.map((m) => m.id);
  assert.deepEqual(ids.slice(0, REQUIRED_MAPS.length), [...REQUIRED_MAPS]);
  for (const id of ['app', 'page', 'settings-page', 'dialog', 'popup', 'menu', 'nav-menu', 'toolbar', 'icon', 'logo', 'banner', 'badge', 'token']) assert.ok(ids.includes(id), id);
});

test('every registered asset type has a map', () => {
  for (const type of Object.keys(assetTypes)) assert.ok(mapForAssetType(maps, type), type);
  assert.deepEqual(mapOfMapsErrors(maps.mapOfMaps(), { assetTypes, tokens }), []);
});

test('an asset type added later gets its map with no edit here', () => {
  const later = createFrameworkMaps({ assetTypes: { ...assetTypes, 'future-widget': { label: 'Future widget' } }, tokens });
  assert.deepEqual(later.problems, []);
  assert.equal(mapForAssetType(later.maps, 'future-widget'), 'future-widget');
  assert.deepEqual(mapOfMapsErrors(maps.mapOfMaps(), { assetTypes: { ...assetTypes, 'future-widget': {} } }), ['asset type "future-widget" has no map in the map of maps']);
});

test('the token map is one of the maps: generated, every registry token in it', () => {
  const row = maps.mapOfMaps().maps.find((m) => m.id === 'token');
  assert.equal(row.source, 'generated');
  assert.ok(row.count >= tokens.length);
  for (const t of tokens) assert.ok(maps.has(`token:${t.id}`), t.id);
  assert.equal(maps.register({ map: 'token', id: '--fx-new', label: 'x', owner: 'framework' }).ok, false);
});

test('the framework assets land in their maps', () => {
  const dialogs = assets.filter((a) => a.type === 'dialog');
  assert.ok(dialogs.length > 0);
  assert.equal(maps.map('dialog').count, dialogs.length);
  assert.equal(maps.get(`dialog:${dialogs[0].id}`).asset.type, 'dialog');
  assert.equal(maps.get(`dialog:${dialogs[0].id}`).owner, 'framework');
  const menus = assets.filter((a) => a.type === 'app-menu' || a.type === 'context-menu').length;
  assert.equal(maps.map('menu').count, menus);
  const placed = maps.mapOfMaps().maps.filter((m) => m.id !== 'token').reduce((s, m) => s + m.count, 0);
  assert.equal(placed + skipped.length, assets.length);
  for (const s of skipped) assert.ok(s.why, s.asset);
});

test('non-assets and unmapped types are skipped with a reason, not registered', () => {
  const { entries, skipped: sk } = frameworkAssetEntries(maps, [{ $axf: 'asset@1', type: 'nope', id: 'x' }, { type: 'dialog', id: 'y' }, { $axf: 'asset@1', type: 'dialog', id: 'Bad Id' }]);
  assert.equal(entries.length, 0);
  assert.deepEqual(sk.map((s) => s.why.split(' ')[0]), ['asset', 'not', 'the']);
});

test('a build registers a page with parts; the skin reads it with its tokens', () => {
  const r = maps.register([
    { map: 'badge', id: 'notes.count', label: 'Notes count', owner: 'plugin:notes' },
    { map: 'page', id: 'notes.home', label: 'Notes', owner: 'plugin:notes', holds: ['badge:notes.count'], parts: [{ id: 'save', label: 'Save', control: 'button' }] },
  ]);
  assert.deepEqual(r.problems, []);
  const s = skinRead(maps, { maps: ['page'] });
  assert.equal(s.$axf, 'asset-maps@1');
  assert.ok(s.maps.some((m) => m.id === 'token'));
  const page = s.read.page.find((e) => e.ref === 'page:notes.home');
  assert.deepEqual(page.holds, ['badge:notes.count']);
  assert.equal(page.parts[0].ref, 'page:notes.home#save');
  assert.ok(page.parts[0].tokens.length > 0, 'a button part is styled by the button tokens');
  assert.deepEqual(Object.keys(s.read), ['page']);
  assert.equal(skinRead(maps, { tokens: false }).read.token, undefined);
  assert.ok(skinRead(maps).read.token.length >= tokens.length);
  maps.removeOwner('plugin:notes');
  assert.equal(maps.has('page:notes.home'), false);
});

test('a skin may only name what a map lists', () => {
  const d = assets.find((a) => a.type === 'dialog');
  assert.deepEqual(skinRefErrors(maps, [`dialog:${d.id}`, 'token:--fx-accent']), []);
  const errs = skinRefErrors(maps, ['dialog:nobody-here', 'widget:x', 'not a ref', `dialog:${d.id}#ghost`]);
  assert.equal(errs.length, 4);
  assert.match(errs[0], /not in the dialog map/);
  assert.match(errs[1], /no widget map/);
});

test('the set round-trips through its document (kept on axHub by the caller)', () => {
  const doc = maps.document();
  const again = createFrameworkMaps({ assetTypes, tokens, from: doc });
  assert.deepEqual(again.problems, []);
  assert.deepEqual(again.maps.mapOfMaps(), maps.mapOfMaps());
});

test('a broken map of maps is named', () => {
  assert.deepEqual(mapOfMapsErrors(null), ['not an asset-maps@1 map of maps']);
  const mom = maps.mapOfMaps();
  const errs = mapOfMapsErrors({ ...mom, maps: mom.maps.filter((m) => m.id !== 'badge') });
  assert.ok(errs.includes('the map of maps has no badge map'));
});

console.log(`asset-maps: ${n} passed`);
