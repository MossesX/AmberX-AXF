// Defaults per boilerplate: every boilerplate yields a complete, valid document with a usable shell.
// Run: node --test apps/android-builder/core/project-doc/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOILERPLATES, NAV_KINDS, SCHEMA_VERSION, SETTING_TYPES,
  createProjectDoc, defaultsFor, defaultShell, defaultTheme, monogram, slugify, defaultPackageName,
  validateProjectDoc, FALLBACK_BOILERPLATE,
} from '../index.mjs';

const NOW = '2026-12-03T12:00:00.000Z';
const make = (boilerplate, extra = {}) => createProjectDoc({ name: 'Family Tracker', boilerplate, now: NOW, ...extra });

const EXPECTED_NAV = {
  basic: 'none', tabbed: 'tabs', drawer: 'drawer', 'chat-social': 'bottom',
  'map-centric': 'bottom', 'media-recorder': 'bottom', dashboard: 'rail',
};
const EXPECTED_START = {
  basic: 'home', tabbed: 'home', drawer: 'home', 'chat-social': 'chats',
  'map-centric': 'map', 'media-recorder': 'record', dashboard: 'overview',
};

test('there are defaults for exactly the seven boilerplates', () => {
  assert.deepEqual([...BOILERPLATES].sort(), Object.keys(EXPECTED_NAV).sort());
});

for (const boilerplate of BOILERPLATES) {
  test(`${boilerplate}: the default document is valid with no warnings beyond the package name`, () => {
    const doc = make(boilerplate);
    const result = validateProjectDoc(doc);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings.map((w) => w.path), ['packageName']);
    assert.equal(doc.schemaVersion, SCHEMA_VERSION);
    assert.equal(doc.boilerplate, boilerplate);
    assert.equal(doc.id, 'family-tracker');
    assert.equal(doc.packageName, 'com.example.familytracker');
    assert.equal(doc.theme.logo.text, 'FT');
    assert.equal(doc.createdAt, NOW);
  });

  test(`${boilerplate}: the shell has its navigation, a start screen and a reachable Settings screen`, () => {
    const { shell, screens } = make(boilerplate);
    assert.equal(shell.nav.kind, EXPECTED_NAV[boilerplate]);
    assert.equal(screens[0].id, EXPECTED_START[boilerplate]);
    if (shell.nav.kind === 'none') assert.equal(shell.nav.items.length, 0);
    else {
      assert.ok(shell.nav.items.length >= 2 && shell.nav.items.length <= 5);
      assert.equal(shell.nav.items[0].screen, screens[0].id, 'navigation opens on the start screen');
    }
    assert.equal(screens.filter((s) => s.kind === 'settings').length, 1);
    assert.ok(shell.appMenu.items.some((i) => i.action.type === 'open-settings'), 'app menu opens Settings');
    assert.ok(shell.appMenu.items.some((i) => i.action.type === 'about'));
  });

  test(`${boilerplate}: every content screen has a top toolbar and shows data`, () => {
    const { shell, screens } = make(boilerplate);
    const withData = new Set(shell.dataViews.map((v) => v.screen));
    const withTopBar = new Set(shell.toolbars.filter((t) => t.place === 'top').map((t) => t.screen));
    for (const screen of screens.filter((s) => s.kind !== 'settings')) {
      assert.ok(withData.has(screen.id), `${screen.id} shows a data view`);
      assert.ok(withTopBar.has(screen.id) || screen.kind === 'profile', `${screen.id} has a top toolbar`);
    }
    const used = new Set(shell.dataViews.map((v) => v.source));
    for (const source of make(boilerplate).data.sources) assert.ok(used.has(source.id), `source ${source.id} is displayed`);
  });

  test(`${boilerplate}: settings have Appearance, Notifications and About, and animations respect reduce-motion`, () => {
    const { shell } = make(boilerplate);
    const ids = shell.settings.sections.map((s) => s.id);
    assert.equal(ids[0], 'appearance');
    assert.equal(ids.at(-1), 'about');
    assert.ok(ids.includes('notifications'));
    for (const section of shell.settings.sections) assert.ok(section.items.length > 0, `${section.id} is not empty`);
    assert.equal(shell.animations.respectReduceMotion, true);
    assert.equal(shell.animations.speed, 'normal');
  });

  test(`${boilerplate}: defaults are fresh copies, never shared between documents`, () => {
    const a = make(boilerplate);
    const b = make(boilerplate);
    a.shell.nav.items.push({ id: 'x', label: 'X', icon: 'x', screen: 'settings' });
    a.shell.settings.sections[0].items.length = 0;
    a.screens[0].regions.push('extra');
    a.data.sources[0].fields.length = 0;
    assert.deepEqual(b, make(boilerplate));
    assert.deepEqual(defaultShell(boilerplate), b.shell);
  });
}

