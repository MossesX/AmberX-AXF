#!/usr/bin/env node
/**
 * The sandbox gate (sandbox-gate@1): nothing merges into main until Brett approved that exact commit in the sandbox.
 * Run as root from the live checkout of AmberX-AXF, by cron; the last mode runs on GitHub.
 *
 *   node deploy/sandbox-gate.mjs --tick      one pass (below)
 *   node deploy/sandbox-gate.mjs --check     say what is waiting; changes nothing
 *   node deploy/sandbox-gate.mjs --install   make the gate's key if there is none, publish its public half as the
 *                                            repository variable SANDBOX_GATE_PUBKEY, write the 5-minute cron line
 *   node deploy/sandbox-gate.mjs --record    on GitHub only (.github/workflows/merge-gate.yml): check a signed answer
 *                                            and write the commit status that the merge is blocked on
 *
 * How a build gets through:
 *   1. Every open pull request into main gets a review row for its head commit, whoever opened it and whatever it
 *      changes (screens or not, emergency or not): owner `plugins/sandbox`, table `reviews`, in the sandbox's own
 *      database (`amberx_sandbox`). Nobody has to ask; a build cannot skip it.
 *   2. One at a time, oldest first, the tick puts the build in the sandbox: the test copy is made again from the
 *      build's own branch and the sandbox is rebuilt (`deploy/install-sandbox.sh --reset <branch>`). The row becomes
 *      `showing`, with what changed in plain words (the pull request's own text and files) and the proof it works
 *      (its CI checks). The commit gets the status "Waiting for Brett in the sandbox".
 *   3. Brett approves or denies it in the sandbox, by tap or by voice (the Sandbox plugin's `approve` / `deny`). The
 *      plugin only writes his answer into the row. While it waits the build is parked: the row sits there, with no
 *      time cap, no build slot and nothing running.
 *   4. Approved: the tick signs the answer and sends it to GitHub, where merge-gate.yml checks the signature and sets
 *      the commit status `Sandbox approval (Brett)` to success on that commit only. Then the tick merges that exact
 *      commit (the merge names the commit; GitHub refuses if the branch moved) once CI is green too. Main is live:
 *      the live installers pick it up as always.
 *   5. Denied: the status says so, the pull request gets his note, and the row stays denied. A different version is
 *      a new commit on the branch: the tick sees it and it goes back to step 1, until he approves.
 *   6. If the code has to change to merge (main moved on, a conflict, CI red), the new commit is a new row: back to
 *      the sandbox, asked again. An approval never carries over to another commit.
 *
 * Why a build cannot skip it: main's ruleset requires the status `Sandbox approval (Brett)` from GitHub Actions
 * (`deploy/branch-protection.mjs`), with no bypass. Only merge-gate.yml writes it, it always runs from main (never
 * from the build's branch), and it writes success only for an answer signed with the gate's key, which is on the VPS
 * (root only) and nowhere else. GitHub holds the public half, which can check an answer and never make one.
 *
 * Environment (names only): AXF_DIR (the live checkout; this script's), SANDBOX_HOME (/srv/devconsole-sandbox),
 *   SANDBOX_STATE_DIR (/etc/devconsole-sandbox), GATE_DBS ("amberx_sandbox"), GATE_REPO (MossesX/AmberX-AXF),
 *   GATE_MERGE (on | off: off leaves the merge to the repo's merge queue), GATE_CRON_DIR (/etc/cron.d), GATE_LOG
 *   (/var/log/sandbox-gate.log), AXF_DATA_DB (axf-data-db), AXF_DATA_PG_ADMIN (axf). On GitHub: GITHUB_TOKEN,
 *   GITHUB_REPOSITORY, SANDBOX_GATE_PUBKEY, GATE_PAYLOAD.
 *
 * Roll back: rm -f /etc/cron.d/sandbox-gate   (rows and the key stay; with the status still required nothing merges,
 * so also take it out of the ruleset: node deploy/branch-protection.mjs off --yes --why "…")
 */
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const GATE_FRAME = 'sandbox-gate@1';
export const REVIEW_FRAME = 'sandbox-review@1';
export const REVIEW_OWNER = 'plugins/sandbox';
export const REVIEW_TABLE = 'reviews';
/** The commit status main's ruleset requires. Only merge-gate.yml writes it. */
export const GATE_CONTEXT = 'Sandbox approval (Brett)';
/** The repository_dispatch event merge-gate.yml listens to, and the repository variable with the public key. */
export const GATE_EVENT = 'sandbox-review';
export const GATE_PUBKEY_VAR = 'SANDBOX_GATE_PUBKEY';
export const SANDBOX_URL = 'https://sandbox.amberxai.com';
/** A signed answer older than this is not recorded (an old approval cannot be played back after a later denial). */
export const GATE_FRESH_MS = 60 * 60 * 1000;
/** A row left `building` this long was cut off half way (a reboot): it is asked again. */
export const GATE_STUCK_MS = 60 * 60 * 1000;
/** Finished rows kept. */
export const GATE_KEEP = 200;

