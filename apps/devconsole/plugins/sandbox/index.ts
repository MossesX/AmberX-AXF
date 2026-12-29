/**
 * The Sandbox plugin (amberx-plugin@1) of the Dev Console app.
 *
 * The sandbox is a second Dev Console at sandbox.amberxai.com: the same image, built from a test copy of the repo
 * (a clone on the VPS that can never push), with its own container, its own database and nothing else in common
 * with the live one. Whatever is tried in it touches nothing live.
 *
 * This plugin is how it is driven from inside either Dev Console, by a tap or by voice:
 *
 *   open     where the sandbox is, whether this Dev Console is the sandbox or the live one, what the test copy runs,
 *            and the reset waiting or last done
 *   where    is this the sandbox (asked of the host's `amberx.host` command)
 *   reset    ask for a fresh test copy (from the branch in its settings, or the one named): a row in its `requests`
 *            table on axHub. The VPS's 5-minute sandbox tick (`deploy/install-sandbox.sh --tick`) picks it up,
 *            makes the copy again from that branch and rebuilds the sandbox, then writes back what happened
 *   cancel   take back a reset nobody has started yet
 *   history  every reset asked, and what came of it
 *   clear    forget the finished ones
 *
 * And it is where Brett approves or denies a build that changes a screen before it merges (sandbox-review@1). Every
 * open pull request into main gets a row in its `reviews` table, written by the VPS's gate tick
 * (`deploy/sandbox-gate.mjs`). The tick judges each build from the files it really changes. One that changes a screen
 * (or that it cannot tell about) is put in the sandbox from its own branch, one at a time, and waits for his answer.
 * One that changes nothing on screen is not put in the sandbox and does not wait: the tick passes it (`send:
 * 'noscreen'`), it merges by itself once CI is green, and it is listed in the history as "No screen changed".
 *
 *   waiting  the build in the sandbox now: what changed in plain words, the proof it works, and how many are queued
 *   approve  yes to the build that is showing. Only in the sandbox, and only while the sandbox runs that exact
 *            commit. The tick then tells GitHub (a signed answer) and merges that commit
 *   deny     no, with an optional note. The build makes a different version (a new commit), which comes back here
 *   reviews  every build asked, and what he said
 *
 * Once he answered, the page and `waiting` say where that answer is, from the same row as the gate moves it on:
 * approved (written, being sent), sent (GitHub has it, CI asked for), testing (CI runs), live (merged), or failed with
 * why; a denial is being told to the build, then told. The page reads itself again every two seconds while the answer
 * is on its way, so nothing has to be reloaded. An answer is taken once: a second press of the same answer on the same
 * commit writes nothing and says where the first one is, and the other answer is refused.
 *
 * The plugin only writes his answer into the row; it merges nothing and reaches nothing outside its table.
 *
 * While main is not protected on GitHub (the server's token may not manage repository rules yet), the gate tick
 * writes one row into its `gate` table (id `main`): one plain line with what Brett has to do. The page shows it at
 * the top, `open` and `waiting` say it, and `protected` answers "is main protected". Once main is protected the row
 * says so and the line goes away. The plugin only reads that row.
 *
 * It has a page of its own (`screen`, a page@1 document: `screen.ts`) and its own icon and window on the desktop
 * (`"desktop": true`): everything above is a press on that page, and `visit` opens the sandbox in a new tab.
 *
 * It stores nothing by itself (its rows and settings are on axHub) and imports nothing: the contract's types only.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { screenOf } from './screen';

const SANDBOX_URL = 'https://sandbox.amberxai.com';
const TABLE = 'requests';
/** A branch the VPS may copy from: what git allows, minus anything a shell could read as more than a name. */
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const OPEN_STATES = Object.freeze(['asked', 'running']);

interface ResetRow { kind: 'reset'; branch: string; state: string; askedAt: string; from: string; note?: string; sha?: string; doneAt?: string }
interface Here { here: 'sandbox' | 'live' | 'unknown'; domain?: string; sha?: string }

const REVIEWS = 'reviews';
/** The gate tick's one row about main's protection on GitHub (`deploy/sandbox-gate.mjs`: NOTE_TABLE, NOTE_ID). */
const GATE = 'gate';
const GATE_ROW = 'main';
const LINE_MAX = 700;
const NOTE_MAX = 300;

