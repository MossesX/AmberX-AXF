#!/usr/bin/env node
/**
 * account-switch@1 on the host: `claude-workers.mjs switch` against saved accounts in a temp folder. The from-account is
 * benched until its reset, the pick has the job's model, subscriptions go before API accounts, an API account needs
 * the overflow setting, and a job with nowhere to go waits (exit 6) with one waiting record.
 *
 *   node deploy/account-switch.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.AXF_LOGIN_NOTIFY ??= 'off'; process.env.AXF_LOGIN_VERIFY ??= 'off'; process.env.AXF_CREW_SAY ??= 'off';
process.env.AXF_ACCOUNT_NOTIFY ??= 'off';   // switch and wait notifications never reach the real phone

const HERE = dirname(fileURLToPath(import.meta.url));
let passed = 0;
const ok = (v, what) => { if (!v) { console.error(`✗ ${what}`); process.exit(1); } passed += 1; console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);

const tmp = mkdtempSync(join(tmpdir(), 'axf-account-switch-test-'));
const A = join(tmp, 'accounts'); const SH = join(tmp, 'claude-home'); const W = join(tmp, 'workers'); const HD = join(tmp, 'headless'); const SW = join(tmp, 'switches');
for (const d of [SH, W, HD]) mkdirSync(d, { recursive: true });
const creds = (s) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-${s}`, refreshToken: `fake-${s}-r` } });
for (const n of ['console', 'w1', 'w2', 'w3']) { mkdirSync(join(A, n), { recursive: true }); writeFileSync(join(A, n, '.credentials.json'), creds(n)); }
mkdirSync(join(A, 'key1'), { recursive: true }); writeFileSync(join(A, 'key1', 'apikey'), 'fake-api-key');
writeFileSync(join(A, '.active'), 'console\n');
writeFileSync(join(SH, '.credentials.json'), creds('console'));
const ENV = { AXF_CLAUDE_ACCOUNTS: A, AXF_CLAUDE_HOME: SH, AXF_CLAUDE_GLOBAL: join(tmp, 'g.json'), AXF_CLAUDE_SEEN: join(W, 'seen.json'), AXF_CLAUDE_WORKERS: W, AXF_HEADLESS_DIR: HD,
  AXF_ACCOUNT_SWITCH_DIR: SW, AXF_WORKERS_ALIVE: '', AXF_DATA_DIR: 'off' };
Object.assign(process.env, ENV);
const X = await import('./claude-workers.mjs');
const S = await import('./account-switch.mjs');
const env = { ...process.env };
const config = (c) => writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, ...c }));
const clear = () => { rmSync(join(W, 'worker-state.json'), { force: true }); rmSync(SW, { recursive: true, force: true }); };
const now = Date.parse('2026-11-30T10:00:00Z');
const WEEKLY = "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)";
const cli = (...args) => { const r = spawnSync('node', [join(HERE, 'claude-workers.mjs'), ...args], { encoding: 'utf8', env }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }; };
const records = () => { try { return readdirSync(SW).map((f) => JSON.parse(readFileSync(join(SW, f), 'utf8'))); } catch { return []; } };

console.log('the roster');
config({ workers: ['w2', 'w1'], excluded: ['w3'], perAccount: { w1: { models: ['Opus'] } }, api: { key1: { label: 'Key', enabled: true, dailyCapUsd: 5, weeklyCapUsd: 20 } } });
eq(S.rosterFor(env, now).map((a) => `${a.name}:${a.kind}:${a.enabled ? 'on' : 'off'}:${a.models.join('+') || 'any'}`),
  ['w2:subscription:on:any', 'w1:subscription:on:opus', 'w3:subscription:off:any', 'console:subscription:on:any', 'key1:api:on:any'], 'workers in their order, the console\'s account, then API accounts; a stopped worker is off');
ok(S.overflowOn(env) === false, 'API overflow is off by default');

console.log('a switch');
let r = S.switchJob({ job: 'axf-demo', build: 'demo', step: 's3', from: 'w2', model: 'Fable', why: 'usage-limit', text: WEEKLY, session: 'axf-demo' }, env, now);
eq([r.to, r.kind], ['console', 'subscription'], 'fable job: w1 only has opus, so the console\'s account takes over');
eq([r.record.$axf, r.record.outcome, r.record.from, r.record.to, r.record.model, r.record.why, r.record.jobKind, r.record.build, r.record.step, r.record.resetAt], ['account-switch@1', 'switched', 'w2', 'console', 'fable', 'usage-limit', 'build-step', 'demo', 's3', '2026-12-01T03:00:00.000Z'], 'the record');
ok(r.record.detail === WEEKLY && /^sw-20261130T100000-axf-demo-[0-9a-f]{4}$/.test(r.record.id), 'the matched line and the id');
eq(records().length, 1, 'one record in the log');
const st = X.status(env, now);
eq(st.accounts.find((a) => a.name === 'w2').limited?.until, '2026-12-01T03:00:00.000Z', 'the from-account is out until its reset');
eq(JSON.parse(readFileSync(join(W, 'worker-state.json'), 'utf8')).claims['axf-demo']?.account, 'console', 'the session\'s claim moved with the job');

console.log('the same model, always');
clear();
r = S.switchJob({ job: 'axf-opus', from: 'w2', model: 'opus', why: 'usage-limit', text: WEEKLY }, env, now);
eq(r.to, 'w1', 'opus job: the opus-only worker is next');
clear(); config({ workers: ['w2', 'w1'], excluded: ['w3', 'console'], interactiveTakesJobs: false, perAccount: { w1: { models: ['opus'] } } });
r = S.switchJob({ job: 'axf-demo', build: 'demo', from: 'w2', model: 'fable', why: 'usage-limit', text: WEEKLY }, env, now);
eq([r.to, r.wait?.reason, r.record.outcome, r.record.to, r.record.model, r.record.waitReason, r.record.retryAt], [undefined, 'model-unavailable', 'waiting', '', 'fable', 'model-unavailable', '2026-12-01T03:00:00.000Z'], 'only an opus account is left: the fable job waits, it is never moved to opus');
r = S.switchJob({ job: 'axf-demo', build: 'demo', from: 'w2', model: 'fable', why: 'usage-limit', text: WEEKLY }, env, now + 60e3);
eq([records().length, r.record.at], [1, '2026-11-30T10:00:00.000Z'], 'a job that waits again keeps its one record and its start time');

console.log('API overflow');
clear(); config({ workers: ['w2'], excluded: ['w1', 'w3'], interactiveTakesJobs: false, api: { key1: { label: 'Key', enabled: true, dailyCapUsd: 5, weeklyCapUsd: 20 } } });
r = S.switchJob({ job: 'fix-demo-1', jobKind: 'lander-fix', build: 'demo', from: 'w2', model: 'fable', why: 'usage-limit', text: WEEKLY, by: 'lander' }, env, now);
eq([r.wait?.reason, r.record.overflow, r.record.jobKind, r.record.by], ['api-only', false, 'lander-fix', 'lander'], 'overflow off: an API account is not used, the job waits');
ok(S.setOverflow(true, env) === true && S.overflowOn(env) === true, 'overflow switched on');
r = S.switchJob({ job: 'fix-demo-1', jobKind: 'lander-fix', build: 'demo', from: 'w2', model: 'fable', why: 'usage-limit', text: WEEKLY, by: 'lander' }, env, now + 120e3);
eq([r.to, r.kind, r.record.overflow], ['key1', 'api', true], 'overflow on: the API account takes over');
eq(records().map((x) => x.outcome).sort(), ['resumed', 'switched'], 'the waiting record is closed as resumed');
eq(records().find((x) => x.outcome === 'resumed').resumedOn, 'key1', 'and says where it resumed');
S.setOverflow(false, env);

console.log('credits, and a limit for one model');
clear(); config({ workers: ['w1', 'w2'], excluded: ['w3'] });
r = S.switchJob({ job: 'split-1', jobKind: 'split', from: 'w1', model: 'opus', text: 'API Error: 400 Your credit balance is too low to access the Anthropic API' }, env, now);
eq([r.to, r.record.why], ['w2', 'credits'], 'the reason is read from the run\'s tail when --why is not given');
clear();
r = S.switchJob({ job: 'axf-demo', from: 'w1', model: 'fable', text: "You've hit your Fable limit ∙ resets Dec 2, 9am (UTC)" }, env, now);
eq(X.status(env, now).accounts.find((a) => a.name === 'w1').limited?.models, ['fable'], 'a Fable-only limit benches the account for Fable only');
eq(X.preview({ model: 'opus' }, {}, env, now).account, 'w1', 'an opus job still routes to it');
ok(X.preview({ model: 'fable' }, {}, env, now).account !== 'w1', 'a fable job does not');
r = S.switchJob({ job: 'axf-other', from: 'w2', model: 'opus', why: 'usage-limit', text: WEEKLY }, env, now);
eq(r.to, 'w1', 'and an opus job can switch onto it');

console.log('the command');
clear();
let c = cli('switch', 'axf-demo', '--from', 'w1', '--model', 'fable', '--why', 'usage-limit', '--detail', WEEKLY, '--build', 'demo');
eq([c.code, c.out], [0, 'w2'], 'prints the new account');
c = cli('switch', 'axf-demo', '--from', 'w2', '--model', 'fable', '--why', 'usage-limit', '--detail', WEEKLY, '--exclude', 'w1,console', '--json');
ok(c.code === 6 && JSON.parse(c.out).outcome === 'waiting', 'exit 6 and the waiting record with --json');
c = cli('switch', 'axf-demo', '--from', 'w2', '--model', 'fable', '--why', 'usage-limit', '--exclude', 'w1,console');
ok(c.code === 6 && /^wait all-tried \S+ /.test(c.out), `exit 6 and "wait <reason> <retryAt> <why>" (${c.out})`);
c = cli('switch', 'axf-demo', '--from', 'w1', '--why', 'usage-limit');
ok(c.code === 2 && /--model is required/.test(c.err), 'no model: refused, a switch never guesses one');
c = cli('switch', 'axf-demo', '--from', 'w1', '--model', 'fable', '--detail', 'Segmentation fault');
ok(c.code === 2 && /neither/.test(c.err), 'a run that shows no limit is refused');
c = cli('switch', '--from', 'w1', '--model', 'fable', '--why', 'credits');
ok(c.code === 2, 'no job id: refused');

console.log('the notifications (claude-accounts notify.json)');
clear();
const SINK = join(tmp, 'alerts.jsonl');
const nenv = { ...env, AXF_ACCOUNT_NOTIFY: 'on', AXF_ACCOUNT_NOTIFY_CMD: `cat >> '${SINK}'; echo >> '${SINK}'` };
const sent = () => { try { return readFileSync(SINK, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
let NOTIFY_FILE = '';
NOTIFY_FILE = join(HERE, '..', 'apps', 'console-web', 'plugins', 'claude-accounts', 'notify.json'); // axf-plugin:claude-accounts
const types = NOTIFY_FILE ? JSON.parse(readFileSync(NOTIFY_FILE, 'utf8')).types : [];
// without the claude-accounts plugin the alerts still go out; only their declared type is not checked
const typeOf = (a) => (NOTIFY_FILE ? types.find((t) => t.match.source === a.source && a.key.startsWith(t.match.keyPrefix))?.id : (a.key.includes(':switch:') ? 'account-switch-fyi' : 'account-wait-alert'));
r = S.switchJob({ job: 'axf-n', from: 'w1', model: 'fable', why: 'usage-limit', text: WEEKLY, build: 'demo' }, nenv, now);
eq([sent().length, typeOf(sent()[0]), sent()[0].meta.from, sent()[0].meta.to, sent()[0].meta.model], [1, 'account-switch-fyi', 'w1', r.to, 'fable'], 'one FYI per switch, declared in notify.json, with from, to and model');
r = S.switchJob({ job: 'axf-n', from: r.to, model: 'fable', why: 'usage-limit', text: WEEKLY, exclude: ['w1', 'w2', 'console'] }, nenv, now);
eq([sent().length, typeOf(sent()[1]), sent()[1].meta.model, sent()[1].meta.waiting], [2, 'account-wait-alert', 'fable', 1], 'one wait alert when the job starts waiting');
S.switchJob({ job: 'axf-n', from: 'w2', model: 'fable', why: 'usage-limit', text: WEEKLY, exclude: ['w1', 'w2', 'console'] }, nenv, now);
eq(sent().length, 2, 'waiting again sends nothing new');

console.log('one credit checker: limitSeen');
clear(); config({ workers: ['w2', 'w1'] });
// everything that sees a limit hands it here: the classifier reads the text, the limit record keeps it
let seen = S.limitSeen({ account: 'w2', text: WEEKLY, by: 'watchdog' }, env, now);
eq([seen.marked, seen.kind, seen.limit.until, seen.by], [true, 'usage-limit', '2026-12-01T03:00:00.000Z', 'watchdog'], 'a usage limit marks the account out until the reset the message gives');
eq(X.status(env, now).accounts.find((a) => a.name === 'w2').limited?.until, '2026-12-01T03:00:00.000Z', 'the limit record (the one store) has it');
clear();
seen = S.limitSeen({ account: 'w1', text: 'Credit balance is too low' }, env, now);
eq([seen.marked, seen.kind], [true, 'credits'], 'out of credit is marked the same way');
clear();
seen = S.limitSeen({ account: 'w1', text: 'the build printed: check the usage limit docs\nAll tests passed' }, env, now);
eq([seen.marked, seen.kind, seen.limit], [false, 'none', null], 'words the classifier does not call a limit mark nothing');
ok(!X.status(env, now).accounts.find((a) => a.name === 'w1').limited, 'and the account keeps working');
seen = S.limitSeen({ account: 'w1', text: 'session log ended', why: 'usage-limit', by: 'recovery-watchdog' }, env, now);
eq([seen.marked, seen.kind], [true, 'usage-limit'], 'a caller that saw the limit itself says so (why)');
let threw = ''; try { S.limitSeen({ account: 'not a name', text: WEEKLY }, env, now); } catch (e) { threw = e.message; }
ok(/not an account name/.test(threw), 'a bad account name is refused');
// switchJob marks through the same entry: the record a switch leaves is the record limitSeen leaves
clear();
const viaSwitch = S.switchJob({ job: 'axf-one', from: 'w2', model: 'opus', why: 'usage-limit', text: WEEKLY }, env, now).record.resetAt;
const limA = JSON.parse(readFileSync(join(W, 'worker-state.json'), 'utf8')).limits.w2;
clear();
const limB = S.limitSeen({ account: 'w2', text: WEEKLY, why: 'usage-limit' }, env, now).limit;
eq([viaSwitch, limA.until, limA.reason], [limB.until, limB.until, limB.reason], 'a switch and a direct hand-in leave the same limit');
// the CLI's `limit --kind usage` goes through it too; a dead login stays the workers' own record
clear();
writeFileSync(join(tmp, 'run.log'), `${WEEKLY}\n`);
c = cli('limit', 'w1', '--kind', 'usage', '--log', join(tmp, 'run.log'));
ok(c.code === 0 && /^w1 out until /.test(c.out), `claude-workers.mjs limit --kind usage marks through limitSeen (${c.out || c.err})`);
c = cli('limit', 'w2', '--kind', 'auth', '--log', join(tmp, 'run.log'));
eq(JSON.parse(readFileSync(join(W, 'worker-state.json'), 'utf8')).limits.w2.kind, 'auth', 'a dead login is marked the workers\' way');

rmSync(tmp, { recursive: true, force: true });
console.log(`\naccount-switch (host): ${passed} checks passed`);
