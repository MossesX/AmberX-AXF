// Checks this boilerplate's Kotlin/Compose templates: manifest, placeholders, rendering, framework imports, icons, tokens.
// Run: node apps/console-web/plugins/android-app-wizard/gen/templates/boilerplates/<id>/template.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '../../../../../../../..');
const fw = path.join(root, 'framework/android');
const t = JSON.parse(fs.readFileSync(path.join(dir, 'template.json'), 'utf8'));
const srcs = t.files.map((f) => f.src);
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
let failures = 0;
const check = (name, fn) => { try { fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); } };

check('manifest: id, nav, screens, files', () => {
  assert.equal(t.id, path.basename(dir));
  assert.ok(['bottom', 'tabs', 'drawer', 'rail', 'none'].includes(t.nav.kind));
  assert.ok(t.screens.some((s) => s.id === 'settings'), 'settings screen');
  for (const f of srcs) assert.ok(fs.existsSync(path.join(dir, f)), `missing ${f}`);
  const tmpl = fs.readdirSync(dir).filter((f) => f.endsWith('.tmpl'));
  assert.deepEqual(tmpl.filter((f) => !srcs.includes(f)), [], 'every .tmpl file is listed');
  assert.ok(srcs.includes('SettingsScreen.kt.tmpl') && srcs.includes('LoadingScreen.kt.tmpl'), 'settings and loading screens');
});

check('placeholders are declared', () => {
  const declared = new Set(Object.keys(t.placeholders));
  for (const f of t.files) for (const s of [read(f.src), f.dest]) for (const [, k] of s.matchAll(/\{\{([^}]+)\}\}/g)) assert.ok(declared.has(k), `${f.src}: {{${k}}}`);
});

const screenIds = t.screens.map((s) => s.id);
check('every boilerplate screen has a composable', () => {
  const all = srcs.filter((f) => f.endsWith('.kt.tmpl')).map(read).join('\n');
  const map = all.match(/boilerplateScreens\(\)[^=]*= mapOf\(([\s\S]*?)\n\)/);
  assert.ok(map, 'boilerplateScreens() map');
  const drawn = [...map[1].matchAll(/"([a-z0-9-]+)" to/g)].map((m) => m[1]);
  for (const id of screenIds.filter((s) => s !== 'settings')) assert.ok(drawn.includes(id), `no composable for ${id}`);
});

// Sample render (what the generator does): package, app name, screens, modules, nav.
const sample = (file) => {
  const json = file.endsWith('.json.tmpl');
  const screens = t.screens.concat([{ id: 'notes', label: 'Notes', icon: 'edit', source: 'feature', inNav: true }]);
  const values = {
    package: 'com.example.sample', packagePath: 'com/example/sample', appName: JSON.stringify('Sample "app"'),
    'nav.mobile': JSON.stringify(t.placeholders['nav.mobile'].default), modules: '',
    screens: json
      ? JSON.stringify(screens.filter((s) => s.inNav).map((s) => ({ id: s.id, label: s.label, icon: s.icon, view: s.id })))
      : `listOf(\n${screens.map((s) => `        AppScreen(${JSON.stringify(s.id)}, ${JSON.stringify(s.label)}, ${JSON.stringify(s.icon)}, ScreenSource.${s.source.toUpperCase()}, inNav = ${s.inNav}),`).join('\n')}\n    )`,
  };
  return read(file).replace(/\{\{([^}]+)\}\}/g, (_, k) => values[k]);
};
check('renders: JSON assets parse, Kotlin has no placeholders left', () => {
  for (const f of srcs) {
    const out = sample(f);
    assert.ok(!out.includes('{{') && !out.includes('undefined'), `${f} left a placeholder`);
    if (f.endsWith('.json.tmpl')) { const a = JSON.parse(out); assert.equal(a.$axf, 'asset@1'); assert.ok(Object.values(t.assetDefaults).includes(a.id), `${f}: id ${a.id}`); }
  }
});

const kt = srcs.filter((f) => f.endsWith('.kt.tmpl'));
let index = null;
const walk = (d, out) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'build' || e.name.startsWith('.')) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.kt') && p.includes('/src/main/kotlin/')) out.push(p); } return out; };
const declared = (pkg, name) => {
  if (!index) {
    index = new Map();
    for (const f of walk(fw, [])) {
      const s = fs.readFileSync(f, 'utf8');
      const p = s.match(/^package ([\w.]+)/m)?.[1];
      if (!p) continue;
      if (!index.has(p)) index.set(p, new Set());
      for (const [, n] of s.matchAll(/^(?:public |internal )?(?:abstract |open |data |enum |inline |sealed )*(?:class|object|interface|fun|val)\s+(?:<[^>]+>\s*)?(?:[A-Za-z.]+\.)?([A-Za-z0-9_]+)/gm)) index.get(p).add(n);
    }
  }
  return index.get(pkg)?.has(name) ?? false;
};
check('framework imports exist in framework/android', () => {
  for (const f of kt) for (const [, pkg, name] of read(f).matchAll(/^import (ai\.amberx\.axf(?:\.[a-z0-9]+)*)\.([A-Za-z0-9_]+)$/gm)) assert.ok(declared(pkg, name), `${f}: ${pkg}.${name}`);
});

check('icons exist in AxfIcons', () => {
  const known = new Set([...fs.readFileSync(path.join(fw, 'axf-ui/src/main/kotlin/ai/amberx/axf/ui/icons/AxfIcons.kt'), 'utf8').matchAll(/"([a-z0-9-]+)" to/g)].map((m) => m[1]));
  const used = t.screens.map((s) => s.icon);
  for (const f of kt) {
    const s = read(f);
    for (const re of [/icon = "([a-z0-9-]+)"/g, /AxfIconButton\("([a-z0-9-]+)"/g, /Item\([^)\n]*"([a-z0-9-]+)"\)/g]) for (const [, i] of s.matchAll(re)) used.push(i);
  }
  for (const i of used) assert.ok(known.has(i), `unknown icon ${i}`);
});

check('framework controls and Axf tokens only', () => {
  const banned = [
    [/\b\d+(\.\d+)?\.(dp|sp)\b/, 'literal size'], [/\bColor\(/, 'literal colour'], [/0x[0-9A-Fa-f]{6,8}/, 'hex colour'],
    [/androidx\.compose\.material3/, 'Material control'], [/RoundedCornerShape|CircleShape/, 'literal shape'],
    [/(^|[^A-Za-z])(Text|Button|IconButton|TextField|Switch|Card)\(/m, 'raw control'], [/FontWeight|fontSize/, 'literal type'],
  ];
  for (const f of kt) for (const [re, what] of banned) assert.ok(!re.test(read(f)), `${f}: ${what}`);
});

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
console.log(`\n${t.id}: all checks passed`);
