#!/usr/bin/env node
/**
 * The line pass of the pipeline watchdog (layer 2, every minute): every open build and the active place itself.
 *
 * Brett, Dec 5 2026: a build that failed at Running CI held the active place for a day. The watchdog logged
 * "0 issue(s), 0 action(s)" every minute: a failed build in one of the lander's statuses was the lander's to retry, so
 * the pass skipped it, and every build behind it was "waiting its turn", which is never stuck. Nothing looked at the
 * place itself. This pass does, on every run, whatever holds the place:
 *
 *   holder-failed     the build in the active place is failed            → it steps aside (the dispatcher's rule,
 *                                                                           markAside below) once it is due
 *   holder-dead       the build in the active place cannot move: every   → the build is marked failed (then it is a
 *                     step it has left has used up its attempts             failed holder and steps aside)
 *   holder-stale      nothing of the build in the active place has       → reported; the budget rules of the pass
 *                     moved for longer than its status allows               nudge it and fail it
 *   waiting-blocked   a build waits at `split` behind a holder that is   → reported with the holder; it moves as
 *                     failed, dead or stale                                 soon as the holder gives the place up
 *   failed-stale      a failed build outside the place that nothing      → reported (the lander's backoff, a fix
 *                     has moved for an hour (an hour after it stepped       flow that never came back)
 *                     aside, when it did)
 *
 * Every open build is read on every pass (`scanned`, by status), with or without a build in the active place.
 *
 * Alerts: each issue goes to Brett's phone once, the first time it is seen, keyed `watchdog:line:<kind>:<build>`. The
 * alert hub is the only memory (one alert per key; a repeat never pushes again): the pass asks the hub which of its
 * keys are open, raises the new ones and resolves the ones that are over, so the same build alerts again if it gets
 * stuck again. No state file of its own.
 *
 * Pure: scanLine, markAside, applyMoves, alertOf. IO: pass (the store write, the hub calls).
 *   node pipeline-watchdog.mjs scan [--json]     what a pass would report, nothing changed (the live builds store)
 * Tests: AXF_WATCHDOG_NOTIFY_LOG (alerts and resolves go to this file, which then stands in for the hub).
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P2 from '../../../../framework/core/pipeline-status.mjs';

const SELF = fileURLToPath(import.meta.url);
export const BY = 'watchdog';
export const KEY_PREFIX = 'watchdog:line:';
export const ALERT_SOURCE = 'watchdog';
/** The alerts API takes http(s)://, view:<id> or settings:<tab> links only; anything else is refused whole. */
export const ALERT_LINK = 'view:build-orchestrator';
export const KINDS = Object.freeze(['holder-failed', 'holder-dead', 'holder-stale', 'waiting-blocked', 'failed-stale']);
/** Statuses that are over: nothing to watch. Everything else in the store is an open build. */
export const CLOSED = Object.freeze(['landed', P2.EXIT, P2.REJECTED]);

export const DEFAULTS = Object.freeze({
  asideAfterMin: 5,    // a failed holder steps aside after this long (the dispatcher's ASIDE_AFTER_MIN); at once when it gave up
  waitMin: 10,         // a build waiting behind a bad holder is reported after this long at `split`
  staleMin: 60,        // a holder that is sending or building with nothing moving (statuses, step logs) for this long is stale
  failedStaleMin: 60,  // a failed build outside the place that nothing has moved for this long is reported
});

const MIN = 60_000;
const str = (v, n = 400) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const ms = (t) => { const x = Date.parse(t || ''); return Number.isFinite(x) ? x : 0; };
/** When the record's current status was set. */
export function sinceOf(rec) {
  const log = Array.isArray(rec?.statusLog) ? rec.statusLog : [];
  const last = log.length ? log[log.length - 1] : null;
  return ms(rec?.statusAt) || ms(last && last.status === rec?.status ? last.at : '') || ms(rec?.updatedAt) || ms(rec?.createdAt);
}
const minutes = (from, now) => (from ? Math.max(0, Math.round((now - from) / MIN)) : 0);
export const isOpen = (b) => !!b && !b.deleted && !b.demo && !CLOSED.includes(b.status);
const stepsLeft = (b) => (Array.isArray(b?.steps) ? b.steps : []).filter((s) => s && !s.skip && !['completed', 'in-pr'].includes(s.status));
const label = (status, attempt) => { try { return P2.labelOf(status, attempt) || status; } catch { return status; } };

