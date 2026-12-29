/**
 * The Phone Connect plugin (amberx-plugin@1): what the new console tells the phone. A plugin on its own.
 *
 * The old console pushed to the phone through its own alert hub. The new console only made events: a step over its
 * time cap, a stuck step, a failure, a landing and a build waiting for an answer never left the container. This
 * plugin is the way out, and it is the same road Phone Connect's contract names (framework/spec/PHONE-CONNECT.md):
 * the paired phone is reached through axHub's phone service.
 *
 * Two parts, and this file is the one in the console:
 *
 *   in the console (this file, `screen.ts`)   hears the events, makes each one a notice (a row of its own table),
 *                                             shows what was sent and what was not, and its switches
 *   on the VPS host (`deploy/devconsole-phone.mjs`)   the carrier: every 15 seconds it takes the waiting notices
 *                                             (`outbox`), sends each to the phone through axHub, and says what
 *                                             happened (`sent`). The container can reach nothing outside, and the
 *                                             hub's token never enters it
 *
 * What becomes a notice (each kind a setting, on by default):
 *
 *   approval   a build is in the sandbox and waits for his answer (asked of the Sandbox once a minute)
 *   overtime   `build-studio.step.overtime`: a step is past its time cap
 *   stuck      `build-studio.step.stuck` (stopped: stuck in a loop), and a loud `pipeline.alert` (a build cannot move)
 *   failed     `build-studio.build.status` → failed, and `pipeline.gave-up`
 *   landed     `build-studio.build.status` → landed
 *   note       what Claude or another plugin asks to send (`tell`), and a `pipeline.alert` marked for the phone
 *              (advice: a build that could use more slots than it does)
 *
 * A notice is sent once: the same thing (its key) never makes a second row. One that cannot be sent is tried again
 * by the carrier, then shown as not sent with why; nothing is dropped without a word, and old news (six hours) is
 * never sent late. In the sandbox nothing is queued: it is a test copy, and the live console already tells him.
 *
 * It talks to the other plugins only through the shell (events and `ctx.run`); each can be missing. It stores
 * nothing by itself: the notices and the carrier's last check-in are rows of its own tables on axHub.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { screenOf } from './screen';
import {
  BATCH, BODY_MAX, BS, CARRIER_SILENT_MS, KINDS, PIPELINE, PLUGIN, SANDBOX, SHELL, STALE_MS, STATES, STATUS_LABELS, TAKEN_MS, TICK_MS, TITLE_MAX,
  ago, kindOf, kindSaid, type Carrier, type Notice, type Rec, type State, type Status,
} from './shared';

export { KINDS, PLUGIN, STALE_MS, TAKEN_MS, CARRIER_SILENT_MS } from './shared';

type Args = Record<string, unknown>;

const NOTICES = 'notices';
const STATE = 'state';
const CARRIER_ROW = 'carrier';
const TOLD_ROW = 'told';
const TOLD_MAX = 200;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const who = (args: Args): string => str(args.by, 120) || 'console';
const s = (n: number) => (n === 1 ? '' : 's');

/** A notice's row id: its key made safe; a long one keeps its start and gets a short hash, so two never share a row. */
export function noticeRow(key: string): string {
  const safe = key.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[_-]+/, '') || 'notice';
  if (safe.length <= 60) return safe;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${safe.slice(0, 51)}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** Only an https address of his own site goes to the phone (the phone's own policy would refuse anything else). */
export function safeUrl(v: unknown): string {
  const t = str(v, 2000);
  if (!t) return '';
  try {
    const u = new URL(t);
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && !u.username && !u.password && (host === 'amberxai.com' || host.endsWith('.amberxai.com')) ? u.toString() : '';
  } catch { return ''; }
}

function cleanNotice(row: unknown, id: string): Notice | null {
  if (!isObj(row) || typeof row.key !== 'string' || typeof row.title !== 'string') return null;
  const state = (STATES as readonly string[]).includes(String(row.state)) ? (row.state as State) : 'queued';
  return {
    id, key: row.key, kind: str(row.kind, 30) || 'note', title: str(row.title, TITLE_MAX), body: typeof row.body === 'string' ? row.body.slice(0, BODY_MAX) : '', url: safeUrl(row.url),
    priority: row.priority === 'high' ? 'high' : 'normal', wire: ['fyi', 'fix', 'alert'].includes(String(row.wire)) ? String(row.wire) : 'fyi',
    at: Number(row.at) || 0, state, tries: Number(row.tries) || 0, from: str(row.from, 120),
    ...(Number(row.takenAt) ? { takenAt: Number(row.takenAt) } : {}), ...(Number(row.sentAt) ? { sentAt: Number(row.sentAt) } : {}),
    ...(str(row.how, 120) ? { how: str(row.how, 120) } : {}), ...(str(row.error, 300) ? { error: str(row.error, 300) } : {}),
  };
}

export async function noticesOf(ctx: PluginContext): Promise<Notice[]> {
  const table = ctx.table(NOTICES);
  const out: Notice[] = [];
  for (const id of await table.rows()) { const n = cleanNotice(await table.get(id), id); if (n) out.push(n); }
  return out.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

const save = (ctx: PluginContext, n: Notice): Promise<void> => { const { id, ...row } = n; return ctx.table(NOTICES).put(id, row); };

async function carrierOf(ctx: PluginContext): Promise<Carrier | null> {
  const row = await ctx.table(STATE).get(CARRIER_ROW);
  return isObj(row) && Number(row.at) ? { at: Number(row.at), host: str(row.host, 80), tool: str(row.tool, 120), note: str(row.note, 300) } : null;
}

/** Whether this console is the sandbox (a test copy): asked of the host through the shell, never read from the environment. */
async function inSandbox(ctx: PluginContext): Promise<boolean> {
  const r = await ctx.run(`${SHELL}.host`) as Rec;
  return r.ok === true && r.sandbox === true;
}

/** The address a notice opens: this console's own page. */
async function homeUrl(ctx: PluginContext): Promise<string> {
  const r = await ctx.run(`${SHELL}.host`) as Rec;
  return r.ok && typeof r.domain === 'string' ? safeUrl(`https://${r.domain}/`) : '';
}

/** Drop the oldest finished notices beyond the number kept. One that waits is never dropped. */
async function trim(ctx: PluginContext): Promise<void> {
  const keep = Math.max(10, Math.floor(Number(await ctx.settings.get('keep')) || 100));
  const done = (await noticesOf(ctx)).filter((n) => n.state === 'sent' || n.state === 'failed');
  for (const n of done.slice(keep)) await ctx.table(NOTICES).delete(n.id);
}

export interface Telling { kind: string; key: string; title: string; body?: string; url?: string; from?: string }

/**
 * Make one notice. Answers what happened and never throws for a reason of its own: switched off, in the sandbox, a
 * kind that is off and a key already told are answers, not errors, so whoever tells carries on.
 */
export async function notice(ctx: PluginContext, t: Telling, at = Date.now()): Promise<{ queued: boolean; why: string; notice?: Notice }> {
  const kind = kindOf(t.kind);
  const title = str(t.title, TITLE_MAX);
  if (!kind || !title || !str(t.key, 200)) return { queued: false, why: 'a notice has a kind, a key and a title' };
  if ((await ctx.settings.get('on')) !== true) return { queued: false, why: 'phone notices are switched off' };
  if ((await ctx.settings.get(kind.id)) !== true) return { queued: false, why: `${kind.label.toLowerCase()} are switched off` };
  if (await inSandbox(ctx)) return { queued: false, why: 'this is the sandbox: a test copy tells the phone nothing' };
  const id = noticeRow(`${kind.id}:${t.key}`);
  if (await ctx.table(NOTICES).get(id)) return { queued: false, why: 'already told' };
  const n: Notice = {
    id, key: `${kind.id}:${str(t.key, 200)}`, kind: kind.id, title, body: (typeof t.body === 'string' ? t.body : '').replace(/\r/g, '').trim().slice(0, BODY_MAX),
    url: safeUrl(t.url) || await homeUrl(ctx), priority: kind.priority, wire: kind.wire, at, state: 'queued', tries: 0, from: str(t.from, 120) || PLUGIN,
  };
  await save(ctx, n);
  ctx.emit('notice.queued', { id, kind: kind.id, title });
  await trim(ctx);
  return { queued: true, why: '', notice: n };
}

/* ------------------------------------------------------------------ what it hears */

/** The notice an event of another plugin becomes, or null when it is not one to tell. */
export function fromEvent(event: string, data: unknown, at = Date.now()): Telling | null {
  // the same thing told twice within a minute is one notice; a build that fails again later is told again
  const minute = Math.floor(at / 60_000);
  const d: Rec = isObj(data) ? data : {};
  const title = str(d.title, 80) || str(d.id, 40) || 'A build';
  const from = event.split('.')[0] ?? '';
  switch (event) {
    case `${BS}.step.overtime`: {
      const step = str(d.stepTitle, 60) || `step ${str(d.n, 4) || '?'}`;
      return { kind: 'overtime', from, key: `${str(d.id, 60)}:${str(d.step, 60)}:${str(d.asks, 6) || '1'}`, title: `Over its time cap: ${step}`.slice(0, TITLE_MAX),
        body: `Step ${str(d.n, 4)} of ${title} has run ${str(d.minutes, 6) || 'more than its cap of'} minutes${d.cap ? ` (the cap is ${str(d.cap, 6)})` : ''}. It keeps running until you say otherwise: "keep step ${str(d.n, 4)} of ${title} going" or "kill step ${str(d.n, 4)} of ${title}".` };
    }
    case `${BS}.step.stuck`: {
      const step = str(d.stepTitle, 60) || `step ${str(d.n, 4) || '?'}`;
      return { kind: 'stuck', from, key: `${str(d.id, 60)}:${str(d.step, 60)}:${minute}`, title: `Stuck and stopped: ${step}`.slice(0, TITLE_MAX),
        body: `Step ${str(d.n, 4)} of ${title} was stuck in a loop${str(d.what, 200) ? ` (${str(d.what, 200)})` : ''} and was stopped. It takes its normal retry or fix path; nothing is needed from you unless it fails.` };
    }
    case `${BS}.build.status`:
      if (d.to === 'failed') return { kind: 'failed', from, key: `${str(d.id, 60)}:failed:${minute}`, title: `Failed: ${title}`.slice(0, TITLE_MAX), body: `${title} failed${str(d.from, 30) ? ` while ${str(d.from, 30)}` : ''}. The line is free and the next queued build starts. Open Build Studio to see why, then re-plan it or leave it.` };
      if (d.to === 'landed') return { kind: 'landed', from, key: `${str(d.id, 60)}:landed`, title: `Landed: ${title}`.slice(0, TITLE_MAX), body: `${title} is merged into main and going live.` };
      return null;
    case `${PIPELINE}.gave-up`:
      return { kind: 'failed', from, key: `${str(d.id, 60)}:failed:${minute}`, title: `Given up on: ${title}`.slice(0, TITLE_MAX), body: `${title} was given up on${str(d.by, 60) ? ` by ${str(d.by, 60)}` : ''} and is reported failed. Re-plan it in Build Studio to try again.` };
    case `${PIPELINE}.alert`:
      // advice the pipeline marks for the phone (a build that could use more slots than it does): told once, in its own words, as a note
      if (d.phone === true) return { kind: 'note', from, key: `alert:${str(d.key, 160)}`, title: str(d.title, TITLE_MAX) || 'A note from the pipeline', body: str(d.body, BODY_MAX) || 'Open the Pipeline page to read it. Nothing is stuck.' };
      // the pipeline tells an alert once when it is new and once more when it turns loud: only the loud one buzzes
      if (d.severity !== 'error' && d.severity !== 'critical') return null;
      return { kind: 'stuck', from, key: `alert:${str(d.key, 160)}`, title: str(d.title, TITLE_MAX) || 'The pipeline needs you', body: 'The pipeline cannot move this by itself. Open the Pipeline page to see what it is doing about it and what it needs.' };
    default: return null;
  }
}

export const HEARD = Object.freeze([`${BS}.step.overtime`, `${BS}.step.stuck`, `${BS}.build.status`, `${PIPELINE}.gave-up`, `${PIPELINE}.alert`] as const);

/** A build that waits for his answer in the sandbox is told once (per build and round). The Sandbox missing = nothing. */
export async function checkApprovals(ctx: PluginContext): Promise<number> {
  const r = await ctx.run(`${SANDBOX}.waiting`, { by: PLUGIN }) as Rec;
  const review: Rec | null = r.ok && isObj(r.review) ? r.review : null;
  if (!review || !str(review.id, 80)) return 0;
  const key = `${str(review.id, 80)}:${str(review.round, 6) || '1'}:${str(review.sha, 12)}`;
  // what was already told is remembered apart from the notices, so clearing the list never tells it twice
  const row = await ctx.table(STATE).get(TOLD_ROW);
  const told: string[] = isObj(row) && Array.isArray(row.keys) ? row.keys.filter((k: unknown) => typeof k === 'string') : [];
  if (told.includes(key)) return 0;
  const name = str(review.title, 80) || `Pull request ${str(review.pr, 10)}`;
  const out = await notice(ctx, {
    kind: 'approval', from: SANDBOX, key, title: `Waiting for your answer: ${name}`.slice(0, TITLE_MAX), url: 'https://sandbox.amberxai.com/',
    body: `${name} is running in the sandbox${Number(review.round) > 1 ? ` (round ${str(review.round, 6)})` : ''}. ${str(review.look, 200)} Nothing merges until you approve it there: say "approve", or "deny it because" and why.`.replace(/\s+/g, ' ').trim(),
  });
  // switched off or a test copy: it is not remembered, so it is told once the switch is back on
  if (out.queued || out.why === 'already told') await ctx.table(STATE).put(TOLD_ROW, { keys: [...told, key].slice(-TOLD_MAX) });
  return out.queued ? 1 : 0;
}

/* ------------------------------------------------------------------ how it is */

export async function statusOf(ctx: PluginContext, at = Date.now()): Promise<Status> {
  const [settings, carrier, notices, sandbox] = [await ctx.settings.all(), await carrierOf(ctx), await noticesOf(ctx), await inSandbox(ctx)];
  const on = settings.on === true;
  const kinds = KINDS.map((k) => ({ ...k, on: settings[k.id] === true }));
  const queued = notices.filter((n) => n.state === 'queued' || n.state === 'sending').length;
  const failed = notices.filter((n) => n.state === 'failed').length;
  const day = at - 24 * 60 * 60 * 1000;
  const sentToday = notices.filter((n) => n.state === 'sent' && (n.sentAt ?? 0) >= day).length;
  const silent = !carrier || at - carrier.at > CARRIER_SILENT_MS;
  const last = notices.find((n) => n.state === 'sent' || n.state === 'failed');
  let state: string;
  let said: string;
  if (sandbox) {
    state = 'sandbox';
    said = 'This is the sandbox, a test copy: it tells the phone nothing. The live console tells you what the builds do.';
  } else if (!on) {
    state = 'off';
    said = 'Phone notices are off: nothing is sent and nothing is kept to send later. Say "switch the phone notices on" to get them again.';
  } else if (silent) {
    state = 'silent';
    said = `${carrier ? `The carrier on the VPS last asked for notices ${ago(at - carrier.at)}` : 'The carrier on the VPS has never asked for notices'}, so nothing reaches the phone${queued ? ` (${queued} waiting)` : ''}. Its cron line (/etc/cron.d/devconsole-phone) may be gone: run deploy/install-devconsole.sh on the VPS.`;
  } else if (last?.state === 'failed') {
    state = 'failing';
    said = `The last notice did not reach the phone: ${last.error || 'no reason given'}. ${failed} not sent${queued ? `, ${queued} waiting` : ''}. Say "send the failed notices again" once it is put right.`;
  } else if (queued) {
    state = 'waiting';
    said = `${queued} notice${s(queued)} on the way to the phone; the carrier takes them within 15 seconds.`;
  } else {
    state = 'ready';
    said = `Phone notices are on. ${sentToday ? `${sentToday} sent in the last day` : 'Nothing was sent in the last day'}${last?.sentAt ? `; the last one ${ago(at - last.sentAt)}` : ''}.`;
  }
  const offKinds = kinds.filter((k) => !k.on);
  if (on && !sandbox && offKinds.length) said += ` Off: ${offKinds.map((k) => k.label.toLowerCase()).join(', ')}.`;
  return { state, label: STATUS_LABELS[state] ?? state, on, sandbox, kinds, carrier, notices, queued, failed, sentToday, said };
}

const view = (st: Status) => ({
  state: st.state, label: st.label, on: st.on, sandbox: st.sandbox, queued: st.queued, failed: st.failed, sentToday: st.sentToday,
  carrier: st.carrier, kinds: st.kinds.map((k) => ({ id: k.id, label: k.label, on: k.on, about: k.about })), said: st.said,
});

/* ------------------------------------------------------------------ the commands */

const status: PluginRun = async (_args, ctx) => view(await statusOf(ctx));
const open: PluginRun = async (_args, ctx) => ({ screen: PLUGIN, ...view(await statusOf(ctx)) });

const notices: PluginRun = async (args, ctx) => {
  const state = str(args.state, 20);
  const kind = str(args.kind, 30);
  const limit = Math.min(200, Math.max(1, Math.floor(Number(args.limit)) || 30));
  const all = (await noticesOf(ctx)).filter((n) => (!state || n.state === state) && (!kind || n.kind === kind));
  const list = all.slice(0, limit);
  return { notices: list, count: all.length, said: list.length ? `${all.length} notice${s(all.length)}. The newest: ${list.slice(0, 3).map((n) => `${n.title} (${n.state === 'sent' ? 'sent' : n.state === 'failed' ? 'not sent' : 'waiting'})`).join('; ')}.` : 'Nothing has been sent to the phone.' };
};

const refused = (why: string) => fail('invalid', `Nothing was sent: ${why}.`);

const test: PluginRun = async (args, ctx) => {
  const at = Date.now();
  const out = await notice(ctx, { kind: 'note', key: `test:${at}`, title: 'Test from the Dev Console', body: 'If you can read this on your phone, notices from the new console reach it.', from: who(args) }, at);
  if (!out.queued) throw refused(out.why);
  return { notice: out.notice, said: 'A test notice is on its way. It reaches the phone within 15 seconds; this page says whether it got there.' };
};

const tell: PluginRun = async (args, ctx) => {
  const title = str(args.title ?? args.words, TITLE_MAX);
  if (!title) throw fail('invalid', 'say what to tell the phone: { title, body?, url?, kind?, key? }');
  const kind = args.kind === undefined ? 'note' : str(args.kind, 30);
  if (!kindOf(kind)) throw fail('invalid', `there is no kind of notice "${kind}" (the kinds: ${KINDS.map((k) => k.id).join(', ')})`);
  if (args.url !== undefined && str(args.url, 2000) && !safeUrl(args.url)) throw fail('invalid', 'a notice opens only an https page of amberxai.com');
  const out = await notice(ctx, { kind, key: str(args.key, 160) || `tell:${Date.now()}`, title: title[0]!.toUpperCase() + title.slice(1), body: typeof args.body === 'string' ? args.body : '', url: str(args.url, 2000), from: who(args) });
  if (!out.queued) {
    if (out.why === 'already told') return { notice: null, queued: false, said: 'That was already told to the phone; it is not sent twice.' };
    throw refused(out.why);
  }
  return { notice: out.notice, queued: true, said: `On its way to the phone: ${out.notice!.title}.` };
};

const retry: PluginRun = async (args, ctx) => {
  const id = str(args.id, 80);
  const again = (await noticesOf(ctx)).filter((n) => n.state === 'failed' && (!id || n.id === id));
  if (id && !again.length) throw fail('not_available', 'that notice is not one that failed to send');
  const at = Date.now();
  for (const n of again) { const { error: _error, how: _how, takenAt: _takenAt, ...rest } = n; await save(ctx, { ...rest, state: 'queued', tries: 0, at }); }
  return { retried: again.length, said: again.length ? `${again.length} notice${s(again.length)} will be sent again within 15 seconds.` : 'No notice is waiting to be sent again.' };
};

const clear: PluginRun = async (_args, ctx) => {
  const done = (await noticesOf(ctx)).filter((n) => n.state === 'sent' || n.state === 'failed');
  for (const n of done) await ctx.table(NOTICES).delete(n.id);
  return { cleared: done.length, said: done.length ? `${done.length} notice${s(done.length)} cleared from the list. The ones still waiting stay.` : 'There was nothing to clear.' };
};

const kinds: PluginRun = async (_args, ctx) => {
  const st = await statusOf(ctx);
  const on = st.kinds.filter((k) => k.on);
  return { on: st.on, kinds: st.kinds.map((k) => ({ id: k.id, label: k.label, about: k.about, on: k.on })), said: !st.on ? 'Phone notices are off, so nothing goes to the phone.' : on.length ? `The phone is told about: ${on.map((k) => k.label.toLowerCase()).join(', ')}.` : 'Every kind of notice is off.' };
};

const setKind = (on: boolean): PluginRun => async (args, ctx) => {
  const kind = kindOf(args.kind) ?? kindSaid(args.kind ?? args.words);
  if (!kind) throw fail('invalid', `say which kind: ${KINDS.map((k) => k.label.toLowerCase()).join(', ')}`);
  await ctx.settings.set(kind.id, on);
  return { kind: kind.id, on, said: on ? `${kind.label} go to the phone.` : `${kind.label} no longer go to the phone.` };
};

const flip = (on: boolean): PluginRun => async (args, ctx) => {
  const was = (await ctx.settings.get('on')) === true;
  if (was === on) return { on, switched: false, said: on ? 'Phone notices are already on.' : 'Phone notices are already off.' };
  await ctx.settings.set('on', on);
  let dropped = 0;
  if (!on) {
    // off means nothing is kept to send later: what was waiting is taken out, and says so
    for (const n of (await noticesOf(ctx)).filter((x) => x.state === 'queued' || x.state === 'sending')) { await save(ctx, { ...n, state: 'failed', error: 'phone notices were switched off before it was sent' }); dropped++; }
  }
  ctx.emit('switched', { on, by: who(args) });
  return { on, switched: true, said: on ? 'Phone notices are on. Say "send a test notice to my phone" to try it.' : `Phone notices are off${dropped ? `; ${dropped} that ${dropped === 1 ? 'was' : 'were'} waiting will not be sent` : ''}. Say "switch the phone notices on" to get them again.` };
};

/** The carrier asks for what waits. Asking is its check-in: the page says when it last did. */
const outbox: PluginRun = async (args, ctx) => {
  const at = Date.now();
  await ctx.table(STATE).put(CARRIER_ROW, { at, host: str(args.host, 80), tool: str(args.tool, 120), note: str(args.note, 300) });
  if ((await ctx.settings.get('on')) !== true) return { notices: [], on: false, said: 'Phone notices are off.' };
  const max = Math.max(1, Math.floor(Number(await ctx.settings.get('tries')) || 5));
  const out: Notice[] = [];
  // oldest first: what happened first is told first
  for (const n of (await noticesOf(ctx)).reverse()) {
    const waiting = n.state === 'queued' || (n.state === 'sending' && at - (n.takenAt ?? 0) > TAKEN_MS);
    if (!waiting) continue;
    if (at - n.at > STALE_MS) { await save(ctx, { ...n, state: 'failed', error: `not sent within ${STALE_MS / 3_600_000} hours, and old news is not sent late` }); ctx.emit('notice.failed', { id: n.id, kind: n.kind, title: n.title }); continue; }
    if (n.tries >= max) { await save(ctx, { ...n, state: 'failed', error: n.error || `not sent after ${n.tries} tries` }); ctx.emit('notice.failed', { id: n.id, kind: n.kind, title: n.title }); continue; }
    if (out.length >= BATCH) continue;
    const taken: Notice = { ...n, state: 'sending', tries: n.tries + 1, takenAt: at };
    await save(ctx, taken);
    out.push(taken);
  }
  return { on: true, notices: out.map((n) => ({ id: n.id, kind: n.kind, wire: n.wire, priority: n.priority, title: n.title, body: n.body, url: n.url, at: n.at, tries: n.tries })), said: out.length ? `${out.length} notice${s(out.length)} handed to the carrier.` : 'Nothing is waiting.' };
};

/** What the carrier did with what it took: sent, or not and why. One that may be tried again goes back to waiting. */
const sent: PluginRun = async (args, ctx) => {
  const results = (Array.isArray(args.results) ? args.results : []).filter(isObj).slice(0, 50);
  const max = Math.max(1, Math.floor(Number(await ctx.settings.get('tries')) || 5));
  const at = Date.now();
  let ok = 0; let again = 0; let gone = 0;
  for (const r of results) {
    const row = cleanNotice(await ctx.table(NOTICES).get(str(r.id, 80)), str(r.id, 80));
    if (!row || row.state !== 'sending') continue;
    if (r.ok === true) { const { error: _error, ...rest } = row; await save(ctx, { ...rest, state: 'sent', sentAt: at, how: str(r.how, 120) || 'axHub' }); ctx.emit('notice.sent', { id: row.id, kind: row.kind, title: row.title }); ok++; continue; }
    const error = str(r.error, 300) || 'the carrier could not send it';
    if (r.retryable !== false && row.tries < max) { await save(ctx, { ...row, state: 'queued', error }); again++; continue; }
    await save(ctx, { ...row, state: 'failed', error });
    ctx.emit('notice.failed', { id: row.id, kind: row.kind, title: row.title });
    gone++;
  }
  if (ok || gone) await trim(ctx);
  return { sent: ok, again, failed: gone, said: `${ok} sent, ${again} to try again, ${gone} not sent.` };
};

export const HELP = [
  'Phone Connect tells your phone what the builds do: a build waiting for your answer in the sandbox, a step over its time cap, a stuck step, a failure and a landing.',
  'Each one is kept as a row here and sent once, through axHub, to the phone you paired. This page shows what was sent and what was not, with why.',
  'Every kind can be switched off on its own, and all of them at once.',
  'Say "is my phone getting notices", "send a test notice to my phone", "what was sent to my phone", "stop sending landing notices to my phone" or "switch the phone notices off".',
];
const help: PluginRun = async () => ({ help: HELP, said: HELP.join(' ') });

const screen: PluginRun = async (args, ctx) => screenOf(args, ctx, await statusOf(ctx));

export const commands: PluginModule['commands'] = {
  screen, open, status, notices, test, tell, retry, clear, kinds, 'kind.on': setKind(true), 'kind.off': setKind(false), on: flip(true), off: flip(false), help, outbox, sent,
};

/* ------------------------------------------------------------------ the clock and the ears */

const clocks = new Set<ReturnType<typeof setInterval>>();

export function start(ctx: PluginContext): void {
  for (const event of HEARD) {
    ctx.on(event, (data) => {
      const t = fromEvent(event, data);
      // a listener's trouble is its own: a notice that cannot be kept (no database) is not anyone else's failure
      if (t) void notice(ctx, t).catch(() => undefined);
    });
  }
  const t = setInterval(() => { checkApprovals(ctx).catch(() => undefined); }, TICK_MS);
  (t as { unref?: () => void }).unref?.();
  clocks.add(t);
}

export function stop(): void {
  for (const t of clocks) clearInterval(t);
  clocks.clear();
}
