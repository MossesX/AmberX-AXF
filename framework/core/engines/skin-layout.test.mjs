/**
 * skin-layout@1 test: the ten preset skins read the map of maps, and a skin changes the LAYOUT of the settings page
 * and of a dialog, not only their colours, with no code edit, on its light and its dark side.
 *
 *   npx -y tsx framework/core/engines/skin-layout.test.mjs
 *
 * Runs on the real registries (asset-types.json, token-registry.json), the framework's own assets, the console's
 * mapped screens (console-assets@1) and the ten shipped skins. The layout a skin carries here is data only (its
 * asset's `arrange` field, added to a copy of the shipped file); nothing in any engine or screen is edited for it.
 *
 * Fails when:
 *   - a preset skin does not ship a light and a dark colour theme, or does not reach the settings page and the sample
 *     dialog through the map of maps
 *   - a skin with no `arrange` changes anything (the screens keep their own layout under every skin)
 *   - a skin's `arrange` does not reorder, regroup, retitle and re-flow the settings page, or reorder and re-flow
 *     the dialog, on both sides; or a side's own fields do not win on that side only
 *   - a skin can skin a part or a setting away (every part and every setting is still drawn)
 *   - a skin names something no map lists, a part the asset has not got, or a field that is not a layout field, and
 *     that is not reported
 *   - the skin preview (amberx-skin-preview@1) does not hand a port the arrangement of the skin tried on, or that
 *     cannot be reached by voice
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrameworkMaps } from './asset-maps.mjs';
import { CONSOLE_ASSET_REFS, registerConsoleAssets } from './console-assets.mjs';
import { DEFAULT_SETTINGS_LAYOUT } from './default-settings.mjs';
import { ARRANGE_DEFAULT, SKIN_LAYOUT_CONTRACT, skinArrangeErrors, skinArrangement, skinSettingsArrangement } from './skin-assets.mjs';
import { PRESET_SKINS } from '../amberx-settings.ts';
import { createAmberxShell } from '../amberx-shell.ts';
import { SKIN_ARRANGED, createSkinPreview, skinScreenArrangement } from '../amberx-skins.ts';

const fw = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const assetTypes = read(join(fw, 'schemas', 'asset-types.json')).types;
const tokens = read(join(fw, 'schemas', 'token-registry.json')).tokens;
const all = readdirSync(join(fw, 'assets'), { withFileTypes: true }).filter((d) => d.isDirectory())
  .flatMap((d) => readdirSync(join(fw, 'assets', d.name)).filter((f) => f.endsWith('.json')).map((f) => read(join(fw, 'assets', d.name, f))));
const shipped = (type, id) => all.find((a) => a.type === type && a.id === id) ?? null;
const clone = (v) => JSON.parse(JSON.stringify(v));

let n = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/* ------------------------------------------------------------------ the map of maps the skins read */

const { maps, problems } = createFrameworkMaps({ assetTypes, tokens, assets: all });
const registered = registerConsoleAssets(maps);
const SETTINGS = CONSOLE_ASSET_REFS.settings;
const DIALOG = CONSOLE_ASSET_REFS.skinSample;
const partIds = (ref) => maps.partsOf(ref).map((p) => p.id);
const keysOf = (layout) => layout.sections.flatMap((s) => s.settings).sort();

test('the map of maps is sound and lists the settings page and the sample dialog', () => {
  assert.deepEqual(problems, []);
  assert.equal(registered.ok, true, registered.problems?.join('; '));
  const mom = maps.mapOfMaps().maps.map((m) => m.id);
  for (const id of ['settings-page', 'dialog', 'token']) assert.ok(mom.includes(id), id);
  assert.ok(maps.has(SETTINGS) && maps.has(DIALOG));
  assert.deepEqual([SKIN_ARRANGED.settings, SKIN_ARRANGED.dialog], [SETTINGS, DIALOG]);
});

/* ------------------------------------------------------------------ the ten skins, each with a layout of its own (data only) */

const SIDES = ['light', 'dark'];
const sectionIds = DEFAULT_SETTINGS_LAYOUT.sections.map((s) => s.id);
const dialogParts = partIds(DIALOG);

/** A layout for skin number i: sections and dialog parts turned round by i, a section of its own for the light / dark switch, a dark side of its own. */
function arrangeFor(i) {
  const turn = (list, by) => [...list.slice(by % list.length), ...list.slice(0, by % list.length)];
  return {
    [SETTINGS]: {
      title: `Settings, laid out by skin ${i + 1}`,
      sections: [{ id: 'mode', label: 'Light or dark', settings: ['appearance.mode'] }, ...turn(sectionIds, i).map((id) => ({ id }))],
      order: ['close', 'heading'],
      direction: i % 2 ? 'row' : 'column', align: 'start', columns: 1,
      schemes: { dark: { columns: (i % 3) + 2, align: 'center' } },
    },
    [DIALOG]: {
      order: turn(dialogParts, i + 1),
      direction: 'row', align: 'between',
      schemes: { light: { direction: 'column' } },
    },
  };
}

