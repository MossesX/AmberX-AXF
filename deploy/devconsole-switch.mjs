#!/usr/bin/env node
/**
 * The switch from the old pipeline to the new console's, and the way back (pipeline-switchover@1), on the VPS.
 *
 * Brett asks in the new console, by a tap or by voice ("switch to the new pipeline", asked twice). The console's
 * container can start no process and reach nothing outside, so the ask waits there as a row, and this script, on the
 * host, carries it out and says every step back (the Pipeline plugin's `switchover.step`). Nothing switches on its
 * own: with no ask, a look changes nothing.
 *
 *   node deploy/devconsole-switch.mjs tick    [--to live|sandbox]   one look (the cron line, every minute): carry out what was asked
 *   node deploy/devconsole-switch.mjs status  [--to …]              who is in charge on both sides, and the last switch; reads only
 *   node deploy/devconsole-switch.mjs check   [--to …]              would a switch find everything it needs; reads only
 *   node deploy/devconsole-switch.mjs install | uninstall           /etc/cron.d/devconsole-switch (the live console only)
 *                                                                   (the same file also runs the look of the proof build
 *                                                                   that follows a switch: deploy/devconsole-prove.mjs)
 *
 * Switch over (`want: new`), in order. Each step is checked before the next starts:
 *
 *   wait      a build that is landing finishes first. Nothing is changed while it waits (two hours at most; the
 *             Pipeline plugin's setting "The switch waits for a landing build at most")
 *   old-off   the old pipeline is turned off (the switch of its plugin in the old console), and seen to be off
 *   copy      both stores are backed up, then one whole reading of the old Build Studio is taken
 *   check     every plan, step, archived row and test run is compared with the old store, and counted in Postgres
 *   driver    one more reading, then the driver is handed to the new Build Studio
 *   new-on    the new pipeline is switched on; its first pass comes from its own cron line within two minutes
 *
 * From `old-off` on, no pass of either pipeline runs: the steps hold the lock both pipelines' passes take
 * (/run/axf-pipeline-v1.lock). A build in progress is not touched: its run goes on in its session on this host, and
 * the new pipeline picks it up where it is.
 *
 * If any step fails, the old pipeline is put back in charge at once, by what is found and not by what was meant: the
 * new pipeline off, the driver handed back, the old pipeline on, the 5-minute copy running again. Then the failure
 * is said with its reason. If putting it back fails too, it says exactly how things stand and what to run.
 *
 * Switch back (`want: old`) is the same road the other way, and loses nothing made on the new console:
 *
 *   wait      as above
 *   new-off   the new pipeline is switched off, and Build Studio is told
 *   carry     both stores are backed up; then every plan and build made or moved on the new console is written into
 *             the old Build Studio's store (one write, refused if the store moved meanwhile), with every row archived
 *             and every test run made there
 *   check     each one is read back from the old store and compared, whole
 *   driver    the driver is handed back
 *   old-on    the old pipeline is turned on, and the 5-minute copy starts again
 *
 * If a step of the way back fails, the new pipeline stays (or is put back) in charge.
 *
 * The way back is the one place the old Build Studio's rows are written (through the data service, as the old console
 * itself writes them, after a backup). Everything else here only reads them.
 *
 * Where things are is found the way deploy/build-studio-copy.mjs finds it; the secrets stay in memory. Environment
 * (names only): everything build-studio-copy.mjs reads, and AXF_SWITCH_LOCK (the pipelines' lock; `off` = none),
 * AXF_SWITCH_CRON_DIR, AXF_SWITCH_LOG, AXF_SWITCH_COUNTS (`off` = no count in Postgres: a rehearsal's old side is a
 * stand-in), AXF_SWITCH_BACKUP and AXF_SWITCH_COPY_TIMER (`off` in a drill), AXF_SWITCH_WAIT_MIN (120).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { backup, cronFile as copyCronFile, doneFile, main as copyMain, sides, targetOf } from './build-studio-copy.mjs';

export const PLUGIN = 'pipeline';
export const BS = 'build-studio';
export const OLD_PIPELINE = 'pipeline-v1';
export const LOCK = '/run/axf-pipeline-v1.lock';
export const STORE = 'plugins/build-studio/store.json'; // axf-not-plugin:build-studio (the old store's key in the data service; read, and written only by the way back)
export const ARCHIVE = 'build-studio/archive/';
export const TEST_LOG = 'build-studio/test-log/';
export const WAIT_MIN = 120;
const WHO = 'switch';
const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const errText = (e) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 500);
/** One text for a value whatever the order of its keys. */
export const canon = (v) => JSON.stringify(v, (_k, x) => (isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

export const cronFile = (dir = '/etc/cron.d') => join(dir, 'devconsole-switch');
const proveScript = (script) => join(dirname(script), 'devconsole-prove.mjs');
/** The timer: one look a minute, one at a time. The line removes its own file when the script is gone. Pure. */
export function cronText(o) {
  return [
    '# The switch from the old pipeline to the new console\'s, and back (deploy/devconsole-switch.mjs). It only acts when Brett asked in the console.',
    'SHELL=/bin/sh',
    'PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'HOME=/root',
    `* * * * * root if [ -f ${o.script} ]; then flock -n /run/devconsole-switch.lock timeout 7200 ${o.node} ${o.script} tick --to live >> ${o.log} 2>&1; else rm -f ${o.file}; fi`,
    '# The proof build that follows a switch (deploy/devconsole-prove.mjs): it only reads the build and says how far it is.',
    `* * * * * root if [ -f ${proveScript(o.script)} ]; then flock -n /run/devconsole-prove.lock timeout 600 ${o.node} ${proveScript(o.script)} tick --to live >> ${o.log} 2>&1; fi`,
    '',
  ].join('\n');
}

/* ================================================================== the hands (the VPS) */

/**
 * Run the hand-over relay (relay.ts in the new console's Build Studio folder) without holding this process up: a drill's
 * stand-in for the old side answers from this same process. Its lines go to `log`; resolves to its exit code.
 */
function relayRun(s, verb, extra, log) {
  const args = ['-y', 'tsx', s.relay, verb, '--from-data', s.dataUrl, ...(s.from ? ['--from', s.from] : []), '--to', s.to, '--as', 'build-studio-copy', '--by', 'switch', ...extra];
  return new Promise((done) => {
    const child = spawn('npx', args, { env: { ...process.env, ...s.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => child.kill(), 45 * 60 * 1000);
    const take = (d) => { out += d; const lines = out.split('\n'); out = lines.pop(); for (const l of lines) if (l.trim()) log(l); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', () => { clearTimeout(timer); done(1); });
    child.on('close', (code) => { clearTimeout(timer); if (out.trim()) log(out); done(code ?? 1); });
  });
}

export class Stop extends Error {}

/** Everything the switch touches, behind one object. Tests and the rehearsal hand in stand-ins by address. */
export function hands(t, env = process.env, log = console.log) {
  const s = sides(t, env);
  const wall = s.env.BUILD_STUDIO_TO_WALL;
  const auth = (v) => (v ? { authorization: v } : {});
  const base = (u) => String(u).replace(/\/+$/, '');

  async function run(command, args = {}) {
    if (!s.to) throw new Error(`the new console (${t.name}) is not running`);
    const host = new URL(s.to).host;
    const ts = Math.floor(Date.now() / 1000);
    const signed = wall ? { 'x-auth-via': 'session', 'x-auth-user': WHO, 'x-auth-role': 'admin', 'x-auth-perms': '', 'x-auth-sig': `v1.${ts}.${createHmac('sha256', wall).update(`v1|${ts}|${WHO}|admin||${host.toLowerCase()}`).digest('hex')}` } : {};
    let res;
    try { res = await fetch(`${base(s.to)}/api/shell/run`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...signed }, body: JSON.stringify({ command, args }), signal: AbortSignal.timeout(120_000) }); }
    catch (e) { throw new Error(`the new console did not answer for ${command} (${e?.name || 'error'})`); }
    const body = await res.json().catch(() => null);
    if (!isObj(body)) throw new Error(`the new console answered ${res.status} for ${command}`);
    return body;
  }
  /** A command that must work: its answer, or an error with what the console said. */
  async function must(command, args = {}) {
    const r = await run(command, args);
    if (r.ok === false) throw new Error(`${command}: ${String(r.message ?? r.code ?? 'refused')}`);
    return r;
  }

  const old = {
    /** true = on, false = off, null = the old console does not answer. Reads only. */
    async pipelineOn() {
      if (!s.from) return null;
      try {
        const r = await fetch(`${base(s.from)}/api/plugins/${OLD_PIPELINE}/status`, { headers: { accept: 'application/json', ...auth(s.env.BUILD_STUDIO_FROM_AUTH) }, signal: AbortSignal.timeout(20_000) });
        return r.status === 200 ? true : r.status === 404 ? false : null;
      } catch { return null; }
    },
    /** The old pipeline's own switch (its plugin on or off in the old console), as a person flips it in its settings. */
    async setPipeline(on) {
      if (!s.from) throw new Error('the old console does not answer, so its pipeline cannot be switched');
      const r = await fetch(`${base(s.from)}/api/plugins/${OLD_PIPELINE}/enabled`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(s.env.BUILD_STUDIO_FROM_AUTH) }, body: JSON.stringify({ enabled: on }), signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`the old console answered ${r.status} when its pipeline was switched ${on ? 'on' : 'off'}`);
      const now = await old.pipelineOn();
      if (now !== on) throw new Error(`the old pipeline was switched ${on ? 'on' : 'off'} and still reads as ${now === null ? 'not answering' : now ? 'on' : 'off'}`);
    },
  };

  const key = (path) => `${base(s.dataUrl)}/v1/${path.split('/').map(encodeURIComponent).join('/')}`;
  const data = {
    /** A record of the data service: `{ found, etag, body }`. */
    async get(path) {
      const r = await fetch(key(path), { headers: { accept: 'application/json', ...auth(s.env.BUILD_STUDIO_DATA_AUTH) }, signal: AbortSignal.timeout(120_000) });
      if (r.status === 404) return { found: false, etag: '', body: null };
      if (!r.ok) throw new Error(`the data service answered ${r.status} for ${path}`);
      return { found: true, etag: r.headers.get('etag') || '', body: await r.json() };
    },
    /** Write a record: with the tag it was read with (refused if it moved since), or as a new one. */
    async put(path, body, etag) {
      const r = await fetch(key(path), { method: 'PUT', headers: { 'content-type': 'application/json', ...(etag ? { 'if-match': etag } : { 'if-none-match': '*' }), ...auth(s.env.BUILD_STUDIO_DATA_AUTH) }, body: JSON.stringify(body), signal: AbortSignal.timeout(180_000) });
      if (r.status === 409 || r.status === 412) return { ok: false, moved: true };
      if (!r.ok) throw new Error(`the data service answered ${r.status} when ${path} was written`);
      return { ok: true, moved: false };
    },
    /** The ids under a prefix (`build-studio/archive/`), without `.json`. */
    async ids(prefix) {
      const out = [];
      let after = '';
      for (;;) {
        const r = await fetch(`${base(s.dataUrl)}/v1/plugins?prefix=${encodeURIComponent(prefix)}&limit=500${after ? `&after=${encodeURIComponent(after)}` : ''}`, { headers: { accept: 'application/json', ...auth(s.env.BUILD_STUDIO_DATA_AUTH) }, signal: AbortSignal.timeout(120_000) });
        if (!r.ok) throw new Error(`the data service answered ${r.status} for the list of ${prefix}`);
        const b = await r.json();
        const items = Array.isArray(b?.items) ? b.items : [];
        for (const i of items) if (isObj(i) && typeof i.path === 'string' && i.deleted !== true) out.push(i.path.slice(prefix.length).replace(/\.json$/, ''));
        if (!items.length || !b.next || b.next === after) break;
        after = String(b.next);
      }
      return new Set(out);
    },
  };

  const counts = env.AXF_SWITCH_COUNTS !== 'off';
  const copyEnv = { ...env };
  return {
    t, s, env, log, run, must, old, data,
    problems: () => [...s.problems, s.from ? '' : 'the old console does not answer (its pipeline cannot be switched or read)'].filter(Boolean),
    backup: () => (env.AXF_SWITCH_BACKUP === 'off' ? 'nowhere (the backup is switched off for a drill)' : backup(t, env, log)),
    /** The hand-over relay: sync | compare | take | release. Its exit code. */
    relay: (verb, extra = []) => relayRun(s, verb, extra, log),
    /** The whole comparison: every row read back and compared, then counted in Postgres on both sides. */
    compare: async () => (counts ? copyMain(['compare', '--to', t.id], copyEnv, log) : relayRun(s, 'compare', [], log)),
    /** The 5-minute copy from the old store: running again (after a put-back or a switch back). */
    copyTimerOn: async () => {
      if (env.AXF_SWITCH_COPY_TIMER === 'off') return;
      rmSync(doneFile(t, env.BUILD_STUDIO_COPY_STATE_DIR || t.state), { force: true });
      await copyMain(['install', '--to', t.id], copyEnv, log);
    },
    copyTimerOff: () => { if (env.AXF_SWITCH_COPY_TIMER !== 'off') rmSync(copyCronFile(t, env.BUILD_STUDIO_COPY_CRON_DIR || '/etc/cron.d'), { force: true }); },
  };
}

/* ================================================================== who is in charge */

/** Both sides as they are now. Reads only. */
export async function charge(io) {
  const d = await io.must(`${BS}.driver`);
  const sw = await io.must(`${PLUGIN}.switch`);
  return { driverNew: d.driver?.on === true, newOn: sw.on === true, oldOn: await io.old.pipelineOn(), blocked: String(d.driver?.blocked ?? '') };
}

/** The title of a build that is landing where the builds are driven now, or ''. */
export async function landing(io, driverNew) {
  if (driverNew) {
    for (const lane of ['live', 'test']) {
      const r = await io.run(`${BS}.pipeline.running`, { lane });
      const hit = (Array.isArray(r.builds) ? r.builds : []).find((b) => b?.status === 'landing');
      if (hit) return String(hit.title || hit.id);
    }
    return '';
  }
  const doc = await io.data.get(STORE);
  if (!doc.found || !Array.isArray(doc.body?.items)) throw new Error('the data service did not answer with the old Build Studio\'s store');
  const hit = doc.body.items.find((it) => it?.status === 'landing');
  return hit ? String(hit.title || hit.id) : '';
}

/* ================================================================== saying the steps */

/**
 * Saying the steps to the console. Only the first word can stop a run (`claim`: the console no longer keeps this ask,
 * it was cancelled); nothing has changed then. After that, telling is never allowed to break or undo the switch: a
 * word the console does not take is written to the log, and the switch goes on.
 */
function teller(io, run) {
  const tell = async (args) => io.run(`${PLUGIN}.switchover.step`, { id: run.id, ...args });
  const say = async (args) => {
    try { const r = await tell(args); if (r.ok === false) io.log(`${run.id}: the console did not take a step (${String(r.message ?? r.code)})`); return r; }
    catch (e) { io.log(`${run.id}: the console was not told a step (${errText(e)})`); return { ok: false }; }
  };
  return {
    say,
    /** The first word: this run is being carried out. Refused = it is over or cancelled there: stop, nothing was changed. */
    async claim() {
      const r = await tell({ state: 'running' });
      if (r.ok === false) throw new Stop(String(r.message ?? 'the console no longer keeps this switch'));
    },
    /** Run one step: said as running, then done with its note, or failed with why (and thrown on). */
    async step(id, fn, label) {
      await say({ state: 'running', step: { id, state: 'running', ...(label ? { label } : {}) } });
      io.log(`${run.id} ${id}: …`);
      try {
        const note = String((await fn()) ?? '');
        await say({ step: { id, state: 'done', note, ...(label ? { label } : {}) } });
        io.log(`${run.id} ${id}: done${note ? ` (${note})` : ''}`);
        return note;
      } catch (e) {
        io.log(`${run.id} ${id}: FAILED: ${errText(e)}`);
        await say({ step: { id, state: 'failed', note: errText(e), ...(label ? { label } : {}) } });
        throw Object.assign(new Error(errText(e)), { step: id });
      }
    },
  };
}

/* ================================================================== the way back's cargo */

/** Tell this console's Build Studio that its pipeline is off, when it still shows one as on (so the driver can be handed back). */
async function helloOff(io) {
  const st = await io.must(`${BS}.pipeline.status`);
  const pipe = isObj(st.pipeline) ? st.pipeline : {};
  if (st.driver?.on === true && pipe.id && pipe.id !== 'none' && pipe.state !== 'off') await io.must(`${BS}.pipeline.hello`, { adapter: pipe.id, label: pipe.label || pipe.id, state: 'off', note: 'switched off for the hand-back' });
}

async function pages(io, command, args = {}) {
  const out = [];
  for (;;) {
    const r = await io.must(command, { ...args, limit: 500, offset: out.length });
    const rows = Array.isArray(r.rows) ? r.rows : [];
    out.push(...rows);
    if (!rows.length || out.length >= (Number(r.total) || 0)) return out;
  }
}

/** A row as the old store keeps it: without the marks the new console puts on its own rows. */
const MARKS = ['mirror', 'mirrorSum', 'mirrorAs', 'sum', 'owner'];
const unmarked = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !MARKS.includes(k)));

