#!/usr/bin/env node
/**
 * Console-control coverage (console-control@1, framework/spec/CONSOLE-CONTROL.md → "Coverage"): every screen and every
 * UI element is voice-controllable. Everything Brett can see in the console must have an address, and the address must
 * have a name a voice can say, so REST, MCP, the CLI and voice all reach it. Counts what has none and fails when any
 * count rises above the ratchet baseline (framework/spec/console-control-baseline.json), which only ever goes down.
 *
 * From the inventory (apps/console-web/src/control/inventory.json):
 *   views        a view without an address
 *   nav          a nav entry that names no view address
 *   tabGroups    a TabGroup whose id is not static (no address known before it renders)
 *   settings     a setting without an address
 *   plugins      an installed plugin (plugins/<folder>/plugin.json) missing from the inventory
 *   unspoken     an addressed view, tab, settings tab, setting, button, function or plugin with no label to say
 *
 * From the source the console draws (its own code, its plugins' web parts, the framework React layer and libraries):
 *   toolbars     a role="toolbar" element without an aria-label (its buttons are addressed by label)
 *   dataGrids    a <DataGrid> without an id (its rows get no grid:<id>/row:<id> address)
 *   rawButtons   a hand-drawn <button> / role="button" with no address (framework Buttons register themselves)
 *   rawTabs      a hand-drawn role="tab" with no address (the framework TabGroup registers its own)
 *   dialogs      a hand-drawn role="dialog" / role="alertdialog" / <dialog> with no address
 *   rawRows      a hand-drawn data row (<tr key>, role="row" with a key, a clickable <li>) with no address
 *   fields       a field outside the settings registry (Switch, Checkbox, TextField, SelectField, <input>, <select>,
 *                <textarea>) with no address
 *   exemptions   a data-axf-control-exempt without a written reason (always 0: a missing or empty reason is an error)
 *
 * An element has an address when its tag carries one of ADDRESS_ATTRS, or its `ref` hands it to useControlTarget, or
 * (framework code only) its file registers its rows / tabs in bulk with useControlTargets.
 *
 * Exemption: `data-axf-control-exempt="<why this can never be a target>"` on the element. The reason is a plain string
 * of at least three words; anything else (no value, an expression, one word) counts under `exemptions` and the element
 * still counts as a gap. Reasoned exemptions are listed by --gaps and --json so they stay visible.
 *
 *   node framework/cli/check-console-control.mjs            check (CI)
 *   node framework/cli/check-console-control.mjs --update   lower the baseline to today's counts (never raises it)
 *   --json                                                    counts, baseline, errors, per-owner counts, exempted
 *   --gaps                                                    today's gaps per owner as a markdown table
 *   --where <kind> [--owner <owner>]                          file:line of every gap of one kind
 * The inventory must be current too (apps/console-web/scripts/control-inventory.mjs --check).
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const APP = join(ROOT, 'apps/console-web');
const INVENTORY = join(APP, 'src/control/inventory.json');
const BASELINE = join(ROOT, 'framework/spec/console-control-baseline.json');
/** Code the console draws: its own source, its plugins' web parts and the framework's React layer and libraries. */
const CODE_DIRS = [join(APP, 'src'), join(APP, 'plugins'), join(ROOT, 'framework/react'), join(ROOT, 'framework/libs')];
const SKIP = new Set(['node_modules', 'dist', 'axf', 'server', '__tests__']);

/** Every count, in report order. The ratchet covers all of them. */
export const KINDS = ['views', 'nav', 'tabGroups', 'settings', 'plugins', 'unspoken', 'toolbars', 'dataGrids', 'rawButtons', 'rawTabs', 'dialogs', 'rawRows', 'fields', 'exemptions'];
/** The counts read from source files (each gap is `file:line` and belongs to an owner). */
export const SOURCE_KINDS = ['toolbars', 'dataGrids', 'rawButtons', 'rawTabs', 'dialogs', 'rawRows', 'fields', 'exemptions'];

/**
 * Attributes that give an element an address: `data-axf-target` (the registry's scanner), `data-axf-action` (a
 * registered action's button), `data-axf-toolbar-button` (a page toolbar button), `data-axf-settings-nav` /
 * `data-axf-settings-tab` (a settings tab) and `data-fx-dialog-surface` (the framework dialog host, opened by its
 * function).
 */
