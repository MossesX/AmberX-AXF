#!/usr/bin/env node
/**
 * multi-account-headless-workers: worker routing, limits, the ledger, sign-in and remove, then claude-headless.sh end to
 * end with a fake claude: a job goes to a worker, the worker hits its limit, the run moves on, the console's account
 * never changes, and the cost lands per account.
 *
 *   node deploy/claude-workers.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.AXF_LOGIN_NOTIFY ??= 'off'; process.env.AXF_LOGIN_VERIFY ??= 'off'; // login events (claude-login-notify.mjs) never reach the real phone or Anthropic
process.env.AXF_CREW_SAY ??= 'off'; // group-chat posts (crew-say.mjs) stay out of the real Breakroom

const HERE = dirname(fileURLToPath(import.meta.url));
let passed = 0;
const ok = (v, what) => { if (!v) { console.error(`✗ ${what}`); process.exit(1); } passed += 1; console.log(`  ✓ ${what}`); };
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const until = async (fn, ms = 25_000) => { const t = Date.now() + ms; while (Date.now() < t) { if (fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };

const tmp = mkdtempSync(join(tmpdir(), 'axf-workers-test-'));
const A = join(tmp, 'accounts'); const SH = join(tmp, 'claude-home'); const W = join(tmp, 'workers'); const HD = join(tmp, 'headless');
for (const d of [SH, W, HD]) mkdirSync(d, { recursive: true });
const creds = (s) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-${s}`, refreshToken: `fake-${s}-r` } });
for (const n of ['console', 'w1', 'w2', 'w3']) { mkdirSync(join(A, n), { recursive: true }); writeFileSync(join(A, n, '.credentials.json'), creds(n)); }
mkdirSync(join(A, 'keyonly'), { recursive: true }); writeFileSync(join(A, 'keyonly', 'apikey'), 'fake-api-key');
writeFileSync(join(A, 'w3', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'w3@example.com' } }));
writeFileSync(join(A, '.active'), 'console\n');
writeFileSync(join(SH, '.credentials.json'), creds('console'));
writeFileSync(join(SH, 'settings.json'), '{}');
const ENV = { AXF_CLAUDE_ACCOUNTS: A, AXF_CLAUDE_HOME: SH, AXF_CLAUDE_GLOBAL: join(tmp, 'g.json'), AXF_CLAUDE_SEEN: join(W, 'seen.json'), AXF_CLAUDE_WORKERS: W, AXF_HEADLESS_DIR: HD,
  AXF_CLAUDE_SETTINGS_FILE: join(tmp, 'claude-settings.json') }; // the account mode never comes from the host's own settings
Object.assign(process.env, ENV);
const X = await import('./claude-workers.mjs');
const env = { ...process.env };
const setWorkers = (names) => writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, workers: names }));
const events = (lines) => writeFileSync(join(HD, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
const now = Date.parse('2026-11-07T12:00:00Z');

console.log('reset times');
ok(new Date(X.parseReset("You've hit your limit · resets 3pm (UTC)", now)).toISOString() === '2026-11-07T15:00:00.000Z', 'today, later');
ok(new Date(X.parseReset('resets 2:30am', now)).toISOString() === '2026-11-08T02:30:00.000Z', 'already past = tomorrow');
ok(new Date(X.parseReset('You hit your weekly limit, resets Nov 10, 2am', now)).toISOString() === '2026-11-10T02:00:00.000Z', 'a date');
ok(new Date(X.parseReset('resets Jan 2, 12pm', now)).toISOString() === '2027-01-02T12:00:00.000Z', 'a date past this year = next year');
ok(X.parseReset('no time here', now) === 0 && X.parseReset('resets Foo 3, 2am', now) === 0, 'no time = 0');

console.log('what stopped a run');
ok(X.hitOf("You've hit your weekly limit", 0) === 'usage', 'a limit');
ok(X.hitOf('Invalid API key · please run /login', 1) === 'auth', 'a dead login on a failed exit');
ok(X.hitOf('the docs say: please run /login', 0) === '', 'those words in a run that finished are nothing');
ok(X.hitOf('all done', 1) === '', 'a plain failure is not a limit');

console.log('routing');
// Nov 8 2026: every saved subscription login is a worker by default, and the console's account takes jobs after them
ok(X.route({}, env, now) === 'w1', 'no config = every subscription login is a worker');
const s00 = X.status(env, now);
ok(s00.accounts.find((a) => a.name === 'keyonly').role === 'api-off', 'an API-key account is not a worker until it is set up as one');
setWorkers(['w2', 'w1']);
ok(X.route({}, env, now) === 'w2', 'workers.json orders them');
setWorkers([]); writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, excluded: ['w1', 'w2', 'w3'] }));
ok(X.route({}, env, now) === 'console', 'every worker stopped = the console\'s own account takes it (setting on)');
writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, excluded: ['w1', 'w2', 'w3'], interactiveTakesJobs: false }));
ok(X.route({}, env, now) === '', 'and nothing when that setting is off');
setWorkers(['w1', 'w2', 'console', 'keyonly', 'ghost']);
const s0 = X.status(env, now);
ok(s0.accounts.find((a) => a.name === 'console').role === 'interactive', 'the active account is interactive, even if marked');
ok(s0.accounts.find((a) => a.name === 'keyonly').role === 'api-off', 'an API key listed as a worker still is not one');
ok(X.route({}, env, now) === 'w1', 'first in the list when all are idle');
ok(X.route({ exclude: ['w1'] }, env, now) === 'w2', 'exclude');
const l = X.markLimit('w1', { kind: 'usage', text: 'hit your limit · resets 3pm (UTC)' }, env, now);
ok(l.until === '2026-11-07T15:00:00.000Z' && X.route({}, env, now) === 'w2', 'a limited worker is skipped until its reset');
ok(X.route({}, env, Date.parse('2026-11-07T15:00:01Z')) === 'w1', 'and comes back by itself');
ok(Date.parse(X.markLimit('w1', { kind: 'usage' }, env, now).until) === now + 5 * 3600e3, 'no time in the text = 5 hours');
ok(Date.parse(X.markLimit('w1', { kind: 'auth' }, env, now).until) === now + 600e3, 'a dead login gets another try in 10 minutes');
X.markLimit('w2', { kind: 'usage' }, env, now); X.markLimit('w3', { kind: 'usage' }, env, now);
ok(X.route({}, env, now) === 'console', 'every worker out = the console\'s own account');
X.markLimit('console', { kind: 'usage' }, env, now);
ok(X.route({}, env, now) === '', 'every account out = nothing free');
rmSync(join(W, 'worker-state.json'));

console.log('pipeline-2@1: the real reset, usage left, never an account marked out');
ok(new Date(X.parseReset("You've hit your weekly limit · resets Nov 21, 3am (UTC)", now)).toISOString() === '2026-11-21T03:00:00.000Z', 'the weekly message of Nov 19 2026');
ok(new Date(X.parseReset('resets 3pm (America/New_York)', now)).toISOString() === '2026-11-07T20:00:00.000Z', 'a time zone');
ok(new Date(X.parseReset('resets Mon 9:30am', now)).toISOString() === '2026-11-09T09:30:00.000Z', 'a weekday');
ok(new Date(X.parseReset('resets in 3 days', now)).toISOString() === '2026-11-10T12:00:00.000Z', 'in N days');
ok(new Date(X.parseReset('Claude AI usage limit reached|1795503600', now)).getTime() === 1795503600e3, 'an epoch');
{ const l2 = X.markLimit('w1', { kind: 'usage', text: "You've hit your weekly limit · resets Nov 21, 3am (UTC)" }, env, now);
  ok(l2.until === '2026-11-21T03:00:00.000Z' && l2.resetFrom === 'message', 'benched until the real reset, days away (not 5 h)');
  ok(Date.parse(X.markLimit('w1', { kind: 'usage', text: 'weekly limit' }, env, now).until) === now + 24 * 3600e3, 'a weekly limit with no reset = a day, not 5 h'); }
{ const raw = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1795503600, rateLimitType: 'seven_day', unifiedWindows: { seven_day: { utilization: 0.97, resetsAt: 1795503600, status: 'allowed' } } } });
  const info = X.rateLimitOf(`x\n${raw}\n`); ok(info.utilization === 0.97 && info.window === 'seven_day' && info.resetsAt === 1795503600e3, 'the stream\'s rate_limit_event is read');
  X.recordUsage('w2', info, env, now); ok(Math.abs(X.status(env, now).accounts.find((a) => a.name === 'w2').usageLeft - 0.03) < 1e-9, 'usage left on the status row');
  X.recordUsage('w2', { ...info, utilization: 1 }, env, now);
  ok(X.route({ exclude: ['w1', 'w3', 'console'] }, env, now) === '', 'no usage left = never routed (usage checked before routing)');
  X.recordUsage('w2', { ...info, status: 'rejected' }, env, now);
  ok(X.status(env, now).accounts.find((a) => a.name === 'w2').limited?.until === new Date(1795503600e3).toISOString(), 'a rejected rate_limit_event benches it until the reset');
  // the CLI reads the wall clock, so bench w2 against it: the fixed reset above is a real date, and it passes
  X.recordUsage('w2', { ...info, status: 'rejected', resetsAt: Date.now() + 24 * 3600e3 }, env);
  const cli = (...a) => spawnSync(process.execPath, [join(HERE, 'claude-workers.mjs'), ...a], { env: { ...process.env }, encoding: 'utf8' });
  ok(cli('out', 'w2').status === 0 && /out until/.test(cli('out', 'w2').stdout) && cli('out', 'w3').status === 1, 'CLI out: a marked-out account says so (the launcher skips it)'); }
for (let i = 0; i < 5; i += 1) ok(!['w1', 'w2'].includes(X.claim(`never-${i}`, {}, {}, env, now).account), `claim ${i}: never an account marked out`);
rmSync(join(W, 'worker-state.json'));

console.log('one build account');
writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, workers: ['w1', 'w2'] }));
ok(X.setBuildAccount('w3', env) === 'w3' && X.route({}, env, now) === 'w3', 'build-account w3: every job goes to w3');
const sOne = X.status(env, now);
ok(sOne.buildAccount === 'w3' && sOne.accounts.every((a) => a.buildPick === 'w3') && sOne.accounts.find((a) => a.name === 'w3').buildAccount, 'status rows carry the pick (the dispatcher reads them)');
ok(X.route({ exclude: ['w3'] }, env, now) === '', 'no other account takes over');
let refused = ''; try { X.setBuildAccount('keyonly', env); } catch (e) { refused = e.message; }
ok(/API key/.test(refused), 'an API key is refused');
refused = ''; try { X.setBuildAccount('ghost', env); } catch (e) { refused = e.message; }
ok(/no saved account/.test(refused), 'an unknown name is refused');
const oneCli = spawnSync(process.execPath, [join(HERE, 'claude-workers.mjs'), 'build-account'], { env: { ...process.env }, encoding: 'utf8' });
ok(oneCli.status === 0 && oneCli.stdout.trim() === 'w3', 'CLI: build-account prints the pick');
const cliOff = spawnSync(process.execPath, [join(HERE, 'claude-workers.mjs'), 'build-account', 'off'], { env: { ...process.env }, encoding: 'utf8' });
ok(cliOff.status === 0 && X.loadConfig(env).buildAccount === '' && X.route({}, env, now) === 'w1', 'CLI: build-account off = the normal routing again');
rmSync(join(W, 'workers.json'));

console.log('claims: 3 building per account, then a queue of 5, oldest first');
writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, workers: ['w1', 'w2'], excluded: ['w3'], interactiveTakesJobs: false, limits: { building: 2, queue: 1 } }));
process.env.AXF_WORKERS_ALIVE = 'j1,j2,j3,j4,j5,j6,j7';
const envA = { ...process.env };
const got = ['j1', 'j2', 'j3', 'j4'].map((j, i) => X.claim(j, {}, {}, envA, now + i));
ok(got.map((d) => `${d.state}:${d.account}`).join() === 'run:w1,run:w2,run:w1,run:w2', 'jobs spread across the workers in parallel');
const q5 = X.claim('j5', {}, {}, envA, now + 5); const q6 = X.claim('j6', {}, {}, envA, now + 6);
ok(q5.state === 'queue' && q5.position === 1 && q6.state === 'queue' && q6.account !== q5.account, 'full = a place in an account\'s queue');
ok(X.claim('j7', {}, {}, envA, now + 7).state === 'none', 'every queue full = none');
ok(X.status(envA, now).accounts.find((a) => a.name === 'w1').running.length === 2, 'claims count as running');
X.release('j1', envA);
ok(X.claim('j6', {}, {}, envA, now + 8).state === (q6.account === 'w1' ? 'run' : 'queue'), 'a freed slot goes to the job waiting for that account');
ok(X.claim('j5', {}, {}, envA, now + 9).state === (q5.account === 'w1' ? 'run' : 'queue'), 'a re-asked queue claim keeps its place');
process.env.AXF_WORKERS_ALIVE = 'j2';
ok(X.status({ ...process.env }, now).accounts.find((a) => a.name === 'w1').running.length === 0, 'a claim goes with its session');
X.markLimit('w2', { kind: 'auth' }, { ...process.env }, now - 3600e3);
const reaped = X.reap({ ...process.env }, now);
ok(reaped.claims.length >= 1 && !reaped.claims.some((c) => c.session === 'j2') && reaped.limits.join() === 'w2', 'reap drops dead claims and expired limits, keeps the live one');
ok(Object.keys(JSON.parse(readFileSync(join(W, 'worker-state.json'), 'utf8')).claims).join() === 'j2', 'only the live claim is left');
ok(X.reap({ ...process.env }, now).claims.length === 0, 'a second reap finds nothing');
delete process.env.AXF_WORKERS_ALIVE;
rmSync(join(W, 'worker-state.json'));

console.log('live sessions');
ok(X.liveSessions(() => ({ status: 0, stdout: 'a\nb\n' })).size === 2, 'tmux answers: its sessions');
ok(X.liveSessions(() => ({ status: 1, stdout: '', stderr: 'no server running on /tmp/tmux-0/default\n' })).size === 0, 'no tmux server = no session alive (was: unknown, so every unclosed run counted as running)');
ok(X.liveSessions(() => ({ status: 1, stdout: '', stderr: 'error connecting to /tmp/tmux-0/default (No such file or directory)\n' })).size === 0, 'no socket = no session alive');
ok(X.liveSessions(() => ({ error: new Error('ENOENT') })) === null, 'no tmux binary = unknown');

console.log('config: rules, API workers, spend caps');
const cli = (...a) => spawnSync(process.execPath, [join(HERE, 'claude-workers.mjs'), ...a], { env: process.env, encoding: 'utf8' });
writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA }));
ok(cli('api', 'add', 'keyonly', '--label', 'Hulu API', '--daily', '10', '--weekly', '50').status === 0, 'an API worker slot with caps');
ok(cli('api', 'add', 'other', '--label', 'X').status === 2, 'an API worker without caps is refused (raising a cap is Brett\'s)');
ok(cli('api', 'caps', 'keyonly', '--daily', '20').status === 2 && /Brett's own click/.test(cli('api', 'caps', 'keyonly', '--daily', '20').stderr), 'a session can not raise a cap');
ok(cli('api', 'caps', 'keyonly', '--daily', '5').status === 0 && X.loadConfig(env).api.keyonly.dailyCapUsd === 5, 'but it can lower one');
ok(cli('rule', 'add', '--json', JSON.stringify({ name: 'Walkthroughs to API', to: 'api', when: { jobTypes: ['walkthrough'] } })).status === 0, 'rule add');
ok(cli('rule', 'add', '--json', JSON.stringify({ name: 'Urgent stays', to: 'subscription', when: { priorities: ['P0'] } }), '--at', '0').status === 0, 'rule add at the top');
ok(X.loadConfig(env).rules.map((r) => r.id).join() === 'urgent-stays,walkthroughs-to-api', 'order');
cli('rule', 'move', 'urgent-stays', 'down'); cli('rule', 'off', 'urgent-stays');
const rs = X.loadConfig(env).rules;
ok(rs[1].id === 'urgent-stays' && rs[1].enabled === false, 'move and switch off');
const t = JSON.parse(cli('test', '--job', JSON.stringify({ jobType: 'walkthrough', priority: 'P0' }), '--json').stdout);
ok(t.account === 'keyonly' && t.kind === 'api', `test-a-job preview: ${t.why}`);
ok(X.claim('k1', { jobType: 'walkthrough' }, {}, env, now).account === 'keyonly', 'a claim follows the rule');
X.release('k1', env);
events([{ event: 'session-login', session: 'k0', name: 'w', account: 'keyonly', at: new Date(now - 3600e3).toISOString() }, { event: 'session-end', session: 'k0', account: 'keyonly', exit: 0, costUsd: 5, at: new Date(now - 1800e3).toISOString() }]);
const capped = X.status(env, now);
ok(capped.accounts.find((a) => a.name === 'keyonly').spend.state === 'capped' && capped.alerts.some((a) => a.level === 'error'), 'at its cap: capped, with an alert');
ok(X.claim('k2', { jobType: 'walkthrough' }, {}, env, now).kind === 'subscription', 'a capped API account takes nothing more');
X.release('k2', env); rmSync(join(HD, 'events.jsonl'));
ok(cli('rule', 'remove', 'walkthroughs-to-api').status === 0 && cli('rule', 'remove', 'nope').status === 2, 'rule remove');
ok(cli('worker', 'w1', 'off').status === 0 && X.loadConfig(env).excluded.includes('w1') && X.route({}, env, now) !== 'w1', 'Stop worker');
ok(cli('worker', 'keyonly', 'on').status === 2, 'an API key is not made a worker that way');
ok(cli('set', 'building', '4').status === 0 && X.loadConfig(env).limits.building === 4, 'set building');
setWorkers(['w1', 'w2']);

console.log('ledger');
const ev = [
  { event: 'session-start', session: 's1', name: 'b1' },
  { event: 'session-login', session: 's1', name: 'b1', agent: 'R', model: 'opus', account: 'w1', at: '2026-11-07T10:00:00Z' },
  { event: 'session-part', session: 's1', account: 'w1', costUsd: 2, at: '2026-11-07T10:30:00Z' },
  { event: 'session-login', session: 's1', name: 'b1', agent: 'R', model: 'opus', account: 'w2', at: '2026-11-07T10:31:00Z' },
  { event: 'session-end', session: 's1', account: 'w2', exit: 0, costUsd: 3.5, at: '2026-11-07T11:00:00Z' },
  { event: 'session-login', session: 's2', name: 'b2', account: 'w2', at: '2026-11-07T11:30:00Z' },
  { event: 'session-login', session: 'gone', name: 'b3', account: 'w1', at: '2026-11-01T11:30:00Z' },
];
const led = X.ledger(ev, { cost: () => 1, alive: new Set(['s2']) });
ok(led.w1.runs[0].costUsd === 2 && led.w2.runs[0].costUsd === 1.5, 'a run that moved is booked on each account for what it cost there');
ok(led.w2.running.join() === 's2' && led.w1.running.length === 0, 'running = still alive; a dead session never holds a worker');
events(ev);
ok(X.noteFor('s1', env) === 'Worker accounts: w1: 1 run, $2.00; w2: 1 run, $1.50', 'the note for the build');
const s1 = X.status(env, now).accounts.find((a) => a.name === 'w1');
ok(s1.costToday === 2 && s1.runsToday === 1 && s1.recent[0].name === 'b1', 'cost and runs per account');
ok(X.status(env, now).accounts.find((a) => a.name === 'w3').email === 'w3@example.com', 'email from the account\'s own folder');

console.log('account mode (one / multi), the named account first, the 30-minute recheck');
{
  // a clean slate for this block; everything it touches is put back at the end
  const keep = ['workers.json', 'worker-state.json'].map((f) => [join(W, f), read(join(W, f))]);
  const keepEvents = read(join(HD, 'events.jsonl'));
  const SF = join(tmp, 'claude-settings.json');
  const envM = { ...env, AXF_CLAUDE_SETTINGS_FILE: SF, AXF_WORKERS_ALIVE: 'm1,m2,m3' };
  const settings = (values) => writeFileSync(SF, JSON.stringify({ values }));
  const clear = () => writeFileSync(join(W, 'worker-state.json'), JSON.stringify({ limits: {}, claims: {}, usage: {} }));
  const MIN = 60e3; const HOURS = 3600e3;
  writeFileSync(join(HD, 'events.jsonl'), ''); setWorkers(['w1', 'w2', 'w3']); clear();

  // no settings document, or a value it does not know: multi, routed as before
  ok(X.accountsPolicy(envM).mode === 'multi' && X.accountsPolicy(envM).account === '', 'no settings = multi mode, no account');
  settings({ 'accounts.mode': 'several', 'accounts.account': '../evil' });
  ok(X.accountsPolicy(envM).mode === 'multi' && X.accountsPolicy(envM).account === '', 'an unknown mode or a bad name = multi, no account');
  const sM = X.status(envM, now);
  ok(sM.mode === 'multi' && sM.oneAccount === '' && sM.nextRecheck === null && sM.recheckMinutes === 30, 'status: multi mode, nothing to recheck');
  ok(X.route({}, envM, now) === 'w1', 'multi mode routes as before');
  ok(/^mode\s+multi account · no account is out \(every 30 min\)$/.test(X.statusLines(sM)[0]), 'the status lines start with the mode');

  // one-account mode: the account Brett picked takes every job, and no other account takes over
  settings({ 'accounts.mode': 'one', 'accounts.account': 'w2' });
  const sO = X.status(envM, now);
  ok(sO.mode === 'one' && sO.oneAccount === 'w2' && sO.buildAccount === 'w2' && sO.accounts.every((a) => a.buildPick === 'w2'), 'status: one-account mode and the pick');
  ok(/^mode\s+one account: w2 /.test(X.statusLines(sO)[0]), 'the mode line names the pick');
  ok(X.route({}, envM, now) === 'w2', 'one-account mode: the picked account');
  ok(X.route({ prefer: 'w3' }, envM, now) === 'w2', 'one-account mode: another named account does not win');
  ok(X.preview({}, {}, envM, now).mode === 'one', 'the decision carries the mode');
  X.markLimit('w2', { kind: 'usage', until: now + 5 * HOURS }, envM, now);
  ok(X.route({}, envM, now + MIN) === '', 'one-account mode: the pick is out = no account, never another one');
  clear();
  // no pick in the settings: the one build account, else the console's own account
  settings({ 'accounts.mode': 'one' });
  ok(X.status(envM, now).oneAccount === 'console' && X.route({}, envM, now) === 'console', 'one-account mode, no pick: the console\'s account');
  X.setBuildAccount('w3', envM);
  ok(X.status(envM, now).oneAccount === 'w3' && X.route({}, envM, now) === 'w3', 'one-account mode, no pick: the one build account');
  X.setBuildAccount('off', envM);

  // multi mode: the account Brett names goes first, when it can start the job now
  settings({ 'accounts.mode': 'multi', 'accounts.account': 'w2' });
  ok(X.status(envM, now).named === 'w2' && X.route({}, envM, now) === 'w2', 'multi mode: the account named in the settings goes first');
  ok(X.route({ prefer: 'w3' }, envM, now) === 'w3', 'the account named for this job goes before that');
  const dN = X.preview({}, { prefer: 'w3' }, envM, now);
  ok(dN.named === 'w3' && /account Brett named/.test(dN.why) && dN.mode === 'multi', 'the decision says it was named');
  ok(X.route({ exclude: ['w2'] }, envM, now) === 'w1', 'a named account that is excluded: the normal routing');
  X.markLimit('w2', { kind: 'usage', until: now + 5 * HOURS }, envM, now);
  const dOut = X.preview({}, {}, envM, now + MIN);
  ok(dOut.account === 'w1' && /w2 was tried first/.test(dOut.why), 'a named account that is out: tried first, then the normal routing');
  clear(); settings({ 'accounts.mode': 'multi' });

  // an account that is out is rechecked every 30 minutes
  X.markLimit('w1', { kind: 'usage', until: now + 5 * HOURS }, envM, now);
  const sR = X.status(envM, now + 10 * MIN);
  ok(sR.nextRecheck?.account === 'w1' && sR.nextRecheck.at === new Date(now + 30 * MIN).toISOString() && sR.nextRecheck.due === false, 'status: the next recheck, 30 minutes after it went out');
  ok(/next recheck w1 /.test(X.statusLines(sR)[0]) && X.statusLines(sR).some((l) => /w1.* · out until .* · recheck /.test(l)), 'the status lines show the recheck');
  ok(X.route({}, envM, now + 10 * MIN) === 'w2', 'before the recheck: the account stays out');
  ok(X.status(envM, now + 31 * MIN).nextRecheck.due === true, 'status: the recheck is due');
  const dR = X.preview({}, {}, envM, now + 31 * MIN);
  ok(dR.account === 'w1' && dR.recheck === true && /30-minute recheck/.test(dR.why), 'recheck due: one job tries the account again');
  ok(X.claim('m1', {}, {}, envM, now + 31 * MIN).account === 'w1', 'a claim takes the recheck');
  ok(X.claim('m2', {}, {}, envM, now + 32 * MIN).account === 'w2', 'only one job per recheck: the next one goes elsewhere');
  ok(X.status(envM, now + 32 * MIN).nextRecheck.at === new Date(now + 61 * MIN).toISOString(), 'the next recheck is 30 minutes after that try');
  X.release('m1', envM); X.release('m2', envM);
  ok(X.route({}, envM, now + 62 * MIN) === 'w1', 'still out half an hour later: rechecked again');
  // the recheck run hit the limit again: out afresh, the clock starts over
  X.markLimit('w1', { kind: 'usage', until: now + 5 * HOURS }, envM, now + 62 * MIN);
  ok(X.route({}, envM, now + 70 * MIN) === 'w2' && X.status(envM, now + 70 * MIN).nextRecheck.at === new Date(now + 92 * MIN).toISOString(), 'a recheck that hits the limit again: out afresh');
  // the recheck run ended with usage left: the limit goes
  ok(X.claim('m3', {}, {}, envM, now + 93 * MIN).account === 'w1', 'the next recheck');
  X.recordUsage('w1', { utilization: 0.4, window: 'five_hour', resetsAt: now + 4 * HOURS, status: 'allowed' }, envM, now + 95 * MIN);
  X.release('m3', envM);
  const sBack = X.status(envM, now + 96 * MIN);
  ok(!sBack.accounts.find((a) => a.name === 'w1').limited && sBack.nextRecheck === null && X.route({}, envM, now + 96 * MIN) === 'w1', 'a recheck that ran with usage left: the account is back');
  // a recheck never runs past the limit's own end
  X.markLimit('w1', { kind: 'usage', until: now + 10 * MIN }, envM, now);
  ok(X.status(envM, now + MIN).nextRecheck.at === new Date(now + 10 * MIN).toISOString(), 'a limit that ends sooner: the recheck is its end');
  clear();
  // one-account mode rechecks its pick the same way
  settings({ 'accounts.mode': 'one', 'accounts.account': 'w2' });
  X.markLimit('w2', { kind: 'usage', until: now + 5 * HOURS }, envM, now);
  ok(X.route({}, envM, now + 29 * MIN) === '' && X.route({}, envM, now + 30 * MIN) === 'w2', 'one-account mode: the pick is rechecked after 30 minutes');

  // the CLI: route --account, status and mode
  const cliM = (...a) => spawnSync(process.execPath, [join(HERE, 'claude-workers.mjs'), ...a], { env: envM, encoding: 'utf8' });
  clear(); settings({ 'accounts.mode': 'multi' });
  ok(cliM('route', '--account', 'w3').stdout.trim() === 'w3' && cliM('route').stdout.trim() === 'w1', 'CLI: route --account tries that account first');
  settings({ 'accounts.mode': 'one', 'accounts.account': 'w2' });
  ok(cliM('route', '--account', 'w3').stdout.trim() === 'w2', 'CLI: one-account mode routes to the pick');
  ok(/^mode\s+one account: w2 · no account is out/.test(cliM('status').stdout), 'CLI: status shows the mode and the recheck');
  const mJ = JSON.parse(cliM('mode', '--json').stdout);
  ok(mJ.mode === 'one' && mJ.oneAccount === 'w2' && mJ.nextRecheck === null && mJ.recheckMinutes === 30, 'CLI: mode --json');
  ok(JSON.parse(cliM('status', '--json').stdout).mode === 'one', 'CLI: status --json carries the mode');

  for (const [f, text] of keep) { if (text) writeFileSync(f, text); else rmSync(f, { force: true }); }
  writeFileSync(join(HD, 'events.jsonl'), keepEvents);
}

console.log('remove');
ok(/is the console's account/.test((() => { try { X.remove('console', env, now); } catch (e) { return e.message; } return ''; })()), 'never the console\'s account');
const to = X.remove('w3', env, now);
ok(!existsSync(join(A, 'w3')) && existsSync(join(to, '.credentials.json')), 'moved aside, nothing deleted');
ok(!X.status(env, now).accounts.some((a) => a.name === 'w3'), 'gone from the list');
ok(spawnSync(process.execPath, [join(HERE, 'claude-workers.mjs'), 'signin', '../evil'], { env, encoding: 'utf8' }).status === 2, 'a bad name is refused');

const hasTmux = spawnSync('tmux', ['-V']).status === 0;
if (hasTmux) {
  console.log('end to end (claude-headless.sh, fake claude)');
  rmSync(join(HD, 'events.jsonl'));
  const home = join(tmp, 'home'); const bin = join(home, '.local', 'bin'); mkdirSync(bin, { recursive: true });
  const sock = join(tmp, 'tmux'); mkdirSync(sock);
  // first account limited, the next one finishes; records the login each attempt ran on
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
who="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.CLAUDE_CONFIG_DIR+"/.credentials.json")).claudeAiOauth.accessToken)')"
echo "$who" >> "$PWD/attempts"
if [ "$who" = "fake-w1" ]; then echo "You've hit your limit · resets 3pm (UTC)"; exit 1; fi
echo finished
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const runEnv = { ...env, HOME: home, PATH: `${bin}:${process.env.PATH}`, TMUX_TMPDIR: sock, AXF_SLOTS: 'off', AXF_AGENT_BOOK: 'off', AXF_WATCH_LIVE: 'off', AXF_LOOK_GATE: 'off', AXF_ORIGIN: 'off', AXF_LOGIN_NOTE: 'off', AXF_TOKEN: '' };
  for (const k of ['TMUX', 'CLAUDE_CONFIG_DIR', 'AXF_AGENT', 'AXF_AGENT_NAME', 'AXF_AGENT_BOOKED', 'AXF_SESSION', 'AXHUB_TOKEN', 'AXF_CLAUDE_ACCOUNT', 'AXF_MODEL', 'AXF_DISPATCH_TOKEN', 'AXF_BUILD_ID', 'AXF_BRIEF_ONLY_RUN', 'AXF_PRIORITY', 'AXF_SURFACE']) delete runEnv[k];
  const w = join(tmp, 'build'); mkdirSync(w); writeFileSync(join(w, 'brief.md'), 'Do the thing.\n');
  setWorkers(['w1', 'w2']);
  const r = spawnSync('bash', [join(HERE, 'claude-headless.sh'), '--name', 'job', '--brief', 'brief.md', '--log', 'run.log', '--'], { cwd: w, env: runEnv, encoding: 'utf8', timeout: 30_000 });
  ok(/started/.test(r.stdout), `the launcher starts it: ${r.stdout}${r.stderr}`.slice(0, 200));
  ok(await until(() => /session-end/.test(read(join(HD, 'events.jsonl')))), 'the run ends');
  ok(read(join(w, 'attempts')).trim().split('\n').join() === 'fake-w1,fake-w2', 'first worker, then the next one after its limit');
  ok(read(join(A, '.active')).trim() === 'console', 'the console\'s account never changed');
  ok(read(join(SH, '.credentials.json')) === creds('console'), 'nor the live login');
  const out = X.status(env).accounts;
  ok(out.find((a) => a.name === 'w1').limited?.kind === 'usage', 'the worker that hit its limit is out');
  const lines = read(join(HD, 'events.jsonl')).split('\n').filter(Boolean).map((x) => JSON.parse(x));
  ok(lines.filter((e) => e.event === 'session-login').map((e) => e.account).join() === 'w1,w2', 'each login is recorded');
  ok(lines.some((e) => e.event === 'session-part' && e.account === 'w1'), 'the move is recorded');
  ok(!/fake-w|fake-console/.test(read(join(HD, 'events.jsonl'))), 'no credential in the events or the log');
  // one build account: an explicit --account for another login runs on the pick instead
  X.setBuildAccount('w2', env);
  const w2d = join(tmp, 'build2'); mkdirSync(w2d); writeFileSync(join(w2d, 'brief.md'), 'Do the other thing.\n');
  const ends = () => read(join(HD, 'events.jsonl')).split('\n').filter((x) => /session-end/.test(x)).length;
  const r2 = spawnSync('bash', [join(HERE, 'claude-headless.sh'), '--name', 'job2', '--account', 'w1', '--brief', 'brief.md', '--log', 'run.log', '--'], { cwd: w2d, env: runEnv, encoding: 'utf8', timeout: 30_000 });
  ok(/started/.test(r2.stdout), 'one build account: the launcher starts it');
  ok(await until(() => ends() >= 2, 60_000), 'and the run ends');
  ok(read(join(w2d, 'attempts')).trim() === 'fake-w2', '--account w1 ran on the one build account w2');
  ok(/w1 is off for builds: this run uses the one build account, w2/.test(read(join(w2d, 'run.log'))), 'the log says why');
  X.setBuildAccount('off', env);
  spawnSync('tmux', ['kill-server'], { env: runEnv });
} else console.log('(tmux missing: skipped the end-to-end checks)');

rmSync(tmp, { recursive: true, force: true });
console.log(`✓ claude-workers: ${passed} checks passed`);
