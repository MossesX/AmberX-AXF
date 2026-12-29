#!/usr/bin/env node
/**
 * build-gate — the intake gate of build-id@1 (framework/spec/BUILD-ID.md → The gate), with its store writes.
 *
 * Brett, Nov 30 2026: "no id, bad format, or an id not created by Plan Studio = rejected; an id already landed/built =
 * rejected as a repeat. Never invent an id. A rejected build is parked as Rejected with the reason, an alert goes to
 * his phone, and it never runs again without a human."
 *
 * The dispatcher runs `runGate` on every pass, before anything is split, queued or launched: each build waiting to be
 * split is checked against its provenance record (framework/cli/build-id.mjs) with the pure gate
 * (framework/core/build-id.mjs gateBuildId). A refused build is parked: status `rejected` with `rejection` on its own
 * record. A request that cannot be a record (it names a bad id, an id nobody made, or a build that already landed) is
 * kept in the store's `meta.rejected`. Both are returned so the caller sends the one alert. Nothing here repairs an id
 * or makes one: only `unreject`, which a person asks for, puts a build back.
 *
 *   node framework/cli/build-gate.mjs list [--json]                 the rejected builds and requests, newest first
 *   node framework/cli/build-gate.mjs check <id> [--json]           what the gate says about one build now
 *   node framework/cli/build-gate.mjs run [--json]                  one gate pass (what the dispatcher does)
 *   node framework/cli/build-gate.mjs unreject <id|ref> --by <person> [--json]   put it back (a person only: the
 *                                                                    console route checks who is asking; this CLI needs AXF_APPROVER)
 */
import { hostname } from 'node:os';
import { pathToFileURL } from 'node:url';
import * as B from '../core/build-id.mjs';
import { isDemo } from '../core/demo-build.mjs';
import * as P2 from '../core/pipeline-status.mjs';
import * as core from '../plan/builds-store-core.mjs';
import * as BS from './builds-store.mjs';
import * as BID from './build-id.mjs';

const str = (v, max = 600) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const nowIso = () => new Date().toISOString();
export const GATE_BY = 'intake-gate';
/** The statuses a build is in while it waits for the split: where the gate looks. */
export const INTAKE_STATUSES = Object.freeze(['pending', 'queued', 'splitting']);

/** Has a person un-rejected a repeat of this id (so it may run once more)? */
const repeatAllowed = (store, id) => (store.meta?.rejected ?? []).some((r) => r.id === id && r.reason === 'repeat' && r.unrejected?.at);

/**
 * What the gate says about one build of the store. Demo builds (demo-build@1: throwaway, named by the demo script with
 * the reserved `demo-` prefix) are not real builds and pass. Before the one-id migration has stamped the store nothing
 * is judged (every build then is from before the rule and gets its legacy record in that migration).
 */
export function gateOfBuild(b, { store, env = process.env, has = null } = {}) {
  if (!b || isDemo(b)) return { ok: true, id: str(b?.id, 200), skipped: 'demo' };
  if (!core.buildIdSince(store)) return { ok: true, id: b.id, skipped: 'not-migrated' };
  // one listing answers "is there a record" for every build of the pass; the record itself is read only when it matters
  const known = has ? has(b.id) : true;
  const record = known ? BID.readRecord(b.id, { env }) : null;
  return B.gateBuildId(b.id, { record, build: b, allowRepeat: repeatAllowed(store, b.id) });
}

/** Park one build as rejected (its own record). → the rejection, or null when it was not there or already rejected. */
export function rejectBuild(id, gate, { by = GATE_BY, at = nowIso() } = {}) {
  let out = null;
  BS.withStore((s) => {
    const b = core.buildById(s, id);
    if (!b || b.deleted || b.status === B.REJECTED_STATUS) return s;
    const from = b.status;
    const rejection = B.normRejection({ reason: gate.reason, detail: gate.detail, at, by, from });
    if (P2.isP2(b)) { const t = P2.transition(b, B.REJECTED_STATUS, { at, by, why: rejection.detail }); if (t.ok) Object.assign(b, t.rec); else b.status = B.REJECTED_STATUS; } else b.status = B.REJECTED_STATUS;
    b.rejection = rejection; b.updatedAt = at;
    b.notes.push({ text: `${B.rejectionLine(rejection)} Parked as Rejected: it will not run until a person un-rejects it.`, at, by });
    out = { ...rejection, id: b.id, title: b.title };
    return s;
  }, { by, action: 'build-id:reject', note: `${id}: ${gate.reason}` });
  return out;
}