test('there are twenty-five preset skins and each ships a light and a dark colour theme', () => {
  assert.equal(PRESET_SKINS.length, 25);
  for (const id of PRESET_SKINS) {
    const skin = shipped('skin', id);
    assert.ok(skin, `skin ${id} ships`);
    for (const side of SIDES) {
      const theme = shipped('color-theme', skin.data.colorThemes?.[side]);
      assert.ok(theme, `${id}: a ${side} colour theme ships`);
      assert.equal(theme.data.scheme, side, `${id}: its ${side} theme is a ${side} one`);
    }
  }
});

test('a shipped skin with no arrange leaves both screens as their assets lay them out, on both sides', () => {
  for (const id of PRESET_SKINS) {
    const skin = shipped('skin', id);
    assert.deepEqual(skinArrangeErrors(maps, skin), [], id);
    for (const side of SIDES) {
      const s = skinSettingsArrangement(maps, skin, SETTINGS, side);
      assert.deepEqual(s.layout, DEFAULT_SETTINGS_LAYOUT, `${id} ${side}`);
      assert.equal(s.arrangement.skinned, false);
      const d = skinArrangement(maps, skin, DIALOG, side);
      assert.equal(d.$axf, SKIN_LAYOUT_CONTRACT);
      assert.deepEqual(d.order, dialogParts);
      assert.deepEqual({ direction: d.direction, align: d.align, columns: d.columns }, { ...ARRANGE_DEFAULT });
      assert.equal(d.skinned, false);
    }
  }
});

test('every skin rearranges the settings page and the dialog through the map of maps, in light and in dark', () => {
  PRESET_SKINS.forEach((id, i) => {
    const skin = clone(shipped('skin', id));
    skin.data.arrange = arrangeFor(i); // data only: the asset changes, no engine or screen does
    assert.deepEqual(skinArrangeErrors(maps, skin), [], id);
    for (const side of SIDES) {
      const at = `${id} ${side}`;
      const { layout, arrangement } = skinSettingsArrangement(maps, skin, SETTINGS, side);
      assert.equal(layout.title, `Settings, laid out by skin ${i + 1}`, at);
      assert.deepEqual(layout.sections.map((s) => s.id), ['mode', ...sectionIds.slice(i % sectionIds.length), ...sectionIds.slice(0, i % sectionIds.length)], at);
      assert.deepEqual(layout.sections[0].settings, ['appearance.mode'], `${at}: the light / dark switch has a section of its own`);
      assert.deepEqual(layout.sections.find((s) => s.id === 'appearance').settings, ['appearance.skin'], `${at}: and left Appearance`);
      assert.deepEqual(keysOf(layout), keysOf(DEFAULT_SETTINGS_LAYOUT), `${at}: every setting is still on the page, once`);
      assert.deepEqual(arrangement.order.slice(0, 2), ['close', 'heading'], at);
      assert.deepEqual([...arrangement.order].sort(), partIds(SETTINGS).sort(), `${at}: no part is skinned away`);
      assert.equal(arrangement.direction, i % 2 ? 'row' : 'column', at);
      assert.equal(arrangement.align, side === 'dark' ? 'center' : 'start', at);
      assert.equal(arrangement.columns, side === 'dark' ? (i % 3) + 2 : 1, `${at}: the dark side's own columns win there only`);
      assert.equal(arrangement.skinned, true, at);

      const d = skinArrangement(maps, skin, DIALOG, side);
      const turned = [...dialogParts.slice((i + 1) % dialogParts.length), ...dialogParts.slice(0, (i + 1) % dialogParts.length)];
      assert.deepEqual(d.order, turned, at);
      assert.equal(d.direction, side === 'light' ? 'column' : 'row', `${at}: the light side's own direction wins there only`);
      assert.equal(d.align, 'between', at);
      assert.equal(d.skinned, true, at);
    }
  });
});

test('two skins lay the same screen out differently: the layout is the skin\'s, not the code\'s', () => {
  const layouts = PRESET_SKINS.map((id, i) => {
    const skin = clone(shipped('skin', id));
    skin.data.arrange = arrangeFor(i);
    return JSON.stringify(skinSettingsArrangement(maps, skin, SETTINGS, 'dark').layout.sections.map((s) => s.id));
  });
  assert.ok(new Set(layouts).size >= sectionIds.length, 'the section orders differ between skins');
});

test('a skin can never skin a part or a setting away', () => {
  const skin = clone(shipped('skin', PRESET_SKINS[0]));
  skin.data.arrange = {
    [SETTINGS]: { sections: [{ id: 'about', settings: ['about.name'] }], order: ['more'] },
    [DIALOG]: { order: ['primary'] },
  };
  const { layout, arrangement } = skinSettingsArrangement(maps, skin, SETTINGS, 'light');
  assert.equal(layout.sections[0].id, 'about');
  assert.deepEqual(keysOf(layout), keysOf(DEFAULT_SETTINGS_LAYOUT), 'Reset, Appearance and the rest are put back');
  assert.ok(layout.sections.some((s) => s.settings.includes('reset')));
  assert.deepEqual([...arrangement.order].sort(), partIds(SETTINGS).sort());
  const d = skinArrangement(maps, skin, DIALOG, 'dark');
  assert.equal(d.order[0], 'primary');
  assert.deepEqual([...d.order].sort(), [...dialogParts].sort());
});

