// Run: npx -y tsx --test apps/console-web/plugins/asset-designer/designer.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DESIGNER_TYPES, DRAFT_KEYS, designerTypes, draftErrors, draftOk, readDraft, slugId, withLabel } from './web/designerModel.ts';

const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../framework/schemas/asset-types.json', import.meta.url)), 'utf8'));
const types = designerTypes(spec.types);
const pattern = spec.envelope.idPattern;

test('offers every covered type the registry has, none of them attachable', () => {
  const registered = DESIGNER_TYPES.filter((t) => spec.types[t]);
  assert.deepEqual(types.map((t) => t.id), registered);
  for (const t of ['nav-menu', 'app-menu', 'context-menu', 'toolbar', 'layout', 'style-theme', 'color-theme']) assert.ok(types.some((o) => o.id === t), t);
  for (const t of types) assert.notEqual(spec.types[t.id].attachable, true);
});

test('a type appears once the registry has it, and never while attachable', () => {
  assert.deepEqual(designerTypes({ drawer: { label: 'Drawer' } }).map((t) => t.id), ['drawer']);
  assert.deepEqual(designerTypes({ drawer: { label: 'Drawer', attachable: true } }), []);
  assert.deepEqual(designerTypes({}), []);
});

test('reads the draft from settings and falls back to the first type', () => {
  const store = { [DRAFT_KEYS.type]: 'toolbar', [DRAFT_KEYS.id]: 'my-bar', [DRAFT_KEYS.label]: 'My bar' };
  assert.deepEqual(readDraft((k) => store[k], types), { type: 'toolbar', id: 'my-bar', label: 'My bar' });
  assert.deepEqual(readDraft(() => null, types), { type: types[0].id, id: '', label: '' });
  assert.equal(readDraft((k) => (k === DRAFT_KEYS.type ? 'clock' : 7), types).type, types[0].id);
});

test('the id follows the label until it is changed by hand', () => {
  let d = withLabel({ type: 'toolbar', id: '', label: '' }, 'Main Toolbar');
  assert.equal(d.id, 'main-toolbar');
  d = withLabel(d, 'Main Toolbar 2');
  assert.equal(d.id, 'main-toolbar-2');
  d = withLabel({ ...d, id: 'custom' }, 'Other');
  assert.equal(d.id, 'custom');
  assert.equal(slugId('  Café — Été! '), 'cafe-ete');
  assert.ok(new RegExp(pattern).test(slugId('x'.repeat(80))));
});

test('errors name the field and clear when the draft is right', () => {
  assert.deepEqual(Object.keys(draftErrors({ type: 'nope', id: '', label: ' ' }, types, pattern)).sort(), ['id', 'label', 'type']);
  assert.ok(draftErrors({ type: 'toolbar', id: 'Bad Id', label: 'x' }, types, pattern).id);
  assert.ok(draftErrors({ type: 'toolbar', id: 'a', label: 'x' }, types, pattern).id);
  assert.ok(draftOk(draftErrors({ type: 'toolbar', id: 'main-toolbar', label: 'Main toolbar' }, types, pattern)));
});
