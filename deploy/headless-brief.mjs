#!/usr/bin/env node
/**
 * headless-brief — one headless rule, one brief (headless-brief@1). A headless build session loads no CLAUDE.md, no
 * rules files, no memory and no settings-injected context, so everything it stands on is written into one brief, here:
 *
 *   1. the build's own info from the builds store: id, title, step, branch, worktree, model
 *   2. the origin, `## Brett said (verbatim)` (and every `## Addendum N`), unedited
 *   3. the step: its text, its files, its checks
 *   4. the Claude settings in force (Claude settings → Headless sessions, `headless.*`)
 *   5. the rules: shared + project (the rules brief and the rule bullets tagged for what the job names) and the build
 *      rules that apply to this step (build-rules@1, the session's share only)
 *   6. where its GitHub key is: the name of the environment variable or the command that prints it, never the value
 *
 *   node deploy/headless-brief.mjs <build> [--step sN] [--out <file>] [--json]
 *
 * Without --step: AXF_BUILD_STEP, else the build's first open step. The brief goes to stdout (or --out, mode 0600);
 * a brief over the budget (headless.briefBudgetChars) is still written, with a warning on stderr. Any value of a
 * GitHub token variable found in the text is replaced with `[redacted]` before it is written.
 * Exit codes: 0 ok · 1 failed · 2 usage, or no such build / step.
 *
 * `composeBrief` is pure (the test drives it with fixtures); `gather` reads the stores; `briefFor` is both.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addendumBlock, saidBlock } from '../framework/core/build-origin.mjs';
import { RULES_HEADING, briefBudget, policyOf } from '../framework/core/headless-context.mjs';

export const FRAME = 'headless-brief@1';
/** Environment variables a GitHub token may ride in, in the order tools read them. Names only: values are never printed. */
export const GITHUB_ENV = Object.freeze(['GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_TOKEN_PAT']);
export const GITHUB_BROKER = 'node framework/cli/github-token.mjs token';
export const REDACTED = '[redacted]';

const str = (v, max = 4000) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const list = (v) => (Array.isArray(v) ? v.map((x) => str(x, 300).trim()).filter(Boolean) : []);
const isOpen = (s) => !!s && s.done !== true && s.skip !== true && !['completed', 'complete', 'done', 'skipped'].includes(str(s.status, 40));

/** The step a brief is for: the one named (id or uid), else the first open one, else null. Throws (code 2) on a wrong name. */
export function pickStep(build, stepId = '') {
  const steps = Array.isArray(build?.steps) ? build.steps : [];
  if (stepId) {
    const s = steps.find((x) => x.id === stepId || x.uid === stepId);
    if (!s) throw Object.assign(new Error(`${str(build?.id, 120)} has no step ${stepId}`), { code: 2 });
    return s;
  }
  return steps.find(isOpen) ?? null;
}

/** The branch the session commits on: the step's own, else the build's, else claude/<id>. */
export const branchOf = (build, step) => str(step?.branch, 200) || str(build?.branch, 200) || `claude/${str(build?.id, 80)}`;

/**
 * Where the session's GitHub key is, in one line. Only the NAME of a variable is ever written: the first of GITHUB_ENV
 * that is set, else the broker command. git itself needs neither (the host's credential helper answers it).
 */
export function githubKeyLine(env = process.env) {
  const name = GITHUB_ENV.find((k) => str(env?.[k], 8000).trim());
  const where = name
    ? `it is in the environment variable \`${name}\` (read it from there, e.g. \`GH_TOKEN="$${name}" gh …\`)`
    : `no token variable is set: \`${GITHUB_BROKER}\` prints one (e.g. \`GH_TOKEN="$(${GITHUB_BROKER})" gh …\`)`;
  return `GitHub key: ${where}. \`git push\` needs nothing: the credential helper has it. Never print the key, and never put it in a file, a commit, a log or chat.`;
}

/** `text` with every GitHub token value in `env` replaced: the brief names where the key is, it never carries it. */
export function redact(text, env = process.env) {
  let t = String(text ?? '');
  for (const k of GITHUB_ENV) { const v = str(env?.[k], 8000).trim(); if (v.length >= 8) t = t.split(v).join(REDACTED); }
  return t;
}