/**
 * Carry what was made or moved on the new console into the old Build Studio's store, so a hand-back loses nothing.
 * Returns what was carried; `check` reads each of them back from the old store.
 *
 *   plans and builds   one write of the old store's document: every plan the new console holds, in its order, the
 *                      ones made or moved there as they are now; a plan only the old store has is kept (never lost);
 *                      a plan archived on the new console leaves the old live list. Refused when the old store moved
 *                      since it was read (somebody changed it): read again, once
 *   archived rows      each row archived on the new console that the old archive does not have
 *   test runs          each test run the old store does not have
 */
export async function carry(io) {
  const exp = await io.must(`${BS}.driver.export`);
  const changed = Array.isArray(exp.changed) ? exp.changed : [];
  const order = Array.isArray(exp.order) ? exp.order.map(String) : [];
  const items = new Map();
  for (const c of changed) items.set(String(c.id), (await io.must(`${BS}.driver.export`, { id: String(c.id) })).item);

  // rows archived on the new console, and the plans they took out of the live list
  const archivedThere = await io.data.ids(ARCHIVE);
  const rowsHere = (await pages(io, `${BS}.archive`)).filter((r) => r.mirror !== true && !archivedThere.has(String(r.id)));
  const archive = [];
  for (const r of rowsHere) archive.push(unmarked((await io.must(`${BS}.archive.show`, { id: String(r.id) })).row));
  const gone = new Set(archive.filter((r) => r.kind === 'plan' && (r.sourceSet || 'build-studio') === 'build-studio' && r.sourceId).map((r) => String(r.sourceId)));

  const runsThere = await io.data.ids(TEST_LOG);
  const runs = [];
  for (const r of (await io.must(`${BS}.test-log`, { limit: 500 })).rows ?? []) if (!runsThere.has(String(r.id))) runs.push(unmarked((await io.must(`${BS}.test-log.run`, { id: String(r.id) })).run));

  let kept = 0;
  for (let attempt = 0; ; attempt++) {
    const was = await io.data.get(STORE);
    if (!was.found || !Array.isArray(was.body?.items)) throw new Error('the data service did not answer with the old Build Studio\'s store');
    const there = new Map(was.body.items.filter(isObj).map((it) => [String(it.id), it]));
    const next = [];
    for (const id of order) {
      const it = items.get(id) ?? there.get(id) ?? (await io.must(`${BS}.driver.export`, { id })).item;
      if (!items.has(id) && !there.has(id)) items.set(id, it); // the old store lost it meanwhile: it is carried too
      next.push(it);
    }
    const named = new Set(order);
    const only = was.body.items.filter((it) => isObj(it) && !named.has(String(it.id)) && !gone.has(String(it.id)));
    kept = only.length;
    const apps = [...(Array.isArray(was.body.apps) ? was.body.apps : [])];
    for (const a of Array.isArray(exp.apps) ? exp.apps : []) if (isObj(a) && !apps.some((x) => x?.id === a.id)) apps.push(a);
    const doc = { ...was.body, items: [...next, ...only], apps, rev: (Number(was.body.rev) || 0) + 1, ...(isObj(exp.control) ? { control: { ...(isObj(was.body.control) ? was.body.control : {}), ...exp.control } } : {}) };
    if (!items.size && !gone.size) break; // nothing to write: the old store already holds every plan as it is here
    const put = await io.data.put(STORE, doc, was.etag);
    if (put.ok) break;
    if (attempt >= 1) throw new Error('the old Build Studio\'s store was changed twice while the plans were being carried to it; nothing was written');
  }
  // a row that is there already (the service's list can leave one out) is fine when it holds the same; never written over
  const add = async (path, row, what) => {
    const w = await io.data.put(path, row, '');
    if (w.ok) return;
    const there = await io.data.get(path);
    if (!there.found || canon(there.body) !== canon(row)) throw new Error(`${what} ${row.id} is already in the old store with something else; it was not written over`);
  };
  for (const r of archive) await add(`plugins/${ARCHIVE}${r.id}.json`, r, 'the archived row');
  for (const r of runs) await add(`plugins/${TEST_LOG}${r.id}.json`, r, 'the test run');
  return { changed, items, archive, runs, gone, kept, made: changed.filter((c) => c.change === 'added').length };
}

