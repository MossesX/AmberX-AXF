/**
 * The proof build (pipeline-proof@1): one tiny real build that goes from a plan to main on this pipeline, so the move
 * of the builds to the new console can be called done.
 *
 * Until a proof build has passed here, the port is not called done: the Pipeline page, "is the port proven" and "how
 * is the switch" all say so.
 *
 * Like the switch it has two halves, because the console's container can start no process and reach nothing outside:
 *
 *   here (this file)                          the ask, the one row that says how far it is, the plan it is made of,
 *                                             and the words for it
 *   on the VPS (deploy/devconsole-prove.mjs)  looks every minute; makes the plan through Build Studio's own commands,
 *                                             sends it, and follows it: taken and split by this pipeline, its step
 *                                             built in a Claude run, the pull request, the checks, his approval in
 *                                             the sandbox, the landing, and its line on main. It says each one here
 *                                             (`proof.step`), and the result goes to the phone
 *
 * It starts by itself when a switch to this pipeline is done (a switch that Brett pressed), and by "run the proof
 * build" (asked twice) at any time this pipeline runs the builds. One row of the plugin's own table holds the run
 * (`proof/now`), the last few before it, and the proof that passed (`proven`); nothing is kept anywhere else.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';
import { ARM_MS, PLUGIN, ago, type Rec, type Studio, type Switch } from './shared';

export const PROOF_SCHEMA = 'pipeline-proof@1';
export const TABLE = 'proof';
export const ROW = 'now';
/** asked: nobody on the VPS has seen it yet. building: its plan is made and sent, and it is being followed. */
export const RUN_STATES = Object.freeze(['asked', 'building', 'passed', 'failed', 'cancelled'] as const);
export type RunState = (typeof RUN_STATES)[number];
export const OPEN_STATES: readonly string[] = Object.freeze(['asked', 'building']);
export const CHECK_STATES = Object.freeze(['running', 'done', 'failed'] as const);
/** The VPS looks every minute. An ask nobody took in this long is said to be waiting for nobody. */
export const PICKUP_MS = 5 * 60 * 1000;
/** The file the proof build adds its one line to, and the folder a step may touch. */
export const PROOF_FILE = '_claude/builds/proof/devconsole-pipeline.md';
const PAST_MAX = 10;

/** What is checked, in order, in plain words. The VPS reports each by id. */
export const CHECKS: ReadonlyArray<{ id: string; label: string }> = Object.freeze([
  { id: 'made', label: 'A small plan is made and sent to the queue' },
  { id: 'taken', label: 'This pipeline takes it and splits it' },
  { id: 'built', label: 'Its step is built in a Claude run' },
  { id: 'pr', label: 'A pull request is opened' },
  { id: 'ci', label: 'The checks pass' },
  { id: 'landed', label: 'It lands on main, after your approval in the sandbox' },
  { id: 'main', label: 'Its line is on main' },
]);

export const STATE_WORDS: Record<string, string> = Object.freeze({ asked: 'Asked', building: 'Building', passed: 'Passed', failed: 'Failed', cancelled: 'Cancelled' });
export const CHECK_WORDS: Record<string, string> = Object.freeze({ todo: 'To do', running: 'Now', done: 'Done', failed: 'Failed' });

export interface RunCheck { id: string; label: string; state: string; note: string; at: string }
export interface RunBuild { id: string; title: string; status: string; pr: number }
export interface Run { $axf: string; id: string; state: RunState; askedAt: string; by: string; why: string; at: string; note: string; rehearsal: boolean; build: RunBuild | null; checks: RunCheck[] }
export interface Proven { id: string; at: string; build: string; title: string; pr: number }
export interface Held { run: Run | null; past: Run[]; proven: Proven | null }
export interface Sides { studio: Studio; sw: Switch; sandbox: boolean }

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const now = () => new Date().toISOString();
const cut = (v: unknown, n: number): string => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function buildOf(v: unknown): RunBuild | null {
  if (!isObj(v) || !str(v.id, 80)) return null;
  return { id: str(v.id, 80), title: str(v.title, 300), status: str(v.status, 30), pr: Number.isInteger(v.pr) && v.pr > 0 ? v.pr : 0 };
}

