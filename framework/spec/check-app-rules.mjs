#!/usr/bin/env node
/**
 * Framework rules on a new app (framework-rules@1 + create-app): an app made by `axf create-app` keeps every framework
 * rule that is on and covers an app (appRulesReport in framework/cli/build-engine.mjs); breaking each rule fails it with
 * its plain-words message (rule number, title, what the rule asks, what was found); switching that rule off in the rules
 * document stops it being enforced while the break is still there.
 *
 *   node framework/spec/check-app-rules.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_RULE_PROBES, appRulesReport, createApp } from '../cli/build-engine.mjs';
import { loadRules, rulesFor } from '../core/framework-rules.mjs';

const FRAMEWORK = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log(`  ✓ ${msg}`); else { failed++; console.error(`  ✗ ${msg}`); } };
const tmp = mkdtempSync(join(tmpdir(), 'axf-app-rules-'));
const doc = loadRules();

try {
  const dir = join(tmp, 'app');
  createApp({ dir, name: 'Rules Check', log: () => {} });

  // Every rule that is on and covers an app has a probe, and the new app keeps them all.
  const appRules = rulesFor(doc, ['ui', 'app']);
  ok(appRules.every((r) => APP_RULE_PROBES[r.id]), `every app / UI rule that is on has an app probe (${appRules.map((r) => r.id).filter((id) => !APP_RULE_PROBES[id]).join(', ') || 'none missing'})`);
  const fresh = appRulesReport(dir, { doc });
  ok(fresh.applies && fresh.rules.length === appRules.length, `the report covers the ${appRules.length} app / UI rules`);
  ok(fresh.ok, `a new app from the template keeps every rule${fresh.ok ? '' : `:\n${fresh.broken.map((b) => b.message).join('\n')}`}`);

  // One way to break each rule (a change undone afterwards).
  const edit = (f, from, to) => () => {
    const p = join(dir, f); const t = readFileSync(p, 'utf8');
    if (!t.includes(from)) throw new Error(`${f} has no "${from}" to break`);
    writeFileSync(p, t.replace(from, to)); return () => writeFileSync(p, t);
  };
  const add = (f, text) => () => { const p = join(dir, f); writeFileSync(p, text); return () => unlinkSync(p); };
  const BREAKS = {
    'framework-engines-only': add('src/views/RawButton.tsx', 'export const Raw = () => <button onClick={() => {}}>Go</button>;\n'),
    'token-driven-styling': add('src/views/HardColour.tsx', 'export const Hard = () => <div style={{ color: "#ff0000" }}>x</div>;\n'),
    'light-and-dark-themes': edit('axf.manifest.json', '"theme-switch": "fresh-day-night"', '"theme-switch": "no-such-switch"'),
    'framework-default-theme': edit('axf.manifest.json', '"color-theme": "fresh-light"', '"color-theme": "fresh-dark"'),
    'landing-and-settings-screens': edit('src/App.tsx', '<Loading />', 'null'),
    'app-menu-only-what-it-needs': edit('axf.manifest.json', '"default-rules-check-appmenu"', '"standard-desktop"'),
    'every-action-is-a-command': edit('src/commands.ts', "{ action: 'run.build',", "{ action: 'run.nothing',"),
    'own-dropdowns-and-popups': add('src/views/NativePick.tsx', 'export const Pick = () => <select><option>Small</option></select>;\n'),
    'every-screen-editable': edit('src/page.ts', 'id: HOME_PIECES.project, ', ''),
  };
  ok(appRules.every((r) => BREAKS[r.id]), 'this test breaks every app / UI rule');

  for (const r of appRules) {
    const brk = BREAKS[r.id];
    if (!brk) continue;
    const undo = brk();
    try {
      const rep = appRulesReport(dir, { doc });
      const hit = rep.broken.find((b) => b.rule === r.id);
      ok(hit && !rep.ok, `breaking "${r.title}" fails it`);
      ok(hit && hit.message.includes(`Breaks rule ${r.n}, "${r.title}" (${r.id})`) && hit.message.includes(`The rule: ${r.text}`) && /What it found: \S/.test(hit.message),
        `  …with its message: rule ${r.n}, title, what it asks, what was found`);
      // Switched off: the same break is no longer enforced (the rest still are).
      const off = { ...doc, rules: doc.rules.map((x) => (x.id === r.id ? { ...x, on: false } : x)) };
      const rep2 = appRulesReport(dir, { doc: off });
      ok(!rep2.rules.some((b) => b.rule === r.id) && !rep2.broken.some((b) => b.rule === r.id), `  …and switched off, it is not enforced`);
      ok(rep2.rules.length === appRules.length - 1, '  …while every other rule still is');
    } finally { undo(); }
  }
  ok(appRulesReport(dir, { doc }).ok, 'the restored app keeps every rule again');

  // The CLI says the same: exit 0 on the new app, exit 1 naming the rule when one is broken.
  const cli = () => spawnSync(process.execPath, [join(FRAMEWORK, 'cli/axf.mjs'), 'app-rules', dir], { encoding: 'utf8' });
  ok(cli().status === 0, '`axf app-rules` passes the new app');
  const undo = BREAKS['token-driven-styling']();
  try {
    const r = cli();
    ok(r.status === 1 && /Breaks rule \d+, "Token-driven styling/.test(r.stderr), '`axf app-rules` fails a broken app, naming the rule');
  } finally { undo(); }
} catch (e) {
  failed++;
  console.error(`  ✗ ${e.stack || e.message}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `app-rules: ${failed} failure(s)` : 'app-rules: a new app keeps every framework rule; each break fails with its message; a rule switched off is not enforced');
process.exit(failed ? 1 : 0);
