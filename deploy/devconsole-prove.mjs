#!/usr/bin/env node
/**
 * The proof build of the new console's pipeline (pipeline-proof@1), on the VPS.
 *
 * Until one tiny real build has gone from a plan to main on the new pipeline, the port of the builds to the new
 * console is not called done. The console keeps the ask (the Pipeline plugin's `proof`, by itself after a switch that
 * Brett pressed, or "run the proof build"); its container can start no process and reach nothing outside, so this
 * script, on the host, carries it out and says every check back (`proof.step`). The result goes to his phone (the
 * plugin tells Phone Connect when a proof ends).
 *
 *   node deploy/devconsole-prove.mjs tick    [--to live|sandbox]   one look (the cron line, every minute)
 *   node deploy/devconsole-prove.mjs status  [--to …]              whether the port is proven, and the last proof; reads only
 *   node deploy/devconsole-prove.mjs sandbox [--claude real] [--out <report.md>] [--shots <dir>] [--keep]
 *                                             the whole practice on this machine (deploy/devconsole-prove.drill.mjs):
 *                                             nothing of the live console, the old console, GitHub or main is touched
 *
 * What a look does for a proof that was asked:
 *
 *   made      makes the plan the console hands it (one step, one line in one file) through Build Studio's own
 *             commands, and sends it to the queue. A plan it already made for this proof is found, never made twice
 *   taken     the build left the queue: this pipeline took it and split it
 *   built     every step is done (a Claude run on this host)
 *   pr        its pull request is open
 *   ci        the checks passed (the build is built)
 *   landed    it is merged (Brett approved that commit in the sandbox, like every build)
 *   main      its line is in the proof file on origin's main
 *
 * It only reads the build; it never moves, fixes, merges or approves it: the pipeline and Brett do. A build that
 * failed or went away fails the proof with what Build Studio says of it; one that has not landed after the Pipeline
 * plugin's setting "The proof build may take at most" (48 hours) fails it too, and the build is left as it is.
 * Nothing is kept on the host: every look reads how far the proof is from the console.
 *
 * Environment (names only): what deploy/build-studio-copy.mjs reads to find the new console, AXF_PROVE_REPO (the
 * checkout whose origin is looked at; default this checkout), AXF_PROVE_WAIT_HOURS, AXF_PROVE_FETCH (`off` = main
 * is read as it was last fetched).
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { targetOf } from './build-studio-copy.mjs';
import { hands } from './devconsole-switch.mjs';

export const PLUGIN = 'pipeline';
export const BS = 'build-studio';
export const WAIT_HOURS = 48;
const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOT_TAKEN = ['planned', 'pending', 'queued'];
const PAST_CI = ['built', 'landing', 'landed'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const errText = (e) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 500);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const took = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 120 ? plural(m, 'minute') : plural(Math.round(m / 60), 'hour'); };

/** The new console as the proof reaches it: its shell's commands, signed the way the wall signs (never the old console). */
export function door(t, env = process.env, log = console.log) {
  const io = hands(t, { ...env, BUILD_STUDIO_COPY_NEW_ONLY: '1' }, log);
  return { t, env, log, run: io.run, must: io.must, repo: env.AXF_PROVE_REPO || HERE };
}

/** The text of a file on origin's main, or null. Fetches first (the token broker of the checkout, when it has one). */
export function onMain(io, file) {
  const git = (args) => spawnSync('git', ['-C', io.repo, ...args], { encoding: 'utf8', timeout: 120_000 });
  if (io.env.AXF_PROVE_FETCH !== 'off') {
    const helper = `!node ${resolve(HERE, 'framework/cli/github-token.mjs')} credential`;
    const f = git(['-c', 'credential.helper=', '-c', `credential.helper=${helper}`, 'fetch', '-q', 'origin', 'main']);
    if (f.status !== 0) { const plain = git(['fetch', '-q', 'origin', 'main']); if (plain.status !== 0) throw new Error(`main could not be fetched (${(plain.stderr || f.stderr || '').trim().split('\n').pop()})`); }
  }
  const r = git(['show', `origin/main:${file}`]);
  return r.status === 0 ? r.stdout : null;
}