function runOf(v: unknown): Run | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id) return null;
  return {
    $axf: PROOF_SCHEMA, id: str(v.id, 60), state: (RUN_STATES as readonly string[]).includes(String(v.state)) ? v.state : 'asked', askedAt: str(v.askedAt, 40), by: str(v.by, 120), why: str(v.why),
    at: str(v.at, 40), note: str(v.note, 600), rehearsal: v.rehearsal === true, build: buildOf(v.build),
    checks: (Array.isArray(v.checks) ? v.checks : []).filter(isObj).slice(0, CHECKS.length).map((c) => ({ id: str(c.id, 30), label: str(c.label, 160), state: str(c.state, 20), note: str(c.note, 600), at: str(c.at, 40) })),
  };
}

function provenOf(v: unknown): Proven | null {
  if (!isObj(v) || !str(v.id, 60) || !str(v.at, 40)) return null;
  return { id: str(v.id, 60), at: str(v.at, 40), build: str(v.build, 80), title: str(v.title, 300), pr: Number.isInteger(v.pr) && v.pr > 0 ? v.pr : 0 };
}

export async function heldOf(ctx: PluginContext): Promise<Held> {
  const row = await ctx.table(TABLE).get(ROW);
  const r: Rec = isObj(row) ? row : {};
  return { run: runOf(r.run), past: (Array.isArray(r.past) ? r.past : []).map(runOf).filter((x): x is Run => !!x).slice(0, PAST_MAX), proven: provenOf(r.proven) };
}

async function keep(ctx: PluginContext, held: Held): Promise<void> {
  await ctx.table(TABLE).put(ROW, { $axf: PROOF_SCHEMA, run: held.run, past: held.past.slice(0, PAST_MAX), proven: held.proven });
}

/** The line a proof build adds to the proof file. The VPS looks for exactly it on main. */
export const lineOf = (run: Pick<Run, 'id' | 'askedAt'>): string => `- proof ${run.id}: built and landed by the new console's pipeline, asked ${run.askedAt.slice(0, 16).replace('T', ' ')} UTC.`;

/** The plan a proof build is made of: as small as a real build gets (one step, one line in one file). */
export function planOf(run: Pick<Run, 'id' | 'askedAt'>): Rec {
  const line = lineOf(run);
  return {
    title: `Proof build ${run.id}: one line in the proof log`,
    notes: 'Made by the proof of the new console\'s pipeline (pipeline-proof@1). It proves that a plan goes from the queue to main on this pipeline. It changes one file and nothing else.',
    type: 'fix',
    file: PROOF_FILE,
    line,
    steps: [{
      title: 'Add one line to the proof log',
      text: `Append exactly this line to the end of \`${PROOF_FILE}\` (create the file with the heading \`# Proof builds of the new console's pipeline\` and an empty line first if it is not there): \`${line}\` Change nothing else: no other file, no other line.`,
      files: [PROOF_FILE],
    }],
  };
}

/** Every check with how far it is: the ones the VPS reported, the rest still to do. */
export function checksOf(run: Run): RunCheck[] {
  const told = new Map(run.checks.map((c) => [c.id, c]));
  return CHECKS.map((c) => told.get(c.id) ?? { ...c, state: 'todo', note: '', at: '' });
}