/** Read everything that was carried back from the old store, whole, and compare. Returns the differences. */
export async function carried(io, cargo) {
  const bad = [];
  const doc = await io.data.get(STORE);
  const there = new Map((Array.isArray(doc.body?.items) ? doc.body.items : []).filter(isObj).map((it) => [String(it.id), it]));
  for (const [id, it] of cargo.items) { const o = there.get(id); if (!o) bad.push(`${it.title || id}: not in the old store`); else if (canon(o) !== canon(it)) bad.push(`${it.title || id}: differs in the old store`); }
  for (const id of cargo.gone) if (there.has(id)) bad.push(`${id}: archived here and still in the old live list`);
  for (const r of cargo.archive) { const o = await io.data.get(`plugins/${ARCHIVE}${r.id}.json`); if (!o.found || canon(o.body) !== canon(r)) bad.push(`archived row ${r.id}: ${o.found ? 'differs' : 'not'} in the old archive`); }
  for (const r of cargo.runs) { const o = await io.data.get(`plugins/${TEST_LOG}${r.id}.json`); if (!o.found || canon(o.body) !== canon(r)) bad.push(`test run ${r.id}: ${o.found ? 'differs' : 'not'} in the old store`); }
  return bad;
}

const cargoSaid = (c) => `${plural(c.items.size, 'plan and build', 'plans and builds')} carried to the old Build Studio (${c.made} made here), ${plural(c.archive.length, 'archived row')}, ${plural(c.runs.length, 'test run')}`;

