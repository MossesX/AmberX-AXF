#!/usr/bin/env node
/**
 * No code reads a retired asset type (build "the look is only a skin plus a colour theme", Dec 2026).
 *
 * The look is a skin plus a colour theme (skin-assets@1, engines/skin-assets.mjs). Design packages, style packages,
 * trims and the older appearance package are retired (retired-assets@1, engines/retired-assets-archive.mjs). This
 * test reads every tracked code file and manifest in the repo and fails when one of them names a retired type:
 *
 *   - a reader that is not in `STILL_READS` below names a retired type            → fails
 *   - a reader in `STILL_READS` names one more often than its recorded count      → fails
 *   - a retired type gets registered again, or gains files outside the archive    → fails (baked copies: --strict)
 *   - the archive is not sound (a retired file left without an archived copy)     → fails
 *   - `STILL_READS` / `STILL_LEFT` holds an entry that is no longer true          → fails (lower it in the same change)
 *
 * `STILL_READS` and `STILL_LEFT` are the readers and files that existed when the types were retired (Dec 22 2026);
 * they are what is still to move onto the skin and into the archive. Both only come down: nothing may be added to
 * them and no count may rise. With `--strict` (or AXF_RETIRED_STRICT=1) the lists are ignored and anything left
 * fails, which is the state the retirement ends in.
 *
 * Not readers: the archive itself, baked copies of the framework inside an app (`src/axf`, `assets/axf`; they
 * follow the framework on the next re-bake), the files a retired type owns (those are counted as files to archive),
 * the two engines that fold and archive the types and this test, tests and checks of those engines, and docs.
 *
 *   node framework/core/retired-assets.test.mjs             the test (CI)
 *   node framework/core/retired-assets.test.mjs --list      every reader, its types and count
 *   node framework/core/retired-assets.test.mjs --baseline  the lists as they would be written now
 *   node framework/core/retired-assets.test.mjs --strict    fail on anything left
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  RETIRED_ARCHIVE_MANIFEST, RETIRED_ARCHIVE_ROOT, RETIRED_ASSET_TYPES, archivePlan, archiveProblems, isBakedCopy, retiredOwnerOf,
} from './engines/retired-assets-archive.mjs';
import { FOLDED_TYPES, lookReadProblems } from './engines/skin-assets.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const args = new Set(process.argv.slice(2));
const STRICT = args.has('--strict') || process.env.AXF_RETIRED_STRICT === '1';

/** Code, and the manifests a reader declares its assets in. */
const CODE = /\.(ts|tsx|mts|mjs|cjs|js|jsx|py|kt|kts)$/;
const MANIFEST = /(^|\/)(axf\.manifest|project\.manifest|plugin|library)\.json$/;
/** Never readers: docs and records of past work, generated output, vendored code. */
const SKIP = /^(_claude|changes|sessions)\/|(^|\/)(node_modules|dist|build|__pycache__)\//;
/** The engines that fold and archive the retired types, and what tests them: they name the types to retire them. */
const RETIRERS = new Set([
  'framework/core/engines/skin-assets.mjs',
  'framework/core/engines/retired-assets-archive.mjs',
  'framework/core/retired-assets.test.mjs',
  'framework/spec/check-skin-assets.mjs',
  'framework/spec/check-skin-assets.mts',
  'framework/spec/check-retired-assets.mjs',
  'framework/spec/check-retired-assets.mts',
]);

/** How code names each retired type. `trim` is matched narrowly: the word is everywhere as a string method. */
const NAMES = {
  'design-package': /design-package|design_package|designpackage|DesignPackage|designPackage/g,
  'style-package': /style-package|style_package|stylepackage|StylePackage|stylePackage/g,
  'appearance-package': /appearance-package|appearance_package|appearancepackage|AppearancePackage|appearancePackage/g,
  trim: /\btrim@1\b|\bassets\/trim\/|\bTrim(Engine|Rules|Data)\b|\b(type|assetType|asset_type|kind|slot)\b["']?\s*(:|={1,3})\s*["']trim["']/g,
};

