/**
 * Threads to recreate (Handoff Session): the open threads the other account should start again, from three sources.
 *
 *   unfinished changes   uncommitted or unpushed work per branch / worktree (plus open Codebase changes entries)
 *   open PRs             every open pull request no unfinished branch already covers
 *   hand-written         the list kept in the console (Tools → Claude handoff → Handoff Session)
 *
 * `collectThreads()` returns one normalised, de-duplicated list of `{id, source, title, branch?, pr?, prUrl?,
 * firstMessage}`. `firstMessage` is ready to paste as the first message of a new thread: what the thread is, its
 * branch / PR, where it stopped, what to do next, and to read the rules and `_claude/THREADS.md` first.
 *
 * Pure: everything is passed in (the CLI reads git, GitHub and the saved list; see handoff.mjs). Secrets are redacted.
 */
import { redact } from './handoff-core.mjs';

export const THREAD_SOURCES = ['unfinished', 'pr', 'handwritten'];
export const THREAD_SOURCE_LABELS = { unfinished: 'unfinished changes', pr: 'open PR', handwritten: 'hand-written' };
export const THREADS_MAX = { unfinished: 30, prs: 30, handwritten: 100 };
export const TITLE_MAX = 80;
export const MESSAGE_MAX = 4000;

/** What every first message ends with: rules first, one row per thread, one task per thread. */
export const RULES_LINE = 'Before anything else read `CLAUDE.md`, `_claude/shared/rules/RULES.md`, `_claude/rules/RULES.md` and `_claude/THREADS.md`, and add a row for this thread to `_claude/THREADS.md`. This thread works on this one item only.';

const oneLine = (s) => redact(String(s ?? '')).replace(/\s+/g, ' ').trim();
/** A title that came in as a whole brief: its first line, without a markdown heading mark. */
const headline = (s) => oneLine(String(s ?? '').trim().split(/\r?\n/)[0].replace(/^#+\s*/, ''));
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const slug = (s) => norm(s).replace(/ /g, '-').slice(0, 60) || 'thread';
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ago = (iso, now) => {
  const t = Date.parse(iso || '');
  const n = Date.parse(now || '');
  if (!Number.isFinite(t) || !Number.isFinite(n)) return '';
  const m = Math.max(0, Math.round((n - t) / 60000));
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

/* ---------------- git output → facts (pure parsers; the CLI runs git) ---------------- */

/** `git worktree list --porcelain` → [{path, branch, detached}] (bare and prunable worktrees left out). */
export function parseWorktreeList(text) {
  const out = [];
  for (const block of String(text ?? '').split(/\r?\n\r?\n/)) {
    const w = { path: '', branch: '', detached: false };
    let skip = false;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) w.path = line.slice(9).trim();
      else if (line.startsWith('branch ')) w.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      else if (line === 'detached') w.detached = true;
      else if (line === 'bare' || line.startsWith('prunable')) skip = true;
    }
    if (w.path && !skip) out.push(w);
  }
  return out;
}

/** `git status --porcelain` → {uncommitted, files} (files: the first few changed paths). */
export function parseStatus(text, sample = 5) {
  const files = String(text ?? '').split(/\r?\n/).filter((l) => l.length > 3).map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop());
  return { uncommitted: files.length, files: files.slice(0, sample) };
}

/**
 * `git for-each-ref --format='%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(committerdate:iso-strict)%09%(subject)' refs/heads`
 * → [{branch, upstream, unpushed, gone, lastCommit: {subject, at}}]. `unpushed` is null when the branch has no
 * upstream: the caller counts its commits against the default branch. A branch whose upstream is gone was pushed
 * and its remote branch deleted (merged or dropped): `gone` is true and `unpushed` is 0.
 */
export function parseBranchRefs(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [branch = '', upstream = '', track = '', at = '', ...subject] = line.split('\t');
    if (!branch) continue;
    const gone = /\bgone\b/.test(track);
    const ahead = Number((track.match(/ahead (\d+)/) ?? [])[1] ?? 0);
    out.push({ branch, upstream, gone, unpushed: upstream ? (gone ? 0 : ahead) : null, lastCommit: { subject: subject.join('\t'), at } });
  }
  return out;
}