interface ReviewRow {
  kind: 'review'; pr: number; branch: string; sha: string; state: string; askedAt: string; round: number; title: string;
  url?: string; changed?: string; look?: string; proof?: string; screens?: boolean; files?: { count: number; names: string[] };
  after?: string; note?: string; answeredAt?: string; shownAt?: string; doneAt?: string; mergedSha?: string;
  /** the gate's: where a send is (sent, testing, live, failed), a denial that was told, a send he took back */
  stage?: string; told?: boolean; back?: unknown;
  /** the gate's: `noscreen` = it changed no screen, so the gate passed it without asking him, and when it did */
  send?: string; passedAt?: string;
}

/** Where an answer of his is: one word, whether it is still on its way, and one plain line (why, when it failed). */
export type AnswerStatus = 'approved' | 'sent' | 'testing' | 'live' | 'failed' | 'denied';
export interface Progress { status: AnswerStatus; answer: 'approved' | 'denied'; moving: boolean; line: string }
/** A finished answer stays on the page this long, so "live" is seen by whoever looked away. */
const RECENT_MS = 30 * 60 * 1000;
/** The gate starts its lines with the stage's word; the page says the word itself, once. */
const STAGE_WORD = /^(?:Sent|Testing|Live|Failed):\s*/;

/**
 * Where an answered build is, read off its row as the gate left it. A row he has not answered has none. A state the
 * page does not know is not guessed at.
 */
export function progressOf(row: ReviewRow): Progress | null {
  if (!row.answeredAt) return null;
  const gate = String(row.note ?? '').replace(/\s+/g, ' ').trim().replace(STAGE_WORD, '').slice(0, LINE_MAX);
  const end = (line: string) => (/[.!?]$/.test(line) ? line : `${line}.`);
  switch (row.state) {
    case 'approved':
      return { status: 'approved', answer: 'approved', moving: true, line: row.back ? 'You took it back before it was live; the build is being told.' : 'Your approval is saved and is being sent to GitHub now.' };
    case 'merging':
      if (row.stage === 'failed') return { status: 'failed', answer: 'approved', moving: false, line: end(gate || 'It did not merge') };
      if (row.stage === 'testing') return { status: 'testing', answer: 'approved', moving: true, line: end(gate || 'CI is running on this commit; it goes live when CI is green') };
      return { status: 'sent', answer: 'approved', moving: true, line: end(gate || 'CI is asked for on this commit; nothing merges until it is green') };
    case 'merged':
      return { status: 'live', answer: 'approved', moving: false, line: end(gate || 'Merged into main; the live console picks it up within minutes') };
    case 'closed':
      return { status: 'failed', answer: 'approved', moving: false, line: end(gate || 'The pull request was closed before it merged') };
    case 'denied':
      if (row.stage === 'failed') return { status: 'failed', answer: 'approved', moving: false, line: end(gate || 'Taken back before it was live') };
      return { status: 'denied', answer: 'denied', moving: row.told !== true, line: row.told === true
        ? 'The build was told. It does not merge; a different version comes back here and asks again.'
        : 'The build is being told now. It does not merge; a different version comes back here and asks again.' };
    default:
      return null;
  }
}

/** The gate's mark on a row it passed without asking him, because the build changed no screen. */
const NO_SCREEN = 'noscreen';
/** Where a no-screen build is on its way into main: one word, read off the row as the gate left it. */
export type PassedStatus = 'sent' | 'testing' | 'live' | 'failed' | 'closed';
export function passedOf(row: Pick<ReviewRow, 'state' | 'stage'>): PassedStatus {
  if (row.state === 'merged') return 'live';
  if (row.state === 'closed') return 'closed';
  if (row.stage === 'failed' || row.state === 'denied' || row.state === 'failed') return 'failed';
  return row.stage === 'testing' ? 'testing' : 'sent';
}

export interface Protection { state: 'protected' | 'open' | 'off'; protected: boolean; line: string; since?: string }

/**
 * What the gate tick last wrote about main's protection, or null when it has written nothing yet (then nothing is
 * claimed either way). Only a row in the gate's own shape counts; its line is shown as plain text.
 */