export const ADDRESS_ATTRS = ['data-axf-target', 'data-axf-action', 'data-axf-toolbar-button', 'data-axf-settings-nav', 'data-axf-settings-tab', 'data-fx-dialog-surface'];
export const EXEMPT_ATTR = 'data-axf-control-exempt';
const ADDRESS_RE = new RegExp(`(?:${ADDRESS_ATTRS.join('|')})(?![\\w-])`);
const EXEMPT_RE = new RegExp(`${EXEMPT_ATTR}(?![\\w-])(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{\\s*(?:"([^"]*)"|'([^']*)'|\`([^\`$]*)\`)\\s*\\}))?`);

const FIELD_TAGS = ['input', 'select', 'textarea', 'Switch', 'Checkbox', 'TextField', 'SelectField'];
const HOST_TAGS = ['div', 'span', 'section', 'aside', 'article', 'nav', 'header', 'footer', 'ul', 'ol', 'li', 'a', 'tr', 'td', 'button', 'dialog', 'label', 'p'];

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (/\.tsx$/.test(n) && !/\.(test|spec)\.tsx$/.test(n)) yield p;
  }
}

/** Every JSX opening tag of `name` in a source (multi-line tags included): [{ text, line }]. */
export function openingTags(src, name) {
  const out = [];
  const re = new RegExp(`<${name}(?=[\\s>/])`, 'g');
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + name.length + 1, depth = 0, quote = '';
    for (; i < src.length; i++) {
      const c = src[i];
      if (quote) { if (c === quote && src[i - 1] !== '\\') quote = ''; continue; }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    out.push({ text: src.slice(m.index, i + 1), line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}

/**
 * The exemption a tag claims: null (none), `{ ok: true, reason }` (a plain string of three words or more) or
 * `{ ok: false, reason }` (no value, an expression, or too short to be a reason).
 */
export function exemption(tagText) {
  const m = EXEMPT_RE.exec(tagText);
  if (!m) return null;
  const reason = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
  return { ok: reason.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length >= 3, reason };
}

/** The names a file binds to a useControlTarget ref setter (`const setTarget = useControlTarget(…)`). */
export function targetSetters(src) {
  return [...src.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*useControlTarget\s*\(/g)].map((m) => m[1]);
}

/** Whether a tag has an address: an address attribute, or a `ref` that hands the element to useControlTarget. */
export function hasAddress(tagText, setters = []) {
  if (ADDRESS_RE.test(tagText)) return true;
  const ref = /\sref=\{/.exec(tagText);
  if (!ref || !setters.length) return false;
  const rest = tagText.slice(ref.index);
  return setters.some((s) => new RegExp(`(?<![\\w$.])${s.replace(/\$/g, '\\$')}(?![\\w$])`).test(rest));
}

const roleOf = (t) => /\srole=(?:"([^"]+)"|'([^']+)'|\{\s*["']([^"']+)["']\s*\})/.exec(t)?.slice(1).find(Boolean) ?? '';
const hasAttr = (t, name) => new RegExp(`\\s${name}(?=[\\s=>/])`).test(t);
const inputType = (t) => /\stype=(?:"([^"]+)"|'([^']+)')/.exec(t)?.slice(1).find(Boolean) ?? '';

/**
 * The gaps in one source file: [{ kind, line, exempt? }]. `exempt` is the written reason of a reasoned exemption (the
 * gap is then not counted). `framework` marks framework code, whose controls may register their rows and tabs in bulk.
 */
export function fileGaps(src, { framework = false } = {}) {
  const setters = targetSetters(src);
  const bulk = framework && /useControlTargets\s*\(/.test(src);
  const out = [];
  const seen = new Set();
  const gap = (kind, t) => {
    const key = `${kind}:${t.line}:${t.text.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    const ex = exemption(t.text);
    if (ex && !ex.ok) out.push({ kind: 'exemptions', line: t.line });
    out.push(ex?.ok ? { kind, line: t.line, exempt: ex.reason } : { kind, line: t.line });
  };
  /** An exemption on an element that is not a gap still needs its reason. */
  const reasonOnly = (t) => {
    const ex = exemption(t.text);
    const key = `exemptions:${t.line}:${t.text.length}`;
    if (ex && !ex.ok && !seen.has(key)) { seen.add(key); out.push({ kind: 'exemptions', line: t.line }); }
  };

  for (const t of openingTags(src, 'DataGrid')) if (!/\sid=/.test(t.text)) gap('dataGrids', t); else reasonOnly(t);
  for (const tag of FIELD_TAGS) {
    for (const t of openingTags(src, tag)) {
      const type = inputType(t.text);
      if (tag === 'input' && type === 'hidden') continue;
      if (hasAddress(t.text, setters)) reasonOnly(t); else gap('fields', t);
    }
  }
  for (const tag of HOST_TAGS) {
    for (const t of openingTags(src, tag)) {
      const role = roleOf(t.text);
      const addressed = hasAddress(t.text, setters);
      let kind = null;
      if (role === 'toolbar') { if (!/aria-label/.test(t.text)) gap('toolbars', t); else reasonOnly(t); continue; }
      if (role === 'dialog' || role === 'alertdialog' || (tag === 'dialog' && !role)) kind = 'dialogs';
      else if (role === 'tab') kind = bulk ? null : 'rawTabs';
      else if (role === 'row' || (tag === 'tr' && !role)) kind = hasAttr(t.text, 'key') && !bulk ? 'rawRows' : null;
      else if (tag === 'li' && !role && hasAttr(t.text, 'onClick')) kind = 'rawRows';
      else if (role === 'button' || (tag === 'button' && (!role || role === 'menuitem' || role === 'switch' || role === 'option'))) kind = 'rawButtons';
      if (kind && !addressed) gap(kind, t); else reasonOnly(t);
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

/**
 * Who owns a source file, by where it lives: a console plugin (`plugin:<folder>`), a framework library (`lib:<name>`),
 * the framework React layer (`framework`) or the console shell (`console`). The folder is read from the path, never named.
 */
export function ownerOf(rel) {
  const parts = rel.split(sep).join('/').split('/');
  if (parts[0] === 'apps' && parts[2] === 'plugins' && parts[3]) return `plugin:${parts[3]}`;
  if (parts[0] === 'framework' && parts[1] === 'libs' && parts[2]) return `lib:${parts[2]}`;
  if (parts[0] === 'framework') return 'framework';
  return 'console';
}

const sayable = (label) => typeof label === 'string' && /[\p{L}\p{N}]/u.test(label);

/** The counts of things without an address, where each one is, who owns it, and the reasoned exemptions. */
export function coverage() {
  const inv = JSON.parse(readFileSync(INVENTORY, 'utf8'));
  const where = Object.fromEntries(KINDS.map((k) => [k, []]));
  const owners = {};
  const exempted = [];
  for (const v of inv.views ?? []) if (!v.address) where.views.push(v.id);
  for (const n of inv.nav ?? []) if (!n.address) where.nav.push(`${n.section} › ${n.label}`);
  for (const g of inv.tabGroups ?? []) if (!g.address) where.tabGroups.push(`${g.file}:${g.line}`);
  for (const s of inv.settings ?? []) if (!s.address) where.settings.push(s.key ?? s.label);
  const named = [...(inv.views ?? []), ...(inv.tabGroups ?? []).flatMap((g) => g.tabs ?? []), ...(inv.settingsTabs ?? []), ...(inv.settings ?? []), ...(inv.buttons ?? []), ...(inv.functions ?? []), ...(inv.plugins ?? [])];
  for (const t of named) if (t.address && !sayable(t.label)) where.unspoken.push(t.address);
  const known = new Set((inv.plugins ?? []).map((p) => p.folder));
  const pdir = join(APP, 'plugins');
  for (const f of existsSync(pdir) ? readdirSync(pdir) : []) if (!f.startsWith('_') && existsSync(join(pdir, f, 'plugin.json')) && !known.has(f)) where.plugins.push(f); // _template is the scaffold
  for (const dir of CODE_DIRS) {
    for (const file of walk(dir)) {
      const rel = relative(ROOT, file).split(sep).join('/');
      const owner = ownerOf(rel);
      for (const g of fileGaps(readFileSync(file, 'utf8'), { framework: rel.startsWith('framework/') })) {
        const at = `${rel}:${g.line}`;
        if (g.exempt) { exempted.push({ kind: g.kind, at, owner, reason: g.exempt }); continue; }
        where[g.kind].push(at);
        (owners[owner] ??= {})[g.kind] = (owners[owner][g.kind] ?? 0) + 1;
      }
    }
  }
  const counts = Object.fromEntries(KINDS.map((k) => [k, where[k].length]));
  return { counts, where, owners, exempted };
}

/** Errors for counts above the baseline (a missing key = 0 allowed). */
export function ratchetErrors(counts, baseline) {
  return Object.entries(counts).filter(([k, n]) => n > (baseline[k] ?? 0)).map(([k, n]) => `${k}: ${n} without an address (baseline ${baseline[k] ?? 0})`);
}

/** The next baseline: a count already in it can only go down; a count new to it starts at today's number. */
export function nextBaseline(counts, baseline) {
  return Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, baseline[k] === undefined ? n : Math.min(n, baseline[k])]));
}

/** Today's source gaps per owner as a markdown table (the "Gaps today" table in the console-control memory doc). */
export function gapsTable(owners) {
  const kinds = SOURCE_KINDS.filter((k) => Object.values(owners).some((o) => o[k]));
  const total = (o) => kinds.reduce((n, k) => n + (o[k] ?? 0), 0);
  const rank = (name) => (name.startsWith('plugin:') ? 2 : name.startsWith('lib:') ? 1 : 0);
  const rows = Object.entries(owners).filter(([, o]) => total(o)).sort((a, b) => rank(a[0]) - rank(b[0]) || total(b[1]) - total(a[1]) || a[0].localeCompare(b[0]));
  const lines = [`| Owner | ${kinds.join(' | ')} | total |`, `|---|${kinds.map(() => '---:').join('|')}|---:|`];
  for (const [name, o] of rows) {
    const mark = name.startsWith('plugin:') ? ` <!-- axf-plugin:${name.slice(7)} -->` : '';
    lines.push(`| \`${name}\` | ${kinds.map((k) => o[k] ?? 0).join(' | ')} | ${total(o)} |${mark}`);
  }
  lines.push(`| **all** | ${kinds.map((k) => rows.reduce((n, [, o]) => n + (o[k] ?? 0), 0)).join(' | ')} | ${rows.reduce((n, [, o]) => n + total(o), 0)} |`);
  return lines.join('\n');
}

function main(argv) {
  const json = argv.includes('--json');
  const update = argv.includes('--update');
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  try { execFileSync('node', [join(APP, 'scripts/control-inventory.mjs'), '--check'], { stdio: 'pipe' }); } catch (e) {
    console.error(`✗ the console-control inventory is stale: run node apps/console-web/scripts/control-inventory.mjs\n${String(e.stdout ?? '')}${String(e.stderr ?? '')}`.trim());
    return 1;
  }
  const { counts, where, owners, exempted } = coverage();
  if (argv.includes('--gaps')) {
    console.log(gapsTable(owners));
    if (exempted.length) console.log(`\nExempt, with a reason:\n${exempted.map((e) => `- \`${e.at}\` (${e.kind}): ${e.reason}`).join('\n')}`);
    return 0;
  }
  if (argv.includes('--where')) {
    const kind = arg('--where'), owner = arg('--owner');
    if (!KINDS.includes(kind)) { console.error(`--where takes one of: ${KINDS.join(', ')}`); return 1; }
    for (const w of where[kind]) if (!owner || !SOURCE_KINDS.includes(kind) || ownerOf(w) === owner) console.log(w);
    return 0;
  }
  const base = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : { counts: {} };
  if (update) {
    const next = nextBaseline(counts, base.counts ?? {});
    writeFileSync(BASELINE, JSON.stringify({ $axf: 'console-control-baseline@1', note: 'Things the console shows without a console-control address a voice can reach. Only goes down: node framework/cli/check-console-control.mjs --update', counts: next }, null, 2) + '\n');
    console.log(`baseline: ${JSON.stringify(next)}`);
  }
  const after = update ? JSON.parse(readFileSync(BASELINE, 'utf8')) : base;
  const errors = ratchetErrors(counts, after.counts ?? {});
  if (json) console.log(JSON.stringify({ counts, baseline: after.counts, errors, owners, exempted }, null, 2));
  if (errors.length) {
    console.error('✗ console-control coverage went up (something new has no address a voice can reach):');
    for (const e of errors) {
      console.error(`  ${e}`);
      const k = e.split(':')[0];
      for (const w of where[k].slice(0, 12)) console.error(`    ${w}`);
      if (where[k].length > 12) console.error(`    … ${where[k].length - 12} more: --where ${k}`);
    }
    console.error(`  give it an address (data-axf-target, a TabGroup / DataGrid id, a framework Button, useControlTarget), or ${EXEMPT_ATTR}="<reason>" when it can never be a target: see framework/spec/CONSOLE-CONTROL.md → Coverage`);
    return 1;
  }
  const lower = Object.entries(counts).filter(([k, n]) => n < (after.counts?.[k] ?? 0));
  if (!json) console.log(`✓ console-control coverage: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ')}${exempted.length ? `; ${exempted.length} exempt with a reason` : ''}${lower.length ? ` (lower than the baseline: run --update to lock in ${lower.map(([k]) => k).join(', ')})` : ''}`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
