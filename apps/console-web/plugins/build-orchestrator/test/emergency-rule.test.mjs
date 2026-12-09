#!/usr/bin/env node
/**
 * The emergency build rule (emergency-builds@1, ../emergency.mjs) on a scratch store, no dispatcher:
 *   - sending one: Brett's signed-in console only; the record says kind: emergency (when the store keeps it) and
 *     carries the tag and the slot grant;
 *   - 2 emergency slots, never more, whatever the setting says;
 *   - it holds the line like a fix: the next build in line is kept out, a fix build and another emergency build pass;
 *   - a failed one stops (on hold, no retry) and Brett is pinged once; it gives the line up.
 *   node apps/console-web/plugins/build-orchestrator/test/emergency-rule.test.mjs
 */
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-emergency-rule-'));
for (const k of ['AXF_APPROVER', 'AXF_APPROVER_VIA', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'AI_AGENT', 'AXF_SURFACE', 'AXF_SESSION', 'AXF_BUILD_ID', 'AXF_P2_EMERGENCY_SLOTS']) delete process.env[k];
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LIMIT: 'off', AXF_PIPELINE_CONSOLE: 'off',
  AXF_EMERGENCY_NOTIFY_CMD: `cat >> ${join(tmp, 'pings')}; echo >> ${join(tmp, 'pings')}`,
});
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const L = await import('../../../../../framework/cli/build-limit.mjs');
const C = await import('../../../../../framework/core/emergency-builds.mjs');
const E = await import('../emergency.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const add = (id, steps, more = {}) => BS.withStore((s) => { s.builds.push(core.normBuild({ ...P2.transition({ id, title: id, flow: P2.FLOW, steps: steps.map((x, i) => P2.transition({ id: `s${i + 1}`, model: 'Opus', estimate: '20 min', ...x }, 'pending', { kind: 'step', by: 'test' }).rec) }, 'pending', { by: 'test' }).rec, ...more })); return s; }, { by: 'test' });
const refused = (env, id = 'rush') => { try { E.send(id, { env }); return ''; } catch (e) { return `${e.code}:${e.message}`; } };
const pings = () => (existsSync(join(tmp, 'pings')) ? readFileSync(join(tmp, 'pings'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const BRETT = { AXF_APPROVER: 'Brett', AXF_APPROVER_VIA: 'console' };
const to = (id, ...path) => { for (const s of path) BS.setFlowStatus(id, s, { by: 'test' }); };
const stepTo = (id, step, ...path) => { for (const s of path) BS.setFlowStatus(id, s, { step, by: 'test' }); };

add('beta', [{ text: 'Waits its turn', files: ['b'] }]);
add('rush', [{ text: 'Hot fix one', files: ['r1'] }, { text: 'Hot fix two', files: ['r2'] }, { text: 'Hot fix three', files: ['r3'] }]);
add('rush2', [{ text: 'Second emergency', files: ['q'] }]);
add('fix-alpha-1', [{ text: 'Fix CI', files: ['f'] }], { fixFor: { build: 'alpha', attempt: 1, failedHead: 'a'.repeat(40), failedChecks: ['unit'] } });

console.log('sending one: Brett\'s signed-in console only');
ok(/^3:only Brett/.test(refused({})), 'a bare call is refused');
ok(/^3:only Brett/.test(refused({ ...BRETT, CLAUDECODE: '1' })), 'a Claude session is refused');
ok(/^3:only Brett/.test(refused({ AXF_APPROVER: 'Brett', AXF_APPROVER_VIA: 'axhub' })), 'an axHub approval is refused');
ok(/^2:no build/.test(refused(BRETT, 'nope')), 'no such build');
eq([C.isEmergency(get('rush')), L.loadEmergency()], [false, []], 'after every refusal: nothing on the build, no grant');
eq(E.startHold('beta').held, false, 'no emergency build: the line is free');

const sent = E.send('rush', { env: BRETT });
eq([sent.ok, sent.kind, sent.already, sent.emergency.by], [true, 'emergency', false, 'Brett'], 'Brett\'s console click sends it as kind: emergency');
ok(C.isEmergency(get('rush')) && P2.isEmergency(get('rush')), 'the store record is an emergency build for the rule and for the pipeline contract');
eq(get('rush').kind === 'emergency', sent.kindStored, 'kindStored says whether the store kept the kind');
console.log(`    (the builds store ${sent.kindStored ? 'keeps' : 'does not keep'} kind: emergency on the record)`);
eq(L.emergencyIds(), ['rush'], 'it holds the slot grant');
ok(get('rush').notes.some((x) => /Sent to emergency by Brett/.test(x.text)), 'the build says who sent it');
eq([E.send('rush', { env: BRETT }).already, get('rush').notes.filter((x) => /Sent to emergency/.test(x.text)).length], [true, 1], 'sending it twice changes nothing');

console.log('it holds the line like a fix');
let h = E.startHold('beta');
eq([h.held, h.by], [true, 'rush'], 'the next build in line is kept out, and told which build holds the line');
ok(h.reason.startsWith(C.LINE_HOLD), 'the wait line names the rule');
eq(E.startHold('fix-alpha-1').held, false, 'a fix build passes');
eq(E.startHold('rush2').held, true, 'a second build, not sent to emergency yet, waits like any other');
E.send('rush2', { env: BRETT });
eq(E.startHold('rush2').held, false, 'once it is an emergency build too, it passes');
eq(E.startHold('beta', { started: true }).held, false, 'a build that already has the place carries on');
eq(E.status().holder, 'rush', 'the oldest emergency build is the line holder');

console.log('2 emergency slots, never more');
eq(E.slotCap({}), 2, 'the default is 2');
eq([E.slotCap({ AXF_P2_EMERGENCY_SLOTS: '8' }), E.slotCap({ AXF_P2_EMERGENCY_SLOTS: '1' }), E.slotCap({ AXF_P2_EMERGENCY_SLOTS: '0' })], [2, 1, 0], 'a setting can lower it, nothing raises it');
L.saveLimit({ emergencySlots: 6 }, { by: 'test', owner: true });
eq(L.loadLimit().emergencySlots, 6, 'the host limit is set to 6 emergency slots');
eq(E.slotCap({}), 2, 'the host limit set to 6 is still 2 here');
to('rush', 'splitting', 'split', 'pulling-main', 'ready');
for (const s of ['s1', 's2', 's3']) stepTo('rush', s, 'ready');
to('rush2', 'splitting', 'split', 'pulling-main', 'ready'); stepTo('rush2', 's1', 'ready');
let sl = E.slots();
eq([sl.cap, sl.used, sl.launches.map((x) => `${x.build}/${x.step}`)], [2, 0, ['rush/s1', 'rush/s2']], 'three ready steps and a second emergency build: two go out, the oldest build first');
eq(sl.waits.map((x) => `${x.build}/${x.step}`), ['rush/s3', 'rush2/s1'], 'the rest wait for an emergency slot');
to('rush', 'sending', 'building'); stepTo('rush', 's1', 'sending', 'building');
sl = E.slots();
eq([sl.used, sl.free, sl.launches.length], [1, 1, 1], 'one session out: one slot left, one more launch');

console.log('a failed one stops and pings Brett');
eq(E.pass().stopped, [], 'nothing failed: the pass stops nothing');
eq(pings(), [], '... and pings nobody');
stepTo('rush', 's1', 'failed'); to('rush', 'failed');
eq([get('rush').status, E.status().verdict.due.some((d) => d.code === 'stop-and-ping' && d.build === 'rush')], ['failed', true], 'rush failed: the stop is owed');
const r = E.pass();
eq(r.stopped.map((x) => [x.id, x.pinged]), [['rush', true]], 'the pass stops it and the ping went out');
const R = get('rush');
eq([P2.isHeld(R), R.pipeline.heldBy, R.status], [true, C.STOPPED_BY, 'failed'], 'it is on hold by the rule and stays failed: the dispatcher works on nothing that is held');
ok(R.notes.some((x) => /stopped and Brett pinged/.test(x.text)), 'the build says so');
const p = pings();
eq([p.length, p[0]?.source, p[0]?.severity, p[0]?.meta?.build], [1, 'pipeline', 'error', 'rush'], 'one ping, as the orchestrator\'s "needs Brett" alert');
ok(String(p[0]?.key).startsWith('pipeline:escalated:emergency:rush:'), 'its key matches the push type that reaches the phone');
eq([E.pass().stopped, pings().length], [[], 1], 'a second pass: no second stop, no second ping');
eq(E.slots().launches.some((x) => x.build === 'rush'), false, 'no step of the stopped build goes out');
eq([E.status().holder, E.startHold('beta').by], ['rush2', 'rush2'], 'it gave the line up: the next emergency build holds it now');
eq(E.status().verdict.due.filter((d) => d.code === 'stop-and-ping'), [], 'nothing is owed any more');

console.log('a ping that does not go out leaves the stop standing');
stepTo('rush2', 's1', 'sending', 'building', 'failed'); to('rush2', 'sending', 'building', 'failed');
const r2 = E.pass({ alert: () => { throw new Error('console down'); } });
eq([r2.stopped.map((x) => [x.id, x.pinged]), C.isStopped(get('rush2'))], [[['rush2', false]], true], 'the stop is on record and the pass reports the ping as not sent');
eq([E.status().holder, E.startHold('beta').held], ['', false], 'every emergency build stopped: the line is free again');

console.log('clearing, and the grants of builds that are over');
eq(L.emergencyIds().sort(), ['rush', 'rush2'], 'a stopped build keeps its grant: Brett may release it');
eq([E.clear('rush2', { by: 'test' }).cleared, C.isEmergency(get('rush2')), get('rush2').kind, L.emergencyIds()], [true, false, 'build', ['rush']], 'clear: an ordinary build again, the grant gone');
eq(E.clear('beta', { by: 'test' }).cleared, false, 'clearing an ordinary build changes nothing');
BS.withStore((s) => { const b = s.builds.find((x) => x.id === 'rush'); b.deleted = true; return s; }, { by: 'test' });
eq([E.pass().revoked, L.emergencyIds()], [['rush'], []], 'the pass takes back the grant of a build that is gone');

console.log(failed ? `\n${failed} of ${n} failed` : `\nemergency rule: ${n} checks passed`);
process.exit(failed ? 1 : 0);