async function protectionOf(ctx: PluginContext): Promise<Protection | null> {
  const row = (await ctx.table(GATE).get(GATE_ROW)) as Record<string, unknown> | null;
  if (!row || typeof row !== 'object' || row.$axf !== 'sandbox-gate-note@1') return null;
  const state = row.state === 'protected' || row.state === 'off' ? row.state : 'open';
  const line = String(row.line ?? '').replace(/\s+/g, ' ').trim().slice(0, LINE_MAX);
  if (!line) return null;
  return { state, protected: state === 'protected', line, ...(typeof row.since === 'string' && row.since ? { since: row.since } : {}) };
}
/** The line to add to what is said, only while main is not protected. */
const warn = (p: Protection | null) => (p && !p.protected ? ` ${p.line}` : '');

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Which Dev Console this is, as its host says. A host without the command is "unknown", never an error. */
async function hereOf(ctx: PluginContext): Promise<Here> {
  const r = await ctx.run('amberx.host');
  if (!r.ok) return { here: 'unknown' };
  const sha = typeof r.sha === 'string' && r.sha ? r.sha.slice(0, 12) : undefined;
  const domain = typeof r.domain === 'string' && r.domain ? r.domain : undefined;
  return { here: r.sandbox === true ? 'sandbox' : 'live', ...(domain ? { domain } : {}), ...(sha ? { sha } : {}) };
}

/** Every reset row, oldest first (ids are zero-padded, so they sort in order). */
async function rowsOf(ctx: PluginContext): Promise<Array<ResetRow & { id: string }>> {
  const table = ctx.table(TABLE);
  const out: Array<ResetRow & { id: string }> = [];
  for (const id of [...(await table.rows())].sort()) {
    const row = (await table.get(id)) as Partial<ResetRow> | null;
    if (!row || typeof row !== 'object') continue;
    out.push({
      id, kind: 'reset', branch: String(row.branch ?? ''), state: String(row.state ?? 'asked'), askedAt: String(row.askedAt ?? ''),
      from: String(row.from ?? 'unknown'),
      ...(row.note ? { note: String(row.note) } : {}), ...(row.sha ? { sha: String(row.sha) } : {}), ...(row.doneAt ? { doneAt: String(row.doneAt) } : {}),
    });
  }
  return out;
}

const pendingOf = (rows: ReadonlyArray<ResetRow & { id: string }>) => rows.find((r) => OPEN_STATES.includes(r.state)) ?? null;
const lastDoneOf = (rows: ReadonlyArray<ResetRow & { id: string }>) => [...rows].reverse().find((r) => !OPEN_STATES.includes(r.state)) ?? null;

/** Forget the oldest finished rows beyond the number the settings keep. */
async function trim(ctx: PluginContext): Promise<number> {
  const keep = Math.max(1, Math.floor(Number(await ctx.settings.get('keep')) || 1));
  const done = (await rowsOf(ctx)).filter((r) => !OPEN_STATES.includes(r.state));
  const drop = done.slice(0, Math.max(0, done.length - keep));
  for (const r of drop) await ctx.table(TABLE).delete(r.id);
  return drop.length;
}

/** Every review row, oldest first, as stored (the tick's fields are kept as they are when an answer is written). */
async function reviewsOf(ctx: PluginContext): Promise<Array<{ id: string; row: ReviewRow }>> {
  const table = ctx.table(REVIEWS);
  const out: Array<{ id: string; row: ReviewRow }> = [];
  for (const id of await table.rows()) {
    const row = (await table.get(id)) as Partial<ReviewRow> | null;
    if (!row || typeof row !== 'object' || typeof row.sha !== 'string' || typeof row.pr !== 'number') continue;
    out.push({ id, row: { ...row, state: String(row.state ?? 'asked'), askedAt: String(row.askedAt ?? '') } as ReviewRow });
  }
  return out.sort((a, b) => a.row.askedAt.localeCompare(b.row.askedAt) || a.id.localeCompare(b.id));
}

/** A review as it is shown and said: no more than Brett needs to decide. */
const shown = ({ id, row }: { id: string; row: ReviewRow }) => ({
  id, pr: row.pr, branch: row.branch, sha: row.sha.slice(0, 12), state: row.state, round: row.round ?? 1, title: row.title ?? '',
  ...(row.url ? { url: row.url } : {}), ...(row.after ? { after: row.after } : {}), ...(row.look ? { look: row.look } : {}),
  ...(row.changed ? { changed: row.changed } : {}), ...(row.proof ? { proof: row.proof } : {}), ...(row.files ? { files: row.files } : {}),
  ...(row.note ? { note: row.note } : {}), ...(row.answeredAt ? { answeredAt: row.answeredAt } : {}), ...(row.mergedSha ? { mergedSha: row.mergedSha.slice(0, 12) } : {}),
  ...(row.doneAt ? { doneAt: row.doneAt } : {}),
  // a build that changed no screen: the gate passed it without asking him; where its merge is, from the same row
  ...(row.send === NO_SCREEN ? { noScreen: true, passed: passedOf(row), ...(row.passedAt ? { passedAt: row.passedAt } : {}) } : {}),
  ...((p) => (p ? { status: p.status, answer: p.answer, moving: p.moving, progress: p.line } : {}))(progressOf(row)),
});

