#!/usr/bin/env node
/**
 * check-control-registry — control-registry@1 (framework/core/engines/control-registry.mjs): every UI element kind,
 * down to a text span, has a framework control whose look comes from the skin. Fails when a registered control is not
 * exported from framework/react, its class is missing from framework/ui/axf.css, its style target is not a
 * customize.json target or component-tokens@1 family, its Kotlin twin is gone, or a raw tag is claimed twice; and when
 * a raw tag an app writes every day (span, label, a, hr, table, input…) has no control.
 *
 *   node framework/spec/check-control-registry.mjs [--json]
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTROL_ELEMENTS, checkControlRegistry, controlForRaw, styleSourceOf } from '../core/engines/control-registry.mjs';
import { COMPONENT_TOKEN_FAMILIES } from '../core/engines/component-tokens.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const index = read('framework/react/index.ts');
const exports = [...index.matchAll(/export\s*\{([^}]*)\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop().trim()).filter(Boolean));
const cssClasses = [...new Set([...read('framework/ui/axf.css').matchAll(/\.(fx-[A-Za-z0-9_-]+)/g)].map((m) => m[1]))];
const customizeTargets = Object.keys(JSON.parse(read('framework/schemas/customize.json')).targets ?? {});
const tokenFamilies = Object.keys(COMPONENT_TOKEN_FAMILIES);

const kotlinControls = [];
(function walk(dir) {
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (n === 'build' || n.startsWith('.')) continue;
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (n.endsWith('.kt')) for (const m of readFileSync(p, 'utf8').matchAll(/fun\s+(Axf[A-Z]\w*)/g)) kotlinControls.push(m[1]);
  }
})(join(ROOT, 'framework/android'));

const problems = checkControlRegistry({ exports, cssClasses, customizeTargets, tokenFamilies, kotlinControls });

/** Raw tags every app would reach for: each must name a control. */
const MUST_COVER = ['span', 'p', 'label', 'a', 'h1', 'h2', 'h3', 'hr', 'button', 'input', 'textarea', 'select', 'table', 'tr', 'td', 'th', 'dialog', 'nav', 'kbd', 'svg', 'div', 'ul', 'li'];
for (const t of MUST_COVER) if (!controlForRaw(t)) problems.push(`raw <${t}> has no framework control in control-registry@1`);

// the lookups behave
const ok = (cond, msg) => { if (!cond) problems.push(`lookup: ${msg}`); };
ok(controlForRaw('input', 'range')?.kind === 'slider', "input[type=range] → slider");
ok(controlForRaw('input', 'email')?.kind === 'text-field', 'input[type=email] falls back to text-field');
ok(controlForRaw('SPAN')?.kind === 'text', 'tags are case-insensitive');
ok(controlForRaw('role=switch')?.kind === 'switch', 'role=switch → switch');
ok(controlForRaw('blink') === null, 'unknown tag → null');
ok(styleSourceOf('customize:button')?.target === 'button' && styleSourceOf('nope') === null, 'styleSourceOf parses');

const deferred = CONTROL_ELEMENTS.filter((e) => !e.kotlin).map((e) => e.kind);
if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: !problems.length, elements: CONTROL_ELEMENTS.length, kotlinDeferred: deferred, problems }, null, 2));
else if (problems.length) { console.error(`control-registry@1: ${problems.length} problem(s)`); for (const p of problems) console.error(`  - ${p}`); }
else console.log(`control-registry@1: ok (${CONTROL_ELEMENTS.length} element kinds, each a framework control styled by the skin; Kotlin twins deferred: ${deferred.join(', ')})`);
process.exit(problems.length ? 1 : 0);
