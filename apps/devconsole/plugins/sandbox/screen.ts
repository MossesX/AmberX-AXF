/**
 * The Sandbox's page, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * One page, top to bottom in the order that matters:
 *
 *   head     which console this is (the sandbox, the live one, or not known) in a word and a sentence, with Go to
 *            the sandbox, Settings and Help
 *   note     while main is not protected on GitHub: one plain line with what Brett has to do (the gate tick's row)
 *   note     a fresh test copy that is asked for or being made, with Cancel while nobody has started it
 *   section  the build waiting for an answer: what changed, the proof, its files, how many are queued behind it;
 *            Approve (asked first) and Deny with a note. Outside the sandbox the two say where a build is answered.
 *            Once he answered, the same place shows where that answer is instead of the two presses: its steps
 *            (Approved, Sent, Testing, Live; or Denied, Build told), each with a word for done, now or next, and one
 *            line saying what is happening, or why it failed. While the answer is on its way the page reads itself
 *            again every two seconds
 *   section  the test copy: what it runs, the last reset, and a fresh copy from the branch typed
 *   section  builds approved and denied, newest first; a build that changed no screen, which the gate passed without
 *            asking him, is listed there too, as "No screen changed" with where its merge is
 *   section  the resets, newest first, with Clear (asked first)
 *
 * Every press is one of the Sandbox's own registered commands, so what a tap does, voice, REST and MCP do too. A
 * narrow window (a phone) gets the same page with fewer columns.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const PLUGIN = 'sandbox';
/** Its own window on the desktop (its icon opens it), and the page in it. */
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${PLUGIN}/tab:page=${PLUGIN}`;
export const PAGE_ASSET = 'page:sandbox.status';
const REFRESH_BUSY = 5;
const REFRESH_IDLE = 30;
/** while an answer of his is on its way: as often as a page may (the gate's watch looks every two seconds too) */
const REFRESH_ANSWER = 2;
const SHOWN = 40;

export interface SandboxStatus {
  url: string;
  here: { here: 'sandbox' | 'live' | 'unknown'; domain?: string; sha?: string };
  branch: string;
  pending: Rec | null;
  last: Rec | null;
  /** every reset, newest first */
  resets: Rec[];
  review: Rec | null;
  /** the build he answered last and where that answer is (status, moving, progress), while it matters; else null */
  answer?: Rec | null;
  queued: number;
  /** every build asked, newest first */
  reviews: Rec[];
  /** what the gate tick last found about main's protection on GitHub; null = it has not said */
  protection?: { state: string; protected: boolean; line: string; since?: string } | null;
}

const cut = (v: unknown, n: number): string => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const act = (id: string, label: string, command: string, args: Rec = {}, more: Rec = {}): Rec => ({ id, label, command: `${PLUGIN}.${command}`, ...(Object.keys(args).length ? { args } : {}), ...more });

/** How long ago a moment was, in words; a stamp that is not a date is said as it is. */
export function ago(stamp: unknown, now: number): string {
  const at = Date.parse(String(stamp ?? ''));
  if (!Number.isFinite(at)) return String(stamp ?? '') || 'not known';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} days ago`;
}

/** A state as a word and a tone: never a colour alone. A state this page does not know is said as it is written. */
const RESET_STATES: Record<string, [string, string, string?]> = {
  asked: ['Asked', 'accent', 'waiting'], running: ['Being made', 'accent', 'running'], done: ['Done', 'success'], failed: ['Failed', 'danger'], cancelled: ['Cancelled', 'muted'],
};
const REVIEW_STATES: Record<string, [string, string, string?]> = {
  asked: ['Queued', 'muted', 'waiting'], building: ['On its way in', 'accent', 'building'], showing: ['Waiting for your answer', 'warning', 'waiting'],
  approved: ['Approved', 'success'], merging: ['Merging', 'accent', 'merging'], merged: ['Merged', 'success'], denied: ['Denied', 'danger'], failed: ['Failed', 'danger'], closed: ['Closed', 'muted'],
};
/** Where an answer is, as a word and a tone. */
const ANSWER_STATES: Record<string, [string, string, string?]> = {
  approved: ['Approved', 'accent', 'waiting'], sent: ['Sent', 'accent', 'merging'], testing: ['Testing', 'accent', 'ci'], live: ['Live', 'success'],
  failed: ['Failed', 'danger'], denied: ['Denied', 'danger'],
};
/** A build that changed no screen and was passed without asking him: where its merge is, as words and a tone. */
const PASSED_STATES: Record<string, [string, string, string?]> = {
  sent: ['No screen changed: sent', 'accent', 'merging'], testing: ['No screen changed: testing', 'accent', 'ci'], live: ['No screen changed: live', 'success'],
  failed: ['No screen changed: failed', 'danger'], closed: ['No screen changed: closed', 'muted'],
};
const ANSWER_TONE: Record<string, string> = { approved: 'accent', sent: 'accent', testing: 'accent', live: 'success', failed: 'danger', denied: 'warning' };
const ANSWER_TITLE: Record<string, string> = {
  approved: 'Approved', sent: 'Approved and sent', testing: 'Approved, and being tested', live: 'Live', failed: 'Failed: it did not go live', denied: 'Denied',
};

