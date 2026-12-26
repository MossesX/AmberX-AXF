/**
 * The switch (pipeline-switchover@1): one action that moves the builds from the old pipeline to this one, and one that
 * moves them back.
 *
 * The console's container can start no process and reach nothing outside, so the switch has two halves:
 *
 *   here (this file)                       the ask (by a tap or by voice, asked twice), the one row that says how far
 *                                          it is, and the words for it. Nothing here switches anything
 *   on the VPS (deploy/devconsole-switch.mjs)   looks every minute; when a switch was asked it carries it out, step by
 *                                          step, and says each step here (`switchover.step`)
 *
 * What the VPS does for "switch over" (`want: new`), in order:
 *
 *   wait      for a build that is landing to finish (nothing is changed while it waits; it can be cancelled)
 *   old-off   turns the old pipeline off
 *   copy      backs both stores up, then takes a last fresh copy of the old Build Studio
 *   check     compares the copy with the old store, row by row
 *   driver    hands the driver to this Build Studio
 *   new-on    turns this pipeline on
 *
 * If any part fails it puts the old pipeline back in charge by itself and says why. "Switch back" (`want: old`) is
 * the same road the other way: it waits, turns this pipeline off, carries every plan and build made or moved here to
 * the old Build Studio, checks they are there, hands the driver back and turns the old pipeline on; if a part fails,
 * this pipeline stays in charge.
 *
 * Nothing switches on its own: a run starts only when a person asks, twice. One row of the plugin's own table holds
 * the run (`switchover/now`) and the last few before it; nothing is kept anywhere else.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';
import { ARM_MS, PLUGIN, ago, type Rec, type Studio, type Switch } from './shared';

export const SWITCHOVER_SCHEMA = 'pipeline-switchover@1';
export const TABLE = 'switchover';
export const ROW = 'now';
export const WANTS = Object.freeze(['new', 'old'] as const);
export type Want = (typeof WANTS)[number];
/** asked: nobody on the VPS has seen it yet. waiting: seen, a build is landing. running: being carried out. */
export const RUN_STATES = Object.freeze(['asked', 'waiting', 'running', 'done', 'failed', 'cancelled'] as const);
export type RunState = (typeof RUN_STATES)[number];
export const OPEN_STATES: readonly string[] = Object.freeze(['asked', 'waiting', 'running']);
export const STEP_STATES = Object.freeze(['running', 'done', 'failed', 'undone', 'skipped'] as const);
/** How a run that failed was left: the one that was in charge is in charge again, or it needs a person. */
export const RESULTS = Object.freeze(['switched', 'put-back', 'needs-hands'] as const);
/** The VPS looks every minute. An ask nobody took in this long is said to be waiting for nobody. */
export const PICKUP_MS = 5 * 60 * 1000;
const PAST_MAX = 10;
const STEPS_MAX = 20;

/** The steps of each road, in order, in plain words. The VPS reports them by id. */
export const STEPS: Record<Want, ReadonlyArray<{ id: string; label: string }>> = Object.freeze({
  new: Object.freeze([
    { id: 'wait', label: 'Wait for a landing build to finish' },
    { id: 'old-off', label: 'Turn the old pipeline off' },
    { id: 'copy', label: 'Back up, then take a last fresh copy' },
    { id: 'check', label: 'Check the copy, row by row' },
    { id: 'driver', label: 'Hand the driver to this console' },
    { id: 'new-on', label: 'Turn this pipeline on' },
  ]),
  old: Object.freeze([
    { id: 'wait', label: 'Wait for a landing build to finish' },
    { id: 'new-off', label: 'Turn this pipeline off' },
    { id: 'carry', label: 'Back up, then carry what was made here to the old Build Studio' },
    { id: 'check', label: 'Check it is all there' },
    { id: 'driver', label: 'Hand the driver back' },
    { id: 'old-on', label: 'Turn the old pipeline on' },
  ]),
});

