#!/usr/bin/env node
/**
 * emergency — the orchestrator's emergency build path (emergency-builds@1, framework/core/emergency-builds.mjs; build
 * rule 74, Brett, Dec 7 2026). The core says what the rule is; this module reads and writes for it.
 *
 * An emergency build
 *   - is `kind: 'emergency'` on its store record, with the tag `emergency: { at, by }` (send);
 *   - takes one of the 2 emergency slots, never more (slotCap: the host's `emergencySlots` setting can lower the
 *     number, nothing raises it; slots: who is out, which ready step gets a free one);
 *   - holds the line like a fix build: while it is live the next build in line does not take the active place
 *     (startHold is the check the dispatcher asks before it gives the place out);
 *   - stops when it fails: pass() puts it on hold (nothing retries it, no fix session is started), and Brett is
 *     pinged once (the orchestrator's "needs Brett" push, key pipeline:escalated:emergency:<build>:<attempt>).
 *
 * Only Brett sends a build to emergency, from his own signed-in console (framework/cli/emergency-builds.mjs
 * ownerFrom). Clearing is open to anyone: it removes a privilege.
 *
 *   node emergency.mjs status [--json]          the slots, the line holder, every live emergency build, what is owed
 *   node emergency.mjs pass [--json]            stop and ping for every failed emergency build; take back dead grants
 *   node emergency.mjs hold <build> [--json]    may this build take the active place now?
 *   node emergency.mjs send <build> [--json]    exit 0 sent · 3 refused (not Brett's console) · 2 bad build
 *   node emergency.mjs clear <build> [--json]   back to an ordinary build
 *
 * Environment: AXF_P2_EMERGENCY_SLOTS (the slot setting, tests), AXF_EMERGENCY_NOTIFY=off (no ping),
 * AXF_EMERGENCY_NOTIFY_CMD (a shell command that gets the alert JSON on stdin, tests), AXF_PIPELINE_CONSOLE (the
 * console container, `off` = none), AXF_CONSOLE_PORT, AXF_IN_CONSOLE + AXF_TOKEN (inside the console).
 */
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from '../../../../framework/core/emergency-builds.mjs';
import { findBuild, normBuild } from '../../../../framework/plan/builds-store-core.mjs';
import { loadStore, withStore } from '../../../../framework/cli/builds-store.mjs';
import { EmergencyRefused, ownerFrom } from '../../../../framework/cli/emergency-builds.mjs';
import { grantEmergency, loadEmergency, loadLimit, revokeEmergency } from '../../../../framework/cli/build-limit.mjs';

export { EmergencyRefused };
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const nowIso = () => new Date().toISOString();
const builds = (store) => (store?.builds ?? []).filter((b) => b && !b.deleted);

/**
 * Does the builds store keep `kind: 'emergency'` on a record? A store that only knows the kinds build and epic drops
 * it on every write; the build is then read by its tag, and pass() does not rewrite the kind on every tick.
 */
export const storeKeepsKind = () => { try { return normBuild({ id: 'kind-probe', title: 'kind-probe', kind: E.KIND })?.kind === E.KIND; } catch { return false; } };

/** The emergency slots on this host: the setting (AXF_P2_EMERGENCY_SLOTS, else build-limit's emergencySlots), never more than 2. */
export function slotCap(env = process.env) {
  if (env.AXF_P2_EMERGENCY_SLOTS !== undefined && env.AXF_P2_EMERGENCY_SLOTS !== '') return E.slotCap(env.AXF_P2_EMERGENCY_SLOTS);
  try { return E.slotCap(loadLimit().emergencySlots); } catch { return E.SLOTS; }
}

/** The slots now: { cap, used, free, over, running, launches, waits } (core slotPlan on the store). */
export const slots = ({ env = process.env, store = loadStore(), running = null } = {}) => E.slotPlan(builds(store), { cap: slotCap(env), running });

/** The rule's whole view, with the grants on file: { $axf, slots, holder, live, verdict, grants, kindStored }. */
export function status({ env = process.env, store = loadStore(), running = null } = {}) {
  let grants = []; try { grants = loadEmergency().map((g) => g.id); } catch { grants = []; }
  return { ...E.status(builds(store), { cap: slotCap(env), running }), grants, kindStored: storeKeepsKind() };
}

/**
 * May build `id` take the active place now? → { held, reason, by }. Held while an emergency build holds the line;
 * an emergency build, a fix build and a build that already has the place (`started`) pass.
 */