/** Is this repo path a place a reader of the look can be? */
export function isReader(path) {
  if (SKIP.test(path) || RETIRERS.has(path)) return false;
  if (path.startsWith(`${RETIRED_ARCHIVE_ROOT}/`) || isBakedCopy(path) || retiredOwnerOf(path)) return false;
  return CODE.test(path) || MANIFEST.test(path);
}

/** The retired types one source text names: `{ type: count }` (empty = it reads none). */
export function retiredReads(text) {
  const out = {};
  for (const type of FOLDED_TYPES) {
    const n = (String(text).match(NAMES[type]) ?? []).length;
    if (n) out[type] = n;
  }
  return out;
}

/**
 * Console plugins are recorded as one total, never by folder: framework code names no plugin (plugin-lifecycle@1,
 * a plugin must be removable with nothing left behind). A plugin that starts reading a retired type raises the total.
 */
const PLUGINS = 'apps/console-web/plugins/';
export const PLUGINS_KEY = `${PLUGINS}*`;
/** `found` with every plugin file folded into the one plugins entry: { key: { type: count } } and { key: [file…] }. */
export function grouped(found) {
  const reads = {}; const files = {};
  for (const [file, r] of Object.entries(found)) {
    const key = file.startsWith(PLUGINS) ? PLUGINS_KEY : file;
    reads[key] ??= {}; (files[key] ??= []).push(file);
    for (const [type, n] of Object.entries(r)) reads[key][type] = (reads[key][type] ?? 0) + n;
  }
  return { reads, files };
}

const total = (reads) => Object.values(reads).reduce((a, b) => a + b, 0);

/**
 * Compare what was found with what is recorded. `found` = { file: { type: count } }, `still` = { file: count }.
 * One plain line per problem.
 */
export function readerProblems(found, still = {}, { strict = false } = {}) {
  const out = [];
  if (strict) { for (const [file, reads] of Object.entries(found)) out.push(...lookReadProblems(file, Object.keys(reads))); return out.sort(); }
  const g = grouped(found);
  for (const [file, reads] of Object.entries(g.reads)) {
    const n = total(reads);
    const types = Object.keys(reads);
    if (!(file in still)) for (const one of g.files[file]) out.push(...lookReadProblems(one, Object.keys(found[one])));
    else if (n > still[file]) out.push(`${file}: reads retired asset types ${n} times, it was ${still[file]} when they were retired (${types.join(', ')}${file === PLUGINS_KEY ? `; in ${g.files[file].join(', ')}` : ''}); the count only comes down`);
  }
  for (const [file, n] of Object.entries(still)) {
    const now = g.reads[file] ? total(g.reads[file]) : 0;
    if (now < n) out.push(`${file}: now reads retired asset types ${now} times, STILL_READS says ${n}; ${now ? `lower it to ${now}` : 'take it out of STILL_READS'} (run with --baseline)`);
  }
  return out.sort();
}

/**
 * The same for what is still to archive: `left` = { type: { registered, files, baked } }, `still` = { type:
 * { registered, files } }. Baked copies are not recorded: a re-bake makes and drops them with the framework's own
 * files, so they are reported and only fail under --strict.
 */
export function leftProblems(left, still = {}, { strict = false } = {}) {
  const out = [];
  const zero = { registered: false, files: 0, baked: 0 };
  for (const type of RETIRED_ASSET_TYPES) {
    const now = left[type] ?? zero;
    const was = strict ? zero : { ...zero, ...still[type] };
    if (now.registered && !was.registered) out.push(`${type}: is a registered asset type (framework/schemas/asset-types.json); it is retired, a look is a skin plus a colour theme`);
    if (now.files > was.files) out.push(`${type}: ${now.files} files outside the archive, ${was.files} allowed; archive them under ${RETIRED_ARCHIVE_ROOT}/${type}/ or do not add them`);
    if (strict && now.baked) out.push(`${type}: ${now.baked} baked copies in apps; an app does not bake a retired type (re-bake it)`);
    if (strict) continue;
    if (!now.registered && was.registered) out.push(`${type}: left the registry, STILL_LEFT still says registered; set it to false (run with --baseline)`);
    if (now.files < was.files) out.push(`${type}: ${now.files} files left to archive, STILL_LEFT says ${was.files}; lower it (run with --baseline)`);
  }
  return out;
}

