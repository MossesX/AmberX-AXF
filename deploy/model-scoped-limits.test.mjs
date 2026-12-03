// node deploy/model-scoped-limits.test.mjs — model-scoped limits (Dec 1 2026): a Fable-only usage limit stops only
// Fable jobs on that account. Opus work keeps running there, and the account is never benched as a whole. A Fable
// limit is simulated on one account; every picker is asked: the workers' router, the account switch, the pipeline's
// account view and candidates, the Pipeline 2.0 picker, and the launcher's "is it out" question. Fake logins, temp folders.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
let passed = 0;
const ok = (cond, what) => { if (!cond) { console.error(`  ✗ ${what}`); process.exit(1); } passed++; console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);

const tmp = mkdtempSync(join(tmpdir(), 'axf-model-limits-'));
const A = join(tmp, 'accounts'); const SH = join(tmp, 'claude-home'); const W = join(tmp, 'workers'); const HD = join(tmp, 'headless'); const SW = join(tmp, 'switches');
for (const d of [SH, W, HD]) mkdirSync(d, { recursive: true });
const creds = (s) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-${s}`, refreshToken: `fake-${s}-r` } });
for (const n of ['console', 'w1', 'w2']) { mkdirSync(join(A, n), { recursive: true }); writeFileSync(join(A, n, '.credentials.json'), creds(n)); }
writeFileSync(join(A, '.active'), 'console\n'); writeFileSync(join(SH, '.credentials.json'), creds('console'));
Object.assign(process.env, { AXF_CLAUDE_ACCOUNTS: A, AXF_CLAUDE_HOME: SH, AXF_CLAUDE_GLOBAL: join(tmp, 'g.json'), AXF_CLAUDE_SEEN: join(W, 'seen.json'), AXF_CLAUDE_WORKERS: W, AXF_HEADLESS_DIR: HD,
  AXF_ACCOUNT_SWITCH_DIR: SW, AXF_WORKERS_ALIVE: 'axf-opus-job,axf-fable-job', AXF_DATA_DIR: 'off', AXF_ACCOUNT_NOTIFY: 'off' });
const X = await import('./claude-workers.mjs');
const S = await import('./account-switch.mjs');
const C = await import('../framework/core/account-switch.mjs');
const D = await import('../framework/core/claude-limit-detect.mjs');
const P2 = await import('../framework/core/pipeline-status.mjs');
const P = await import('../apps/console-web/plugins/build-orchestrator/pipeline-core.mjs'); // axf-plugin:build-orchestrator
const env = { ...process.env };
// The clock is the real one: the launcher's "is it out" question runs claude-workers.mjs as its own process, which
// reads the real time, so a limit with a fixed reset date stops holding there once that date has passed.
const now = Date.now();
const RESET_AT = Math.ceil((now + 41 * 3600e3) / 3600e3) * 3600e3;   // the limit's reset: a whole hour, about 41 hours out
const RESET = new Date(RESET_AT).toISOString();
const RESET_TEXT = ((d) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCHours() % 12 || 12}${d.getUTCHours() < 12 ? 'am' : 'pm'} (UTC)`)(new Date(RESET_AT));
const clear = () => { rmSync(join(W, 'worker-state.json'), { force: true }); rmSync(SW, { recursive: true, force: true }); };
const state = () => JSON.parse(readFileSync(join(W, 'worker-state.json'), 'utf8'));
const cli = (...args) => { const r = spawnSync('node', [join(HERE, 'claude-workers.mjs'), ...args], { encoding: 'utf8', env: { ...env } }); return { code: r.status, out: r.stdout.trim() }; };
writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, workers: ['w2', 'w1'] }));
const FABLE_LIMIT = `You've reached your Fable weekly limit ∙ resets ${RESET_TEXT}`;
const row = (name) => X.status(env, now).accounts.find((a) => a.name === name);

console.log('the limit is read as Fable only');
eq([D.classify(1, FABLE_LIMIT).kind, D.classify(1, FABLE_LIMIT).model], ['usage-limit', 'fable'], 'the classifier names the model the limit is for');
eq([D.limitModelOf('seven_day_fable'), D.limitModelOf('seven_day_opus'), D.limitModelOf('five_hour'), D.limitModelOf('')], ['fable', 'opus', '', ''], 'a rate-limit window that is one model\'s own names it');
ok(C.limitHolds({ until: RESET, models: ['fable'] }, 'Fable', now) && !C.limitHolds({ until: RESET, models: ['fable'] }, 'Opus', now), 'limitHolds: a Fable limit holds Fable, never Opus');
ok(C.limitHolds({ until: RESET }, 'opus', now) && !C.limitHolds({ until: new Date(now - 3600e3).toISOString() }, 'opus', now) && !C.limitHolds(null, 'opus', now), 'a limit with no models is the whole account\'s, until its reset');

console.log('a Fable job on w2 hits the Fable limit while an Opus job runs there');
clear();
X.claim('axf-opus-job', { model: 'opus' }, {}, env, now);   // lands on w2 (first worker)
X.claim('axf-fable-job', { model: 'fable' }, { exclude: ['w1', 'console'] }, env, now);   // the dispatcher put it on w2 too
eq([state().claims['axf-opus-job'].account, state().claims['axf-fable-job'].account], ['w2', 'w2'], 'both jobs start on w2');
const sw = S.switchJob({ job: 'axf-fable-job', build: 'demo', step: 's1', from: 'w2', model: 'fable', text: FABLE_LIMIT, session: 'axf-fable-job' }, env, now);
eq([sw.to, sw.record.outcome, sw.record.model], ['w1', 'switched', 'fable'], 'Fable routes to another account, same model');
eq(state().limits.w2.models, ['fable'], 'the limit record says Fable only');
eq(state().claims['axf-opus-job'].account, 'w2', 'the Opus job stays on w2: nothing of it is moved or stopped');
eq(state().claims['axf-fable-job'].account, 'w1', 'only the Fable job moved');

