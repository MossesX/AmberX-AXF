/**
 * The Pipeline plugin (amberx-plugin@1): the new console's own pipeline, a plugin on its own.
 *
 * Two parts, and this file is the small one:
 *
 *   in the console (this file, `screen.ts`)   the switch, what the last pass did, what it has to tell, its page
 *   on the VPS host (`drive.py`, `host/`)     the hands: git worktrees, `gh`, headless Claude runs. A cron line makes
 *                                             one pass every two minutes and reaches Build Studio only through the
 *                                             shell's commands (PIPELINE.md of the Build Studio plugin)
 *
 * The console's container can start no process and write no file, so nothing here builds anything. What this file
 * holds is what the host asks for and what a person sees and says:
 *
 *   switch          is the pipeline on (the host asks on every pass), and the plugin's settings the host reads
 *   on / off        the switch. It starts off. On is refused while Build Studio's driver is off here (the old
 *                   pipeline still runs the builds): two pipelines never run at once. Both ask first
 *   pass            what a pass did, written by the host (kept per lane; the page and `status` show it)
 *   status / open   how the pipeline is: off, waiting for its first pass, working, stuck, paused, silent
 *   alerts          what it has to tell (a stuck build, an account that needs a sign-in, a build given up on);
 *                   `alert` and `alert.resolve` are the host's, `alerts.clear` a person's
 *   give-up         report a build in the pipeline failed, by hand: it frees the line. Asked first
 *   help            what it is, in a few lines
 *   switchover      the one action that moves the builds here from the old pipeline, and `switchback`, the way back
 *                   (`switchover.ts`): asked here, twice; carried out by the VPS, which says each step
 *   proof           the proof build (`proof.ts`): one tiny real build from a plan to main on this pipeline. Until one
 *                   has passed, the port is not called done. Asked here (and by itself after a switch); the VPS makes
 *                   and follows it and says each check (`proof.step`)
 *   screen          its page (page@1)
 *
 * It talks to Build Studio only through the shell (`ctx.run('build-studio.…')`): missing, it says so and carries on.
 * It stores nothing by itself: the switch, the passes and the alerts are rows of its own tables on axHub.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { screenOf } from './screen';
import * as SW from './switchover';
import * as PR from './proof';
import { ARM_MS, BS, PLUGIN, SILENT_MS, STATE_LABELS, ago, type Rec, type Status, type Studio, type Switch } from './shared';

export { ARM_MS, BS, PLUGIN, SILENT_MS, STATE_LABELS } from './shared';

type Args = Record<string, unknown>;

export const SEVERITIES = Object.freeze(['info', 'success', 'warning', 'error', 'critical'] as const);
const LOG_MAX = 20;
const ALERTS_KEPT = 50;
const LANES = Object.freeze(['live', 'test'] as const);

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const text = (v: unknown, cap = 1500): string => (typeof v === 'string' ? v : '').replace(/\r/g, '').trim().slice(0, cap);
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const who = (args: Args): string => str(args.by, 120) || 'console';
const s = (n: number) => (n === 1 ? '' : 's');
const now = () => new Date().toISOString();

/* ------------------------------------------------------------------ the switch */

export async function switchOf(ctx: PluginContext): Promise<Switch> {
  const row = await ctx.table('state').get('switch');
  const r: Rec = isObj(row) ? row : {};
  return { on: r.on === true, at: str(r.at, 40), by: str(r.by, 120), why: str(r.why), log: (Array.isArray(r.log) ? r.log : []).filter(isObj).slice(-LOG_MAX) };
}

async function flip(ctx: PluginContext, on: boolean, args: Args): Promise<Switch> {
  const cur = await switchOf(ctx);
  const next: Switch = { on, at: now(), by: who(args), why: str(args.why), log: [...cur.log, { on, at: now(), by: who(args), why: str(args.why) }].slice(-LOG_MAX) };
  await ctx.table('state').put('switch', next);
  ctx.emit('switched', { on, by: next.by });
  return next;
}