/* ------------------------------------------------------------------ what is still to move (only ever comes down) */

/** Retired types still registered and their files not yet archived. */
export const STILL_LEFT = /* @still-left */ {
  'design-package': { registered: true, files: 139 },
  'style-package': { registered: true, files: 131 },
} /* @end */;

/** Readers that named a retired type when the types were retired: file → times it names one. */
export const STILL_READS = /* @still-reads */ {
  'apps/axhub-web/axf.manifest.json': 1,
  'apps/console-web/axf.manifest.json': 1,
  'apps/console-web/plugins/*': 8,
  'apps/console-web/scripts/menu-reach.mts': 2,
  'apps/demo/axf.manifest.json': 1,
  'apps/expenses/src/packs/axs-studio.ts': 1,
  'apps/expenses/vendor/axf-core/src/brand/types.ts': 1,
  'apps/molly/axf.manifest.json': 1,
  'apps/phone-connect/axf.manifest.json': 1,
  'apps/text-threads/web/axf.manifest.json': 1,
  'apps/walkthrough-studio/axf.manifest.json': 1,
  'apps/xgallery-mockup/axf.manifest.json': 1,
  'apps/xgallery/axf.manifest.json': 1,
  'framework/android/axf-kernel/src/main/kotlin/ai/amberx/axf/kernel/engine/AppearanceEngine.kt': 1,
  'framework/cli/app-assets.mjs': 5,
  'framework/cli/asset-library.mjs': 24,
  'framework/cli/build-engine.mjs': 21,
  'framework/cli/ci-checks.mjs': 8,
  'framework/cli/skins.mjs': 7,
  'framework/core/engines/appearance.ts': 2,
  'framework/core/engines/demo-rules.d.mts': 1,
  'framework/core/engines/demo-rules.mjs': 7,
  'framework/core/engines/interface.ts': 21,
  'framework/core/engines/look-migration.mjs': 5,
  'framework/core/engines/roller.ts': 2,
  'framework/core/engines/skin-rules.mjs': 3,
  'framework/core/engines/skin.ts': 10,
  'framework/core/index.ts': 1,
  'framework/core/runtime.ts': 60,
  'framework/core/types.ts': 18,
  'framework/core/validate.ts': 8,
  'framework/libs/hubsync/sync.ts': 1,
  'framework/libs/settings/index.tsx': 1,
  'framework/spec/check-appearance-lock.mts': 1,
  'framework/spec/check-hub-look.mts': 31,
  'framework/spec/check-interface.mts': 10,
  'framework/spec/check-look-migration.mts': 10,
  'framework/spec/check-roller.mts': 2,
  'framework/spec/check-scale.mts': 3,
  'framework/spec/check-skin.mts': 9,
  'framework/spec/gen-fixtures.mts': 14,
} /* @end */;

/* ------------------------------------------------------------------ the scanner on known inputs */

const failures = [];
let checks = 0;
const ok = (cond, what) => { checks += 1; if (!cond) failures.push(what); };
const same = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);

same(retiredReads("rt.active('design-package')"), { 'design-package': 1 }, 'a design package type id is a read');
same(retiredReads("import { DesignPackageEngine } from './engines/designpackage';"), { 'design-package': 2 }, 'the engine and its file are reads');
same(retiredReads('const stylePackage = lib.get("style-package", id);'), { 'style-package': 2 }, 'a style package read');
same(retiredReads("slots['appearance-package']"), { 'appearance-package': 1 }, 'the older appearance package is retired too');
same(retiredReads("{ type: 'trim', id }  load('assets/trim/soft.json')  'trim@1'  new TrimEngine()"), { trim: 4 }, 'a trim read');
same(retiredReads("name.trim(); fixture['trim']; const trimmed = trimAlerts(list, 4); // trim the list"), {}, 'trimming a string is not a trim asset');
same(retiredReads("rt.active('skin'); rt.active('color-theme'); const skinPackage = 1;"), {}, 'a skin and a colour theme are the look');