/* ================================================================== putting one back in charge */

/**
 * The old pipeline back in charge, by what is found: the new pipeline off, what was made here carried over, the
 * driver handed back, the old pipeline on, the copy running again. Each part only when it is needed.
 */
export async function oldInCharge(io, why, hint = {}) {
  const did = [];
  let c;
  try { c = await charge(io); } catch (e) {
    // the new console does not answer. If the driver was never handed over, the old side is whole: only its pipeline is off
    if (!hint.driverNotTaken) throw e;
    if ((await io.old.pipelineOn()) !== true) await io.old.setPipeline(true);
    await io.copyTimerOn();
    return `the old pipeline switched on (the new console did not answer: ${errText(e)}; the driver had not been handed over)`;
  }
  if (c.newOn) { await io.must(`${PLUGIN}.off`, { confirm: true, by: WHO, why }); did.push('the new pipeline switched off'); }
  if (c.driverNew) {
    await helloOff(io);
    const cargo = await carry(io);
    const bad = await carried(io, cargo);
    if (bad.length) throw new Error(`what was made here is not all in the old store (${bad.slice(0, 3).join('; ')})`);
    if ((await io.relay('release', ['--yes', '--why', why.slice(0, 200)])) !== 0) throw new Error('the driver could not be handed back');
    did.push(`the driver handed back${cargo.items.size ? ` (${cargoSaid(cargo)})` : ''}`);
  }
  if ((await io.old.pipelineOn()) !== true) { await io.old.setPipeline(true); did.push('the old pipeline switched on'); }
  await io.copyTimerOn();
  c = await charge(io);
  if (c.newOn || c.driverNew || c.oldOn !== true) throw new Error('the old pipeline is not in charge after putting it back');
  return did.join(', ') || 'the old pipeline was in charge already';
}