const armed = new Map<string, number>();
/** A switch asks first: the first ask says what would happen, the second within 30 seconds (or `confirm: true`) does it. */
function sure(key: string, args: Args): boolean {
  if (args.confirm === true || (armed.get(key) ?? 0) > Date.now()) { armed.delete(key); return true; }
  armed.set(key, Date.now() + ARM_MS);
  return false;
}

/* ------------------------------------------------------------------ Build Studio, through the shell */

/** What Build Studio says of who drives and what is queued. Not there, it says so; nothing breaks. */
export async function studioOf(ctx: PluginContext): Promise<Studio> {
  const r = await ctx.run(`${BS}.pipeline.status`) as Rec;
  if (!r.ok) return { there: false, driverOn: false, epoch: null, pipeline: {}, active: 0, queued: 0, paused: false, message: str(r.message) || 'Build Studio is not installed here' };
  const d: Rec = isObj(r.driver) ? r.driver : {};
  return { there: true, driverOn: d.on === true, epoch: Number.isInteger(d.epoch) ? d.epoch : null, pipeline: isObj(r.pipeline) ? r.pipeline : {}, active: Number(r.active) || 0, queued: Number(r.queued) || 0, paused: r.paused === true, message: '' };
}

async function buildsOf(ctx: PluginContext): Promise<Rec[]> {
  const out: Rec[] = [];
  for (const lane of LANES) {
    const r = await ctx.run(`${BS}.pipeline.running`, { lane }) as Rec;
    if (r.ok && Array.isArray(r.builds)) for (const b of r.builds) if (isObj(b)) out.push({ id: str(b.id, 80), title: str(b.title, 300), status: str(b.status, 30), lane });
  }
  return out;
}

/* ------------------------------------------------------------------ passes */

const rowsOf = (v: unknown, keys: string[], max: number): Rec[] => (Array.isArray(v) ? v : []).filter(isObj).slice(0, max)
  .map((x) => Object.fromEntries(keys.filter((k) => x[k] !== undefined && x[k] !== '').map((k) => [k, str(x[k], 300)])));

/** What a pass says of itself, cleaned: nothing a host sends is kept as it came. */
export function cleanPass(args: Args): Rec {
  const lane = args.lane === 'test' ? 'test' : 'live';
  const thr: Rec | null = isObj(args.throttle) ? args.throttle : null;
  const slots: Rec | null = isObj(args.stepSlots) ? args.stepSlots : null;
  const rules: Rec | null = isObj(args.rules) ? args.rules : null;
  return {
    lane, at: str(args.at, 40) || now(), seenAt: now(), host: str(args.host, 80), state: str(args.state, 30) || 'ready', note: str(args.note, 600), paused: args.paused === true,
    ...(Number.isInteger(args.epoch) ? { epoch: args.epoch } : {}),
    did: (Array.isArray(args.did) ? args.did : []).map((x) => str(x, 300)).filter(Boolean).slice(-12),
    stuck: rowsOf(args.stuck, ['id', 'title', 'why', 'doing', 'reason'], 10),
    fixing: rowsOf(args.fixing, ['id', 'title', 'why', 'doing', 'reason'], 10),
    signin: rowsOf(args.signin, ['id', 'title', 'account', 'state', 'why', 'doing', 'kind'], 10),
    parked: rowsOf(args.parked, ['id', 'title', 'why', 'gate'], 10),
    ...(thr ? { throttle: { on: thr.on === true, note: str(thr.note, 300), runs: Number(thr.runs) || 0 } } : {}),
    ...(slots ? { stepSlots: { total: Number(slots.total) || 0, used: Number(slots.used) || 0, free: Number(slots.free) || 0 } } : {}),
    ...(rules ? { rules: { version: str(rules.version, 60), source: str(rules.source, 30), count: Number(rules.count) || 0, reason: str(rules.reason, 300) } } : {}),
  };
}

