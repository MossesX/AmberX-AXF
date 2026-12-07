#!/usr/bin/env node
/**
 * Brett's one-merge override (gate-direct-merge@1, framework/spec/GATE.md "One merge outside the lander"). Dec 7 2026,
 * rule 7 of the watchdog rule support builds: "an override for one merge through the API, only on Brett's own order; no
 * session, agent or the VPS decides on its own to merge outside the lander."
 *
 * The only caller is the console route `POST /api/plugins/gate/direct-merge` (server/routes.py), which takes the order
 * from Brett's own signed-in browser only (the same person check as a CI skip decision) and passes his name as `by`.
 * No session, agent, MCP tool, CLI command, voice command or VPS job runs this: there is no `axf gate` word for it.
 *
 *   node direct-merge.mjs order < {pr, head, why, by}   check the PR on GitHub, merge it pinned to `head`, record it
 *   node direct-merge.mjs list                          the records, newest first
 *
 * One order = one PR at one head. The record is written before the merge (state `ordered`) and finished after it
 * (`merged` with the merge sha, or `failed` with GitHub's words), so the gate verdict and the lander's hand-merge path
 * can tell this merge from one nobody ordered. History gets a `lander` entry with action `direct-merge`.
 */
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as gate from '../../../../framework/core/gate-rules.mjs';
import { createStore, readJson, writeJson } from './gate-store.mjs';
import * as history from './history.mjs';

export const FILE = 'direct-merges.json';
export const KEEP = 200;
const REPO = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

/** Every record, newest first. */
export function list(store) {
  const raw = readJson(join(store.dataDir, FILE), []);
  return (Array.isArray(raw) ? raw : []).map(gate.normDirectMerge).filter(Boolean).sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** The newest record for one PR, or null. */
export function forPr(store, pr) { return list(store).find((r) => r.pr === Number(pr)) || null; }

function save(store, rec) {
  const rest = list(store).filter((r) => !(r.pr === rec.pr && r.head === rec.head && r.at === rec.at));
  writeJson(join(store.dataDir, FILE), [rec, ...rest].slice(0, KEEP));
  return rec;
}

/** The lander's GitHub client and repo (deploy/lander: same token broker, same repo and merge method). */
export async function defaultGitHub() {
  const { makeGitHub } = await import('../../../../deploy/lander/git.mjs');
  const repo = env('AXF_LAND_REPO', REPO);
  const s = { repo, slug: env('AXF_LAND_REPO_SLUG', 'MossesX/AmberX-AXF'), dataDir: env('AXF_LANDER_DIR', join(env('AXF_CONSOLE_ROOT', '/opt/axf'), '.axf-console', 'lander')), api: env('AXF_LAND_GITHUB_API', 'https://api.github.com'), base: 'main' };
  const cfg = readJson(join(REPO, 'deploy/lander/config.json'), {}) || {};
  const method = gate.DIRECT_MERGE_METHODS.includes(cfg.mergeMethod) ? cfg.mergeMethod : 'merge';
  return { gh: makeGitHub(s), slug: s.slug, base: s.base, method };
}

/**
 * Carry out one order { pr, head, why, by }. `by` is the signed-in person the route vouched for; nothing here can
 * check that, which is why the route is the only caller. → { ok, record, rule: { enabled } } or { ok: false, … }.
 */
export async function order(input = {}, { store = createStore(), github = null } = {}) {
  const o = { pr: Number(String(input.pr ?? '').replace(/^#/, '')) || 0, head: String(input.head || '').trim().toLowerCase(), why: String(input.why || '').trim(), by: String(input.by || '').trim() };
  const errors = gate.directMergeOrderErrors(o);
  if (errors.length) return fail('invalid', errors.join('; '));
  const rule = store.readRules().rules.find((r) => r.id === 'merge-queue-only');
  const ruleOn = rule ? rule.enabled !== false : true;
  let g;
  try { g = github || (await defaultGitHub()); } catch (e) { return fail('unavailable', `GitHub can't be reached: ${String(e?.message || e).slice(0, 200)}`); }
  let ghPr;
  try { ghPr = await g.gh('GET', `/repos/${g.slug}/pulls/${o.pr}`); } catch (e) { return fail(e?.status === 404 ? 'not_found' : 'unavailable', `#${o.pr} can't be read on GitHub: ${String(e?.message || e).slice(0, 200)}`); }
  const chk = gate.directMergeCheck(o, ghPr, { base: g.base || 'main' });
  if (!chk.ok) return fail('invalid', `#${o.pr} is not merged: ${chk.reasons.join('; ')}.`, { reasons: chk.reasons });
  const rec = save(store, gate.normDirectMerge({ ...o, at: store.iso(), state: 'ordered' }));
  let done;
  try {
    const m = await g.gh('PUT', `/repos/${g.slug}/pulls/${o.pr}/merge`, { merge_method: g.method || 'merge', sha: o.head, commit_title: `Merge pull request #${o.pr} (direct merge ordered by ${o.by})`.slice(0, 250) });
    done = gate.normDirectMerge({ ...rec, state: 'merged', mergeSha: String(m?.sha || '') });
  } catch (e) {
    done = gate.normDirectMerge({ ...rec, state: 'failed', error: `GitHub refused the merge: ${String(e?.message || e).slice(0, 300)}` });
  }
  save(store, done);
  history.record(store, { kind: 'lander', action: 'direct-merge', pr: o.pr, by: o.by, before: null, after: done, reason: { title: `Direct merge of #${o.pr} on ${o.by}'s order`, description: o.why } });
  if (done.state === 'failed') return fail('failed', done.error, { record: done });
  return { ok: true, record: done, rule: { id: 'merge-queue-only', enabled: ruleOn } };
}

async function main(argv) {
  const [cmd] = argv;
  const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
  if (cmd === 'list') { out({ ok: true, records: list(createStore()) }); return 0; }
  if (cmd === 'order') {
    const chunks = []; for await (const c of process.stdin) chunks.push(c);
    let input; try { input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { out(fail('invalid', 'the order is JSON')); return 2; }
    const r = await order(input); out(r); return r.ok ? 0 : 1;
  }
  console.error('usage: direct-merge.mjs order < {pr, head, why, by} | list   (the console route is the only caller)');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
