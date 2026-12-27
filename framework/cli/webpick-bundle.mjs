#!/usr/bin/env node
/**
 * Makes the script the Android apps inject into their overlay WebViews (webpick@1, framework/spec/WEBPICK.md):
 * framework/core/dropdown.mjs and framework/core/webpick.mjs as one classic script, with the drop-down's stylesheet
 * (the fx-pick rules of framework/ui/axf.css) for pages that have none. Both apps (apps/phone-connect,
 * apps/console-droid) take it from framework/android/webpick/assets as it is, so there is one copy.
 *
 *   node framework/cli/webpick-bundle.mjs           # write it
 *   node framework/cli/webpick-bundle.mjs --check   # fails when the written file is not what the sources make
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BUNDLE = join(fw, 'android/webpick/assets/axf-webpick.js');

/** The names a module exports (`export function|const|let|class <name>`); anything else exported stops the bundle. */
function exportsOf(src, file) {
  const names = [...src.matchAll(/^export (?:async )?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  const other = src.split('\n').filter((l) => /^export\b/.test(l) && !/^export (?:async )?(?:function\*?|const|let|class)\s/.test(l));
  if (other.length) throw new Error(`${file}: only "export function|const|let|class" can be bundled, not: ${other[0]}`);
  return names;
}

const strip = (src) => src.replace(/^export (?=(?:async )?(?:function|const|let|class)\b)/gm, '');

/** The top-level rules of axf.css that are the drop-down's: from `.fx-pick-host` on, every rule that names fx-pick. */
export function pickCss(css) {
  const start = css.indexOf('.fx-pick-host');
  if (start < 0) throw new Error('framework/ui/axf.css has no .fx-pick-host rule');
  const out = [];
  let i = start;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i += 1;
    if (css.startsWith('/*', i)) { const end = css.indexOf('*/', i); i = end < 0 ? css.length : end + 2; continue; }
    const open = css.indexOf('{', i);
    if (open < 0) break;
    let depth = 0, j = open;
    for (; j < css.length; j += 1) { if (css[j] === '{') depth += 1; else if (css[j] === '}') { depth -= 1; if (depth === 0) break; } }
    const rule = css.slice(i, j + 1);
    if (!rule.includes('fx-pick')) break;
    out.push(rule.trim());
    i = j + 1;
  }
  return out.join('\n');
}

export function makeBundle() {
  const dd = readFileSync(join(fw, 'core/dropdown.mjs'), 'utf8');
  const wp = readFileSync(join(fw, 'core/webpick.mjs'), 'utf8');
  if (/^import\b/m.test(dd)) throw new Error('framework/core/dropdown.mjs must import nothing');
  const imp = /^import \{([^}]*)\} from '\.\/dropdown\.mjs';\n/m.exec(wp);
  if (!imp) throw new Error("framework/core/webpick.mjs must import only from './dropdown.mjs'");
  const body = wp.replace(imp[0], '');
  if (/^import\b/m.test(body)) throw new Error('framework/core/webpick.mjs imports more than ./dropdown.mjs');
  const ddNames = exportsOf(dd, 'dropdown.mjs');
  exportsOf(body, 'webpick.mjs');
  const wanted = imp[1].split(',').map((s) => s.trim()).filter(Boolean);
  for (const n of wanted) if (!ddNames.includes(n)) throw new Error(`webpick.mjs imports ${n}, which dropdown.mjs does not export`);
  const css = pickCss(readFileSync(join(fw, 'ui/axf.css'), 'utf8'));
  return [
    '/* axf-webpick.js: made by framework/cli/webpick-bundle.mjs from framework/core/dropdown.mjs, framework/core/webpick.mjs',
    ' * and the fx-pick rules of framework/ui/axf.css. Do not edit: change those, then run the bundle again. (webpick@1) */',
    '(function () {',
    "'use strict';",
    "if (window.axfWebPick && window.axfWebPick.contract === 'webpick@1') return;",
    `var dropdown = (function () {\n${strip(dd)}\nreturn { ${ddNames.join(', ')} };\n})();`,
    '(function () {',
    `var ${wanted.map((n) => `${n} = dropdown.${n}`).join(', ')};`,
    strip(body),
    `installWebPick(window, { css: ${JSON.stringify(css)} });`,
    '})();',
    '})();',
    '',
  ].join('\n');
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('webpick-bundle.mjs')) {
  const want = makeBundle();
  if (process.argv.includes('--check')) {
    const have = existsSync(BUNDLE) ? readFileSync(BUNDLE, 'utf8') : '';
    if (have !== want) { console.error('✗ framework/android/webpick/assets/axf-webpick.js is not what its sources make: run node framework/cli/webpick-bundle.mjs'); process.exit(1); }
    console.log('✓ axf-webpick.js matches its sources');
  } else {
    mkdirSync(dirname(BUNDLE), { recursive: true });
    writeFileSync(BUNDLE, want);
    console.log(`wrote ${BUNDLE.slice(fw.length - 'framework'.length)} (${want.length} bytes)`);
  }
}