export async function passesOf(ctx: PluginContext): Promise<Record<string, Rec | null>> {
  const out: Record<string, Rec | null> = {};
  for (const lane of LANES) { const row = await ctx.table('passes').get(lane); out[lane] = isObj(row) ? row : null; }
  return out;
}

/* ------------------------------------------------------------------ alerts */

/** An alert's row id: its key made safe; a long one keeps its start and gets a short hash, so two never share a row. */
export function alertRow(key: string): string {
  const safe = key.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[_-]+/, '') || 'alert';
  if (safe.length <= 60) return safe;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${safe.slice(0, 51)}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export async function alertsOf(ctx: PluginContext): Promise<Rec[]> {
  const table = ctx.table('alerts');
  const out: Rec[] = [];
  for (const id of await table.rows()) { const row = await table.get(id); if (isObj(row) && typeof row.key === 'string') out.push({ ...row, row: id }); }
  return out.sort((a, b) => Number(b.at || 0) - Number(a.at || 0));
}

/* ------------------------------------------------------------------ how it is */

export async function statusOf(ctx: PluginContext, at = Date.now()): Promise<Status> {
  const [sw, studio, passes, all] = [await switchOf(ctx), await studioOf(ctx), await passesOf(ctx), await alertsOf(ctx)];
  const alerts = all.filter((a) => !a.resolved);
  const live = passes.live;
  const age = live ? at - Date.parse(String(live.seenAt)) : NaN;
  let state: string;
  let said: string;
  if (!sw.on) {
    state = 'off';
    said = !studio.there ? `The pipeline is off. Build Studio is not installed here, so there is nothing for it to build.`
      : studio.driverOn ? `The pipeline is off: nothing is taken from the queue (${studio.queued} queued, ${studio.active} in progress). Say "switch the pipeline on" to start it.`
        : 'The pipeline is off, and Build Studio\'s driver is off here too: the old pipeline runs the builds. Say "switch to the new pipeline" to move them here.';
  } else if (!live || Number.isNaN(age)) {
    state = 'starting';
    said = 'The pipeline is on and waits for its first pass from the VPS, within two minutes.';
  } else if (age > SILENT_MS) {
    state = 'silent';
    said = `The pipeline is on, but the VPS has made no pass since ${ago(age)}. Its cron line (/etc/cron.d/devconsole-pipeline) may be gone: run deploy/install-devconsole.sh on the VPS.`;
  } else {
    state = STATE_LABELS[String(live.state)] ? String(live.state) : 'ready';
    const did = (live.did as string[]).length ? ` Last pass, ${ago(age)}: ${(live.did as string[]).slice(-3).join('; ')}.` : ` Last pass ${ago(age)}: nothing to do.`;
    said = state === 'blocked' || state === 'waiting' ? `The pipeline is on but not running builds: ${String(live.note)}.`
      : `The pipeline is ${STATE_LABELS[state]!.toLowerCase()}: ${String(live.note) || 'idle'}.${did}`;
  }
  if (alerts.length && sw.on) said += ` ${alerts.length} thing${s(alerts.length)} to look at.`;
  return { state, label: STATE_LABELS[state] ?? state, on: sw.on, sw, studio, passes, alerts, said };
}

/* ------------------------------------------------------------------ the commands */

const view = (st: Status) => ({
  state: st.state, label: st.label, on: st.on, since: st.sw.at, by: st.sw.by,
  driver: { there: st.studio.there, on: st.studio.driverOn, epoch: st.studio.epoch }, queued: st.studio.queued, active: st.studio.active, paused: st.studio.paused,
  passes: st.passes, alerts: st.alerts.map(({ row: _row, ...a }) => a), said: st.said,
});

const status: PluginRun = async (_args, ctx) => view(await statusOf(ctx));

const open: PluginRun = async (_args, ctx) => ({ screen: PLUGIN, ...view(await statusOf(ctx)) });