/**
 * The line as it stands: every open build, the holder of the active place, and every issue. Nothing is changed.
 * `probes` is the pass's map "<build>/<step>" → { tmux, logAgeMin } for building steps; `budgets` its build budgets
 * in minutes by status. → { scanned, byStatus, holder, issues: [{ kind, build, status, minutes, why, … }] }
 */
export function scanLine(store, { now = Date.now(), probes = {}, budgets = {}, maxAttempts = P2.MAX_ATTEMPTS, ...opts } = {}) {
  const S = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opts).filter(([k, v]) => k in DEFAULTS && Number.isFinite(Number(v)) && Number(v) >= 0).map(([k, v]) => [k, Number(v)])) };
  const all = Array.isArray(store?.builds) ? store.builds : [];
  const open = all.filter(isOpen);
  const byStatus = {};
  for (const b of open) byStatus[b.status] = (byStatus[b.status] ?? 0) + 1;
  const holder = P2.activeBuild(all).active;
  const issues = [];
  let bad = null;
  if (holder) {
    const since = sinceOf(holder);
    if (holder.status === P2.FAILED) {
      const gaveUp = P2.gaveUp(holder, maxAttempts);
      const mins = minutes(since, now);
      bad = { kind: 'holder-failed', build: holder.id, status: P2.FAILED, failedFrom: str(holder.failedFrom, 40), attempt: Math.max(1, Number(holder.attempt) || 1), minutes: mins, gaveUp, due: gaveUp || mins >= S.asideAfterMin,
        why: `failed${holder.failedFrom ? ` at ${label(holder.failedFrom)}` : ''} ${mins} min ago and still holds the active place` };
    } else {
      const left = stepsLeft(holder);
      const building = ['sending', 'building'].includes(holder.status);
      if (building && left.length && left.every((s) => P2.gaveUp(s, maxAttempts))) {
        bad = { kind: 'holder-dead', build: holder.id, status: holder.status, minutes: minutes(since, now), steps: left.map((s) => str(s.id, 80)),
          why: `every step it has left (${left.map((s) => s.id).join(', ').slice(0, 200)}) has used up its attempts: nothing of it can move` };
      } else {
        // the last sign of life: a status change of the build or one of its steps, or a building step's log growing
        let moved = since; let unknown = false;
        for (const s of Array.isArray(holder.steps) ? holder.steps : []) {
          moved = Math.max(moved, sinceOf(s));
          if (s.status !== 'building') continue;
          const p = probes[`${holder.id}/${s.id}`];
          if (p?.logAgeMin != null) moved = Math.max(moved, now - Number(p.logAgeMin) * MIN);
          else if (p?.tmux === true) unknown = true; // a live session whose log cannot be read: never called stale
        }
        const limit = building ? S.staleMin : Number(budgets[holder.status]) > 0 ? Number(budgets[holder.status]) : S.staleMin;
        const idle = minutes(moved, now);
        if (!unknown && moved && idle >= limit) bad = { kind: 'holder-stale', build: holder.id, status: holder.status, minutes: idle, why: `nothing of it has moved for ${idle} min at ${label(holder.status)} (${limit} min allowed)` };
      }
    }
    if (bad) issues.push(bad);
  }
  for (const b of open) {
    if (b.flow !== P2.FLOW || (holder && b.id === holder.id) || P2.isHeld(b) || P2.isBudgetStopped(b)) continue;
    const mins = minutes(sinceOf(b), now);
    if (bad && P2.WAITING.includes(b.status) && !P2.besideLine(b) && mins >= S.waitMin) {
      issues.push({ kind: 'waiting-blocked', build: b.id, status: b.status, minutes: mins, behind: bad.build, behindKind: bad.kind, why: `waiting at ${label(b.status)} for ${mins} min behind ${bad.build}, which ${bad.kind === 'holder-failed' ? 'is failed' : bad.kind === 'holder-dead' ? 'is dead' : 'has stopped moving'}` });
      continue;
    }
    // a failed build that gave up is the pass's give-up alert; a hand build before build-complete is started by hand
    // one that stepped aside was alerted as the failed holder: it is reported again only an hour after it stepped aside
    const quiet = minutes(Math.max(sinceOf(b), P2.isAside(b) ? ms(b.aside.at) : 0), now);
    if (b.status === P2.FAILED && !P2.gaveUp(b, maxAttempts) && quiet >= S.failedStaleMin) {
      issues.push({ kind: 'failed-stale', build: b.id, status: P2.FAILED, failedFrom: str(b.failedFrom, 40), attempt: Math.max(1, Number(b.attempt) || 1), minutes: mins, aside: P2.isAside(b), why: `failed${b.failedFrom ? ` at ${label(b.failedFrom)}` : ''} ${mins} min ago, attempt ${Math.max(1, Number(b.attempt) || 1)}, and nothing has moved it since` });
    }
  }
  return { scanned: open.length, byStatus, holder: holder ? { id: holder.id, status: holder.status, ...(holder.status === P2.FAILED ? { failedFrom: str(holder.failedFrom, 40) } : {}) } : null, issues };
}

