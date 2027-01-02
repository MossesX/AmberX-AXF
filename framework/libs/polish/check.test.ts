/**
 * polish-check@1 tests: no app writes its own keyframes, times or sounds (framework/libs/polish/check.ts).
 *
 *   npx -y tsx framework/libs/polish/check.test.ts
 *
 * Small fixtures in a folder of their own, shaped like the repo (apps/devconsole/plugins/<one each>): an app with its
 * own @keyframes fails; an app with a literal transition time fails; an app that plays its own sound fails; an app
 * that only uses the library's tokens and pieces passes; the polish library and the looktokens and customize engines
 * pass. Then the known offenders list: a unit on it is a warning, a unit not on it fails, a listed unit in a new kind
 * fails, a listed unit that is clean again is named. Last, the real repo: nothing outside the list offends and the
 * old console is not looked at.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  KNOWN_OFFENDERS, POLISH_ALLOWED, POLISH_KINDS, judgePolish, polishAllowed, polishCheck, polishFindingsInText, polishUnits,
  type PolishFinding, type PolishKind,
} from './check';

async function main() {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const os = await import('node:' + 'os');
const url = await import('node:' + 'url');
const proc = (globalThis as any).process;

const here = path.dirname(url.fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');

let passed = 0;
const failures: string[] = [];
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (e) { failures.push(name); console.error(`  ✗ ${name}\n    ${(e as Error).message}`); }
}
function ok(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const show = (fs2: PolishFinding[]) => fs2.map((f) => `${f.file}:${f.line} ${f.rule} ${f.found}`).join('; ') || '(none)';

/** A fixture repo: one plugin folder per entry, files by name. */
function fixture(plugins: Record<string, Record<string, string>>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'axf-polish-check-'));
  for (const [plugin, files] of Object.entries(plugins)) {
    for (const [name, text] of Object.entries(files)) {
      const at = path.join(root, 'apps/devconsole/plugins', plugin, name);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
    }
  }
  return root;
}
async function checkFixture(plugins: Record<string, Record<string, string>>, known: Record<string, readonly PolishKind[]> = {}) {
  const root = fixture(plugins);
  try { return await polishCheck({ root, known }); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

console.log('polish check: fixtures');

await test('an app with its own @keyframes fails, named by file and line with what to use', async () => {
  const r = await checkFixture({ spinny: { 'page.css': '.a { color: var(--fx-text); }\n@keyframes spinny-turn { to { transform: rotate(1turn); } }\n' } });
  ok(!r.ok, 'the check passed an app with its own @keyframes');
  const f = r.errors.find((x) => x.kind === 'keyframes');
  ok(f, `no keyframes finding: ${show(r.errors)}`);
  ok(f.unit === 'devconsole/plugins/spinny', `unit ${f.unit}`);
  ok(f.file === 'apps/devconsole/plugins/spinny/page.css' && f.line === 2, `named ${f.file}:${f.line}`);
  ok(/polish library/.test(f.fix), `the fix does not name the library: ${f.fix}`);
});

await test('element.animate with frames of its own fails', async () => {
  const r = await checkFixture({ wiggle: { 'page.ts': 'export function go(el: HTMLElement) {\n  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });\n}\n' } });
  ok(!r.ok && r.errors.some((f) => f.rule === 'animate-call' && f.line === 2), `animate() not found: ${show(r.errors)}`);
});

await test('an app with a literal transition time fails (stylesheet, style object, style property, inline style)', async () => {
  const r = await checkFixture({
    slow: {
      'page.css': '.a { transition: opacity 200ms; }\n',
      'page.tsx': 'export const s = { transitionDuration: \'.3s\' };\n',
      'page.mjs': 'export function f(el) { el.style.animationDelay = "1s"; }\n',
      'page.html': '<div style="transition: transform var(--fx-motion) cubic-bezier(.2,1,.3,1)"></div>\n',
    },
  });
  ok(!r.ok, 'the check passed literal times');
  const files = new Set(r.errors.filter((f) => f.kind === 'times').map((f) => path.basename(f.file)));
  for (const f of ['page.css', 'page.tsx', 'page.mjs', 'page.html']) ok(files.has(f), `no literal time found in ${f}: ${show(r.errors)}`);
  ok(r.errors.every((f) => /var\(--fx-motion\)/.test(f.fix)), 'a times fix does not name the tokens');
});

await test('a literal easing beside a token time fails', async () => {
  const r = await checkFixture({ eased: { 'page.css': '.a { transition: opacity var(--fx-motion) ease-out; }\n' } });
  ok(!r.ok && r.errors.some((f) => f.kind === 'times' && /ease-out/.test(f.found)), `ease-out not found: ${show(r.errors)}`);
});

await test('an app that plays its own sound fails (Audio, a sound file, AudioContext, vibrate)', async () => {
  const r = await checkFixture({
    loud: {
      'page.ts': 'export function ding() {\n  new Audio("ding.mp3").play();\n}\nexport function beep() { const c = new AudioContext(); return c; }\nexport function buzz() { navigator.vibrate(30); }\n',
      'assets/ding.wav': 'RIFF',
    },
  });
  ok(!r.ok, 'the check passed an app with its own sounds');
  const rules = new Set(r.errors.filter((f) => f.kind === 'sounds').map((f) => f.rule));
  for (const rule of ['audio-element', 'audio-url', 'audio-context', 'vibrate', 'audio-file']) ok(rules.has(rule), `${rule} not found: ${show(r.errors)}`);
});

await test('an app that only uses the library\'s tokens and pieces passes', async () => {
  const r = await checkFixture({
    neat: {
      'page.css': [
        '/* a comment about @keyframes and transition: 200ms is not code */',
        '.a { transition: opacity var(--fx-motion) var(--fx-ease), transform calc(var(--fx-motion) * 2) var(--fx-ease); }',
        '.b { animation: axf-polish-rise var(--fx-motion) var(--fx-ease) both; }',
        '.c { transition: none; animation: none; }',
        '.d { transition-duration: var(--fx-motion); transition-timing-function: var(--fx-ease); }',
        '',
      ].join('\n'),
      'page.tsx': [
        '// new Audio("x.mp3") in a comment is not a sound',
        'export const style = { transition: \'opacity var(--fx-motion) var(--fx-ease)\' };',
        'export const piece = { motion: \'rise\', sound: \'tap\', strength: 0.5 };',
        'export const timeout = setTimeout(() => undefined, 200);',
        '',
      ].join('\n'),
      'plugin.json': '{ "polish": { "motion": "up", "sound": "off" } }\n',
      'page.test.ts': 'el.animate([{ opacity: 0 }], 200); // tests are not the app\'s own screen\n',
    },
  });
  ok(r.ok && r.findings.length === 0, `a tokens-only app failed: ${show(r.findings)}`);
});

await test('the polish library and the looktokens and customize engines pass', async () => {
  for (const a of ['framework/libs/polish/', 'framework/core/engines/polish.mjs', 'framework/core/engines/looktokens.ts', 'framework/core/engines/customize.ts']) ok(POLISH_ALLOWED.includes(a), `${a} is not allowed`);
  ok(polishAllowed('framework/libs/polish/index.ts') && polishAllowed('framework/libs/polish/polish.css'), 'a file of the library is not allowed');
  ok(!polishAllowed('framework/libs/polished/x.css') && !polishAllowed('framework/core/engines/looktokens.test.ts'), 'a neighbour is allowed by mistake');
  // the engines really write keyframes: without the allowance they would be found. The one set lives in the polish
  // engine; looktokens and customize take theirs from it (each imports the set and writes no @keyframes of its own)
  const engine = fs.readFileSync(path.join(repo, 'framework/core/engines/polish.mjs'), 'utf8');
  const looktokens = fs.readFileSync(path.join(repo, 'framework/core/engines/looktokens.ts'), 'utf8');
  const customize = fs.readFileSync(path.join(repo, 'framework/core/engines/customize.ts'), 'utf8');
  ok(polishFindingsInText('polish.mjs', engine).some((f) => f.kind === 'keyframes'), 'the polish engine has no keyframes to allow');
  ok(/from '\.\/polish\.mjs'/.test(looktokens) && !/@keyframes/.test(looktokens.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), 'looktokens does not take its keyframes from the one set');
  ok(/from '\.\/polish\.mjs'/.test(customize) && !/@keyframes/.test(customize.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), 'customize does not take its keyframes from the one set');
  // and with it, the real files pass
  const r = await polishCheck({ root: repo, known: {}, units: [{ id: 'engines', dir: 'framework/core/engines' }, { id: 'polish', dir: 'framework/libs/polish' }] });
  const mine = r.findings.filter((f) => /\/(?:looktokens\.ts|customize\.ts|polish\.mjs)$/.test(f.file) || f.file.startsWith('framework/libs/polish/'));
  ok(mine.length === 0, `the library or an engine was found: ${show(mine)}`);
  // a fixture library folder of its own is allowed whatever it holds
  const root = fixture({});
  try {
    fs.mkdirSync(path.join(root, 'framework/libs/polish'), { recursive: true });
    fs.writeFileSync(path.join(root, 'framework/libs/polish/polish.css'), '@keyframes axf-polish-rise { from { opacity: 0 } }\n.a { transition: opacity 200ms ease; }\n');
    fs.writeFileSync(path.join(root, 'framework/libs/polish/tap.ogg'), 'OggS');
    const f = await polishCheck({ root, known: {} });
    ok(f.ok && f.findings.length === 0, `the library folder was found: ${show(f.findings)}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

console.log('polish check: known offenders');

await test('a unit on the known offenders list is a warning; a unit not on it fails', async () => {
  const plugins = { listed: { 'a.css': '.a { transition: opacity 200ms; }\n' }, fresh: { 'a.css': '.a { transition: opacity 200ms; }\n' } };
  const r = await checkFixture(plugins, { 'devconsole/plugins/listed': ['times'] });
  ok(r.warnings.length === 1 && r.warnings[0]?.unit === 'devconsole/plugins/listed', `warnings: ${show(r.warnings)}`);
  ok(!r.ok && r.errors.length === 1 && r.errors[0]?.unit === 'devconsole/plugins/fresh', `errors: ${show(r.errors)}`);
  const alone = await checkFixture({ listed: plugins.listed }, { 'devconsole/plugins/listed': ['times'] });
  ok(alone.ok, 'a listed unit alone failed');
});

await test('a listed unit offending in a kind it is not listed for fails', async () => {
  const r = await checkFixture({ listed: { 'a.css': '.a { transition: opacity 200ms; }\n@keyframes listed-new { to { opacity: 1 } }\n' } }, { 'devconsole/plugins/listed': ['times'] });
  ok(!r.ok && r.errors.every((f) => f.kind === 'keyframes') && r.errors.length === 1, `errors: ${show(r.errors)}`);
});

await test('a listed unit that is clean again is named, so its line can go', async () => {
  const r = await checkFixture({ tidy: { 'a.css': '.a { transition: opacity var(--fx-motion) var(--fx-ease); }\n' } }, { 'devconsole/plugins/tidy': ['times', 'sounds'] });
  ok(r.ok, 'a clean unit failed');
  const c = r.cleared.find((x) => x.unit === 'devconsole/plugins/tidy');
  ok(c && c.kinds.includes('times') && c.kinds.includes('sounds'), `cleared: ${JSON.stringify(r.cleared)}`);
  const j = judgePolish([], [], { gone: ['times'] });
  ok(j.cleared.some((x) => x.unit === 'gone'), 'a listed unit that is not there any more is not named');
});

console.log('polish check: the real repo');

await test('the known offenders list names only real units and real kinds', async () => {
  const units = (await polishUnits(repo)).map((u) => u.id);
  for (const [unit, kinds] of Object.entries(KNOWN_OFFENDERS)) {
    ok(units.includes(unit), `${unit} is on the list but is not a unit the check looks at`);
    ok(kinds.length > 0 && kinds.every((k) => (POLISH_KINDS as readonly string[]).includes(k)), `${unit} has a kind that is not one: ${kinds.join(', ')}`);
  }
});

await test('no plugin of the new console is on the known offenders list', () => {
  const listed = Object.keys(KNOWN_OFFENDERS).filter((u) => u.startsWith('devconsole/plugins/'));
  ok(listed.length === 0, `plugins on the list: ${listed.join(', ')}`);
});

await test('nothing in the new console or the framework offends outside the known list; the old console is not looked at', async () => {
  const r = await polishCheck();
  ok(r.units.includes('devconsole') && r.units.includes('framework/ui') && r.units.some((u) => u.startsWith('devconsole/plugins/')), `units: ${r.units.join(', ')}`);
  ok(!r.units.some((u) => /console-web/.test(u)) && !r.findings.some((f) => f.file.startsWith('apps/console-web/')), 'the old console was looked at');
  ok(!r.findings.some((f) => polishAllowed(f.file)), 'an allowed file was found');
  ok(r.ok, `new keyframes, times or sounds of its own: ${show(r.errors)}`);
  for (const c of r.cleared) console.log(`    note: ${c.unit} no longer writes its own ${c.kinds.join(', ')}: take it off KNOWN_OFFENDERS`);
  console.log(`    ${r.units.length} units, ${r.files} files, ${r.warnings.length} known (warnings)`);
});

console.log(failures.length ? `\n✗ polish check: ${failures.length} failed, ${passed} passed` : `\n✓ polish check: ${passed} passed`);
proc.exitCode = failures.length ? 1 : 0;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