const switchNow: PluginRun = async (_args, ctx) => {
  const sw = await switchOf(ctx);
  return { on: sw.on, at: sw.at, by: sw.by, why: sw.why, settings: await ctx.settings.all(), said: sw.on ? `The pipeline is on${sw.by ? `, switched on by ${sw.by}` : ''}.` : 'The pipeline is off.' };
};

const on: PluginRun = async (args, ctx) => {
  const cur = await switchOf(ctx);
  if (cur.on) return { on: true, switched: false, confirm: false, said: 'The pipeline is already on.' };
  const studio = await studioOf(ctx);
  if (!studio.there) throw fail('not_available', 'Build Studio is not installed here, so there is nothing for the pipeline to build. Install the Dev Console app first.');
  // never two pipelines: while the old Build Studio drives, its pipeline runs the builds, and this one stays off
  if (!studio.driverOn) throw fail('invalid', 'Build Studio\'s driver is off here: the old Build Studio and its pipeline still run the builds, and two pipelines never run at once. Say "switch to the new pipeline": it turns the old one off, takes the driver and switches this one on, in that order.');
  if (!sure('on', args)) {
    return { on: false, switched: false, confirm: true, said: `Switch the pipeline on? Within two minutes it takes the queue from Build Studio: ${studio.active} build${s(studio.active)} in progress carr${studio.active === 1 ? 'ies' : 'y'} on from where ${studio.active === 1 ? 'it is' : 'they are'}, ${studio.queued} queued. The old pipeline must stay off. Say it again within ${ARM_MS / 1000} seconds to switch it on.` };
  }
  const sw = await flip(ctx, true, args);
  return { on: true, switched: true, confirm: false, at: sw.at, by: sw.by, said: 'The pipeline is on. Its first pass comes from the VPS within two minutes. Say "switch the pipeline off" to stop it.' };
};

const off: PluginRun = async (args, ctx) => {
  const cur = await switchOf(ctx);
  if (!cur.on) return { on: false, switched: false, confirm: false, said: 'The pipeline is already off.' };
  if (!sure('off', args)) {
    const studio = await studioOf(ctx);
    return { on: true, switched: false, confirm: true, said: `Switch the pipeline off? Nothing more is taken, started, reported or landed${studio.active ? `; ${studio.active} build${s(studio.active)} in progress keep${studio.active === 1 ? 's its' : ' their'} place, and a run that is going finishes on the VPS and is picked up when the pipeline is switched on again` : ''}. Say it again within ${ARM_MS / 1000} seconds to switch it off.` };
  }
  const sw = await flip(ctx, false, args);
  return { on: false, switched: true, confirm: false, at: sw.at, by: sw.by, said: 'The pipeline is off. Nothing is taken or started. Build Studio is told on the next pass, within two minutes; after that the driver can be handed back.' };
};

const pass: PluginRun = async (args, ctx) => {
  const row = cleanPass(args);
  await ctx.table('passes').put(row.lane, row);
  ctx.emit('pass', { lane: row.lane, state: row.state, stuck: row.stuck.length });
  return { recorded: true, lane: row.lane, said: `Pass recorded (${row.lane}): ${row.note || row.state}.` };
};

const alerts: PluginRun = async (args, ctx) => {
  const all = await alertsOf(ctx);
  const list = (args.open === true ? all.filter((a) => !a.resolved) : all).map(({ row: _row, ...a }) => a);
  const openOnes = list.filter((a) => !a.resolved);
  return { alerts: list, open: openOnes.length, said: openOnes.length ? `${openOnes.length} thing${s(openOnes.length)} from the pipeline: ${openOnes.slice(0, 3).map((a) => String(a.title)).join('; ')}.` : 'The pipeline has nothing to tell.' };
};

