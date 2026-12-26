#!/usr/bin/env node
/**
 * The switch, practised (deploy/devconsole-switch.mjs): the whole road over, the way back, and what happens when a
 * part fails, against a new console and a stand-in for the old side. Nothing of the real old console is touched.
 *
 *   node deploy/devconsole-switch.drill.mjs rehearse --door http://127.0.0.1:<port> --wall-file <env file> [--out <report.md>]
 *
 * `rehearse` is the practice on a copy of the real data: it reads the old Build Studio's rows from the data service
 * (GET only) into a stand-in on this machine, and runs the switch between that stand-in and the console at `--door`
 * (a host of this branch's code on the sandbox's database, on a private port). The real old pipeline stays on and is
 * never asked anything; the real rows are never written. deploy/devconsole-switch.test.mjs runs the same drill on a
 * small store against the plugins' own test console.
 *
 * The stand-in (`oldSide`) is the old side as the switch meets it: the data service's records of the old Build Studio
 * (read, list, and write with a tag), the old console's `state` answer, and the old pipeline's switch.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sides, targetOf } from './build-studio-copy.mjs';
import { ARCHIVE, BS, OLD_PIPELINE, PLUGIN, STORE, TEST_LOG, canon, charge, hands, tick } from './devconsole-switch.mjs';

/** This checkout's relay: a drill never runs the one of another checkout on this machine. */
const RELAY_HERE = resolve(fileURLToPath(import.meta.url), '../../apps/devconsole/plugins/build-studio/relay.ts'); // axf-not-plugin:build-studio (the new console's own plugin folder)
const clone = (v) => JSON.parse(JSON.stringify(v));

/* ================================================================== the old side, stood in for */

/**
 * `seed`: { doc (the store document), archive: [rows], runs: [rows], fixes: { <id>: body } }. Answers on loopback.
 * `fail` makes a part fail on purpose: { off, on, put, read } (the old pipeline's switch, a write, a read of the archive).
 */