/** Keep a refused request that cannot be a record (meta.rejected). → the entry. One entry per id + reason while it is open. */
export function rejectRequest({ id = '', title = '', reason, detail = '', source = '', by = GATE_BY, at = nowIso() } = {}) {
  let entry = null;
  BS.withStore((s) => {
    const list = core.normRejected(s.meta?.rejected);
    const open = list.find((r) => str(r.id) === str(id, 200) && str(r.title) === str(title, 300) && r.reason === reason && !r.unrejected);
    if (open) { entry = { ...open, again: true }; return s; }
    const ref = `rejected-${Date.parse(at).toString(36)}-${list.length + 1}`;
    entry = B.normRejection({ ref, id: str(id, 200), title: str(title, 300), reason, detail, source, at, by, from: 'request' });
    s.meta = { ...(s.meta ?? {}), rejected: [...list, entry] };
    return s;
  }, { by, action: 'build-id:reject-request', note: `${str(id, 80) || str(title, 80)}: ${reason}` });
  return entry;
}

/**
 * One gate pass over the builds waiting for the split. `builds` = the store's builds to look at (default: every build
 * in INTAKE_STATUSES). → { checked, rejected: [{ id, title, reason, detail, at }] }. A store or records folder that
 * cannot be read throws: the caller must not go on to split anything it could not check.
 */
export function runGate({ builds = null, store = null, env = process.env, by = GATE_BY } = {}) {
  const st = store ?? BS.loadStore();
  if (!core.buildIdSince(st)) return { checked: 0, rejected: [], skipped: 'not-migrated' };
  const list = (builds ?? st.builds).filter((b) => b && !b.deleted && !b.hidden && INTAKE_STATUSES.includes(b.status) && !isDemo(b));
  if (!list.length) return { checked: 0, rejected: [] };
  const names = new Set(BID.listNames({ env }));
  const out = { checked: list.length, rejected: [] };
  for (const b of list) {
    const g = gateOfBuild(b, { store: st, env, has: (id) => names.has(id) });
    if (g.ok) continue;
    const r = rejectBuild(b.id, g, { by });
    if (r) out.rejected.push(r);
  }
  return out;
}

/** May this build be split, queued or launched? False for a rejected build and for one the gate would refuse now. */
export function mayRun(b, { store, env = process.env } = {}) {
  if (!b || b.status === B.REJECTED_STATUS || b.rejection) return false;
  return gateOfBuild(b, { store: store ?? BS.loadStore(), env }).ok;
}

/** The rejected builds and requests, newest first (the console view, the CLI, MCP and voice read this). */
export function listRejected({ store = null } = {}) {
  const st = store ?? BS.loadStore();
  const builds = st.builds.filter((b) => !b.deleted && b.status === B.REJECTED_STATUS).map((b) => ({ kind: 'build', key: b.id, id: b.id, title: b.title, ...(B.normRejection(b.rejection) ?? { reason: '', detail: '', at: b.updatedAt, by: '', from: '' }), line: B.rejectionLine(B.normRejection(b.rejection)), canUnreject: true }));
  const requests = core.normRejected(st.meta?.rejected).filter((r) => !r.unrejected).map((r) => ({ kind: 'request', key: r.ref, ...r, line: B.rejectionLine(r), canUnreject: true }));
  return [...builds, ...requests].sort((a, b) => str(b.at).localeCompare(str(a.at)));
}

/**
 * Put a rejected build or request back. A PERSON only: `by` is who (the console route passes Brett's signed-in name; the
 * CLI reads AXF_APPROVER, which only his own console session sets). → { ok, kind, id, to?, made? }
 *  - a rejected build goes back to the status it was rejected from. When its id had no Plan Studio record, the person's
 *    word becomes the record (`origin: approved`), so the gate lets it through from then on.
 *  - a rejected repeat: the entry is closed and that id may run once more (the gate's allowRepeat).
 *  - a rejected request with no usable id: the entry is closed; `made` is the new plan and build ID from the one maker
 *    (a person asked for it), for the caller to file the build under.
 */