const alert: PluginRun = async (args, ctx) => {
  const key = str(args.key, 200);
  const title = str(args.title, 200);
  if (!key || !title) throw fail('invalid', 'an alert has a key and a title: { key, title, body?, severity?, meta?, phone? }');
  const severity = (SEVERITIES as readonly string[]).includes(String(args.severity)) ? String(args.severity) : 'info';
  const table = ctx.table('alerts');
  const id = alertRow(key);
  const was = await table.get(id);
  const old: Rec | null = isObj(was) && !was.resolved ? was : null;
  const at = Date.now();
  const meta = { ...(old?.meta && isObj(old.meta) ? old.meta : {}), ...(isObj(args.meta) ? Object.fromEntries(Object.entries(args.meta).map(([k, v]) => [str(k, 40), str(v, 300)])) : {}) };
  // `phone`: advice that goes to the phone once though it is not loud (a build that could use more slots); kept on the row, so it is told once
  const phone = args.phone === true;
  const hadPhone = old?.phone === true;
  const row = { key, severity, title, body: text(args.body), firstAt: old ? Number(old.firstAt) || at : at, at, ...(Object.keys(meta).length ? { meta } : {}), ...(phone || hadPhone ? { phone: true } : {}) };
  await table.put(id, row);
  // told once when it is new, once more when it turns loud, and once when it is to go to the phone
  const loud = SEVERITIES.indexOf(severity as typeof SEVERITIES[number]) >= SEVERITIES.indexOf('error');
  const wasLoud = old ? SEVERITIES.indexOf(String(old.severity) as typeof SEVERITIES[number]) >= SEVERITIES.indexOf('error') : false;
  if (!old || (loud && !wasLoud) || (phone && !hadPhone)) ctx.emit('alert', { key, severity, title, ...(phone && !hadPhone ? { phone: true, body: str(args.body, 600) } : {}) });
  return { kept: true, key, severity, new: !old, said: `${title}.` };
};

async function trimAlerts(ctx: PluginContext): Promise<void> {
  const done = (await alertsOf(ctx)).filter((a) => a.resolved);
  for (const a of done.slice(ALERTS_KEPT)) await ctx.table('alerts').delete(String(a.row));
}

async function resolve(ctx: PluginContext, pick: (a: Rec) => boolean): Promise<number> {
  let n = 0;
  for (const a of await alertsOf(ctx)) {
    if (a.resolved || !pick(a)) continue;
    const { row, ...rest } = a;
    await ctx.table('alerts').put(String(row), { ...rest, resolved: Date.now() });
    n++;
  }
  if (n) await trimAlerts(ctx);
  return n;
}

const alertResolve: PluginRun = async (args, ctx) => {
  const keys = new Set((Array.isArray(args.keys) ? args.keys : [args.key]).map((k) => str(k, 200)).filter(Boolean));
  const n = await resolve(ctx, (a) => keys.has(String(a.key)));
  return { resolved: n, said: n ? `${n} alert${s(n)} closed.` : 'No alert to close.' };
};

const alertsClear: PluginRun = async (_args, ctx) => {
  const n = await resolve(ctx, () => true);
  return { cleared: n, said: n ? `${n} alert${s(n)} cleared. One that is still true comes back on the next pass.` : 'There was nothing to clear.' };
};

