/**
 * polish-check@1: no app writes its own keyframes, times or sounds (build p-61bbc6a4, Brett, Dec 31 2026: "Why did
 * they look so bland?"; the plan: "An app may turn a piece up or down in its manifest, never write its own." and
 * "The framework's check fails an app that writes its own keyframes, times or sounds.").
 *
 *   npx -y tsx framework/libs/polish/check.ts                  # the new console's apps and plugins and the framework
 *   npx -y tsx framework/libs/polish/check.ts --dir <folder>   # another folder, one unit per folder inside it
 *   npx -y tsx framework/libs/polish/check.ts --json
 *
 * Every motion, depth, loading look and sound is a named piece of the polish library (framework/libs/polish) on the
 * framework's tokens. An app or plugin uses those pieces and may turn one up or down in its manifest; it never writes
 * its own. What counts as its own, in styles and in code (comments are not looked at):
 *   - keyframes:  an `@keyframes` rule, or `element.animate(...)` with frames of its own
 *   - times:      an animation or transition duration, delay or easing written as a literal value (`200ms`, `.3s`,
 *                 `ease-out`, `cubic-bezier(...)`, `steps(...)`) instead of a token (`var(--fx-motion)`,
 *                 `var(--fx-ease)` and the library's own); `none` and `inherit` are not times
 *   - sounds:     an audio file (.mp3 .wav .ogg .m4a .aac .flac .opus .weba), `new Audio(...)`, an `<audio>` element,
 *                 an AudioContext, or `navigator.vibrate(...)`
 * Each finding names the file, the line, what was found and what to use instead.
 *
 * Allowed: the polish library itself (framework/libs/polish/), its engine (framework/core/engines/polish.mjs), which
 * holds the framework's one keyframe set, and the looktokens and customize engines (framework/core/engines/looktokens.ts,
 * customize.ts), which read their keyframes from it. The old console
 * (apps/console-web) is not looked at.
 *
 * Known offenders: the units that wrote their own when this check landed are in KNOWN_OFFENDERS below, each with the
 * kinds it offends in. They are reported as warnings; anything else fails (exit 1): a unit not on the list, or a unit
 * on the list offending in a kind it is not listed for. The app-pass steps take the styles out and take their unit
 * off the list; a listed unit that is clean again is reported so its line can go. The list only comes down.
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */

/** The kinds of polish an app may not write itself. */
export type PolishKind = 'keyframes' | 'times' | 'sounds';
export const POLISH_KINDS: readonly PolishKind[] = Object.freeze(['keyframes', 'times', 'sounds']);

export interface PolishFinding {
  /** The unit (app, plugin or framework part) the file belongs to, e.g. `devconsole/plugins/xgallery`. */
  unit: string;
  file: string;
  line: number;
  kind: PolishKind;
  rule: string;
  found: string;
  what: string;
  fix: string;
}

export interface PolishUnit { id: string; dir: string; exclude?: string[] }

export interface PolishResult {
  units: string[];
  files: number;
  findings: PolishFinding[];
  /** Findings in a unit on the known offenders list, in a kind it is listed for: warnings. */
  warnings: PolishFinding[];
  /** Everything else: the check fails on these. */
  errors: PolishFinding[];
  /** Listed units (or listed kinds of a unit) that no longer offend: their line on the list can go. */
  cleared: { unit: string; kinds: PolishKind[] }[];
  ok: boolean;
}

const LIB = 'the polish library (framework/libs/polish)';
const USE_MOTION = `use a motion piece of ${LIB}; turn it up or down in the app's manifest`;
const USE_TIMES = `use the tokens (var(--fx-motion), var(--fx-ease) and the library's motion tokens) or a piece of ${LIB}; turn it up or down in the app's manifest`;
const USE_SOUND = `use a sound piece of ${LIB} (it also owns vibration); turn it up or down, or off, in the app's manifest`;