/** The build he answered last, whatever came of it. */
function lastAnswerOf(all: ReadonlyArray<{ id: string; row: ReviewRow }>): { id: string; row: ReviewRow; progress: Progress } | null {
  let last: { id: string; row: ReviewRow; progress: Progress } | null = null;
  for (const r of all) {
    const progress = progressOf(r.row);
    if (progress && (!last || String(r.row.answeredAt) >= String(last.row.answeredAt))) last = { ...r, progress };
  }
  return last;
}

/**
 * The answer the page shows: his last one while it is on its way, while it stands failed and unmerged, and for half
 * an hour after it finished.
 */
function answerOf(all: ReadonlyArray<{ id: string; row: ReviewRow }>, now = Date.now()): ReturnType<typeof shown> | null {
  const last = lastAnswerOf(all);
  if (!last) return null;
  const at = Date.parse(String(last.row.doneAt || last.row.answeredAt));
  const open = last.progress.moving || (last.row.state === 'merging' && last.progress.status === 'failed');
  return open || (Number.isFinite(at) && now - at < RECENT_MS) ? shown(last) : null;
}

/** His answer in one sentence, for what is said. */
const answerSaid = (a: ReturnType<typeof shown> | null): string => {
  if (!a || !('status' in a)) return '';
  const what = a.title || `Pull request ${a.pr}`;
  const word: Record<AnswerStatus, string> = { approved: 'is approved', sent: 'is approved and sent', testing: 'is approved and being tested', live: 'is live', failed: 'failed', denied: 'is denied' };
  return `${what} ${word[a.status as AnswerStatus]}. ${a.progress}`;
};

/** The build waiting on Brett and how many are behind it. */
async function waitingOf(ctx: PluginContext) {
  const all = await reviewsOf(ctx);
  const showing = all.find((r) => r.row.state === 'showing') ?? null;
  return { showing, queued: all.filter((r) => r.row.state === 'asked' || r.row.state === 'building').length, all, answer: answerOf(all) };
}

/** One answer is written at a time: a second press waits for the first, then finds the build already answered. */
let turn: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(job: () => Promise<T>): Promise<T> => {
  const mine = turn.then(job, job);
  turn = mine.catch(() => undefined);
  return mine;
};

/**
 * The build an answer is for. An answer counts only in the sandbox, and only while the sandbox runs the very commit
 * the answer is about: what he approves is what he is looking at.
 *
 * A build takes one answer. When the commit the sandbox runs is already answered, `taken` is that answer: pressing
 * the same again writes nothing, and the other answer is refused (only a new version can be answered again).
 */
async function answerable(ctx: PluginContext, want: 'approved' | 'denied'): Promise<{ id: string; row: ReviewRow; taken?: Progress }> {
  const host = await ctx.run('amberx.host');
  if (!host.ok || host.sandbox !== true) throw fail('not_available', `a build is approved or denied in the sandbox (${SANDBOX_URL}), where it runs`);
  const { showing, all } = await waitingOf(ctx);
  const sha = typeof host.sha === 'string' ? host.sha.trim() : '';
  if (!showing) {
    const last = lastAnswerOf(all);
    if (!last || sha.length < 12 || !last.row.sha.startsWith(sha)) throw fail('not_available', 'no build is waiting for an answer');
    if (last.progress.answer !== want) throw fail('not_available', `this build was already ${last.progress.answer}, and a build takes one answer; only a new version of it can be ${want}`);
    return { id: last.id, row: last.row, taken: last.progress };
  }
  if (sha.length < 12 || !showing.row.sha.startsWith(sha)) {
    throw fail('invalid', `the sandbox is not running the commit of this build (${showing.row.sha.slice(0, 12)}) right now; it is put back within five minutes`);
  }
  return showing;
}

/** What a second press of the same answer gets: nothing written, and where the first one is. */
const already = (key: 'approved' | 'denied', id: string, row: ReviewRow, taken: Progress) => ({
  [key]: id, already: true, review: shown({ id, row }),
  said: `Already ${key}; nothing was sent twice. ${taken.status === 'failed' ? `It failed: ${taken.line}` : taken.line}`,
});