export const STATE_WORDS: Record<string, string> = Object.freeze({ asked: 'Asked', waiting: 'Waiting', running: 'Switching', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' });
export const STEP_WORDS: Record<string, string> = Object.freeze({ todo: 'To do', running: 'Now', done: 'Done', failed: 'Failed', undone: 'Put back', skipped: 'Not needed' });
const SIDE: Record<Want, string> = { new: 'this pipeline', old: 'the old pipeline' };
const OTHER: Record<Want, Want> = { new: 'old', old: 'new' };

export interface RunStep { id: string; label: string; state: string; note: string; at: string }
export interface Run { $axf: string; id: string; want: Want; state: RunState; askedAt: string; by: string; why: string; at: string; note: string; result: string; rehearsal: boolean; steps: RunStep[] }

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const now = () => new Date().toISOString();

function runOf(v: unknown): Run | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id) return null;
  const want: Want = v.want === 'old' ? 'old' : 'new';
  return {
    $axf: SWITCHOVER_SCHEMA, id: str(v.id, 60), want, state: (RUN_STATES as readonly string[]).includes(String(v.state)) ? v.state : 'asked', askedAt: str(v.askedAt, 40), by: str(v.by, 120), why: str(v.why),
    at: str(v.at, 40), note: str(v.note, 600), result: (RESULTS as readonly string[]).includes(String(v.result)) ? String(v.result) : '', rehearsal: v.rehearsal === true,
    steps: (Array.isArray(v.steps) ? v.steps : []).filter(isObj).slice(0, STEPS_MAX).map((s) => ({ id: str(s.id, 30), label: str(s.label, 120), state: str(s.state, 20), note: str(s.note, 600), at: str(s.at, 40) })),
  };
}

export interface Held { run: Run | null; past: Run[] }

export async function heldOf(ctx: PluginContext): Promise<Held> {
  const row = await ctx.table(TABLE).get(ROW);
  const r: Rec = isObj(row) ? row : {};
  return { run: runOf(r.run), past: (Array.isArray(r.past) ? r.past : []).map(runOf).filter((x): x is Run => !!x).slice(0, PAST_MAX) };
}

async function keep(ctx: PluginContext, held: Held): Promise<void> {
  await ctx.table(TABLE).put(ROW, { $axf: SWITCHOVER_SCHEMA, run: held.run, past: held.past.slice(0, PAST_MAX) });
}

/** Every step of the run's road with how far it is: the ones the VPS reported, the rest still to do. */
export function stepsOf(run: Run): RunStep[] {
  const told = new Map(run.steps.map((s) => [s.id, s]));
  const road = STEPS[run.want].map((s) => told.get(s.id) ?? { ...s, state: 'todo', note: '', at: '' });
  // what the VPS did beyond the road (putting the other one back in charge) follows it
  return [...road, ...run.steps.filter((s) => !STEPS[run.want].some((x) => x.id === s.id))];
}

/** The run in a sentence. */
export function saidOf(run: Run | null, who: { driverOn: boolean; pipelineOn: boolean }, at = Date.now()): string {
  const inCharge = who.driverOn ? (who.pipelineOn ? 'This pipeline runs the builds.' : 'This Build Studio drives the builds, and its pipeline is off.') : 'The old pipeline runs the builds.';
  if (!run) return `${inCharge} No switch was asked.`;
  const to = run.want === 'new' ? 'to this pipeline' : 'back to the old pipeline';
  const age = at - Date.parse(run.askedAt);
  switch (run.state) {
    case 'asked':
      return age > PICKUP_MS
        ? `The switch ${to} was asked ${ago(age)} and nobody on the VPS has taken it. Its timer (/etc/cron.d/devconsole-switch) is installed with the live console only; say "cancel the switch" to take the ask back.`
        : `The switch ${to} is asked. The VPS takes it within a minute; nothing has changed yet.`;
    case 'waiting': return `The switch ${to} is waiting: ${run.note || 'a build is landing'}. Nothing has changed yet; say "cancel the switch" to take it back.`;
    case 'running': { const cur = run.steps.find((s) => s.state === 'running'); return `Switching ${to}: ${cur ? cur.label.toLowerCase() : 'working'}${cur?.note ? ` (${cur.note})` : ''}.`; }
    case 'done': return `Switched ${to} ${ago(at - Date.parse(run.at))}. ${inCharge}${run.note ? ` ${run.note}` : ''}`;
    case 'failed':
      return run.result === 'needs-hands'
        ? `The switch ${to} failed and could not be put back by itself: ${run.note}`
        : `The switch ${to} failed ${ago(at - Date.parse(run.at))}, and ${SIDE[OTHER[run.want]]} was put back in charge: ${run.note}`;
    default: return `The switch ${to} was cancelled before anything changed. ${inCharge}`;
  }
}