/** Allowed to write their own: the library, its engine (the one keyframe set), and the two engines that read it. */
export const POLISH_ALLOWED: readonly string[] = Object.freeze([
  'framework/libs/polish/',
  'framework/core/engines/polish.mjs',
  'framework/core/engines/looktokens.ts',
  'framework/core/engines/customize.ts',
]);

/** What is looked at: the new console (the desktop and each of its plugins) and the framework (each library, ui, react, core). */
export const POLISH_ROOTS = Object.freeze({
  /** The new console's own desktop code (its plugins are units of their own). */
  app: [{ id: 'devconsole', dir: 'apps/devconsole', exclude: ['plugins', 'server', 'assets', '_claude'] }] as PolishUnit[],
  /** Folders whose every sub-folder is a unit of its own. */
  each: ['apps/devconsole/plugins', 'framework/libs'],
  /** The framework's other parts, each a unit. */
  parts: [
    { id: 'framework/ui', dir: 'framework/ui' },
    { id: 'framework/react', dir: 'framework/react' },
    { id: 'framework/core', dir: 'framework/core' },
  ] as PolishUnit[],
});

/**
 * The units that wrote their own keyframes, times or sounds when this check landed (Jan 1 2027), with the kinds each
 * offends in. Warnings only. The app-pass steps of build p-61bbc6a4 take the one-off styles out and take the unit off
 * this list (or drop a kind); nothing is ever added to it.
 * No plugin of the new console (apps/devconsole/plugins/*) is on it (Jan 2 2027, build p-1bf9c395): every one is
 * clean, and apps/devconsole/plugins/polish-pass.test.ts fails if one is put on it or writes its own again. What is
 * left is the desktop and framework parts below; each comes off when its own pass takes the styles out.
 */
export const KNOWN_OFFENDERS: Readonly<Record<string, readonly PolishKind[]>> = Object.freeze({
  // the list the check found on Jan 1 2027; it only comes down
  /** the desktop's dock, icons, widgets and windows: `ease` written beside var(--fx-motion) (6) */
  'devconsole': ['times'],
  /** the approval pulse and its keyframes, a `ease` transition */
  'framework/libs/approvals': ['keyframes', 'times'],
  /** the drop pop and its keyframes (cubic-bezier) */
  'framework/libs/dnd': ['keyframes', 'times'],
  /** the cursor follow: `60ms linear` */
  'framework/libs/recorder': ['times'],
  /** the window buttons: `ease` beside var(--fx-motion) */
  'framework/libs/windows': ['times'],
  /** axf.css: 47 keyframes (fx-pop, fx-fade, fx-skel, fx-anim-*, fx-pick-*, swatches, skins…) and 52 literal easings */
  'framework/ui': ['keyframes', 'times'],
  /** runtime.ts feedback(): the behaviour theme's buzz (navigator.vibrate) and beep (AudioContext) */
  'framework/core': ['sounds'],
});

const SOURCE = /\.(?:ts|tsx|mts|mjs|js|jsx|css|html)$/;
const SOUND_FILE = /\.(?:mp3|wav|ogg|oga|m4a|aac|flac|opus|weba)$/i;
const NOT_ITS_OWN = /(?:\.test\.[a-z]+|\.clickthrough\.test\.[a-z]+|\.proof\.[a-z]+|\.d\.ts|\.d\.mts|\.ref)$/;
const SKIP_DIRS = new Set(['node_modules', 'reference', 'dist', 'build', '.git', '__pycache__', 'fixtures', 'shots']);