const giveUp: PluginRun = async (args, ctx) => {
  const asked = str(args.id ?? args.build ?? args.words, 300).toLowerCase();
  if (!asked) throw fail('invalid', 'say which build to give up on');
  const studio = await studioOf(ctx);
  if (!studio.there) throw fail('not_available', 'Build Studio is not installed here.');
  if (!studio.driverOn || studio.epoch === null) throw fail('invalid', 'Build Studio\'s driver is off here: the old Build Studio drives the builds, so a build is given up on there.');
  const builds = await buildsOf(ctx);
  const hit = builds.find((b) => b.id.toLowerCase() === asked) ?? builds.find((b) => b.title.toLowerCase() === asked) ?? (() => { const some = builds.filter((b) => b.title.toLowerCase().includes(asked)); return some.length === 1 ? some[0] : undefined; })();
  if (!hit) throw fail('invalid', builds.length ? `no build in the pipeline is called "${asked}" (in it now: ${builds.slice(0, 5).map((b) => b.title).join('; ')})` : 'no build is in the pipeline');
  if (hit.status === 'landing') throw fail('invalid', `${hit.title} is landing on main: it is past giving up on.`);
  if (!sure(`give-up:${hit.id}`, args)) {
    return { gaveUp: null, confirm: true, build: hit, said: `Give up on ${hit.title}? It is reported failed, its place in the line is freed and the next queued build starts. Its branch and PR stay for a look; re-plan it in Build Studio to try again. Say it again within ${ARM_MS / 1000} seconds.` };
  }
  const why = str(args.why, 300);
  const r = await ctx.run(`${BS}.pipeline.report`, { report: { id: hit.id, status: 'failed', note: why ? `given up: ${why}` : 'given up by hand', epoch: studio.epoch }, by: `pipeline (${who(args)})` }) as Rec;
  if (!r.ok) throw fail(str(r.code, 30) || 'failed', str(r.message) || 'Build Studio refused it');
  ctx.emit('gave-up', { id: hit.id, title: hit.title, by: who(args) });
  return { gaveUp: hit.id, confirm: false, build: { ...hit, status: 'failed' }, said: `${hit.title} is reported failed. The line is free; re-plan it in Build Studio to try again.` };
};

export const HELP = [
  'The pipeline runs Build Studio\'s builds: it takes a queued build, splits its steps, runs each one in a Claude session on the VPS, opens the pull request, watches CI, fixes what goes red and lands what you approved in the sandbox.',
  'It is off until you switch it on, and only one pipeline ever runs: it starts only once Build Studio\'s driver is switched over to this console, and it holds back while the old pipeline is still on.',
  'A step that crashes is run again by itself (three tries, a fix run, one more run). An account at its limit or signed out costs no try: the run moves to another account or waits.',
  'A step that lists files may change only those. Files that come in with a merged branch are not counted.',
  'To move the builds here from the old pipeline, say "switch to the new pipeline": the VPS waits for a landing build, turns the old pipeline off, takes and checks a last copy, hands the driver over and turns this one on, and puts the old one back if any part fails. "Switch back to the old pipeline" is the way back; nothing made here is lost.',
  'The port is called done only when a proof build has passed: one tiny real plan that goes from the queue to main on this pipeline. It starts by itself after the switch; "run the proof build" makes another, "is the port proven" says how it went.',
  'Say "how is the pipeline", "switch the pipeline on", "switch the pipeline off", "pipeline alerts" or "give up on" and the build\'s name.',
];

const help: PluginRun = async () => ({ help: HELP, said: HELP.join(' ') });

/* ------------------------------------------------------------------ the switch from the old pipeline, and back */

const SHELL = 'amberx';
const PHONE = 'phone-connect';

async function sidesOf(ctx: PluginContext): Promise<SW.Sides> {
  const host = await ctx.run(`${SHELL}.host`) as Rec;
  return { studio: await studioOf(ctx), sw: await switchOf(ctx), sandbox: host.ok === true && host.sandbox === true };
}

const switchOver: PluginRun = async (args, ctx) => SW.ask(ctx, 'new', { ...args, by: who(args) }, await sidesOf(ctx));

const switchBack: PluginRun = async (args, ctx) => SW.ask(ctx, 'old', { ...args, by: who(args) }, await sidesOf(ctx));