/** The new pipeline back in charge (a way back that failed half way): the old one off, the driver taken, the new one on. */
export async function newInCharge(io, why) {
  const did = [];
  let c = await charge(io);
  if (c.oldOn === true) { await io.old.setPipeline(false); did.push('the old pipeline switched off'); }
  if (!c.driverNew) {
    if ((await io.relay('take', ['--yes', '--why', why.slice(0, 200)])) !== 0) throw new Error('the driver could not be taken again');
    did.push('the driver taken again');
  }
  if (!c.newOn) { await io.must(`${PLUGIN}.on`, { confirm: true, by: WHO, why }); did.push('the new pipeline switched on'); }
  io.copyTimerOff();
  c = await charge(io);
  if (!c.newOn || !c.driverNew || c.oldOn === true) throw new Error('the new pipeline is not in charge after putting it back');
  return did.join(', ') || 'the new pipeline was in charge already';
}

/* ================================================================== the two roads */

async function failed(io, tell, run, e, putBack, name, hint = {}) {
  const why = `${STEP_NAMES[e.step] ? `${STEP_NAMES[e.step]} failed: ` : ''}${errText(e)}`;
  const label = `Put ${name} back in charge`;
  await tell.say({ state: 'running', step: { id: 'put-back', state: 'running', label } });
  let did = '';
  let trouble = null;
  try { did = await putBack(io, `the switch ${run.id} failed: ${why}`, hint); } catch (e2) { trouble = e2; }
  if (!trouble) {
    await tell.say({ step: { id: 'put-back', state: 'done', note: did, label } });
    await tell.say({ state: 'failed', result: 'put-back', note: `${why}. Put back: ${did}.` });
    io.log(`${run.id}: FAILED (${why}); ${name} is back in charge (${did})`);
    return 1;
  }
  let c = null;
  try { c = await charge(io); } catch { /* said below */ }
  const stands = c ? `Now: the driver is with ${c.driverNew ? 'the new' : 'the old'} Build Studio, the new pipeline is ${c.newOn ? 'on' : 'off'}, the old pipeline is ${c.oldOn === null ? 'not answering' : c.oldOn ? 'on' : 'off'}.` : 'The new console does not answer.';
  const note = `${why}. Putting ${name} back failed too: ${errText(trouble)}. ${stands} No build moves until one pipeline is on with its driver: on the VPS, run "node deploy/devconsole-switch.mjs status", then switch one pipeline on by hand.`;
  await tell.say({ step: { id: 'put-back', state: 'failed', note: errText(trouble), label } });
  await tell.say({ state: 'failed', result: 'needs-hands', note });
  await io.run(`${PLUGIN}.alert`, { severity: 'critical', key: `${PLUGIN}:switch`, title: 'The switch failed and could not be put back', body: note }).catch(() => undefined);
  io.log(`${run.id}: FAILED and NOT put back: ${note}`);
  return 2;
}