/** The proof's plan in Build Studio: the one already made for this proof (its title carries the proof's id), or a new one, sent. */
async function make(io, run) {
  const plan = run.plan;
  const found = await io.run(`${BS}.plans`, { q: run.id });
  const list = Array.isArray(found.plans) ? found.plans : Array.isArray(found.items) ? found.items : [];
  let it = list.find((p) => isObj(p) && String(p.title ?? '').includes(run.id));
  if (!it) {
    const made = await io.must(`${BS}.plan.add`, { title: plan.title, notes: plan.notes, type: plan.type, steps: plan.steps, by: 'proof' });
    it = made.plan ?? made.item;
    if (!isObj(it) || !it.id) throw new Error('Build Studio made the plan and did not say its id');
  }
  if (NOT_TAKEN.includes(String(it.status)) && it.status !== 'queued') await io.must(`${BS}.queue`, { id: it.id, by: 'proof' });
  return { id: String(it.id), title: String(it.title ?? plan.title) };
}

/** What each check is now, read from the build: `{ id, state, note }` in the order of the checks, and how the build stands. */
export function read(plan, run, lineOnMain) {
  const status = String(plan.status ?? '');
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  const pr = Number(plan.build?.pr?.number) || 0;
  const taken = !NOT_TAKEN.includes(status);
  const built = taken && steps.length > 0 && steps.every((s) => s.status === 'done' || s.status === 'skipped');
  const ci = PAST_CI.includes(status);
  const landed = status === 'landed';
  const doing = String(plan.build?.pipeline?.note ?? plan.build?.note ?? plan.note ?? '').slice(0, 200);
  const checks = [
    { id: 'made', state: 'done', note: `plan ${plan.id}` },
    { id: 'taken', state: taken ? 'done' : 'running', note: taken ? `split into ${plural(steps.length, 'step')}` : 'waiting its turn in the queue' },
    { id: 'built', state: built ? 'done' : taken ? 'running' : 'todo', note: built ? `${plural(steps.length, 'step')} done` : taken ? String(steps.find((s) => s.status === 'running')?.result ?? doing) : '' },
    { id: 'pr', state: pr ? 'done' : built ? 'running' : 'todo', note: pr ? `pull request #${pr}` : '' },
    { id: 'ci', state: ci ? 'done' : pr ? 'running' : 'todo', note: ci ? 'the checks are green' : pr ? (status === 'fix-pr' ? 'a check went red; the pipeline is fixing it' : doing) : '' },
    { id: 'landed', state: landed ? 'done' : ci ? 'running' : 'todo', note: landed ? 'merged into main' : ci ? 'waiting for your approval in the sandbox' : '' },
    { id: 'main', state: landed && lineOnMain ? 'done' : landed ? 'running' : 'todo', note: landed && lineOnMain ? `the line is in ${run.plan.file} on main` : landed ? 'merged; the line is not on main yet' : '' },
  ];
  return { status, pr, checks, failed: status === 'failed' ? (doing || 'the pipeline gave up on it') : '' };
}

/**
 * One look. Nothing asked: nothing. Asked: the plan is made and sent. Building: the build is read, every check that
 * changed is said, and the proof ends when its line is on main (passed) or the build failed, went away or took too long.
 */
