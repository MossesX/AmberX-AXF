/**
 * console-assets@1 test: every screen of the new console is a mapped asset, in its type's map, and the settings
 * screen is built from its asset. Runs on the real registries (asset-types.json, token-registry.json).
 *   node framework/core/engines/console-assets.test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrameworkMaps, skinRead, skinRefErrors } from './asset-maps.mjs';
import { APP_SETTINGS_LAYOUT, CONSOLE_ASSET_REFS, consoleAsset, consoleAssetEntries, fillText, registerConsoleAssets, settingsLayoutOf, settingsPartId } from './console-assets.mjs';

const fw = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const assetTypes = read(join(fw, 'schemas', 'asset-types.json')).types;
const tokens = read(join(fw, 'schemas', 'token-registry.json')).tokens;

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };

const { maps } = createFrameworkMaps({ assetTypes, tokens });
const reg = registerConsoleAssets(maps);

test('every console asset registers with no problems, and the set stays sound', () => {
  assert.deepEqual(reg.problems, []);
  assert.equal(reg.ok, true);
  assert.deepEqual(maps.check(), []);
});

test('every ref the console names is in a map a skin reads', () => {
  assert.deepEqual(skinRefErrors(maps, Object.values(CONSOLE_ASSET_REFS)), []);
  const read = skinRead(maps, { tokens: false });
  for (const ref of Object.values(CONSOLE_ASSET_REFS)) {
    const [map] = ref.split(':');
    assert.ok(read.read[map].some((e) => e.ref === ref), ref);
  }
});

test('the screens the step names are each an asset of their own type', () => {
  const want = {
    desktop: 'page', window: 'page', comingSoon: 'page', skinPreview: 'page', landing: 'page', sandbox: 'page',
    sandboxReview: 'page', settings: 'settings-page', dock: 'toolbar', skinSample: 'dialog', toast: 'popup',
  };
  for (const [k, map] of Object.entries(want)) assert.equal(CONSOLE_ASSET_REFS[k].split(':')[0], map, k);
});

test('icons and badges are held, never parts', () => {
  for (const e of consoleAssetEntries()) {
    for (const p of e.parts ?? []) assert.ok(!['icon', 'badge', 'banner', 'dialog', 'popup'].includes(p.control ?? ''), `${e.id}#${p.id}`);
  }
  assert.ok(maps.get(CONSOLE_ASSET_REFS.dock).holds.includes(CONSOLE_ASSET_REFS.dockDot));
  assert.ok(maps.get(CONSOLE_ASSET_REFS.desktop).holds.includes(CONSOLE_ASSET_REFS.tileArt));
});

test('every held asset and every "in" points at an asset that is mapped', () => {
  for (const e of consoleAssetEntries()) {
    for (const h of e.holds ?? []) assert.ok(maps.has(h), `${e.id} holds ${h}`);
    if (e.in) assert.ok(maps.has(e.in), `${e.id} in ${e.in}`);
  }
});

test('the settings page lists every section and setting of its layout as a part', () => {
  const parts = maps.partsOf(CONSOLE_ASSET_REFS.settings).map((p) => p.id);
  for (const s of APP_SETTINGS_LAYOUT.sections) {
    assert.ok(parts.includes(s.id), s.id);
    for (const k of s.settings) assert.ok(parts.includes(settingsPartId(s.id, k)), k);
  }
  assert.deepEqual(consoleAsset(CONSOLE_ASSET_REFS.settings).meta.layout.sections.map((s) => s.id), ['appearance', 'notifications', 'about', 'reset']);
});

test('a settings layout from an asset is checked: unknown keys dropped, a left-out key kept, a broken one falls back', () => {
  const keys = ['appearance.skin', 'appearance.mode', 'reset'];
  const moved = settingsLayoutOf({ sections: [{ id: 'look', label: 'Look', settings: ['appearance.mode', 'nope'] }] }, keys);
  assert.deepEqual(moved.sections, [
    { id: 'look', label: 'Look', settings: ['appearance.mode'] },
    { id: 'appearance', label: 'Appearance', settings: ['appearance.skin'] },
    { id: 'reset', label: 'Reset', settings: ['reset'] },
  ]);
  assert.equal(settingsLayoutOf({ sections: [{ id: 'Bad Id', label: 'x' }] }, keys), APP_SETTINGS_LAYOUT);
  assert.equal(settingsLayoutOf(null, keys), APP_SETTINGS_LAYOUT);
  assert.equal(settingsLayoutOf({ sections: [], text: { reset: { label: 'Reset' } } }, keys), APP_SETTINGS_LAYOUT);
  const renamed = settingsLayoutOf({ sections: APP_SETTINGS_LAYOUT.sections, text: { reset: { label: 'Start over' } } }, keys);
  assert.equal(renamed.text.reset.label, 'Start over');
  assert.equal(renamed.text.reset.hint, APP_SETTINGS_LAYOUT.text.reset.hint);
});

test('words fill in the app name and leave unknown names alone', () => {
  assert.equal(fillText('{app} settings', { app: 'Notes' }), 'Notes settings');
  assert.equal(fillText('{who} is {app}', { app: 'Notes' }), '{who} is Notes');
});

test('the entries handed out are copies', () => {
  const a = consoleAssetEntries();
  a[0].label = 'changed';
  assert.notEqual(consoleAssetEntries()[0].label, 'changed');
});

test('registering again by the same owner replaces in place (hot reload)', () => {
  const again = registerConsoleAssets(maps);
  assert.equal(again.ok, true);
  assert.deepEqual(maps.check(), []);
});

console.log(`console-assets@1: ${n} checks`);