/**
 * The steps of an answer, each a name and a word (Done, Now, Next), never a colour alone. An approval goes Approved,
 * Sent, Testing, Live; one that failed ends in Failed where it stopped. A denial goes Denied, Build told.
 */
function stepsOf(a: Rec): Rec[] {
  const step = (id: string, label: string, at: 'done' | 'now' | 'next' | 'failed', anim?: string): Rec => ({
    id, label, text: at === 'done' ? 'Done' : at === 'now' ? 'Now' : at === 'failed' ? 'It stopped here' : 'Next',
    tone: at === 'done' ? 'success' : at === 'now' ? 'accent' : at === 'failed' ? 'danger' : 'muted', ...(at === 'now' && anim ? { anim } : {}),
  });
  if (a.status === 'denied') return [step('denied', 'Denied', 'done'), step('told', 'Build told', a.moving ? 'now' : 'done', 'waiting')];
  if (a.status === 'failed') return [step('approved', 'Approved', 'done'), step('failed', 'Failed', 'failed')];
  // his approval is taken at once; what is happening now is the step after the last one finished
  const now = a.status === 'approved' ? 1 : a.status === 'live' ? 4 : 2;
  const steps: Array<[string, string, string]> = [['approved', 'Approved', ''], ['sent', 'Sent', 'waiting'], ['testing', 'Testing', 'ci'], ['live', 'Live', '']];
  return steps.map(([id, label, anim], i) => {
    const s = step(id, label, i < now ? 'done' : i === now ? 'now' : 'next', anim);
    return a.status === 'sent' && i === now ? { ...s, text: 'Starting' } : s;
  });
}

const chipOf = (table: Record<string, [string, string, string?]>, state: unknown): Rec => {
  const [label, tone, anim] = table[String(state)] ?? [cut(String(state || 'Not known').replace(/^./, (c) => c.toUpperCase()), 40), ''];
  return { label, ...(tone ? { tone } : {}), ...(anim ? { anim } : {}) };
};