/** A time, delay or easing written as a literal. */
const LITERAL_TIME = /(?<![\w.-])(?:\d*\.)?\d+m?s(?![\w-])/;
const LITERAL_EASE = /(?<![\w-])(?:cubic-bezier\s*\(|steps\s*\(|linear\s*\(|ease-in-out|ease-in|ease-out|ease|linear|step-start|step-end)(?![\w-])/;

/** What a literal time looks like in a value, or null when the value uses only tokens. */
function literalIn(value: string): string | null {
  // tokens and keyframe names are fine: drop var(...) (and what is inside) before looking
  let v = value;
  for (let i = 0; i < 5 && /var\(/.test(v); i++) v = v.replace(/var\([^()]*\)/g, ' ');
  const t = LITERAL_TIME.exec(v);
  if (t) return t[0];
  const e = LITERAL_EASE.exec(v);
  return e ? e[0].replace(/\s*\($/, '(…)') : null;
}

interface Rule { id: string; kind: PolishKind; re: RegExp; what: string; fix: string; value?: number }

/** The rules, one per way of writing one's own. */
export const POLISH_RULES: readonly Rule[] = Object.freeze([
  { id: 'keyframes-rule', kind: 'keyframes', re: /@(?:-webkit-)?keyframes\s+[\w-]*/g, what: 'keyframes of its own', fix: USE_MOTION },
  { id: 'animate-call', kind: 'keyframes', re: /\.animate\s*\(\s*(?:\[|\{|[A-Za-z_$])/g, what: 'element.animate(...) with frames of its own', fix: USE_MOTION },
  // a CSS declaration, in a stylesheet or in a string of code
  { id: 'css-time', kind: 'times', re: /(?<![\w-])(?:-webkit-)?(?:transition|animation)(?:-duration|-delay|-timing-function)?\s*:\s*([^;{}\n"'`]*)/g, value: 1, what: 'a motion time or easing of its own', fix: USE_TIMES },
  // a style object or a style property in code
  { id: 'style-time', kind: 'times', re: /(?<![\w-])(?:transition|animation)(?:Duration|Delay|TimingFunction)?\s*(?::|=)\s*(['"`])([^'"`\n]*)\1/g, value: 2, what: 'a motion time or easing of its own', fix: USE_TIMES },
  { id: 'style-set', kind: 'times', re: /setProperty\(\s*['"](?:transition|animation)(?:-duration|-delay|-timing-function)?['"]\s*,\s*(['"`])([^'"`\n]*)\1/g, value: 2, what: 'a motion time or easing of its own', fix: USE_TIMES },
  { id: 'audio-element', kind: 'sounds', re: /\bnew\s+Audio\s*\(|<audio\b|createElement\(\s*['"]audio['"]\s*\)/g, what: 'a sound of its own', fix: USE_SOUND },
  { id: 'audio-context', kind: 'sounds', re: /\b(?:new\s+)?(?:webkit)?(?:Offline)?AudioContext\b/g, what: 'a sound of its own (an AudioContext)', fix: USE_SOUND },
  { id: 'vibrate', kind: 'sounds', re: /\bnavigator\s*\.\s*vibrate\s*\(|\.vibrate\s*\(/g, what: 'a vibration of its own', fix: USE_SOUND },
  { id: 'audio-url', kind: 'sounds', re: /(['"`])[^'"`\s]*\.(?:mp3|wav|ogg|oga|m4a|aac|flac|opus|weba)\1|url\(\s*['"]?[^'"()\s]*\.(?:mp3|wav|ogg|oga|m4a|aac|flac|opus|weba)['"]?\s*\)/gi, what: 'a sound file of its own', fix: USE_SOUND },
] as Rule[]);

/** Comments blanked out, line for line, so a line that only talks about a keyframe is not one. */
function withoutComments(text: string, file: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  let out = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  if (!/\.(?:css|html)$/.test(file)) out = out.replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length));
  if (/\.html$/.test(file)) out = out.replace(/<!--[\s\S]*?-->/g, blank);
  return out;
}

/** Every finding in one file's text (pure: the tests and other checks call it with text of their own). */
export function polishFindingsInText(file: string, text: string, unit = ''): PolishFinding[] {
  const out: PolishFinding[] = [];
  const lines = withoutComments(text, file).split('\n');
  lines.forEach((line, i) => {
    for (const rule of POLISH_RULES) {
      rule.re.lastIndex = 0;
      let hit: RegExpExecArray | null;
      while ((hit = rule.re.exec(line))) {
        if (rule.value !== undefined) {
          const lit = literalIn(hit[rule.value] ?? '');
          if (!lit) continue;
          out.push({ unit, file, line: i + 1, kind: rule.kind, rule: rule.id, found: `${hit[0].trim().slice(0, 80)} (${lit})`, what: rule.what, fix: rule.fix });
        } else {
          out.push({ unit, file, line: i + 1, kind: rule.kind, rule: rule.id, found: hit[0].trim().slice(0, 80), what: rule.what, fix: rule.fix });
        }
        break; // one finding per rule per line
      }
    }
  });
  return out;
}

/** Whether a repo path is allowed to write its own (the library and the two engines). */
export function polishAllowed(path: string, allowed: readonly string[] = POLISH_ALLOWED): boolean {
  return allowed.some((a) => (a.endsWith('/') ? path.startsWith(a) || path + '/' === a : path === a));
}

/** Splits findings into warnings (known) and errors (new), and names listed units that are clean again. */
export function judgePolish(findings: PolishFinding[], units: string[], known: Readonly<Record<string, readonly PolishKind[]>> = KNOWN_OFFENDERS): Omit<PolishResult, 'units' | 'files' | 'findings'> {
  const warnings: PolishFinding[] = [];
  const errors: PolishFinding[] = [];
  for (const f of findings) ((known[f.unit] ?? []).includes(f.kind) ? warnings : errors).push(f);
  const cleared: { unit: string; kinds: PolishKind[] }[] = [];
  for (const [unit, kinds] of Object.entries(known)) {
    if (!units.includes(unit)) { cleared.push({ unit, kinds: [...kinds] }); continue; }
    const still = new Set(findings.filter((f) => f.unit === unit).map((f) => f.kind));
    const gone = kinds.filter((k) => !still.has(k));
    if (gone.length) cleared.push({ unit, kinds: gone });
  }
  return { warnings, errors, cleared, ok: errors.length === 0 };
}

/** Every unit the check looks at under `root` (the repo, or a fixture folder shaped like it). */
export async function polishUnits(root: string, roots: typeof POLISH_ROOTS = POLISH_ROOTS): Promise<PolishUnit[]> {
  const fs = await import('node:' + 'fs');
  const path = await import('node:' + 'path');
  const units: PolishUnit[] = [];
  const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  for (const u of roots.app) if (isDir(path.join(root, u.dir))) units.push(u);
  for (const d of roots.each) {
    const at = path.join(root, d);
    if (!isDir(at)) continue;
    for (const name of (fs.readdirSync(at) as string[]).sort()) if (isDir(path.join(at, name)) && !SKIP_DIRS.has(name)) units.push({ id: `${d.replace(/^apps\//, '')}/${name}`, dir: `${d}/${name}` });
  }
  for (const u of roots.parts) if (isDir(path.join(root, u.dir))) units.push(u);
  return units;
}

export interface PolishCheckOptions {
  root?: string;
  units?: PolishUnit[];
  known?: Readonly<Record<string, readonly PolishKind[]>>;
  allowed?: readonly string[];
}

/** The whole check over the repo (or `root`): every unit, every file, judged against the known offenders. */
export async function polishCheck(opts: PolishCheckOptions = {}): Promise<PolishResult> {
  const fs = await import('node:' + 'fs');
  const path = await import('node:' + 'path');
  const url = await import('node:' + 'url');
  const root: string = opts.root ?? path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..', '..');
  const units = opts.units ?? (await polishUnits(root));
  const allowed = opts.allowed ?? POLISH_ALLOWED;
  const show = (f: string) => path.relative(root, f).split('\\').join('/');
  const findings: PolishFinding[] = [];
  let files = 0;
  const walk = (dir: string, unit: PolishUnit, top: boolean) => {
    for (const name of (fs.readdirSync(dir) as string[]).sort()) {
      const p = path.join(dir, name);
      const rel = show(p);
      if (polishAllowed(rel, allowed) || polishAllowed(rel + '/', allowed)) continue;
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name) || (top && (unit.exclude ?? []).includes(name))) continue;
        walk(p, unit, false);
      } else if (SOUND_FILE.test(name)) {
        files += 1;
        findings.push({ unit: unit.id, file: rel, line: 1, kind: 'sounds', rule: 'audio-file', found: name, what: 'a sound file of its own', fix: USE_SOUND });
      } else if (SOURCE.test(name) && !NOT_ITS_OWN.test(name)) {
        files += 1;
        findings.push(...polishFindingsInText(rel, fs.readFileSync(p, 'utf8'), unit.id));
      }
    }
  };
  for (const unit of units) {
    const at = path.join(root, unit.dir);
    if (polishAllowed(unit.dir + '/', allowed)) continue;
    try { if (fs.statSync(at).isDirectory()) walk(at, unit, true); } catch { /* not there */ }
  }
  const ids = units.map((u) => u.id);
  return { units: ids, files, findings, ...judgePolish(findings, ids, opts.known ?? KNOWN_OFFENDERS) };
}

/** Findings counted per unit and kind (for the notes and the list above). */
export function polishSummary(findings: PolishFinding[]): Record<string, Partial<Record<PolishKind, number>>> {
  const out: Record<string, Partial<Record<PolishKind, number>>> = {};
  for (const f of findings) { const u = (out[f.unit] ??= {}); u[f.kind] = (u[f.kind] ?? 0) + 1; }
  return out;
}

async function main(argv: string[]): Promise<number> {
  const path = await import('node:' + 'path');
  const dirs: string[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--dir' && argv[i + 1]) dirs.push(argv[++i] as string);
  const asJson = argv.includes('--json');
  const opts: PolishCheckOptions = {};
  if (dirs.length) {
    const cwd: string = (globalThis as any).process.cwd();
    opts.root = cwd;
    opts.units = await polishUnits(cwd, { app: [], each: dirs.map((d) => path.relative(cwd, path.resolve(cwd, d)).split('\\').join('/')), parts: [] });
    opts.known = {};
  }
  const r = await polishCheck(opts);
  if (argv.includes('--summary')) { console.log(JSON.stringify(polishSummary(r.findings), null, 2)); return 0; }
  if (asJson) { console.log(JSON.stringify(r, null, 2)); return r.ok ? 0 : 1; }
  const line = (f: PolishFinding) => `${f.file}:${f.line}  ${f.what}: ${f.found}\n    ${f.fix}`;
  const byUnit = polishSummary(r.warnings);
  for (const [unit, kinds] of Object.entries(byUnit)) console.warn(`⚠ ${unit} (known offender, its app pass takes it out): ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')}`);
  if (argv.includes('--verbose')) for (const f of r.warnings) console.warn(`  ⚠ ${line(f)}`);
  for (const c of r.cleared) console.log(`✓ ${c.unit} no longer writes its own ${c.kinds.join(', ')}: take it off KNOWN_OFFENDERS in framework/libs/polish/check.ts`);
  for (const f of r.errors) console.error(`✗ ${line(f)}`);
  if (!r.ok) {
    const units = [...new Set(r.errors.map((f) => f.unit))];
    console.error(`\n✗ polish: ${r.errors.length} keyframe(s), time(s) or sound(s) of its own in ${units.length} app(s), plugin(s) or part(s) (${units.join(', ')}). An app may turn a piece of ${LIB} up or down in its manifest, never write its own.`);
    return 1;
  }
  console.log(`✓ polish: ${r.units.length} app(s), plugin(s) and part(s), ${r.files} file(s): none writes new keyframes, times or sounds of its own (${r.warnings.length} known, on the list)`);
  return 0;
}

const proc = (globalThis as any).process;
if (proc?.argv?.[1]) {
  void Promise.all([import('node:' + 'url'), import('node:' + 'path')]).then(async ([url, path]) => {
    if (path.resolve(proc.argv[1]) === url.fileURLToPath(import.meta.url)) proc.exitCode = await main(proc.argv.slice(2));
  });
}
