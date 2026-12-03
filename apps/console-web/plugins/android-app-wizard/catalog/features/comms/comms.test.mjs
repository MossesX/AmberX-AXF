// Checks the Communication feature catalog against its Kotlin/Compose templates.
// Run: node --test apps/console-web/plugins/android-app-wizard/catalog/features/comms/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..', '..', '..');
const index = JSON.parse(readFileSync(join(here, 'index.json'), 'utf8'));
const entries = readdirSync(here)
  .filter((f) => f.endsWith('.json') && f !== 'index.json')
  .map((f) => ({ file: f, entry: JSON.parse(readFileSync(join(here, f), 'utf8')) }));
const byId = new Map(entries.map(({ entry }) => [entry.id, entry]));

const EXPECTED = ['text-messaging', 'group-chat', 'voice-recorder', 'group-video-conference', 'e2e-encryption', 'push-relay'];
const CONFIG_KINDS = new Set(['toggle', 'choice', 'text', 'slider', 'link']);
const SHELL_KINDS = new Set(['list', 'grid', 'cards', 'map', 'chart', 'detail']);
const REGIONS = new Set(['header', 'main', 'side', 'bottom', 'card']);
const WHEN = /^!?has\('[a-z0-9-]+'\)$/;

test('index lists exactly the six Communication features', () => {
  assert.equal(index.category, 'comms');
  assert.deepEqual([...index.features].sort(), [...EXPECTED].sort());
  assert.deepEqual(entries.map((e) => e.entry.id).sort(), [...EXPECTED].sort());
});

for (const { file, entry } of entries) {
  test(`${entry.id}: entry shape`, () => {
    assert.equal(file, `${entry.id}.json`);
    assert.equal(entry.category, 'comms');
    for (const key of ['label', 'summary', 'description', 'icon']) assert.ok(entry[key], `${key} missing`);
    assert.ok(entry.tags.length > 0 && entry.voice.phrases.length > 0);
    for (const id of [...entry.requires, ...entry.suggests, ...entry.conflicts]) {
      assert.ok(byId.has(id), `${id} is not a Communication feature`);
      assert.notEqual(id, entry.id);
    }
    for (const p of entry.permissions) {
      assert.match(p.name, /^android\.permission\.[A-Z_]+$/);
      assert.equal(typeof p.runtime, 'boolean');
      assert.ok(p.text.length > 10, `${p.name} needs a rationale`);
    }
  });

  test(`${entry.id}: config options are valid`, () => {
    const ids = new Set();
    for (const c of entry.config) {
      assert.ok(!ids.has(c.id), `duplicate config ${c.id}`);
      ids.add(c.id);
      assert.ok(CONFIG_KINDS.has(c.kind), `${c.id}: kind ${c.kind}`);
      assert.ok(c.label);
      if (c.kind === 'toggle') assert.equal(typeof c.default, 'boolean');
      if (c.kind === 'choice') assert.ok(c.options.some((o) => o.value === c.default), `${c.id}: default not an option`);
      if (c.kind === 'slider') {
        assert.ok(c.min <= c.default && c.default <= c.max, `${c.id}: default out of range`);
        assert.equal((c.default - c.min) % c.step, 0, `${c.id}: default off the step`);
      }
      if (c.pattern && c.default) assert.match(c.default, new RegExp(c.pattern));
    }
  });

  test(`${entry.id}: shell contributions`, () => {
    const screens = new Set(entry.screens.map((s) => s.id));
    const data = new Set(entry.data.map((d) => d.id));
    for (const n of entry.shell.navItems) assert.ok(screens.has(n.screen), `nav item ${n.id} -> ${n.screen}`);
    for (const v of entry.shell.dataViews) {
      assert.ok(data.has(v.source), `data view source ${v.source}`);
      assert.ok(SHELL_KINDS.has(v.kind) && REGIONS.has(v.region));
    }
    for (const d of entry.data) assert.ok(d.id.startsWith(`${entry.id}.`));
    if (entry.shell.settings) {
      for (const item of entry.shell.settings.items) assert.ok(CONFIG_KINDS.has(item.kind));
    }
  });

  test(`${entry.id}: template files exist, are all listed and use known placeholders`, () => {
    const dir = join(pluginRoot, entry.template.dir);
    assert.equal(entry.templateDir, entry.template.dir);
    assert.ok(existsSync(dir), `${entry.template.dir} missing`);
    const listed = new Set(entry.template.files.map((f) => f.src));
    for (const f of readdirSync(dir)) assert.ok(listed.has(f), `${f} is not listed in template.files`);
    const configIds = new Set(entry.config.map((c) => c.id));
    for (const f of entry.template.files) {
      const src = join(dir, f.src);
      assert.ok(existsSync(src), `${f.src} missing`);
      if (f.when) assert.match(f.when, WHEN);
      assert.match(f.dest, /^app\/src\/main\/java\/\{\{packagePath\}\}\/features\/comms\/[a-z0-9]+\/[A-Za-z]+\.kt$/);
      const text = readFileSync(src, 'utf8');
      const pkg = f.dest.split('/').at(-2);
      assert.ok(text.startsWith(`package {{package}}.features.comms.${pkg}\n`), `${f.src}: package must match ${f.dest}`);
      for (const [, name] of text.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
        if (name === 'package' || name === 'packagePath' || name === 'appName') continue;
        const m = /^config\.([A-Za-z]+)$/.exec(name);
        assert.ok(m, `${f.src}: unknown placeholder {{${name}}}`);
        assert.ok(configIds.has(m[1]), `${f.src}: {{config.${m[1]}}} is not a config option`);
      }
      const opens = (text.match(/[({[]/g) || []).length;
      const closes = (text.match(/[)}\]]/g) || []).length;
      assert.equal(opens, closes, `${f.src}: unbalanced brackets`);
    }
  });
}

test('codec binding: exactly one CodecBinding.kt is written for any pick', () => {
  const bindings = entries.flatMap(({ entry }) =>
    entry.template.files.filter((f) => f.src === 'CodecBinding.kt').map((f) => ({ id: entry.id, ...f })));
  assert.equal(bindings.length, 2);
  const dests = new Set(bindings.map((b) => b.dest));
  assert.equal(dests.size, 1);
  for (const withE2e of [true, false]) {
    const has = (id) => id === 'push-relay' || (id === 'e2e-encryption' && withE2e);
    const written = bindings.filter((b) => has(b.id) && (!b.when || (b.when.startsWith('!') ? !has(b.when.slice(6, -2)) : has(b.when.slice(5, -2)))));
    assert.equal(written.length, 1, `e2e=${withE2e}`);
  }
});

test('every feature that sends envelopes requires the relay', () => {
  for (const id of ['text-messaging', 'group-chat', 'group-video-conference', 'e2e-encryption']) {
    assert.ok(byId.get(id).requires.includes('push-relay'), id);
  }
  assert.equal(byId.get('push-relay').config.find((c) => c.id === 'maxGroupSize').kind, 'slider');
});