ok(isReader('framework/react/AppShell.tsx') && isReader(`${PLUGINS}a-plugin/plugin.json`) && isReader('apps/demo/axf.manifest.json'), 'code and manifests are readers');
ok(!isReader('apps/demo/src/axf/core/runtime.ts') && !isReader('apps/phone-connect/app/src/main/assets/axf/assets/skin/soft.json'), 'a baked copy is not a reader');
ok(!isReader('framework/core/engines/designpackage.ts') && !isReader('framework/assets/style-package/soft.json'), 'a file a retired type owns is counted as a file to archive, not a reader');
ok(!isReader(`${RETIRED_ARCHIVE_ROOT}/design-package/framework/core/engines/designpackage.ts`), 'the archive is not a reader');
ok(!isReader('framework/core/engines/skin-assets.mjs') && !isReader('_claude/memory/STATUS.md') && !isReader('framework/spec/APPEARANCE-SOURCE.md'), 'the folding engines and docs are not readers');

const one = { 'a.ts': { 'design-package': 2 } };
same(readerProblems({}, {}), [], 'nothing found, nothing recorded: clean');
ok(readerProblems(one, {}).length === 1 && /a\.ts: reads the retired asset type "design-package"/.test(readerProblems(one, {})[0]), 'a new reader fails, named by the skin-assets engine');
same(readerProblems(one, { 'a.ts': 2 }), [], 'a recorded reader at its count passes');
ok(/only comes down/.test(readerProblems(one, { 'a.ts': 1 })[0] ?? ''), 'a recorded reader that reads more fails');
ok(/lower it to 2/.test(readerProblems(one, { 'a.ts': 5 })[0] ?? ''), 'a recorded count that is too high fails');
ok(/take it out/.test(readerProblems({}, { 'a.ts': 5 })[0] ?? ''), 'a recorded reader that stopped reading must leave the list');
const plug = { [`${PLUGINS}one/web/a.tsx`]: { 'design-package': 2 }, [`${PLUGINS}two/b.mjs`]: { 'style-package': 1 } };
same(readerProblems(plug, { [PLUGINS_KEY]: 3 }), [], 'console plugins are recorded as one total');
ok(readerProblems(plug, { [PLUGINS_KEY]: 2 }).length === 1 && /one\/web\/a\.tsx, .*two\/b\.mjs/.test(readerProblems(plug, { [PLUGINS_KEY]: 2 })[0]), 'a plugin that starts reading a retired type raises the total, and the plugins are named');
ok(readerProblems(plug, {}).length === 2 && readerProblems(plug, { [PLUGINS_KEY]: 3 }, { strict: true }).length === 2, 'unrecorded or strict: each plugin file fails by name');
ok(readerProblems(one, { 'a.ts': 2 }, { strict: true }).length === 1, 'strict: a recorded reader fails too');

const left = { 'design-package': { registered: true, files: 3, baked: 9 } };
same(leftProblems(left, left), [], 'what is recorded as left passes');
ok(leftProblems(left, {}).length === 2, 'a retired type that is registered again or has files outside the archive fails on each');
ok(leftProblems({ trim: { registered: false, files: 1, baked: 0 } }, left).some((l) => /^trim: 1 files outside the archive/.test(l)), 'a new file of a retired type fails');
ok(leftProblems({}, left).length === 2, 'a recorded count that is too high fails');
same(leftProblems({ 'design-package': { registered: true, files: 3, baked: 400 } }, left), [], 'baked copies come and go with a re-bake: reported, not recorded');
ok(leftProblems(left, left, { strict: true }).length === 3 && leftProblems({}, left, { strict: true }).length === 0, 'strict: anything left fails, nothing left passes');

