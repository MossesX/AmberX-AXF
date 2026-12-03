// Location feature catalog: entries and their Kotlin/Compose templates stay consistent.
// Run: node --test apps/console-web/plugins/android-app-wizard/catalog/features/location/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, '../../..');
const index = JSON.parse(readFileSync(join(here, 'index.json'), 'utf8'));
const entries = index.features.map((id) => JSON.parse(readFileSync(join(here, `${id}.json`), 'utf8')));
const byId = new Map(entries.map((e) => [e.id, e]));

const CONFIG_KINDS = new Set(['toggle', 'choice', 'text', 'slider', 'link']);
const PLACEHOLDER = /\{\{\s*([^}]+?)\s*\}\}/g;

/** Evaluates a `when` condition against an entry's defaults (the same tiny grammar the generator accepts). */
function evalWhen(expr, config) {
  if (!expr || expr === 'always') return true;
  const m = expr.match(/^config\.(\w+)(?:\s*(==|!=)\s*'([^']*)')?$/);
  assert.ok(m, `unsupported when: ${expr}`);
  const [, key, op, value] = m;
  assert.ok(key in config, `when refers to unknown config "${key}": ${expr}`);
  if (!op) return Boolean(config[key]);
  return op === '==' ? config[key] === value : config[key] !== value;
}

function defaults(entry) {
  return Object.fromEntries(entry.config.map((c) => [c.id, c.default]));
}

function kotlinLiteral(v) {
  if (typeof v === 'string') return JSON.stringify(v).replace(/\$/g, '\\$');
  return String(v);
}

/** Fills a template the way the generator does, from the entry's defaults. */
function render(entry, text, config = defaults(entry)) {
  const ctx = { package: 'com.example.family', packagePath: 'com/example/family', appName: 'Family' };
  const fill = (s) => s.replace(PLACEHOLDER, (_, key) => {
    if (key in ctx) return ctx[key];
    let m = key.match(/^config\.(\w+)$/);
    if (m) {
      assert.ok(m[1] in config, `${entry.id}: unknown placeholder ${key}`);
      return kotlinLiteral(typeof config[m[1]] === 'string' ? fill(config[m[1]]) : config[m[1]]);
    }
    m = key.match(/^permissions\.(\w+)\.(title|text)$/);
    if (m) {
      const p = entry.permissions.find((x) => x.name.endsWith(`.${m[1]}`));
      assert.ok(p, `${entry.id}: placeholder ${key} names a permission the entry does not list`);
      const value = m[2] === 'title' ? p.rationaleTitle : p.rationale;
      assert.ok(value, `${entry.id}: ${p.name} has no rationale ${m[2]}`);
      return kotlinLiteral(fill(value));
    }
    throw new Error(`${entry.id}: unknown placeholder ${key}`);
  });
  return fill(text);
}

test('index lists exactly the five location features', () => {
  assert.equal(index.category, 'location');
  assert.deepEqual(index.features.sort(), ['geofence-alert', 'gps-tracker', 'group-tracker', 'live-map', 'speed-monitor']);
  const jsonFiles = readdirSync(here).filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.replace(/\.json$/, ''));
  assert.deepEqual(jsonFiles.sort(), [...index.features].sort());
});