const armed = new Map<string, number>();
function sure(key: string, args: Rec): boolean {
  if (args.confirm === true || (armed.get(key) ?? 0) > Date.now()) { armed.delete(key); return true; }
  armed.set(key, Date.now() + ARM_MS);
  return false;
}

const ASK: Record<Want, string> = {
  new: `Switch the builds over to this console? The VPS waits for a landing build to finish, turns the old pipeline off, takes a last fresh copy, checks it, hands the driver over and turns this pipeline on. Builds in progress carry on from where they are. If any part fails, the old pipeline is put back in charge. Say it again within ${ARM_MS / 1000} seconds to switch.`,
  old: `Switch back to the old pipeline? The VPS waits for a landing build to finish, turns this pipeline off, carries every plan and build made or moved here to the old Build Studio, checks they are there, hands the driver back and turns the old pipeline on. If any part fails, this pipeline stays in charge. Say it again within ${ARM_MS / 1000} seconds to switch back.`,
};

export interface Sides { studio: Studio; sw: Switch; sandbox: boolean }

/** Ask for a switch. Nothing is switched here: the ask is kept, and the VPS carries it out. */
export async function ask(ctx: PluginContext, want: Want, args: Rec, sides: Sides): Promise<Rec> {
  const held = await heldOf(ctx);
  const who = { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on };
  if (held.run && OPEN_STATES.includes(held.run.state)) {
    return { asked: false, confirm: false, run: view(held.run), said: `A switch is already under way. ${saidOf(held.run, who)}` };
  }
  if (!sides.studio.there) throw fail('not_available', 'Build Studio is not installed here, so there are no builds to switch. Install the Dev Console app first.');
  if (want === 'new' && sides.studio.driverOn) {
    if (sides.sw.on) return { asked: false, confirm: false, run: held.run ? view(held.run) : null, said: 'This pipeline already runs the builds. Say "switch back to the old pipeline" to undo it.' };
    throw fail('invalid', 'This Build Studio already drives the builds, and only its pipeline is off: say "switch the pipeline on".');
  }
  if (want === 'old' && !sides.studio.driverOn) return { asked: false, confirm: false, run: held.run ? view(held.run) : null, said: 'The old pipeline already runs the builds. Say "switch to the new pipeline" to move them here.' };
  // the sandbox is a test copy: a press there must never reach the real pipelines (a rehearsal says that it is one)
  if (sides.sandbox && args.rehearsal !== true) throw fail('invalid', 'This is the sandbox, a test copy: nothing switches here. The switch is pressed on the live console (devconsole.amberxai.com), once this build has landed.');
  if (!sure(`switch:${want}`, args)) return { asked: false, confirm: true, run: null, said: ASK[want] };
  const at = now();
  const run: Run = { $axf: SWITCHOVER_SCHEMA, id: `sw-${Date.now().toString(36)}`, want, state: 'asked', askedAt: at, by: str(args.by, 120) || 'console', why: str(args.why), at, note: '', result: '', rehearsal: args.rehearsal === true, steps: [] };
  await keep(ctx, { run, past: held.run ? [held.run, ...held.past] : held.past });
  ctx.emit('switchover', { id: run.id, want, state: 'asked', by: run.by });
  return { asked: true, confirm: false, run: view(run), said: `Asked. The VPS takes it within a minute and says each step on the Pipeline page. Nothing has changed yet; say "cancel the switch" to take it back, or "how is the switch" to hear how far it is.` };
}

