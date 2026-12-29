#!/usr/bin/env node
/**
 * Pipeline 2.0: a session runs only for an open build (a build with a build ID that is not complete, archived, rejected
 * or deleted). Dec 3 2026: a build was archived from the CLI while the dispatcher was launching its step; the session
 * started anyway, ran under the archived build, and the expected-state watchdog had to stop it and block the dispatcher.
 *   - a build archived while the launcher runs: the session the launch started is ended at once, nothing else goes out
 *   - launchStep asks the store right before it starts anything: an archived or deleted build starts no session
 *   - archiving, deleting or cancelling a build whose steps are in their slots ends their sessions; an open build's stay
 *   - the full pass ends what is still up for a closed build (an archive made where tmux cannot be asked)
 *   node apps/console-web/plugins/build-orchestrator/test/p2-closed-build.test.mjs
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-p2closed-'));
const wt = join(tmp, 'wt'); mkdirSync(wt);
const killLog = join(tmp, 'kills.log');
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off', AXF_BUILD_LOCK_PIDS: 'off',
  AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_WATCHDOG2_DIR: join(tmp, 'wd2'), AXF_P2_SLOTS: '8', AXF_P2_ALIVE: '', AXF_P2_KILL_LOG: killLog, AXF_P2_DRAFT_PR: 'off',
  AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 8, running: 0, usageLeft: 1 }, { name: 'b', usable: true, free: 8, running: 0, usageLeft: 0.8 }]),
});
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const PL = await import('../pipeline.mjs'); // binds pipeline2.mjs
const F = await import('../pipeline2.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const send = (id) => BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: id, flow: P2.FLOW, steps: ['s1', 's2'].map((sid, i) => P2.transition({ id: sid, text: `Part ${i + 1}`, model: 'Opus', estimate: '5 min', files: [`apps/p${i + 1}`] }, 'pending', { kind: 'step', by: 'test' }).rec) }, 'pending', { by: 'test' }).rec)); return s; }, { by: 'test' });
const kills = () => (existsSync(killLog) ? readFileSync(killLog, 'utf8').split('\n').filter(Boolean) : []);
const alive = (...names) => { process.env.AXF_P2_ALIVE = names.join(','); };
const sessionOf = (b, st) => `axf-${b.id}--${st.id}--amy`;
const archive = (id) => PL.buildAction('archive', [id], { by: 'cli', why: 'refiled as a fresh copy' });

console.log('archived while its step is being launched: the session that launch started is ended, nothing else goes out');
send('race');
const calls = [];
const racing = (b, st) => {
  calls.push(st.id);
  const session = sessionOf(b, st);
  alive(session);
  eq(archive('race').refused, [], `the build is archived while ${st.id}'s launcher runs`);
  return { session, slot: '' };
};
let out;
for (let i = 0; i < 6 && !calls.length; i++) out = F.advance({ build: 'race', launch: racing });
eq(calls, ['s1'], 'one launch was under way when the build was archived');
eq(get('race').status, 'archived', 'the build is archived');
ok(kills().includes('axf-race--s1--amy'), 'the session started for the archived build is ended at once');
eq(out.launched, [], 'the pass reports no launch for it');
eq(out.stopped.map((x) => [x.id, x.step, x.session]), [['race', 's1', 'axf-race--s1--amy']], 'the pass says which session it stopped');
for (let i = 0; i < 3; i++) F.advance({ launch: racing });
eq(calls, ['s1'], 'later passes start nothing for the archived build');

console.log('launchStep asks the store right before it starts anything');
const launcher = join(tmp, 'launcher.sh'); const ran = join(tmp, 'launcher-ran');
writeFileSync(launcher, `#!/usr/bin/env bash\necho ran >> ${JSON.stringify(ran)}\necho "started axf-fake--s1--amy in $(pwd)"\n`);
send('gone');
for (let i = 0; i < 6 && !get('gone').steps[0].worktree; i++) F.advance({ build: 'gone', launch: () => { throw new Error('launcher exit 1: not yet') } });
const before = get('gone');
ok(!!before.steps[0].worktree && existsSync(before.steps[0].worktree), 'its step has a worktree');
eq(archive('gone').refused, [], 'the build is archived after the pass read it');
let err = null;
try { F.launchStep(before, before.steps[0], { account: 'a', model: 'Opus' }, { launcher }); } catch (e) { err = e; }
eq([err?.code, /gone is archived/.test(err?.message || '')], ['closed', true], 'launchStep refuses the archived build (code closed)');
ok(!existsSync(ran), 'the launcher was never run for it');
ok(F.closedWhy('gone') && /no build has the ID/.test(F.closedWhy('nobody') || ''), 'closedWhy: an archived build and an unknown ID may own no session');
send('open'); eq(F.closedWhy('open'), null, 'closedWhy: an open build may');

console.log('archive, delete and cancel end the sessions of steps in their slots; an open build keeps its own');
const building = (id) => { send(id); const made = [];
  for (let i = 0; i < 8 && made.length < 2; i++) F.advance({ build: id, launch: (b, st) => { const session = sessionOf(b, st); made.push(session); alive(...(process.env.AXF_P2_ALIVE || '').split(',').filter(Boolean), session); return { session, slot: '' }; } });
  return made; };
alive();
const before0 = kills().length;
const keepSessions = building('keep');
eq(get('keep').status, 'building', 'keep is building');
eq(get('keep').steps.map((x) => x.tmux), keepSessions, 'its steps carry their sessions');
BS.withStore((s) => { for (const id of ['arch', 'del', 'canc']) { const b = core.normBuild(structuredClone(s.builds.find((x) => x.id === 'keep'))); b.id = id; b.title = id; for (const st of b.steps) st.tmux = `axf-${id}--${st.id}--amy`; s.builds.push(b); } return s; }, { by: 'test' });
alive(...keepSessions, 'axf-arch--s1--amy', 'axf-arch--s2--amy', 'axf-del--s1--amy', 'axf-canc--s1--amy', 'axf-canc--s2--amy-120500', 'axf-other--thing');
eq(archive('arch').refused, [], 'a building Pipeline 2.0 build is archived');
eq(kills().slice(before0).sort(), ['axf-arch--s1--amy', 'axf-arch--s2--amy'], 'archive ends both of its step sessions, and only those');
eq(PL.buildAction('delete', ['del'], { by: 'cli' }).refused, [], 'a building Pipeline 2.0 build is deleted');
ok(kills().includes('axf-del--s1--amy'), 'delete ends its step session');
F.actBuild('canc', 'cancel', { by: 'test', why: 'not wanted' });
ok(kills().includes('axf-canc--s1--amy') && kills().includes('axf-canc--s2--amy-120500'), 'cancel ends its step sessions (a renamed one too)');
ok(/are stopped/.test(get('canc').notes.at(-1).text), 'the cancel note says the sessions are stopped');
ok(!kills().some((k) => keepSessions.includes(k) || k === 'axf-other--thing'), 'the open build\'s sessions and unrelated sessions are never touched');

console.log('the full pass ends what is still up for a closed build');
BS.withStore((s) => { const b = core.normBuild(structuredClone(s.builds.find((x) => x.id === 'keep'))); b.id = 'late'; b.title = 'late'; b.status = 'archived'; for (const st of b.steps) st.tmux = `axf-late--${st.id}--amy`; s.builds.push(b); return s; }, { by: 'test' });
alive(...keepSessions, 'axf-late--s1--amy');
const pass = F.advance({ launch: () => { throw new Error('launcher exit 1: nothing should go out') } });
eq(pass.stopped.map((x) => x.session), ['axf-late--s1--amy'], 'the pass stops the archived build\'s session');
ok(kills().includes('axf-late--s1--amy') && !kills().some((k) => keepSessions.includes(k)), 'and leaves the open build\'s alone');

console.log(`${failed ? 'FAIL' : 'ok'} p2-closed-build: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