export function startHold(id, { store = loadStore(), started = false } = {}) {
  const b = findBuild(store, id);
  return b ? E.lineHold(b, builds(store), { started }) : { held: false, reason: '', by: '' };
}

/**
 * Send a build to emergency: `kind: 'emergency'` and the tag on its record, and the grant that puts its sessions in
 * the emergency slots. Brett's signed-in console only.
 * → { ok, id, kind, emergency: { at, by }, already, kindStored } · throws EmergencyRefused (3 not Brett, 2 the build can't go).
 * `kindStored` false = the builds store did not keep `kind` (it then reads the build by its tag).
 */
export function send(id, { env = process.env } = {}) {
  const who = ownerFrom(env);
  if (!who.ok) throw new EmergencyRefused(who.why, 3);
  const found = findBuild(loadStore(), id);
  const no = E.refusal(found);
  if (no) throw new EmergencyRefused(found ? no : `no build "${id}"`, 2);
  const m = E.mark({ by: who.by, at: nowIso() });
  let out = null;
  // the grant first: a build sent out without one would be refused by the hard limit
  grantEmergency(found.id, { by: who.by, owner: true });
  try {
    withStore((s) => {
      const b = findBuild(s, found.id);
      const why = E.refusal(b);
      if (why) throw new EmergencyRefused(why, 2);
      const already = E.isEmergency(b);
      const tag = E.normTag(b.emergency) ?? m.emergency;
      b.kind = E.KIND; b.emergency = tag;
      if (!already) b.notes = [...(b.notes ?? []), { text: `Sent to emergency by ${tag.by}: it holds the line, builds in the emergency slots (${E.SLOTS}, never more) and lands first. If it fails it stops and Brett is pinged.`, at: tag.at, by: tag.by }];
      out = { ok: true, id: b.id, kind: E.KIND, emergency: tag, already };
      return s;
    }, { by: who.by, action: 'emergency:send', note: found.id });
  } catch (e) { if (!E.isEmergency(findBuild(loadStore(), found.id))) revokeEmergency(found.id, { by: 'emergency' }); throw e; }
  return { ...out, kindStored: findBuild(loadStore(), found.id)?.kind === E.KIND };
}

/** Back to an ordinary build: the kind, the tag and the grant go. Sessions already out finish where they are. */
export function clear(id, { by = 'console' } = {}) {
  let cleared = false; let real = id;
  withStore((s) => {
    const b = findBuild(s, id);
    if (!b) return s;
    real = b.id;
    if (E.isEmergency(b)) {
      delete b.emergency; b.kind = 'build';
      b.notes = [...(b.notes ?? []), { text: `No longer an emergency build (${by}).`, at: nowIso(), by }];
      cleared = true;
    }
    return s;
  }, { by, action: 'emergency:clear', note: id });
  const revoked = revokeEmergency(real, { by });
  return { ok: true, id: real, cleared: cleared || revoked };
}

/**
 * Send one alert to the console's alert hub (axf.notify@1), which pushes it to Brett's phone. Never throws;
 * false = not sent.
 */
export function postAlert(alert, env = process.env) {
  if (env.AXF_EMERGENCY_NOTIFY === 'off') return false;
  const body = JSON.stringify(alert);
  try {
    if (env.AXF_EMERGENCY_NOTIFY_CMD) { const r = spawnSync('sh', ['-c', env.AXF_EMERGENCY_NOTIFY_CMD], { input: body, timeout: 20e3 }); return !r.error && r.status === 0; }
    const curl = `curl -s -f -m 10 -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${Number(env.AXF_CONSOLE_PORT) || 7090}/api/alerts" >/dev/null`;
    if (env.AXF_IN_CONSOLE === '1') { const r = spawnSync('sh', ['-c', curl], { input: body, timeout: 20e3, env }); return !r.error && r.status === 0; }
    const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
    if (name === 'off') return false;
    const r = spawnSync('docker', ['exec', '-i', name, 'sh', '-c', curl], { input: body, timeout: 20e3 });
    return !r.error && r.status === 0;
  } catch { return false; }
}

/**
 * The stop of one failed emergency build, under the store lock: on hold by the rule, with the note. → the core's
 * onFailure result when this call wrote the stop, null when there was nothing to stop (not failed, already stopped).
 */
