/**
 * {{PLUGIN_ID}}: its page is wired for edit mode (edit-pages@1), made by `axf create-plugin`.
 *
 *   npx -y tsx page.test.ts
 *
 * Runs its `screen` command with a stand-in context (its settings at their defaults, then empty) at a phone's width
 * and a computer's, and asks `editPageProblems` with the pieces plugin.json lists as fixed (`edit.fixed`). Fails when
 * a block, a tab or a tool has no id or no name, an id is there twice, a fixed piece is not on the page or has no
 * reason, or a piece's id is not the same on every draw.
 *
 * A test is not the plugin's code (the host never loads it), so it may reach the framework: where it is was written
 * here when the plugin was made; AXF_FRAMEWORK_CORE (the framework's core folder) says so when the plugin has moved.
 */
const here = new URL('.', import.meta.url);
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const core = env.AXF_FRAMEWORK_CORE ? new URL(`file://${env.AXF_FRAMEWORK_CORE.replace(/\/?$/, '/')}`) : new URL('{{FRAMEWORK_CORE}}/', here);

type Setting = { key: string; default?: unknown };
type Fixed = { piece: string; reason: string };

async function main() {
  const fs = await import('node:fs');
  const editPages = await import(new URL('edit-pages.ts', core).href);
  const pageEngine = await import(new URL('engines/page.ts', core).href);
  const { commands } = await import(new URL('index.ts', here).href);
  const manifest = JSON.parse(fs.readFileSync(new URL('plugin.json', here), 'utf8')) as { id: string; settings?: Setting[]; edit?: { fixed?: Fixed[] } };
  const fixed: Fixed[] = manifest.edit?.fixed ?? [];
  const defaults = Object.fromEntries((manifest.settings ?? []).map((s) => [s.key, s.default]));

  const failures: string[] = [];
  const check = (what: string, problems: string[]) => {
    if (problems.length) failures.push(`${what}:\n    ${problems.join('\n    ')}`);
    else console.log(`  ✓ ${what}`);
  };
  const draw = (settings: Record<string, unknown>, width: number) => commands.screen({ width }, {
    id: manifest.id,
    engines: { get: (name: string) => (name === 'page' ? pageEngine : undefined) },
    settings: { get: async (key: string) => settings[key] },
  });

  const draws = [
    ['its settings at their defaults, on a phone', await draw(defaults, 400)],
    ['its settings at their defaults, on a computer', await draw(defaults, 1400)],
    ['its settings empty', await draw({}, 1400)],
  ] as const;
  for (const [what, page] of draws) {
    check(`${what}: the page is a page@1 document`, pageEngine.pageProblems(page));
    check(`${what}: every block, tab and tool has an id and a name, and no id is there twice`, editPages.editPageProblems(page, fixed));
  }
  const ids = draws.slice(0, 2).map(([, page]) => editPages.editScreenOf(page, { plugin: manifest.id, fixed }).parts.map((p: { id: string }) => p.id).join(' '));
  check('a piece has the same id on every draw', ids.every((x) => x === ids[0]) ? [] : ids);
  check('the page has pieces edit mode can reach', ids[0] ? [] : ['no piece on the page has an id and a name']);

  if (failures.length) throw new Error(`${manifest.id} page: ${failures.length} failure(s)\n  ✗ ${failures.join('\n  ✗ ')}`);
  console.log(`${manifest.id} page: wired for edit mode`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); (globalThis as { process?: { exit(code: number): void } }).process?.exit(1); });