/** Take the ask back. Only before the VPS changed anything (asked, or waiting for a landing build). */
export async function cancel(ctx: PluginContext, args: Rec): Promise<Rec> {
  const held = await heldOf(ctx);
  const run = held.run;
  if (!run || !OPEN_STATES.includes(run.state)) return { cancelled: false, run: run ? view(run) : null, said: 'No switch is waiting, so there is nothing to cancel.' };
  if (run.state === 'running') throw fail('invalid', 'The switch is being carried out and cannot be cancelled half way: it finishes, or it puts the one that was in charge back by itself. To undo a finished switch, switch the other way.');
  const done: Run = { ...run, state: 'cancelled', at: now(), note: `cancelled by ${str(args.by, 120) || 'console'}` };
  await keep(ctx, { run: done, past: held.past });
  ctx.emit('switchover', { id: run.id, want: run.want, state: 'cancelled' });
  return { cancelled: true, run: view(done), said: 'The switch is cancelled. Nothing was changed.' };
}

/**
 * What the VPS says of the run it carries out: `{ id, state?, note?, result?, step?: { id, state, note? } }`. Refused
 * for a run that is not the one kept here or is over (cancelled meanwhile): the VPS then stops before changing anything.
 */
export async function step(ctx: PluginContext, args: Rec): Promise<{ run: Run; ended: boolean }> {
  const held = await heldOf(ctx);
  const run = held.run;
  const id = str(args.id, 60);
  if (!run || run.id !== id) throw fail('invalid', `no switch "${id}" is kept here${run ? ` (the one here is ${run.id}, ${run.state})` : ''}`);
  if (!OPEN_STATES.includes(run.state)) throw fail('invalid', `the switch ${run.id} is over (${run.state}): nothing more is taken for it`);
  const at = now();
  const next: Run = { ...run, at, steps: [...run.steps] };
  if (isObj(args.step) && str(args.step.id, 30)) {
    const sid = str(args.step.id, 30);
    const label = STEPS[run.want].find((s) => s.id === sid)?.label ?? (str(args.step.label, 120) || sid);
    const state = (STEP_STATES as readonly string[]).includes(String(args.step.state)) ? String(args.step.state) : 'running';
    const row: RunStep = { id: sid, label, state, note: str(args.step.note, 600), at };
    const i = next.steps.findIndex((s) => s.id === sid);
    if (i >= 0) next.steps[i] = row; else if (next.steps.length < STEPS_MAX) next.steps.push(row);
  }
  const state = str(args.state, 20);
  if ((RUN_STATES as readonly string[]).includes(state) && state !== 'asked' && state !== 'cancelled') next.state = state as RunState;
  if (args.note !== undefined) next.note = str(args.note, 600);
  if ((RESULTS as readonly string[]).includes(String(args.result))) next.result = String(args.result);
  await keep(ctx, { run: next, past: held.past });
  const ended = next.state === 'done' || next.state === 'failed';
  if (ended || next.state !== run.state) ctx.emit('switchover', { id: next.id, want: next.want, state: next.state, result: next.result });
  return { run: next, ended };
}

/** The run as it is shown and told: its road with every step's state. */
export function view(run: Run): Rec {
  return { ...run, label: STATE_WORDS[run.state] ?? run.state, steps: stepsOf(run).map((s) => ({ ...s, word: STEP_WORDS[s.state] ?? s.state })) };
}

/* ------------------------------------------------------------------ on the page */