/* ---------------- hand-written lines (the older one-per-line list) ---------------- */

/** `Title: where it stood`, one per line (bullets and numbers allowed) → [{title, note}]. */
export function parseThreadLines(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim();
    if (!line) continue;
    const m = line.match(/^(.{1,80}?)\s*(?::|—| - )\s*(.+)$/);
    out.push(m ? { title: m[1].trim(), note: m[2].trim() } : { title: line.slice(0, TITLE_MAX), note: '' });
  }
  return out;
}

/* ---------------- first messages ---------------- */

const prText = (pr) => `PR #${pr.number}${pr.draft ? ' (draft)' : ''}${pr.title ? ` "${oneLine(pr.title)}"` : ''}${pr.url ? ` (${pr.url})` : ''}`;

function unfinishedMessage(u, pr, now) {
  const where = u.branch ? `branch \`${oneLine(u.branch)}\`` : u.path ? `a worktree with no branch (\`${oneLine(u.path)}\`)` : '';
  const name = u.change?.title ? `"${cut(headline(u.change.title), 160)}"` : '';
  const b = [`This thread picks up unfinished work from another Claude account: ${[name, where].filter(Boolean).join(' on ')}.`];
  if (u.change) {
    const c = u.change;
    b.push(`It is Codebase changes entry \`${oneLine(c.id)}\`${c.status ? ` (${oneLine(c.status)}${c.lastSeenAt && ago(c.lastSeenAt, now) ? `, last heard ${ago(c.lastSeenAt, now)}` : ''})` : ''}.`);
    if (c.asked) b.push(`What was asked: ${cut(oneLine(c.asked), 300)}`);
  }
  b.push(pr ? `${prText(pr)} is open on it.` : u.branch ? 'No pull request is open for it yet.' : '');
  const stopped = [];
  if (u.uncommitted > 0) stopped.push(`${plural(u.uncommitted, 'uncommitted file')}${u.files?.length ? ` (${u.files.map((f) => `\`${oneLine(f)}\``).join(', ')}${u.uncommitted > u.files.length ? ', …' : ''})` : ''}`);
  if (u.unpushed > 0) stopped.push(`${plural(u.unpushed, 'commit')} not pushed${u.neverPushed ? ' (the branch was never pushed)' : ''}`);
  if (u.change?.steps) stopped.push(`${u.change.steps} done${u.change.running ? `, it was on: ${cut(oneLine(u.change.running), 200)}` : ''}`);
  if (u.lastCommit?.subject) stopped.push(`last commit "${cut(oneLine(u.lastCommit.subject), 120)}"${ago(u.lastCommit.at, now) ? ` (${ago(u.lastCommit.at, now)})` : ''}`);
  if (stopped.length) b.push(`Where it stopped: ${stopped.join('; ')}.`);
  if (u.uncommitted > 0 && u.path) b.push(`The uncommitted files exist only in the worktree \`${oneLine(u.path)}\`${u.host ? ` on \`${oneLine(u.host)}\`` : ''}: commit and push them from there first, or they can't be seen from anywhere else.`);
  b.push(`What to do next: check what is on ${u.branch ? 'the branch' : u.path ? 'that worktree' : 'main for it'}${pr ? ' and the PR (CI, conflicts)' : ''}, tell me where it stands, then finish it${pr ? '' : ' (commit, push, open a PR)'} once I pick a model.${u.change ? ` Record the result with \`changes.mjs result ${oneLine(u.change.id)}\`.` : ''}`);
  b.push(RULES_LINE);
  return b.filter(Boolean).join(' ');
}

function prMessage(pr, now) {
  return [
    `This thread looks after ${prText(pr)} from another Claude account${pr.head ? `, branch \`${oneLine(pr.head)}\`${pr.base ? ` → \`${oneLine(pr.base)}\`` : ''}` : ''}.`,
    `Where it stopped: the PR is open${pr.draft ? ' as a draft' : ''}${pr.updatedAt && ago(pr.updatedAt, now) ? `, last updated ${ago(pr.updatedAt, now)}` : ''}.`,
    'What to do next: check its CI, review comments and conflicts, tell me where it stands, and fix what is red. Merge only when I say.',
    RULES_LINE,
  ].join(' ');
}

