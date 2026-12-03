#!/usr/bin/env node
/**
 * Android App Wizard: generation engine.
 *
 * Takes an android-wizard@1 project and the wizard catalog (boilerplates, templates, features) and writes a
 * buildable Gradle project: Kotlin + Jetpack Compose on the ai.amberx.axf:* modules (JDK 17, AGP 8.7, API 35,
 * all three set by the framework's convention plugin and version catalog).
 *
 *   plan(options)      -> works everything out in memory, writes nothing
 *   generate(options)  -> plan + path-safe write to options.outDir
 *
 * What it does, in order:
 *   1. validates the project and resolves the feature list (requires closure, conflicts, config defaults)
 *   2. lays down gen/templates/base, then the boilerplate's templates, then each feature's templates
 *   3. merges AndroidManifest permissions, services, receivers and providers
 *   4. merges Gradle dependencies (framework modules first, highest version wins)
 *   5. builds the nav graph from the boilerplate's screens and the features' screens
 *   6. calls gen/shell.mjs to render the app shell (menus, nav, toolbars, data views, settings, animations)
 *   7. bakes the framework assets and the chosen template's picks into app/src/main/assets/axf
 *   8. writes project.manifest.json, axf.manifest.json, android-wizard.project.json and axf.generated.json
 *      (every file with its SHA-256)
 *
 * The output depends on the inputs only: no timestamps, no absolute paths, sorted everywhere. Same input, same bytes.
 *
 * Template placeholders ({{…}}), filled before a file is written:
 *   {{package}} {{packagePath}} {{appName}} {{appId}} {{versionName}} {{boilerplate}} {{template}}
 *   {{config.<id>}}                      this feature's config value
 *   {{feature.<id>.config.<key>}}        another picked feature's config value
 *   {{has.<id>}}                         true when that feature is in the app
 *   {{permissions.<NAME>.title|text}}    the rationale this feature's catalog entry gives for a permission
 *   {{shell.<part>}}                     that part of the project's shell as JSON text (e.g. shell.settings)
 * In Kotlin a config value becomes a literal of the declared type (`const val X: Int = {{config.x}}`), a quoted
 * string when there is no declared type, or escaped text when the placeholder already sits inside a string.
 * In XML it is escaped text. Filters force a form: {{config.x|raw}}, |kotlin, |xml, |json, |androidString.
 *
 * Feature template files: either the entry lists them (`template.files: [{src, dest, when}]`) or the whole
 * templateDir is taken: *.kt / *.kt.tmpl go to the folder of their `package` line (src/test for *Test.kt),
 * res/** and assets/** go under app/src/main, AndroidManifest.fragment.xml is merged into the manifest.
 * A first line `// axf:when <condition>` keeps a file out unless the condition holds. When two features write
 * the same path, the one later in the resolved order wins (a feature always comes after what it requires).
 *
 * Shell renderer contract (gen/shell.mjs, optional until it is installed):
 *   export function defaultShell(boilerplate, features)            -> shell object (used when the project has none)
 *   export function renderShell({ project, shell, boilerplate, template, features, screens, startScreen, tokens, util })
 *     -> { files: [{ path, content }], assets: [{ type, id, … }], defaults: { <slot>: <asset id> }, hidden: [],
 *          screens: [{ id, label, icon, composable }], modules: ["pkg.Module()"], gradleDeps: [], permissions: [],
 *          host: { imports: [], wrapper: "pkg.ShellFrame", appShellArgs: ["fab = { … }"] }, warnings: [] }
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

export const CONTRACT = 'android-wizard@1';
export const GENERATOR = { id: 'android-app-wizard', version: '1.0.0' };
export const GENERATED_LIST = 'axf.generated.json';
export const PROJECT_FILE = 'android-wizard.project.json';
const ASSETS_DIR = 'app/src/main/assets/axf/assets';
const KOTLIN_MAIN = 'app/src/main/kotlin';

/** Raised for anything wrong with the input; `errors` lists every problem found, not only the first. */
export class GenerateError extends Error {
  constructor(errors) {
    const list = Array.isArray(errors) ? errors : [errors];
    super(list.length === 1 ? list[0] : `${list.length} problems:\n- ${list.join('\n- ')}`);
    this.name = 'GenerateError';
    this.errors = list;
  }
}
const fail = (message) => { throw new GenerateError(message); };

// ───────────────────────────────────────────────────────────────── small helpers

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const stableJson = (value) => JSON.stringify(value, null, 2) + '\n';