/** What a signed answer may say, and the commit status each becomes. */
export const GATE_STATES = Object.freeze({ pending: 'pending', approved: 'success', denied: 'failure', failed: 'error' });
/** Rows the tick still has work on. `denied`, `merged`, `closed` and `failed` are finished. */
export const OPEN_STATES = Object.freeze(['asked', 'building', 'showing', 'approved', 'merging']);

const SHA_RE = /^[0-9a-f]{40}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const DB_RE = /^[a-z][a-z0-9_]{0,62}$/;
const ID_RE = /^v[0-9]{6}-[0-9a-f]{12}$/;
const SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
/** Files that change what is on screen. Anything else is shown in words, with the proof it works. */
const SCREEN_RE = /\.(tsx|jsx|css|html|svg|png|jpe?g|webp|kt)$|(^|\/)assets\/|(^|\/)main\.mjs$/;

export const plain = (s, max = 200) => String(s ?? '').replace(/[^A-Za-z0-9 .,:;#()'/_-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const branchOk = (b) => typeof b === 'string' && BRANCH_RE.test(b) && !b.includes('..') && !b.endsWith('/') && !b.endsWith('.lock');
export const reviewId = (pr, sha) => `v${String(pr).padStart(6, '0')}-${sha.slice(0, 12)}`;

/* ================================================================== the signed answer */

/** The exact text that is signed: which repository, pull request and commit, the answer, when, and his note. Pure. */
export const proofText = ({ repo, pr, sha, state, at, note = '' }) => [GATE_FRAME, repo, String(pr), sha, state, at, note].join('\n');

/** A new key for the gate: the private half as PEM (stays on the VPS), the public half as one line (goes to GitHub). */
export function newGateKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }), publicLine: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
}
export const publicLineOf = (privatePem) => createPublicKey(createPrivateKey(privatePem)).export({ type: 'spki', format: 'der' }).toString('base64');
export const signAnswer = (privatePem, answer) => sign(null, Buffer.from(proofText(answer)), createPrivateKey(privatePem)).toString('base64');

/**
 * A signed answer checked as if nobody had: its shape, its age and its signature. Answers `{ ok, answer }` or why
 * not. Pure (the public key and the time are handed in).
 */