const STEP_NAMES = { 'old-off': 'Turning the old pipeline off', copy: 'The last copy', check: 'The check', driver: 'Handing the driver over', 'new-on': 'Turning the new pipeline on', 'new-off': 'Turning the new pipeline off', carry: 'Carrying the plans to the old Build Studio', 'old-on': 'Turning the old pipeline on' };

/** Switch over to the new pipeline. Under the pipelines' lock. Returns 0 when switched. */
export async function over(io, run) {
  const tell = teller(io, run);
  let driverTaken = false;
  try {
    await tell.claim();
    await tell.step('wait', async () => { const l = await landing(io, false); if (l) throw new Error(`'${l}' started landing`); return 'nothing is landing'; });
    await tell.step('old-off', async () => { const was = await io.old.pipelineOn(); await io.old.setPipeline(false); return was === false ? 'it was off already' : 'off, and it answers as off'; });
    await tell.step('copy', async () => {
      const dir = io.backup();
      if ((await io.relay('sync')) !== 0) throw new Error('the old Build Studio could not be read whole');
      return `backed up to ${dir}`;
    });
    await tell.step('check', async () => {
      // a plan somebody changed in the old console while it was compared shows as a difference: once more, then it counts
      if ((await io.compare()) !== 0 && (await io.compare()) !== 0) throw new Error('the copy is not the same as the old store (the differences are in /var/log/devconsole-switch.log)');
      return 'nothing lost, nothing twice';
    });
    let going = '';
    await tell.step('driver', async () => {
      driverTaken = true; // from here on the driver may be with the new Build Studio: a put-back looks
      if ((await io.relay('take', ['--yes', '--why', `switch ${run.id}, asked by ${run.by}`])) !== 0) throw new Error('the new Build Studio did not take the driver');
      const d = await io.must(`${BS}.driver`);
      if (d.driver?.on !== true) throw new Error('the driver still reads as the old Build Studio\'s');
      const st = await io.must(`${BS}.pipeline.status`);
      going = `${plural(Number(st.active) || 0, 'build')} in progress carr${Number(st.active) === 1 ? 'ies' : 'y'} on, ${Number(st.queued) || 0} queued`;
      return going;
    });
    await tell.step('new-on', async () => {
      await io.must(`${PLUGIN}.on`, { confirm: true, by: WHO, why: `switch ${run.id}, asked by ${run.by}` });
      if ((await io.must(`${PLUGIN}.switch`)).on !== true) throw new Error('the new pipeline still reads as off');
      return 'on; its first pass comes within two minutes';
    });
    io.copyTimerOff();
    await tell.say({ state: 'done', result: 'switched', note: `${going[0].toUpperCase()}${going.slice(1)}. To undo it, say "switch back to the old pipeline".` });
    io.log(`${run.id}: switched to the new pipeline`);
    return 0;
  } catch (e) {
    if (e instanceof Stop) { io.log(`${run.id}: stopped (${e.message})`); return 1; }
    if (e.step === 'wait') { await tell.say({ state: 'waiting', note: `${errText(e)}; it goes on when that build has landed` }); return 1; }
    return failed(io, tell, run, e, oldInCharge, 'the old pipeline', { driverNotTaken: !driverTaken });
  }
}

