#!/usr/bin/env node
/**
 * Model triage settings (rule 36), the IO side: the automatic / manual setting, Brett's per-step picks, and the reads
 * the config screen draws (builds → steps, the gate's rules in groups). The console's routes (server/__init__.py) run
 * this file; so can a person on the VPS.
 *
 *   node apps/console-web/plugins/model-triage-settings/triage.mjs status [--json]            the mode, the picks, the gate's rules
 *   … tree [--json]                                  open builds (with step counts) and the rule groups
 *   … build <id> [--json]                            one build's steps: Brett's pick, the gate's model and rule, what it runs on
 *   … mode automatic|manual [--by who] [--json]      set the mode; the pins follow it at once (see core.mjs)
 *   … pick <build> <step> opus|fable|auto [--by who] [--json]   record or take back a pick (manual: pinned at once)
 *   … rule <id> [--enabled on|off] [--model opus|fable] [--by who] [--json]   one edit to a gate rule (model-triage@1)
 *   … apply [--json]                                 bring the pins in line with the mode again (after new steps)
 *
 * The mode and the picks live in the plugin's data folder (AXF_MODEL_TRIAGE_SETTINGS_DIR, else
 * <repo>/.axf-console/plugins/model-triage-settings): settings.json and history.jsonl. A pick takes effect as a pin on the
 * step in the builds store (framework/cli/model-triage.mjs pin, pinBy `model-triage-settings:<who>`), the gate's
 * explicit override, so every lane that asks the gate gets Brett's pick. Rule edits go to the gate's own store.
 * Exit 0 = ok, 1 = failed, 2 = invalid input.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../../../..');
const GATE_CLI = join(ROOT, 'framework/cli/model-triage.mjs');
const nowIso = () => new Date().toISOString();

export const dataDir = (env = process.env) => env.AXF_MODEL_TRIAGE_SETTINGS_DIR || join(ROOT, '.axf-console/plugins/model-triage-settings');
const files = (dir = dataDir()) => ({ settings: join(dir, 'settings.json'), history: join(dir, 'history.jsonl') });

export function loadSettings(dir = dataDir()) {
  try { return C.normSettings(JSON.parse(readFileSync(files(dir).settings, 'utf8'))); } catch { return C.normSettings(null); }
}
function saveSettings(s, entry, dir = dataDir()) {
  const f = files(dir);
  mkdirSync(dir, { recursive: true });
  const tmp = `${f.settings}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 1)}\n`);
  renameSync(tmp, f.settings);
  appendFileSync(f.history, `${JSON.stringify({ at: s.at, by: s.by, rev: s.rev, ...entry })}\n`);
}

/** The gate CLI with --json; → its answer (an { ok: false } object when it gave none). */
function gate(args) {
  const p = spawnSync(process.execPath, [GATE_CLI, ...args, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: process.env });
  const last = (p.stdout || '').trim().split('\n').pop();
  try { const r = JSON.parse(last); if (r && typeof r === 'object') return r; } catch { /* no JSON */ }
  return { ok: false, code: 'failed', message: (p.stderr || p.stdout || 'the model triage gate gave no answer').trim().slice(-400) };
}

let storeMod = null;
async function store() { return (storeMod ??= await import('../../../../framework/cli/builds-store.mjs')); }

/** Bring the pins of the given builds (default: every build with a pick) in line with the mode. */
async function applyPins(settings, buildIds = null, by = 'console') {
  const st = await store();
  const ids = buildIds ?? Object.keys(settings.picks);
  const builds = ids.map((id) => { try { return st.readBuild(id); } catch { return null; } }).filter(Boolean);
  const ops = C.pinPlan(settings, builds);
  const applied = []; const failed = [];
  for (const op of ops) {
    const r = gate(['pin', op.build, op.step, op.pin, '--by', `${C.PIN_BY}:${by}`.slice(0, 80)]);
    (r.ok ? applied : failed).push(r.ok ? op : { ...op, message: r.message || r.code || 'failed' });
  }
  return { applied, failed };
}

