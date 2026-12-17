/**
 * framework-rules@1: the framework's own rules, one file (framework/schemas/framework-rules.json), read only through
 * this module. The CLI (framework/cli/framework-rules.mjs, `axf rules`), the CI check (framework/spec/check-framework-rules.mjs)
 * and the checks that take data from a rule (framework/spec/check-plugin-own-folder.mjs → `sharedFiles`) all read it here.
 *
 *   rule = { id, title, text, on, appliesTo: [scope…], checks: [ci-checks id…], why, early?: { <check id>: "<command>" },
 *            …extra data a check reads }
 *
 * Enforcing them (`axf rules check`, the PostToolUse hook in .claude/settings.json, CI's sweep): scopesFor(changed files)
 * → rulesFor → checksForFiles → run → failureMessage names the rule a failed check enforces.
 *
 * Pure: no writes. `loadRules()` reads the file; the other functions work on the loaded document.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FORMAT = 'framework-rules@1';
export const RULES_FILE = join(dirname(fileURLToPath(import.meta.url)), '../schemas/framework-rules.json');
export const ALL = 'all';
const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const SCOPE_RE = /^[a-z][a-z0-9-]{0,30}$/;
const FIELDS = ['id', 'title', 'text', 'on', 'appliesTo', 'checks', 'why'];

/** The rules document (throws when the file can't be read or isn't JSON). */
export function loadRules(file = RULES_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Problems with a rules document, each one plain sentence; [] = valid. `knownChecks` (a Set of ci-checks ids) is optional. */
export function validateRules(doc, knownChecks = null) {
  const out = [];
  if (!doc || typeof doc !== 'object') return ['the rules file is not an object'];
  if (doc.$axf !== FORMAT) out.push(`$axf must be "${FORMAT}"`);
  if (!Array.isArray(doc.rules) || !doc.rules.length) return [...out, 'rules must be a non-empty list'];
  const seen = new Set();
  doc.rules.forEach((r, i) => {
    const at = `rule ${i + 1}${r && r.id ? ` (${r.id})` : ''}`;
    if (!r || typeof r !== 'object') { out.push(`${at} is not an object`); return; }
    for (const f of FIELDS) if (!(f in r)) out.push(`${at}: missing ${f}`);
    if (typeof r.id !== 'string' || !ID_RE.test(r.id)) out.push(`${at}: id must be a short lowercase slug`);
    else if (seen.has(r.id)) out.push(`${at}: id is used twice`);
    else seen.add(r.id);
    for (const f of ['title', 'text', 'why']) if (typeof r[f] !== 'string' || !r[f].trim()) out.push(`${at}: ${f} must be text`);
    if (typeof r.on !== 'boolean') out.push(`${at}: on must be true or false`);
    if (!Array.isArray(r.appliesTo) || !r.appliesTo.length || r.appliesTo.some((s) => typeof s !== 'string' || !SCOPE_RE.test(s)))
      out.push(`${at}: appliesTo must be a list of scope slugs`);
    if (!Array.isArray(r.checks) || r.checks.some((c) => typeof c !== 'string' || !c)) out.push(`${at}: checks must be a list of ci-checks ids`);
    else {
      if (r.on && !r.checks.length) out.push(`${at}: a rule that is on names at least one check`);
      if (knownChecks) for (const c of r.checks) if (!knownChecks.has(c)) out.push(`${at}: check "${c}" is not in framework/cli/ci-checks.mjs`);
    }
    if ('early' in r) {
      if (!r.early || typeof r.early !== 'object' || Array.isArray(r.early)) out.push(`${at}: early must be { <check id>: "<command>" }`);
      else for (const [c, run] of Object.entries(r.early)) {
        if (!Array.isArray(r.checks) || !r.checks.includes(c)) out.push(`${at}: early names "${c}", which is not one of its checks`);
        if (typeof run !== 'string' || !run.trim()) out.push(`${at}: early "${c}" must be a command`);
      }
    }
  });
  return out;
}

const scopeList = (s) => (Array.isArray(s) ? s : typeof s === 'string' && s ? s.split(',') : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

/** The rules a build reads: only rules that are on, in order, for `all` or one of the build's scopes (none named = every rule that is on). */
export function rulesFor(doc, scopes = null) {
  const want = scopeList(scopes).filter((s) => s !== ALL);
  return doc.rules
    .map((r, i) => ({ ...r, n: i + 1 }))
    .filter((r) => r.on && (!want.length || r.appliesTo.includes(ALL) || r.appliesTo.some((s) => want.includes(s))));
}

/** A rule by id, its number (1 = first) or the words of its title. */
export function findRule(doc, ref) {
  const r = String(ref ?? '').trim();
  if (!r) return null;
  const byId = doc.rules.find((x) => x.id === r);
  if (byId) return byId;
  if (/^\d+$/.test(r)) return doc.rules[Number(r) - 1] || null;
  const words = r.toLowerCase().split(/\s+/);
  const hits = doc.rules.filter((x) => words.every((w) => x.title.toLowerCase().includes(w)));
  return hits.sort((a, b) => a.title.length - b.title.length)[0] || null;
}

// ------------------------------------------------------------------ which rules a change can break

const PLUGIN_RE = /^apps\/console-web\/plugins\/([^/_.][^/]*)\//;
const UI_EXT = /\.(tsx|jsx|css|scss|html|kt)$/;
/** Files that define the rules or how they are checked: a change to them can break any rule. */
const RULE_SOURCES = ['framework/schemas/framework-rules.json', 'framework/core/framework-rules.mjs', 'framework/cli/framework-rules.mjs', 'framework/cli/ci-checks.mjs'];

/**
 * The scopes a changed path belongs to ([] = no rule can be broken by it: docs, Claude files, notes). `sharedFiles` (the
 * plugin-folder rule's list) count as plugin: a plugin must never edit them by hand.
 */
export function scopesOf(path, doc = null) {
  const p = String(path || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || /^(_claude|changes|sessions|logs|docs)\//.test(p) || /\.(md|txt)$/.test(p)) return [];
  if (RULE_SOURCES.includes(p)) return [ALL];
  const out = new Set();
  const shared = doc ? doc.rules.flatMap((r) => (Array.isArray(r.sharedFiles) ? r.sharedFiles : [])) : [];
  if (PLUGIN_RE.test(p) || shared.includes(p)) out.add('plugin');
  if (UI_EXT.test(p) || /\/assets(-overrides)?\//.test(p) || /^framework\/(react|ui|assets|libs)\//.test(p)) out.add('ui');
  if (/^apps\/[^/]+\//.test(p) || /^framework\/(templates|boilerplates)\//.test(p) || p === 'framework/cli/build-engine.mjs') out.add('app');
  if (/\.py$/.test(p) || /(^|\/)server\//.test(p) || /^services\//.test(p)) out.add('server');
  if (/^services\/axf-data\//.test(p) || /^framework\/core\/data-/.test(p)) out.add('data');
  if (!out.size && /^(framework|apps|services|deploy)\//.test(p)) out.add(ALL);
  return [...out];
}

/** Every scope a list of changed paths touches (`all` = every rule that is on). */
export function scopesFor(files, doc = null) {
  const s = new Set();
  for (const f of files || []) for (const x of scopesOf(f, doc)) s.add(x);
  return s.has(ALL) ? [ALL] : [...s];
}

/** The console plugin folders a list of paths touches. */
export const pluginsOf = (files) => [...new Set((files || []).map((f) => String(f).match(PLUGIN_RE)?.[1]).filter(Boolean))].sort();

/**
 * What to run for a change: [{ rule, n, check, run }] — every check of every rule that is on and covers one of the
 * change's scopes, in rule order, each check once (with the first rule that names it).
 *   checks   the ci-checks registry ([{ id, run, always }]); a check it does not hold is listed with run: null.
 *   early    only what is cheap enough to run right after a file is written: the registry's `always` scanners, plus a
 *            rule's `early` command for a check (`{plugin}` = once per touched plugin folder; skipped when none).
 *   only     optional Set of check ids to keep (CI's pick for the same change), so a build runs what CI runs.
 */
export function checksForFiles(doc, files, { checks = [], early = false, only = null } = {}) {
  const scopes = scopesFor(files, doc);
  if (!scopes.length) return [];
  const by = new Map(checks.map((c) => [c.id, c]));
  const plugins = pluginsOf(files);
  const out = []; const seen = new Set();
  for (const r of rulesFor(doc, scopes[0] === ALL ? null : scopes)) {
    for (const id of r.checks) {
      if (seen.has(id) || (only && !only.has(id))) continue;
      const c = by.get(id);
      const narrow = early && r.early && r.early[id];
      if (narrow) {
        const runs = narrow.includes('{plugin}') ? plugins.map((p) => narrow.replaceAll('{plugin}', p)) : [narrow];
        runs.forEach((run, i) => out.push({ rule: r.id, n: r.n, title: r.title, text: r.text, check: runs.length > 1 ? `${id}:${plugins[i]}` : id, what: c?.what || '', run }));
        seen.add(id);
        continue;
      }
      if (early && !(c && c.always)) continue;
      seen.add(id);
      out.push({ rule: r.id, n: r.n, title: r.title, text: r.text, check: id, what: c?.what || '', run: c ? c.run : null });
    }
  }
  return out;
}

/** The rules that are on and name a check (CI says which rule a failed check enforces). */
export function rulesOfCheck(doc, checkId) {
  const id = String(checkId).split(':')[0];
  return rulesFor(doc).filter((r) => r.checks.includes(id));
}

/** One failed check, in plain words: which rule it breaks, what the rule asks, how to run it again. */
export function failureMessage(item, detail = '') {
  const lines = [`✗ Breaks rule ${item.n}, "${item.title}" (${item.rule}): the check ${item.check} failed${item.what ? ` (${item.what})` : ''}.`,
    `  The rule: ${item.text}`];
  if (detail) lines.push(`  What it found: ${detail}`);
  lines.push(`  Run it again: ${item.run ? String(item.run).split('\n')[0] + (String(item.run).includes('\n') ? ' …' : '') : `node framework/cli/framework-rules.mjs run ${item.rule}`}`);
  return lines.join('\n');
}

/** The rules as numbered text, as a build's brief carries them. */
export function brief(rules) {
  if (!rules.length) return '';
  return ['Framework rules (framework/schemas/framework-rules.json; only rules that are on):',
    ...rules.map((r, i) => `${i + 1}. ${r.title}: ${r.text}`)].join('\n');
}
