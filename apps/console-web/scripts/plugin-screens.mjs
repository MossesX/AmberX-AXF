#!/usr/bin/env node
/* axf-check@1 {"id":"plugin-screens","command":"node apps/console-web/scripts/plugin-screens.mjs --check","applies":["apps/console-web/plugins/**","apps/console-web/src/menu.ts","apps/console-web/src/control/**","apps/console-web/scripts/control-inventory.mjs"],"rules":[{"text":"Every plugin screen and settings sub-tab has a console_show / console-control address.","pattern":"apps/console-web/plugins/\u002a/plugin.json"},{"text":"Every view a plugin's web code registers is declared in its plugin.json (view:<id>).","pattern":"apps/console-web/plugins/\u002a/web/**"}],"generates":[]} */
/**
 * Plugin screen registry sweep (build whole-console-drivable-by-voice, s12): every installed plugin with a UI, checked
 * against the application menu and the console_show / console-control addresses.
 *
 *   node apps/console-web/scripts/plugin-screens.mjs [--json] [--check] [--missing]
 *
 * For each plugin: its screens (plugin.json `view:*`, plus views its web code registers that it doesn't declare), its
 * settings sub-tab, and for each screen
 *   menu     own (the plugin's appMenu / web/menu.ts), console (src/menu.ts or the app-menu asset) or runtime (no entry:
 *            src/control/screenMenu.ts adds it under Plugins › Screens when the plugin loads)
 *   address  view:<id> in the control inventory (what console_show, console_open, REST /focus, `axf console focus` and
 *            voice resolve while no console is open), with its label and names; `unnamed` = indexed with the fallback
 *            icon and no names of its own (the view was declared with constants the inventory can't read)
 * --check fails on a screen with no address, a screen the web code registers but plugin.json doesn't declare, or a
 * settings tab with no address. Menu gaps are covered at runtime, so they are listed, not failures.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInventory } from './control-inventory.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const json = (p) => { try { return JSON.parse(read(p)); } catch { return null; } };

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mts)$/.test(n) && !/\.(test|spec|d)\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

/** `nav:<view>` actions written in source or JSON (literal ones; constants resolved inside the same file). */
export function navActions(text) {
  const consts = new Map([...text.matchAll(/(?:const|export const) (\w+) = '([\w.-]+)'/g)].map((m) => [m[1], m[2]]));
  const out = new Set();
  for (const m of text.matchAll(/["'`]nav:([\w.-]+)/g)) out.add(m[1]);
  for (const m of text.matchAll(/`nav:\$\{(\w+)\}`/g)) if (consts.get(m[1])) out.add(consts.get(m[1]));
  return out;
}

/** View ids a plugin's web code registers in `views: { … }` (literal keys, or constants of the same file). */
export function codeViews(text) {
  const consts = new Map([...text.matchAll(/(?:const|export const) (\w+) = '([\w.-]+)'/g)].map((m) => [m[1], m[2]]));
  const out = new Set();
  for (const block of text.matchAll(/\bviews:\s*\{([\s\S]*?)\}\s*,\s*\n/g)) {
    for (const m of block[1].matchAll(/(?:^|[{,]\s*)(?:\[(\w+)\]|'([\w.-]+)'|([A-Za-z_][\w]*))\s*:\s*\{\s*title/g)) {
      const id = m[1] ? consts.get(m[1]) : m[2] ?? m[3];
      if (id) out.add(id);
    }
  }
  return out;
}

export function sweep(app = APP) {
  const inv = buildInventory();
  const invViews = new Map(inv.views.map((v) => [v.id, v]));
  const invTabs = new Map(inv.settingsTabs.map((t) => [t.id, t]));
  const consoleNav = new Set();
  for (const f of [join(app, 'src/menu.ts'), ...readdirSync(join(app, 'src/assets/app-menu')).map((n) => join(app, 'src/assets/app-menu', n))]) for (const v of navActions(read(f))) consoleNav.add(v);
  const dir = join(app, 'plugins');
  const rows = [];
  for (const folder of readdirSync(dir).filter((d) => !d.startsWith('_') && existsSync(join(dir, d, 'plugin.json'))).sort()) {
    const m = json(join(dir, folder, 'plugin.json'));
    if (!m) continue;
    const files = walk(join(dir, folder, 'web'));
    const src = files.map(read).join('\n');
    const own = new Set(files.flatMap((f) => [...navActions(read(f))]));
    const declared = (m.provides ?? []).filter((x) => x.startsWith('view:')).map((x) => x.slice(5));
    const inCode = new Set(files.flatMap((f) => [...codeViews(read(f))]));
    const undeclared = [...inCode].filter((v) => !declared.includes(v));
    const settingsTab = (m.provides ?? []).find((x) => x.startsWith('settings-tab:'))?.slice(13) ?? null;
    if (!declared.length && !undeclared.length && !settingsTab && !/\bviews:\s*\{/.test(src)) continue;
    const screens = [...declared, ...undeclared].map((id) => {
      const v = invViews.get(id);
      const named = !!v && (v.icon !== 'box' || (v.keywords ?? []).length > 2);
      return { id, label: v?.label ?? null, menu: own.has(id) ? 'own' : consoleNav.has(id) ? 'console' : 'runtime', address: v ? v.address : null, named, declared: declared.includes(id) };
    });
    const tab = settingsTab ? invTabs.get(settingsTab) ?? null : null;
    rows.push({ folder, name: m.name, enabled: m.enabledByDefault !== false, screens, settingsTab: settingsTab ? { id: settingsTab, address: tab?.address ?? null } : null });
  }
  const problems = [];
  for (const r of rows) {
    for (const s of r.screens) {
      if (!s.address) problems.push(`${r.folder}: screen ${s.id} has no address (not in the control inventory: console_show can't name it)`);
      if (!s.declared) problems.push(`${r.folder}: screen ${s.id} is registered by the web code but not declared in plugin.json provides (view:${s.id})`);
    }
    if (r.settingsTab && !r.settingsTab.address) problems.push(`${r.folder}: settings tab ${r.settingsTab.id} has no address`);
  }
  const gaps = rows.flatMap((r) => r.screens.filter((s) => s.menu === 'runtime' || !s.named).map((s) => ({ folder: r.folder, screen: s.id, menu: s.menu, named: s.named })));
  return { plugins: rows.length, screens: rows.reduce((n, r) => n + r.screens.length, 0), rows, gaps, problems };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const r = sweep();
  if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    for (const row of r.rows) {
      if (args.includes('--missing') && !row.screens.some((s) => s.menu === 'runtime' || !s.named || !s.address)) continue;
      console.log(`${row.name} (${row.folder})${row.settingsTab ? `  · settings ${row.settingsTab.address ?? 'NO ADDRESS'}` : ''}`);
      for (const s of row.screens) console.log(`  ${s.address ?? `view:${s.id} (NO ADDRESS)`}  menu ${s.menu}${s.named ? '' : ' · unnamed'}${s.declared ? '' : ' · not declared'}`);
    }
    console.log(`${r.plugins} plugins with a UI, ${r.screens} screens; ${r.gaps.filter((g) => g.menu === 'runtime').length} added to the menu at runtime, ${r.gaps.filter((g) => !g.named).length} unnamed; ${r.problems.length} problems`);
    for (const p of r.problems) console.log(`  ✗ ${p}`);
  }
  if (args.includes('--check') && r.problems.length) process.exit(1);
}
