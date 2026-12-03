#!/usr/bin/env node
/**
 * Feature catalog, Accounts & basics: every entry is complete, its templates exist, every placeholder resolves,
 * framework libraries and icons are real, and templates use framework controls and Axf tokens only.
 * Run: node apps/console-web/plugins/android-app-wizard/catalog/features/basics/basics.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, '..', '..', '..');
const repo = join(pluginDir, '..', '..', '..', '..');
const android = join(repo, 'framework', 'android');
const read = (p) => readFileSync(p, 'utf8');
const json = (p) => JSON.parse(read(p));

const index = json(join(here, 'index.json'));
const entries = index.features.map((id) => json(join(here, `${id}.json`)));
const SHELL_KINDS = new Set(['toggle', 'choice', 'text', 'slider', 'link']);
const DATA_KINDS = new Set(['list', 'grid', 'cards', 'map', 'chart', 'detail', 'header', 'card']);
const REGIONS = new Set(['header', 'main', 'side', 'bottom', 'card']);
const icons = new Set([...read(join(android, 'axf-ui/src/main/kotlin/ai/amberx/axf/ui/icons/AxfIcons.kt')).matchAll(/"([a-z0-9-]+)" to/g)].map((m) => m[1]));
const gradleProjects = new Set([...read(join(android, 'settings.gradle.kts')).matchAll(/include\("(:[a-z0-9-]+)"\)/g)].map((m) => m[1]));
let pkgIndex = null;
/** Every framework/android main Kotlin source, keyed by its `package` line. */
function kotlinByPackage() {
  if (pkgIndex) return pkgIndex;
  pkgIndex = new Map();
  const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, f.name);
    if (f.isDirectory()) walk(p);
    else if (f.name.endsWith('.kt')) { const t = read(p); const m = t.match(/^package ([\w.]+)/m); if (m) pkgIndex.set(m[1], [...(pkgIndex.get(m[1]) ?? []), t]); }
  } };
  for (const m of readdirSync(android)) { const src = join(android, m, 'src/main/kotlin'); if (existsSync(src)) walk(src); }
  return pkgIndex;
}
const templateFiles = (e) => e.template.files.map((f) => ({ ...f, text: read(join(pluginDir, e.template.dir, f.src)) }));

test('index lists exactly the entry files, ids unique', () => {
  const onDisk = readdirSync(here).filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.replace(/\.json$/, '')).sort();
  assert.deepEqual([...index.features].sort(), onDisk);
  assert.deepEqual(index.features, ['account-login', 'multi-user', 'profile', 'settings', 'notifications', 'notepad']);
  assert.equal(index.category, 'basics');
});

