/**
 * Phone Connect's page, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * One page, top to bottom in the order that matters:
 *
 *   head     whether notices reach the phone, in a sentence, with Send a test, the switch, Settings and Help
 *   note     the one thing that stands in the way, when something does: switched off, the sandbox, the carrier on
 *            the VPS not asking, the last notice not getting through
 *   facts    the switch, the carrier's last check-in and the hub tool it sends with, waiting, sent in the last day
 *   grid     the notices, newest first: what it said, whether it was sent (a word, never a colour alone), when, and
 *            why not when it was not; one that was not sent can be sent again
 *   grid     what goes to the phone: every kind with On or Off and its switch
 *
 * Every press is one of the shell's registered commands. A narrow window (a phone) gets the same page with fewer
 * columns.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';
import { PLUGIN, STATE_LABELS, STATUS_LABELS, ago, type Notice, type Rec, type Status } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${PLUGIN}`;
export const PAGE_ASSET = 'page:phone-connect.screen';
const REFRESH_BUSY = 5;
const REFRESH_IDLE = 30;
const SHOWN = 40;

const TONES: Record<string, string> = { off: 'muted', sandbox: 'muted', silent: 'danger', failing: 'danger', waiting: 'accent', ready: 'success' };
const NOTICE_TONES: Record<string, string> = { queued: 'accent', sending: 'accent', sent: 'success', failed: 'danger' };
const cut = (v: unknown, n: number): string => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const act = (id: string, label: string, command: string, args: Rec = {}, more: Rec = {}): Rec => ({ id, label, command: `${PLUGIN}.${command}`, ...(Object.keys(args).length ? { args } : {}), ...more });

function notes(st: Status, at: number): Rec[] {
  if (st.state === 'sandbox') return [{ kind: 'note', id: 'sandbox', tone: 'muted', title: 'The sandbox tells the phone nothing', text: 'This is a test copy of the console. Notices come from the live console only, so nothing is sent twice.' }];
  if (st.state === 'off') return [{ kind: 'note', id: 'off', tone: 'warning', title: 'Phone notices are off', text: 'Nothing is sent, and nothing is kept to send later: an approval, a stuck step or a failure shows in the console only.', actions: [act('on', 'Switch on', 'on', {}, { tone: 'primary', say: true })] }];
  const out: Rec[] = [];
  if (st.state === 'silent') {
    out.push({ kind: 'note', id: 'silent', tone: 'danger', title: 'Nothing is reaching the phone',
      text: `${st.carrier ? `The carrier on the VPS last asked for notices ${ago(at - st.carrier.at)}.` : 'The carrier on the VPS has never asked for notices.'} It runs from /etc/cron.d/devconsole-phone; run deploy/install-devconsole.sh on the VPS to put it back. Notices wait here meanwhile, and one older than six hours is not sent late.` });
  }
  const last = st.notices.find((n) => n.state === 'sent' || n.state === 'failed');
  if (st.state === 'failing' && last) {
    out.push({ kind: 'note', id: 'failing', tone: 'danger', title: 'The last notice did not get through', text: `${cut((last.error || 'No reason was given').replace(/[.\s]+$/, ''), 400)}. Once that is put right, send them again.`,
      actions: [act('retry', 'Send again', 'retry', {}, { tone: 'primary', say: true, hint: 'Sends every notice that was not sent' })] });
  }
  return out;
}

const when = (n: Notice, at: number): string => (n.state === 'sent' && n.sentAt ? `sent ${ago(at - n.sentAt)}` : ago(at - n.at));

export function screenOf(args: Record<string, unknown>, ctx: PluginContext, st: Status): Rec {
  const engine = ctx.engines.get('page');
  const narrow = engine.pageNarrow(Number(args.width));
  const at = Date.now();
  const usable = st.on && !st.sandbox;
  const chip = { label: st.label, tone: TONES[st.state] ?? '' };

  const facts: Rec[] = [
    { label: 'Phone notices', value: st.sandbox ? 'Off in the sandbox' : st.on ? 'On' : 'Off', chip },
    { label: 'Carrier on the VPS', value: st.carrier ? `Asked ${ago(at - st.carrier.at)}${st.carrier.host ? ` from ${st.carrier.host}` : ''}` : 'Has not asked yet' },
    { label: 'Sent with', value: st.carrier?.tool ? `axHub: ${st.carrier.tool}${st.carrier.note ? ` (${cut(st.carrier.note, 120)})` : ''}` : 'Not known until the carrier asks' },
    { label: 'Waiting', value: st.queued ? `${st.queued} on the way` : 'Nothing' },
    { label: 'Sent in the last day', value: String(st.sentToday) },
    ...(st.failed ? [{ label: 'Not sent', value: String(st.failed), chip: { label: 'Needs a look', tone: 'danger' } }] : []),
  ];

  const kindGrid: Rec = {
    kind: 'grid', id: 'kinds', label: 'What goes to the phone',
    columns: [{ id: 'kind', label: narrow ? 'Notice' : 'Notice, and when it is sent', size: 'main' }, { id: 'on', label: 'State', size: 'narrow' }],
    rows: st.kinds.map((k) => ({
      id: `kind-${k.id}`,
      cells: [{ text: k.label, sub: k.about }, { chip: { label: k.on ? 'On' : 'Off', tone: k.on ? 'success' : 'muted' } }],
      menu: [k.on
        ? act(`off-${k.id}`, `Stop sending ${k.label.toLowerCase()}`, 'kind.off', { kind: k.id }, { say: true })
        : act(`on-${k.id}`, `Send ${k.label.toLowerCase()}`, 'kind.on', { kind: k.id }, { say: true })],
    })),
    // (the kinds are the plugin's own list and never empty; the words are there so the list is never drawn blank)
    empty: { kind: 'state', state: 'empty', title: 'No kinds of notice yet', text: 'The kinds of notice that can go to the phone show here, each with its switch.' },
  };

  const shown = st.notices.slice(0, SHOWN);
  const noticeGrid: Rec = {
    kind: 'grid', id: 'notices', label: 'Notices',
    columns: narrow ? [{ id: 'what', label: 'Notice', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }]
      : [{ id: 'what', label: 'Notice', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'when', label: 'When', size: 'narrow' }],
    ...(st.notices.length > shown.length ? { count: `The newest ${shown.length} of ${st.notices.length}` } : {}),
    rows: shown.map((n) => {
      const reason = (n.error || 'no reason given').replace(/[.\s]+$/, '');
      const why = n.state === 'failed' ? ` Not sent: ${reason}.` : n.state === 'queued' && n.error ? ` Trying again (${n.tries} so far): ${reason}.` : '';
      const sub = cut(`${n.body}${why}${narrow ? ` · ${when(n, at)}` : ''}`, narrow ? 400 : 600);
      const state = { chip: { label: STATE_LABELS[n.state], tone: NOTICE_TONES[n.state] ?? '' } };
      return {
        id: `notice-${n.id}`, ...(n.state === 'sending' || n.state === 'queued' ? { anim: 'running' } : {}),
        cells: narrow ? [{ text: cut(n.title, 120), sub }, state] : [{ text: cut(n.title, 200), sub }, state, { text: when(n, at) }],
        ...(n.state === 'failed' && usable ? { menu: [act(`retry-${n.id}`, 'Send it again', 'retry', { id: n.id }, { say: true })] } : {}),
      };
    }),
    empty: { kind: 'state', state: 'empty', title: 'Nothing has been sent yet', text: usable ? 'A build waiting for your answer, a step over its time cap, a stuck step, a failure or a landing shows here the moment it happens. Send a test to see one arrive.' : 'Nothing is sent while phone notices are off.',
      ...(usable ? { actions: [act('test-empty', 'Send a test', 'test', {}, { say: true })] } : {}) },
  };

  // one sentence in the head: what stands in the way has its own note right under it, with what to do
  const headline = st.state === 'failing' ? `The last notice did not reach the phone. ${st.failed} not sent${st.queued ? `, ${st.queued} waiting` : ''}.`
    : st.state === 'silent' ? `Nothing is reaching the phone${st.queued ? `: ${st.queued} waiting` : ''}.`
      : st.said.split(' Off: ')[0]!;
  const done = st.notices.some((n) => n.state === 'sent' || n.state === 'failed');
  return {
    $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Phone Connect', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow,
    refresh: st.queued ? REFRESH_BUSY : REFRESH_IDLE,
    blocks: [
      { kind: 'head', id: 'head', title: 'Phone Connect', eyebrow: STATUS_LABELS[st.state] ?? st.label, text: cut(headline, 400),
        actions: [
          act('test', 'Send a test', 'test', {}, { tone: 'primary', say: true, hint: 'Sends one notice to the phone, to see it arrive', ...(usable ? {} : { disabled: st.sandbox ? 'The sandbox tells the phone nothing' : 'Phone notices are off' }) }),
          ...(st.sandbox ? [] : [st.on ? act('off', 'Switch off', 'off', {}, { say: true, confirm: 'Switch the phone notices off? Nothing is sent, and what is waiting is dropped. Press again to switch them off.', hint: 'Stops every notice to the phone' }) : act('on', 'Switch on', 'on', {}, { say: true })]),
          { id: 'settings', label: 'Settings', command: `${PLUGIN}.settings`, icon: 'settings', hint: 'What is sent, and how often it is tried' },
          act('help', 'Help', 'help', {}, { say: true, tone: 'quiet', hint: 'What Phone Connect does here' }),
        ] },
      ...notes(st, at),
      { kind: 'facts', id: 'facts', items: facts },
      { kind: 'section', id: 'notices', title: 'Notices', ...(st.failed ? { badge: st.failed } : {}),
        ...(done || st.failed ? { actions: [
          ...(st.failed && usable ? [act('retry-all', 'Send the unsent again', 'retry', {}, { say: true })] : []),
          ...(done ? [act('clear', 'Clear', 'clear', {}, { say: true, hint: 'Clears the sent and unsent ones from the list; the ones waiting stay' })] : []),
        ] } : {}), blocks: [noticeGrid] },
      { kind: 'section', id: 'kinds', title: 'What goes to the phone', blocks: [kindGrid] },
    ],
    dialog: null,
    said: st.said,
  };
}