test('the boilerplates differ where it matters: all five navigation kinds and every data view kind are in use', () => {
  const shells = BOILERPLATES.map(defaultShell);
  assert.deepEqual([...new Set(shells.map((s) => s.nav.kind))].sort(), [...NAV_KINDS].sort());
  const kinds = new Set(shells.flatMap((s) => s.dataViews.map((v) => v.kind)));
  assert.deepEqual([...kinds].sort(), ['cards', 'chart', 'detail', 'grid', 'list', 'map']);
  const places = new Set(shells.flatMap((s) => s.toolbars.map((t) => t.place)));
  assert.ok(places.has('top') && places.has('floating'));
  const settingTypes = new Set(shells.flatMap((s) => s.settings.sections.flatMap((sec) => sec.items.map((i) => i.type))));
  assert.deepEqual([...settingTypes].sort(), [...SETTING_TYPES].sort());
  assert.equal(new Set(BOILERPLATES.map((b) => defaultTheme(b).colors.primary)).size, BOILERPLATES.length);
});

test('boilerplate-specific shells: chat, map, recorder and dashboard get their own parts', () => {
  const chat = defaultShell('chat-social');
  assert.ok(chat.settings.sections.some((s) => s.id === 'chat'));
  assert.ok(chat.toolbars.some((t) => t.screen === 'chats' && t.place === 'floating'));
  const map = defaultShell('map-centric');
  assert.deepEqual(map.dataViews[0], { id: 'map-places', screen: 'map', region: 'main', kind: 'map', source: 'places' });
  assert.ok(map.toolbars.some((t) => t.screen === 'map' && t.place === 'floating'));
  const recorder = defaultShell('media-recorder');
  assert.ok(recorder.toolbars.some((t) => t.screen === 'record' && t.place === 'floating'));
  assert.ok(recorder.settings.sections.some((s) => s.id === 'recording'));
  const dash = defaultShell('dashboard');
  assert.ok(dash.dataViews.some((v) => v.kind === 'chart' && v.screen === 'overview'));
  assert.equal(dash.animations.listItems, 'stagger');
});

test('a project without a boilerplate (AI full build) uses the fallback defaults and is valid', () => {
  const doc = make(null);
  assert.equal(doc.boilerplate, null);
  assert.deepEqual(doc.shell, defaultShell(FALLBACK_BOILERPLATE));
  assert.deepEqual(validateProjectDoc(doc).errors, []);
  assert.deepEqual(defaultsFor(null), defaultsFor(FALLBACK_BOILERPLATE));
});

test('createProjectDoc: options, feature copies and unknown boilerplates', () => {
  const config = { requireLogin: true };
  const doc = make('tabbed', {
    id: 'ft', packageName: 'org.family.tracker', themeMode: 'full-changer', template: 'tabbed-cards',
    features: [{ id: 'account-login', config }, { id: 'notepad' }],
  });
  assert.equal(doc.id, 'ft');
  assert.equal(doc.themeMode, 'full-changer');
  assert.equal(doc.template, 'tabbed-cards');
  assert.deepEqual(doc.features, [{ id: 'account-login', config: { requireLogin: true } }, { id: 'notepad', config: {} }]);
  assert.notEqual(doc.features[0].config, config);
  const result = validateProjectDoc(doc);
  assert.deepEqual([result.errors, result.warnings], [[], []]);
  assert.throws(() => make('spreadsheet'), /Unknown boilerplate "spreadsheet"/);
  assert.deepEqual(validateProjectDoc(createProjectDoc()).errors, []);
});

test('name helpers always produce valid ids, package names and monograms', () => {
  assert.equal(slugify('Family Tracker!'), 'family-tracker');
  assert.equal(slugify('2 Fast'), 'app-2-fast');
  assert.equal(slugify('???'), 'app');
  assert.equal(slugify('x'.repeat(100)).length, 64);
  assert.equal(defaultPackageName('family-tracker'), 'com.example.familytracker');
  assert.equal(monogram('Family Group Tracker'), 'FG');
  assert.equal(monogram('notes'), 'NO');
  assert.equal(monogram(''), 'A');
  for (const name of ['Ünïcode Äpp', '123', '  ', 'a-b-c', '日本語']) {
    assert.deepEqual(validateProjectDoc(createProjectDoc({ name: name.trim() || 'App' })).errors, [], name);
  }
});