for (const e of entries) {
  test(`${e.id}: catalog fields`, () => {
    assert.equal(e.category, 'basics');
    for (const k of ['name', 'label', 'summary', 'description', 'icon']) assert.ok(typeof e[k] === 'string' && e[k].length, `${k} missing`);
    assert.ok(icons.has(e.icon), `icon ${e.icon} is not an AXF icon`);
    assert.ok(e.tags.length >= 3 && e.voice.phrases.length >= 3, 'tags and voice phrases');
    for (const r of [...e.requires, ...e.suggests, ...e.conflicts]) assert.ok(r !== e.id, 'self reference');
    for (const r of e.requires) assert.ok(index.features.includes(r) || typeof r === 'string', `requires ${r}`);
  });

  test(`${e.id}: framework libraries first, gradle deps resolve`, () => {
    for (const l of e.libraries) {
      assert.equal(l.source, 'framework');
      assert.ok(gradleProjects.has(l.gradle), `${l.gradle} not in framework/android/settings.gradle.kts`);
      const cls = l.module.split('.').pop();
      const dir = join(android, l.id, 'src/main/kotlin', ...l.module.split('.').slice(0, -1));
      assert.ok(readdirSync(dir).some((f) => read(join(dir, f)).includes(`class ${cls}`)), `${l.module} not found`);
      assert.ok(e.gradleDeps.some((d) => d.project === l.gradle), `gradleDeps misses ${l.gradle}`);
    }
    for (const d of e.gradleDeps) {
      if (d.project) assert.ok(gradleProjects.has(d.project), `${d.project} unknown`);
      else assert.match(d.notation, /^[\w.-]+:[\w.-]+$/);
    }
  });

  test(`${e.id}: permissions and config`, () => {
    for (const p of e.permissions) {
      assert.match(p.name, /^android\.permission\.[A-Z_]+$/);
      assert.ok(p.text && p.title, 'permission rationale');
    }
    const ids = new Set();
    for (const c of e.config) {
      assert.ok(!ids.has(c.id), `duplicate config ${c.id}`); ids.add(c.id);
      assert.ok(SHELL_KINDS.has(c.kind), `config ${c.id} kind ${c.kind}`);
      assert.ok('default' in c && c.label && c.help, `config ${c.id} needs label, help, default`);
      if (c.kind === 'choice') assert.ok(c.options.some((o) => o.value === c.default), `config ${c.id} default not an option`);
      if (c.kind === 'slider') assert.ok(c.min <= c.default && c.default <= c.max && c.step > 0, `config ${c.id} range`);
    }
  });

  test(`${e.id}: shell defaults and data views`, () => {
    const sh = e.shell;
    for (const k of ['screens', 'appMenu', 'toolbarActions', 'dataViews']) assert.ok(Array.isArray(sh[k]), `shell.${k}`);
    for (const s of sh.screens) assert.ok(icons.has(s.icon), `screen icon ${s.icon}`);
    for (const m of sh.appMenu) assert.ok(icons.has(m.icon) && m.action, `app menu ${m.id}`);
    for (const t of sh.toolbarActions) assert.ok(icons.has(t.icon) && ['top', 'bottom', 'floating'].includes(t.toolbar), `toolbar action ${t.id}`);
    for (const v of sh.dataViews) {
      assert.ok(e.data.some((d) => d.id === v.source), `dataView source ${v.source}`);
      assert.ok(REGIONS.has(v.region) && DATA_KINDS.has(v.kind), `dataView ${v.source}`);
      assert.ok(e.data.find((d) => d.id === v.source).kinds.includes(v.kind), `${v.source} cannot show as ${v.kind}`);
    }
    for (const d of e.data) for (const k of d.kinds) assert.ok(DATA_KINDS.has(k), `data kind ${k}`);
    if (sh.settings) for (const i of sh.settings.items) assert.ok(SHELL_KINDS.has(i.kind), `settings item ${i.id}`);
  });

  test(`${e.id}: templates exist and every placeholder resolves`, () => {
    assert.equal(e.template.dir, `gen/templates/features/basics/${e.id}`);
    const files = templateFiles(e);
    const onDisk = readdirSync(join(pluginDir, e.template.dir)).sort();
    assert.deepEqual(files.map((f) => f.src).sort(), onDisk, 'template.files lists every file in the folder');
    const configIds = new Set(e.config.map((c) => c.id));
    const used = new Set();
    for (const f of files) {
      assert.match(f.dest, /^app\/src\/main\/kotlin\/\{\{packagePath\}\}\/features\/[a-z]+\/[A-Za-z]+\.kt$/);
      assert.ok(f.text.startsWith('package {{package}}.features.'), `${f.src} package line`);
      for (const [, ph] of f.text.matchAll(/\{\{([^}]+)\}\}/g)) {
        if (ph.startsWith('config.')) { assert.ok(configIds.has(ph.slice(7)), `${f.src}: unknown {{${ph}}}`); used.add(ph.slice(7)); }
        else assert.ok(['package', 'packagePath', 'appName', 'shell.settings'].includes(ph), `${f.src}: unknown {{${ph}}}`);
      }
    }
    for (const id of configIds) assert.ok(used.has(id), `config ${id} is never used by a template`);
    const moduleClass = e.template.module.class.split('.').pop();
    assert.ok(files.some((f) => f.text.includes(`class ${moduleClass}`)), `module ${moduleClass} not in templates`);
  });

  test(`${e.id}: framework controls and Axf tokens only`, () => {
    for (const f of templateFiles(e)) {
      const code = f.text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.doesNotMatch(code, /import androidx\.compose\.material3\./, `${f.src}: Material controls, use Axf*`);
      assert.doesNotMatch(code, /\b\d+(\.\d+)?\.(dp|sp)\b/, `${f.src}: literal size, use Axf.space / Axf.type`);
      assert.doesNotMatch(code, /\bColor\(|Color\.(Red|Blue|Black|White|Gray|Green)|0x[Ff]{2}[0-9A-Fa-f]{6}/, `${f.src}: literal colour, use Axf.colors`);
      assert.doesNotMatch(code, /RoundedCornerShape\(|CircleShape/, `${f.src}: literal shape, use Axf.shapes`);
      assert.doesNotMatch(code, /\bText\(|\bButton\(|\bOutlinedTextField\(|\bTextField\(/, `${f.src}: raw Compose control`);
      for (const [, ic] of code.matchAll(/icon\s*=\s*"([a-z0-9-]+)"/g)) assert.ok(icons.has(ic), `${f.src}: icon ${ic}`);
      for (const [, ic] of code.matchAll(/AxfIconButton\("([a-z0-9-]+)"/g)) assert.ok(icons.has(ic), `${f.src}: icon ${ic}`);
    }
  });
}

test('every template imports only framework, AndroidX, Kotlin and its own package', () => {
  for (const e of entries) for (const f of templateFiles(e)) {
    for (const [, imp] of f.text.matchAll(/^import ([\w.]+)/gm)) {
      assert.match(imp, /^(ai\.amberx\.axf\.|androidx\.|android\.|kotlinx\.|java\.)/, `${e.id}/${f.src}: import ${imp}`);
      if (imp.startsWith('ai.amberx.axf.')) {
        const name = imp.split('.').pop();
        const pkg = imp.split('.').slice(0, -1).join('.');
        const decl = new RegExp(`(class|object|interface|fun|val|enum class|data class)\\s+(<[^>]+>\\s*)?(\\w+\\.)?${name}\\b`);
        const found = (kotlinByPackage().get(pkg) ?? []).some((text) => decl.test(text));
        assert.ok(found, `${e.id}/${f.src}: ${imp} does not exist in framework/android`);
      }
    }
  }
});

test('requires point at features that exist in some category', () => {
  const all = new Set(index.features);
  for (const e of entries) for (const r of e.requires) assert.ok(all.has(r), `${e.id} requires ${r}`);
});