const waiting: PluginRun = async (_args, ctx) => {
  const { showing, queued, answer } = await waitingOf(ctx);
  const open = warn(await protectionOf(ctx));
  const more = queued ? ` ${queued} more ${queued === 1 ? 'is' : 'are'} queued behind it.` : '';
  if (!showing) return { review: null, answer, queued, said: `${answer ? `${answerSaid(answer)} ` : ''}${queued ? `${queued} ${queued === 1 ? 'build is' : 'builds are'} on the way into the sandbox; nothing is ready for an answer yet.` : 'No build is waiting for your answer.'}${open}` };
  const r = shown(showing);
  const again = r.round > 1 ? ` This is version ${r.round}${r.after ? `, after you said: ${r.after}` : ''}.` : '';
  return { review: r, answer, queued, said: `${r.title || `Pull request ${r.pr}`} is in the sandbox, waiting for your answer.${again} ${showing.row.look ?? ''} ${showing.row.proof ?? ''}${more} Say approve, or deny with a note.${open}`.replace(/\s+/g, ' ').trim() };
};

const approve: PluginRun = (_args, ctx) => oneAtATime(async () => {
  const { id, row, taken } = await answerable(ctx, 'approved');
  if (taken) return already('approved', id, row, taken);
  const next: ReviewRow = { ...row, state: 'approved', answeredAt: new Date().toISOString(), note: '' };
  await ctx.table(REVIEWS).put(id, next);
  ctx.emit('review.approved', { id, pr: row.pr, sha: row.sha });
  return { approved: id, review: shown({ id, row: next }), said: `Approved. Commit ${row.sha.slice(0, 12)} of ${row.title || `pull request ${row.pr}`} merges as it is and ships live; if it has to change to merge, it comes back here first.` };
});