export function stop(id, { why = '', at = nowIso() } = {}) {
  let f = null;
  withStore((s) => {
    const b = findBuild(s, id);
    f = E.onFailure(b, { at, why });
    if (!f) return s;
    b.pipeline = { ...(b.pipeline ?? {}), ...f.hold };
    b.notes = [...(b.notes ?? []), f.note];
    return s;
  }, { by: E.STOPPED_BY, action: 'emergency:stop', note: id });
  return f;
}

/**
 * One pass of the rule (the dispatcher's tick, or by hand):
 *   - every failed emergency build is stopped (on hold) and Brett is pinged, once per failure;
 *   - a build that carries the tag without `kind: 'emergency'` gets the kind (when the store keeps it: storeKeepsKind);
 *   - a grant whose build is no longer a live emergency build is taken back.
 * `alert(a)` sends the ping (default postAlert). A ping that did not go out is reported (`pinged: false`), and the
 * stop stands: the build shows as on hold with the reason either way.
 * → { stopped: [{ id, pinged, key, why }], kinds: [id], revoked: [id], holder, slots, verdict }
 */
export function pass({ env = process.env, alert = null } = {}) {
  const sendAlert = alert ?? ((a) => postAlert(a, env));
  const out = { stopped: [], kinds: [], revoked: [] };
  for (const b of E.liveBuilds(builds(loadStore())).filter((x) => E.hasFailed(x) && !E.isStopped(x))) {
    const f = stop(b.id);
    if (!f) continue;
    let pinged = false; try { pinged = !!sendAlert(f.ping); } catch { pinged = false; }
    out.stopped.push({ id: f.id, pinged, key: f.ping.key, why: f.hold.heldWhy });
  }
  const untyped = E.liveBuilds(builds(loadStore())).filter((b) => b.kind !== E.KIND).map((b) => b.id);
  if (untyped.length && storeKeepsKind()) {
    withStore((s) => { for (const id of untyped) { const b = findBuild(s, id); if (b && E.isEmergency(b)) b.kind = E.KIND; } return s; }, { by: E.STOPPED_BY, action: 'emergency:kind', note: untyped.join(',').slice(0, 200) });
    const after = loadStore();
    out.kinds = untyped.filter((id) => findBuild(after, id)?.kind === E.KIND);
  }
  const live = new Set(E.liveBuilds(builds(loadStore())).map((b) => b.id));
  try { for (const g of loadEmergency()) if (!live.has(g.id) && revokeEmergency(g.id, { by: 'orchestrator' })) out.revoked.push(g.id); } catch { /* no grants file on this host */ }
  const st = status({ env });
  return { ...out, holder: st.holder, slots: st.slots, verdict: st.verdict };
}

function cli(argv) {
  const json = argv.includes('--json');
  const [cmd = 'status', id = ''] = argv.filter((a) => !a.startsWith('--'));
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  try {
    if (cmd === 'status') {
      const s = status();
      return print(s, [`emergency slots ${s.slots.used}/${s.slots.cap} taken · line ${s.holder ? `held by ${s.holder}` : 'free'}`,
        ...s.live.map((b) => `  ${b.id} · ${b.status}${b.stopped ? ' · stopped, needs Brett' : b.failed ? ' · failed, not stopped yet' : b.held ? ' · on hold' : ''}`),
        ...s.verdict.breaches.map((b) => `  breach: ${b.text}`), ...s.verdict.due.map((d) => `  owed: ${d.text}`)].join('\n'));
    }
    if (cmd === 'pass') { const r = pass(); return print(r, r.stopped.length ? r.stopped.map((x) => `${x.id} stopped${x.pinged ? ', Brett pinged' : ', the ping did not go out'}: ${x.why}`).join('\n') : 'nothing to stop'); }
    if (cmd === 'hold') { const h = startHold(id); return print(h, h.held ? h.reason : `${id || '(no build)'} may take its turn`); }
    if (cmd === 'send') { const r = send(id); return print(r, r.already ? `${r.id} is already an emergency build` : `${r.id} sent to emergency`); }
    if (cmd === 'clear') { const r = clear(id, { by: str(process.env.AXF_ACTOR, 80) || 'cli' }); return print(r, r.cleared ? `${r.id} is an ordinary build again` : `${r.id} was not an emergency build`); }
    throw new EmergencyRefused('usage: emergency.mjs status | pass | hold <build> | send <build> | clear <build> [--json]', 2);
  } catch (e) {
    process.exitCode = e instanceof EmergencyRefused ? e.code : 1;
    if (json) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(`emergency: ${e.message}`);
  }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) cli(process.argv.slice(2));
