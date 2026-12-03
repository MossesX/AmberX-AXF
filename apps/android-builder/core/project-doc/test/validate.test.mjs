// Validation: the schema is portable and enforced, and cross-part rules catch what a schema cannot.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  projectDocSchema, SCHEMA_VERSION, createProjectDoc, setAt,
  validateProjectDoc, validateSchema, unsupportedKeywords, assertProjectDoc, isValidProjectDoc, ProjectDocError,
} from '../index.mjs';

const NOW = '2026-12-03T12:00:00.000Z';
const make = (boilerplate = 'chat-social') => createProjectDoc({ name: 'Family Tracker', packageName: 'org.family.tracker', boilerplate, now: NOW });
const errorsOf = (mutate, boilerplate) => {
  const doc = make(boilerplate);
  mutate(doc);
  return validateProjectDoc(doc).errors.map((e) => `${e.path}: ${e.message}`);
};
const expectError = (mutate, pattern, boilerplate) => {
  const errors = errorsOf(mutate, boilerplate);
  assert.ok(errors.some((e) => pattern.test(e)), `expected ${pattern} in:\n${errors.join('\n') || '(no errors)'}`);
};

test('the schema uses only supported keywords, is plain JSON, and every $ref resolves', () => {
  assert.deepEqual(unsupportedKeywords(projectDocSchema), []);
  assert.deepEqual(JSON.parse(JSON.stringify(projectDocSchema)), projectDocSchema);
  const refs = JSON.stringify(projectDocSchema).match(/"#\/\$defs\/[a-zA-Z]+"/g).map((r) => r.slice(9, -1));
  for (const name of refs) assert.ok(projectDocSchema.$defs[name], name);
  assert.deepEqual(unsupportedKeywords({ type: 'object', properties: { a: { format: 'email' } }, allOf: [] }).sort(), ['allOf', 'format']);
  assert.equal(projectDocSchema.properties.schemaVersion.const, SCHEMA_VERSION);
});

test('the schema names every part of the version-1 contract', () => {
  const p = projectDocSchema.properties;
  for (const key of ['schemaVersion', 'id', 'name', 'packageName', 'boilerplate', 'template', 'theme', 'themeMode', 'shell', 'screens', 'features', 'data', 'overrides', 'locks', 'rollHistory', 'snapshots', 'aiUsage']) {
    assert.ok(projectDocSchema.required.includes(key), key);
  }
  assert.deepEqual(Object.keys(p.theme.properties), ['fonts', 'colors', 'fontColors', 'colorCount', 'wildness', 'contrast', 'logo']);
  assert.deepEqual(p.themeMode.enum, ['full-changer', 'light-dark']);
  assert.deepEqual(Object.keys(p.shell.properties), ['appMenu', 'nav', 'toolbars', 'dataViews', 'settings', 'animations']);
  assert.deepEqual(p.shell.properties.nav.properties.kind.enum, ['bottom', 'drawer', 'rail', 'tabs', 'none']);
  assert.deepEqual(projectDocSchema.$defs.toolbar.properties.place.enum, ['top', 'bottom', 'floating']);
  assert.deepEqual(projectDocSchema.$defs.dataView.properties.kind.enum, ['list', 'grid', 'cards', 'map', 'chart', 'detail']);
  assert.deepEqual(p.shell.properties.animations.properties.transition.enum, ['fade', 'slide', 'shared-axis']);
  assert.deepEqual(Object.keys(p.shell.properties.animations.properties), ['transition', 'listItems', 'buttons', 'speed', 'respectReduceMotion']);
  assert.equal(projectDocSchema.$defs.settingItem.oneOf.length, 5);
});

test('non-documents are rejected without throwing', () => {
  for (const bad of [null, undefined, 42, 'doc', [], {}]) assert.equal(isValidProjectDoc(bad), false);
  assert.match(validateProjectDoc(null).errors[0].message, /must be object, got null/);
  assert.ok(validateProjectDoc({}).errors.some((e) => e.path === 'schemaVersion' && e.keyword === 'required'));
});