console.log('the account is never benched as a whole');
eq(row('w2').limited.models, ['fable'], 'status shows the limit with its model');
eq([X.preview({ model: 'opus' }, {}, env, now).account, X.preview({ model: 'opus' }, {}, env, now).state], ['w2', 'run'], 'the router still sends new Opus work to w2');
ok(X.preview({ model: 'fable' }, {}, env, now).account !== 'w2', 'and no new Fable work');
eq([cli('out', 'w2', '--model', 'opus').code, cli('out', 'w2', '--model', 'fable').code, cli('out', 'w2').code], [1, 0, 1], 'the launcher\'s question: out for Fable, not out for Opus, not out as a whole');
eq(cli('out', 'w2', '--model', 'claude-fable-5-2').code, 0, 'a model id is read as its model');
const roster = S.rosterFor(env, now);
eq([C.pickNextAccount(roster, { model: 'opus', exclude: [], now }).to, C.pickNextAccount(roster, { model: 'fable', exclude: [], now }).to], ['w2', 'w1'], 'the account switch picks w2 for Opus, never for Fable');

console.log('the dispatcher: the pipeline\'s account view and candidates');
const settings = P.normSettings({});
const view = (name) => P.accountView({ ...row(name), role: 'worker', plan: 'max', running: [] }, { fable: true }, { settings, anyWorker: true, now });
const accounts = [view('w2'), view('w1')];
eq([accounts[0].usable, accounts[0].limited, accounts[0].limitedModels.models, accounts[0].why], [true, null, ['fable'], ''], 'w2 stays usable: the limit is listed for its model, not as the account\'s');
eq(P.candidates(accounts, 'Opus').map((a) => a.name), ['w2', 'w1'], 'Opus work may go to w2');
eq(P.candidates(accounts, 'Fable').map((a) => a.name), ['w1'], 'Fable work goes to another account');
eq(P.routeOptions({ id: 'b', pipeline: {} }, accounts, 'Fable', settings).map((r) => r.account), ['w1'], 'the final pick walks the same list');

console.log('Pipeline 2.0: pickAccount');
const rows = accounts.map((a) => ({ ...a, usageLeft: 1 }));
eq(P2.pickAccount(rows, { model: 'Fable', now })?.name, 'w1', 'Fable steps never go to w2');
eq(P2.pickAccount(rows, { model: 'Opus', onBuild: { w1: 1 }, now })?.name, 'w2', 'Opus steps still spread onto w2');
ok(P2.pickAccount(rows.filter((a) => a.name === 'w2'), { model: 'Opus', now })?.name === 'w2', 'an Opus step may go to w2');
ok(P2.pickAccount(rows.filter((a) => a.name === 'w2'), { model: 'Fable', now }) === null, 'a Fable step with only w2 left waits');
ok(P2.pinnedAccount(rows, { status: 'ready', account: 'w2', model: 'Opus' }, { now })?.name === 'w2' && P2.pinnedAccount(rows, { status: 'ready', account: 'w2', model: 'Fable' }, { now }) === null, 'a step pinned to w2 keeps its pin for Opus only');
ok(P2.pickAccount([{ name: 'x', usable: true, free: 1, limited: { until: RESET, models: ['fable'] } }], { model: 'Opus', now })?.name === 'x', 'a raw limit record with models is read the same way');

console.log('the usage meter: a rejected window that is one model\'s own');
clear();
X.recordUsage('w1', { utilization: 1, window: 'seven_day_fable', resetsAt: RESET_AT, status: 'rejected' }, env, now);
eq(state().limits.w1.models, ['fable'], 'a rejected seven_day_fable window is a Fable limit only');
eq([X.preview({ model: 'opus' }, { exclude: ['w2', 'console'] }, env, now).account, X.preview({ model: 'fable' }, { exclude: ['w2', 'console'] }, env, now).state], ['w1', 'none'], 'Opus still routes there; Fable does not');
clear();
X.recordUsage('w1', { utilization: 1, window: 'five_hour', resetsAt: now + 3 * 3600e3, status: 'rejected' }, env, now);
ok(!state().limits.w1.models, 'a rejected window that is the whole account\'s benches every model, as before');
eq(X.preview({ model: 'opus' }, { exclude: ['w2', 'console'] }, env, now).state, 'none', 'then Opus does not route there either');

console.log('a whole-account limit still benches the account');
clear();
S.limitSeen({ account: 'w2', text: `You've hit your weekly limit ∙ resets ${RESET_TEXT}` }, env, now);
const whole = P.accountView({ ...row('w2'), role: 'worker', plan: 'max', running: [] }, { fable: true }, { settings, anyWorker: true, now });
eq([whole.usable, whole.limitedModels, cli('out', 'w2', '--model', 'opus').code], [false, null, 0], 'a limit that names no model is the account\'s: out for every model');

rmSync(tmp, { recursive: true, force: true });
console.log(`\nmodel-scoped limits: ${passed} checks passed`);
