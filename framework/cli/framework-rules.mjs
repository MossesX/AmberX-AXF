#!/usr/bin/env node
/**
 * The framework's own rules (framework-rules@1): framework/schemas/framework-rules.json, read through
 * framework/core/framework-rules.mjs. Also `axf rules …`.
 *
 *   node framework/cli/framework-rules.mjs [list]              every rule: number, on/off, scopes, title
 *   node framework/cli/framework-rules.mjs show <ref>          one rule in full (ref = id, number or title words)
 *   node framework/cli/framework-rules.mjs brief [--scope ui,app]   the rules that are on, as a build's brief reads them
 *   node framework/cli/framework-rules.mjs checks <ref>        the CI checks that enforce a rule (framework/cli/ci-checks.mjs)
 *   node framework/cli/framework-rules.mjs run <ref|--all>     run those checks (exit 1 when one fails)
 *   node framework/cli/framework-rules.mjs validate            the file is valid and every check it names exists
 *   node framework/cli/framework-rules.mjs check [<file>…] [--base <ref>] [--early] [--list]
 *                                                              enforce the rules on a change: its files (default: this
 *                                                              checkout against origin/main, committed or not) → the
 *                                                              rules that are on for their scopes → the checks CI runs for
 *                                                              them; a failure names the rule in plain words (exit 1).
 *                                                              --early: only the cheap checks (the hook's pick); --list: print, don't run
 *   node framework/cli/framework-rules.mjs check --hook        Claude Code PostToolUse hook (.claude/settings.json): the
 *                                                              file a build just wrote, early checks, exit 2 + the message
 *                                                              on a broken rule so the build sees it at once.
 *                                                              AXF_RULES_HOOK=off turns the hook off.
 *   add --json for JSON on stdout
 */
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brief, checksForFiles, failureMessage, findRule, loadRules, rulesFor, validateRules } from '../core/framework-rules.mjs';
import { CHECKS } from './ci-checks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const BY_ID = new Map(CHECKS.map((c) => [c.id, c]));

const argv = process.argv.slice(2);
const json = argv.includes('--json');
const all = argv.includes('--all');
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const VALUED = ['--scope', '--base'];
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.includes(argv[i - 1])));
const [cmd = 'list', ref] = pos;

const out = (data, text) => console.log(json ? JSON.stringify(data, null, 2) : text);
const fail = (msg) => { if (json) console.log(JSON.stringify({ ok: false, error: msg })); else console.error(`framework-rules: ${msg}`); process.exit(1); };

const doc = loadRules();
const need = () => {
  if (!ref) fail(`say which rule: ${cmd} <id | number | title words>`);
  return findRule(doc, ref) || fail(`no rule "${ref}" (node framework/cli/framework-rules.mjs list)`);
};
const checksOf = (r) => r.checks.map((id) => ({ id, what: BY_ID.get(id)?.what || '', run: BY_ID.get(id)?.run || null }));

switch (cmd) {
  case 'list': {
    const rows = doc.rules.map((r, i) => ({ n: i + 1, id: r.id, on: r.on, appliesTo: r.appliesTo, title: r.title, checks: r.checks }));
    out({ ok: true, rules: rows }, rows.map((r) => `${String(r.n).padStart(2)}. [${r.on ? 'on ' : 'off'}] ${r.title}  (${r.appliesTo.join(', ')}; ${r.id})`).join('\n'));
    break;
  }
  case 'show': {
    const r = need();
    out({ ok: true, rule: { ...r, n: doc.rules.indexOf(r) + 1 } },
      [`${doc.rules.indexOf(r) + 1}. ${r.title} (${r.id}) — ${r.on ? 'on' : 'off'}, applies to ${r.appliesTo.join(', ')}`,
        r.text, `Why: ${r.why}`, `Checks: ${r.checks.join(', ')}`].join('\n'));
    break;
  }
  case 'brief': {
    const rules = rulesFor(doc, opt('--scope'));
    out({ ok: true, rules: rules.map(({ id, n, title, text, appliesTo }) => ({ id, n, title, text, appliesTo })), brief: brief(rules) }, brief(rules));
    break;
  }
  case 'checks': {
    const r = need();
    const cs = checksOf(r);
    out({ ok: true, rule: r.id, checks: cs }, cs.map((c) => `${c.id}: ${c.what || '(no description)'}${c.run ? '' : '  [NOT IN ci-checks.mjs]'}`).join('\n'));
    break;
  }
  case 'run': {
    const rules = all ? rulesFor(doc) : [need()];
    const results = [];
    for (const r of rules) {
      for (const c of checksOf(r)) {
        if (!c.run) { results.push({ rule: r.id, check: c.id, ok: false, detail: 'not in framework/cli/ci-checks.mjs' }); continue; }
        if (!json) console.log(`▸ ${r.id} · ${c.id}`);
        const p = spawnSync('bash', ['-eo', 'pipefail', '-c', c.run], { cwd: ROOT, stdio: json ? 'pipe' : 'inherit', encoding: 'utf8' });
        results.push({ rule: r.id, check: c.id, ok: p.status === 0 });
      }
    }
    const bad = results.filter((x) => !x.ok);
    out({ ok: !bad.length, results }, bad.length ? `framework-rules: ${bad.length} check(s) failed: ${bad.map((b) => `${b.rule} · ${b.check}`).join(', ')}` : `framework-rules: ${results.length} check(s) passed`);
    if (bad.length) process.exitCode = 1;
    break;
  }
  case 'validate': {
    const problems = validateRules(doc, new Set(BY_ID.keys()));
    out({ ok: !problems.length, problems }, problems.length ? problems.map((p) => `✗ ${p}`).join('\n') : `framework-rules: ${doc.rules.length} rules valid, every check exists`);
    if (problems.length) process.exitCode = 1;
    break;
  }
  case 'check': {
    await check();
    break;
  }
  default:
    fail(`unknown command "${cmd}" (list | show | brief | checks | run | validate | check)`);
}