export async function status() {
  const s = loadSettings();
  const g = gate(['status']);
  const rules = g.ok ? g.config.rules : [];
  return { ok: true, $axf: C.SCHEMA, settings: s, mode: s.mode, picks: C.pickCount(s), line: C.modeLine(s.mode, C.pickCount(s)), models: C.MODELS.map((m) => ({ value: m, label: C.MODEL_LABELS[m] })),
    gate: g.ok ? { enabled: g.config.enabled, defaults: g.config.defaults, rules, fields: g.registry?.fields ?? null, lanes: g.registry?.laneLabels ?? null } : null, gateError: g.ok ? '' : g.message || 'the gate did not answer',
    groups: C.ruleGroups(rules).map((x) => ({ id: x.id, label: x.label, rules: x.rules.map((r) => r.id) })) };
}

export async function tree() {
  const s = loadSettings();
  const st = await store();
  const page = st.queryBuilds({ limit: 500 });
  const g = gate(['status']);
  // the page rows carry step counts only; a build's steps come with `build <id>` when it is opened
  const counts = new Map(page.items.map((x) => [x.id, { stepCount: Number(x.steps) || 0, stepsDone: Number(x.stepsDone) || 0 }]));
  return { ok: true, mode: s.mode, builds: C.buildBranch(page.items.map((b) => ({ ...b, steps: [] })), s).map(({ steps: _none, ...b }) => ({ ...b, ...counts.get(b.id) })),
    groups: C.ruleGroups(g.ok ? g.config.rules : []).map((x) => ({ id: x.id, label: x.label, rules: x.rules.map((r) => ({ id: r.id, title: r.title, enabled: r.enabled, model: r.model })) })) };
}

export async function build(id) {
  if (!C.validId(id)) throw Object.assign(new Error('a build id'), { code: 'invalid' });
  const st = await store();
  const b = st.readBuild(id);
  if (!b || b.deleted) throw Object.assign(new Error(`no build "${id}"`), { code: 'not_found' });
  const s = loadSettings();
  return { ok: true, mode: s.mode, build: { id: b.id, number: b.number ?? '', title: b.title ?? '', status: b.status ?? '', closed: C.CLOSED.includes(b.status) },
    rows: (b.steps ?? []).filter((x) => x && C.validId(x.id)).map((x) => C.stepRow(b, x, s)) };
}

export async function setMode(mode, by = 'console') {
  const prev = loadSettings();
  const next = C.setMode(prev, mode, { by, at: nowIso() });
  saveSettings(next, { what: 'mode', from: prev.mode, to: next.mode });
  const pins = await applyPins(next, null, by);
  return { ok: true, settings: next, mode: next.mode, line: C.modeLine(next.mode, C.pickCount(next)), ...pins,
    message: next.mode === prev.mode ? `Already ${next.mode}.` : next.mode === 'manual' ? `Manual: Brett's picks stand (${pins.applied.length} pinned).` : `Automatic: the gate decides (${pins.applied.length} pins taken back).` };
}

export async function setPick(buildId, step, pick, by = 'console') {
  const st = await store();
  const b = C.validId(buildId) ? st.readBuild(buildId) : null;
  if (!b || b.deleted) throw Object.assign(new Error(`no build "${buildId}"`), { code: C.validId(buildId) ? 'not_found' : 'invalid' });
  if (!(b.steps ?? []).some((x) => x?.id === step)) throw Object.assign(new Error(`no step "${step}" in ${buildId}`), { code: 'not_found' });
  if (C.CLOSED.includes(b.status)) throw Object.assign(new Error(`${buildId} is ${b.status}: its steps are done`), { code: 'invalid' });
  const prev = loadSettings();
  const next = C.setPick(prev, buildId, step, pick, { by, at: nowIso() });
  saveSettings(next, { what: 'pick', build: buildId, step, from: C.pickOf(prev, buildId, step) || C.AUTO, to: C.pickOf(next, buildId, step) || C.AUTO });
  const pins = next.mode === 'manual' ? await applyPins(next, [buildId], by) : { applied: [], failed: [] };
  const k = C.pickOf(next, buildId, step);
  return { ok: true, mode: next.mode, build: buildId, step, pick: k || C.AUTO, ...pins,
    message: !k ? `${step}: no pick, the gate decides.` : next.mode === 'manual' ? `${step} runs on ${C.MODEL_LABELS[k]} (Brett's pick).` : `${step}: ${C.MODEL_LABELS[k]} kept; it stands once the mode is manual.` };
}