const TONE: Record<string, string> = { asked: 'accent', waiting: 'warning', running: 'accent', done: 'success', failed: 'danger', cancelled: 'muted' };
const STEP_TONE: Record<string, string> = { todo: 'muted', running: 'accent', done: 'success', failed: 'danger', undone: 'warning', skipped: 'muted' };
const cut = (v: unknown, n: number): string => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The page's section for the switch: who is in charge, the one button, and the run's steps while there is one. */
export function sectionOf(held: Held, sides: Sides, narrow: boolean, at = Date.now()): Rec {
  const who = { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on };
  const run = held.run;
  const open = !!run && OPEN_STATES.includes(run.state);
  const there = sides.studio.there;
  const act = (id: string, label: string, command: string, more: Rec = {}): Rec => ({ id, label, command: `${PLUGIN}.${command}`, say: true, ...more });
  const off = !there ? { disabled: 'Build Studio is not installed here' } : sides.sandbox ? { disabled: 'This is the sandbox: the switch is pressed on the live console' } : {};
  const actions: Rec[] = [];
  if (open && run!.state !== 'running') actions.push(act('switch-cancel', 'Cancel the switch', 'switchover.cancel', { hint: 'Takes the ask back; nothing has changed yet' }));
  else if (!open && !who.driverOn) actions.push(act('switch-over', 'Switch to this pipeline', 'switchover', { tone: 'primary', confirm: `Switch the builds over to this console? If any part fails, the old pipeline is put back in charge. Press again within ${ARM_MS / 1000} seconds.`, hint: 'Waits for a landing build, turns the old pipeline off, takes and checks a last copy, hands the driver over and turns this pipeline on', ...off }));
  else if (!open && who.driverOn) actions.push(act('switch-back', 'Switch back to the old pipeline', 'switchback', { confirm: `Switch back to the old pipeline? Everything made here is carried to the old Build Studio first. Press again within ${ARM_MS / 1000} seconds.`, hint: 'The way back: nothing made here is lost', ...off }));
  const blocks: Rec[] = [
    { kind: 'facts', id: 'switch-facts', items: [
      { label: 'In charge of the builds', value: who.driverOn ? (who.pipelineOn ? 'This pipeline' : 'This Build Studio; its pipeline is off') : 'The old pipeline', chip: { label: who.driverOn && who.pipelineOn ? 'Here' : who.driverOn ? 'Here, pipeline off' : 'The old one', tone: who.driverOn && who.pipelineOn ? 'success' : 'warning' } },
      ...(run ? [{ label: 'Last switch', value: `${run.want === 'new' ? 'To this pipeline' : 'Back to the old pipeline'}, asked ${ago(at - Date.parse(run.askedAt))} by ${run.by || 'someone'}${run.rehearsal ? ' (a rehearsal)' : ''}`, chip: { label: STATE_WORDS[run.state] ?? run.state, tone: TONE[run.state] ?? '', ...(open ? { anim: run.state === 'running' ? 'building' : 'waiting' } : {}) } }] : []),
    ] },
  ];
  if (run && run.state === 'failed') blocks.push({ kind: 'note', id: 'switch-failed', tone: 'danger', title: run.result === 'needs-hands' ? 'The switch failed and needs you' : `The switch failed; ${SIDE[OTHER[run.want]]} is back in charge`, text: cut(run.note, 600) });
  if (run && run.state !== 'cancelled') {
    blocks.push({
      kind: 'grid', id: 'switch-steps', label: 'The steps of the switch',
      columns: [{ id: 'step', label: 'Step', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }],
      rows: stepsOf(run).map((s) => ({ id: `switch-step-${s.id}`, ...(s.state === 'running' ? { anim: 'building' } : {}), cells: [{ text: s.label, ...(s.note ? { sub: cut(s.note, narrow ? 300 : 500) } : {}) }, { chip: { label: STEP_WORDS[s.state] ?? s.state, tone: STEP_TONE[s.state] ?? '' } }] })),
      empty: { kind: 'state', state: 'empty', title: 'No steps yet', text: 'The VPS takes the ask within a minute.' },
    });
  } else if (!run) {
    blocks.push({ kind: 'text', id: 'switch-how', text: who.driverOn
      ? 'One press switches back: it waits for a landing build, turns this pipeline off, carries what was made here to the old Build Studio, checks it, hands the driver back and turns the old pipeline on.'
      : 'One press switches over: it waits for a landing build, turns the old pipeline off, takes a last fresh copy, checks it, hands the driver over and turns this pipeline on. If any part fails, the old pipeline is put back in charge and the reason is said here.' });
  }
  // a failure's reason is in its own note below: the line under the title only says what happened
  const line = run?.state === 'failed' ? saidOf({ ...run, note: '' }, who, at).replace(/: $/, '.') : saidOf(run, who, at);
  return { kind: 'section', id: 'switchover', title: 'The switch', text: cut(line, 400), ...(actions.length ? { actions } : {}), blocks };
}