test('structure: required, unknown, type, enum, pattern and range errors carry exact paths', () => {
  expectError((d) => { delete d.shell.nav; }, /^shell\.nav: is required/);
  expectError((d) => { d.surprise = 1; }, /^surprise: is not a known property/);
  expectError((d) => { d.shell.nav.kind = 'sidebar'; }, /^shell\.nav\.kind: must be one of "bottom", "drawer", "rail", "tabs", "none"/);
  expectError((d) => { d.themeMode = 'dark'; }, /^themeMode: must be one of/);
  expectError((d) => { d.boilerplate = 'game'; }, /^boilerplate: must be one of/);
  expectError((d) => { d.schemaVersion = 2; }, /^schemaVersion: must be 1, got 2/);
  expectError((d) => { d.id = 'Family Tracker'; }, /^id: .*does not match/);
  expectError((d) => { d.name = ''; }, /^name: must not be empty/);
  expectError((d) => { d.packageName = 'tracker'; }, /^packageName: /);
  expectError((d) => { d.packageName = 'com.new.app'; }, /^packageName: segment "new" is a reserved Java keyword/);
  expectError((d) => { d.theme.colors.primary = 'red'; }, /^theme\.colors\.primary: /);
  expectError((d) => { d.theme.wildness = 101; }, /^theme\.wildness: must be at most 100/);
  expectError((d) => { d.theme.colorCount = 2.5; }, /^theme\.colorCount: must be integer/);
  expectError((d) => { d.theme.colorCount = 0; }, /^theme\.colorCount: must be at least 1/);
  expectError((d) => { d.theme.wildness = NaN; }, /^theme\.wildness: must be integer/);
  expectError((d) => { d.shell.toolbars[0].place = 'left'; }, /^shell\.toolbars\[0\]\.place: /);
  expectError((d) => { d.shell.dataViews[1].kind = 'table'; }, /^shell\.dataViews\[1\]\.kind: /);
  expectError((d) => { d.shell.animations.transition = 'zoom'; }, /^shell\.animations\.transition: /);
  expectError((d) => { d.shell.animations.respectReduceMotion = 'yes'; }, /^shell\.animations\.respectReduceMotion: must be boolean/);
  expectError((d) => { d.screens = []; }, /^screens: must have at least 1 item/);
  expectError((d) => { d.features = [{ id: 'notepad' }]; }, /^features\[0\]\.config: is required/);
  expectError((d) => { d.createdAt = 'yesterday'; }, /^createdAt: /);
  expectError((d) => { d.extensions = { 'my-plugin': 5 }; }, /^extensions\.my-plugin: must be object/);
  assert.deepEqual(errorsOf((d) => { d.template = null; d.boilerplate = null; d.extensions = { 'my-plugin': { any: [1] } }; }), []);
});

test('settings items: each of the five types is checked against its own shape', () => {
  const items = (d) => d.shell.settings.sections[0].items;
  expectError((d) => { items(d).push({ type: 'checkbox', id: 'x', label: 'X' }); }, /items\[2\]\.type: must be one of "toggle", "choice", "text", "slider", "link"; got "checkbox"/);
  expectError((d) => { items(d).push({ type: 'toggle', id: 'x', label: 'X', default: 'on' }); }, /items\[2\]\.default: must be boolean/);
  expectError((d) => { items(d).push({ type: 'toggle', id: 'x', label: 'X', default: true, min: 1 }); }, /items\[2\]\.min: is not a known property/);
  expectError((d) => { items(d).push({ type: 'choice', id: 'x', label: 'X', options: [{ value: 'a', label: 'A' }], default: 'a' }); }, /options: must have at least 2/);
  expectError((d) => { items(d)[0].default = 'sepia'; }, /items\[0\]\.default: "sepia" is not one of the options/);
  expectError((d) => { items(d)[0].options[1].value = 'system'; }, /options: option values must be unique/);
  expectError((d) => { items(d)[1].default = 500; }, /items\[1\]\.default: must be between 85 and 130/);
  expectError((d) => { items(d)[1].min = 200; }, /items\[1\]\.max: must be greater than min/);
  expectError((d) => { items(d).push({ type: 'text', id: 'x', label: 'X', default: 'toolong', maxLength: 3 }); }, /default: is longer than maxLength/);
  expectError((d) => { items(d).push({ type: 'link', id: 'x', label: 'X', action: { type: 'open-url' } }); }, /action\.target: is required for a "open-url" action/);
  expectError((d) => { d.shell.settings.sections[1].items.push({ type: 'toggle', id: 'text-size', label: 'Dup', default: true }); }, /duplicate setting id "text-size"/);
  assert.deepEqual(errorsOf((d) => {
    items(d).push({ type: 'link', id: 'privacy', label: 'Privacy policy', description: 'Opens in your browser', action: { type: 'open-url', target: 'https://example.org/privacy' } });
  }), []);
});