export function editRule(id, { enabled, model } = {}, by = 'console') {
  if (!C.validId(id)) throw Object.assign(new Error('a rule id'), { code: 'invalid' });
  const edit = { op: 'rule', id };
  if (enabled !== undefined) edit.enabled = !!enabled;
  if (model !== undefined) { const k = C.modelKey(model); if (!k) throw Object.assign(new Error('a rule sends work to opus or fable'), { code: 'invalid' }); edit.model = k; }
  if (Object.keys(edit).length < 3) throw Object.assign(new Error('send enabled or model'), { code: 'invalid' });
  const r = gate(['edit', JSON.stringify(edit), '--by', by]);
  if (!r.ok) throw Object.assign(new Error(r.message || 'the gate refused the edit'), { code: r.code === 'invalid' || r.code === 'not_found' ? r.code : 'failed' });
  return { ok: true, rule: r.config.rules.find((x) => x.id === id) ?? null };
}

export async function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const opt = (k, d = '') => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
  const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
  const [cmd = 'status', a1 = '', a2 = '', a3 = ''] = pos;
  const by = opt('by', process.env.AXF_ACTOR || 'cli');
  const out = (o, text) => { console.log(json ? JSON.stringify(o) : text); return 0; };
  try {
    if (cmd === 'status') { const r = await status(); return out(r, r.line); }
    if (cmd === 'tree') { const r = await tree(); return out(r, r.builds.map((b) => `${b.id} (${b.status}, ${b.stepCount} steps${b.picks ? `, ${b.picks} picked` : ''})`).join('\n') || 'No open builds.'); }
    if (cmd === 'build') { const r = await build(a1); return out(r, r.rows.map((x) => `${x.id.padEnd(5)} ${(C.MODEL_LABELS[x.runs] || '-').padEnd(6)} pick ${x.pick || '-'} · gate ${x.gate || '-'} (${x.rule || '-'})  ${x.title}`).join('\n')); }
    if (cmd === 'mode') { const r = await setMode(a1, by); return out(r, r.message); }
    if (cmd === 'pick') { const r = await setPick(a1, a2, a3, by); return out(r, r.message); }
    if (cmd === 'rule') {
      const on = opt('enabled'); const model = opt('model');
      const r = editRule(a1, { ...(on ? { enabled: ['on', 'true', '1'].includes(on) } : {}), ...(model ? { model } : {}) }, by);
      return out(r, `${a1}: ${r.rule?.enabled ? 'on' : 'off'}, ${r.rule?.model}`);
    }
    if (cmd === 'apply') { const s = loadSettings(); const r = await applyPins(s, null, by); return out({ ok: true, mode: s.mode, ...r }, `${r.applied.length} pin(s) changed${r.failed.length ? `, ${r.failed.length} failed` : ''}`); }
    throw Object.assign(new Error('usage: triage.mjs status | tree | build <id> | mode automatic|manual | pick <build> <step> opus|fable|auto | rule <id> … | apply'), { code: 'invalid' });
  } catch (e) {
    const code = ['invalid', 'not_found', 'failed'].includes(e.code) ? e.code : 'failed';
    if (json) console.log(JSON.stringify({ ok: false, code, message: String(e.message).slice(0, 600) })); else console.error(`model-triage-settings: ${e.message}`);
    return code === 'invalid' ? 2 : 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
