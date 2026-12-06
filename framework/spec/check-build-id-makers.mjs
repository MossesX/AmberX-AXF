#!/usr/bin/env node
/* axf-check@1 {"id":"build-id-makers","command":"node framework/spec/check-build-id-makers.mjs","applies":["framework/**","apps/console-web/**","deploy/**","services/**","framework/spec/check-build-id-makers.mjs"],"rules":[{"text":"A build ID is made in exactly one place: makeBuildId in framework/core/build-id.mjs, run by createBuildIdSync in framework/cli/build-id.mjs when Plan Studio creates a plan.","pattern":"framework/core/build-id.mjs"},{"text":"No other file uses the maker's naming helpers (shortBuildId, uniqueBuildId) or calls makeBuildId.","pattern":"framework/**"},{"text":"createBuildId / createBuildIdSync are called only by the maker's CLI and Plan Studio's plan creation; everything else asks with requestBuildId / requestBuildIdSync / POST /api/build-id.","pattern":"apps/console-web/**"},{"text":"No file defines its own maker (a function or const named like makeBuildId, newBuildId, genBuildId, buildIdFor…) in JS, TS or Python.","pattern":"apps/console-web/**"},{"text":"No file names a build with a template string or an id worked out from a title or a name (slug, lower-cased replace, random or time suffix).","pattern":"deploy/**"},{"text":"A line that must keep a flagged shape for another reason says so with `build-id-makers: ok (<why>)` on the same line.","pattern":"framework/**"}],"generates":[]} */
/**
 * One build ID maker (build-id@1, framework/spec/BUILD-ID.md). Brett, Nov 30 2026: "a check that fails if any file
 * other than the one VPS maker generates a build id."
 *
 * A build ID is made in exactly one place: `makeBuildId` in framework/core/build-id.mjs, run on the VPS by
 * `createBuildIdSync` in framework/cli/build-id.mjs when a plan is created in Plan Studio. This check reads the source
 * of the framework, the console (server, plugins, its own src), the deploy scripts and the services, and fails when
 * anything else:
 *
 *   slug-helper     uses the maker's naming helpers (`shortBuildId`, `uniqueBuildId`) outside the maker's own file
 *   maker-call      calls `makeBuildId` anywhere but framework/cli/build-id.mjs
 *   create-call     calls `createBuildId` / `createBuildIdSync` anywhere but the maker's CLI and Plan Studio's plan
 *                   creation (everything else asks: requestBuildId / requestBuildIdSync / POST /api/build-id)
 *   own-maker       defines its own maker (a function or const named like makeBuildId, newBuildId, uniqueBuildId,
 *                   genBuildId, buildIdFor/From…, in JS, TS or Python)
 *   id-from-template  names a build with a template (`const id = `prefix-${…}``) in a file that files builds
 *   id-from-title   gives a build an id worked out from a title or a name (a slug, a lower-cased replace, a random or
 *                   time suffix) on a line that names a build id
 *
 * Tests and checks may call the maker (they test it); baked framework copies (apps/<app>/src/axf) are the same file,
 * checked once at the source. A line that must keep a flagged shape for a reason that is not id making says so with
 * `build-id-makers: ok (<why>)` on the same line.
 *
 *   node framework/spec/check-build-id-makers.mjs            check (CI); exit 1 with every finding
 *   node framework/spec/check-build-id-makers.mjs --json     the findings as JSON
 * Every run first proves each rule still fires on a known bad sample and stays quiet on a known good one.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAKER = 'framework/core/build-id.mjs';
const MAKER_IO = 'framework/cli/build-id.mjs';
/** Who may call the maker's IO: its own CLI, and the place a plan is created (one line per caller, so a removed plugin takes its line with it). */
const CREATORS = [MAKER_IO];
CREATORS.push('apps/console-web/plugins/plan-studio-2/tree.mjs'); // axf-plugin:plan-studio-2
const SCAN = ['framework', 'apps/console-web/server', 'apps/console-web/plugins', 'apps/console-web/src', 'apps/console-web/scripts', 'deploy', 'services'];
const EXT = /\.(mjs|js|cjs|ts|tsx|mts|py|sh)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '__pycache__', '.venv', 'fixtures', 'fixtures-journal']);
const posix = (p) => p.split(sep).join('/');
/** A baked copy of the framework inside an app, a type declaration of the maker, or this check: not a second maker. */
const isCopy = (rel) => /^apps\/[^/]+\/src\/axf\//.test(rel) || rel === 'framework/core/build-id.d.mts' || rel === 'framework/spec/check-build-id-makers.mjs';
/** Tests and checks: they call the maker to test it. */
const isTest = (rel) => /(^|\/)(test|tests|__tests__)\//.test(rel) || /(\.test\.|\.spec\.|(^|\/)test[-_.][^/]*$|(^|\/)test_[^/]*\.py$|(^|\/)test\.(mjs|py)$)/.test(rel) || /^framework\/spec\/check-[^/]+\.(mjs|mts)$/.test(rel);
/** Files that file builds with the orchestrator or the pending list (where a home-made `id` becomes a build ID). */
const FILES_BUILDS = /^(deploy\/expected-state\/(cause-core|watchdog)\.mjs|deploy\/lander\/[^/]+\.mjs|apps\/console-web\/plugins\/(build-orchestrator|pipeline-autofixer|systems-check|plan-studio-2)\/[^/]+\.mjs|framework\/cli\/(claude-project|pending|project-seed)\.mjs|framework\/plan\/[^/]+\.mjs)$/;
const OK_MARK = /build-id-makers:\s*ok\s*\(/;

const RULES = [
  { id: 'slug-helper', re: /\b(shortBuildId|uniqueBuildId)\b/, allow: (rel) => rel === MAKER,
    why: 'uses the maker\'s naming helpers: only framework/core/build-id.mjs turns words into a build ID' },
  { id: 'maker-call', re: /\bmakeBuildId\s*\(/, allow: (rel) => rel === MAKER || rel === MAKER_IO,
    why: 'calls the maker directly: only framework/cli/build-id.mjs (createBuildIdSync, on the VPS) does' },
  { id: 'create-call', re: /\bcreateBuildId(Sync)?\s*\(/, allow: (rel) => CREATORS.includes(rel),
    why: 'makes a build ID itself: ask for one instead (requestBuildId / requestBuildIdSync / POST /api/build-id)' },
  { id: 'own-maker', re: /\b(?:function\s+|const\s+|let\s+|var\s+|def\s+)(?:make|new|unique|gen(?:erate)?|next|mint|derive)_?[Bb]uild_?[Ii]d\w*\s*[=(]|\b(?:function\s+|const\s+|def\s+)build_?[Ii]d(?:For|From|Of[A-Z]|_for|_from)\w*\s*[=(]|\bconst\s+buildId\s*=\s*\([^)]*\)\s*=>/, allow: (rel) => rel === MAKER,
    why: 'defines its own build ID maker: there is one, makeBuildId in framework/core/build-id.mjs' },
  // a build named by a template with a prefix (`const id = \`fix-${slug(key)}-${hash(x)}\`` then filed as a build)
  { id: 'id-from-template', re: /\b(?:const|let|var)\s+id\s*=\s*`[^`]*\$\{[^`]*`[^;]*;?\s*$|\baction:\s*'add',\s*id:\s*`/, allow: (rel) => rel === MAKER || !FILES_BUILDS.test(rel),
    why: 'names a build with a template in a file that files builds: the id comes from the maker (leave it out and the orchestrator asks for one)' },
  { id: 'id-from-title', re: /\b(?:build_?[Ii]d|buildID|bid)\b\s*(?:=|:)\s*[^=;]*\b(?:slug(?:ify|Words)?\s*\(|(?:title|name)\b[^;]*\.(?:toLowerCase|lower)\s*\(\)[^;]*(?:replace|sub)\s*\(|randomUUID\s*\(|Math\.random\s*\(|Date\.now\s*\(|uuid\d?\s*\(|secrets\.|time\.time\s*\()/, allow: (rel) => rel === MAKER,
    why: 'works a build ID out from a title, a random value or the time: a build ID is never derived, it is asked for' },
];

/** Findings of one file's text. Pure (the self-test and the scan both use it). */
export function findingsOf(rel, text) {
  if (isCopy(rel) || isTest(rel)) return [];
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (OK_MARK.test(line)) continue;
    const code = stripComment(line, rel);
    if (!code.trim()) continue;
    for (const r of RULES) {
      if (r.allow(rel) || !r.re.test(code)) continue;
      // an import line names the helper without using it here: the use is flagged where it is called
      if (r.id !== 'slug-helper' && /^\s*(import|export)\b.*\bfrom\b/.test(code)) continue;
      out.push({ file: rel, line: i + 1, rule: r.id, why: r.why, text: line.trim().slice(0, 200) });
    }
  }
  return out;
}

/** The line without a trailing line comment and without a whole-line or block comment body (strings are left alone). */
function stripComment(line, rel) {
  const t = line.trim();
  if (rel.endsWith('.py') || rel.endsWith('.sh')) return t.startsWith('#') ? '' : line.replace(/\s#\s.*$/, '');
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
  return line.replace(/\s\/\/\s.*$/, '');
}

function* walk(dir) {
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (SKIP_DIRS.has(n)) continue;
    const p = join(dir, n);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) yield* walk(p);
    else if (EXT.test(n) && st.size < 3_000_000) yield p;
  }
}

export function scan(root = ROOT) {
  const findings = []; let files = 0;
  for (const top of SCAN) for (const f of walk(join(root, top))) {
    const rel = posix(relative(root, f));
    files += 1;
    findings.push(...findingsOf(rel, readFileSync(f, 'utf8')));
  }
  return { files, findings };
}

/** Each rule on a sample that must be flagged and one that must not: a rule that stopped firing fails the check. */
export function selfTest() {
  const bad = [
    ['slug-helper', 'apps/console-web/plugins/x/a.mjs', "const id = uniqueBuildId(title, taken);"],
    ['slug-helper', 'framework/plan/store.mjs', "import { shortBuildId } from '../core/build-id.mjs';"],
    ['maker-call', 'apps/console-web/plugins/x/a.mjs', "const made = makeBuildId({ title });"],
    ['create-call', 'apps/console-web/plugins/build-orchestrator/pipeline.mjs', "const { id } = createBuildIdSync({ title: t });"], // axf-plugin:build-orchestrator
    ['own-maker', 'deploy/lander/x.mjs', "function newBuildId(title) { return title; }"],
    ['own-maker', 'apps/console-web/plugins/plan-studio-2/tree.mjs', "const buildId = (title, taken) => { return base; };"], // axf-plugin:plan-studio-2
    ['own-maker', 'apps/console-web/server/x.py', "def make_build_id(title: str) -> str:"],
    ['id-from-title', 'framework/cli/x.mjs', "const buildId = slug(title).slice(0, 40);"],
    ['id-from-title', 'apps/console-web/server/x.py', "build_id = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-') if False else slugify(title)"],
    ['id-from-title', 'deploy/x.mjs', "const bid = `fix-${Date.now()}`;"],
    ['id-from-template', 'deploy/expected-state/cause-core.mjs', "  const id = `${FIX_PREFIX}${slug(l.key, 30) || 'unknown'}-${hash(x.id)}`;"],
    ['id-from-template', 'framework/cli/claude-project.mjs', "      const id = `port-${name}`;"],
  ];
  const good = [
    [MAKER, "export function makeBuildId({ title = '' } = {}) { const id = uniqueBuildId(t, has); }"],
    [MAKER_IO, "const made = B.makeBuildId({ title, taken });"],
    ['apps/console-web/plugins/plan-studio-2/tree.mjs', "try { made = BID.createBuildIdSync({ title: args.title, via }); } catch (e) { throw makerError(e); }"], // axf-plugin:plan-studio-2
    ['apps/console-web/plugins/build-orchestrator/orchestrator.mjs', "const made = requestBuildIdSync({ title: String(change.title) });"], // axf-plugin:build-orchestrator
    ['apps/console-web/plugins/x/a.mjs', "const buildId = String(req.params.id);"],
    ['apps/console-web/plugins/x/a.mjs', "const id = `row-${i}`;"],
    ['deploy/expected-state/cause-core.mjs', "  const ref = `${FIX_PREFIX}${slug(l.key, 30) || 'unknown'}-${hash(x.id)}`;"],
    ['apps/console-web/plugins/x/a.mjs', "  // uniqueBuildId used to be called here"],
    ['apps/console-web/server/x.py', "build_id = body.get('id')"],
    ['apps/console-web/plugins/x/test/a.test.mjs', "const id = uniqueBuildId('x');"],
    ['framework/spec/check-build-id.mjs', "id.makeBuildId({ title: LONG });"],
    ['apps/molly/src/axf/core/build-id.mjs', "export function uniqueBuildId(text) {}"],
    ['deploy/x.mjs', "const bid = `fix-${Date.now()}`; // build-id-makers: ok (a log line key, never a build)"],
  ];
  const errors = [];
  for (const [rule, rel, src] of bad) if (!findingsOf(rel, src).some((f) => f.rule === rule)) errors.push(`rule ${rule} did not fire on: ${src}`);
  for (const [rel, src] of good) { const f = findingsOf(rel, src); if (f.length) errors.push(`${f[0].rule} fired on allowed code (${rel}): ${src}`); }
  return errors;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const json = process.argv.includes('--json');
  const self = selfTest();
  const { files, findings } = scan();
  if (json) console.log(JSON.stringify({ ok: !self.length && !findings.length, files, selfTest: self, findings }, null, 1));
  else {
    for (const e of self) console.error(`✗ self-test: ${e}`);
    for (const f of findings) console.error(`✗ ${f.file}:${f.line}  [${f.rule}] ${f.why}\n    ${f.text}`);
    if (!self.length && !findings.length) console.log(`✓ one build ID maker — ${files} file(s) checked, ${RULES.length} rules: only ${MAKER} makes a build ID`);
    else console.error(`\n${findings.length} place(s) make a build ID outside ${MAKER}${self.length ? `; ${self.length} rule(s) failed their self-test` : ''}. Build IDs are made on the VPS when a plan is created in Plan Studio (framework/spec/BUILD-ID.md): ask for one (requestBuildId, POST /api/build-id).`);
  }
  process.exit(self.length || findings.length ? 1 : 0);
}