export const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export const pascalCase = (s) => String(s).split(/[^A-Za-z0-9]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join('');
const titleCase = (s) => String(s).split(/[^A-Za-z0-9]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join(' ');
const kebab = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** Text for the inside of a Kotlin "…" literal: nothing in it can end the string or start a template. */
export function kotlinEscape(s) {
  return String(s).replace(/[\\"$\u0000-\u001f\u007f\u2028\u2029]/g, (c) => {
    if (c === '\\') return '\\\\';
    if (c === '"') return '\\"';
    if (c === '$') return '\\$';
    if (c === '\n') return '\\n';
    if (c === '\r') return '\\r';
    if (c === '\t') return '\\t';
    return `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}
export const kotlinString = (s) => `"${kotlinEscape(s)}"`;
export const xmlEscape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
/** Text for an Android string resource: XML-escaped, quotes and a leading @ or ? made literal. */
export const androidStringEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, '\\n')
  .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/^([@?])/, '\\$1').replace(/[\u0000-\u001f]/g, '');

const INT_TYPES = new Set(['Int', 'Long', 'Short', 'Byte']);
const FLOAT_TYPES = new Set(['Float', 'Double']);

/** A Kotlin literal for a config value. `type` is the declared Kotlin type when the template states one. */
export function kotlinLiteral(value, type, where = 'value') {
  if (type && INT_TYPES.has(type)) {
    const n = typeof value === 'boolean' ? NaN : Number(value);
    if (value === '' || value === null || !Number.isInteger(n)) fail(`${where}: ${JSON.stringify(value)} is not a whole number (the template declares ${type})`);
    return type === 'Long' ? `${n}L` : String(n);
  }
  if (type && FLOAT_TYPES.has(type)) {
    const n = typeof value === 'boolean' ? NaN : Number(value);
    if (value === '' || value === null || !Number.isFinite(n)) fail(`${where}: ${JSON.stringify(value)} is not a number (the template declares ${type})`);
    const text = Number.isInteger(n) ? `${n}.0` : String(n);
    return type === 'Float' ? `${text}f` : text;
  }
  if (type === 'Boolean') {
    if (value === true || value === 'true') return 'true';
    if (value === false || value === 'false') return 'false';
    fail(`${where}: ${JSON.stringify(value)} is not true or false (the template declares Boolean)`);
  }
  if (type === 'String') return kotlinString(value === null || value === undefined ? '' : isPlainObject(value) || Array.isArray(value) ? JSON.stringify(value) : value);
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : fail(`${where}: not a finite number`);
  if (Array.isArray(value)) return `listOf(${value.map((v) => kotlinLiteral(v, undefined, where)).join(', ')})`;
  if (isPlainObject(value)) return kotlinString(JSON.stringify(value));
  return kotlinString(value);
}

/** Compares dotted versions the way Gradle resolves conflicts: numeric parts as numbers, a release above its pre-releases. */
export function compareVersions(a, b) {
  const pa = String(a).split(/[.\-+]/), pb = String(b).split(/[.\-+]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i], y = pb[i];
    if (x === y) continue;
    if (x === undefined) return /^\d+$/.test(y) ? -1 : 1;
    if (y === undefined) return /^\d+$/.test(x) ? 1 : -1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1; continue; }
    if (nx !== ny) return nx ? 1 : -1;
    return byString(x, y);
  }
  return 0;
}

// ───────────────────────────────────────────────────────────────── conditions (`when`)

/**
 * Evaluates a catalog condition such as `config.provider == 'fused'`, `config.background && !config.lowPower`
 * `has('e2e-encryption')` or `has.e2e-encryption`. A tiny expression language (no code is ever evaluated): names, string / number /
 * boolean literals, == != < <= > >=, !, &&, || and brackets. `always` is true, `never` is false.
 */
export function evalCondition(expr, scope, where = 'condition') {
  if (expr === undefined || expr === null || expr === true) return true;
  if (expr === false) return false;
  if (typeof expr !== 'string') fail(`${where}: a condition must be text or true/false`);
  const src = expr.trim();
  if (src === '' || src === 'always') return true;
  if (src === 'never') return false;

  const tokens = [];
  const re = /\s*(?:(===|!==|==|!=|<=|>=|&&|\|\||[!()<>])|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|(-?\d+(?:\.\d+)?)|([A-Za-z_][\w-]*(?:\.[\w-]+)*))/y;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) { if (/^\s*$/.test(src.slice(pos))) break; fail(`${where}: cannot read "${expr}" at "${src.slice(pos, pos + 12)}"`); }
    pos = re.lastIndex;
    if (m[1]) tokens.push({ op: m[1] });
    else if (m[2] !== undefined || m[3] !== undefined) tokens.push({ value: (m[2] ?? m[3]).replace(/\\(.)/g, '$1') });
    else if (m[4] !== undefined) tokens.push({ value: Number(m[4]) });
    else tokens.push({ name: m[5] });
  }

  const lookup = (name) => {
    if (name === 'true' || name === 'always') return true;
    if (name === 'false' || name === 'never') return false;
    if (name === 'null') return null;
    let cur = scope;
    const parts = name.split('.');
    for (let i = 0; i < parts.length; i += 1) {
      if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
      cur = Object.prototype.hasOwnProperty.call(cur, parts[i]) ? cur[parts[i]] : undefined;
    }
    return cur;
  };
  const loose = (v) => (typeof v === 'boolean' || typeof v === 'number' ? String(v) : v);
  let i = 0;
  const peek = () => tokens[i];
  const primary = () => {
    const t = tokens[i];
    if (!t) fail(`${where}: "${expr}" ends too early`);
    i += 1;
    if (t.op === '(') { const v = or(); if (tokens[i]?.op !== ')') fail(`${where}: missing ")" in "${expr}"`); i += 1; return v; }
    if (t.op === '!') return !primary();
    if (t.op) fail(`${where}: unexpected "${t.op}" in "${expr}"`);
    if ('name' in t && tokens[i]?.op === '(') {
      // The one function: has('feature-id') is true when that feature is in the app.
      if (t.name !== 'has') fail(`${where}: "${t.name}(…)" is not a function conditions know (only has('feature-id'))`);
      const arg = tokens[i + 1];
      if (!arg || arg.op || tokens[i + 2]?.op !== ')') fail(`${where}: has(…) takes one feature id in "${expr}"`);
      i += 3;
      return Boolean(scope?.has?.['name' in arg ? arg.name : String(arg.value)]);
    }
    return 'name' in t ? lookup(t.name) : t.value;
  };
  const compare = () => {
    const left = primary();
    const t = peek();
    if (!t?.op || !['==', '!=', '===', '!==', '<', '<=', '>', '>='].includes(t.op)) return left;
    i += 1;
    const right = primary();
    switch (t.op) {
      // A choice saved as "7" still equals 7: catalog options are often numbers written as text.
      case '==': case '===': return loose(left) === loose(right);
      case '!=': case '!==': return loose(left) !== loose(right);
      case '<': return Number(left) < Number(right);
      case '<=': return Number(left) <= Number(right);
      case '>': return Number(left) > Number(right);
      default: return Number(left) >= Number(right);
    }
  };
  const and = () => { let v = compare(); while (peek()?.op === '&&') { i += 1; const r = compare(); v = v && r; } return v; };
  function or() { let v = and(); while (peek()?.op === '||') { i += 1; const r = and(); v = v || r; } return v; }
  const result = or();
  if (i < tokens.length) fail(`${where}: cannot read "${expr}" (unexpected "${tokens[i].op ?? tokens[i].name ?? tokens[i].value}")`);
  return Boolean(result);
}

// ───────────────────────────────────────────────────────────────── token substitution

const TEXT_EXTENSIONS = new Set(['kt', 'kts', 'xml', 'json', 'properties', 'pro', 'md', 'txt', 'toml', 'gradle', 'java', 'cfg', 'gitignore']);
const modeOf = (path) => {
  const ext = path.split('.').pop().toLowerCase();
  if (ext === 'kt' || ext === 'kts' || ext === 'java') return 'kotlin';
  if (ext === 'xml') return 'xml';
  if (ext === 'json') return 'json';
  return 'text';
};
const isTextPath = (path) => TEXT_EXTENSIONS.has(path.split('/').pop().split('.').pop().toLowerCase());

const FILTERS = {
  raw: (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)),
  kotlin: (v, where) => kotlinLiteral(v, undefined, where),
  xml: (v) => xmlEscape(FILTERS.raw(v)),
  json: (v) => JSON.stringify(v ?? null),
  androidString: (v) => androidStringEscape(FILTERS.raw(v)),
};

/**
 * Fills {{…}} placeholders. `scope` = { values, config, features (id -> { config }), gen }.
 * Unknown placeholders are an error: a template never ships with a hole in it.
 */
export function renderTokens(text, scope, mode, where) {
  // Generated blocks standing alone on a line take that line's indent on every line they hold; an empty one removes the line.
  const blocks = text.replace(/^([ \t]*)\{\{\s*gen\.(\w+)\s*\}\}[ \t]*(\r?\n|$)/gm, (all, indent, key, eol) => {
    const value = scope.gen?.[key];
    if (value === undefined) fail(`${where}: unknown placeholder {{gen.${key}}}`);
    if (value === '') return '';
    return String(value).split('\n').map((line) => (line ? indent + line : line)).join('\n') + eol;
  });

  return blocks.replace(/\{\{\s*([A-Za-z][\w.\-]*)\s*(?:\|\s*(\w+)\s*)?\}\}/g, (all, name, filter, offset, whole) => {
    if (filter && !FILTERS[filter]) fail(`${where}: unknown filter "${filter}" in ${all}`);
    const at = `${where}: ${all}`;
    let value;
    let isConfig = false;
    let m;
    if (name.startsWith('gen.')) {
      value = scope.gen?.[name.slice(4)];
      if (value === undefined) fail(`${where}: unknown placeholder ${all}`);
      return String(value);
    } else if (name.startsWith('config.')) {
      if (!scope.config) fail(`${at} is only available in a feature's templates`);
      const key = name.slice(7);
      if (!Object.prototype.hasOwnProperty.call(scope.config, key)) fail(`${at}: this feature has no config field "${key}"`);
      value = scope.config[key];
      isConfig = true;
    } else if ((m = /^feature\.([a-z0-9][a-z0-9-]*)\.config\.([\w-]+)$/.exec(name))) {
      const other = scope.features?.[m[1]];
      if (!other) fail(`${at}: feature "${m[1]}" is not in this app (add it to "requires" or guard the file with "when")`);
      if (!Object.prototype.hasOwnProperty.call(other.config, m[2])) fail(`${at}: feature "${m[1]}" has no config field "${m[2]}"`);
      value = other.config[m[2]];
      isConfig = true;
    } else if ((m = /^permissions\.([A-Za-z0-9_.]+)\.(title|text|rationaleTitle|rationale)$/.exec(name))) {
      const p = scope.permissions?.[m[1]] ?? scope.permissions?.[`android.permission.${m[1]}`];
      if (!p) fail(`${at}: this feature does not list the permission ${m[1]}`);
      value = /title/i.test(m[2]) ? p.title : p.text;
      isConfig = true;
    } else if ((m = /^shell(?:\.([A-Za-z]\w*))?$/.exec(name))) {
      // A part of the project's shell as JSON text (a Kotlin string literal in Kotlin), for templates that read it at run time.
      const part = m[1] ? scope.shell?.[m[1]] : scope.shell;
      value = JSON.stringify(part ?? (m[1] ? null : {}));
      isConfig = true;
    } else if ((m = /^(?:has|feature)\.([a-z0-9][a-z0-9-]*?)(?:\.enabled)?$/.exec(name))) {
      value = Boolean(scope.features?.[m[1]]);
      isConfig = true;
    } else if (Object.prototype.hasOwnProperty.call(scope.values, name)) {
      value = scope.values[name];
    } else {
      fail(`${where}: unknown placeholder ${all}`);
    }

    if (filter) return FILTERS[filter](value, at);
    if (mode === 'kotlin') {
      const line = whole.slice(whole.lastIndexOf('\n', offset - 1) + 1, offset);
      const insideString = (line.replace(/\\./g, '').match(/"/g) ?? []).length % 2 === 1;
      if (insideString) return kotlinEscape(FILTERS.raw(value));
      // In a comment the text is shown as it is (names are checked: no line breaks, no "*/"); in code it is escaped.
      if (!isConfig) return /^\s*(\*|\/\/|\/\*)/.test(line) ? FILTERS.raw(value).replace(/[\r\n]+/g, ' ').replace(/\*\//g, '* /') : kotlinEscape(FILTERS.raw(value));
      const declared = /:\s*([A-Z][A-Za-z]*)\??\s*=\s*$/.exec(line)?.[1];
      return kotlinLiteral(value, declared, at);
    }
    if (mode === 'xml') return xmlEscape(FILTERS.raw(value));
    if (mode === 'json') return JSON.stringify(FILTERS.raw(value)).slice(1, -1);
    return FILTERS.raw(value).replace(/[\r\n]+/g, ' ');
  });
}

// ───────────────────────────────────────────────────────────────── a small XML reader (manifest fragments)

/** Parses the subset of XML Android manifests use (elements + attributes; comments and text are dropped). Returns the top-level elements. */
export function parseXml(src, where = 'xml') {
  const top = [];
  const stack = [];
  const open = /<([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
  const close = /<\/([A-Za-z_][\w:.-]*)\s*>/y;
  let pos = 0;
  while (pos < src.length) {
    const lt = src.indexOf('<', pos);
    if (lt < 0) break;
    pos = lt;
    if (src.startsWith('<!--', pos)) { const end = src.indexOf('-->', pos + 4); if (end < 0) fail(`${where}: unterminated comment`); pos = end + 3; continue; }
    if (src.startsWith('<?', pos)) { const end = src.indexOf('?>', pos); if (end < 0) fail(`${where}: unterminated <? … ?>`); pos = end + 2; continue; }
    if (src.startsWith('<![CDATA[', pos)) { const end = src.indexOf(']]>', pos); if (end < 0) fail(`${where}: unterminated CDATA`); pos = end + 3; continue; }
    if (src.startsWith('<!', pos)) { const end = src.indexOf('>', pos); if (end < 0) fail(`${where}: unterminated declaration`); pos = end + 1; continue; }
    close.lastIndex = pos;
    let m = close.exec(src);
    if (m) {
      const el = stack.pop();
      if (!el || el.tag !== m[1]) fail(`${where}: </${m[1]}> does not close ${el ? `<${el.tag}>` : 'anything'}`);
      pos = close.lastIndex;
      continue;
    }
    open.lastIndex = pos;
    m = open.exec(src);
    if (!m) fail(`${where}: cannot read the XML at "${src.slice(pos, pos + 40).replace(/\s+/g, ' ')}"`);
    const el = { tag: m[1], attrs: [], children: [] };
    for (const a of m[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      if (el.attrs.some((x) => x.name === a[1])) fail(`${where}: <${el.tag}> has ${a[1]} twice`);
      el.attrs.push({ name: a[1], value: (a[2] ?? a[3]).replace(/"/g, '&quot;') });
    }
    (stack.length ? stack[stack.length - 1].children : top).push(el);
    if (!m[3]) stack.push(el);
    pos = open.lastIndex;
  }
  if (stack.length) fail(`${where}: <${stack[stack.length - 1].tag}> is never closed`);
  return top;
}

const attr = (el, name) => el.attrs.find((a) => a.name === name)?.value;
const xmlElement = (tag, attrs = {}, children = []) => ({ tag, attrs: Object.entries(attrs).filter(([, v]) => v !== undefined && v !== null).map(([name, value]) => ({ name, value: xmlEscape(value) })), children });

export function serializeXml(el, indent = '') {
  const pad = `${indent}    `;
  let out = `${indent}<${el.tag}`;
  if (el.attrs.length === 1) out += ` ${el.attrs[0].name}="${el.attrs[0].value}"`;
  else for (const a of el.attrs) out += `\n${pad}${a.name}="${a.value}"`;
  if (!el.children.length) return `${out} />\n`;
  out += '>\n';
  for (const child of el.children) out += serializeXml(child, pad);
  return `${out}${indent}</${el.tag}>\n`;
}

// ───────────────────────────────────────────────────────────────── catalog

function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return fail(`${file}: ${e.message}`); }
}

function walkFiles(dir) {
  const out = [];
  const visit = (d, rel) => {
    for (const entry of readdirSync(d, { withFileTypes: true }).sort((a, b) => byString(a.name, b.name))) {
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      // Symlinks are never followed: a template folder cannot pull files in from outside itself.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(join(d, entry.name), childRel);
      else if (entry.isFile()) out.push(childRel);
    }
  };
  if (existsSync(dir) && lstatSync(dir).isDirectory()) visit(dir, '');
  return out;
}

/**
 * Reads catalog/boilerplates, catalog/templates and catalog/features (any depth) under the plugin folder.
 * Every *.json with an `id` is an entry; index.json files only group and order them for the wizard UI.
 */
export function loadCatalog(pluginDir = resolve(HERE, '..')) {
  const read = (sub) => {
    const dir = join(pluginDir, 'catalog', sub);
    const entries = {};
    for (const rel of walkFiles(dir)) {
      if (!rel.endsWith('.json') || rel.split('/').pop() === 'index.json') continue;
      const entry = readJsonFile(join(dir, rel));
      if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
      if (entries[entry.id]) fail(`catalog/${sub}: "${entry.id}" is defined twice (${rel})`);
      entries[entry.id] = entry;
    }
    return entries;
  };
  return { boilerplates: read('boilerplates'), templates: read('templates'), features: read('features') };
}

// ───────────────────────────────────────────────────────────────── project validation and feature resolution

const KOTLIN_KEYWORDS = new Set('abstract as assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for fun goto if implements import in instanceof int interface is long native new null object package private protected public return short static strictfp super switch synchronized this throw throws transient true try typealias typeof val var void volatile when while'.split(' '));
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function validatePackageName(name) {
  if (typeof name !== 'string' || !name) return 'packageName is missing';
  if (name.length > 150) return 'packageName is longer than 150 characters';
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(name)) return `packageName "${name}" must be lower-case words joined by dots, each starting with a letter (for example com.example.myapp)`;
  const reserved = name.split('.').find((p) => KOTLIN_KEYWORDS.has(p));
  if (reserved) return `packageName "${name}" uses the reserved word "${reserved}"`;
  return null;
}

function validateAppName(name) {
  if (typeof name !== 'string' || !name.trim()) return 'name is missing';
  if (name.length > 60) return 'name is longer than 60 characters';
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(name)) return 'name contains control characters';
  if (name.includes('{{') || name.includes('*/')) return 'name cannot contain "{{" or "*/"';
  return null;
}

const configFields = (entry) => {
  const c = entry.config;
  if (Array.isArray(c)) return c.filter((f) => isPlainObject(f) && typeof f.id === 'string');
  if (isPlainObject(c)) return Object.entries(c).map(([id, f]) => (isPlainObject(f) ? { id, ...f } : { id, default: f }));
  return null;
};

const isPrimitive = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** Fills a feature's config from the catalog defaults and checks every given value against its field. */
function resolveConfig(entry, given, errors, warnings) {
  const where = `feature "${entry.id}"`;
  const fields = configFields(entry);
  const input = isPlainObject(given) ? given : {};
  const config = {};
  if (!fields) {
    for (const key of Object.keys(input).sort()) {
      const v = input[key];
      if (!/^[A-Za-z_]\w*$/.test(key)) { errors.push(`${where}: config key "${key}" is not a valid name`); continue; }
      if (isPrimitive(v) || (Array.isArray(v) && v.every(isPrimitive))) config[key] = v;
      else errors.push(`${where}: config "${key}" must be text, a number, true/false or a list of those`);
    }
    return config;
  }
  const known = new Set(fields.map((f) => f.id));
  for (const key of Object.keys(input).sort()) if (!known.has(key)) warnings.push(`${where}: config "${key}" is not a field of this feature and was ignored`);
  for (const field of fields) {
    const kind = String(field.kind ?? field.type ?? 'text').toLowerCase();
    const has = Object.prototype.hasOwnProperty.call(input, field.id) && input[field.id] !== undefined && input[field.id] !== null;
    let value = has ? input[field.id] : field.default;
    const at = `${where}: config "${field.id}"`;
    if (['toggle', 'boolean', 'switch', 'checkbox'].includes(kind)) {
      if (value === 'true') value = true; else if (value === 'false') value = false;
      if (value === undefined) value = false;
      if (typeof value !== 'boolean') { errors.push(`${at} must be true or false`); continue; }
    } else if (['slider', 'number', 'integer', 'int', 'range'].includes(kind)) {
      if (value === undefined || value === '') value = field.min ?? 0;
      const n = typeof value === 'boolean' ? NaN : Number(value);
      if (!Number.isFinite(n)) { errors.push(`${at} must be a number`); continue; }
      if (typeof field.min === 'number' && n < field.min) { errors.push(`${at} must be at least ${field.min}`); continue; }
      if (typeof field.max === 'number' && n > field.max) { errors.push(`${at} must be at most ${field.max}`); continue; }
      value = n;
    } else if (['choice', 'select', 'enum', 'radio'].includes(kind)) {
      const options = asArray(field.options).map((o) => (isPlainObject(o) ? o.value ?? o.id : o));
      if (value === undefined) value = options[0] ?? '';
      const match = options.find((o) => String(o) === String(value));
      if (options.length && match === undefined) { errors.push(`${at} must be one of: ${options.join(', ')}`); continue; }
      value = match ?? value;
      if (!isPrimitive(value)) { errors.push(`${at} must be a single value`); continue; }
    } else if (['multi', 'multiselect', 'list', 'tags'].includes(kind)) {
      value = asArray(value);
      if (!value.every(isPrimitive)) { errors.push(`${at} must be a list of plain values`); continue; }
    } else {
      if (value === undefined || value === null) value = '';
      if (typeof value === 'number' || typeof value === 'boolean') value = String(value);
      if (typeof value !== 'string') { errors.push(`${at} must be text`); continue; }
      if (value.length > 4000) { errors.push(`${at} is longer than 4000 characters`); continue; }
      if (value && typeof field.pattern === 'string') {
        let re = null;
        try { re = new RegExp(field.pattern); } catch { warnings.push(`${at}: the catalog pattern is not a valid expression and was skipped`); }
        if (re && !re.test(value)) { errors.push(`${at}: "${value}" does not match ${field.pattern}`); continue; }
      }
      if (!value && field.required) warnings.push(`${at} is required and still empty: ${field.label ?? field.id}`);
    }
    config[field.id] = value;
  }
  return config;
}

const refId = (r) => (typeof r === 'string' ? r : isPlainObject(r) ? r.id ?? r.feature : undefined);

/**
 * The features that end up in the app, in build order: everything the project picked plus whatever those
 * require, each after the features it requires. Conflicts and unknown ids are errors.
 */
export function resolveFeatures(project, catalog, errors = [], warnings = []) {
  const picked = new Map();
  for (const f of asArray(project.features)) {
    const id = typeof f === 'string' ? f : f?.id;
    if (typeof id !== 'string' || !ID_RE.test(id)) { errors.push(`features: ${JSON.stringify(id)} is not a feature id`); continue; }
    if (f?.enabled === false) continue;
    if (picked.has(id)) { warnings.push(`feature "${id}" is listed twice; the first one is used`); continue; }
    picked.set(id, isPlainObject(f) ? f.config : undefined);
  }
  const ordered = [];
  const state = new Map();
  const visit = (id, requiredBy, trail) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') { errors.push(`features require each other in a loop: ${[...trail, id].join(' → ')}`); return; }
    const entry = catalog.features[id];
    if (!entry) { errors.push(requiredBy ? `feature "${requiredBy}" requires "${id}", which is not in the catalog` : `feature "${id}" is not in the catalog`); state.set(id, 'done'); return; }
    state.set(id, 'open');
    for (const req of asArray(entry.requires).map(refId).filter(Boolean)) visit(req, id, [...trail, id]);
    state.set(id, 'done');
    ordered.push({ id, entry, auto: !picked.has(id), requiredBy: picked.has(id) ? undefined : requiredBy, config: resolveConfig(entry, picked.get(id), errors, warnings) });
  };
  for (const id of picked.keys()) visit(id, undefined, []);
  const present = new Set(ordered.map((f) => f.id));
  const reported = new Set();
  for (const f of ordered) {
    for (const other of asArray(f.entry.conflicts).map(refId).filter(Boolean)) {
      const key = [f.id, other].sort().join('|');
      if (present.has(other) && !reported.has(key)) { reported.add(key); errors.push(`feature "${f.id}" cannot be combined with "${other}"`); }
    }
  }
  return ordered;
}

// ───────────────────────────────────────────────────────────────── output file set (path-safe)

/** A relative output path with nothing in it that could leave the output folder. Returns the cleaned path. */
export function safeRelativePath(path, where = 'path') {
  if (typeof path !== 'string' || !path) fail(`${where}: empty path`);
  if (path.includes('\0') || path.includes('\\')) fail(`${where}: "${path}" contains a backslash or NUL`);
  if (path.startsWith('/') || path.startsWith('~') || /^[A-Za-z]:/.test(path) || isAbsolute(path)) fail(`${where}: "${path}" must be relative`);
  if (path.length > 400) fail(`${where}: path is too long`);
  const parts = path.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') fail(`${where}: "${path}" has an empty, "." or ".." part`);
    if (/[\u0000-\u001f\u007f:*?"<>|]/.test(part) || part.endsWith(' ') || part.endsWith('.')) fail(`${where}: "${path}" has a part that is not a safe file name`);
  }
  if (parts[0] === '.git') fail(`${where}: "${path}" is inside .git`);
  return parts.join('/');
}

class FileSet {
  constructor() { this.files = new Map(); this.lower = new Map(); this.overrides = []; }

  /** `protect` marks files the engine owns (build scripts, manifests, the nav graph): nothing may replace them. */
  put(path, content, { source, mode = 0o644, protect = false } = {}) {
    const clean = safeRelativePath(path, source ?? 'output');
    const existing = this.files.get(clean);
    if (existing?.protect && !protect) fail(`${source}: "${clean}" is written by the generator and cannot be replaced by a template`);
    if (protect && existing && !existing.protect) fail(`${existing.source}: "${clean}" is written by the generator and cannot be replaced by a template`);
    const twin = this.lower.get(clean.toLowerCase());
    if (twin && twin !== clean) fail(`${source}: "${clean}" differs from "${twin}" only by letter case`);
    let data = Buffer.isBuffer(content) ? content : Buffer.from(String(content).replace(/\r\n/g, '\n'), 'utf8');
    if (!Buffer.isBuffer(content) && data.length && data[data.length - 1] !== 0x0a) data = Buffer.concat([data, Buffer.from('\n')]);
    if (existing) this.overrides.push({ path: clean, from: existing.source, by: source });
    this.files.set(clean, { path: clean, data, source, mode, protect });
    this.lower.set(clean.toLowerCase(), clean);
  }
  get(path) { return this.files.get(path); }
  text(path) { return this.files.get(path)?.data.toString('utf8'); }
  sorted() { return [...this.files.values()].sort((a, b) => byString(a.path, b.path)); }
}

// ───────────────────────────────────────────────────────────────── templates → files

function insideDir(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** A catalog `templateDir` resolved inside the plugin folder (never outside it). Null when it is not on disk. */
function resolveTemplateDir(pluginDir, templateDir, where, warnings) {
  if (typeof templateDir !== 'string' || !templateDir) return null;
  const clean = safeRelativePath(templateDir.replace(/\/+$/, ''), `${where}: templateDir`);
  const dir = resolve(pluginDir, clean);
  if (!insideDir(pluginDir, dir)) fail(`${where}: templateDir "${templateDir}" is outside the plugin`);
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) { warnings.push(`${where}: template folder ${clean} is not there; nothing was generated from it`); return null; }
  return dir;
}

const MANIFEST_FRAGMENT_RE = /(^|\/)(AndroidManifest\.xml|[\w.-]+\.fragment\.xml)$/;
const SKIP_TEMPLATE_RE = /(^|\/)(README[^/]*|[^/]+\.md|\.gitkeep|template\.json)$/i;

/** Where a template file lands when the catalog entry does not list its files one by one. */
function autoDestination(rel, rendered, tokens, where, warnings) {
  const stripped = rel.replace(/\.tmpl$/, '');
  const name = stripped.split('/').pop();
  if (/\.(kt|java)$/.test(name)) {
    const pkg = /^\s*package\s+([A-Za-z_][\w.]*)/m.exec(rendered)?.[1];
    if (!pkg) fail(`${where}: ${rel} has no package line, so its folder is unknown`);
    if (pkg !== tokens.package && !pkg.startsWith(`${tokens.package}.`)) warnings.push(`${where}: ${rel} is in package ${pkg}, outside the app's package ${tokens.package}`);
    const sourceSet = /(^|\/)androidTest\//.test(stripped) ? 'androidTest' : /(^|\/)test\//.test(stripped) || /Tests?\.(kt|java)$/.test(name) ? 'test' : 'main';
    return `app/src/${sourceSet}/kotlin/${pkg.replace(/\./g, '/')}/${name}`;
  }
  const res = /(^|\/)(res|assets)\/(.+)$/.exec(stripped);
  if (res) return `app/src/main/${res[2]}/${res[3]}`;
  warnings.push(`${where}: ${rel} was skipped (not Kotlin, not under res/ or assets/, and not listed in template.files)`);
  return null;
}

/** Reads one template file and returns its final text (or bytes), or null when its `// axf:when` line rules it out. */
function renderTemplateFile(file, rel, scope, condScope, where) {
  const raw = readFileSync(file);
  const logical = rel.replace(/\.tmpl$/, '');
  if (!isTextPath(logical)) return { data: raw };
  let text = raw.toString('utf8').replace(/\r\n/g, '\n');
  const guard = /^(?:\/\/|#|<!--)\s*axf:when\s+(.+?)\s*(?:-->)?\s*\n/.exec(text);
  if (guard) {
    if (!evalCondition(guard[1], condScope, `${where}: ${rel}`)) return null;
    text = text.slice(guard[0].length);
  }
  return { text: renderTokens(text, scope, modeOf(logical), `${where}: ${rel}`) };
}

/**
 * Lays one template folder into the file set. Returns the manifest fragments found in it (already rendered).
 */
function applyTemplates({ files, dir, entry, scope, condScope, where, warnings }) {
  const fragments = [];
  const listed = asArray(entry?.template?.files ?? entry?.files).filter(isPlainObject);
  // Fragments the entry names (`manifest.fragment` / `manifest.fragments`, text or { src, when }); a fragment file
  // that is in the folder but not named is merged too.
  const fragmentWhen = new Map();
  for (const f of [...asArray(entry?.manifest?.fragment), ...asArray(entry?.manifest?.fragments)]) {
    const src = typeof f === 'string' ? f : f?.src ?? f?.file;
    if (typeof src === 'string') fragmentWhen.set(safeRelativePath(src, `${where}: manifest fragment`), isPlainObject(f) ? f.when : undefined);
  }
  const takeFragment = (rel) => {
    if (!evalCondition(fragmentWhen.get(rel), condScope, `${where}: ${rel}`)) return;
    const file = resolve(dir, rel);
    if (!insideDir(dir, file) || !existsSync(file) || !lstatSync(file).isFile()) { warnings.push(`${where}: manifest fragment ${rel} is named but not there`); return; }
    const out = renderTemplateFile(file, rel, scope, condScope, where);
    if (out?.text !== undefined) fragments.push({ rel, text: out.text });
  };

  if (listed.length) {
    for (const item of listed) {
      const src = safeRelativePath(String(item.src ?? item.from ?? ''), `${where}: template.files src`);
      const file = resolve(dir, src);
      if (!insideDir(dir, file)) fail(`${where}: template file "${src}" is outside its folder`);
      if (!evalCondition(item.when, condScope, `${where}: ${src}`)) continue;
      if (!existsSync(file) || !lstatSync(file).isFile()) { warnings.push(`${where}: template file ${src} is listed but not there`); continue; }
      if (MANIFEST_FRAGMENT_RE.test(src) && !item.dest) { takeFragment(src); continue; }
      const out = renderTemplateFile(file, src, scope, condScope, where);
      if (!out) continue;
      const dest = renderTokens(String(item.dest ?? item.to ?? ''), scope, 'text', `${where}: dest of ${src}`);
      files.put(dest, out.text ?? out.data, { source: where });
    }
    for (const name of fragmentWhen.keys()) if (!listed.some((i) => (i.src ?? i.from) === name)) takeFragment(name);
    return fragments;
  }

  for (const rel of walkFiles(dir)) {
    if (MANIFEST_FRAGMENT_RE.test(rel) || fragmentWhen.has(rel)) { takeFragment(rel); continue; }
    if (SKIP_TEMPLATE_RE.test(rel)) continue;
    const out = renderTemplateFile(join(dir, rel), rel, scope, condScope, where);
    if (!out) continue;
    const dest = autoDestination(rel, out.text ?? '', scope.values, where, warnings);
    if (dest) files.put(dest, out.text ?? out.data, { source: where });
  }
  return fragments;
}

// ───────────────────────────────────────────────────────────────── AndroidManifest merge

const PERMISSION_RE = /^[A-Za-z][A-Za-z0-9_.]*$/;
const COMPONENT_TAGS = ['activity', 'activity-alias', 'service', 'receiver', 'provider', 'meta-data', 'uses-library', 'uses-native-library', 'profileable', 'property'];
const COMPONENT_KINDS = { activities: 'activity', services: 'service', receivers: 'receiver', providers: 'provider' };

class ManifestMerge {
  constructor() { this.permissions = new Map(); this.usesFeatures = new Map(); this.queries = new Map(); this.components = new Map(); this.applicationAttrs = new Map(); this.namespaces = new Map(); }

  addPermission(name, { maxSdk, tag = 'uses-permission', feature, runtime } = {}) {
    if (typeof name !== 'string' || !PERMISSION_RE.test(name)) fail(`feature "${feature}": "${name}" is not a permission name`);
    const key = `${tag}|${name}`;
    const cap = maxSdk === undefined || maxSdk === null || maxSdk === '' ? null : Number(maxSdk);
    if (cap !== null && !Number.isInteger(cap)) fail(`feature "${feature}": maxSdkVersion of ${name} is not a number`);
    const p = this.permissions.get(key);
    if (!p) this.permissions.set(key, { tag, name, maxSdk: cap, features: [feature], runtime: Boolean(runtime) });
    else {
      // A cap only survives when every feature asking for the permission caps it; then the widest cap wins.
      p.maxSdk = p.maxSdk === null || cap === null ? null : Math.max(p.maxSdk, cap);
      if (!p.features.includes(feature)) p.features.push(feature);
      p.runtime = p.runtime || Boolean(runtime);
    }
  }

  addUsesFeature(name, required, feature) {
    if (typeof name !== 'string' || !PERMISSION_RE.test(name)) fail(`feature "${feature}": "${name}" is not a hardware feature name`);
    // Required by one feature means required by the app.
    this.usesFeatures.set(name, (this.usesFeatures.get(name) ?? false) || required !== false);
  }

  addComponent(el, feature) {
    const name = attr(el, 'android:name');
    if (!name) fail(`feature "${feature}": <${el.tag}> has no android:name`);
    this.components.set(`${el.tag}|${name}`, { el, feature });
  }

  addQuery(el) { this.queries.set(serializeXml(el), el); }

  /** Takes a rendered manifest fragment apart. `suppressed` = component / permission names the feature's own `when` rules out. */
  addFragment(text, { feature, where, condScope, suppressed }) {
    const top = parseXml(text, where);
    const root = top.length === 1 && top[0].tag === 'manifest' ? top[0] : { tag: 'manifest', attrs: [], children: top };
    for (const a of root.attrs) if (a.name.startsWith('xmlns:') && a.name !== 'xmlns:android' && a.name !== 'xmlns:axf') this.namespaces.set(a.name, a.value);
    const keep = (el) => {
      const cond = attr(el, 'axf:when');
      el.attrs = el.attrs.filter((a) => !a.name.startsWith('axf:'));
      if (cond !== undefined && !evalCondition(cond.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), condScope, where)) return false;
      const name = attr(el, 'android:name');
      if (name && suppressed.has(name)) return false;
      el.children = el.children.filter(keep);
      return true;
    };
    const visit = (el, inApplication) => {
      if (!keep(el)) return;
      if (el.tag === 'uses-permission' || el.tag === 'uses-permission-sdk-23') this.addPermission(attr(el, 'android:name'), { maxSdk: attr(el, 'android:maxSdkVersion'), tag: el.tag, feature });
      else if (el.tag === 'uses-feature') this.addUsesFeature(attr(el, 'android:name'), attr(el, 'android:required') !== 'false', feature);
      else if (el.tag === 'queries') el.children.forEach((c) => this.addQuery(c));
      else if (el.tag === 'application') {
        for (const a of el.attrs) if (a.name !== 'android:name') this.applicationAttrs.set(a.name, { value: a.value, feature });
        el.children.forEach((c) => visit(c, true));
      } else if (COMPONENT_TAGS.includes(el.tag)) this.addComponent(el, feature);
      else fail(`${where}: <${el.tag}> is not something a feature can add to the manifest${inApplication ? ' application' : ''}`);
    };
    root.children.forEach((c) => visit(c, false));
  }

  /** A component declared in the catalog entry (`manifest.services: ["…"]` or objects). A fragment with the same name wins. */
  addDeclared(kind, decl, feature) {
    const tag = COMPONENT_KINDS[kind];
    const d = typeof decl === 'string' ? { name: decl } : decl;
    if (this.components.has(`${tag}|${d.name}`)) return;
    if (!/^\.?[A-Za-z_][\w.$]*$/.test(String(d.name))) fail(`feature "${feature}": "${d.name}" is not a class name`);
    const attrs = { 'android:name': d.name, 'android:exported': String(d.exported === true) };
    if (d.enabled === false) attrs['android:enabled'] = 'false';
    if (d.foregroundServiceType) attrs['android:foregroundServiceType'] = asArray(d.foregroundServiceType).join('|');
    if (d.permission) attrs['android:permission'] = d.permission;
    if (d.directBootAware) attrs['android:directBootAware'] = 'true';
    if (d.stopWithTask === false) attrs['android:stopWithTask'] = 'false';
    if (d.authorities) attrs['android:authorities'] = asArray(d.authorities).join(';');
    if (d.grantUriPermissions) attrs['android:grantUriPermissions'] = 'true';
    for (const [k, v] of Object.entries(isPlainObject(d.attrs) ? d.attrs : {})) if (/^(android|tools):[A-Za-z]\w*$/.test(k) && isPrimitive(v)) attrs[k] = String(v);
    const children = [];
    for (const f of asArray(d.intentFilters ?? d.intentFilter ?? (d.actions ? { actions: d.actions, categories: d.categories } : undefined))) {
      children.push(xmlElement('intent-filter', {}, [
        ...asArray(f.actions ?? f.action).map((a) => xmlElement('action', { 'android:name': a })),
        ...asArray(f.categories ?? f.category).map((c) => xmlElement('category', { 'android:name': c })),
      ]));
    }
    for (const [k, v] of Object.entries(isPlainObject(d.metaData) ? d.metaData : {})) children.push(xmlElement('meta-data', { 'android:name': k, [String(v).startsWith('@') ? 'android:resource' : 'android:value']: String(v) }));
    this.addComponent(xmlElement(tag, attrs, children), feature);
  }

  /** Merges everything into the base manifest and returns the final XML. */
  render(baseText, where) {
    const top = parseXml(baseText, where);
    const manifest = top.find((e) => e.tag === 'manifest') ?? fail(`${where}: no <manifest>`);
    const application = manifest.children.find((e) => e.tag === 'application') ?? fail(`${where}: no <application>`);
    for (const el of manifest.children) {
      if (el.tag === 'uses-permission' || el.tag === 'uses-permission-sdk-23') this.addPermission(attr(el, 'android:name'), { maxSdk: attr(el, 'android:maxSdkVersion'), tag: el.tag, feature: 'base' });
      if (el.tag === 'uses-feature') this.addUsesFeature(attr(el, 'android:name'), attr(el, 'android:required') !== 'false', 'base');
    }
    const usesTools = [...this.components.values()].some(({ el }) => JSON.stringify(el).includes('"tools:')) || [...this.applicationAttrs.keys()].some((k) => k.startsWith('tools:'));
    if (usesTools) this.namespaces.set('xmlns:tools', 'http://schemas.android.com/tools');
    for (const [name, value] of [...this.namespaces].sort((a, b) => byString(a[0], b[0]))) if (!manifest.attrs.some((a) => a.name === name)) manifest.attrs.push({ name, value });
    for (const [name, { value }] of [...this.applicationAttrs].sort((a, b) => byString(a[0], b[0]))) if (!application.attrs.some((a) => a.name === name)) application.attrs.push({ name, value });

    const permissions = [...this.permissions.values()].sort((a, b) => byString(a.name, b.name) || byString(a.tag, b.tag));
    const head = permissions.map((p) => xmlElement(p.tag, { 'android:name': p.name, 'android:maxSdkVersion': p.maxSdk === null ? undefined : String(p.maxSdk) }));
    for (const [name, required] of [...this.usesFeatures].sort((a, b) => byString(a[0], b[0]))) head.push(xmlElement('uses-feature', { 'android:name': name, 'android:required': String(required) }));
    if (this.queries.size) head.push({ tag: 'queries', attrs: [], children: [...this.queries].sort((a, b) => byString(a[0], b[0])).map(([, el]) => el) });

    const baseKeys = new Set(application.children.map((e) => `${e.tag}|${attr(e, 'android:name')}`));
    const added = [...this.components].filter(([key]) => !baseKeys.has(key))
      .sort((a, b) => COMPONENT_TAGS.indexOf(a[1].el.tag) - COMPONENT_TAGS.indexOf(b[1].el.tag) || byString(a[0], b[0]))
      .map(([, c]) => c.el);
    application.children = [...application.children, ...added];
    manifest.children = [...head, ...manifest.children.filter((e) => !['uses-permission', 'uses-permission-sdk-23', 'uses-feature', 'queries'].includes(e.tag))];
    return `<?xml version="1.0" encoding="utf-8"?>\n${serializeXml(manifest)}`;
  }

  report() {
    return {
      permissions: [...this.permissions.values()].sort((a, b) => byString(a.name, b.name)).map((p) => ({ name: p.name, ...(p.maxSdk === null ? {} : { maxSdkVersion: p.maxSdk }), ...(p.runtime ? { runtime: true } : {}), features: [...p.features].sort() })),
      components: [...this.components].sort((a, b) => byString(a[0], b[0])).map(([, c]) => ({ kind: c.el.tag, name: attr(c.el, 'android:name'), feature: c.feature })),
    };
  }
}

// ───────────────────────────────────────────────────────────────── Gradle merge

/** Framework modules every generated app gets, in the order the framework's own template lists them. */
const BASE_FRAMEWORK_MODULES = ['axf-kernel', 'axf-platform-android', 'axf-ui', 'axf-assets', 'axf-nav', 'axf-data', 'axf-network', 'lib-settings', 'lib-logging', 'axf-devtools'];

/** The kernel module each framework library registers. `this` is the Application (a Context). */
const FRAMEWORK_LIBRARY_MODULES = {
  'lib-accounts': 'ai.amberx.axf.accounts.AccountsModule()',
  'lib-admin': 'ai.amberx.axf.admin.AdminModule()',
  'lib-billing': 'ai.amberx.axf.billing.BillingModule()',
  'lib-browser': 'ai.amberx.axf.browser.BrowserModule()',
  'lib-lock': 'ai.amberx.axf.lock.LockModule(this)',
  'lib-mcp': 'ai.amberx.axf.mcp.McpModule()',
  'lib-notifications': 'ai.amberx.axf.notifications.NotificationsModule(this)',
  'lib-profile': 'ai.amberx.axf.profile.ProfileModule()',
  'lib-voice': 'ai.amberx.axf.voice.VoiceModule(this)',
  'lib-work': 'ai.amberx.axf.work.WorkModule()',
};
const BASE_MODULES = [
  'ai.amberx.axf.data.DataModule(this)', 'ai.amberx.axf.network.NetworkModule()', 'ai.amberx.axf.nav.NavModule()',
  'ai.amberx.axf.settings.SettingsModule()', 'ai.amberx.axf.logging.LoggingModule()', 'ai.amberx.axf.devtools.DevtoolsModule()',
  'ai.amberx.axf.devtools.PluginManagerModule()', 'ai.amberx.axf.ui.windows.WindowsModule()',
];
const FRAMEWORK_MODULE_RE = /^(axf|lib)-[a-z0-9-]+$/;
const CONFIGURATIONS = ['implementation', 'api', 'compileOnly', 'runtimeOnly', 'debugImplementation', 'releaseImplementation', 'testImplementation', 'androidTestImplementation', 'ksp', 'kapt', 'coreLibraryDesugaring'];
const COORDS_RE = /^([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?::([A-Za-z0-9_.+-]+))?$/;

class GradleMerge {
  constructor() { this.framework = new Set(BASE_FRAMEWORK_MODULES); this.deps = new Map(); this.repositories = new Set(); this.plugins = new Map(); this.bumps = []; }

  addFramework(name) { this.framework.add(name); }

  /** Accepts "g:n:v", "ksp g:n:v", `implementation("g:n:v")`, "libs.some.alias" or { coords, configuration, platform, when }. */
  add(raw, feature) {
    const where = `feature "${feature}"`;
    let configuration = 'implementation', notation, platform = false;
    if (typeof raw === 'string') notation = raw.trim();
    else if (isPlainObject(raw)) {
      notation = String(raw.coords ?? raw.notation ?? raw.project ?? raw.gradle ?? raw.dep ?? raw.module ?? raw.id ?? '').trim();
      if (raw.version && notation.split(':').length === 2) notation += `:${raw.version}`;
      configuration = raw.configuration ?? raw.scope ?? raw.config ?? configuration;
      platform = raw.platform === true;
    } else fail(`${where}: a Gradle dependency must be text or an object`);
    let m = /^([A-Za-z]+)\s*\(\s*(platform\s*\(\s*)?["']([^"']+)["']\s*\)?\s*\)$/.exec(notation);
    if (m) { configuration = m[1]; platform = platform || Boolean(m[2]); notation = m[3]; }
    else if ((m = /^([A-Za-z]+)\s+(\S+)$/.exec(notation))) { configuration = m[1]; notation = m[2]; }
    if (!CONFIGURATIONS.includes(configuration)) fail(`${where}: "${configuration}" is not a Gradle configuration the wizard supports`);
    // ":lib-accounts" (a project of the framework's own build) is the published module of the same name.
    if (/^:(axf|lib)-[a-z0-9-]+$/.test(notation)) notation = notation.slice(1);
    if (FRAMEWORK_MODULE_RE.test(notation)) { this.addFramework(notation); return; }
    if ((m = /^ai\.amberx\.axf:((?:axf|lib)-[a-z0-9-]+)(?::.*)?$/.exec(notation))) { this.addFramework(m[1]); return; }
    if (/^libs(\.[A-Za-z][A-Za-z0-9]*)+$/.test(notation)) {
      this.deps.set(`${configuration}|${notation}`, { configuration, alias: notation, platform, features: [...new Set([...(this.deps.get(`${configuration}|${notation}`)?.features ?? []), feature])] });
      return;
    }
    m = COORDS_RE.exec(notation);
    if (!m) fail(`${where}: "${notation}" is not a Gradle dependency (expected group:name:version)`);
    const [, group, name, version] = m;
    const key = `${configuration}|${group}:${name}`;
    const have = this.deps.get(key);
    if (!have) { this.deps.set(key, { configuration, group, name, version, platform, features: [feature] }); return; }
    if (!have.features.includes(feature)) have.features.push(feature);
    have.platform = have.platform || platform;
    if (version && have.version && compareVersions(version, have.version) !== 0) {
      const winner = compareVersions(version, have.version) > 0 ? version : have.version;
      this.bumps.push(`${group}:${name}: ${have.version} and ${version} were both asked for; using ${winner}`);
      have.version = winner;
    } else if (version && !have.version) have.version = version;
  }

  addRepository(url, feature) {
    const u = typeof url === 'string' ? url : url?.url;
    if (typeof u !== 'string' || !/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~\-/]*)?$/.test(u)) fail(`feature "${feature}": "${u}" is not an https Maven repository URL`);
    this.repositories.add(u);
  }

  addPlugin(raw, feature) {
    const p = typeof raw === 'string' ? { id: raw } : raw;
    if (!isPlainObject(p) || typeof p.id !== 'string' || !/^[A-Za-z][\w.-]*$/.test(p.id)) fail(`feature "${feature}": "${p?.id}" is not a Gradle plugin id`);
    if (p.version !== undefined && !/^[A-Za-z0-9_.+-]+$/.test(String(p.version))) fail(`feature "${feature}": plugin ${p.id} has a bad version`);
    const have = this.plugins.get(p.id);
    if (!have || (p.version && (!have.version || compareVersions(p.version, have.version) > 0))) this.plugins.set(p.id, { id: p.id, version: p.version ? String(p.version) : have?.version });
  }

  frameworkLines() { return [...this.framework].sort((a, b) => (BASE_FRAMEWORK_MODULES.indexOf(a) + 1 || 99) - (BASE_FRAMEWORK_MODULES.indexOf(b) + 1 || 99) || byString(a, b)).map((n) => `implementation("ai.amberx.axf:${n}:$axf")`); }

  sortedDeps() { return [...this.deps.values()].sort((a, b) => CONFIGURATIONS.indexOf(a.configuration) - CONFIGURATIONS.indexOf(b.configuration) || byString(a.alias ?? `${a.group}:${a.name}`, b.alias ?? `${b.group}:${b.name}`)); }

  dependencyLines() {
    return this.sortedDeps().map((d) => {
      const what = d.alias ?? `"${d.group}:${d.name}${d.version ? `:${d.version}` : ''}"`;
      return `${d.configuration}(${d.platform ? `platform(${what})` : what})`;
    });
  }

  report() {
    return {
      framework: [...this.framework].sort(),
      dependencies: this.sortedDeps().map((d) => ({ configuration: d.configuration, notation: d.alias ?? `${d.group}:${d.name}${d.version ? `:${d.version}` : ''}`, features: [...d.features].sort() })),
      repositories: [...this.repositories].sort(),
      plugins: [...this.plugins.values()].sort((a, b) => byString(a.id, b.id)),
    };
  }
}

// ───────────────────────────────────────────────────────────────── modules and nav graph

const CTOR_RE = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\((this)?\)$/;

/** Finds kernel modules in rendered Kotlin: `class X : BaseModule(…)` with no constructor arguments, or only a Context. */
function detectModules(text, warnings, where) {
  const pkg = /^\s*package\s+([A-Za-z_][\w.]*)/m.exec(text)?.[1];
  const found = [];
  if (!pkg) return found;
  const re = /^(?:public\s+|internal\s+)?class\s+([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?\s*:\s*(?:BaseModule|PlaceholderModule)\s*\(/gm;
  for (const m of text.matchAll(re)) {
    const params = (m[2] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
    const required = params.filter((p) => !p.includes('='));
    if (!required.length) found.push(`${pkg}.${m[1]}()`);
    else if (required.length === 1 && /:\s*(android\.content\.)?(Context|Application)\s*$/.test(required[0])) found.push(`${pkg}.${m[1]}(this)`);
    else warnings.push(`${where}: module ${m[1]} needs constructor arguments; add it to App.modules() by hand or name it in the feature's "modules"`);
  }
  return found;
}

/** Constructor arguments a catalog entry may ask for: none, or the application context. */
function moduleArgs(args, where) {
  const list = asArray(args);
  if (!list.length) return '';
  if (list.length === 1 && ['context', 'application', 'this'].includes(String(list[0]))) return 'this';
  return fail(`${where}: module arguments ${JSON.stringify(args)} are not supported (none, or ["context"])`);
}

function normalizeCtor(raw, tokens, where) {
  let expr = renderTokens(String(raw), { values: tokens }, 'text', where).trim();
  if (!expr.endsWith(')')) expr += '()';
  if (!CTOR_RE.test(expr)) fail(`${where}: "${raw}" is not a module constructor (expected pkg.Module() or pkg.Module(this))`);
  return expr;
}

/** Turns "pkg.A()", "pkg.B(this)" into import lines and short calls; two classes with the same name keep their full names. */
function modulesToKotlin(ctors, ownPackage) {
  const simple = new Map();
  for (const c of ctors) { const fq = CTOR_RE.exec(c)[1]; const s = fq.split('.').pop(); simple.set(s, (simple.get(s) ?? new Set()).add(fq)); }
  const imports = new Set();
  const calls = ctors.map((c) => {
    const [, fq, arg] = CTOR_RE.exec(c);
    const s = fq.split('.').pop();
    if (simple.get(s).size > 1 || !fq.includes('.')) return c;
    if (fq.slice(0, fq.lastIndexOf('.')) !== ownPackage) imports.add(`import ${fq}`);
    return `${s}(${arg ?? ''})`;
  });
  return { imports: [...imports].sort(), calls };
}

const isMainKotlin = (path) => /^app\/src\/main\/(kotlin|java)\//.test(path) && path.endsWith('.kt');
const screenId = (s) => (typeof s === 'string' ? s : s?.id ?? s?.screen ?? s?.route);

function normalizeScreen(raw, source, condScope, tokens, where) {
  const id = screenId(raw);
  if (typeof id !== 'string' || !ID_RE.test(id)) fail(`${where}: ${JSON.stringify(id)} is not a screen id`);
  const s = isPlainObject(raw) ? raw : {};
  if (!evalCondition(s.when, condScope, `${where}: screen ${id}`)) return null;
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().replace(/[\u0000-\u001f]+/g, ' ').slice(0, max) : undefined);
  const composable = s.composable ?? s.view ?? s.content;
  return {
    id,
    label: text(s.label ?? s.title ?? s.name, 80) ?? titleCase(id),
    icon: text(s.icon, 40) ?? 'box',
    description: text(s.description ?? s.summary, 300),
    composable: typeof composable === 'string' && composable ? renderTokens(composable, { values: tokens }, 'text', where) : undefined,
    route: text(s.route ?? s.path, 120),
    nav: s.nav !== false && s.setup !== true,
    source,
  };
}

/** The nav graph: boilerplate screens first, then feature screens (a later one only fills what is missing), then the shell's, which has the last word. */
function buildNavGraph(lists) {
  const screens = new Map();
  for (const s of lists.flat().filter(Boolean)) {
    const have = screens.get(s.id);
    if (!have) screens.set(s.id, { ...s });
    else if (s.source === 'shell') Object.assign(have, Object.fromEntries(Object.entries(s).filter(([k, v]) => v !== undefined && k !== 'source')));
    else { have.composable ??= s.composable; have.description ??= s.description; have.route ??= s.route; if (have.icon === 'box') have.icon = s.icon; }
  }
  return [...screens.values()];
}

/** The parameters of a Kotlin function, given the index just after its "(": split at top-level commas, brackets balanced. */
function topLevelParams(text, start) {
  const params = [];
  let depth = 0, current = '';
  for (let i = start; i < text.length && i < start + 4000; i += 1) {
    const c = text[i];
    if (c === ')' && depth === 0) { if (current.trim()) params.push(current.trim()); return params; }
    if ('([{<'.includes(c)) depth += 1;
    else if (')]}'.includes(c) || (c === '>' && text[i - 1] !== '-')) depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0) { params.push(current.trim()); current = ''; } else current += c;
  }
  return null;
}

/**
 * Top-level @Composable functions callable with no arguments, by simple name and by full name.
 * `.all` holds every top-level composable with its parameters (for list → detail wiring).
 */
function indexComposables(files) {
  const index = new Map();
  const all = new Map();
  index.all = all;
  for (const f of files.sorted()) {
    if (!isMainKotlin(f.path)) continue;
    const text = f.data.toString('utf8');
    const pkg = /^\s*package\s+([A-Za-z_][\w.]*)/m.exec(text)?.[1];
    if (!pkg) continue;
    for (const m of text.matchAll(/^@Composable\s+(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|internal)\s+)?fun\s+([A-Z]\w*)\s*\(/gm)) {
      const params = topLevelParams(text, m.index + m[0].length);
      if (!params) continue;
      const fq = `${pkg}.${m[1]}`;
      const fn = { fq, params: params.map((p) => ({ name: /([A-Za-z_]\w*)\s*:/.exec(p)?.[1], type: p.slice(p.indexOf(':') + 1).split(/\s=\s/)[0].trim(), optional: p.includes('=') })) };
      all.set(fq, fn);
      if (!all.has(m[1])) all.set(m[1], fn);
      if (!fn.params.every((x) => x.optional)) continue;
      index.set(fq, fq);
      if (!index.has(m[1])) index.set(m[1], fq);
    }
  }
  return index;
}

// ───────────────────────────────────────────────────────────────── baked assets

/** Slots a catalog entry may set with a plain top-level key (`density`, `colorTheme`); any slot can be set inside themeTokens / slots / defaults. */
const LOOK_SLOTS = new Set(['color-theme', 'style-theme', 'density', 'typography', 'sizing', 'layout', 'design-package', 'style-package', 'behavior-theme', 'skin', 'interface', 'nav-style']);
const slotPickSources = (entry) => (isPlainObject(entry) ? [[entry, LOOK_SLOTS], ...[entry.themeTokens, entry.theme, entry.slots, entry.defaults, isPlainObject(entry.assets) ? entry.assets : undefined].map((o) => [o, null])] : []);

/** Slot picks ("color-theme": "fresh-light", also written colorTheme) from a boilerplate or template entry, checked against the baked assets. */
function collectSlotPicks(entry, slotTypes, hasAsset, where, warnings) {
  const picks = {};
  for (const [source, only] of slotPickSources(entry)) {
    if (!isPlainObject(source)) continue;
    for (const key of Object.keys(source).sort()) {
      const slot = kebab(key);
      if (!slotTypes.has(slot) || (only && !only.has(slot))) continue;
      const v = source[key];
      const id = typeof v === 'string' ? v : isPlainObject(v) ? v.id ?? v.default : Array.isArray(v) ? v.find((x) => typeof x === 'string') : undefined;
      if (typeof id !== 'string' || !id) continue;
      if (!hasAsset(slot, id)) { warnings.push(`${where}: ${slot} "${id}" is not an asset of the framework; the default is kept`); continue; }
      picks[slot] = id;
    }
  }
  return picks;
}

// ───────────────────────────────────────────────────────────────── shell renderer

async function loadShellRenderer(option, warnings) {
  if (option === false) return null;
  if (typeof option === 'function') return { renderShell: option };
  if (isPlainObject(option)) return option;
  const file = join(HERE, 'shell.mjs');
  if (!existsSync(file)) { warnings.push('The shell renderer (gen/shell.mjs) is not installed: the app uses the framework\'s default menus, navigation and toolbars.'); return null; }
  const mod = await import(pathToFileURL(file).href);
  const renderShell = mod.renderShell ?? mod.render ?? mod.default;
  if (typeof renderShell !== 'function') fail('gen/shell.mjs does not export renderShell');
  return { renderShell, defaultShell: mod.defaultShell };
}

// ───────────────────────────────────────────────────────────────── plan

function readFrameworkVersion(frameworkDir) {
  const file = join(frameworkDir, 'schemas', 'asset-types.json');
  return existsSync(file) ? readJsonFile(file).frameworkVersion ?? '0.2.0' : '0.2.0';
}

/**
 * Works out every file of the generated project without touching the disk.
 *
 * options:
 *   project        the android-wizard@1 project document
 *   catalog        { boilerplates, templates, features } by id (default: read from pluginDir/catalog)
 *   pluginDir      the plugin folder holding catalog/ and gen/ (default: this file's plugin)
 *   frameworkDir   the framework folder the assets are baked from (default: the repo's framework/)
 *   frameworkPath  what axf.frameworkDir in the generated gradle.properties says (default "../../framework")
 *   shell          false = no shell renderer; a function or { renderShell, defaultShell } replaces gen/shell.mjs
 *   bakeAssets     false = leave the framework assets out (tests)
 */
export async function plan(options) {
  const pluginDir = resolve(options.pluginDir ?? resolve(HERE, '..'));
  const frameworkDir = resolve(options.frameworkDir ?? resolve(HERE, '../../../../../framework'));
  const frameworkPath = options.frameworkPath ?? '../../framework';
  const catalog = options.catalog ?? loadCatalog(pluginDir);
  const project = options.project;
  const errors = [];
  const warnings = [];

  // 1. The project itself.
  if (!isPlainObject(project)) fail('project is missing');
  for (const problem of [validateAppName(project.name), validatePackageName(project.packageName)]) if (problem) errors.push(problem);
  if (typeof frameworkPath !== 'string' || /[\r\n\u0000]/.test(frameworkPath)) errors.push('frameworkPath is not a path');
  const boilerplate = catalog.boilerplates?.[project.boilerplate];
  if (!project.boilerplate) errors.push('boilerplate is missing: pick one first');
  else if (!boilerplate) errors.push(`boilerplate "${project.boilerplate}" is not in the catalog`);
  let template = null;
  if (project.template) {
    template = catalog.templates?.[project.template] ?? null;
    if (!template) errors.push(`template "${project.template}" is not in the catalog`);
    else if (boilerplate && Array.isArray(template.boilerplates) && template.boilerplates.length && !template.boilerplates.includes(boilerplate.id)) warnings.push(`template "${template.id}" is not made for the "${boilerplate.id}" boilerplate`);
  } else warnings.push('No template picked: the app uses the framework\'s default look.');
  const versionName = project.version ?? project.versionName ?? '0.1.0';
  if (!/^\d+(\.\d+){0,3}([-+][A-Za-z0-9.]+)?$/.test(String(versionName))) errors.push(`version "${versionName}" is not a version like 1.2.0`);
  const versionCode = project.versionCode ?? 1;
  if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2100000000) errors.push('versionCode must be a whole number from 1 to 2100000000');

  const features = resolveFeatures(project, { features: catalog.features ?? {} }, errors, warnings);
  if (errors.length) throw new GenerateError(errors);

  const appName = project.name.trim();
  const appId = slugify(project.appId ?? appName) || slugify(project.id ?? '') || 'app';
  const frameworkVersion = readFrameworkVersion(frameworkDir);
  const tokens = {
    package: project.packageName, applicationId: project.packageName, packagePath: project.packageName.replace(/\./g, '/'),
    appName, appId, versionName: String(versionName), versionCode, frameworkVersion, frameworkPath,
    boilerplate: boilerplate.id, template: template?.id ?? 'default', minSdk: 26, targetSdk: 35, compileSdk: 35,
  };
  const featureScope = Object.fromEntries(features.map((f) => [f.id, { config: f.config, enabled: true }]));
  const hasScope = Object.fromEntries(features.map((f) => [f.id, true]));
  const condScopeFor = (config) => ({ config: config ?? {}, feature: featureScope, features: featureScope, has: hasScope, boilerplate: boilerplate.id, template: template?.id ?? null, project: { name: appName, packageName: project.packageName, boilerplate: boilerplate.id, template: template?.id ?? null } });
  // The shell is settled before any template is rendered: feature templates may read it ({{shell.settings}}).
  const renderer = await loadShellRenderer(options.shell, warnings);
  let shell = isPlainObject(project.shell) ? project.shell : null;
  if (!shell && typeof renderer?.defaultShell === 'function') shell = await renderer.defaultShell(boilerplate, features.map((f) => f.entry));
  const permissionTexts = (entry, config) => {
    const out = {};
    for (const p of asArray(entry?.permissions)) {
      if (!isPlainObject(p) || typeof p.name !== 'string') continue;
      const resolveText = (v) => {
        if (typeof v !== 'string') return '';
        const ref = /^config\.([A-Za-z_]\w*)$/.exec(v);
        if (ref) return String(config?.[ref[1]] ?? '');
        return renderTokens(v, { values: tokens, config, features: featureScope }, 'text', `feature "${entry.id}": rationale of ${p.name}`);
      };
      const texts = { title: resolveText(p.rationaleTitle ?? p.title), text: resolveText(p.rationale ?? p.text) };
      out[p.name] = texts;
      out[p.name.split('.').pop()] = texts;
    }
    return out;
  };
  const scopeFor = (config, entry) => ({ values: tokens, config, features: featureScope, shell, permissions: permissionTexts(entry, config), gen: {} });

  const files = new FileSet();
  const manifest = new ManifestMerge();
  const gradle = new GradleMerge();
  const moduleCtors = [...BASE_MODULES];
  const addModule = (ctor) => {
    const cls = CTOR_RE.exec(ctor)[1].split('.').pop();
    // One module per class: a feature that builds a library's module itself (with its own arguments) replaces the default.
    const at = moduleCtors.findIndex((c) => CTOR_RE.exec(c)[1].split('.').pop() === cls);
    if (at >= 0) moduleCtors[at] = ctor; else moduleCtors.push(ctor);
  };
  const screenLists = [];
  const gates = [];
  const wraps = [];
  const overlays = [];
  const starts = [];
  const inAppPackage = (name) => (name === tokens.package || name.startsWith(`${tokens.package}.`) ? name : `${tokens.package}.${name}`);
  const baseDir = join(HERE, 'templates', 'base');

  // 2. Base project. Files holding generated blocks are rendered at the end, once everything is known.
  const DEFERRED = new Set(['settings.gradle.kts', 'build.gradle.kts', 'app/build.gradle.kts', 'app/src/main/AndroidManifest.xml', 'README.md',
    `${KOTLIN_MAIN}/__package__/App.kt.tmpl`, `${KOTLIN_MAIN}/__package__/AppGraph.kt.tmpl`, `${KOTLIN_MAIN}/__package__/AppNavHost.kt.tmpl`]);
  const baseDest = (rel) => rel.replace(/\.tmpl$/, '').replace('__package__', tokens.packagePath).replace(/(^|\/)_gitignore$/, '$1.gitignore');
  const baseFiles = walkFiles(baseDir);
  if (!baseFiles.length) fail(`The base templates are missing (${baseDir})`);
  for (const rel of baseFiles) {
    if (DEFERRED.has(rel)) continue;
    const out = renderTemplateFile(join(baseDir, rel), rel, scopeFor(undefined), condScopeFor(undefined), 'base');
    if (out) files.put(baseDest(rel), out.text ?? out.data, { source: 'base' });
  }

  // 3. Boilerplate: its templates and its screens.
  const boilerplateWhere = `boilerplate "${boilerplate.id}"`;
  const boilerplateDir = resolveTemplateDir(pluginDir, boilerplate.templateDir ?? boilerplate.template?.dir, boilerplateWhere, warnings);
  if (boilerplateDir) {
    for (const frag of applyTemplates({ files, dir: boilerplateDir, entry: boilerplate, scope: scopeFor(undefined), condScope: condScopeFor(undefined), where: boilerplateWhere, warnings })) {
      manifest.addFragment(frag.text, { feature: boilerplate.id, where: `${boilerplateWhere}: ${frag.rel}`, condScope: condScopeFor(undefined), suppressed: new Set() });
    }
  }
  screenLists.push(asArray(boilerplate.screens).map((s) => normalizeScreen(s, `boilerplate:${boilerplate.id}`, condScopeFor(undefined), tokens, boilerplateWhere)));
  for (const lib of asArray(boilerplate.libraries)) if (typeof lib === 'string' && FRAMEWORK_MODULE_RE.test(lib)) { gradle.addFramework(lib); if (FRAMEWORK_LIBRARY_MODULES[lib]) addModule(FRAMEWORK_LIBRARY_MODULES[lib]); }
  for (const dep of asArray(boilerplate.gradleDeps)) gradle.add(dep, boilerplate.id);

  // 4. Features, in resolved order.
  for (const f of features) {
    const { entry, config } = f;
    const where = `feature "${f.id}"`;
    const condScope = condScopeFor(config);
    const scope = scopeFor(config, entry);
    const when = (item) => evalCondition(isPlainObject(item) ? item.when : undefined, condScope, where);
    const text = (v) => renderTokens(String(v), scope, 'text', where);

    for (const lib of asArray(entry.libraries)) {
      if (!when(lib)) continue;
      const obj = isPlainObject(lib) ? lib : {};
      const coords = [obj.gradle, obj.coords, obj.notation].find((v) => typeof v === 'string' && v);
      const name = typeof lib === 'string' ? lib : obj.id ?? obj.name ?? obj.library ?? coords;
      if (typeof name !== 'string') fail(`${where}: a library needs a name`);
      const frameworkName = [name, coords?.replace(/^:/, '')].find((n) => typeof n === 'string' && FRAMEWORK_MODULE_RE.test(n));
      if (frameworkName) {
        gradle.addFramework(frameworkName);
        // The entry may say how the library's module is built (`module` + `moduleArgs: ["context"]`); else the known default.
        if (typeof obj.module === 'string') addModule(normalizeCtor(`${obj.module}(${moduleArgs(obj.moduleArgs, where)})`, tokens, where));
        else if (FRAMEWORK_LIBRARY_MODULES[frameworkName]) addModule(FRAMEWORK_LIBRARY_MODULES[frameworkName]);
        else if (!BASE_FRAMEWORK_MODULES.includes(frameworkName) && !existsSync(join(frameworkDir, 'android', frameworkName))) warnings.push(`${where}: framework library "${frameworkName}" is not in the framework's Android port`);
      } else if (coords?.includes(':') || name.includes(':')) gradle.add({ coords: coords ?? name, configuration: obj.configuration }, f.id);
      else if (obj.source !== 'platform' && obj.source !== 'android') warnings.push(`${where}: library "${name}" is neither a framework module nor Maven coordinates and was left out`);
    }
    for (const dep of asArray(entry.gradleDeps ?? entry.gradle?.dependencies)) if (when(dep)) gradle.add(dep, f.id);
    for (const repo of asArray(entry.gradleRepositories ?? entry.gradle?.repositories)) if (when(repo)) gradle.addRepository(repo, f.id);
    for (const plugin of asArray(entry.gradlePlugins ?? entry.gradle?.plugins)) if (when(plugin)) gradle.addPlugin(plugin, f.id);

    // Names this feature's own conditions rule out: they stay out even when a manifest fragment lists them.
    const suppressed = new Set();
    for (const p of asArray(entry.permissions)) {
      const name = typeof p === 'string' ? p : p?.name;
      if (!when(p)) { if (typeof name === 'string') suppressed.add(name); continue; }
      manifest.addPermission(name, { maxSdk: p?.maxSdkVersion ?? p?.maxSdk, feature: f.id, runtime: p?.runtime });
    }
    const m = isPlainObject(entry.manifest) ? entry.manifest : {};
    for (const p of asArray(m.permissions)) if (when(p)) manifest.addPermission(typeof p === 'string' ? p : p.name, { maxSdk: p?.maxSdkVersion ?? p?.maxSdk, feature: f.id });
    for (const u of asArray(m.usesFeatures ?? m.features ?? entry.usesFeatures)) if (when(u)) manifest.addUsesFeature(typeof u === 'string' ? u : u.name, isPlainObject(u) ? u.required : true, f.id);
    for (const q of asArray(m.queries)) {
      if (!when(q)) continue;
      if (q.package) manifest.addQuery(xmlElement('package', { 'android:name': q.package }));
      else if (q.action) manifest.addQuery(xmlElement('intent', {}, [xmlElement('action', { 'android:name': q.action })]));
    }
    for (const md of Array.isArray(m.metaData) ? m.metaData : []) {
      if (!when(md) || !isPlainObject(md) || typeof md.name !== 'string') continue;
      manifest.addComponent(xmlElement('meta-data', { 'android:name': text(md.name), ...(md.resource ? { 'android:resource': text(md.resource) } : { 'android:value': text(md.value ?? '') }) }), f.id);
    }
    const declared = [];
    for (const kind of Object.keys(COMPONENT_KINDS)) {
      for (const decl of asArray(m[kind] ?? entry[kind === 'activities' ? 'manifestActivities' : kind])) {
        const d = typeof decl === 'string' ? { name: decl } : { ...decl };
        if (typeof d.name !== 'string') fail(`${where}: a ${COMPONENT_KINDS[kind]} needs a name`);
        d.name = text(d.name);
        if (!when(decl)) { suppressed.add(d.name); if (d.name.startsWith(`${tokens.package}.`)) suppressed.add(d.name.slice(tokens.package.length)); continue; }
        declared.push([kind, d]);
      }
    }

    const dir = resolveTemplateDir(pluginDir, entry.templateDir ?? entry.template?.dir, where, warnings);
    if (dir) {
      const before = new Set(files.files.keys());
      const previous = new Map([...files.files].map(([p, v]) => [p, v.data]));
      for (const frag of applyTemplates({ files, dir, entry, scope, condScope, where, warnings })) {
        manifest.addFragment(frag.text, { feature: f.id, where: `${where}: ${frag.rel}`, condScope, suppressed });
      }
      if (!entry.modules && !entry.module && !entry.template?.module) {
        for (const [path, file] of files.files) {
          if (!isMainKotlin(path)) continue;
          if (before.has(path) && previous.get(path) === file.data) continue;
          for (const ctor of detectModules(file.data.toString('utf8'), warnings, where)) addModule(ctor);
        }
      }
    }
    for (const [kind, d] of declared) manifest.addDeclared(kind, d, f.id);
    for (const mod of asArray(entry.modules ?? entry.module)) if (when(mod)) addModule(normalizeCtor(isPlainObject(mod) ? mod.ctor ?? mod.class ?? mod.name : mod, tokens, where));
    // `template.module: { class, args }`: the feature's own module, its class relative to the app package.
    for (const mod of asArray(entry.template?.module)) {
      if (!when(mod)) continue;
      const cls = text(isPlainObject(mod) ? mod.class ?? mod.name ?? '' : mod);
      addModule(normalizeCtor(`${inAppPackage(cls)}(${moduleArgs(isPlainObject(mod) ? mod.args : undefined, where)})`, tokens, where));
    }
    const named = { ...(isPlainObject(entry.composables?.screens) ? entry.composables.screens : {}), ...(isPlainObject(entry.template?.composables?.screens) ? entry.template.composables.screens : {}) };
    screenLists.push([...asArray(entry.screens), ...asArray(entry.shell?.screens)].map((s) => {
      const screen = normalizeScreen(s, `feature:${f.id}`, condScope, tokens, where);
      if (screen && !screen.composable && typeof named[screen.id] === 'string') screen.composable = text(named[screen.id]);
      return screen;
    }));
    // What the feature hooks into the app itself (`entry`): a gate in front of the app (sign-in, consent), a wrapper that
    // stays on every screen (the monitoring banner), an overlay above everything (the alarm) and calls made at app start.
    const hooks = isPlainObject(entry.entry) ? entry.entry : {};
    for (const gate of [entry.gate, hooks.gate, entry.composables?.gate, entry.template?.gate, entry.template?.composables?.gate, entry.shell?.gate]) {
      if (typeof gate === 'string' && gate) { gates.push({ feature: f.id, composable: text(gate) }); break; }
    }
    for (const wrap of asArray(hooks.wrap)) if (typeof wrap === 'string' && wrap) wraps.push({ feature: f.id, composable: text(wrap) });
    for (const overlay of asArray(hooks.overlay)) if (typeof overlay === 'string' && overlay) overlays.push({ feature: f.id, composable: text(overlay) });
    const startCalls = asArray(hooks.start).filter((c) => typeof c === 'string' && c).map((c) => {
      const call = text(c).trim().replace(/;$/, '');
      if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+\((context)?\)$/.test(call)) fail(`${where}: start call "${c}" must look like pkg.Object.start(context)`);
      return call;
    });
    if (startCalls.length) starts.push({ feature: f.id, after: asArray(hooks.after).filter((a) => typeof a === 'string'), calls: startCalls });
  }
  moduleCtors.push(`${tokens.package}.AppModule()`);

  // 5. Shell: menus, navigation, toolbars, data views, settings and animations.
  let screens = buildNavGraph(screenLists);
  const startOf = (list) => (typeof boilerplate.startScreen === 'string' && list.some((s) => s.id === boilerplate.startScreen) ? boilerplate.startScreen : list[0]?.id ?? 'home');
  const featureInputs = features.map((f) => ({ id: f.id, entry: f.entry, config: f.config, auto: f.auto }));
  let shellOut = {};
  if (renderer) {
    shellOut = (await renderer.renderShell({
      contract: CONTRACT, project, shell, boilerplate, template, features: featureInputs,
      screens: screens.map((s) => ({ ...s })), startScreen: startOf(screens), tokens: { ...tokens },
      gates: gates.map((g) => ({ ...g })), wraps: wraps.map((g) => ({ ...g })), overlays: overlays.map((g) => ({ ...g })),
      util: { kotlinString, kotlinEscape, kotlinLiteral, xmlEscape, androidStringEscape, pascalCase, slugify, renderTokens, evalCondition },
    })) ?? {};
    if (!isPlainObject(shellOut)) fail('gen/shell.mjs: renderShell must return an object');
    for (const file of asArray(shellOut.files)) {
      if (!isPlainObject(file) || typeof file.path !== 'string' || (typeof file.content !== 'string' && !Buffer.isBuffer(file.content))) fail('gen/shell.mjs: every file needs a path and content');
      files.put(file.path, file.content, { source: 'shell' });
    }
    for (const ctor of asArray(shellOut.modules)) addModuleBeforeApp(moduleCtors, normalizeCtor(ctor, tokens, 'shell'));
    for (const dep of asArray(shellOut.gradleDeps)) gradle.add(dep, 'shell');
    for (const p of asArray(shellOut.permissions)) manifest.addPermission(typeof p === 'string' ? p : p?.name, { maxSdk: p?.maxSdkVersion, feature: 'shell' });
    screenLists.push(asArray(shellOut.screens).map((s) => normalizeScreen(s, 'shell', condScopeFor(undefined), tokens, 'shell')));
    screens = buildNavGraph(screenLists);
    for (const w of asArray(shellOut.warnings)) warnings.push(`shell: ${w}`);
  }
  if (!screens.length) screens = [{ id: 'home', label: 'Home', icon: 'home', nav: true, source: 'base' }];

  // 6. Nav graph: bind every screen to a composable, or to the placeholder until a feature fills it.
  const composables = indexComposables(files);
  const viewLines = [];
  const parameterized = [];
  const moduleScreens = [];
  const hosts = [];
  const lookupFn = (name) => composables.all.get(name) ?? composables.all.get(inAppPackage(name)) ?? null;
  for (const s of [...screens]) {
    let target = null;
    if (s.composable) {
      if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(s.composable)) fail(`screen "${s.id}": "${s.composable}" is not a composable name`);
      target = composables.get(s.composable) ?? composables.get(inAppPackage(s.composable)) ?? null;
    } else {
      target = composables.get(`${pascalCase(s.id)}Screen`) ?? null;
    }
    // A list screen that hands the picked id to a callback, with a detail screen one step down its route
    // (chats → chats/{conversationId}): one host shows the list, then the detail, and Back returns to the list.
    if (!target && s.composable && s.route && !s.route.includes('{')) {
      const list = lookupFn(s.composable);
      const need = list?.params.filter((x) => !x.optional) ?? [];
      const detailScreen = screens.find((d) => d !== s && d.source === s.source && d.composable && new RegExp(`^${s.route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\{[A-Za-z_]\\w*\\}$`).test(d.route ?? ''));
      const detail = detailScreen ? lookupFn(detailScreen.composable) : null;
      const detailNeed = detail?.params.filter((x) => !x.optional) ?? [];
      if (need.length === 1 && need[0].name && /^\(\s*(\w+\s*:\s*)?String\s*\)\s*->\s*Unit$/.test(need[0].type)
        && detail && detailNeed.length >= 1 && detailNeed[0].type === 'String' && detailNeed.every((x, n) => x.name && (n === 0 || /^\(\s*\)\s*->\s*Unit$/.test(x.type)))) {
        const hostName = `${pascalCase(s.id)}Host`;
        hosts.push([
          `/** ${s.label}: the list, and the ${detailScreen.label.toLowerCase()} screen it opens (route ${detailScreen.route}). */`,
          '@Composable',
          `private fun ${hostName}() {`,
          '    var open by rememberSaveable { mutableStateOf<String?>(null) }',
          '    val current = open',
          '    if (current == null) {',
          `        ${list.fq}(${need[0].name} = { open = it })`,
          '    } else {',
          '        BackHandler { open = null }',
          `        ${detail.fq}(${detailNeed.map((x, n) => `${x.name} = ${n === 0 ? 'current' : '{ open = null }'}`).join(', ')})`,
          '    }',
          '}',
        ].join('\n'));
        s.composable = list.fq;
        viewLines.push(`${kotlinString(s.id)} to { ${hostName}() },`);
        continue;
      }
    }
    // A screen whose route takes arguments (call/{roomId}) is opened by its feature with those arguments, not from the nav graph.
    if (!target && (s.route ?? '').includes('{')) { parameterized.push(s); screens.splice(screens.indexOf(s), 1); continue; }
    // A feature whose module registers its own views and routes with the kernel keeps that screen; the graph must not shadow it.
    const owner = /^feature:(.+)$/.exec(s.source)?.[1];
    if (!target && owner && files.sorted().some((f) => f.source === `feature "${owner}"` && isMainKotlin(f.path) && f.data.includes('ViewContribution('))) { moduleScreens.push(s); screens.splice(screens.indexOf(s), 1); continue; }
    if (!target && s.composable) warnings.push(`screen "${s.id}": no composable ${s.composable} that takes no arguments was found in the generated sources; a placeholder is shown`);
    s.composable = target ?? undefined;
    const body = target ? `${target}()` : `PlaceholderScreen(${kotlinString(s.label)}, ${kotlinString(s.description ?? 'This screen is ready for your content.')})`;
    viewLines.push(`${kotlinString(s.id)} to { ${body} },`);
  }
  if (!screens.length) { screens.push({ id: 'home', label: 'Home', icon: 'home', nav: true, source: 'base' }); viewLines.push('"home" to { PlaceholderScreen("Home", "This screen is ready for your content.") },'); }
  const startScreen = typeof shellOut.startScreen === 'string' && screens.some((s) => s.id === shellOut.startScreen) ? shellOut.startScreen : startOf(screens);

  // 7. Baked assets and the manifests that point at them.
  const assetFiles = new Map();
  if (options.bakeAssets !== false) {
    const roots = [join(frameworkDir, 'assets'), join(frameworkDir, 'android', 'assets')];
    if (!existsSync(roots[0])) fail(`Framework assets not found at ${roots[0]} (set frameworkDir)`);
    for (const root of roots) for (const rel of walkFiles(root)) if (!rel.split('/').some((p) => p.startsWith('.'))) assetFiles.set(rel, readFileSync(join(root, rel)));
  }
  const inlineAssets = [...asArray(Array.isArray(template?.assets) ? template.assets : template?.inlineAssets), ...asArray(shellOut.assets)];
  for (const asset of inlineAssets) {
    if (!isPlainObject(asset) || !ID_RE.test(String(asset.type)) || !ID_RE.test(String(asset.id))) fail('An inline asset needs a type and an id');
    assetFiles.set(`${asset.type}/${asset.id}.json`, Buffer.from(stableJson(asset)));
  }
  const slotTypes = new Set([...assetFiles.keys()].filter((p) => p.split('/').length === 2 && p.endsWith('.json')).map((p) => p.split('/')[0]));
  const hasAsset = (type, id) => assetFiles.has(`${type}/${id}.json`);
  const frameworkDefaultsFile = join(frameworkDir, 'defaults.json');
  const frameworkDefaults = options.bakeAssets !== false && existsSync(frameworkDefaultsFile) ? readJsonFile(frameworkDefaultsFile) : {};
  const appDefaultsFile = join(frameworkDir, 'app-defaults.json');
  const hidden = [...new Set([...(options.bakeAssets !== false && existsSync(appDefaultsFile) ? asArray(readJsonFile(appDefaultsFile).hidden) : []), ...asArray(boilerplate.hidden)])]
    .filter((h) => typeof h === 'string' && !asArray(shellOut.shown).includes(h));
  for (const h of asArray(shellOut.hidden)) if (typeof h === 'string' && !hidden.includes(h)) hidden.push(h);
  const slotDefaults = {
    ...frameworkDefaults,
    ...collectSlotPicks(boilerplate, slotTypes, hasAsset, boilerplateWhere, warnings),
    ...(template ? collectSlotPicks(template, slotTypes, hasAsset, `template "${template.id}"`, warnings) : {}),
    ...collectSlotPicks({ defaults: shellOut.defaults }, slotTypes, hasAsset, 'shell', warnings),
  };
  for (const [rel, data] of [...assetFiles].sort((a, b) => byString(a[0], b[0]))) files.put(`${ASSETS_DIR}/${rel}`, data, { source: 'assets' });

  const createdDay = typeof project.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(project.createdAt) ? project.createdAt.slice(0, 10) : '2026-01-01';
  const axfManifest = {
    $axf: 'manifest@1',
    app: { id: appId, name: appName, version: tokens.versionName },
    framework: { version: frameworkVersion, template: 'android-compose' },
    targets: ['android'],
    startView: startScreen,
    defaults: slotDefaults,
    hidden,
    structure: [
      { path: 'project.manifest.json', purpose: 'Project manifest (project-manifest@1).' },
      { path: 'axf.manifest.json', purpose: 'App identity and the default asset for every slot.' },
      { path: PROJECT_FILE, purpose: 'The wizard project this app was generated from.' },
      { path: GENERATED_LIST, purpose: 'Every generated file with its SHA-256.' },
      { path: ASSETS_DIR, purpose: 'Hot-swappable assets, one folder per asset type.' },
      { path: `${KOTLIN_MAIN}/${tokens.packagePath}`, purpose: 'App, AppModule, AppGraph, AppNavHost and the feature sources.' },
    ],
    android: { applicationId: tokens.package, scheme: 'axf', modules: [...gradle.framework].sort(), minSdk: tokens.minSdk, targetSdk: tokens.targetSdk },
    wizard: { contract: CONTRACT, boilerplate: boilerplate.id, template: template?.id ?? null, features: features.map((f) => f.id) },
  };
  files.put('axf.manifest.json', stableJson(axfManifest), { source: 'generator', protect: true });
  files.put('app/src/main/assets/axf/axf.manifest.json', stableJson(axfManifest), { source: 'generator', protect: true });
  files.put('axf.lock.json', stableJson({ framework: frameworkVersion, template: 'android-compose', generator: GENERATOR, files: {} }), { source: 'generator', protect: true });
  files.put('project.manifest.json', stableJson({
    $manifest: 'project-manifest@1',
    name: appId,
    displayName: appName,
    description: typeof project.description === 'string' ? project.description.slice(0, 500) : '',
    kind: 'app',
    status: 'active',
    version: tokens.versionName,
    platforms: ['android'],
    framework: { relation: 'built-on', version: frameworkVersion, template: 'android-compose', appManifest: 'axf.manifest.json' },
    repo: { host: 'github', owner: 'MossesX', name: appId, exists: false, visibility: 'private' },
    location: { repo: `MossesX/${appId}`, path: '.' },
    data: { shared: [] },
    owners: ['MossesX'],
    created: createdDay,
  }), { source: 'generator', protect: true });

  // The project as generated (requires pulled in, every config value filled), so the output can be reopened in the wizard.
  const { build: _build, updatedAt: _updatedAt, ...kept } = project;
  files.put(PROJECT_FILE, stableJson({ ...kept, name: appName, features: features.map((f) => ({ id: f.id, config: f.config })), ...(shell ? { shell } : {}) }), { source: 'generator', protect: true });

  // 8. The files that hold generated blocks.
  const modules = modulesToKotlin(moduleCtors, tokens.package);
  const host = isPlainObject(shellOut.host) ? shellOut.host : {};
  const shellCall = ['AppShell(', '    views = AppGraph.views,', '    viewTitles = AppGraph.titles,', '    viewIcons = AppGraph.icons,', ...asArray(host.appShellArgs).map((a) => `    ${String(a).trim().replace(/,$/, '')},`), ')'];
  if (host.wrapper !== undefined && !/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(String(host.wrapper))) fail('shell: host.wrapper is not a composable name');
  // From the inside out: the shell (in the shell renderer's frame), the gates (sign-in, family consent; the first
  // feature's outermost), the wrappers that must stay visible even in front of a gate (the monitoring banner), and
  // the overlays that cover everything (the alarm).
  const indent = (lines) => lines.map((l) => `    ${l}`);
  let navHostBody = host.wrapper ? [`${host.wrapper} {`, ...indent(shellCall), '}'] : shellCall;
  const activeGates = host.handlesGates === true ? [] : gates;
  for (const layer of [...activeGates].reverse().concat([...wraps].reverse())) {
    if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(layer.composable)) fail(`feature "${layer.feature}": "${layer.composable}" is not a composable name`);
    navHostBody = [`${inAppPackage(layer.composable)} {`, ...indent(navHostBody), '}'];
  }
  const hostImports = asArray(host.imports).map((i) => String(i).replace(/^import\s+/, '').trim());
  if (overlays.length) {
    for (const o of overlays) if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(o.composable)) fail(`feature "${o.feature}": "${o.composable}" is not a composable name`);
    navHostBody = ['Box(Modifier.fillMaxSize()) {', ...indent(navHostBody), ...overlays.map((o) => `    ${inAppPackage(o.composable)}()`), '}'];
    hostImports.push('androidx.compose.foundation.layout.Box', 'androidx.compose.foundation.layout.fillMaxSize', 'androidx.compose.ui.Modifier');
  }
  for (const i of hostImports) if (!/^[A-Za-z_]\w*(\.[A-Za-z_*]\w*)*( as [A-Za-z_]\w*)?$/.test(i)) fail(`shell: "${i}" is not an import`);

  // Calls made once at app start, a feature after the ones it names in `entry.after`.
  const startOrder = [];
  const pending = [...starts];
  while (pending.length) {
    const at = pending.findIndex((st) => st.after.every((a) => !pending.some((p) => p.feature === a)));
    startOrder.push(...pending.splice(at < 0 ? 0 : at, 1));
  }
  const startLines = startOrder.flatMap((st) => st.calls);
  const onCreate = startLines.length ? ['', 'override fun onCreate() {', '    super.onCreate()', ...(startLines.some((c) => c.endsWith('(context)')) ? ['    val context = this'] : []), ...startLines.map((c) => `    ${c}`), '}'] : [];
  const gen = {
    moduleImports: modules.imports.join('\n'),
    modules: modules.calls.map((c) => `${c},`).join('\n'),
    navHostImports: [...new Set(hostImports.map((i) => `import ${i}`))].sort().join('\n'),
    onCreate: onCreate.join('\n'),
    navHostBody: navHostBody.join('\n'),
    startScreen: kotlinString(startScreen),
    screens: screens.map((s) => `Screen(${kotlinString(s.id)}, ${kotlinString(s.label)}, ${kotlinString(s.icon)}),`).join('\n'),
    views: viewLines.join('\n'),
    graphImports: hosts.length ? ['import androidx.activity.compose.BackHandler', 'import androidx.compose.runtime.getValue', 'import androidx.compose.runtime.mutableStateOf', 'import androidx.compose.runtime.saveable.rememberSaveable', 'import androidx.compose.runtime.setValue'].join('\n') : '',
    screenHosts: hosts.length ? `\n${hosts.join('\n\n')}` : '',
    frameworkDependencies: gradle.frameworkLines().join('\n'),
    dependencies: gradle.dependencyLines().join('\n'),
    repositories: [...gradle.repositories].sort().map((u) => `maven(${kotlinString(u)})`).join('\n'),
    rootPlugins: [...gradle.plugins.values()].filter((p) => p.version).sort((a, b) => byString(a.id, b.id)).map((p) => `id(${kotlinString(p.id)}) version ${kotlinString(p.version)} apply false`).join('\n'),
    appPlugins: [...gradle.plugins.values()].sort((a, b) => byString(a.id, b.id)).map((p) => `id(${kotlinString(p.id)})`).join('\n'),
    featureList: features.length ? features.map((f) => `\`${f.id}\``).join(', ') : 'none',
  };
  for (const w of gradle.bumps) warnings.push(`Gradle: ${w}`);
  for (const rel of [...DEFERRED].sort()) {
    const where = `base: ${rel}`;
    const text = renderTokens(readFileSync(join(baseDir, rel), 'utf8').replace(/\r\n/g, '\n'), { values: tokens, features: featureScope, gen }, modeOf(rel.replace(/\.tmpl$/, '')), where);
    files.put(baseDest(rel), rel.endsWith('AndroidManifest.xml') ? manifest.render(text, where) : text, { source: 'generator', protect: true });
  }

  // 9. The file list with hashes (it does not list itself).
  const list = files.sorted().map((f) => ({ path: f.path, sha256: sha256(f.data), bytes: f.data.length, source: f.source }));
  const report = {
    contract: CONTRACT,
    generator: GENERATOR,
    project: { id: project.id ?? null, name: appName, packageName: tokens.package, appId, version: tokens.versionName, boilerplate: boilerplate.id, template: template?.id ?? null },
    features: features.map((f) => ({ id: f.id, auto: f.auto, ...(f.requiredBy ? { requiredBy: f.requiredBy } : {}), config: f.config })),
    screens: screens.map((s) => ({ id: s.id, label: s.label, icon: s.icon, nav: s.nav !== false, source: s.source, ...(s.composable ? { composable: s.composable } : { placeholder: true }) })),
    parameterizedScreens: parameterized.map((s) => ({ id: s.id, route: s.route, source: s.source })),
    moduleScreens: moduleScreens.map((s) => ({ id: s.id, label: s.label, source: s.source })),
    gates: activeGates.map((g) => ({ feature: g.feature, composable: inAppPackage(g.composable) })),
    wraps: wraps.map((g) => ({ feature: g.feature, composable: inAppPackage(g.composable) })),
    overlays: overlays.map((g) => ({ feature: g.feature, composable: inAppPackage(g.composable) })),
    startCalls: startLines,
    startScreen,
    modules: moduleCtors,
    manifest: manifest.report(),
    gradle: gradle.report(),
    assets: { count: assetFiles.size, defaults: Object.fromEntries(Object.entries(slotDefaults).filter(([k]) => !(k in frameworkDefaults) || frameworkDefaults[k] !== slotDefaults[k])) },
    shell: { rendered: Boolean(renderer), files: list.filter((f) => f.source === 'shell').length },
    overrides: files.overrides.filter((o) => o.from !== o.by),
    warnings,
  };
  const generated = { $axf: 'android-wizard-generated@1', contract: CONTRACT, generator: GENERATOR, project: report.project, features: features.map((f) => f.id), files: list };
  files.put(GENERATED_LIST, stableJson(generated), { source: 'generator', protect: true });

  return { files, list, report, warnings };
}

function addModuleBeforeApp(ctors, ctor) {
  if (ctors.includes(ctor)) return;
  ctors.splice(Math.max(0, ctors.length - 1), 0, ctor);
}

// ───────────────────────────────────────────────────────────────── write

/** Refuses any path component that is a symlink, so a planted link can never redirect a write outside the output folder. */
function assertNoSymlink(root, relParts) {
  let cur = root;
  for (const part of relParts) {
    cur = join(cur, part);
    let st;
    try { st = lstatSync(cur); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    if (st.isSymbolicLink()) fail(`Refusing to write through the symbolic link ${relative(root, cur)}`);
  }
}

function writeFiles(outDir, files, { force = false } = {}) {
  const root = resolve(outDir);
  if (existsSync(root)) {
    const st = lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) fail(`Output ${root} is not a folder`);
  }
  mkdirSync(root, { recursive: true });

  // A folder generated before is regenerated in place: files of the last run that are gone now are removed.
  // Anything else in a non-empty folder is someone's work, so it is refused unless `force` is set.
  const listFile = join(root, GENERATED_LIST);
  let previous = null;
  if (existsSync(listFile) && lstatSync(listFile).isFile()) {
    try { previous = JSON.parse(readFileSync(listFile, 'utf8')); } catch { previous = null; }
  }
  if (!previous && !force && readdirSync(root).length) fail(`Output folder ${root} is not empty and was not generated by the wizard`);
  const removed = [];
  for (const old of asArray(previous?.files)) {
    let rel;
    try { rel = safeRelativePath(old?.path, 'previous file list'); } catch { continue; }
    if (files.get(rel)) continue;
    const parts = rel.split('/');
    const target = join(root, ...parts);
    if (!insideDir(root, target)) continue;
    try {
      assertNoSymlink(root, parts.slice(0, -1));
      if (lstatSync(target).isFile()) { rmSync(target); removed.push(rel); }
      for (let i = parts.length - 1; i > 0; i -= 1) { try { rmdirSync(join(root, ...parts.slice(0, i))); } catch { break; } }
    } catch { /* already gone */ }
  }

  for (const file of files.sorted()) {
    const parts = safeRelativePath(file.path).split('/');
    const target = join(root, ...parts);
    if (!insideDir(root, target) || !resolve(target).startsWith(root + sep)) fail(`"${file.path}" would be written outside the output folder`);
    assertNoSymlink(root, parts);
    mkdirSync(dirname(target), { recursive: true });
    if (existsSync(target) && !lstatSync(target).isFile()) fail(`"${file.path}" exists and is not a file`);
    writeFileSync(target, file.data, { mode: file.mode });
    chmodSync(target, file.mode);
  }
  return { removed };
}

/**
 * Generates the project into `options.outDir`. Returns { ok, outDir, files: [{ path, sha256, bytes, source }], report, warnings }.
 * `dryRun: true` skips the write; `force: true` allows a non-empty folder the wizard did not generate.
 */
export async function generate(options) {
  if (!options?.outDir && !options?.dryRun) fail('outDir is missing');
  const planned = await plan(options);
  const generatedList = planned.files.get(GENERATED_LIST);
  const files = [...planned.list, { path: GENERATED_LIST, sha256: sha256(generatedList.data), bytes: generatedList.data.length, source: 'generator' }];
  const result = { ok: true, outDir: options.dryRun ? null : resolve(options.outDir), files, report: planned.report, warnings: planned.warnings, removed: [] };
  if (!options.dryRun) result.removed = writeFiles(options.outDir, planned.files, { force: options.force === true }).removed;
  return result;
}

// ───────────────────────────────────────────────────────────────── CLI

async function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) fail(`Unexpected argument ${a}`);
    const key = a.slice(2);
    if (['force', 'dry-run', 'json', 'no-shell', 'help'].includes(key)) args[key] = true;
    else { args[key] = argv[i + 1]; i += 1; }
  }
  if (args.help || !args.project || (!args.out && !args['dry-run'])) {
    process.stdout.write('Usage: node generate.mjs --project <project.json> --out <dir> [--framework <framework dir>] [--framework-path <path in gradle.properties>]\n                         [--plugin-dir <dir>] [--force] [--dry-run] [--no-shell] [--json]\n');
    return args.help ? 0 : 2;
  }
  const result = await generate({
    project: readJsonFile(resolve(args.project)), outDir: args.out, pluginDir: args['plugin-dir'], frameworkDir: args.framework,
    frameworkPath: args['framework-path'], force: args.force, dryRun: args['dry-run'], shell: args['no-shell'] ? false : undefined,
  });
  if (args.json) process.stdout.write(stableJson(result));
  else {
    const r = result.report;
    process.stdout.write(`${r.project.name} (${r.project.packageName}): ${result.files.length} files${result.outDir ? ` in ${result.outDir}` : ' (dry run)'}\n`);
    process.stdout.write(`  boilerplate ${r.project.boilerplate}, template ${r.project.template ?? 'default'}, features: ${r.features.map((f) => f.id).join(', ') || 'none'}\n`);
    process.stdout.write(`  ${r.screens.length} screens, ${r.manifest.permissions.length} permissions, ${r.gradle.dependencies.length} added dependencies\n`);
    for (const w of result.warnings) process.stdout.write(`  warning: ${w}\n`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.on('error', () => {}); // a closed pipe (`| head`) is not a failure
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    process.stderr.write(`${e instanceof GenerateError ? e.message : e.stack}\n`);
    process.exitCode = 1;
  });
}