/** The changed files: the hook's one file, the named files, or this checkout against --base (origin/main) plus uncommitted. */
async function changeFiles(hook) {
  if (hook) {
    let ev = {};
    try { ev = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return []; }
    const f = ev.tool_input?.file_path || ev.tool_input?.notebook_path || '';
    if (!f) return [];
    const rel = relative(ROOT, isAbsolute(f) ? f : join(ev.cwd || ROOT, f)).replace(/\\/g, '/');
    return rel && !rel.startsWith('..') ? [rel] : [];
  }
  const named = pos.slice(1);
  if (named.length) return named.map((f) => relative(ROOT, join(process.cwd(), f)).replace(/\\/g, '/') || '.');
  const { diffFiles } = await import('./ci-scope.mjs');
  const d = diffFiles(opt('--base') || 'origin/main', 'HEAD', { root: ROOT });
  const git = (a) => (spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' }).stdout || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const wt = [...git(['diff', '--name-only', '--no-renames', 'HEAD']), ...git(['ls-files', '--others', '--exclude-standard'])];
  return d.files ? [...new Set([...d.files, ...wt])] : ['framework/schemas/framework-rules.json'];   // no diff = every rule
}

/** Run one command; resolves { code, out } (output kept to show the failure). */
function runOne(run) {
  return new Promise((res) => {
  const p = spawn('bash', ['-eo', 'pipefail', '-c', run], { cwd: ROOT, env: process.env });
  let o = '';
  p.stdout.on('data', (b) => { o += b; }); p.stderr.on('data', (b) => { o += b; });
  p.on('close', (code) => res({ code: code ?? 1, out: o }));
  p.on('error', (e) => res({ code: 1, out: String(e) }));
  });
}

/** The last meaningful lines of a failed check, for the plain-words message. */
function tail(text) {
  return text.split('\n').map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').trim()).filter((l) => l && !/^(at |node:internal|Node\.js v|\^|triggerUncaught)/.test(l)).slice(-6).join(' | ').slice(0, 900);
}

async function check() {
  const hook = argv.includes('--hook');
  if (hook && /^(off|0|false|no)$/i.test(process.env.AXF_RULES_HOOK || '')) return;
  const files = await changeFiles(hook);
  const early = hook || argv.includes('--early');
  let only = null;
  if (!early) {   // the same pick CI makes for this change, so a build runs exactly what CI runs
    const { testScope, pluginGraph } = await import('./ci-scope.mjs');
    const sc = testScope(files, { checks: CHECKS, graph: pluginGraph() });
    only = sc.all ? null : new Set(Object.values(sc.checks).flat());
  }
  const items = checksForFiles(doc, files, { checks: CHECKS, early, only });
  if (argv.includes('--list')) {
    out({ ok: true, files, checks: items }, items.length ? items.map((i) => `${i.check}\trule ${i.n} ${i.rule}\t${(i.run || '').split('\n')[0]}`).join('\n') : 'framework-rules: no rule check covers these files');
    return;
  }
  if (!items.length) { if (!hook) out({ ok: true, files, results: [] }, `framework-rules: ${files.length} file(s), no rule that is on covers them`); return; }
  // Early checks are cheap repo-wide scanners: run them side by side. The full set runs one at a time (some build things).
  const results = [];
  if (early) results.push(...await Promise.all(items.map(async (i) => ({ ...i, ...(i.run ? await runOne(i.run) : { code: 1, out: 'not in framework/cli/ci-checks.mjs' }) }))));
  else for (const i of items) { if (!json) console.error(`▸ rule ${i.n} · ${i.check}`); results.push({ ...i, ...(i.run ? await runOne(i.run) : { code: 1, out: 'not in framework/cli/ci-checks.mjs' }) }); }
  const bad = results.filter((r) => r.code !== 0);
  const msg = bad.map((b) => failureMessage(b, tail(b.out))).join('\n');
  if (hook) {
    if (bad.length) { process.stderr.write(`Framework rules broken by ${files[0]} (framework/schemas/framework-rules.json):\n${msg}\n`); process.exitCode = 2; }
    return;
  }
  out({ ok: !bad.length, files, results: results.map(({ out: o, ...r }) => ({ ...r, ok: r.code === 0, ...(r.code ? { detail: tail(o) } : {}) })) },
    bad.length ? `${msg}\nframework-rules: ${bad.length} of ${results.length} rule check(s) failed` : `framework-rules: ${results.length} rule check(s) passed for ${files.length} changed file(s)`);
  if (bad.length) process.exitCode = 1;
}