function handwrittenMessage(title, text) {
  const body = redact(String(text ?? '')).trim().slice(0, MESSAGE_MAX);
  if (!body) return `This thread picks up "${title}" from another Claude account. What to do next: check the repo for its branch or PR, tell me where it stands, and wait for my model pick before building. ${RULES_LINE}`;
  return /_claude\/THREADS\.md/.test(body) ? body : `${body}\n\n${RULES_LINE}`;
}

/* ---------------- collect ---------------- */

const changeSteps = (list) => {
  const s = Array.isArray(list) ? list : [];
  return s.length ? `${s.filter((x) => x?.done || x?.state === 'done').length}/${s.length} steps` : '';
};
const isOpenChange = (e) => e && typeof e === 'object' && e.id && !e.closed && (['running', 'queued'].includes(e.status) || !e.result);
const stamp = (u) => String(u.change?.lastSeenAt || u.lastCommit?.at || '');

/**
 * The threads to recreate.
 *
 *   worktrees    [{branch, path, host?, uncommitted, files?, unpushed, neverPushed?, lastCommit?: {subject, at}}]
 *                one per worktree and per local branch; clean and pushed ones are skipped
 *   changes      Codebase changes entries; the open ones count as unfinished changes (joined to their branch's row)
 *   prs          [{number, title, draft, head, base, url, updatedAt}], or null when GitHub wasn't read
 *   handwritten  [{id, title, firstMessage}] (the saved list, in its order)
 *   lines        the older one-per-line list (`Title: where it stood`)
 *   now          ISO time, for "2 h ago"
 */