export async function tick(io) {
  const st = await io.run(`${PLUGIN}.proof.status`);
  const run = st.ok === false ? null : st.run;
  if (!run || !['asked', 'building'].includes(run.state)) return 0;
  const say = async (args) => {
    const r = await io.run(`${PLUGIN}.proof.step`, { id: run.id, ...args });
    if (r.ok === false) io.log(`${run.id}: the console did not take a check (${String(r.message ?? r.code)})`);
    return r;
  };
  const end = async (state, note, more = {}) => { io.log(`${run.id}: ${state.toUpperCase()}: ${note}`); await say({ state, note, ...more }); return state === 'passed' ? 0 : 1; };
  try {
    if (run.state === 'asked') {
      const bs = await io.must(`${BS}.pipeline.status`);
      const sw = await io.must(`${PLUGIN}.switch`);
      if (bs.driver?.on !== true || sw.on !== true) return end('failed', 'Nothing was made: this pipeline does not run the builds (the driver or the pipeline is off here). Switch to the new pipeline first.');
      const made = await make(io, run);
      io.log(`${run.id}: the plan is made and sent (${made.id})`);
      await say({ state: 'building', build: { id: made.id, title: made.title, status: 'queued' }, check: { id: 'made', state: 'done', note: `plan ${made.id}, sent to the queue` } });
      return 0;
    }
    const id = run.build?.id;
    if (!id) return end('failed', 'The proof lost its build: the console keeps no plan for it. Run the proof build again.');
    const got = await io.run(`${BS}.plan`, { id });
    if (got.ok === false || !isObj(got.plan)) return end('failed', `The build is gone from Build Studio (${String(got.message ?? 'archived or removed')}). Run the proof build again.`, { check: { id: 'taken', state: 'failed', note: 'the build is gone' } });
    const plan = got.plan;
    let line = false;
    if (plan.status === 'landed') { const text = onMain(io, run.plan.file); line = text !== null && text.split('\n').some((l) => l.trim() === run.plan.line); }
    const now = read(plan, run, line);
    const build = { id, title: String(plan.title ?? run.build.title), status: now.status, ...(now.pr ? { pr: now.pr } : {}) };
    const was = new Map((run.checks ?? []).map((c) => [c.id, c]));
    for (const c of now.checks) {
      const old = was.get(c.id);
      if (c.state === 'todo' || (old && old.state === c.state && old.note === String(c.note).replace(/\s+/g, ' ').trim().slice(0, 600))) continue;
      await say({ check: c, build });
      io.log(`${run.id} ${c.id}: ${c.state}${c.note ? ` (${c.note})` : ''}`);
    }
    if (now.failed) {
      const at = now.checks.find((c) => c.state === 'running');
      return end('failed', `The build failed: ${now.failed}. It is in Build Studio as "${build.title}".`, { build, ...(at ? { check: { ...at, state: 'failed', note: now.failed } } : {}) });
    }
    if (now.checks.every((c) => c.state === 'done')) return end('passed', `a plan went from the queue to main on this pipeline in ${took(Date.now() - Date.parse(run.askedAt))}${now.pr ? ` (pull request #${now.pr})` : ''}`, { build });
    const set = Number((await io.run(`${PLUGIN}.switch`)).settings?.proofWaitHours);
    const most = Number(io.env.AXF_PROVE_WAIT_HOURS) || (set >= 1 ? set : WAIT_HOURS);
    if (Date.now() - Date.parse(run.askedAt) > most * 3600_000) {
      const at = now.checks.find((c) => c.state !== 'done');
      return end('failed', `Not landed after ${plural(most, 'hour')}: it stopped at "${at?.id}" (${at?.note || now.status}). The build is left as it is, in Build Studio as "${build.title}".`, { build });
    }
    if (build.status !== run.build?.status || (build.pr ?? 0) !== (run.build?.pr ?? 0)) await say({ build });
    return 0;
  } catch (e) {
    // a look that could not read something says so in the log and looks again in a minute: only the build ends a proof
    io.log(`${run.id}: this look could not finish (${errText(e)}); the next one tries again`);
    return 1;
  }
}

export async function status(io) {
  const st = await io.run(`${PLUGIN}.proof.status`);
  if (st.ok === false) { io.log(`the new console (${io.t.name}) knows no proof build: ${String(st.message ?? st.code)}. A console from before this build has none: deploy this build first.`); return 1; }
  io.log(String(st.said));
  for (const c of st.run?.checks ?? []) io.log(`  ${String(c.word).padEnd(7)} ${c.label}${c.note ? ` (${c.note})` : ''}`);
  return st.done ? 0 : 3;
}

export async function main(argv, env = process.env, log = console.log) {
  const [verb = '', ...rest] = argv;
  if (!['tick', 'status', 'sandbox'].includes(verb)) {
    log('devconsole-prove.mjs tick | status [--to live|sandbox]   |   sandbox [--claude real] [--out <report.md>] [--shots <dir>] [--keep]');
    return verb ? 2 : 0;
  }
  if (verb === 'sandbox') return (await import('./devconsole-prove.drill.mjs')).sandbox(rest, env, log);
  const t = targetOf(rest.includes('--to') ? rest : ['--to', 'live']);
  const say = (line) => log(verb === 'tick' ? `${new Date().toISOString()} ${line}` : line);
  const io = door(t, env, say);
  if (verb === 'status') return status(io);
  // a console that does not answer, or one from before this build: nothing to do, quietly
  const peek = await io.run(`${PLUGIN}.proof.status`).catch(() => null);
  if (!peek?.run || !['asked', 'building'].includes(peek.run.state)) return 0;
  return tick(io);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`${new Date().toISOString()} failed: ${errText(e)}`); process.exitCode = 1; });
}