export function checkAnswer(payload, { publicLine, repo, now }) {
  const no = (why) => ({ ok: false, why });
  if (!payload || typeof payload !== 'object') return no('not an answer');
  const { pr, sha, state, at, proof } = payload;
  const note = payload.note ?? '';
  if (payload.repo !== repo) return no('an answer for another repository');
  if (!Number.isInteger(pr) || pr < 1) return no('not a pull request number');
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) return no('not a commit');
  if (typeof state !== 'string' || !Object.hasOwn(GATE_STATES, state)) return no('not an answer the gate knows');
  if (typeof note !== 'string' || note !== plain(note, 100)) return no('not a plain note');
  const when = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(when) || new Date(when).toISOString() !== at) return no('not a time');
  if (Math.abs(now - when) > GATE_FRESH_MS) return no('the answer is too old: it has to be sent again from the VPS');
  if (typeof proof !== 'string' || !/^[A-Za-z0-9+/=]{80,100}$/.test(proof)) return no('no signature');
  if (typeof publicLine !== 'string' || !publicLine.trim()) return no(`the gate's public key is not set (repository variable ${GATE_PUBKEY_VAR})`);
  const answer = { repo, pr, sha, state, at, note };
  let good = false;
  try { good = verify(null, Buffer.from(proofText(answer)), createPublicKey({ key: Buffer.from(publicLine.trim(), 'base64'), format: 'der', type: 'spki' }), Buffer.from(proof, 'base64')); } catch { good = false; }
  return good ? { ok: true, answer } : no('the signature is not the gate\'s');
}

/** The commit status an answer becomes. Pure. */
export function statusOf(answer) {
  const words = {
    pending: 'Waiting for Brett in the sandbox (parked, no time cap)',
    approved: 'Brett approved this exact commit in the sandbox',
    denied: `Brett denied it in the sandbox${answer.note ? `: ${answer.note}` : ''}`,
    failed: `It could not be put in the sandbox${answer.note ? `: ${answer.note}` : ''}`,
  }[answer.state];
  return { state: GATE_STATES[answer.state], context: GATE_CONTEXT, description: words.slice(0, 140), target_url: SANDBOX_URL };
}

/**
 * On GitHub: record a signed answer. `github` is `pull(n)` and `status(sha, body)`. Answers what it did; throws only
 * for an answer that is not the gate's (the run goes red and nothing is written).
 */
export async function recordAnswer(payload, { publicLine, repo, now, github }) {
  const c = checkAnswer(payload, { publicLine, repo, now });
  if (!c.ok) throw new Error(`refused: ${c.why}`);
  const a = c.answer;
  const p = await github.pull(a.pr);
  if (p.state !== 'open' || p.base !== 'main') return { recorded: false, why: `pull request #${a.pr} is not open against main` };
  if (p.sha !== a.sha) return { recorded: false, why: `pull request #${a.pr} has moved on to another commit: the answer was for ${a.sha.slice(0, 12)}` };
  const status = statusOf(a);
  await github.status(a.sha, status);
  return { recorded: true, pr: a.pr, sha: a.sha, status: status.state, description: status.description };
}

/* ================================================================== the tick */

/** What a review row shows of a build: what changed in plain words, and the proof it works. Pure. */
export function describeBuild({ pull, files = [], checks = [] }) {
  const names = files.map((f) => plain(f, 160)).filter(Boolean);
  const screens = names.some((f) => SCREEN_RE.test(f));
  const done = checks.filter((c) => c.conclusion);
  const good = done.filter((c) => ['success', 'skipped', 'neutral'].includes(c.conclusion));
  const bad = done.filter((c) => !['success', 'skipped', 'neutral'].includes(c.conclusion));
  const running = checks.length - done.length;
  const proof = !checks.length ? 'No check has run on this commit yet.'
    : `${good.length} of ${checks.length} checks passed${bad.length ? `; failed: ${bad.slice(0, 5).map((c) => plain(c.name, 60)).join(', ')}` : ''}${running ? `; ${running} still running` : ''}.`;
  return {
    title: plain(pull.title, 160),
    changed: plain(pull.body, 900) || 'The build wrote nothing about this change.',
    files: { count: names.length, names: names.slice(0, 25) },
    screens,
    look: `${screens ? 'It changes what is on screen: look at it here in the sandbox.' : 'Nothing on screen changes: this is what changed and the proof it works.'}${names.some((f) => f.startsWith('.github/')) ? ' Careful: it changes the CI workflows, which is where the merge gate lives. Read that change before approving.' : ''}`,
    proof,
  };
}