test('references between parts must resolve', () => {
  expectError((d) => { d.shell.nav.items[0].screen = 'nowhere'; }, /^shell\.nav\.items\[0\]\.screen: screen "nowhere" does not exist/);
  expectError((d) => { d.shell.toolbars[0].screen = 'nowhere'; }, /^shell\.toolbars\[0\]\.screen: screen "nowhere" does not exist/);
  expectError((d) => { d.shell.toolbars[1].items[0].action.target = 'nowhere'; }, /^shell\.toolbars\[1\]\.items\[0\]\.action\.target: screen "nowhere"/);
  expectError((d) => { d.shell.appMenu.items[0].action = { type: 'navigate' }; }, /^shell\.appMenu\.items\[0\]\.action\.target: is required/);
  expectError((d) => { d.shell.dataViews[0].screen = 'nowhere'; }, /^shell\.dataViews\[0\]\.screen: /);
  expectError((d) => { d.shell.dataViews[0].region = 'sidebar'; }, /^shell\.dataViews\[0\]\.region: screen "chats" has no region "sidebar"/);
  expectError((d) => { d.shell.dataViews[0].source = 'nothing'; }, /^shell\.dataViews\[0\]\.source: data source "nothing" does not exist/);
  expectError((d) => { d.data.sources[0].kind = 'feature'; }, /^data\.sources\[0\]\.featureId: is required/);
  expectError((d) => { d.data.sources[0].kind = 'feature'; d.data.sources[0].featureId = 'gps-tracker'; }, /feature "gps-tracker" is not in the project/);
  expectError((d) => { d.data.sources[0].kind = 'remote'; }, /^data\.sources\[0\]\.url: is required/);
  assert.deepEqual(errorsOf((d) => {
    d.features.push({ id: 'gps-tracker', config: {} });
    d.data.sources[0].kind = 'feature'; d.data.sources[0].featureId = 'gps-tracker';
    d.shell.toolbars.push({ id: 'all', screen: '*', place: 'bottom', items: [] });
  }), []);
});

test('ids are unique within their collection', () => {
  expectError((d) => { d.screens.push({ ...d.screens[0] }); }, /^screens\[5\]\.id: duplicate screen id "chats"/);
  expectError((d) => { d.features.push({ id: 'a', config: {} }, { id: 'a', config: {} }); }, /duplicate feature id "a"/);
  expectError((d) => { d.data.sources.push({ ...d.data.sources[0] }); }, /duplicate data source id/);
  expectError((d) => { d.shell.nav.items.push({ ...d.shell.nav.items[0] }); }, /duplicate navigation item id/);
  expectError((d) => { d.shell.toolbars.push({ ...d.shell.toolbars[0] }); }, /duplicate toolbar id/);
  expectError((d) => { d.shell.dataViews.push({ ...d.shell.dataViews[0] }); }, /duplicate data view id/);
  expectError((d) => { d.shell.appMenu.items.push({ ...d.shell.appMenu.items[0] }); }, /duplicate item id/);
  expectError((d) => { d.screens[0].regions = ['main', 'main']; }, /regions must be unique/);
  expectError((d) => { d.data.sources[0].fields.push({ ...d.data.sources[0].fields[0] }); }, /field names must be unique/);
});

