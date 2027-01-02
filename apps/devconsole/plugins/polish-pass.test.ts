/**
 * Polish pass over every plugin of the new console (build p-1bf9c395, the last steps of Polish p-61bbc6a4).
 *
 *   npx -y tsx apps/devconsole/plugins/polish-pass.test.ts
 *
 * No plugin of the new console is on the polish check's known offenders list, and the polish check
 * (framework/libs/polish/check.ts) run over every folder under apps/devconsole/plugins, read from disk (a to m,
 * n to z, X Gallery and any that start with a digit), finds no keyframes, times or sounds of their own.
 */
import { KNOWN_OFFENDERS, polishCheck, polishUnits, type PolishFinding } from '../../../framework/libs/polish/check';

async function main() {
  const fs = await import('node:' + 'fs');
  const path = await import('node:' + 'path');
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
  const show = (fs2: PolishFinding[]) => fs2.map((f) => `${f.file}:${f.line} ${f.rule} ${f.found}`).join('\n    ') || '(none)';

  const folders = (fs.readdirSync(here, { withFileTypes: true }) as any[])
    .filter((d) => d.isDirectory() && !['node_modules', 'reference', 'dist', 'build', '.git', '__pycache__', 'fixtures', 'shots'].includes(d.name))
    .map((d) => d.name as string)
    .sort();

  console.log('polish pass: every plugin of the new console');

  await test('there are plugin folders to look at, X Gallery among them', () => {
    ok(folders.length > 0, 'no plugin folders found');
    ok(folders.includes('xgallery'), `xgallery is not there: ${folders.join(', ')}`);
  });

  await test('no plugin of the new console is on the known offenders list', () => {
    const listed = Object.keys(KNOWN_OFFENDERS).filter((u) => u.startsWith('devconsole/plugins/'));
    ok(listed.length === 0, `plugins on the list: ${listed.join(', ')}`);
  });

  const units = await polishUnits(repo, { app: [], each: ['apps/devconsole/plugins'], parts: [] });
  const r = await polishCheck({ root: repo, units, known: {} });

  await test('the check looks at every plugin folder on disk', () => {
    const ids = units.map((u) => u.id.replace(/^devconsole\/plugins\//, ''));
    const missing = folders.filter((f) => !ids.includes(f));
    ok(missing.length === 0, `not looked at: ${missing.join(', ')}`);
  });

  const groups: [string, (name: string) => boolean][] = [
    ['a to m', (n) => /^[a-m]/i.test(n) && n !== 'xgallery'],
    ['n to z', (n) => /^[n-z]/i.test(n) && n !== 'xgallery'],
    ['X Gallery', (n) => n === 'xgallery'],
    ['starting with a digit', (n) => /^\d/.test(n)],
  ];
  for (const [label, inGroup] of groups) {
    const names = folders.filter(inGroup);
    await test(`plugins ${label} (${names.join(', ') || 'none'}) write no keyframes, times or sounds of their own`, () => {
      const hits = r.findings.filter((f) => names.includes(f.unit.replace(/^devconsole\/plugins\//, '')));
      ok(hits.length === 0, `findings:\n    ${show(hits)}`);
    });
  }

  await test('the check over every plugin has no findings and passes', () => {
    ok(r.findings.length === 0 && r.ok, `findings:\n    ${show(r.findings)}`);
    console.log(`    ${r.units.length} plugins, ${r.files} files`);
  });

  console.log(failures.length ? `\n✗ polish pass: ${failures.length} failed, ${passed} passed` : `\n✓ polish pass: ${passed} passed`);
  proc.exitCode = failures.length ? 1 : 0;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