/** The Claude settings in force, as brief lines (`policy` = headless-context policyOf()). */
export function settingsLines(policy = policyOf(), { model = '' } = {}) {
  const p = policy ?? policyOf();
  const tools = p.tools === 'default' ? "Claude Code's whole set" : list(p.tools).join(', ') || 'none';
  return [
    p.briefOnly
      ? '- Brief only: on. No CLAUDE.md, rules files, memory or settings-injected context is loaded; this brief is all the standing input you get.'
      : '- Brief only: off. The full chain (CLAUDE.md, rules files, memory) is loaded as well as this brief.',
    model ? `- Model: ${model}. Never start anything on a higher model than the step is pinned to.` : '',
    `- Tools: ${tools}.${list(p.disallowedTools).length ? ` Not available: ${list(p.disallowedTools).join(', ')}.` : ''}`,
    `- MCP servers: ${list(p.mcp).join(', ') || 'none'}.`,
    `- Hooks: ${p.hooks}${p.hooks === 'quiet' ? ' (they run, nothing they print reaches you)' : p.hooks === 'none' ? ' (none run)' : ''}.`,
    `- Brief budget: ${p.briefBudgetChars} characters, brief and rules together.`,
  ].filter(Boolean);
}

/** A rules text without its own "## Rules for this job" heading (the brief has exactly one); other `## ` headings step down a level. */
const bare = (t) => str(t, 200000).split('\n').filter((l) => l.trim() !== RULES_HEADING).map((l) => (/^## (?!#)/.test(l) ? `#${l}` : l)).join('\n').trim();
const sameLine = (l) => l.replace(/^\s*[-*]\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The one rules block: build rules for this step first (Look / API / Checkpoints lines, then its bullets), then the
 * shared + project rules. A rule is written once: a shared or project bullet the build rules already carry is left out.
 * `rules` = { build: brief-blocks@1 (or its `blocks`), standing: text }. '' when nothing applies.
 */
export function rulesBlock({ build = null, standing = '' } = {}) {
  const bl = build?.blocks ?? build ?? {};
  const head = ['look', 'api', 'checkpoints'].map((k) => str(bl[k], 20000).trim()).filter(Boolean);
  const seen = new Set();
  const once = (text) => text.split('\n').filter((l) => { if (!/^\s*[-*]\s+\S/.test(l)) return true; const k = sameLine(l); if (seen.has(k)) return false; seen.add(k); return true; }).join('\n').trim();
  const mine = once(bare(bl.rules));
  const rest = once(bare(standing)).replace(/^### Rules brief\n/, '');
  const parts = [head.join('\n'), mine && `### Build rules for this step\n${mine}`, rest && `### Shared and project rules\n${rest}`].filter(Boolean);
  return parts.length ? `${RULES_HEADING}\n${parts.join('\n\n')}` : '';
}

/**
 * The whole brief. Pure.
 *   build   the builds@1 record · step  one of its steps or null · policy  headless policy (policyOf)
 *   rules   { build, standing } (see rulesBlock) · env  only read for the GitHub key's variable NAME and the redaction
 * → { $axf, id, step, branch, text, chars, tokens, budget, sections: [headings] }
 */
export function composeBrief({ build, step = null, policy = policyOf(), rules = {}, env = {} } = {}) {
  if (!build?.id) throw Object.assign(new Error('no build'), { code: 2 });
  const b = build; const s = step; const o = b.origin ?? {};
  const branch = branchOf(b, s);
  const total = Array.isArray(b.steps) ? b.steps.length : 0;
  const files = list(s?.files); const checks = list(s?.checks);
  const model = str(s?.model, 40);
  const addenda = (Array.isArray(o.addenda) ? o.addenda : []).map((a, i) => addendumBlock(i + 1, a));
  const rulesText = rulesBlock(rules);
  const parts = [
    `# Build: ${b.id}${s ? ` · step ${s.id}` : ''}`,
    [
      `Build: ${b.id}${b.title ? ` ("${str(b.title, 200)}")` : ''}`,
      s ? `Step: ${s.id}${total ? ` of ${total}` : ''}${model ? ` · model ${model}` : ''}` : 'Step: none open',
      `Branch: ${branch}`,
      str(s?.worktree, 400) ? `Worktree: ${str(s.worktree, 400)}` : '',
      b.pr ? `PR: #${str(b.pr, 20)}` : '',
      'You run headless; nobody is watching.',
    ].filter(Boolean).join('\n'),
    saidBlock(o),
    ...addenda,
    s ? ['## Your step', str(s.text, 8000).trim() || '(the step has no text)',
      files.length ? `\nFiles: ${files.join(', ')}. Other steps of this build work on other files at the same time: stay inside yours.` : '',
      checks.length ? `Checks: ${checks.join(' · ')}` : ''].filter(Boolean).join('\n') : '',
    str(b.detail, 6000).trim() ? `## The build\n${str(b.detail, 6000).trim()}` : '',
    `## Claude settings in force\n${settingsLines(policy, { model }).join('\n')}`,
    rulesText,
    `## GitHub key\n${githubKeyLine(env)}`,
  ].filter(Boolean);
  const text = redact(`${parts.join('\n\n')}\n`, env);
  const budget = briefBudget(text, policy);
  return { $axf: FRAME, id: b.id, step: s?.id ?? '', branch, text, chars: text.length, tokens: Math.ceil(text.length / 4), budget, sections: text.split('\n').filter((l) => /^## /.test(l)).map((l) => l.slice(3)) };
}

// ------------------------------------------------------------------ reading the stores

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/** One build by any name it answers to. AXF_BUILDS_STORE = a store file read as it is (tests, a debugging run). */
export async function loadBuild(name, env = process.env) {
  if (env.AXF_BUILDS_STORE) {
    const builds = readJson(env.AXF_BUILDS_STORE)?.builds ?? [];
    return builds.find((x) => x.id === name) ?? builds.find((x) => x.alias === name || x.pendingId === name) ?? null;
  }
  const S = await import('../framework/cli/builds-store.mjs');
  return S.findBuildRow(name) ?? null;
}

/**
 * Everything composeBrief needs for one build and step, read from the stores: the build, the step, the headless policy
 * and the rules. A rules store that can't be read leaves that part out (named in `missing`); it never stops the brief.
 */
export async function gather(name, { step = '', env = process.env } = {}) {
  const build = await loadBuild(name, env);
  if (!build) throw Object.assign(new Error(`no build "${name}"`), { code: 2 });
  const st = pickStep(build, step || str(env.AXF_BUILD_STEP, 80));
  const missing = [];
  let policy = policyOf();
  try { policy = (await import('../framework/cli/headless-context.mjs')).readPolicy(env); } catch { missing.push('Claude settings (defaults used)'); }
  const words = [str(build.detail, 6000), str(st?.text, 8000), list(st?.files).join(' ')].filter(Boolean).join('\n');
  const rules = { build: null, standing: '' };
  try {
    const BR = await import('../framework/core/build-rules.mjs');
    rules.build = BR.briefBlocks(BR.load().store, { id: build.id, title: build.title, text: words });
  } catch { missing.push('build rules'); }
  try {
    const HC = await import('../framework/cli/headless-context.mjs');
    // the job's own words pick the rules: no rules heading in them, so the composer never answers "already there"
    rules.standing = HC.rulesFor(words.split(RULES_HEADING).join(''), { model: str(st?.model, 40), agent: str(env.AXF_AGENT, 80), name: build.id, env: { ...env, AXF_BUILD_ID: build.id } }).text;
  } catch { missing.push('shared and project rules'); }
  return { build, step: st, policy, rules, missing };
}

/** The brief of one build session, from the stores. → composeBrief's result plus `missing`. */
export async function briefFor(name, { step = '', env = process.env } = {}) {
  const g = await gather(name, { step, env });
  return { ...composeBrief({ build: g.build, step: g.step, policy: g.policy, rules: g.rules, env }), missing: g.missing };
}

// ------------------------------------------------------------------ CLI

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const o = {}; const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { rest.push(a); continue; }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) o[a.slice(2)] = true; else { o[a.slice(2)] = v; i++; }
  }
  const usage = 'usage: node deploy/headless-brief.mjs <build> [--step sN] [--out <file>] [--json]';
  if (!rest[0] || o.help || o.step === true || o.out === true) { process.stderr.write(`${usage}\n`); process.exit(2); }
  try {
    const r = await briefFor(rest[0], { step: typeof o.step === 'string' ? o.step : '' });
    for (const m of r.missing) process.stderr.write(`headless-brief: left out, could not be read: ${m}\n`);
    if (!r.budget.ok) process.stderr.write(`headless-brief: ${r.budget.warning}\n`);
    if (typeof o.out === 'string') writeFileSync(o.out, r.text, { mode: 0o600 });
    if (o.json) process.stdout.write(`${JSON.stringify({ ok: true, ...r, ...(typeof o.out === 'string' ? { out: o.out } : {}) })}\n`);
    else if (typeof o.out === 'string') process.stdout.write(`${r.id}${r.step ? ` ${r.step}` : ''}: brief written to ${o.out} (${r.chars} characters, ~${r.tokens} tokens)\n`);
    else process.stdout.write(r.text);
  } catch (e) {
    const msg = redact(e?.message ?? String(e));
    if (o.json) process.stdout.write(`${JSON.stringify({ ok: false, error: msg })}\n`);
    process.stderr.write(`headless-brief: ${msg}\n`);
    process.exit(e?.code === 2 ? 2 : 1);
  }
}