const switchStatus: PluginRun = async (_args, ctx) => {
  const [held, sides] = [await SW.heldOf(ctx), await sidesOf(ctx)];
  const inCharge = { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on };
  return { run: held.run ? SW.view(held.run) : null, past: held.past.map((r) => ({ id: r.id, want: r.want, state: r.state, result: r.result, askedAt: r.askedAt, at: r.at, by: r.by, note: r.note })), inCharge, steps: SW.STEPS, proven: (await PR.heldOf(ctx)).proven, said: `${SW.saidOf(held.run, inCharge)}${inCharge.driverOn ? ` ${PR.provenSaid(await PR.heldOf(ctx))}` : ''}` };
};

const switchCancel: PluginRun = async (args, ctx) => SW.cancel(ctx, { ...args, by: who(args) });

const switchStep: PluginRun = async (args, ctx) => {
  const { run, ended } = await SW.step(ctx, args);
  const sides = await sidesOf(ctx);
  const said = SW.saidOf(run, { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on });
  // how it ended goes to the phone (the Phone Connect plugin, through the shell; missing, nothing breaks). A rehearsal tells nobody
  if (ended && !run.rehearsal) {
    const ok = run.state === 'done';
    const to = run.want === 'new' ? 'to the new pipeline' : 'back to the old pipeline';
    await ctx.run(`${PHONE}.tell`, { kind: ok ? 'note' : 'failed', key: `switch:${run.id}`, title: ok ? `Switched ${to}` : `The switch ${to} failed`, body: said, by: PLUGIN });
    // a switch to this pipeline is proven by one tiny real build: it is asked here, and the VPS makes and follows it
    if (ok && run.want === 'new') await PR.askAfterSwitch(ctx, 'the switch');
  }
  return { run: SW.view(run), ended, said };
};

/* ------------------------------------------------------------------ the proof build */

const proofAsk: PluginRun = async (args, ctx) => PR.ask(ctx, { ...args, by: who(args) }, await sidesOf(ctx));

const proofStatus: PluginRun = async (_args, ctx) => {
  const [held, sides] = [await PR.heldOf(ctx), await sidesOf(ctx)];
  return {
    run: held.run ? PR.view(held.run) : null, proven: held.proven, done: !!held.proven, checks: PR.CHECKS,
    past: held.past.map((r) => ({ id: r.id, state: r.state, askedAt: r.askedAt, at: r.at, by: r.by, note: r.note, rehearsal: r.rehearsal })),
    said: PR.saidOf(held, { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on }),
  };
};

const proofCancel: PluginRun = async (args, ctx) => PR.cancel(ctx, { ...args, by: who(args) });

const proofStep: PluginRun = async (args, ctx) => {
  const { run, ended, held } = await PR.step(ctx, args);
  const sides = await sidesOf(ctx);
  const said = PR.saidOf(held, { driverOn: sides.studio.driverOn, pipelineOn: sides.sw.on });
  // the result is told to him on the phone (the Phone Connect plugin, through the shell; missing, nothing breaks). A rehearsal tells nobody
  if (ended && !run.rehearsal) {
    const ok = run.state === 'passed';
    await ctx.run(`${PHONE}.tell`, { kind: ok ? 'note' : 'failed', key: `proof:${run.id}`, title: ok ? 'The proof build landed: the new pipeline is proven' : 'The proof build failed: the port is not done', body: said, by: PLUGIN });
  }
  return { run: PR.view(run), ended, proven: held.proven, said };
};

const screen: PluginRun = async (args, ctx) => screenOf(args, ctx, await statusOf(ctx), { held: await SW.heldOf(ctx), sides: await sidesOf(ctx), proof: await PR.heldOf(ctx) });

export const commands: PluginModule['commands'] = {
  screen, open, status, on, off, switch: switchNow, pass, alerts, alert, 'alert.resolve': alertResolve, 'alerts.clear': alertsClear, 'give-up': giveUp, help,
  switchover: switchOver, switchback: switchBack, 'switchover.status': switchStatus, 'switchover.cancel': switchCancel, 'switchover.step': switchStep,
  proof: proofAsk, 'proof.status': proofStatus, 'proof.cancel': proofCancel, 'proof.step': proofStep,
};