/** The line a stepped-aside build carries: "stepped aside: failed since <when> (at Running CI)". */
export const asideLine = (b) => `stepped aside: failed since ${str(b?.statusAt, 40) || 'an unknown time'}${b?.failedFrom ? ` (at ${label(b.failedFrom)})` : ''}`;
/** Does this build hold the active place while failed (the one case that steps aside)? */
export const failedHolder = (b) => P2.holdsPlace(b) && !P2.besideLine(b) && b.status === P2.FAILED;
/**
 * A failed holder gives the active place up (pipeline-status.mjs isAside), in place: it keeps its failed status, the
 * status it failed at and its fix flow. The one writer of the mark, for the dispatcher's round and this pass.
 * → { ok, id, since, failedFrom, line } | { ok: false, id, why }
 */
export function markAside(rec, { by = 'dispatcher', why = '', at = new Date().toISOString(), who = 'Dispatcher' } = {}) {
  if (!rec) return { ok: false, id: '', why: 'no such build' };
  if (!failedHolder(rec)) return { ok: false, id: rec.id, why: `${rec.id} does not hold the active place while failed (${label(rec.status, rec.attempt)})` };
  const line = asideLine(rec);
  rec.aside = { at, by: str(by, 80), why: str(why, 300) || line };
  rec.notes = [...(Array.isArray(rec.notes) ? rec.notes : []), { text: `${who}: ${line}. It keeps its failed status and its fix flow and gives up the active place, so the next build in line starts. Its retry takes the place again when no other build holds it.${why ? ` (${str(why, 300)})` : ''}`, at, by: str(by, 80) }];
  rec.updatedAt = at;
  return { ok: true, id: rec.id, since: str(rec.statusAt, 40), failedFrom: str(rec.failedFrom, 40), line };
}

/**
 * Apply the moves of a scan to a store (mutates the records; no IO): a failed holder that is due steps aside, a dead
 * holder is marked failed through the contract. Each record is checked again, so a build that moved since the scan is
 * left alone. → [{ build, kind, action, note }]
 */