export async function unreject(key, { by = '', env = process.env, at = nowIso() } = {}) {
  const who = str(by, 80).trim();
  if (!who) throw Object.assign(new Error('un-reject is a person\'s decision: say who (the signed-in console session)'), { code: 'forbidden' });
  const st = BS.loadStore();
  const b = core.buildById(st, key);
  if (b && b.status === B.REJECTED_STATUS) {
    const rj = B.normRejection(b.rejection);
    if (rj && rj.reason !== 'repeat' && !BID.readRecord(b.id, { env })) BID.writeApproved({ id: b.id, title: b.title, by: who, at, plan: B.planRefOf(b) }, { env });
    let to = '';
    BS.withStore((s) => {
      const x = core.buildById(s, b.id); if (!x || x.status !== B.REJECTED_STATUS) return s;
      const back = P2.isP2(x) ? (P2.archivedFromOf(x) || 'pending') : (INTAKE_STATUSES.includes(rj?.from) ? rj.from : 'pending');
      if (P2.isP2(x)) { const t = P2.transition(x, back, { at, by: who, why: 'un-rejected' }); if (!t.ok) throw new Error(`${x.id}: ${t.why}`); for (const k of ['failedFrom', 'archivedFrom']) if (!(k in t.rec)) delete x[k]; Object.assign(x, t.rec); } else x.status = back;
      delete x.rejection; x.updatedAt = at; to = x.status;
      x.notes.push({ text: `Un-rejected by ${who}: back to ${to}.${rj ? ` It was rejected because: ${rj.detail}` : ''}`, at, by: who });
      if (rj?.reason === 'repeat') s.meta = { ...(s.meta ?? {}), rejected: [...core.normRejected(s.meta?.rejected), B.normRejection({ ref: `rejected-${Date.parse(at).toString(36)}-b`, id: x.id, title: x.title, reason: 'repeat', detail: rj.detail, at: rj.at, by: rj.by, from: rj.from, unrejected: { at, by: who } })] };
      return s;
    }, { by: who, action: 'build-id:unreject', note: b.id, unreject: true });
    return { ok: true, kind: 'build', id: b.id, to };
  }
  const entry = core.normRejected(st.meta?.rejected).find((r) => r.ref === key && !r.unrejected);
  if (!entry) throw Object.assign(new Error(`no rejected build or request "${str(key, 80)}"`), { code: 'not_found' });
  let made = null;
  if (entry.reason !== 'repeat') {
    if (!str(entry.title).trim()) throw new Error('this request has no title, so no plan can be made for it: file it again from Plan Studio');
    made = await BID.requestBuildId({ title: entry.title, via: 'console', by: who, env });
  }
  BS.withStore((s) => {
    const list = core.normRejected(s.meta?.rejected);
    const e = list.find((r) => r.ref === key); if (!e) return s;
    e.unrejected = { at, by: who, ...(made ? { as: made.id } : {}) };
    s.meta = { ...(s.meta ?? {}), rejected: list };
    if (entry.reason === 'repeat') { const x = core.buildById(s, entry.id); if (x) x.notes.push({ text: `${who} allowed "${x.id}" to be built once more (a rejected repeat was un-rejected).`, at, by: who }); }
    return s;
  }, { by: who, action: 'build-id:unreject', note: key, unreject: true });
  return { ok: true, kind: 'request', id: made?.id ?? entry.id ?? '', ref: key, ...(made ? { made } : {}), title: entry.title ?? '' };
}

// ------------------------------------------------------------------ CLI

async function main(argv) {
  const json = argv.includes('--json');
  const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? str(argv[i + 1]) : ''; };
  const pos = []; for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) { if (argv[i] === '--by') i += 1; continue; } pos.push(argv[i]); }
  const [cmd, a] = pos;
  const out = (o, line) => console.log(json ? JSON.stringify(o) : line);
  if (cmd === 'list') { const l = listRejected(); return out({ ok: true, rejected: l }, l.map((r) => `${r.key}  ${r.reason}  ${str(r.at, 16)}  ${r.title || ''}\n    ${r.line}`).join('\n') || 'Nothing is rejected.'); }
  if (cmd === 'check') {
    if (!a) throw new Error('check <id>');
    const st = BS.loadStore(); const b = core.buildById(st, a);
    const g = b ? gateOfBuild(b, { store: st }) : BID.gateOf(a);
    process.exitCode = g.ok ? 0 : 1;
    return out({ ok: g.ok, id: a, status: str(b?.status, 40), ...(g.ok ? {} : { reason: g.reason, detail: g.detail }) }, g.ok ? `${a}: ok` : `${a}: rejected (${g.reason}): ${g.detail}`);
  }
  if (cmd === 'run') { const r = runGate({ by: flag('by') || GATE_BY }); return out({ ok: true, ...r, host: hostname() }, `${r.checked} checked, ${r.rejected.length} rejected${r.rejected.length ? `: ${r.rejected.map((x) => `${x.id} (${x.reason})`).join(', ')}` : ''}`); }
  if (cmd === 'unreject') {
    if (!a) throw new Error('unreject <id|ref> --by <person>');
    // the CLI is a person only through Brett's own console session (AXF_APPROVER, set by the server after it checked who is asking)
    const who = str(process.env.AXF_APPROVER, 80).trim();
    if (!who) throw Object.assign(new Error('un-reject is Brett\'s own decision, from his signed-in console session: a session, an agent or the console token cannot do it'), { code: 'forbidden' });
    const r = await unreject(a, { by: who });
    return out(r, `${r.id || a}: un-rejected by ${who}${r.to ? ` (back to ${r.to})` : ''}${r.made ? ` (new plan and build ID ${r.made.id})` : ''}`);
  }
  throw new Error('usage: build-gate.mjs list | check <id> | run | unreject <id|ref>   [--json]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: str(e?.message || e), ...(e?.code ? { code: e.code } : {}) })); else console.error(`build-gate: ${e?.message || e}`); process.exit(e?.code === 'forbidden' ? 3 : 1); });
}