export function collectThreads({ worktrees = [], changes = [], prs = null, handwritten = [], lines = '', now = new Date().toISOString() } = {}) {
  const prSeen = new Set(); // the same PR listed twice is one thread
  const prList = (Array.isArray(prs) ? prs : []).filter((p) => p && Number.isFinite(Number(p.number))).map((p) => ({ ...p, number: Number(p.number) }))
    .filter((p) => !prSeen.has(p.number) && prSeen.add(p.number));
  const prOn = (branch) => (branch ? prList.find((p) => p.head === branch) : undefined);

  // unfinished changes: one row per branch (a worktree without a branch is keyed by its path)
  const byKey = new Map();
  for (const w of Array.isArray(worktrees) ? worktrees : []) {
    if (!w || typeof w !== 'object') continue;
    const branch = String(w.branch ?? '').trim();
    const path = String(w.path ?? '').trim();
    const uncommitted = Math.max(0, Number(w.uncommitted) || 0);
    const unpushed = Math.max(0, Number(w.unpushed) || 0);
    if ((!branch && !path) || (!uncommitted && !unpushed)) continue;
    const key = branch ? `b:${branch}` : `w:${path}`;
    const had = byKey.get(key);
    if (had) { // the same branch seen twice (its worktree and its ref): keep the fuller facts
      had.uncommitted = Math.max(had.uncommitted, uncommitted);
      had.unpushed = Math.max(had.unpushed, unpushed);
      had.neverPushed ||= !!w.neverPushed;
      if (!had.path) had.path = path;
      if (!had.files?.length) had.files = w.files;
      if (!had.lastCommit?.subject) had.lastCommit = w.lastCommit;
      continue;
    }
    byKey.set(key, { branch, path, host: w.host ?? '', uncommitted, unpushed, neverPushed: !!w.neverPushed, files: Array.isArray(w.files) ? w.files : [], lastCommit: w.lastCommit ?? null, change: null });
  }
  for (const e of (Array.isArray(changes) ? changes : []).filter(isOpenChange)) {
    const branch = String(e.branch ?? '').trim();
    const running = (e.steps ?? []).find((x) => x?.state === 'running');
    const change = { id: String(e.id), title: e.title || '', status: e.status || '', asked: e.asked || '', lastSeenAt: e.lastSeenAt || e.updatedAt || e.createdAt || '', steps: changeSteps(e.steps), running: running?.text || '' };
    const key = branch ? `b:${branch}` : `c:${change.id}`;
    const had = byKey.get(key);
    if (had) { if (!had.change) had.change = change; continue; } // one thread per branch: the first open entry names it
    byKey.set(key, { branch, path: '', host: '', uncommitted: 0, unpushed: 0, neverPushed: false, files: [], lastCommit: null, change });
  }
  const unfinished = [...byKey.values()].sort((a, b) => stamp(b).localeCompare(stamp(a))).slice(0, THREADS_MAX.unfinished);

  const out = [];
  const covered = new Set();
  for (const u of unfinished) {
    const pr = prOn(u.branch);
    if (pr) covered.add(pr.number);
    const title = u.change?.title ? headline(u.change.title) : u.branch ? `Unfinished work on ${oneLine(u.branch)}` : `Unfinished work in ${oneLine(u.path)}`;
    out.push({
      id: u.branch ? `unfinished:${u.branch}` : u.change ? `change:${u.change.id}` : `worktree:${slug(u.path)}`,
      source: 'unfinished', title: cut(title, TITLE_MAX),
      ...(u.branch ? { branch: u.branch } : {}), ...(pr ? { pr: pr.number, ...(pr.url ? { prUrl: pr.url } : {}) } : {}),
      firstMessage: unfinishedMessage(u, pr, now),
    });
  }

  for (const pr of prList.filter((p) => !covered.has(p.number)).slice(0, THREADS_MAX.prs)) {
    out.push({
      id: `pr:${pr.number}`, source: 'pr', title: cut(`PR #${pr.number}: ${oneLine(pr.title)}`, TITLE_MAX),
      ...(pr.head ? { branch: pr.head } : {}), pr: pr.number, ...(pr.url ? { prUrl: pr.url } : {}),
      firstMessage: prMessage(pr, now),
    });
  }

  // hand-written: the saved list first, then the older one-per-line list
  const written = [
    ...(Array.isArray(handwritten) ? handwritten : []).filter((h) => h && typeof h === 'object').map((h) => ({ id: String(h.id ?? ''), title: oneLine(h.title), text: String(h.firstMessage ?? '') })),
    ...parseThreadLines(lines).map((l) => ({ id: '', title: oneLine(l.title), text: l.note ? `This thread picks up "${oneLine(l.title)}" from another Claude account. Where it stopped: ${oneLine(l.note)}. What to do next: check the repo for its branch or PR, tell me where it stands, and wait for my model pick before building.` : '' })),
  ].slice(0, THREADS_MAX.handwritten);
  const seenTitles = new Set();
  for (const h of written) {
    const title = cut(h.title || cut(oneLine(h.text), TITLE_MAX), TITLE_MAX);
    if (!title) continue;
    const key = norm(title);
    if (seenTitles.has(key)) continue; // the same thread written twice
    seenTitles.add(key);
    // already found from git or GitHub (same title, its branch, or "PR #n"): one thread, with the hand-written note on it
    const prRef = Number((title.match(/^(?:pr\s*)?#(\d+)\b/i) ?? [])[1]);
    const twin = out.find((t) => t.source !== 'handwritten' && (norm(t.title) === key || (t.branch && norm(t.branch) === key) || (prRef && t.pr === prRef)));
    if (twin) {
      const note = oneLine(h.text);
      if (note && !twin.firstMessage.includes(note)) twin.firstMessage = twin.firstMessage.replace(RULES_LINE, `Note from the other account: ${cut(note, 600)} ${RULES_LINE}`);
      continue;
    }
    out.push({ id: `handwritten:${h.id || slug(title)}`, source: 'handwritten', title, firstMessage: handwrittenMessage(title, h.text) });
  }

  // ids are unique whatever came in
  const ids = new Set();
  for (const t of out) {
    let id = t.id;
    for (let n = 2; ids.has(id); n++) id = `${t.id}-${n}`;
    ids.add(id);
    t.id = id;
  }
  return out;
}

/** How many threads each source gave: {unfinished, pr, handwritten, total}. */
export function threadCounts(entries) {
  const c = { unfinished: 0, pr: 0, handwritten: 0, total: 0 };
  for (const e of entries ?? []) { if (e?.source in c) c[e.source]++; c.total++; }
  return c;
}