test('what a skin may not do is reported, and ignored when it is drawn', () => {
  const skin = clone(shipped('skin', PRESET_SKINS[1]));
  skin.data.arrange = {
    'dialog:nobody.dialog': { order: ['x'] },
    'galaxy:thing': {},
    'token:--fx-accent': { order: [] },
    [DIALOG]: { order: ['heading', 'nope'], direction: 'diagonal', columns: 9, sections: [{ id: 'x' }], colour: 'red', schemes: { dusk: {}, dark: { align: 'sideways', schemes: {} } } },
    [SETTINGS]: { sections: [{ id: 'brand-new' }, { id: 'about', settings: ['made.up'] }], title: '' },
  };
  const errs = skinArrangeErrors(maps, skin).join('\n');
  for (const words of [
    'not in the dialog map', 'no galaxy map in the map of maps', 'a token is set by a theme', '"nope", which is not a part',
    'direction is column or row', 'columns is a whole number', 'sections is for a settings page only', '"colour" is not a layout field',
    'schemes.dusk is not a side', 'align is stretch', '"schemes" is not a layout field', 'section "brand-new" is new, so it needs a label',
    '"made.up", which is not a setting', 'title is plain words',
  ]) assert.ok(errs.includes(words), `reported: ${words}\n${errs}`);
  const d = skinArrangement(maps, skin, DIALOG, 'dark');
  assert.equal(d.order[0], 'heading');
  assert.deepEqual({ direction: d.direction, align: d.align, columns: d.columns }, { ...ARRANGE_DEFAULT }, 'the unsound fields fall back');
  assert.deepEqual(skinSettingsArrangement(maps, skin, SETTINGS, 'light').layout, DEFAULT_SETTINGS_LAYOUT, 'a broken section list gives the page its own layout');
  assert.equal(skinArrangement(maps, skin, 'dialog:nobody.dialog', 'light'), null);
  assert.equal(skinSettingsArrangement(maps, skin, DIALOG, 'light'), null, 'only a settings page has sections');
});

test('a renamed part still answers to the old id a skin names', () => {
  const local = createFrameworkMaps({ assetTypes, tokens }).maps;
  const entry = { map: 'dialog', id: 'amberx.rename-probe', label: 'Probe', owner: 'shell', parts: [{ id: 'title', label: 'Title', control: 'heading' }, { id: 'ok', label: 'OK', control: 'button' }] };
  assert.ok(local.register(entry).ok);
  assert.ok(local.register({ ...entry, parts: [{ id: 'heading', label: 'Title', control: 'heading', was: ['title'] }, entry.parts[1]] }).ok);
  const skin = { data: { arrange: { 'dialog:amberx.rename-probe': { order: ['ok', 'title'] } } } };
  assert.deepEqual(skinArrangeErrors(local, skin), []);
  assert.deepEqual(skinArrangement(local, skin, 'dialog:amberx.rename-probe', 'dark').order, ['ok', 'heading']);
});

/* ------------------------------------------------------------------ the skin preview hands a port the arrangement, by voice too */

test('the skin preview gives both sides of the tried-on skin\'s layout, reached by voice', async () => {
  const withLayout = new Map(PRESET_SKINS.map((id, i) => { const s = clone(shipped('skin', id)); s.data.arrange = arrangeFor(i); return [id, s]; }));
  const assets = (type, id) => (type === 'skin' && withLayout.has(id) ? withLayout.get(id) : shipped(type, id));
  const shell = createAmberxShell();
  const preview = createSkinPreview({ shell, assets, maps });
  assert.deepEqual(preview.skins().map((s) => s.id), [...PRESET_SKINS]);
  await shell.voice('preview the meadow skin');
  const at = PRESET_SKINS.indexOf('meadow');
  const view = await preview.view();
  assert.equal(view.screen?.skin.id, 'meadow');
  const { light, dark } = view.screen.arrange;
  assert.deepEqual(light.problems, []);
  assert.equal(light.settings.layout.title, `Settings, laid out by skin ${at + 1}`);
  assert.equal(dark.settings.arrangement.columns, (at % 3) + 2);
  assert.equal(light.settings.arrangement.columns, 1);
  assert.equal(light.dialog.direction, 'column');
  assert.equal(dark.dialog.direction, 'row');
  assert.deepEqual(skinScreenArrangement(maps, withLayout.get('meadow'), 'dark'), dark);
  await shell.voice('next skin');
  const next = (await preview.view()).screen;
  assert.equal(next.skin.id, PRESET_SKINS[at + 1]);
  assert.equal(next.arrange.light.settings.layout.title, `Settings, laid out by skin ${at + 2}`);
  // no maps handed in: no arrangement, nothing breaks
  const bare = createSkinPreview({ shell: createAmberxShell(), assets });
  await bare.view();
  assert.equal(bare.skins().length, 25);
});

for (const [name, fn] of tests) { await fn(); n++; console.log(`ok ${n} ${name}`); }
console.log(`skin-layout: ${n} passed`);