export async function oldSide(seed) {
  const records = new Map(); // path under the namespace `plugins` → { rev, body }
  const put = (path, body) => { const was = records.get(path); records.set(path, { rev: (was?.rev ?? 0) + 1, body: clone(body) }); };
  put('build-studio/store.json', seed.doc);
  for (const r of seed.archive ?? []) put(`${ARCHIVE}${r.id}.json`, r);
  for (const r of seed.runs ?? []) put(`${TEST_LOG}${r.id}.json`, r);
  for (const [id, body] of Object.entries(seed.fixes ?? {})) put(`pipeline-v1/fix-library/${id}`, body);
  const etag = (rec) => `"${rec.rev}-${createHash('sha256').update(JSON.stringify(rec.body)).digest('hex').slice(0, 16)}"`;
  const st = { on: true, fail: {}, writes: [], flips: [] };
  const doc = () => records.get('build-studio/store.json').body;

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const send = (status, data, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
      const url = new URL(req.url, 'http://x');
      const path = decodeURIComponent(url.pathname);
      // the old console
      if (path === `/api/plugins/${OLD_PIPELINE}/status`) return st.on ? send(200, { ok: true, id: OLD_PIPELINE }) : send(404, { detail: 'Not Found' });
      if (path === `/api/plugins/${OLD_PIPELINE}/enabled` && req.method === 'POST') {
        const on = JSON.parse(body || '{}').enabled === true;
        if (st.fail[on ? 'on' : 'off']) return send(500, { detail: 'the stand-in was told to fail this' });
        st.on = on; st.flips.push(on);
        return send(200, { ok: true, folder: 'pipeline-v1', enabled: on });
      }
      if (path === '/api/plugins/build-studio/state') { // axf-not-plugin:build-studio (the old console's answer, stood in for)
        const d = doc();
        return send(200, { ok: true, rev: d.rev, items: d.items, control: d.control, laneControl: d.laneControl, apps: d.apps, undo: (d.undo ?? []).length,
          pipeline: st.on ? { id: 'pipeline-v1', label: 'Pipeline v1', built: true, state: 'ready', note: '' } : { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' } });
      }
      // the data service
      if (path === '/v1/plugins' && req.method === 'GET') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const after = url.searchParams.get('after') ?? '';
        const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit')) || 100, 1000));
        const all = [...records.keys()].filter((p) => p.startsWith(prefix)).sort();
        const page = all.filter((p) => p > after).slice(0, limit);
        return send(200, { items: page.map((p) => ({ path: p, etag: etag(records.get(p)) })), total: all.length, next: page.length === limit ? page[page.length - 1] : '' });
      }
      if (path.startsWith('/v1/plugins/')) {
        const key = path.slice('/v1/plugins/'.length);
        const rec = records.get(key);
        if (req.method === 'GET') {
          if (st.fail.read && key.startsWith(ARCHIVE)) return send(500, { code: 'failed' });
          return rec ? send(200, rec.body, { etag: etag(rec) }) : send(404, { code: 'not_found' });
        }
        if (req.method === 'PUT') {
          if (st.fail.put) return send(500, { code: 'failed' });
          const match = req.headers['if-match']; const none = req.headers['if-none-match'];
          if (!match && !none) return send(428, { code: 'precondition_required' });
          if (none ? !!rec : !rec || (match !== etag(rec) && match !== String(rec.rev))) return send(409, { code: 'conflict' });
          put(key, JSON.parse(body)); st.writes.push(key);
          return send(200, { path: key, rev: records.get(key).rev });
        }
      }
      return send(404, { code: 'not_found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`, st, doc, records,
    item: (id) => doc().items.find((it) => it.id === id),
    /** Change the store as the old console would (a new revision). */
    change: (fn) => { const d = clone(doc()); fn(d); d.rev = (Number(d.rev) || 0) + 1; put('build-studio/store.json', d); },
    reset: (to) => { put('build-studio/store.json', to.doc); },
    close: () => new Promise((r) => server.close(r)),
  };
}

/** A copy of what the real old Build Studio holds, read from the data service (GET only). */
export async function realCopy(env = process.env, log = console.log) {
  const s = sides(targetOf(['--to', 'sandbox']), Object.fromEntries(Object.entries(env).filter(([k]) => !/^BUILD_STUDIO_COPY_(DATA|OLD)_URL$/.test(k))));
  if (!s.dataUrl || !s.env.BUILD_STUDIO_DATA_AUTH) throw new Error('the data service was not found on this machine');
  const get = async (path) => {
    const r = await fetch(`${s.dataUrl.replace(/\/+$/, '')}/v1/${path}`, { headers: { accept: 'application/json', authorization: s.env.BUILD_STUDIO_DATA_AUTH } });
    if (!r.ok) throw new Error(`the data service answered ${r.status} for ${path.split('?')[0]}`);
    return r.json();
  };
  const under = async (prefix) => {
    const paths = []; let after = '';
    for (;;) {
      const r = await get(`plugins?prefix=${encodeURIComponent(prefix)}&limit=500${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      for (const i of r.items ?? []) if (i.deleted !== true) paths.push(i.path);
      if (!(r.items ?? []).length || !r.next || r.next === after) break;
      after = r.next;
    }
    const out = [];
    for (let i = 0; i < paths.length; i += 8) out.push(...await Promise.all(paths.slice(i, i + 8).map(async (p) => [p, await get(`plugins/${p.split('/').map(encodeURIComponent).join('/')}`)])));
    return out;
  };
  const doc = await get(STORE);
  const archive = (await under(ARCHIVE)).map(([, b]) => b);
  const runs = (await under(TEST_LOG)).map(([, b]) => b);
  const fixes = Object.fromEntries((await under('pipeline-v1/fix-library/')).map(([p, b]) => [p.slice('pipeline-v1/fix-library/'.length), b]));
  log(`a copy of the real store: ${doc.items.length} plans and builds (revision ${doc.rev}), ${archive.length} archived rows, ${runs.length} test runs, ${Object.keys(fixes).length} fix library entries`);
  return { doc, archive, runs, fixes };
}

/* ================================================================== the drill */

/**
 * The whole practice. `o`: { stand (oldSide), env (for the switch's hands: where the new console is), log, full
 * (also archive a plan on the new console and carry it back; leaves a row in the new console's archive), lock }.
 * Returns the checks: [{ name, ok, detail }].
 */
export async function drill(o) {
  const { stand } = o;
  const log = o.log ?? (() => undefined);
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail: ok ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600) }); log(`${ok ? 'ok    ' : 'FAILED'}  ${name}${ok || !detail ? '' : `: ${checks[checks.length - 1].detail}`}`); };
  const lines = [];
  const io = () => hands(targetOf(['--to', 'sandbox']), { ...o.env, BUILD_STUDIO_COPY_DATA_URL: stand.url, BUILD_STUDIO_COPY_OLD_URL: stand.url, AXF_SWITCH_COUNTS: 'off', AXF_SWITCH_COPY_TIMER: 'off', AXF_SWITCH_LOCK: 'off', AXF_SWITCH_BACKUP: 'off', BUILD_STUDIO_COPY_RELAY: RELAY_HERE }, (l) => { lines.push(l); if (o.verbose) log(`        ${l}`); });
  const h = io();
  const run = (command, args = {}) => h.run(command, args);
  const look = () => tick(io());
  const sw = async () => (await run(`${PLUGIN}.switchover.status`)).run;
  const ask = (command) => run(`${PLUGIN}.${command}`, { confirm: true, rehearsal: true, by: 'drill' });
  const pristine = { doc: clone(stand.doc()) };

  check('a switch would find everything it needs', h.problems().length === 0, h.problems());
  const before = await charge(h);
  check('before: the old pipeline is in charge', before.oldOn === true && !before.driverNew && !before.newOn, before);

  // nothing switches on its own
  await look();
  check('with no ask, a look changes nothing', stand.st.flips.length === 0 && (await charge(h)).oldOn === true);

  // a build in progress, and one that is landing
  const going = stand.doc().items.find((it) => ['building', 'testing', 'fixing'].includes(it.status)) ?? null;
  check('the copy holds a build in progress', !!going, 'no build is in progress in the old store: the practice needs one');
  const lander = stand.doc().items.find((it) => it.status === 'landed') ?? null;
  if (lander) stand.change((d) => { d.items.find((it) => it.id === lander.id).status = 'landing'; });

  const first = await run(`${PLUGIN}.switchover`, { rehearsal: true, by: 'drill' });
  check('the switch asks first, and switches nothing', first.confirm === true && first.asked === false && (await sw())?.state !== 'asked', first.said);
  const asked = await ask('switchover');
  check('asked twice, the ask is kept for the VPS', asked.asked === true && (await sw()).state === 'asked', asked);
  if (lander) {
    await look();
    const w = await sw();
    check('while a build is landing it waits, and nothing is changed', w.state === 'waiting' && /landing/.test(w.note) && stand.st.flips.length === 0 && (await charge(h)).oldOn === true, w);
    const c = await run(`${PLUGIN}.switchover.cancel`, { by: 'drill' });
    check('a waiting switch can be cancelled, and then nothing happens', c.cancelled === true && (await look()) === 0 && stand.st.flips.length === 0, c);
    await ask('switchover');
    await look();
    stand.change((d) => { d.items.find((it) => it.id === lander.id).status = 'landed'; });
  }

  // the switch
  const t0 = Date.now();
  const code = await look();
  const done = await sw();
  const after = await charge(h);
  check('the switch goes through: every step done', code === 0 && done.state === 'done' && done.steps.every((s) => s.state === 'done'), { code, state: done.state, note: done.note, steps: done.steps.map((s) => `${s.id}:${s.state}:${s.note}`), log: lines.slice(-12) });
  check('after: the new pipeline is in charge, the old one is off', after.driverNew && after.newOn && after.oldOn === false, after);
  check('the old store was only read on the way over', stand.st.writes.length === 0, stand.st.writes);
  const took = Math.round((Date.now() - t0) / 1000);
  if (going) {
    const running = [...((await run(`${BS}.pipeline.running`, { lane: 'live' })).builds ?? []), ...((await run(`${BS}.pipeline.running`, { lane: 'test' })).builds ?? [])];
    const mine = running.find((b) => b.id === going.id);
    const stepsThere = (going.steps ?? []).map((s) => `${s.id}:${s.status}`).join(',');
    const stepsHere = ((mine?.steps ?? [])).map((s) => `${s.id}:${s.status}`).join(',');
    check('the build in progress carries on: the new pipeline is handed it with the same status and steps', !!mine && mine.status === going.status && stepsHere === stepsThere, { there: `${going.status} ${stepsThere}`, here: mine ? `${mine.status} ${stepsHere}` : 'not handed out' });
  }

  // work on the new console: a plan made here, a build moved here
  const made = await run(`${BS}.plan.add`, { title: 'Rehearsal: a plan made on the new console', notes: 'Made by the switch drill. It must be in the old Build Studio after the way back.', steps: ['One step'], by: 'drill' });
  const madeId = String(made.plan?.id ?? made.item?.id ?? '');
  check('a plan can be made on the new console once it drives', made.ok !== false && !!madeId, made);
  let moved = null;
  if (going) {
    const hello = await run(`${BS}.pipeline.hello`, { adapter: 'drill-pipeline', label: 'Drill pipeline', state: 'working', note: 'the drill' });
    const rep = await run(`${BS}.pipeline.report`, { report: { id: going.id, note: 'a note the drill reported on the new console', epoch: hello.driver?.epoch }, by: 'drill-pipeline' });
    moved = rep.ok !== false ? going.id : null;
    check('the new console takes a pipeline\'s report for the build in progress', rep.ok !== false, rep);
    await run(`${BS}.pipeline.hello`, { adapter: 'drill-pipeline', label: 'Drill pipeline', state: 'off', note: 'the drill is over' });
  }
  let archivedPlan = '';
  if (o.full) {
    const extra = await run(`${BS}.plan.add`, { title: 'Rehearsal: a plan archived on the new console', by: 'drill' });
    archivedPlan = String(extra.plan?.id ?? extra.item?.id ?? '');
    const arch = await run(`${BS}.archive.add`, { id: archivedPlan, reason: 'the drill', by: 'drill' });
    check('a plan can be archived on the new console', arch.ok !== false, arch);
  }

  // the way back
  const carries = await run(`${BS}.driver.export`);
  check('the new console says what a hand-back carries: the plan made here and the build moved here', (carries.changed ?? []).some((c) => c.id === madeId && c.change === 'added') && (!moved || (carries.changed ?? []).some((c) => c.id === moved)), carries.said);
  await ask('switchback');
  const backCode = await look();
  const wentBack = await sw();
  const c2 = await charge(h);
  check('the way back goes through: every step done', backCode === 0 && wentBack.state === 'done' && wentBack.steps.every((s) => s.state === 'done'), { state: wentBack.state, note: wentBack.note, steps: wentBack.steps.map((s) => `${s.id}:${s.state}:${s.note}`), log: lines.slice(-12) });
  check('after the way back: the old pipeline is in charge again', c2.oldOn === true && !c2.driverNew && !c2.newOn, c2);
  const there = stand.item(madeId);
  check('the plan made on the new console is in the old Build Studio, whole', !!there && there.title === 'Rehearsal: a plan made on the new console' && (there.steps ?? []).length === 1 && !('mirror' in there), there ?? 'not there');
  if (moved) {
    const exp = (await run(`${BS}.driver.export`, { id: moved })).item;
    check('the build moved on the new console is the same in the old Build Studio', canon(stand.item(moved)) === canon(exp), 'differs');
  }
  check('nothing else in the old store was changed or lost', pristine.doc.items.every((it) => it.id === moved || canon(stand.item(it.id)) === canon(it)) && stand.doc().items.length === pristine.doc.items.length + 1, `${stand.doc().items.length} plans now, ${pristine.doc.items.length} before`);
  if (o.full) {
    const row = [...stand.records.keys()].find((k) => k.startsWith(ARCHIVE) && stand.records.get(k).body.sourceId === archivedPlan);
    check('a plan archived on the new console is in the old archive, and not in the old live list', !!row && !stand.item(archivedPlan), row ?? 'no row');
  }
  const kept = await run(`${BS}.plan`, { id: madeId });
  check('nothing was removed from the new console', kept.ok !== false && kept.plan?.title === 'Rehearsal: a plan made on the new console', kept);
  // a reading from the old one after the way back: the plan is here once, not twice
  const reading = await h.relay('sync');
  const ids = (await run(`${BS}.driver.export`)).order ?? [];
  check('a reading after the way back keeps the plan, once', reading === 0 && ids.filter((id) => id === madeId).length === 1, { reading, n: ids.filter((id) => id === madeId).length });

  // a part fails: the old pipeline cannot be turned off
  stand.st.fail = { off: true };
  await ask('switchover');
  await look();
  let f = await sw();
  let c3 = await charge(h);
  check('the old pipeline will not turn off: the switch fails, says why, and the old one stays in charge', f.state === 'failed' && f.result === 'put-back' && /old pipeline/i.test(f.note) && c3.oldOn === true && !c3.driverNew && !c3.newOn, { f: f.note, c3 });

  // a part fails after the old pipeline is off: the copy cannot be read
  stand.st.fail = { read: true };
  await ask('switchover');
  await look();
  f = await sw();
  c3 = await charge(h);
  check('the last copy fails: the old pipeline is switched on again by itself, and the reason is said', f.state === 'failed' && f.result === 'put-back' && /copy/i.test(f.note) && c3.oldOn === true && !c3.driverNew && !c3.newOn && f.steps.some((s) => s.id === 'put-back' && s.state === 'done'), { f: f.note, c3, steps: f.steps.map((s) => `${s.id}:${s.state}`) });
  stand.st.fail = {};

  // cut off half way with the driver already handed over: the next look puts the old one back
  await ask('switchover');
  const cut = await sw();
  await run(`${PLUGIN}.switchover.step`, { id: cut.id, state: 'running', step: { id: 'driver', state: 'running' } });
  await h.old.setPipeline(false);
  const tookDriver = await h.relay('take', ['--yes', '--why', 'the drill cuts the switch off here']);
  await look();
  f = await sw();
  c3 = await charge(h);
  check('cut off half way with the driver handed over: the next look hands it back and turns the old pipeline on', tookDriver === 0 && f.state === 'failed' && f.result === 'put-back' && /cut off/.test(f.note) && c3.oldOn === true && !c3.driverNew && !c3.newOn, { tookDriver, f: f.note, c3, log: lines.slice(-8) });

  // the way back fails: the old store refuses the write. The new pipeline stays in charge, nothing is lost
  // cut off after its last part: everything is in place and only the last word was lost. The next look says done, and undoes nothing
  await ask('switchover');
  const late = await sw();
  await run(`${PLUGIN}.switchover.step`, { id: late.id, state: 'running', step: { id: 'new-on', state: 'running' } });
  await h.old.setPipeline(false);
  const tookAgain = await h.relay('take', ['--yes', '--why', 'the drill cuts the switch off after its last part']);
  await run(`${PLUGIN}.on`, { confirm: true, by: 'drill' });
  await look();
  const again = await charge(h);
  const found = await sw();
  check('cut off after its last part: the next look finds the switch done, and undoes nothing', tookAgain === 0 && found.state === 'done' && found.result === 'switched' && again.driverNew && again.newOn && again.oldOn === false, { found: found.note, again });
  const second = await run(`${BS}.plan.add`, { title: 'Rehearsal: a second plan made on the new console', by: 'drill' });
  const secondId = String(second.plan?.id ?? second.item?.id ?? '');
  stand.st.fail = { put: true };
  await ask('switchback');
  await look();
  f = await sw();
  c3 = await charge(h);
  check('the way back fails at the old store: the new pipeline is put back in charge, and the plan is still here', again.driverNew && again.newOn && f.state === 'failed' && f.result === 'put-back' && c3.driverNew && c3.newOn && c3.oldOn === false && (await run(`${BS}.plan`, { id: secondId })).ok !== false && !stand.item(secondId), { f: f.note, c3 });
  stand.st.fail = {};

  // and back for good, so the practice ends as it began
  await ask('switchback');
  await look();
  const end = await charge(h);
  check('the practice ends as it began: the old pipeline in charge, both plans in the old store', end.oldOn === true && !end.driverNew && !end.newOn && !!stand.item(madeId) && !!stand.item(secondId), end);
  return { checks, took, going: going ? { id: going.id, title: going.title, status: going.status } : null, madeId, secondId, pristine, lines };
}

/* ================================================================== rehearse: on a copy of the real data */

async function rehearse(argv, env = process.env, log = console.log) {
  const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? String(argv[i + 1] ?? '') : ''; };
  const door = opt('door');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(door)) { log('rehearse needs --door http://127.0.0.1:<port> (a host of this code on the sandbox\'s database) and --wall-file <its env file>'); return 2; }
  const seed = await realCopy(env, log);
  const stand = await oldSide(seed);
  const state = mkdtempSync(join(tmpdir(), 'switch-rehearsal-'));
  try {
    const out = await drill({ stand, log, verbose: argv.includes('--verbose'), env: { ...env, BUILD_STUDIO_COPY_URL: door, BUILD_STUDIO_COPY_WALL_FILE: opt('wall-file'), BUILD_STUDIO_COPY_STATE_DIR: state, BUILD_STUDIO_COPY_BACKUPS: opt('backups') || env.BUILD_STUDIO_COPY_BACKUPS || '' } });
    // leave the console as a reading of the real store makes it: one reading (the drill's plans, carried to the copy,
    // become copies here), then they go from the copy, then one more reading takes them away here too
    const h = hands(targetOf(['--to', 'sandbox']), { ...env, BUILD_STUDIO_COPY_URL: door, BUILD_STUDIO_COPY_WALL_FILE: opt('wall-file'), BUILD_STUDIO_COPY_DATA_URL: stand.url, BUILD_STUDIO_COPY_OLD_URL: stand.url, BUILD_STUDIO_COPY_RELAY: RELAY_HERE }, () => undefined);
    await h.relay('sync');
    stand.reset(out.pristine);
    const tidy = await h.relay('sync');
    const left = ((await h.run(`${BS}.driver.export`)).order ?? []).filter((id) => id === out.madeId || id === out.secondId).length;
    log(`${tidy === 0 && left === 0 ? 'ok    ' : 'FAILED'}  the console is left as a reading of the real store makes it (the drill's plans are gone from it)`);
    const failed = out.checks.filter((c) => !c.ok).length + (tidy === 0 && left === 0 ? 0 : 1);
    log(`${out.checks.length + 1 - failed} of ${out.checks.length + 1} passed; the switch itself took ${out.took} s${out.going ? `; the build in progress was "${out.going.title}" (${out.going.status})` : ''}`);
    if (opt('out')) {
      writeFileSync(resolve(opt('out')), [
        `Rehearsal of the switch, ${new Date().toISOString()}`, '',
        `On a copy of the real store: ${seed.doc.items.length} plans and builds (revision ${seed.doc.rev}), ${seed.archive.length} archived rows, ${seed.runs.length} test runs.`,
        out.going ? `The build in progress: "${out.going.title}" (${out.going.status}).` : 'No build was in progress.', `The switch itself took ${out.took} s.`, '',
        ...out.checks.map((c) => `- ${c.ok ? 'ok' : 'FAILED'}: ${c.name}${c.detail ? ` (${c.detail})` : ''}`),
        `- ${tidy === 0 && left === 0 ? 'ok' : 'FAILED'}: the console is left as a reading of the real store makes it`, '',
      ].join('\n'));
    }
    return failed ? 1 : 0;
  } finally { await stand.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [verb, ...rest] = process.argv.slice(2);
  if (verb !== 'rehearse') { console.log('devconsole-switch.drill.mjs rehearse --door http://127.0.0.1:<port> --wall-file <env file> [--out <report>] [--verbose]'); process.exitCode = verb ? 2 : 0; }
  else rehearse(rest).then((code) => { process.exitCode = code; }, (e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; });
}