/* ------------------------------------------------------------------ the repo */

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
let paths = null;
try { paths = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean).filter((p) => existsSync(join(ROOT, p))); }
catch (e) { failures.push(`could not list the repo's files (git ls-files: ${String(e.message).split('\n')[0]}); the readers were not checked`); }

const found = {};
const leftNow = {};
if (paths) {
  for (const p of paths) {
    if (!isReader(p)) continue;
    const reads = retiredReads(readFileSync(join(ROOT, p), 'utf8'));
    if (total(reads)) found[p] = reads;
  }
  const registry = JSON.parse(readFileSync(join(ROOT, 'framework/schemas/asset-types.json'), 'utf8')).types ?? {};
  const plan = archivePlan(paths);
  for (const type of RETIRED_ASSET_TYPES) {
    const { moves, drops } = plan.byType[type];
    if (registry[type] || moves || drops) leftNow[type] = { registered: !!registry[type], files: moves, baked: drops };
  }
  const manifestFile = join(ROOT, RETIRED_ARCHIVE_MANIFEST);
  let manifest = null;
  if (existsSync(manifestFile)) { try { manifest = JSON.parse(readFileSync(manifestFile, 'utf8')); } catch { failures.push(`${RETIRED_ARCHIVE_MANIFEST}: not valid JSON`); } }
  for (const line of archiveProblems({ paths, manifest, registry })) failures.push(line);
  checks += 1;
}

if (args.has('--list')) {
  for (const [file, reads] of Object.entries(found).sort()) console.log(`${String(total(reads)).padStart(4)}  ${file}  (${Object.keys(reads).join(', ')})`);
  for (const [type, l] of Object.entries(leftNow)) console.log(`left  ${type}: ${l.registered ? 'registered, ' : ''}${l.files} files to archive, ${l.baked} baked copies`);
  process.exit(0);
}
if (args.has('--baseline')) {
  const q = (s) => `'${s}'`;
  console.log('export const STILL_LEFT = /* @still-left */ {');
  for (const [type, l] of Object.entries(leftNow)) console.log(`  ${q(type)}: { registered: ${l.registered}, files: ${l.files} },`);
  console.log('} /* @end */;\n\nexport const STILL_READS = /* @still-reads */ {');
  for (const [file, reads] of Object.entries(grouped(found).reads).sort()) console.log(`  ${q(file)}: ${total(reads)},`);
  console.log('} /* @end */;');
  process.exit(0);
}

if (paths) {
  failures.push(...readerProblems(found, STILL_READS, { strict: STRICT }));
  failures.push(...leftProblems(leftNow, STILL_LEFT, { strict: STRICT }));
  checks += 2;
}

const readers = Object.keys(found).length;
const leftFiles = Object.values(leftNow).reduce((a, l) => a + l.files, 0);
const leftBaked = Object.values(leftNow).reduce((a, l) => a + l.baked, 0);
const state = readers || leftFiles || leftBaked || Object.keys(leftNow).length
  ? `still to move: ${readers} reader${readers === 1 ? '' : 's'}, ${leftFiles} files to archive, ${leftBaked} baked copies, registered: ${Object.entries(leftNow).filter(([, l]) => l.registered).map(([t]) => t).join(', ') || 'none'}`
  : 'nothing reads a retired asset type';
if (failures.length) {
  console.error(`retired-assets: ${failures.length} problem${failures.length === 1 ? '' : 's'}${STRICT ? ' (strict)' : ''}`);
  for (const f of failures.slice(0, 200)) console.error(`  ✗ ${f}`);
  if (failures.length > 200) console.error(`  … and ${failures.length - 200} more (--list shows every reader)`);
  process.exit(1);
}
console.log(`retired-assets: ok (${checks} checks; ${state})`);