export function screenOf(args: Record<string, unknown>, ctx: PluginContext, st: SandboxStatus): Rec {
  const engine = ctx.engines.get('page');
  const narrow = engine.pageNarrow(Number(args.width));
  const now = Date.now();
  const inSandbox = st.here.here === 'sandbox';
  const elsewhere = inSandbox ? '' : `A build is approved or denied in the sandbox, where it runs. Go to the sandbox first.`;
  const go = act('visit', 'Go to the sandbox', 'visit', {}, { icon: 'package', hint: `Opens ${st.url} in a new tab`, say: true });

  /* ---------------- the build waiting for an answer ---------------- */

  const r = st.review;
  const more = st.queued ? `${st.queued} more ${st.queued === 1 ? 'build is' : 'builds are'} queued behind it.` : '';
  const a = st.answer && ANSWER_STATES[String(st.answer.status)] ? st.answer : null;
  const answerName = a ? cut(a.title || `Pull request ${a.pr}`, 200) : '';
  // with a build waiting as well, his last answer is one line above it; alone, it is shown whole
  const answerLine: Rec | null = a ? { kind: 'note', id: 'answer-line', tone: ANSWER_TONE[a.status], title: r ? `${answerName}: ${ANSWER_TITLE[a.status].replace(/^./, (c: string) => c.toLowerCase())}` : ANSWER_TITLE[a.status], text: cut(a.progress, 700) } : null;
  const answerBlocks: Rec[] = a && !r ? [
    { kind: 'badges', id: 'answer-steps', label: 'Where your answer is', items: stepsOf(a) },
    answerLine as Rec,
    { kind: 'facts', id: 'answer-facts', items: [
      { label: 'Build', value: answerName, chip: chipOf(ANSWER_STATES, a.status) },
      { label: 'Pull request', value: `#${a.pr}, from ${cut(a.branch, 100)}` },
      { label: 'Commit', value: String(a.sha) },
      { label: 'Your answer', value: `${a.answer === 'denied' ? 'Denied' : 'Approved'} ${ago(a.answeredAt, now)}${a.answer === 'denied' && a.note ? `. You said: ${cut(a.note, 300)}` : ''}` },
      ...(st.queued ? [{ label: 'Queued', value: `${st.queued} ${st.queued === 1 ? 'build is' : 'builds are'} on the way into the sandbox behind it. Nothing is ready for an answer yet.` }] : []),
    ] },
  ] : [];
  const reviewBlocks: Rec[] = answerBlocks.length ? answerBlocks : r ? [
    ...(answerLine ? [answerLine] : []),
    { kind: 'facts', id: 'review-facts', items: [
      { label: 'Build', value: cut(r.title || `Pull request ${r.pr}`, 200), chip: chipOf(REVIEW_STATES, r.state) },
      { label: 'Pull request', value: `#${r.pr}, from ${cut(r.branch, 100)}` },
      { label: 'Commit', value: String(r.sha) },
      ...(r.round > 1 ? [{ label: 'Version', value: `${r.round}${r.after ? `, after you said: ${cut(r.after, 300)}` : ''}` }] : []),
      ...(r.changed ? [{ label: 'What changed', value: cut(r.changed, 600) }] : []),
      ...(r.look ? [{ label: 'What to look at', value: cut(r.look, 400) }] : []),
      ...(r.proof ? [{ label: 'Proof it works', value: cut(r.proof, 400) }] : []),
      ...(r.files?.count ? [{ label: 'Files', value: `${r.files.count}: ${cut((r.files.names ?? []).join(', '), 400)}` }] : []),
      ...(st.queued ? [{ label: 'Queued', value: more }] : []),
    ] },
    ...(inSandbox ? [] : [{ kind: 'note', id: 'answer-elsewhere', tone: 'muted', text: elsewhere, actions: [go] }]),
    { kind: 'form', id: 'answer', label: 'Your answer',
      fields: [{ id: 'note', kind: 'area', label: 'Why it is denied (optional)', arg: 'note', rows: 2, max: 300, wide: true, placeholder: 'What should be different in the next version', ...(inSandbox ? {} : { disabled: elsewhere }) }],
      actions: [
        act('approve', 'Approve', 'approve', {}, { tone: 'primary', say: true, hint: 'This exact commit merges and goes live',
          confirm: `Approve ${cut(r.title || `pull request ${r.pr}`, 80)}? Commit ${r.sha} merges as it is and goes live.`, ...(inSandbox ? {} : { disabled: elsewhere }) }),
        act('deny', 'Deny', 'deny', {}, { tone: 'danger', say: true, fields: ['note'], hint: 'It does not merge; a different version comes back here', ...(inSandbox ? {} : { disabled: elsewhere }) }),
      ] },
  ] : [{
    kind: 'state', id: 'no-review', state: 'empty', title: st.queued ? 'Nothing is ready for an answer yet' : 'No build is waiting for your answer',
    text: st.queued
      ? `${st.queued} ${st.queued === 1 ? 'build is' : 'builds are'} on the way into the sandbox, one at a time. The first shows here as soon as it runs.`
      : 'Only a build that changes a screen waits for you here. When one is ready it shows with what changed and the proof it works, and your phone is told. A build that changes nothing on screen merges by itself once its tests are green.',
  }];

  /* ---------------- the test copy ---------------- */

  const p = st.pending;
  const copyFacts: Rec[] = [
    { label: 'This console', value: inSandbox ? 'The sandbox' : st.here.here === 'live' ? 'The live console' : 'Not known', ...(st.here.domain ? { chip: { label: st.here.domain, tone: 'muted' } } : {}) },
    { label: 'It runs commit', value: st.here.sha ?? 'Not known' },
    { label: 'Fresh copies come from', value: st.branch },
    { label: 'Last reset', value: st.last ? `From ${cut(st.last.branch, 100)}, ${ago(st.last.doneAt || st.last.askedAt, now)}${st.last.sha ? `, at commit ${st.last.sha}` : ''}${st.last.note ? `. ${cut(st.last.note, 200)}` : ''}` : 'None yet', ...(st.last ? { chip: chipOf(RESET_STATES, st.last.state) } : {}) },
  ];
  const resetForm: Rec = {
    kind: 'form', id: 'reset', label: 'Make a fresh test copy', inline: !narrow,
    fields: [{ id: 'branch', kind: 'text', label: 'Copy from branch', arg: 'branch', value: st.branch, max: 100, hint: 'A branch of the repo. Left as it is, the copy comes from the branch in Settings.', ...(p ? { disabled: 'A fresh copy is already on its way' } : {}) }],
    actions: [act('reset', 'Make a fresh test copy', 'reset', {}, { say: true, fields: ['branch'], hint: 'The sandbox is made again from that branch; whatever was tried in it is gone',
      confirm: 'Make the sandbox again from this branch? Everything tried in it is gone, and a build waiting there is put back afterwards.', ...(p ? { disabled: 'A fresh copy is already on its way' } : {}) })],
  };

  /* ---------------- the two histories ---------------- */

  const answered = st.reviews.slice(0, SHOWN);
  const reviewsGrid: Rec = {
    kind: 'grid', id: 'reviews', label: 'Builds approved and denied',
    columns: narrow ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'state', label: 'Answer', size: 'narrow' }]
      : [{ id: 'build', label: 'Build', size: 'main' }, { id: 'state', label: 'Answer', size: 'narrow' }, { id: 'when', label: 'When', size: 'narrow' }],
    ...(st.reviews.length > answered.length ? { count: `The newest ${answered.length} of ${st.reviews.length}` } : {}),
    rows: answered.map((v) => {
      const when = ago(v.answeredAt || v.passedAt || v.askedAt, now);
      const sub = cut(`#${v.pr} · ${v.sha}${v.round > 1 ? ` · version ${v.round}` : ''}${v.noScreen ? ` · Not asked: it changed no screen${v.passed === 'failed' && v.note ? ` · ${v.note}` : ''}` : v.answer === 'denied' && v.note ? ` · You said: ${v.note}` : v.status === 'failed' && v.progress ? ` · ${v.progress}` : !v.answer && v.note ? ` · ${v.note}` : ''}${narrow ? ` · ${when}` : ''}`, narrow ? 300 : 500);
      // an answered build says where its answer is (Sent, Testing, Live, Failed), not the row's own state
      const state = { chip: v.noScreen && PASSED_STATES[v.passed] ? chipOf(PASSED_STATES, v.passed) : v.status && ANSWER_STATES[v.status] ? chipOf(ANSWER_STATES, v.status) : chipOf(REVIEW_STATES, v.state) };
      const title = { text: cut(v.title || `Pull request ${v.pr}`, narrow ? 120 : 200), sub };
      return { id: `review-${v.id}`, cells: narrow ? [title, state] : [title, state, { text: when }] };
    }),
    empty: { kind: 'state', state: 'empty', title: 'No build has been asked yet', text: 'Every build that reaches the sandbox is listed here with your answer. A build that changed no screen is listed too: it did not wait for you.' },
  };

  const resets = st.resets.slice(0, SHOWN);
  const finished = st.resets.some((x) => !['asked', 'running'].includes(String(x.state)));
  const historyGrid: Rec = {
    kind: 'grid', id: 'history', label: 'Sandbox history',
    columns: narrow ? [{ id: 'branch', label: 'Fresh copy', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }]
      : [{ id: 'branch', label: 'Fresh copy', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'when', label: 'Asked', size: 'narrow' }],
    ...(st.resets.length > resets.length ? { count: `The newest ${resets.length} of ${st.resets.length}` } : {}),
    rows: resets.map((x) => {
      const when = ago(x.askedAt, now);
      const sub = cut(`Asked from ${x.from === 'sandbox' ? 'the sandbox' : x.from === 'live' ? 'the live console' : 'a console'}${x.sha ? ` · commit ${x.sha}` : ''}${x.note ? ` · ${x.note}` : ''}${narrow ? ` · ${when}` : ''}`, narrow ? 300 : 500);
      const state = { chip: chipOf(RESET_STATES, x.state) };
      const title = { text: `From ${cut(x.branch, 100)}`, sub };
      return {
        id: `reset-${x.id}`, ...(x.state === 'running' ? { anim: 'running' } : {}), cells: narrow ? [title, state] : [title, state, { text: when }],
        ...(x.state === 'asked' ? { menu: [act(`cancel-${x.id}`, 'Cancel this reset', 'cancel', {}, { say: true })] } : {}),
      };
    }),
    empty: { kind: 'state', state: 'empty', title: 'The sandbox has not been reset yet', text: 'A fresh test copy that is asked for shows here, with what came of it.' },
  };

  const title = inSandbox ? 'This is the sandbox' : st.here.here === 'live' ? 'This is the live console' : 'This console does not say which it is';
  const text = inSandbox
    ? 'A test copy of the repo with its own database. Nothing done here touches anything live.'
    : `The sandbox is at ${st.url.replace(/^https:\/\//, '')}: a test copy of the repo with its own database. Nothing done there touches anything live.`;
  const open = st.protection && !st.protection.protected ? st.protection : null;
  const said = `${open ? `${open.line} ` : ''}${title}. ${r ? `${cut(r.title || `Pull request ${r.pr}`, 120)} is waiting for your answer.` : a ? `${answerName}: ${ANSWER_TITLE[a.status].replace(/^./, (c: string) => c.toLowerCase())}. ${cut(a.progress, 300)}` : st.queued ? `${st.queued} ${st.queued === 1 ? 'build is' : 'builds are'} on the way into the sandbox.` : 'No build is waiting for your answer.'}${p ? ` A fresh copy from ${p.branch} is ${p.state === 'running' ? 'being made' : 'asked for'}.` : ''}`;

  return {
    $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Sandbox', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow,
    // an answer that stands failed can still move (CI started again), so it is looked at as often as a waiting build
    refresh: a?.moving ? REFRESH_ANSWER : p || r || a || st.queued ? REFRESH_BUSY : REFRESH_IDLE,
    blocks: [
      { kind: 'head', id: 'head', title: 'Sandbox', eyebrow: title, text,
        actions: [
          ...(inSandbox ? [] : [{ ...go, tone: 'primary' }]),
          { id: 'settings', label: 'Settings', command: `${PLUGIN}.settings`, icon: 'settings', hint: 'The branch fresh copies come from, and how much history is kept' },
          act('help', 'Help', 'help', {}, { say: true, tone: 'quiet', hint: 'What the sandbox is and how a build is approved' }),
        ] },
      ...(open ? [{ kind: 'note', id: 'not-protected', tone: 'warning', title: open.state === 'off' ? 'Main is not protected: its rules are switched off' : 'Main is not protected yet',
        text: `${cut(open.line, 700)}${open.since ? ` Found ${ago(open.since, now)}.` : ''}` }] : []),
      ...(p ? [{ kind: 'note', id: 'pending', tone: 'accent', title: p.state === 'running' ? `A fresh test copy from ${cut(p.branch, 100)} is being made` : `A fresh test copy from ${cut(p.branch, 100)} is asked for`,
        text: p.state === 'running' ? 'The sandbox is being made again and comes back by itself in a few minutes. It can no longer be cancelled.' : `Asked ${ago(p.askedAt, now)}. The VPS starts it within five minutes; until then it can be cancelled.`,
        ...(p.state === 'asked' ? { actions: [act('cancel', 'Cancel the reset', 'cancel', {}, { say: true })] } : {}) }] : []),
      { kind: 'section', id: 'review', title: a && !r ? 'Your answer' : 'Build waiting for your answer', ...(r ? { badge: 1 + st.queued } : {}), blocks: reviewBlocks },
      { kind: 'section', id: 'copy', title: 'The test copy', blocks: [{ kind: 'facts', id: 'copy-facts', items: copyFacts }, resetForm] },
      { kind: 'section', id: 'reviews', title: 'Builds approved and denied', blocks: [reviewsGrid] },
      { kind: 'section', id: 'history', title: 'Fresh test copies',
        ...(finished ? { actions: [act('clear', 'Clear', 'clear', {}, { say: true, hint: 'Forgets the finished resets; one that is waiting stays', confirm: 'Clear the finished resets from the list?' })] } : {}),
        blocks: [historyGrid] },
    ],
    dialog: null,
    said,
  };
}
