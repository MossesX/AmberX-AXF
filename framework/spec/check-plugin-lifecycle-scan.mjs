#!/usr/bin/env node
/* axf-check@1 {"id":"plugin-lifecycle-scan","command":"node framework/spec/check-plugin-lifecycle-scan.mjs","applies":["framework/cli/plugin-lifecycle.mjs","framework/spec/check-plugin-lifecycle-scan.mjs"],"rules":[{"text":"Naming a plugin from outside its folder is a stale reference: a path into the folder, the plugin id or the axf-plugin marker counts everywhere (tests included); a bare quoted folder name counts only in another plugin runtime code.","pattern":"apps/console-web/plugins/**"}],"generates":[]} */
/**
 * plugin-lifecycle@1 stale-reference scan: what counts as naming a plugin from outside its folder.
 * Builds a small console tree in a temp folder and scans it: a bare quoted folder name is a reference only in another
 * plugin's runtime code; a path, the plugin id or the marker is a reference everywhere, test files included.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'axf-lifecycle-scan-'));
process.env.AXF_ROOT = root;
delete process.env.AXF_PLUGINS_DIR;
const put = (rel, text) => { const f = join(root, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const P = 'apps/console-web/plugins';

put(`${P}/alpha/plugin.json`, JSON.stringify({ $axf: 'plugin@1', id: 'com.example.alpha', lifecycle: { $axf: 'plugin-lifecycle@1', mentions: ['docs/GUIDE.md'] } }));
put(`${P}/alpha/index.mjs`, "export const self = 'alpha';\n");
// another plugin's runtime code
put(`${P}/beta/run.mjs`, [
  "spawn(cli, ['alpha', 'list']);",                                  // 1 bare quoted name: a reference
  "spawn(cli, ['alpha', 'list']); // axf-not-plugin:alpha (a verb)", // 2 declared as the plugin's own vocabulary
  "const alphabet = 'alphas';",                                      // 3 not the name
  "import x from '../alpha/index.mjs';",                             // 4 relative import: not caught by name, see 5
  "import y from 'apps/console-web/plugins/alpha/index.mjs';",       // 5 path
  '',
].join('\n'));
// another plugin's tests, in each naming style
const testLines = [
  "af('alpha', 'list');",                                 // 1 bare quoted name: data in a test
  "join(tmp, 'plugins', 'alpha');",                       // 2 same
  "read('apps/console-web/plugins/alpha/plugin.json');",  // 3 path: still a reference
  "const id = 'com.example.alpha';",                      // 4 plugin id: still a reference
  '',
].join('\n');
put(`${P}/beta/test.mjs`, testLines);
put(`${P}/beta/run.test.mjs`, testLines);
put(`${P}/beta/test_server.py`, "x = 'alpha'\n");
put(`${P}/beta/contest.mjs`, "go('alpha');\n");   // not a test file: `.test.` must be its own name part
put(`${P}/beta/latest.mjs`, "go('alpha');\n");
put(`${P}/beta/schema.json`, '{ "enum": ["alpha"] }\n'); // data, not code
// outside the plugins folder
put('framework/cli/tool.mjs', "run('alpha');\nload('plugins/alpha/index.mjs');\n");
put('docs/GUIDE.md', 'Alpha does things. <!-- axf-plugin:alpha -->\nThe word alpha alone.\n');
put('docs/OTHER.md', 'Alpha again. <!-- axf-plugin:alpha -->\nNot this: <!-- axf-plugin:alpha-2 -->\n');

try {
  const { isTestFile, readManifest, scanReferences } = await import('../cli/plugin-lifecycle.mjs');

  for (const n of ['test.mjs', 'test.py', 'test_server.py', 'fix-cycle.test.mjs', 'banner.test.mts', 'a.test.tsx']) assert.equal(isTestFile(n), true, n);
  for (const n of ['contest.mjs', 'latest.mjs', 'testing.mjs', 'fix-cycle.mjs', 'a.test', 'x.testing.mjs', 'attest.py']) assert.equal(isTestFile(n), false, n);

  const refs = scanReferences(readManifest('alpha'));
  const at = (file) => refs.filter((r) => r.file === file).map((r) => r.line);
  assert.deepEqual(at(`${P}/beta/run.mjs`), [1, 5], 'runtime code: the bare quoted name and the path, not the declared word');
  for (const t of ['test.mjs', 'run.test.mjs']) assert.deepEqual(at(`${P}/beta/${t}`), [3, 4], `${t}: bare names are data, a path and the id still count`);
  assert.deepEqual(at(`${P}/beta/test_server.py`), []);
  assert.deepEqual(at(`${P}/beta/contest.mjs`), [1], 'a file that only ends in "test" is runtime code');
  assert.deepEqual(at(`${P}/beta/latest.mjs`), [1]);
  assert.deepEqual(at(`${P}/beta/schema.json`), [], 'a quoted name in data is a value');
  assert.deepEqual(at('framework/cli/tool.mjs'), [2], 'outside plugins only the path counts');
  assert.deepEqual(refs.filter((r) => r.file === 'docs/GUIDE.md').map((r) => [r.line, r.managed]), [[1, true]], 'a marker in a listed mention file is managed');
  assert.deepEqual(refs.filter((r) => r.file === 'docs/OTHER.md').map((r) => [r.line, r.managed]), [[1, false]], 'a marker elsewhere is stale; alpha-2 is another plugin');
  assert.equal(refs.some((r) => r.file.startsWith(`${P}/alpha/`)), false, 'the plugin never references itself');
  console.log('plugin-lifecycle scan: ok');
} finally {
  rmSync(root, { recursive: true, force: true });
}