for (const e of entries) {
  test(`${e.id}: card fields`, () => {
    assert.equal(e.category, 'location');
    for (const k of ['id', 'label', 'icon', 'summary', 'description', 'templateDir']) assert.ok(e[k], `missing ${k}`);
    assert.ok(e.tags.length >= 3, 'needs search tags');
    assert.ok(e.voice.phrases.length >= 2, 'needs voice phrases');
    assert.equal(e.templateDir, `gen/templates/features/location/${e.id}`);
  });

  test(`${e.id}: requires and suggests resolve`, () => {
    for (const r of e.requires) assert.ok(byId.has(r), `requires unknown ${r}`);
    for (const s of e.suggests) if (byId.has(s)) assert.notEqual(s, e.id);
    if (e.id !== 'gps-tracker') assert.ok(e.requires.includes('gps-tracker'), 'every location feature builds on gps-tracker');
    for (const s of e.sets ?? []) {
      assert.ok(e.requires.includes(s.feature), `sets a feature it does not require: ${s.feature}`);
      assert.ok(byId.get(s.feature).config.some((c) => c.id === s.config), `sets unknown option ${s.feature}.${s.config}`);
    }
  });

  test(`${e.id}: config options are well formed`, () => {
    const ids = new Set();
    for (const c of e.config) {
      assert.ok(!ids.has(c.id), `duplicate config ${c.id}`);
      ids.add(c.id);
      assert.ok(CONFIG_KINDS.has(c.kind), `${c.id}: kind ${c.kind}`);
      assert.ok(c.label && c.help, `${c.id}: needs label and help`);
      if (c.kind === 'choice') assert.ok(c.options.some((o) => o.value === c.default), `${c.id}: default not an option`);
      if (c.kind === 'slider') assert.ok(c.default >= c.min && c.default <= c.max && c.step > 0, `${c.id}: default out of range`);
      if (c.kind === 'toggle') assert.equal(typeof c.default, 'boolean');
      if (c.visibleWhen) evalWhen(c.visibleWhen, defaults(e));
    }
    for (const s of e.shell?.settings?.items ?? []) {
      const c = e.config.find((x) => x.id === s);
      assert.ok(c, `settings item ${s} is not a config option`);
      assert.ok(c.userSetting, `settings item ${s} must be userSetting`);
    }
  });

  test(`${e.id}: permissions explain themselves`, () => {
    for (const p of e.permissions) {
      assert.match(p.name, /^android\.permission\.[A-Z_]+$/);
      evalWhen(p.when, defaults(e));
      if (p.runtime) assert.ok(p.rationaleTitle && p.rationale, `${p.name}: runtime permission without rationale`);
      if (p.name.endsWith('ACCESS_BACKGROUND_LOCATION')) {
        assert.equal(p.minSdk, 29);
        assert.match(p.rationale, /Allow all the time/, 'background rationale must name the option the user has to pick');
      }
    }
  });

  test(`${e.id}: every template file exists, is listed, and renders`, () => {
    const dir = join(pluginRoot, e.templateDir);
    const listed = new Set([
      ...e.template.files.map((f) => f.src),
      ...(e.manifest?.fragments ?? []).map((f) => f.src),
    ]);
    for (const f of e.template.files) {
      assert.ok(existsSync(join(dir, f.src)), `missing ${f.src}`);
      assert.match(f.dest, /^app\/src\/(main|test)\//);
      if (f.when) evalWhen(f.when, defaults(e));
    }
    for (const f of e.manifest?.fragments ?? []) {
      assert.ok(existsSync(join(dir, f.src)), `missing ${f.src}`);
      if (f.when) evalWhen(f.when, defaults(e));
    }
    for (const f of readdirSync(dir)) assert.ok(listed.has(f), `${f} is in the template folder but not in the entry`);
    for (const src of listed) {
      const out = render(e, readFileSync(join(dir, src), 'utf8'));
      assert.doesNotMatch(out, /\{\{/, `${src}: unresolved placeholder`);
    }
  });

  test(`${e.id}: Kotlin uses theme tokens, never colour literals`, () => {
    const dir = join(pluginRoot, e.templateDir);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.kt'))) {
      const src = readFileSync(join(dir, f), 'utf8');
      assert.doesNotMatch(src, /Color\(0x|Color\.(Red|Blue|Green|Black|White|Gray|Yellow)\b|#[0-9a-fA-F]{6}\b/, `${f}: colour literal`);
      assert.doesNotMatch(src, /\b\d+\.dp\b/, `${f}: dp literal; use Axf.space`);
      assert.match(src, /^package \{\{package\}\}\.location(\.[a-z]+)?$/m, `${f}: package`);
    }
  });
}

test('alternative files share a destination only when their conditions exclude each other', () => {
  const seen = new Map();
  for (const e of entries) {
    for (const f of e.template.files) {
      const list = seen.get(f.dest) ?? [];
      list.push({ entry: e, file: f });
      seen.set(f.dest, list);
    }
  }
  for (const [dest, list] of seen) {
    if (list.length === 1) continue;
    assert.ok(list.every((x) => x.file.when && x.entry === list[0].entry), `${dest} written twice`);
    const entry = list[0].entry;
    const key = list[0].file.when.match(/config\.(\w+)/)[1];
    const opt = entry.config.find((c) => c.id === key);
    for (const o of opt.options) {
      const hits = list.filter((x) => evalWhen(x.file.when, { ...defaults(entry), [key]: o.value }));
      assert.equal(hits.length, 1, `${dest}: ${key}=${o.value} writes ${hits.length} files`);
    }
  }
});

test('both map back ends and both location sources render with every choice', () => {
  for (const [id, key] of [['live-map', 'mapProvider'], ['gps-tracker', 'provider']]) {
    const e = byId.get(id);
    for (const o of e.config.find((c) => c.id === key).options) {
      const config = { ...defaults(e), [key]: o.value };
      const files = e.template.files.filter((f) => !f.when || evalWhen(f.when, config));
      for (const f of files) {
        const out = render(e, readFileSync(join(pluginRoot, e.templateDir, f.src), 'utf8'), config);
        assert.doesNotMatch(out, /\{\{/);
      }
    }
  }
});

test('the tracking service runs as a visible location foreground service', () => {
  const dir = join(pluginRoot, byId.get('gps-tracker').templateDir);
  const manifest = readFileSync(join(dir, 'AndroidManifest.fragment.xml'), 'utf8');
  assert.match(manifest, /foregroundServiceType="location"/);
  const service = readFileSync(join(dir, 'LocationTrackingService.kt'), 'utf8');
  assert.match(service, /FOREGROUND_SERVICE_TYPE_LOCATION/);
  assert.match(service, /setOngoing\(true\)/);
  assert.match(service, /addAction\([^)]*"Stop"/);
  assert.match(service, /LockScreen\.PUBLIC/, 'tracking must be visible on the lock screen too');
  const perms = byId.get('gps-tracker').permissions.map((p) => p.name);
  assert.ok(perms.includes('android.permission.FOREGROUND_SERVICE_LOCATION'));
});

test('group sharing always shows the sharing banner', () => {
  const dir = join(pluginRoot, byId.get('group-tracker').templateDir);
  assert.match(readFileSync(join(dir, 'GroupMapScreen.kt'), 'utf8'), /SharingBanner\(\)/);
  const cfg = byId.get('group-tracker').config.map((c) => c.id);
  assert.ok(!cfg.includes('showSharingBanner'), 'the banner must not be switchable off');
});