const deny: PluginRun = (args, ctx) => oneAtATime(async () => {
  const { id, row, taken } = await answerable(ctx, 'denied');
  if (taken) return already('denied', id, row, taken);
  const note = String(args.note ?? args.words ?? '').replace(/[^A-Za-z0-9 .,:;#()'/_-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
  const next: ReviewRow = { ...row, state: 'denied', answeredAt: new Date().toISOString(), note };
  await ctx.table(REVIEWS).put(id, next);
  ctx.emit('review.denied', { id, pr: row.pr, sha: row.sha, note });
  return { denied: id, review: shown({ id, row: next }), said: `Denied${note ? `: ${note}` : ''}. It does not merge; a different version comes back here and asks again.` };
});

const reviews: PluginRun = async (_args, ctx) => ({ reviews: (await reviewsOf(ctx)).reverse().map(shown) });

/** Is main protected on GitHub: what the gate tick last found, in its one plain line. */
const protectedCmd: PluginRun = async (_args, ctx) => {
  const p = await protectionOf(ctx);
  return { protection: p, said: p ? p.line : 'The sandbox gate has not said yet whether main is protected; it checks every five minutes.' };
};

const open: PluginRun = async (_args, ctx) => {
  const [here, rows, wait, protection] = [await hereOf(ctx), await rowsOf(ctx), await waitingOf(ctx), await protectionOf(ctx)];
  return {
    screen: 'sandbox',
    url: SANDBOX_URL,
    ...here,
    branch: String(await ctx.settings.get('branch')),
    pending: pendingOf(rows),
    last: lastDoneOf(rows),
    review: wait.showing ? shown(wait.showing) : null,
    answer: wait.answer,
    queued: wait.queued,
    protection,
    note: here.here === 'sandbox'
      ? 'This is the sandbox: a test copy of the repo with its own database. Nothing done here touches anything live.'
      : `The sandbox is at ${SANDBOX_URL}: a test copy of the repo with its own database. Nothing done there touches anything live.`,
  };
};

const where: PluginRun = async (_args, ctx) => {
  const here = await hereOf(ctx);
  const said = here.here === 'sandbox' ? 'This is the sandbox.' : here.here === 'live' ? `This is the live Dev Console; the sandbox is at ${SANDBOX_URL}.` : 'This host does not say which Dev Console it is.';
  return { ...here, url: SANDBOX_URL, said };
};

const reset: PluginRun = async (args, ctx) => {
  const branch = String(args.branch ?? args.words ?? '').trim() || String(await ctx.settings.get('branch')).trim();
  if (!BRANCH_RE.test(branch) || branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock')) {
    throw fail('invalid', `"${branch}" is not a branch the sandbox can be copied from`);
  }
  const rows = await rowsOf(ctx);
  const pending = pendingOf(rows);
  if (pending) return { asked: false, pending, said: `A fresh sandbox from ${pending.branch} is already ${pending.state}.` };
  const next = rows.reduce((n, r) => Math.max(n, Number(r.id.slice(1)) || 0), 0) + 1;
  const id = `r${String(next).padStart(6, '0')}`;
  const here = await hereOf(ctx);
  const row: ResetRow = { kind: 'reset', branch, state: 'asked', askedAt: new Date().toISOString(), from: here.here };
  await ctx.table(TABLE).put(id, row);
  ctx.emit('reset.asked', { id, branch });
  await trim(ctx);
  return { asked: true, id, ...row, said: `A fresh sandbox from ${branch} is asked for; the VPS makes it within five minutes.` };
};

const cancel: PluginRun = async (_args, ctx) => {
  const pending = pendingOf(await rowsOf(ctx));
  if (!pending) throw fail('not_available', 'no sandbox reset is waiting');
  if (pending.state !== 'asked') throw fail('invalid', `the sandbox reset from ${pending.branch} has already started`);
  const { id, ...row } = pending;
  await ctx.table(TABLE).put(id, { ...row, state: 'cancelled', doneAt: new Date().toISOString() });
  ctx.emit('reset.cancelled', { id, branch: row.branch });
  return { cancelled: id, branch: row.branch };
};

const history: PluginRun = async (_args, ctx) => ({ resets: [...(await rowsOf(ctx))].reverse() });

const clear: PluginRun = async (_args, ctx) => {
  const done = (await rowsOf(ctx)).filter((r) => !OPEN_STATES.includes(r.state));
  for (const r of done) await ctx.table(TABLE).delete(r.id);
  return { cleared: done.length };
};

/** Go to the sandbox: the page opens it in a new tab (`openUrl`); said, it tells where it is. */
const visit: PluginRun = async (_args, ctx) => {
  const here = await hereOf(ctx);
  if (here.here === 'sandbox') return { url: SANDBOX_URL, ...here, said: 'This is the sandbox: you are in it.' };
  return { url: SANDBOX_URL, openUrl: SANDBOX_URL, ...here, said: `The sandbox is at ${SANDBOX_URL}.` };
};

/** What the Sandbox is and how it is used, in plain words (the page's Help, and "sandbox help"). */
const help: PluginRun = async () => ({
  said: [
    `The sandbox is a second console at ${SANDBOX_URL.replace(/^https:\/\//, '')}, running a test copy of the repo with its own database. Nothing done there touches anything live.`,
    'Only a build that changes something you can see (a page, dialog, menu, style, skin, icon, phone screen or overlay) waits for you there. When one is ready it shows on this page with what changed and the proof it works: open the sandbox, look at it, then press Approve or Deny (with a note). Approve merges that exact commit; Deny brings a different version back. After the press the page says where your answer is and keeps it current by itself: approved, sent, testing, live, or failed with why. A build takes one answer.',
    'A build that changes nothing on screen (notes, tests, server code) is not put in the sandbox and does not wait for you: it merges by itself once its tests are green, and the history lists it as "No screen changed". The gate decides from the files a build really changes, never from what the build says; when it cannot tell, the build waits for you like a screen change.',
    'Make a fresh test copy starts the sandbox over from a branch; it is made within five minutes and can be cancelled until it starts.',
    'Say "what is waiting", "approve", "deny it because …", "is main protected", "reset the sandbox", "sandbox history" or "go to the sandbox".',
  ].join(' '),
});

/** Its page (page@1): where this console stands, the build waiting for an answer, the test copy, and both histories. */
const screen: PluginRun = async (args, ctx) => {
  const [here, rows, wait, protection] = [await hereOf(ctx), await rowsOf(ctx), await waitingOf(ctx), await protectionOf(ctx)];
  return screenOf(args, ctx, {
    protection,
    url: SANDBOX_URL, here, branch: String(await ctx.settings.get('branch')), pending: pendingOf(rows), last: lastDoneOf(rows),
    resets: [...rows].reverse(), review: wait.showing ? shown(wait.showing) : null, answer: wait.answer, queued: wait.queued,
    reviews: [...wait.all].reverse().map((r) => ({ ...shown(r), askedAt: r.row.askedAt })),
  });
};

export const commands: PluginModule['commands'] = { open, where, reset, cancel, history, clear, waiting, approve, deny, reviews, protected: protectedCmd, visit, help, screen };