/**
 * One pass. `io` is everything outside this process: `slug`, `merge` (false = leave merging to the queue), `rows()`
 * (every review row), `put(db, id, data)`, `mark(db, id, patch, from)` (only while the row is still in state `from`),
 * `drop(db, id)`, `db` (where new rows go), `github` (`pulls()`, `pull(n)`, `files(n)`, `checks(sha)`, `dispatch
 * (payload)`, `merge(n, sha)`, `comment(n, body)`), `sandbox(branch, sha)` (put that commit in the sandbox), `sign
 * (answer)`, `log`, `now()`. Answers what it did, for the log and the test.
 */
export async function gateTick(io) {
  const did = [];
  const stamp = () => new Date(io.now()).toISOString();
  const rows = (await io.rows()).filter((r) => ID_RE.test(r.id) && r.data && typeof r.data === 'object' && r.data.$axf === REVIEW_FRAME && Number.isInteger(r.data.pr) && SHA_RE.test(r.data.sha ?? ''));
  const pulls = (await io.github.pulls()).filter((p) => p && Number.isInteger(p.number) && SHA_RE.test(p.sha ?? '') && branchOk(p.branch) && p.sameRepo && !p.draft);
  const byPr = new Map(pulls.map((p) => [p.number, p]));
  const mark = async (r, patch) => { await io.mark(r.db, r.id, patch, r.data.state); Object.assign(r.data, patch); };
  const send = async (r, state, note = '') => {
    const answer = { repo: io.slug, pr: r.data.pr, sha: r.data.sha, state, at: stamp(), note: plain(note, 100) };
    await io.github.dispatch({ ...answer, proof: io.sign(answer) });
  };

  // 1. rows whose pull request went away, or moved on to another commit: an answer never carries over
  for (const r of rows.filter((x) => OPEN_STATES.includes(x.data.state) || (x.data.state === 'denied' && !x.data.told))) {
    const d = r.data;
    try {
      const p = byPr.get(d.pr);
      if (!p) {
        const was = await io.github.pull(d.pr);
        if (was.state === 'open') continue; // a draft, or not listed this time: leave it parked
        if (was.merged) { await mark(r, { state: 'merged', mergedSha: SHA_RE.test(was.mergeSha ?? '') ? was.mergeSha : '', doneAt: stamp() }); did.push(`${r.id}: merged (#${d.pr})`); }
        else if (d.state === 'denied') await mark(r, { told: true });
        else { await mark(r, { state: 'closed', note: `pull request #${d.pr} was closed without merging`, doneAt: stamp() }); did.push(`${r.id}: closed (#${d.pr} closed)`); }
      } else if (p.sha !== d.sha) {
        if (d.state === 'denied') await mark(r, { told: true });
        else { await mark(r, { state: 'closed', note: 'the code changed: the new commit goes back to the sandbox and is asked again', doneAt: stamp() }); did.push(`${r.id}: closed (the branch moved on)`); }
      } else if (d.state === 'building' && io.now() - Date.parse(d.at || d.askedAt || '') > GATE_STUCK_MS) {
        await mark(r, { state: 'asked', note: 'putting it in the sandbox was cut off half way; it is tried again' }); did.push(`${r.id}: asked again (stuck)`);
      }
    } catch (e) { io.log(`${r.id}: could not be followed: ${plain(e?.message)}`); }
  }

  // 2. every open pull request into main has a row for its head commit: nobody asks, nobody is skipped
  for (const p of pulls) {
    if (rows.some((r) => r.data.pr === p.number && r.data.sha === p.sha)) continue;
    const before = rows.filter((r) => r.data.pr === p.number).sort((a, b) => String(a.data.askedAt).localeCompare(String(b.data.askedAt)));
    const lastNo = [...before].reverse().find((r) => r.data.state === 'denied');
    const data = {
      $axf: REVIEW_FRAME, kind: 'review', pr: p.number, branch: p.branch, sha: p.sha, state: 'asked', askedAt: stamp(), round: before.length + 1,
      title: plain(p.title, 160), url: `https://github.com/${io.slug}/pull/${p.number}`,
      ...(lastNo ? { after: plain(lastNo.data.note, 300) || 'denied, no note' } : {}),
    };
    const id = reviewId(p.number, p.sha);
    try { await io.put(io.db, id, data); rows.push({ db: io.db, id, data }); did.push(`${id}: asked (#${p.number}, round ${data.round})`); } catch (e) { io.log(`${id}: could not be asked: ${plain(e?.message)}`); }
  }

  // 3. approved and told to GitHub: merge that exact commit, once everything else GitHub requires is green
  for (const r of rows.filter((x) => x.data.state === 'merging')) {
    if (io.merge === false) continue; // the queue merges; pass 1 sees it merged
    try {
      const m = await io.github.merge(r.data.pr, r.data.sha);
      if (m.merged) { await mark(r, { state: 'merged', mergedSha: SHA_RE.test(m.sha ?? '') ? m.sha : '', doneAt: stamp(), note: '' }); did.push(`${r.id}: merged (#${r.data.pr})`); }
      else {
        const note = `approved; not merged yet: ${plain(m.why, 160) || 'GitHub is still waiting on its other checks'}`;
        if (note !== r.data.note) await mark(r, { note });
      }
    } catch (e) { io.log(`${r.id}: the merge could not be tried: ${plain(e?.message)}`); }
  }

  // 4. his answers: sign them and send them to GitHub
  for (const r of rows.filter((x) => x.data.state === 'approved')) {
    try { await send(r, 'approved'); await mark(r, { state: 'merging', at: stamp() }); did.push(`${r.id}: approved, sent to GitHub (#${r.data.pr})`); } catch (e) { io.log(`${r.id}: the approval could not be sent: ${plain(e?.message)}`); }
  }
  for (const r of rows.filter((x) => x.data.state === 'denied' && !x.data.told)) {
    const note = plain(r.data.note, 300);
    try {
      await send(r, 'denied', note);
      await io.github.comment(r.data.pr, `**Denied in the sandbox** (commit \`${r.data.sha.slice(0, 12)}\`, round ${r.data.round ?? 1}).\n\n${note ? `Brett's note: ${note}` : 'No note.'}\n\nA different version is a new commit on this branch: it goes back to the sandbox and is asked again.`);
      await mark(r, { told: true, doneAt: stamp() }); did.push(`${r.id}: denied, sent to GitHub (#${r.data.pr})`);
    } catch (e) { io.log(`${r.id}: the denial could not be sent: ${plain(e?.message)}`); }
  }

  // 5. the sandbox is one place: when nothing is in it waiting for him, the oldest build asked goes in
  if (!rows.some((x) => x.data.state === 'showing' || x.data.state === 'building')) {
    const next = rows.filter((x) => x.data.state === 'asked').sort((a, b) => String(a.data.askedAt).localeCompare(String(b.data.askedAt)) || a.id.localeCompare(b.id))[0];
    if (next) {
      const d = next.data;
      try {
        await mark(next, { state: 'building', at: stamp() });
        const put = await io.sandbox(d.branch, d.sha);
        if (put.moved) { await mark(next, { state: 'asked', note: 'the branch moved while it was being put in the sandbox' }); did.push(`${next.id}: not shown (the branch moved)`); }
        else if (!put.ok) {
          const note = plain(put.why, 100) || 'the sandbox could not be built from it';
          await mark(next, { state: 'failed', note, doneAt: stamp() });
          await send(next, 'failed', note).catch((e) => io.log(`${next.id}: the failure could not be sent: ${plain(e?.message)}`));
          did.push(`${next.id}: failed (${note})`);
        } else {
          const [files, checks] = [await io.github.files(d.pr).catch(() => []), await io.github.checks(d.sha).catch(() => [])];
          const pull = byPr.get(d.pr) ?? { title: d.title, body: '' };
          await mark(next, { state: 'showing', shownAt: stamp(), note: '', ...describeBuild({ pull, files, checks }) });
          await send(next, 'pending').catch((e) => io.log(`${next.id}: "waiting" could not be sent: ${plain(e?.message)}`));
          did.push(`${next.id}: in the sandbox, waiting for Brett (#${d.pr})`);
        }
      } catch (e) { io.log(`${next.id}: could not be put in the sandbox: ${plain(e?.message)}`); }
    }
  }

  // 6. forget the oldest finished rows
  const finished = rows.filter((x) => !OPEN_STATES.includes(x.data.state) && !(x.data.state === 'denied' && !x.data.told)).sort((a, b) => String(a.data.askedAt).localeCompare(String(b.data.askedAt)));
  for (const r of finished.slice(0, Math.max(0, finished.length - GATE_KEEP))) { try { await io.drop(r.db, r.id); } catch { /* next pass */ } }
  return did;
}

/* ================================================================== GitHub (the VPS and the workflow) */

function githubApi(slug, token, agent) {
  if (!SLUG_RE.test(slug)) throw new Error('the repository is not owner/name');
  return async (method, path, body, { soft = false } = {}) => {
    const res = await fetch(`https://api.github.com/repos/${slug}${path}`, {
      method, headers: { authorization: `Bearer ${token()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': agent, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (soft) { let data = null; try { data = await res.json(); } catch { /* no body */ } return { status: res.status, data }; }
    if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path.split('?')[0]}`);
    return res.status === 204 ? {} : res.json();
  };
}

/* ================================================================== the VPS (only below this line is anything real touched) */

function realIo(env) {
  const live = env.AXF_DIR || resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const home = env.SANDBOX_HOME || '/srv/devconsole-sandbox';
  const state = env.SANDBOX_STATE_DIR || '/etc/devconsole-sandbox';
  const slug = env.GATE_REPO || 'MossesX/AmberX-AXF';
  const dbs = (env.GATE_DBS || 'amberx_sandbox').split(/\s+/).filter((d) => DB_RE.test(d));
  const container = env.AXF_DATA_DB || 'axf-data-db';
  const admin = env.AXF_DATA_PG_ADMIN || 'axf';
  const broker = join(live, 'framework/cli/github-token.mjs');
  const keyFile = join(state, 'gate.key');
  const log = (line) => console.log(`[sandbox-gate] ${new Date().toISOString()} ${line}`);
  const psql = (db, sql) => execFileSync('docker', ['exec', '-i', container, 'psql', '-q', '-X', '-At', '-F', '\t', '--set', 'ON_ERROR_STOP=1', '-U', admin, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  // the token is asked for when it is needed and lives in this process only
  const token = () => execFileSync(process.execPath, [broker, 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n').pop();
  const api = githubApi(slug, token, 'amberx-sandbox-gate');
  const rowOk = (db, id) => { if (!DB_RE.test(db) || !ID_RE.test(id)) throw new Error('not a review row'); };
  const quoted = (o) => { const json = JSON.stringify(o); if (json.includes('$gate$')) throw new Error('not a row'); return `$gate$${json}$gate$::jsonb`; };
  const where = (id) => `owner = '${REVIEW_OWNER}' AND tbl = '${REVIEW_TABLE}' AND id = '${id}'`;
  return {
    slug, live, state, keyFile, log, api, db: dbs[0], merge: env.GATE_MERGE !== 'off', now: () => Date.now(),
    sign(answer) { return signAnswer(readFileSync(keyFile, 'utf8'), answer); },
    async rows() {
      const out = [];
      for (const db of dbs) {
        let text = '';
        // a database that is not there yet (before the sandbox's first install) has no rows
        try { text = psql(db, `SELECT id, data::text FROM amberx_rows WHERE owner = '${REVIEW_OWNER}' AND tbl = '${REVIEW_TABLE}' ORDER BY id;\n`); } catch { continue; }
        for (const line of text.split('\n')) {
          const [id, ...rest] = line.split('\t');
          if (!ID_RE.test(id ?? '')) continue;
          try { out.push({ db, id, data: JSON.parse(rest.join('\t')) }); } catch { /* not JSON: not a review */ }
        }
      }
      return out;
    },
    async put(db, id, data) { rowOk(db, id); psql(db, `INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ('${REVIEW_OWNER}', '${REVIEW_TABLE}', '${id}', ${quoted(data)}) ON CONFLICT DO NOTHING;\n`); },
    async mark(db, id, patch, from) {
      rowOk(db, id);
      if (!/^[a-z]+$/.test(from ?? '')) throw new Error('not a state');
      psql(db, `UPDATE amberx_rows SET data = data || ${quoted(patch)}, updated_at = now() WHERE ${where(id)} AND data->>'state' = '${from}';\n`);
    },
    async drop(db, id) { rowOk(db, id); psql(db, `DELETE FROM amberx_rows WHERE ${where(id)};\n`); },
    // the build's own branch, in the sandbox: the live checkout fetches it (read only otherwise), then the sandbox's
    // own installer makes the test copy again from it, under the sandbox tick's lock so the two never overlap
    async sandbox(branch, sha) {
      if (!branchOk(branch) || !SHA_RE.test(sha)) return { ok: false, why: 'not a branch the sandbox copies from' };
      const git = (...args) => execFileSync('git', ['-C', live, '-c', `credential.helper=!${process.execPath} ${broker} credential`, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
      try { git('fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`); } catch { return { ok: false, why: 'the branch could not be fetched' }; }
      if (git('rev-parse', `refs/remotes/origin/${branch}`) !== sha) return { ok: false, moved: true };
      mkdirSync(state, { recursive: true, mode: 0o700 });
      try { execFileSync('flock', [join(state, 'tick.lock'), 'bash', join(live, 'deploy/install-sandbox.sh'), '--reset', branch], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, AXF_DIR: live } }); } catch { return { ok: false, why: 'the sandbox could not be built from it' }; }
      let at = '';
      try { at = execFileSync('git', ['-C', join(home, 'repo'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* no copy */ }
      return at === sha ? { ok: true, sha } : { ok: false, why: 'the sandbox is not running that commit' };
    },
    github: {
      async pulls() {
        const list = await api('GET', '/pulls?state=open&base=main&per_page=100');
        return (Array.isArray(list) ? list : []).map((p) => ({ number: p.number, title: p.title ?? '', body: p.body ?? '', branch: p.head?.ref, sha: p.head?.sha, draft: p.draft === true, sameRepo: p.head?.repo?.full_name === slug }));
      },
      async pull(n) { const p = await api('GET', `/pulls/${n}`); return { state: p.state, merged: p.merged === true, mergeSha: p.merge_commit_sha, sha: p.head?.sha, base: p.base?.ref }; },
      async files(n) { const l = await api('GET', `/pulls/${n}/files?per_page=100`); return (Array.isArray(l) ? l : []).map((f) => f.filename); },
      async checks(sha) { const c = await api('GET', `/commits/${sha}/check-runs?per_page=100`); return (c.check_runs ?? []).map((x) => ({ name: x.name, conclusion: x.conclusion })); },
      async dispatch(payload) { await api('POST', '/dispatches', { event_type: GATE_EVENT, client_payload: payload }); },
      async merge(n, sha) {
        const r = await api('PUT', `/pulls/${n}/merge`, { sha, merge_method: 'merge' }, { soft: true });
        return r.status === 200 && r.data?.merged ? { merged: true, sha: r.data.sha } : { merged: false, why: r.data?.message ?? `GitHub answered ${r.status}` };
      },
      async comment(n, body) { await api('POST', `/issues/${n}/comments`, { body }); },
    },
  };
}

async function install(env) {
  const io = realIo(env);
  mkdirSync(io.state, { recursive: true, mode: 0o700 });
  if (!existsSync(io.keyFile)) { writeFileSync(io.keyFile, newGateKey().privatePem, { mode: 0o600 }); io.log(`made the gate's key (${io.keyFile}, root only; it never leaves the VPS)`); }
  chmodSync(io.keyFile, 0o600);
  const value = publicLineOf(readFileSync(io.keyFile, 'utf8'));
  const have = await io.api('GET', `/actions/variables/${GATE_PUBKEY_VAR}`, null, { soft: true });
  if (have.status === 200 && have.data?.value === value) io.log(`${GATE_PUBKEY_VAR} on GitHub is this key's public half`);
  else {
    const r = have.status === 200 ? await io.api('PATCH', `/actions/variables/${GATE_PUBKEY_VAR}`, { name: GATE_PUBKEY_VAR, value }, { soft: true }) : await io.api('POST', '/actions/variables', { name: GATE_PUBKEY_VAR, value }, { soft: true });
    if (r.status >= 300) throw new Error(`the public key could not be published (GitHub answered ${r.status}): set the repository variable ${GATE_PUBKEY_VAR} (Settings, Secrets and variables, Actions, Variables) to\n${value}`);
    io.log(`published the public half as the repository variable ${GATE_PUBKEY_VAR}`);
  }
  const dir = env.GATE_CRON_DIR || '/etc/cron.d';
  const logFile = env.GATE_LOG || '/var/log/sandbox-gate.log';
  writeFileSync(join(dir, 'sandbox-gate'), `2-59/5 * * * * root flock -n /run/sandbox-gate.lock ${process.execPath} ${join(io.live, 'deploy/sandbox-gate.mjs')} --tick >> ${logFile} 2>&1\n`, { mode: 0o644 });
  io.log(`the gate's tick runs every 5 minutes (${join(dir, 'sandbox-gate')}); its log is ${logFile}`);
  io.log('last step, Brett only: node deploy/branch-protection.mjs apply --yes   (makes the status required; until then nothing is blocked)');
}

async function record(env) {
  const slug = env.GITHUB_REPOSITORY || '';
  const api = githubApi(slug, () => env.GITHUB_TOKEN || '', 'amberx-merge-gate');
  let payload = null;
  try { payload = JSON.parse(env.GATE_PAYLOAD || ''); } catch { throw new Error('refused: no answer was sent'); }
  const r = await recordAnswer(payload, {
    publicLine: env[GATE_PUBKEY_VAR] || '', repo: slug, now: Date.now(),
    github: {
      async pull(n) { const p = await api('GET', `/pulls/${n}`); return { state: p.state, sha: p.head?.sha, base: p.base?.ref }; },
      async status(sha, body) { await api('POST', `/statuses/${sha}`, body); },
    },
  });
  console.log(r.recorded ? `[merge-gate] #${r.pr} ${r.sha.slice(0, 12)}: ${r.status} (${r.description})` : `[merge-gate] nothing recorded: ${r.why}`);
}

async function main() {
  const mode = process.argv[2] ?? '';
  if (mode === '--record') return record(process.env);
  if (mode === '--install') return install(process.env);
  if (mode !== '--tick' && mode !== '--check') { console.error('usage: sandbox-gate.mjs --tick | --check | --install | --record'); process.exit(2); }
  const io = realIo(process.env);
  if (mode === '--check') {
    const rows = (await io.rows()).filter((r) => OPEN_STATES.includes(r.data?.state) || (r.data?.state === 'denied' && !r.data?.told));
    io.log(existsSync(io.keyFile) ? `the gate's key is there (${io.keyFile})` : `no key yet (${io.keyFile}): run --install`);
    if (!rows.length) io.log('no build is waiting');
    for (const r of rows) io.log(`${r.id} (${r.db}): #${r.data.pr} ${plain(r.data.branch, 100)}, ${r.data.state}${r.data.note ? `, ${plain(r.data.note)}` : ''}`);
    return;
  }
  if (!existsSync(io.keyFile)) { io.log(`no key yet (${io.keyFile}): run --install`); process.exit(1); }
  for (const line of await gateTick(io)) io.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`[sandbox-gate] ${e?.message ?? e}`); process.exit(1); });
}