/** Switch back to the old pipeline. Under the pipelines' lock. Returns 0 when switched back. */
export async function back(io, run) {
  const tell = teller(io, run);
  try {
    await tell.claim();
    await tell.step('wait', async () => { const l = await landing(io, true); if (l) throw new Error(`'${l}' started landing`); return 'nothing is landing'; });
    await tell.step('new-off', async () => {
      const sw = await io.must(`${PLUGIN}.switch`);
      if (sw.on === true) await io.must(`${PLUGIN}.off`, { confirm: true, by: WHO, why: `switch back ${run.id}, asked by ${run.by}` });
      await helloOff(io);
      return sw.on === true ? 'off, and Build Studio is told' : 'it was off already';
    });
    let cargo = null;
    await tell.step('carry', async () => { const dir = io.backup(); cargo = await carry(io); return `${cargoSaid(cargo)}; ${plural(cargo.kept, 'plan')} only the old store has kept; backed up to ${dir}`; });
    await tell.step('check', async () => { const bad = await carried(io, cargo); if (bad.length) throw new Error(`not all of it is in the old store: ${bad.slice(0, 5).join('; ')}`); return 'every one reads back the same from the old store'; });
    await tell.step('driver', async () => {
      if ((await io.relay('release', ['--yes', '--why', `switch back ${run.id}, asked by ${run.by}`])) !== 0) throw new Error('the driver could not be handed back');
      if ((await io.must(`${BS}.driver`)).driver?.on === true) throw new Error('the driver still reads as this Build Studio\'s');
      return 'the old Build Studio drives';
    });
    await tell.step('old-on', async () => { await io.old.setPipeline(true); await io.copyTimerOn(); return 'on, and it answers as on'; });
    await tell.say({ state: 'done', result: 'switched', note: `${cargoSaid(cargo)[0].toUpperCase()}${cargoSaid(cargo).slice(1)}. Nothing here was removed.` });
    io.log(`${run.id}: switched back to the old pipeline`);
    return 0;
  } catch (e) {
    if (e instanceof Stop) { io.log(`${run.id}: stopped (${e.message})`); return 1; }
    if (e.step === 'wait') { await tell.say({ state: 'waiting', note: `${errText(e)}; it goes on when that build has landed` }); return 1; }
    return failed(io, tell, run, e, newInCharge, 'the new pipeline');
  }
}

/* ================================================================== a look */

/** The switch as the console keeps it, or null when its Pipeline plugin is not there. */
async function asked(io) {
  const r = await io.run(`${PLUGIN}.switchover.status`);
  return r.ok === false ? null : r;
}

/**
 * One look. Nothing asked: nothing. Asked: wait while a build is landing, else carry it out under the pipelines'
 * lock (`locked` runs the road while holding it). A run that died half way is put back.
 */
export async function tick(io, locked = (fn) => fn()) {
  const st = await asked(io);
  const run = st?.run;
  if (!run || !['asked', 'waiting', 'running'].includes(run.state)) return 0;
  const say = (args) => io.run(`${PLUGIN}.switchover.step`, { id: run.id, ...args });
  if (run.state === 'running') {
    // a look never meets a run that is going (the cron line runs one look at a time): this one's process died. Put the side it left back in charge
    return locked(async () => {
      // what is found decides. A switch that went all the way and only its last word was lost is done, and is never undone
      const c = await charge(io);
      const whole = run.want === 'new' ? c.driverNew && c.newOn && c.oldOn === false : !c.driverNew && !c.newOn && c.oldOn === true;
      if (whole) {
        await say({ step: { id: run.want === 'new' ? 'new-on' : 'old-on', state: 'done', note: 'found done' } });
        await say({ state: 'done', result: 'switched', note: 'Found done: every part of it is in place.' });
        io.log(`${run.id}: found done`);
        return 0;
      }
      io.log(`${run.id}: found half way (its process ended); putting ${run.want === 'new' ? 'the old' : 'the new'} pipeline back in charge`);
      return failed(io, teller(io, run), run, new Error('the switch was cut off half way (the VPS restarted or its process ended)'), run.want === 'new' ? oldInCharge : newInCharge, run.want === 'new' ? 'the old pipeline' : 'the new pipeline');
    });
  }
  const problems = io.problems();
  if (problems.length) {
    await say({ state: 'failed', result: 'put-back', note: `Nothing was changed: ${problems.join('; ')}.` });
    io.log(`${run.id}: not started (${problems.join('; ')})`);
    return 1;
  }
  const c = await charge(io);
  if (run.want === 'new' && c.driverNew) { await say({ state: 'failed', result: 'put-back', note: 'Nothing was changed: the new Build Studio already drives the builds.' }); return 1; }
  if (run.want === 'old' && !c.driverNew) { await say({ state: 'failed', result: 'put-back', note: 'Nothing was changed: the old Build Studio already drives the builds.' }); return 1; }
  const l = await landing(io, c.driverNew);
  if (l) {
    const waited = (Date.now() - Date.parse(run.askedAt)) / 60000;
    const set = Number((await io.run(`${PLUGIN}.switch`)).settings?.switchWaitMinutes);
    const most = Number(io.env.AXF_SWITCH_WAIT_MIN) || (set >= 5 ? set : WAIT_MIN);
    if (waited > most) { await say({ state: 'failed', result: 'put-back', note: `Nothing was changed: '${l}' was still landing after ${most} minutes. Ask again when it has landed.` }); return 1; }
    const note = `'${l}' is landing on main; the switch starts when it has landed`;
    if (run.state !== 'waiting' || run.note !== note) await say({ state: 'waiting', note });
    io.log(`${run.id}: waiting (${note})`);
    return 0;
  }
  return locked(() => (run.want === 'new' ? over(io, run) : back(io, run)));
}