export function applyMoves(store, issues, { now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  const out = [];
  for (const i of issues) {
    const b = (store?.builds ?? []).find((x) => x.id === i.build);
    if (!b) continue;
    if (i.kind === 'holder-failed' && i.due) {
      const waiting = issues.filter((x) => x.kind === 'waiting-blocked' && x.behind === i.build).length;
      const r = markAside(b, { by: BY, at, who: 'Watchdog', why: waiting ? `${waiting} build(s) waited behind it` : '' });
      if (r.ok) out.push({ build: b.id, kind: i.kind, action: 'step-aside', note: `Watchdog: ${b.id} ${r.line}; it gave up the active place${waiting ? ` and ${waiting} waiting build(s) move on` : ''}.` });
    } else if (i.kind === 'holder-dead' && b.status === i.status && P2.holdsPlace(b)) {
      const t = P2.transition(b, P2.FAILED, { at, by: BY, why: i.why, kind: 'build' });
      if (!t.ok) continue;
      for (const k of Object.keys(b)) if (!(k in t.rec)) delete b[k];
      Object.assign(b, t.rec);
      const note = `Watchdog: build failed at ${label(b.failedFrom)}: ${i.why}. It held the active place; it steps aside so the line moves.`;
      b.notes = [...(Array.isArray(b.notes) ? b.notes : []), { text: note, at, by: BY }];
      b.updatedAt = at;
      out.push({ build: b.id, kind: i.kind, action: 'fail-holder', note });
    }
  }
  return out;
}

export const keyOf = (i) => `${KEY_PREFIX}${i.kind}:${i.build}`.slice(0, 200);
const TITLES = {
  'holder-failed': (i) => `${i.build} is failed and holds the active place`,
  'holder-dead': (i) => `${i.build} is dead and holds the active place`,
  'holder-stale': (i) => `${i.build} has stopped moving in the active place`,
  'waiting-blocked': (i) => `${i.build} is stuck waiting behind ${i.behind}`,
  'failed-stale': (i) => `${i.build} has sat failed for ${i.minutes} min`,
};
const DOES = {
  'holder-failed': (i) => (i.due ? 'The watchdog steps it aside now, so the next build starts. It stays failed until it is retried.' : 'The watchdog steps it aside if it is still failed in a few minutes.'),
  'holder-dead': () => 'The watchdog marks it failed and steps it aside, so the next build starts. Retry it when you know why its steps failed.',
  'holder-stale': () => 'The watchdog re-runs its transition and fails it if it still does not move. Nothing behind it starts until then.',
  'waiting-blocked': (i) => `It starts once ${i.behind} gives the active place up; the watchdog is moving that build out of the way.`,
  'failed-stale': (i) => (i.aside ? 'It stepped aside, so it blocks nothing, but nobody has retried it. Retry it or archive it.' : 'Nothing has retried it. Retry it or archive it.'),
};
/** The alert for one issue (the console's alerts API shape; meta is flat). */
export function alertOf(i, { waiting = 0 } = {}) {
  const cost = i.kind.startsWith('holder-') && waiting ? ` ${waiting} build(s) wait behind it.` : '';
  return {
    source: ALERT_SOURCE, key: keyOf(i), severity: 'error', link: ALERT_LINK,
    title: str(TITLES[i.kind]?.(i) || `${i.build}: ${i.kind}`, 200),
    body: str(`${i.build} ${i.why}.${cost}\n${DOES[i.kind]?.(i) ?? ''}`, 1500),
    meta: { kind: i.kind, build: str(i.build, 200), status: str(i.status, 40), minutes: Number(i.minutes) || 0, ...(i.behind ? { behind: str(i.behind, 200) } : {}) },
  };
}

// ------------------------------------------------------------------ the alert hub (IO)

/** One call to the console's API from the host: parsed JSON, or null (no console, a refusal, a timeout). */
function consoleCall(method, path, body, env) {
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return null;
  const cmd = `curl -s -f -m 20 -X ${method} -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" ${body ? '--data-binary @-' : ''} "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}${path}"`;
  const r = spawnSync('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}
/**
 * The hub as this pass uses it: { open(): Set of its keys that are open | null (could not be read), raise(alert) →
 * bool, resolve(keys) }. AXF_WATCHDOG_NOTIFY_LOG = a file that takes the place of the hub (tests).
 */
export function makeHub(env = process.env) {
  const file = env.AXF_WATCHDOG_NOTIFY_LOG;
  if (file) {
    return {
      open() {
        const open = new Set();
        let text = ''; try { text = readFileSync(file, 'utf8'); } catch { /* nothing sent yet */ }
        for (const l of text.split('\n').filter(Boolean)) { let j = null; try { j = JSON.parse(l); } catch { continue; } if (Array.isArray(j.resolve)) for (const k of j.resolve) open.delete(k); else if (str(j.key).startsWith(KEY_PREFIX)) open.add(j.key); }
        return open;
      },
      raise(alert) { appendFileSync(file, `${JSON.stringify(alert)}\n`); return true; }, // axf-data: not data (test sink for alerts)
      resolve(keys) { appendFileSync(file, `${JSON.stringify({ resolve: keys })}\n`); return true; }, // axf-data: not data (test sink for alerts)
    };
  }
  return {
    open() { const r = consoleCall('GET', '/api/alerts', null, env); return Array.isArray(r?.alerts) ? new Set(r.alerts.filter((a) => str(a?.key).startsWith(KEY_PREFIX) && !a.resolved).map((a) => a.key)) : null; },
    raise(alert) { return !!consoleCall('POST', '/api/alerts', alert, env)?.ok; },
    resolve(keys) { return !!consoleCall('POST', '/api/alerts/resolve', { keys }, env); },
  };
}

/**
 * Tell the hub: every issue it does not hold yet is raised (one phone alert, the first time it is seen), every key
 * of this pass it still holds that is over is resolved. `prevOpen` = how many line issues the last pass had: with none
 * then and none now there is nothing to raise or resolve and the hub is not asked. A hub that cannot be read is sent
 * every issue (it keeps one alert per key, so nothing pushes twice). → { raised: [keys], resolved: [keys], failed: [keys] }
 */
export function tellHub(issues, { hub, prevOpen = null } = {}) {
  const res = { raised: [], resolved: [], failed: [] };
  if (!issues.length && prevOpen === 0) return res;
  const open = hub.open();
  const want = new Map(issues.map((i) => [keyOf(i), i]));
  for (const [key, i] of want) {
    if (open?.has(key)) continue;
    const waiting = issues.filter((x) => x.kind === 'waiting-blocked' && x.behind === i.build).length;
    (hub.raise(alertOf(i, { waiting })) ? res.raised : res.failed).push(key);
  }
  const over = [...(open ?? [])].filter((k) => !want.has(k));
  if (over.length && hub.resolve(over)) res.resolved = over;
  return res;
}

/**
 * One line pass (layer 2 calls it on every run): scan, apply the moves in one store write, tell the hub.
 * `api` = the builds store ({ loadStore, withStore }); `settings` = the pass's settings (budgets, maxAttempts).
 * → { scanned, byStatus, holder, issues, actions, alerts }
 */
export async function pass({ api, env = process.env, now = Date.now(), settings = {}, probes = {}, prevOpen = null, hub = null, dry = false } = {}) {
  const opts = { now, probes, budgets: settings?.budgets?.build ?? {}, maxAttempts: settings?.maxAttempts, ...(settings?.line ?? {}) };
  const scan = scanLine(await api.loadStore(), opts);
  const actions = [];
  if (!dry && scan.issues.some((i) => (i.kind === 'holder-failed' && i.due) || i.kind === 'holder-dead')) {
    try {
      let planned = [];
      const w = await api.withStore((store) => { planned = applyMoves(store, scan.issues, { now }); return store; }, { by: BY, action: 'watchdog-line', note: `${scan.issues.length} issue(s) in the line` });
      const refused = new Set((w?.flowRefused ?? []).map((x) => x.id));
      for (const a of planned) actions.push(refused.has(a.build) ? { ...a, action: 'store-refused', note: `Watchdog: the store refused to move ${a.build} out of the active place (${a.action}); nothing was changed.` } : a);
    } catch (e) { actions.push({ action: 'line-write-failed', note: `Watchdog: the line pass could not write the builds store: ${str(e?.message || e, 300)}` }); }
  }
  let alerts = { raised: [], resolved: [], failed: [] };
  if (!dry) { try { alerts = tellHub(scan.issues, { hub: hub ?? makeHub(env), prevOpen }); } catch (e) { actions.push({ action: 'line-alert-failed', note: `Watchdog: the line pass could not reach the alert hub: ${str(e?.message || e, 300)}` }); } }
  for (const key of alerts.raised) { const i = scan.issues.find((x) => keyOf(x) === key); actions.push({ build: i.build, kind: i.kind, action: 'alert', note: `Watchdog: alerted Brett: ${TITLES[i.kind](i)} (${i.minutes} min).` }); }
  if (alerts.failed.length) actions.push({ action: 'line-alert-failed', note: `Watchdog: ${alerts.failed.length} alert(s) did not reach the alert hub (${alerts.failed.slice(0, 5).join(', ')}); they are sent again on the next pass.` });
  return { ...scan, actions, alerts };
}

async function main(argv = process.argv.slice(2)) {
  const json = argv.includes('--json');
  if ((argv[0] || 'scan') !== 'scan') { console.error('usage: pipeline-watchdog.mjs scan [--json]'); process.exitCode = 2; return; }
  const api = await import('../../../../framework/cli/builds-store.mjs');
  const r = await pass({ api, dry: true });
  console.log(json ? JSON.stringify(r, null, 1) : [`${r.scanned} open build(s) scanned (${Object.entries(r.byStatus).map(([s, n]) => `${n} ${s}`).join(', ') || 'none'}) · active place: ${r.holder ? `${r.holder.id} (${r.holder.status})` : 'free'}`, ...(r.issues.length ? r.issues.map((i) => `  ${i.kind} ${i.build}: ${i.why}`) : ['  nothing stuck in the line'])].join('\n'));
}
if (process.argv[1] && resolve(process.argv[1]) === SELF) main().catch((e) => { console.error(`pipeline watchdog: ${e.message || e}`); process.exitCode = 1; });