/** Whether the port is proven, in a sentence. */
export function provenSaid(held: Held, at = Date.now()): string {
  return held.proven
    ? `The port is proven: proof build ${held.proven.id} landed on main ${ago(at - Date.parse(held.proven.at))}${held.proven.pr ? ` (pull request #${held.proven.pr})` : ''}.`
    : 'The port is not done yet: no proof build has gone from a plan to main on this pipeline.';
}

/** The run in a sentence. */
export function saidOf(held: Held, who: { driverOn: boolean; pipelineOn: boolean }, at = Date.now()): string {
  const run = held.run;
  const proven = provenSaid(held, at);
  if (!run) return `${proven}${held.proven ? '' : who.driverOn && who.pipelineOn ? ' Say "run the proof build" to make one.' : ' It runs by itself once the builds are switched to this pipeline.'}`;
  const age = at - Date.parse(run.askedAt);
  switch (run.state) {
    case 'asked':
      return age > PICKUP_MS
        ? `The proof build was asked ${ago(age)} and nobody on the VPS has taken it. Its timer (/etc/cron.d/devconsole-switch) is installed with the live console only; say "cancel the proof build" to take the ask back.`
        : 'The proof build is asked. The VPS makes its plan and sends it within a minute.';
    case 'building': {
      const cur = checksOf(run).find((c) => c.state === 'running') ?? checksOf(run).find((c) => c.state === 'todo');
      return `The proof build is on its way${run.build?.title ? ` ("${cut(run.build.title, 80)}")` : ''}: ${cur ? cur.label.toLowerCase() : 'working'}${run.note ? ` (${run.note})` : ''}. ${held.proven ? proven : 'The port is not done until it has landed.'}`;
    }
    case 'passed': return `The proof build passed ${ago(at - Date.parse(run.at))}${run.rehearsal ? ' (a rehearsal: it proves nothing about the live pipeline)' : ''}: ${run.note || 'a plan went from the queue to main on this pipeline'}. ${proven}`;
    case 'failed': return `The proof build failed ${ago(at - Date.parse(run.at))}: ${run.note} ${proven}${held.proven ? '' : ' Say "run the proof build" to try again once the cause is fixed.'}`;
    default: return `The proof build was cancelled before it was made. ${proven}`;
  }
}

const armed = new Map<string, number>();
function sure(key: string, args: Rec): boolean {
  if (args.confirm === true || (armed.get(key) ?? 0) > Date.now()) { armed.delete(key); return true; }
  armed.set(key, Date.now() + ARM_MS);
  return false;
}

const ASK = `Run the proof build? The VPS makes one tiny real plan (one line in ${PROOF_FILE}), sends it to the queue, and follows it through this pipeline: split, built in a Claude run, a pull request, the checks, your approval in the sandbox, and main. It costs one small Claude run and waits its turn in the queue. Say it again within ${ARM_MS / 1000} seconds to run it.`;

function fresh(args: Rec): Run {
  const at = now();
  return { $axf: PROOF_SCHEMA, id: `pf-${Date.now().toString(36)}`, state: 'asked', askedAt: at, by: str(args.by, 120) || 'console', why: str(args.why), at, note: '', rehearsal: args.rehearsal === true, build: null, checks: [] };
}

/** Ask for a proof build. Nothing is built here: the ask is kept, and the VPS carries it out. */
export async function ask(ctx: PluginContext, args: Rec, sides: Sides): Promise<Rec> {
  const held = await heldOf(ctx);
  const who = { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on };
  if (held.run && OPEN_STATES.includes(held.run.state)) return { asked: false, confirm: false, run: view(held.run), said: `A proof build is already under way. ${saidOf(held, who)}` };
  if (!sides.studio.there) throw fail('not_available', 'Build Studio is not installed here, so there is nothing to build a proof with. Install the Dev Console app first.');
  if (!sides.studio.driverOn || !sides.sw.on) throw fail('invalid', 'The proof build runs on this pipeline, and this pipeline does not run the builds yet. Say "switch to the new pipeline" first; the proof build then starts by itself.');
  // the sandbox is a test copy: a proof there would send a real build to the real queue's stand-in and prove nothing
  if (sides.sandbox && args.rehearsal !== true) throw fail('invalid', 'This is the sandbox, a test copy: a proof build here proves nothing about the live pipeline. It runs on the live console (devconsole.amberxai.com) once the builds are switched there.');
  if (!sure('proof', args)) return { asked: false, confirm: true, run: null, said: ASK };
  const run = fresh(args);
  await keep(ctx, { run, past: held.run ? [held.run, ...held.past] : held.past, proven: held.proven });
  ctx.emit('proof', { id: run.id, state: 'asked', by: run.by });
  return { asked: true, confirm: false, run: view(run), said: 'Asked. The VPS makes the plan within a minute and says each check on the Pipeline page. Say "how is the proof build" to hear how far it is.' };
}

/** The proof a finished switch starts by itself (Brett pressed the switch; nobody has to ask for its proof). */
export async function askAfterSwitch(ctx: PluginContext, by: string): Promise<Run | null> {
  const held = await heldOf(ctx);
  if (held.run && OPEN_STATES.includes(held.run.state)) return null;
  const run = fresh({ by, why: 'the switch to this pipeline is done' });
  await keep(ctx, { run, past: held.run ? [held.run, ...held.past] : held.past, proven: held.proven });
  ctx.emit('proof', { id: run.id, state: 'asked', by: run.by });
  return run;
}

/** Take the ask back. Only before the VPS made its plan; after that the build is given up on like any other. */
export async function cancel(ctx: PluginContext, args: Rec): Promise<Rec> {
  const held = await heldOf(ctx);
  const run = held.run;
  if (!run || !OPEN_STATES.includes(run.state)) return { cancelled: false, run: run ? view(run) : null, said: 'No proof build is waiting, so there is nothing to cancel.' };
  if (run.state === 'building') throw fail('invalid', `The proof build is in the pipeline${run.build?.title ? ` ("${cut(run.build.title, 80)}")` : ''} and cannot be cancelled here: say "give up on" and its name, and the proof is said to have failed.`);
  const done: Run = { ...run, state: 'cancelled', at: now(), note: `cancelled by ${str(args.by, 120) || 'console'}` };
  await keep(ctx, { run: done, past: held.past, proven: held.proven });
  ctx.emit('proof', { id: run.id, state: 'cancelled' });
  return { cancelled: true, run: view(done), said: 'The proof build is cancelled. Nothing was made.' };
}

/**
 * What the VPS says of the proof it carries out: `{ id, state?, note?, build?: { id, title, status, pr }, check?: { id,
 * state, note? } }`. Refused for a run that is not the one kept here or is over: the VPS then stops.
 */
export async function step(ctx: PluginContext, args: Rec): Promise<{ run: Run; ended: boolean; held: Held }> {
  const held = await heldOf(ctx);
  const run = held.run;
  const id = str(args.id, 60);
  if (!run || run.id !== id) throw fail('invalid', `no proof build "${id}" is kept here${run ? ` (the one here is ${run.id}, ${run.state})` : ''}`);
  if (!OPEN_STATES.includes(run.state)) throw fail('invalid', `the proof build ${run.id} is over (${run.state}): nothing more is taken for it`);
  const at = now();
  const next: Run = { ...run, at, checks: [...run.checks] };
  if (isObj(args.check) && CHECKS.some((c) => c.id === str(args.check.id, 30))) {
    const cid = str(args.check.id, 30);
    const row: RunCheck = { id: cid, label: CHECKS.find((c) => c.id === cid)!.label, state: (CHECK_STATES as readonly string[]).includes(String(args.check.state)) ? String(args.check.state) : 'running', note: str(args.check.note, 600), at };
    const i = next.checks.findIndex((c) => c.id === cid);
    if (i >= 0) next.checks[i] = row; else next.checks.push(row);
  }
  const build = buildOf(args.build);
  if (build) next.build = build;
  const state = str(args.state, 20);
  if (state === 'building' || state === 'passed' || state === 'failed') next.state = state;
  if (args.note !== undefined) next.note = str(args.note, 600);
  const ended = next.state === 'passed' || next.state === 'failed';
  // a rehearsal proves nothing about the live pipeline: it never makes the port proven
  const proven = next.state === 'passed' && !next.rehearsal ? { id: next.id, at, build: next.build?.id ?? '', title: next.build?.title ?? '', pr: next.build?.pr ?? 0 } : held.proven;
  const kept: Held = { run: next, past: held.past, proven };
  await keep(ctx, kept);
  if (ended || next.state !== run.state) ctx.emit('proof', { id: next.id, state: next.state });
  return { run: next, ended, held: kept };
}

/** The run as it is shown and told: every check with its state, and the plan the VPS makes for it. */
export function view(run: Run): Rec {
  return { ...run, label: STATE_WORDS[run.state] ?? run.state, checks: checksOf(run).map((c) => ({ ...c, word: CHECK_WORDS[c.state] ?? c.state })), plan: planOf(run) };
}

/* ------------------------------------------------------------------ on the page */

const TONE: Record<string, string> = { asked: 'accent', building: 'accent', passed: 'success', failed: 'danger', cancelled: 'muted' };
const CHECK_TONE: Record<string, string> = { todo: 'muted', running: 'accent', done: 'success', failed: 'danger' };

/** The page's section for the proof: whether the port is proven, the one button, and the checks of the run. */
export function sectionOf(held: Held, sides: Sides, narrow: boolean, at = Date.now()): Rec {
  const who = { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on };
  const run = held.run;
  const open = !!run && OPEN_STATES.includes(run.state);
  const off = !sides.studio.there ? { disabled: 'Build Studio is not installed here' }
    : sides.sandbox ? { disabled: 'This is the sandbox: the proof build runs on the live console' }
      : !who.driverOn || !who.pipelineOn ? { disabled: 'This pipeline does not run the builds yet: switch to it first' } : {};
  const actions: Rec[] = [];
  if (open && run!.state === 'asked') actions.push({ id: 'proof-cancel', label: 'Cancel the proof build', command: `${PLUGIN}.proof.cancel`, say: true, hint: 'Takes the ask back; nothing was made yet' });
  else if (!open) actions.push({ id: 'proof-run', label: held.proven || run?.state === 'failed' ? 'Run the proof build again' : 'Run the proof build', command: `${PLUGIN}.proof`, say: true, ...(held.proven ? {} : { tone: 'primary' }),
    confirm: `Run the proof build? One tiny real plan goes from the queue to main on this pipeline; it costs one small Claude run. Press again within ${ARM_MS / 1000} seconds.`, hint: 'One line in the proof log, built, checked, approved by you in the sandbox and landed', ...off });
  const blocks: Rec[] = [
    { kind: 'facts', id: 'proof-facts', items: [
      { label: 'The port', value: held.proven ? `Proven ${ago(at - Date.parse(held.proven.at))}${held.proven.pr ? `, pull request #${held.proven.pr}` : ''}` : 'Not done until a proof build has landed', chip: { label: held.proven ? 'Proven' : 'Not proven yet', tone: held.proven ? 'success' : 'warning' } },
      ...(run ? [{ label: 'Last proof build', value: `${run.build?.title ? cut(run.build.title, narrow ? 60 : 120) : 'Not made yet'}, asked ${ago(at - Date.parse(run.askedAt))} by ${run.by || 'someone'}${run.rehearsal ? ' (a rehearsal)' : ''}`, chip: { label: STATE_WORDS[run.state] ?? run.state, tone: TONE[run.state] ?? '', ...(open ? { anim: run.state === 'building' ? 'building' : 'waiting' } : {}) } }] : []),
    ] },
  ];
  if (run && run.state === 'failed') blocks.push({ kind: 'note', id: 'proof-failed', tone: 'danger', title: 'The proof build failed', text: `${cut(run.note, 600)} Fix the cause, then run the proof build again.` });
  if (run && run.state !== 'cancelled') {
    blocks.push({
      kind: 'grid', id: 'proof-checks', label: 'The checks of the proof build',
      columns: [{ id: 'check', label: 'Check', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }],
      rows: checksOf(run).map((c) => ({ id: `proof-check-${c.id}`, ...(c.state === 'running' ? { anim: 'building' } : {}), cells: [{ text: c.label, ...(c.note ? { sub: cut(c.note, narrow ? 300 : 500) } : {}) }, { chip: { label: CHECK_WORDS[c.state] ?? c.state, tone: CHECK_TONE[c.state] ?? '' } }] })),
      empty: { kind: 'state', state: 'empty', title: 'No checks yet', text: 'The VPS takes the ask within a minute.' },
    });
  } else if (!run) {
    blocks.push({ kind: 'text', id: 'proof-how', text: 'A proof build is one tiny real plan: one line added to the proof log. It is made and sent like any plan, taken and split by this pipeline, built in a Claude run, checked, shown to you in the sandbox and landed on main. It starts by itself when the builds are switched to this pipeline, and its result is sent to your phone.' });
  }
  const line = run?.state === 'failed' ? `The proof build failed ${ago(at - Date.parse(run.at))}. ${provenSaid(held, at)}` : saidOf(held, who, at);
  return { kind: 'section', id: 'proof', title: 'The proof', text: cut(line, 400), ...(actions.length ? { actions } : {}), blocks };
}