test('overrides, locks, roll history, snapshots and AI usage', () => {
  const file = { content: 'x', baseHash: 'abc', updatedAt: NOW };
  assert.deepEqual(errorsOf((d) => { d.overrides.files['app/src/main/res/values/strings.xml'] = file; }), []);
  for (const bad of ['/etc/passwd', '../outside.kt', 'app/../../x', 'app//x', './x', 'app\\x', 'app/']) {
    assert.notDeepEqual(errorsOf((d) => { d.overrides.files[bad] = file; }), [], bad);
  }
  expectError((d) => { d.overrides.files['a.kt'] = { content: 'x' }; }, /^overrides\.files\.a\.kt\.baseHash: is required/);

  expectError((d) => { d.locks = ['theme.nope']; }, /^locks\[0\]: "theme.nope" is not a known part/);
  expectError((d) => { d.locks = ['theme', 'theme']; }, /^locks: locks must be unique/);

  const roll = { id: 'r1', at: NOW, parts: ['theme.colors'], seed: 'abc', before: { 'theme.colors': {} }, after: { 'theme.colors': {} } };
  assert.deepEqual(errorsOf((d) => { d.locks = ['theme.fonts', 'shell']; d.rollHistory = [roll]; }), []);
  expectError((d) => { d.rollHistory = [{ ...roll, parts: ['colors'] }]; }, /^rollHistory\[0\]\.parts\[0\]: "colors" is not a known part/);
  expectError((d) => { d.rollHistory = [{ ...roll, after: { features: [] } }]; }, /^rollHistory\[0\]\.after\.features: /);
  expectError((d) => { d.rollHistory = [roll, roll]; }, /duplicate roll id/);

  const snap = (doc) => ({ id: 's1', name: 'Before roll', at: NOW, doc });
  assert.deepEqual(errorsOf((d) => { d.snapshots = [snap(make())]; }), []);
  expectError((d) => { const inner = make(); inner.shell.nav.kind = 'x'; d.snapshots = [snap(inner)]; }, /^snapshots\[0\]\.doc\.shell\.nav\.kind: /);
  expectError((d) => { d.snapshots = [snap({})]; }, /^snapshots\[0\]\.doc\.schemaVersion: is required/);
  expectError((d) => { const inner = make(); inner.snapshots = [snap(make())]; d.snapshots = [snap(inner)]; }, /a snapshot must not contain snapshots/);

  const event = { at: NOW, userId: 'u1', kind: 'full-build', model: 'claude-fable-5-2', inputTokens: 100, outputTokens: 50 };
  assert.deepEqual(errorsOf((d) => { d.aiUsage = { totals: { requests: 3, inputTokens: 900, outputTokens: 50 }, events: [event] }; }), []);
  expectError((d) => { d.aiUsage.events = [event]; }, /^aiUsage\.totals: totals are lower than the recorded events/);
  expectError((d) => { d.aiUsage.events = [{ ...event, kind: 'chat' }]; }, /^aiUsage\.events\[0\]\.kind: /);
  expectError((d) => { d.aiUsage.totals.requests = -1; }, /^aiUsage\.totals\.requests: must be at least 0/);
});

test('warnings advise without failing the document', () => {
  const doc = createProjectDoc({ name: 'Demo', boilerplate: 'chat-social' });
  doc.shell.nav.items = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, label: id, icon: 'star', screen: 'chats' }));
  doc.screens = doc.screens.filter((s) => s.kind !== 'settings');
  let result = validateProjectDoc(doc);
  assert.equal(result.ok, true);
  const text = result.warnings.map((w) => `${w.path}: ${w.message}`).join('\n');
  assert.match(text, /packageName: com\.example/);
  assert.match(text, /bottom bar shows at most 5/);
  assert.match(text, /no screen of kind "settings"/);
  doc.shell.nav.items = [];
  result = validateProjectDoc(doc);
  assert.ok(result.ok && result.warnings.some((w) => /navigation kind "bottom" has no items/.test(w.message)));
});

test('assertProjectDoc returns a valid document and throws a readable error for an invalid one', () => {
  const doc = make();
  assert.equal(assertProjectDoc(doc), doc);
  const bad = make();
  setAt(bad, 'shell.nav.kind', 'sidebar');
  delete bad.theme.logo;
  assert.throws(() => assertProjectDoc(bad), (e) => {
    assert.ok(e instanceof ProjectDocError);
    assert.equal(e.errors.length, 2);
    assert.match(e.message, /Invalid project document:\n {2}theme\.logo: is required\n {2}shell\.nav\.kind: must be one of/);
    return true;
  });
});

test('validateSchema: oneOf without a discriminator, nullable types and key rules', () => {
  const schema = { oneOf: [{ type: 'string', maxLength: 2 }, { type: 'integer' }] };
  assert.deepEqual(validateSchema(schema, 'ab'), []);
  assert.deepEqual(validateSchema(schema, 7), []);
  assert.match(validateSchema(schema, 'abc')[0].message, /matched 0/);
  assert.deepEqual(validateSchema({ type: ['string', 'null'], pattern: '^a' }, null), []);
  assert.equal(validateSchema({ type: ['string', 'null'], pattern: '^a' }, 'b').length, 1);
  assert.equal(validateSchema({ type: 'object', propertyNames: { pattern: '^[a-z]+$' } }, { ok: 1, 'Not-Ok': 2 })[0].keyword, 'propertyNames');
  assert.throws(() => validateSchema({ $ref: 'https://elsewhere/schema' }, 1), /only local references/);
});