/** Run `fn` while holding the lock both pipelines' passes take: a pass that is going finishes first (15 minutes at most). */
function underLock(io, verb) {
  const lock = io.env.AXF_SWITCH_LOCK || LOCK;
  if (lock === 'off') return null;
  return () => {
    const r = spawnSync('flock', ['-w', '900', lock, process.execPath, SELF, verb, '--to', io.t.id], { stdio: 'inherit', env: { ...io.env, AXF_SWITCH_HELD: '1' } });
    if (r.status === null || r.error) throw new Error(`the pipelines' lock (${lock}) could not be taken in 15 minutes: a pass is still running`);
    return r.status;
  };
}

export async function status(io) {
  let c;
  try { c = await charge(io); } catch (e) {
    io.log(`the new console (${io.t.name}) cannot say who is in charge: ${errText(e)}. A console from before this build has no switch: deploy this build first.`);
    return 1;
  }
  const st = await asked(io);
  const lines = [
    `the new console (${io.t.name}): the driver is with ${c.driverNew ? 'the new' : 'the old'} Build Studio; the new pipeline is ${c.newOn ? 'on' : 'off'}`,
    `the old pipeline: ${c.oldOn === null ? 'not answering' : c.oldOn ? 'on' : 'off'}`,
    `in charge: ${c.driverNew && c.newOn && c.oldOn !== true ? 'the new pipeline' : !c.driverNew && !c.newOn && c.oldOn === true ? 'the old pipeline' : 'NEITHER cleanly: one pipeline must be on with its driver'}`,
    `the switch: ${st ? String(st.said) : 'the Pipeline plugin of the new console does not know it (an older console)'}`,
  ];
  for (const l of lines) io.log(l);
  return 0;
}

export async function main(argv, env = process.env, log = console.log) {
  const [verb = '', ...rest] = argv;
  if (!['tick', 'carry-out', 'status', 'check', 'install', 'uninstall'].includes(verb)) {
    log('devconsole-switch.mjs tick | status | check | install | uninstall   [--to live|sandbox]');
    return verb ? 2 : 0;
  }
  const t = targetOf(rest.includes('--to') ? rest : ['--to', 'live']);
  const cronDir = env.AXF_SWITCH_CRON_DIR || '/etc/cron.d';
  const say = (line) => log(verb === 'tick' || verb === 'carry-out' ? `${new Date().toISOString()} ${line}` : line);
  if (verb === 'install') {
    if (t.id !== 'live') { say('the sandbox gets no timer: nothing switches there'); return 0; }
    writeFileSync(cronFile(cronDir), cronText({ node: process.execPath, script: join(HERE, 'deploy/devconsole-switch.mjs'), log: env.AXF_SWITCH_LOG || '/var/log/devconsole-switch.log', file: cronFile(cronDir) }), { mode: 0o644 });
    say(`the timer is in ${cronFile(cronDir)}: a look every minute; it acts only when a switch was asked in the console`);
    return 0;
  }
  if (verb === 'uninstall') { rmSync(cronFile(cronDir), { force: true }); say(`the timer is removed (${cronFile(cronDir)})`); return 0; }
  if (verb === 'tick') {
    // a look with nothing asked asks the new console one question and nothing of the old one
    const peek = await asked(hands(t, { ...env, BUILD_STUDIO_COPY_NEW_ONLY: '1' }, say)).catch(() => null);
    if (!peek?.run || !['asked', 'waiting', 'running'].includes(peek.run.state)) return 0;
  }
  const io = hands(t, env, say);
  if (verb === 'check') {
    const problems = io.problems();
    say(`the new console: ${io.s.to || 'not found'}; the old rows: ${io.s.dataUrl || 'not found'}; the old console: ${io.s.from || 'not answering'}; the relay: ${io.s.relay || 'not found'}; the lock: ${env.AXF_SWITCH_LOCK || LOCK}${existsSync(cronFile(cronDir)) ? '' : '; no timer installed'}`);
    for (const p of problems) say(`a switch could not run: ${p}`);
    return problems.length ? 1 : status(io);
  }
  if (verb === 'status') return status(io);
  // `carry-out` is this script again, holding the lock: it runs the road in this process
  return tick(io, verb === 'carry-out' || env.AXF_SWITCH_HELD === '1' ? undefined : underLock(io, 'carry-out') ?? undefined);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`${new Date().toISOString()} failed: ${errText(e)}`); process.exitCode = 1; });
}
