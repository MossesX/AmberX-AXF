#!/usr/bin/env node
/**
 * The sandbox gate (sandbox-gate@1): a build that changes a screen merges into main only after Brett approved that
 * exact commit in the sandbox; a build that changes nothing on screen does not wait for him and merges by itself
 * once its CI is green (Brett, Dec 28 2026: "You don't need to do things in the sandbox unless it's a UI.").
 * Run as root from the live checkout of AmberX-AXF, by cron; the last mode runs on GitHub.
 *
 *   node deploy/sandbox-gate.mjs --tick      one pass (below)
 *   node deploy/sandbox-gate.mjs --watch     look for a new answer of his every 2 seconds and start a pass for it at
 *                                            once (below: "His answer acts right away"); it starts passes, nothing else
 *   node deploy/sandbox-gate.mjs --check     say what is waiting, whether the sandbox answers and whether main is
 *                                            protected; changes nothing
 *   node deploy/sandbox-gate.mjs --old       the old pull requests that are kept out of Brett's line, grouped
 *   node deploy/sandbox-gate.mjs --install   switch the gate on: check that the sandbox answers with a valid
 *                                            certificate, make the gate's key if there is none, write the cron
 *                                            lines (the watch and the 5-minute timer), and protect main (the ruleset
 *                                            of branch-protection.mjs)
 *   node deploy/sandbox-gate.mjs --record    on GitHub only (.github/workflows/merge-gate.yml): check a signed answer
 *                                            and write the commit status that the merge is blocked on
 *
 * How a build gets through:
 *   1. Every open pull request into main gets a review row for its head commit, whoever opened it and whatever it
 *      changes (screens or not, emergency or not): owner `plugins/sandbox`, table `reviews`, in the sandbox's own
 *      database (`amberx_sandbox`). Nobody has to ask; a build cannot skip it.
 *   1b. The gate judges each row once, from the files the pull request really changes on GitHub (`judgeChange`),
 *      never from what the build says about itself. Only a build whose every file is one the gate knows cannot
 *      change a screen (notes and docs, tests, server code, the installers) passes without him: its row becomes a
 *      no-screen pass (`send: 'noscreen'`), which is signed and sent like an approval, says in plain words that no
 *      screen changed, and stays in the approval history. It goes on from step 4 (CI, then the merge) and is never
 *      put in the sandbox. Anything else waits for him as below: a file that draws (a page, dialog, menu, style,
 *      skin, icon, phone screen or overlay), a file the gate does not know, a list of files it could not read whole,
 *      and the gate's own files. A new commit is a new row, so it is judged again.
 *   2. One at a time, oldest first, the tick puts the build in the sandbox. Work that stays in the sandbox runs no
 *      CI (Brett, Dec 25 2026): the gate starts none and waits for none before it shows a build. Main is pulled into
 *      its branch first if main moved on (a new commit, so a new row that keeps its place in the line). A build
 *      whose CI already ran red, or that conflicts with main, does not hold the line up. Then the test copy is made
 *      again from the build's own branch and the sandbox is rebuilt (`deploy/install-sandbox.sh --reset <branch>`).
 *      The row becomes `showing`, with what changed in plain words (the pull request's own text and files) and
 *      what is known of its checks. The commit gets the status "Waiting for Brett in the sandbox". While a build he
 *      sent live is still being tested or merged the next one waits, so main does not move under the build he is
 *      looking at.
 *   3. Brett sends it live or denies it in the sandbox, by tap or by voice (the Sandbox plugin's `approve` / `deny`).
 *      The plugin only writes his answer into the row. While it waits the build is parked: the row sits there, with
 *      no time cap, no build slot and nothing running.
 *   4. Sent live (approved): the tick signs the answer and sends it to GitHub, where merge-gate.yml checks the
 *      signature and sets the commit status `Sandbox approval (Brett)` to success on that commit only. Only now is
 *      CI started on that commit (once, if it has not run). Nothing merges until it is green: then the tick merges
 *      that exact commit (the merge names the commit; GitHub refuses if the branch moved). Main is live: the live
 *      installers pick it up as always. The row says where the send is, in plain words (`stage` and `note`): sent
 *      (CI asked for), testing (CI running), live (merged), or failed and why (CI red, or it never reported).
 *   5. Denied: the status says so, the pull request gets his note, and the row stays denied. A different version is
 *      a new commit on the branch: the tick sees it and it goes back to step 1, until he approves.
 *   6. If the code has to change to merge (main moved on, a conflict, CI red), the new commit is a new row: back to
 *      the sandbox, asked again. An approval never carries over to another commit.
 *   7. Tweaks sent live with the sandbox's one switch (amberx-edit-landing@1, "Send it live") are not asked a second
 *      time: flipping the switch was his approval of exactly those tweaks. The landing tick (`devconsole-land.mjs`)
 *      puts them on a branch and writes the commit it pushed into the landing's row. A pull request that is that
 *      landing (its branch, that exact commit, only the files the landing names, each one an asset a landing may
 *      write) gets its row as already approved (`sentLanding`), and goes on from step 4. If the code has to change
 *      to merge, the new commit is not the one he sent: it is a row like any other, shown and asked again.
 *   8. Taking a send back before it is live: a row he sent that carries `back` (his "take it back", written like his
 *      answer) is told to GitHub as denied, so that commit can no longer merge. After it merged, tweaks are taken
 *      back by a landing that puts the files back (the switch's "Take it back"); a whole build by a new build.
 *
 * His answer acts right away: pressing or saying Approve or Deny (or taking a send back) only writes the row, and
 * the watch (`--watch`, the second cron line) sees that row within 2 seconds and starts a pass for it at once, instead
 * of leaving it to the timer. The pass it starts is the same `--tick` under the same lock (`GATE_LOCK`), so every rule
 * above holds as it is and there is one pass at a time: when a pass is already running, the watch waits for it to end
 * and runs the next one straight after. Right after his approval was sent it starts one more pass, which starts CI on
 * that commit. The watch starts a pass once for each answer; an answer that could not be sent (GitHub did not take
 * it) is tried again by the timer, which stays as the backup: every 5 minutes, whatever the watch does.
 *
 * A no-screen pass is checked twice: merge-gate.yml, from main's copy of this file, reads the pull request's files
 * itself and refuses the pass when any of them could change a screen, whatever the signed answer says.
 *
 * Why a build cannot skip it: main's ruleset requires the status `Sandbox approval (Brett)` from GitHub Actions
 * (`deploy/branch-protection.mjs`), with no bypass. Only merge-gate.yml writes it, it always runs from main (never
 * from the build's branch), and it writes success only for an answer signed with the gate's key, which is on the VPS
 * (root only) and nowhere else. The public half, which can check an answer and never make one, is `GATE_PUBLIC_LINE`
 * below: main's copy of this file is the one the workflow runs, so changing it is itself a build he has to approve.
 *
 * While main is not protected (the server's GitHub token may not manage repository rules), GitHub itself stops
 * nobody: the new console's pipeline still waits for his answer (its `land` reads this gate's status and merges
 * nothing without it), but the old console's Pipeline v1 does not read the gate yet and still lands a build on green
 * tests (its half is kept on branch claude/pv1-p-b8e1af14 until Brett lets it past rule 24), and a merge by hand or
 * by another tool would go through. The tick says so ONCE, not every pass: one row
 * (`plugins/sandbox`, table `gate`, id `main`) that the Sandbox page shows as one plain line with what he has to do,
 * one notice to his phone through Phone Connect (`phone-connect.tell`, the same key is sent once), and one block in
 * the log. It says so again only when it changes (protected, switched off, not protected again). The moment the
 * token may, the same pass creates the ruleset and the line goes away by itself.
 *
 * Old pull requests: the ones that were open before the gate was switched on (`GATE_OLD_UPTO` and lower) get no row
 * and never reach his line, until he says what to do with them. Nothing closes them. `--old` lists them, grouped.
 *
 * Environment (names only): AXF_DIR (the live checkout; this script's), SANDBOX_HOME (/srv/devconsole-sandbox),
 *   SANDBOX_STATE_DIR (/etc/devconsole-sandbox), GATE_DBS ("amberx_sandbox"), GATE_REPO (MossesX/AmberX-AXF),
 *   GATE_MERGE (on | off: off leaves the merge to the repo's merge queue), GATE_CRON_DIR (/etc/cron.d), GATE_LOG
 *   (/var/log/sandbox-gate.log), GATE_WATCH_MS (2000: how often the watch looks), AXF_DATA_DB (axf-data-db), AXF_DATA_PG_ADMIN (axf), GATE_OLD_UPTO (a number: pull
 *   requests up to it are old; 0 lets them all in), GATE_LET_IN (numbers of old pull requests he let in), GATE_NOTE_DBS ("amberx_sandbox amberx":
 *   where the "main is not protected" line is written), GATE_PHONE (off: no phone notice; the console asked is
 *   AXF_DEVCONSOLE_CONTAINER / AXF_DEVCONSOLE_DOMAIN, as in deploy/devconsole-phone.mjs). On GitHub:
 *   GITHUB_TOKEN, GITHUB_REPOSITORY, SANDBOX_GATE_PUBKEY (used only if this file names no key), GATE_PAYLOAD.
 *
 * Switched off (the default since Dec 30 2026): the Pipeline setting `sandboxGate` ("Ask me in the sandbox before a
 * build lands", owner only; `GATE_SWITCH`) is off, missing or cannot be read. Then --tick and --watch do nothing: no
 * row is written or changed (denials and the history stay as they are), the sandbox is not rebuilt, no status is sent,
 * nobody is told and nothing merges; --install refuses, so main's ruleset is never created with "Sandbox approval
 * (Brett)" in it. The pipeline lands builds on green CI. If that status is still required on main, each pass says so
 * plainly as STUCK in the log (`offLines`). Switched on, the gate is as below.
 *
 * Roll back: rm -f /etc/cron.d/sandbox-gate   (rows and the key stay; with the status still required nothing merges,
 * so also take it out of the ruleset: node deploy/branch-protection.mjs off --yes --why "…")
 */
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REQUIRED_CHECKS, RULESET_NAME, notReporting, ruleset } from './branch-protection.mjs';
import { LAND_TABLE, checkLanding, landBranch } from './devconsole-land.mjs';
import { door as consoleDoor } from './devconsole-phone.mjs';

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
/**
 * The public half of the gate's key (the private half is /etc/devconsole-sandbox/gate.key on the VPS, root only).
 * merge-gate.yml checks every answer against this line, from main's copy of this file.
 */
export const GATE_PUBLIC_LINE = 'MCowBQYDK2VwAyEAosKUqWnkrI/lQLD3nOIVEOXCsps+rauVNa5n3c3tWYw=';
/**
 * Pull requests up to this number were open before the gate was switched on (Dec 24 2026: 128 of them). They get no
 * row and never reach Brett's line until he says what to do with them; nothing closes them.
 */
export const GATE_OLD_UPTO = 1249;
/**
 * While a build he sent live is this fresh and not merged yet (CI runs after the send now), the next build is not put
 * in the sandbox. One whose send failed does not hold the line.
 */
export const GATE_MERGE_WAIT_MS = 90 * 60 * 1000;
/** Where a send is, in plain words: the `stage` of a row he approved. */
export const GATE_STAGES = Object.freeze(['sent', 'testing', 'live', 'failed']);
/** How many builds at the head of the line one pass looks at to find the one that is ready. */
export const GATE_LOOK = 10;
/** The workflow that is CI (started on the build's branch when it has not run on its head commit). */
export const GATE_CI_WORKFLOW = 'android.yml';
/** A signed answer older than this is not recorded (an old approval cannot be played back after a later denial). */
export const GATE_FRESH_MS = 60 * 60 * 1000;
/** A row left `building` this long was cut off half way (a reboot): it is asked again. */
export const GATE_STUCK_MS = 60 * 60 * 1000;
/** Finished rows kept. */
export const GATE_KEEP = 200;
/** The one lock every pass takes (the timer's and the watch's): one pass at a time. */
export const GATE_LOCK = '/run/sandbox-gate.lock';
/** The watch's own lock: one watch at a time (cron starts it every minute; a second one leaves at once). */
export const GATE_WATCH_LOCK = '/run/sandbox-gate-watch.lock';
/** How often the watch looks for a new answer of his. */
export const GATE_WATCH_MS = 2000;
/** How long the watch waits for a pass that is already running to end before it gives the answer to the timer. */
export const GATE_WATCH_WAIT_S = 60 * 60;
/** A watch leaves after this long, or when this file changed (cron starts the new one within the minute). */
export const GATE_WATCH_LIFE_MS = 6 * 60 * 60 * 1000;

/**
 * The switch (Brett, Dec 30 2026: "I want the sandbox shut off. I don't want to use that as a gate."): the Pipeline
 * plugin's setting `sandboxGate` ("Ask me in the sandbox before a build lands"), off by default, changed only by the
 * owner. It is read where the pipeline host reads the plugin's settings: the console's `pipeline.switch` command,
 * whose answer carries them (`settings`). Only a plain `true` is on; a missing value, a missing store or one that
 * cannot be read is off.
 */
export const GATE_SWITCH = 'sandboxGate';
export const GATE_SWITCH_COMMAND = 'pipeline.switch';
export const GATE_OFF_LINE = 'The sandbox gate is switched off (Pipeline setting "Ask me in the sandbox before a build lands"): builds land on green CI and nothing waits for Brett in the sandbox.';

/** The one row that says whether main is protected (the Sandbox page reads it): table, id and frame. */
export const NOTE_TABLE = 'gate';
export const NOTE_ID = 'main';
export const NOTE_FRAME = 'sandbox-gate-note@1';

/** What a signed answer may say, and the commit status each becomes. */
export const GATE_STATES = Object.freeze({ pending: 'pending', approved: 'success', denied: 'failure', failed: 'error', noscreen: 'success' });
/** A row the gate let through because no screen changed carries this in `send`; the signed answer says `noscreen`. */
export const GATE_NO_SCREEN = 'noscreen';
/** Rows the tick still has work on. `denied`, `merged`, `closed` and `failed` are finished. */
export const OPEN_STATES = Object.freeze(['asked', 'building', 'showing', 'approved', 'merging']);

const SHA_RE = /^[0-9a-f]{40}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const DB_RE = /^[a-z][a-z0-9_]{0,62}$/;
const ID_RE = /^v[0-9]{6}-[0-9a-f]{12}$/;
const SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
/** The gate's own files: a build that changes one is called out before he approves it. */
const GATE_FILES = Object.freeze(['deploy/sandbox-gate.mjs', 'deploy/branch-protection.mjs', 'deploy/install-sandbox.sh', 'deploy/devconsole-land.mjs']);
/** GitHub lists at most this many files of a pull request: at or past it the list cannot be trusted to be whole. */
export const GATE_FILES_MAX = 3000;
/** Notes, session logs and the tracker: written by every build, drawn by none (pictures in a report included). */
const NOTES_RE = /^(_claude|sessions|changes)\/|^tracker\.json$/;
/** Tests, drills and benches, by name: they run in CI and draw nothing. */
const TEST_RE = /(^|[./_-])(test|bench|drill)\.(ts|mts|mjs|js|py|sh)$|(^|\/)test_[^/]+\.py$|^framework\/spec\/check-[^/]+\.(mjs|mts)$/;
/** Files that draw: what is on a page, dialog, menu, style, skin, icon, phone screen or overlay. */
const SCREEN_RE = /\.(tsx|jsx|vue|css|html|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|otf|kt|kts|java|xml)$|(^|\/)assets\/|(^|\/)(main\.mjs|screen\.ts|plugin\.json|app\.manifest\.json)$/;
/**
 * Files the gate knows cannot change a screen: docs and text, server code (Python, SQL, the container files), the
 * installers and host scripts of deploy/, the data service, and the build tools. The list is short on purpose: a
 * file that is not on it counts as a screen change.
 */
const QUIET_RE = /\.(md|txt|py|sql|toml)$|(^|\/)(Dockerfile[^/]*|\.dockerignore|\.gitignore|\.gitattributes|requirements[^/]*\.txt|compose\.ya?ml)$|^deploy\/.+\.(sh|mjs|cron|service|timer|conf)$|^services\/.+\.(sh|json|ya?ml|conf)$|^framework\/(cli|deploy|catalog)\/.+\.(mjs|json|sh)$/;

/**
 * What one changed file is to the gate, by its path alone: `gate` (the gate's own files and the CI workflows: he
 * always sees those), `quiet` (cannot change a screen), `screen` (draws), or `unknown` (the gate cannot tell, so
 * it counts as a screen change). Pure.
 */
export function fileKind(path) {
  const p = typeof path === 'string' ? path : '';
  if (!p || p !== p.trim() || p.startsWith('/') || p.split('/').includes('..')) return 'unknown';
  if (GATE_FILES.includes(p) || p.startsWith('.github/')) return 'gate';
  if (NOTES_RE.test(p)) return 'quiet';
  if (TEST_RE.test(p)) return 'quiet';
  if (SCREEN_RE.test(p)) return 'screen';
  return QUIET_RE.test(p) ? 'quiet' : 'unknown';
}

/**
 * Does this pull request change a screen? Judged from the files it really changes: `change` is what GitHub lists,
 * `{ total, files: [{ path, was }] }` (`total` = how many files GitHub says it changes, `was` = the old name of a
 * renamed file, judged too). Answers `{ screens, kind, why, names }`: `screens` false only when the whole list was
 * read and every file is one the gate knows cannot change a screen. Anything it cannot tell counts as a screen
 * change. `why` is one plain line for Brett. Pure.
 */
export function judgeChange(change) {
  const waits = (kind, why, names = []) => ({ screens: true, kind, why, names: names.slice(0, 10) });
  const list = Array.isArray(change?.files) ? change.files : null;
  const total = change?.total;
  if (!list || !Number.isInteger(total) || total < 1 || total >= GATE_FILES_MAX || list.length !== total || list.some((f) => typeof f?.path !== 'string' || !f.path)) {
    return waits('unknown', 'The gate could not read every file this build changes, so it counts as a screen change and waits for you.');
  }
  const by = { gate: [], screen: [], unknown: [], quiet: [] };
  for (const f of list) {
    by[fileKind(f.path)].push(f.path);
    if (f.was !== undefined && f.was !== null && f.was !== f.path) by[fileKind(f.was)].push(String(f.was));
  }
  const some = (names) => `${names.slice(0, 3).map((n) => plain(n, 100)).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
  if (by.screen.length) return waits('screen', `It changes what is on screen (${some(by.screen)}): look at it here in the sandbox.`, by.screen);
  if (by.unknown.length) return waits('unknown', `The gate cannot tell whether it changes a screen (${some(by.unknown)}), so it counts as one: look at it here in the sandbox.`, by.unknown);
  if (by.gate.length) return waits('gate', `No screen changes, but it changes the merge gate or the CI workflows (${some(by.gate)}), and those always wait for you.`, by.gate);
  return { screens: false, kind: 'none', why: `No screen changed: ${total === 1 ? 'its one file is' : `all ${total} of its files are`} notes, tests or server code, so it did not wait for you. It merges by itself once CI is green.`, names: [] };
}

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
export function statusOf(answer, { reach = null } = {}) {
  const words = {
    pending: reach && reach.ok === false ? `Waiting for Brett, but the sandbox does not answer from outside: ${plain(reach.why, 70)}` : 'Waiting for Brett in the sandbox (parked, no time cap)',
    approved: 'Brett approved this exact commit in the sandbox',
    denied: `Brett denied it in the sandbox${answer.note ? `: ${answer.note}` : ''}`,
    failed: `It could not be put in the sandbox${answer.note ? `: ${answer.note}` : ''}`,
    noscreen: 'No screen changed (notes, tests or server code only): not waiting for Brett, it merges once CI is green',
  }[answer.state];
  return { state: GATE_STATES[answer.state], context: GATE_CONTEXT, description: words.slice(0, 140), target_url: SANDBOX_URL };
}

/**
 * On GitHub: record a signed answer. `github` is `pull(n)`, `status(sha, body)` and `changes(n)` (the files the
 * pull request really changes). Answers what it did; throws only for an answer that is not the gate's, or a no-screen
 * pass for a pull request that GitHub's own list of files says could change a screen (the run goes red and nothing
 * is written).
 */
export async function recordAnswer(payload, { publicLine, repo, now, github, reach = null }) {
  const c = checkAnswer(payload, { publicLine, repo, now });
  if (!c.ok) throw new Error(`refused: ${c.why}`);
  const a = c.answer;
  const p = await github.pull(a.pr);
  if (p.state !== 'open' || p.base !== 'main') return { recorded: false, why: `pull request #${a.pr} is not open against main` };
  if (p.sha !== a.sha) return { recorded: false, why: `pull request #${a.pr} has moved on to another commit: the answer was for ${a.sha.slice(0, 12)}` };
  if (a.state === GATE_NO_SCREEN) {
    // checked again here, from main's copy of the rule and GitHub's own list: the signed answer alone is not enough
    let change = null;
    try { change = github.changes ? await github.changes(a.pr) : null; } catch { change = null; }
    const j = change && change.sha === a.sha ? judgeChange(change) : null;
    if (!j || j.screens) throw new Error(`refused: a no-screen pass for pull request #${a.pr}, but ${j ? `its files say otherwise (${j.kind}: ${j.names.map((n) => plain(n, 100)).join(', ') || 'the list could not be read whole'})` : 'its files could not be read for that commit'}. It waits for Brett in the sandbox`);
  }
  const status = statusOf(a, { reach });
  await github.status(a.sha, status);
  return { recorded: true, pr: a.pr, sha: a.sha, status: status.state, description: status.description };
}

/* ================================================================== the sandbox from outside, CI, the old ones */

/**
 * Does the sandbox answer over https with a certificate that checks out? Any answer below 500 counts (the wall's
 * "sign in" is an answer). `get(url)` is the request (fetch by default: it refuses a bad certificate). Never throws.
 */
export async function reachSandbox(get = (url) => fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(20000) }), url = SANDBOX_URL) {
  if (!/^https:\/\//.test(url)) return { ok: false, url, why: 'not an https address' };
  try {
    const res = await get(url);
    const status = Number(res?.status) || 0;
    return status > 0 && status < 500 ? { ok: true, url, status } : { ok: false, url, status, why: `it answered ${status || 'nothing'}` };
  } catch (e) {
    const cause = e?.cause?.code || e?.cause?.message || e?.code || e?.name || 'no answer';
    return { ok: false, url, why: /CERT|SSL|TLS|SELF_SIGNED|ALTNAME/i.test(String(cause)) ? `the certificate does not check out (${plain(cause, 60)})` : `no answer (${plain(cause, 60)})` };
  }
}

const GOOD = ['success', 'skipped', 'neutral'];
/**
 * Where CI stands on a commit: `none` (a required check has not reported and nothing is running), `running`, `red`
 * (with the failed names) or `green` (every required check reported and nothing failed). Pure.
 */
export function ciOf(checks = [], required = []) {
  const done = checks.filter((c) => c.conclusion);
  const bad = done.filter((c) => !GOOD.includes(c.conclusion));
  if (bad.length) return { state: 'red', failed: bad.slice(0, 5).map((c) => plain(c.name, 60)) };
  if (done.length < checks.length) return { state: 'running' };
  const have = new Set(done.map((c) => c.name));
  return checks.length && required.every((name) => have.has(name)) ? { state: 'green' } : { state: 'none' };
}

/** Is this pull request one of the old ones (open before the gate was on) that he has not let in? Pure. */
export const isOld = (number, { upTo = GATE_OLD_UPTO, letIn = [] } = {}) => Number.isInteger(number) && number <= upTo && !letIn.includes(number);

/**
 * The old pull requests, grouped for Brett: drafts apart, then by what made them (the branch's family) and the month
 * they were opened. Pure. Each group: `{ group, draft, count, numbers, from, to }`.
 */
export function groupOld(pulls, opts = {}) {
  const family = (branch) => {
    const b = String(branch ?? '');
    if (/^claude\/pv1-/.test(b)) return 'pipeline builds (claude/pv1-…)';
    if (/^lander\//.test(b)) return 'lander builds (lander/…)';
    if (/^land\//.test(b)) return 'console landings (land/…)';
    if (/^(fable|rebuild|harvest)\//.test(b)) return 'rebuilds (fable/…, rebuild/…, harvest/…)';
    if (/^claude\//.test(b)) return 'session builds (claude/…)';
    return 'other branches';
  };
  const groups = new Map();
  for (const p of pulls.filter((x) => x && isOld(x.number, opts)).sort((a, b) => a.number - b.number)) {
    const day = String(p.createdAt ?? '').slice(0, 10);
    const name = `${p.draft ? 'drafts (not ready, never in the line)' : 'ready'}: ${family(p.branch)}, opened ${day.slice(0, 7) || 'unknown'}`;
    const g = groups.get(name) ?? { group: name, draft: p.draft === true, count: 0, numbers: [], from: day, to: day };
    g.count += 1; g.numbers.push(p.number); if (day && (!g.from || day < g.from)) g.from = day; if (day > g.to) g.to = day;
    groups.set(name, g);
  }
  return [...groups.values()].sort((a, b) => Number(a.draft) - Number(b.draft) || a.group.localeCompare(b.group));
}

/* ================================================================== tweaks sent live with the one switch */

/**
 * Is this pull request a landing Brett sent live with the sandbox's switch, exactly as he sent it? `landings` are the
 * landing rows of the sandbox's database (`{ owner, id, data }`), `files` the paths the pull request changes. Answers
 * the landing, or null: then the build is asked like any other. Pure.
 *
 * Everything has to hold: the row says it was sent live and is in CI with this pull request, the branch is that
 * landing's own, the head commit is the very one the landing tick pushed, the row is still a landing a tick would
 * take (`checkLanding`: only assets a landing may write), and the pull request changes nothing but its files.
 */
export function sentLanding(pull, landings = [], files = []) {
  if (!pull || !Number.isInteger(pull.number) || !SHA_RE.test(pull.sha ?? '') || !/^land\//.test(pull.branch ?? '')) return null;
  for (const r of landings) {
    const d = r?.data;
    if (!d || typeof d !== 'object' || d.send?.live !== true || d.state !== 'ci' || d.back) continue;
    if (d.pr !== pull.number || d.branch !== pull.branch || d.head !== pull.sha) continue;
    if (d.id !== r.id || r.owner !== `apps/${d.app}` || pull.branch !== landBranch(d.app, r.id)) continue;
    const c = checkLanding(d);
    if (!c.ok) continue;
    const may = new Set(c.files.map((f) => f.path));
    if (!files.length || files.length > may.size || !files.every((f) => may.has(f))) continue;
    return { id: r.id, app: d.app, ciAskedAt: typeof d.ciAskedAt === 'string' && Number.isFinite(Date.parse(d.ciAskedAt)) ? d.ciAskedAt : '', undo: typeof d.undo === 'string' && d.undo !== '', title: plain(d.title, 160), changes: (Array.isArray(d.changes) ? d.changes : []).slice(0, 25).map((x) => plain(x?.summary, 160)).filter(Boolean), files: [...may] };
  }
  return null;
}

/* ================================================================== the tick */

/** What a review row shows of a build: what changed in plain words, and the proof it works. Pure. */
export function describeBuild({ pull, files = [], checks = [], judged = null }) {
  const names = files.map((f) => plain(f, 160)).filter(Boolean);
  const kinds = new Set(files.map((f) => fileKind(f)));
  const screens = kinds.has('screen') || kinds.has('unknown');
  // why it waits for him: the gate's own judgement when it read the pull request's files, else what the names say
  const why = judged?.why ? plain(judged.why, 400)
    : kinds.has('screen') ? 'It changes what is on screen: look at it here in the sandbox.'
      : kinds.has('unknown') ? 'The gate cannot tell whether it changes a screen, so it counts as one: look at it here in the sandbox.'
        : 'Nothing on screen changes: this is what changed and the proof it works.';
  const done = checks.filter((c) => c.conclusion);
  const good = done.filter((c) => GOOD.includes(c.conclusion));
  const bad = done.filter((c) => !GOOD.includes(c.conclusion));
  const running = checks.length - done.length;
  const proof = !checks.length ? 'CI has not run on this commit: it runs when you send it live, and nothing merges until it is green.'
    : `${good.length} of ${checks.length} checks passed${bad.length ? `; failed: ${bad.slice(0, 5).map((c) => plain(c.name, 60)).join(', ')}` : ''}${running ? `; ${running} still running` : ''}.`;
  return {
    title: plain(pull.title, 160),
    changed: plain(pull.body, 900) || 'The build wrote nothing about this change.',
    files: { count: names.length, names: names.slice(0, 25) },
    screens,
    look: `${why}${names.some((f) => f.startsWith('.github/')) ? ' Careful: it changes the CI workflows, which is where the merge gate lives. Read that change before approving.' : ''}${names.some((f) => GATE_FILES.includes(f)) ? ' Careful: it changes the merge gate itself (who may approve, or what main requires). Read that change before approving.' : ''}`,
    proof,
  };
}

/**
 * Is the gate switched on? `io.settings()` answers the Pipeline plugin's settings (the store the pipeline host reads).
 * Answers `{ on, why }`: on only for a plain `true` under `sandboxGate`; no reader, no answer, an answer that is not
 * settings, or no value is off. Never throws.
 */
export async function gateSwitch(io) {
  if (typeof io?.settings !== 'function') return { on: false, why: 'the Pipeline\'s settings cannot be read here' };
  let s = null;
  try { s = await io.settings(); } catch (e) { return { on: false, why: `the Pipeline's settings could not be read (${plain(e?.message, 120) || 'no answer'})` }; }
  if (!s || typeof s !== 'object' || Array.isArray(s) || !(GATE_SWITCH in s)) return { on: false, why: `the Pipeline's setting "${GATE_SWITCH}" is not set` };
  return s[GATE_SWITCH] === true ? { on: true, why: '' } : { on: false, why: `the Pipeline's setting "${GATE_SWITCH}" is off` };
}

/**
 * What a pass says while the gate is off. `p` is what GitHub says of main's ruleset (read only: `protection({ make:
 * false })`). The gate's ruleset requires "Sandbox approval (Brett)", which nobody writes while the gate is off, so
 * while it is active no build can merge: that is said plainly as stuck, with the way out. Pure.
 */
export function offLines(p = {}) {
  const lines = [GATE_OFF_LINE];
  if (p?.on) lines.push(`STUCK: main's ruleset "${RULESET_NAME}" still requires the status "${GATE_CONTEXT}", which nothing writes while the gate is off, so no build can merge. Take the ruleset off (node deploy/branch-protection.mjs off --yes --why "sandbox gate switched off") or switch the gate back on.`);
  return lines;
}

/**
 * The pass of a gate that is switched off: it only looks (read only) whether main still requires the gate's status,
 * and says so. No row, no sandbox, no status, no notice, no merge, and the ruleset is never created. Never throws.
 */
export async function gateOff(io) {
  let p = {};
  try { p = io.protection ? await io.protection({ make: false }) : {}; } catch { p = {}; }
  return offLines(p);
}

/**
 * One pass. `io` is everything outside this process: `slug`, `merge` (false = leave merging to the queue), `rows()`
 * (every review row), `put(db, id, data)`, `mark(db, id, patch, from)` (only while the row is still in state `from`),
 * `drop(db, id)`, `db` (where new rows go), `github` (`pulls()`, `pull(n)`, `files(n)`, `checks(sha)`, `changes(n)` (the files it really changes: `{ sha, total, files: [{ path, was }] }`), `dispatch
 * (payload)`, `merge(n, sha)`, `comment(n, body)`, `behind(n)` (has main moved on past the branch), `update(n, sha)`
 * (pull main into the branch), `startCi(branch)`), `sandbox(branch, sha)` (put that commit in the sandbox), `sign
 * (answer)`, `log`, `now()`, and optionally `required` (the checks CI has to report), `oldUpTo` and `letIn` (the old
 * pull requests kept out) and `sends()` (the sandbox's landing rows in CI: tweaks he sent live with the switch).
 * Answers what it did, for the log and the test.
 */
export async function gateTick(io) {
  // switched off: nothing at all. No row is written or changed (his denials and the gate's history stay as they are),
  // the sandbox is not rebuilt, no status is sent, nobody is told and nothing merges
  if (!(await gateSwitch(io)).on) return [];
  const did = [];
  const stamp = () => new Date(io.now()).toISOString();
  const rows = (await io.rows()).filter((r) => ID_RE.test(r.id) && r.data && typeof r.data === 'object' && r.data.$axf === REVIEW_FRAME && Number.isInteger(r.data.pr) && SHA_RE.test(r.data.sha ?? ''));
  const old = { upTo: io.oldUpTo ?? 0, letIn: io.letIn ?? [] };
  // the old ones (open before the gate was on) are kept out of his line until he says what to do with them
  const pulls = (await io.github.pulls()).filter((p) => p && Number.isInteger(p.number) && SHA_RE.test(p.sha ?? '') && branchOk(p.branch) && p.sameRepo && !p.draft && !isOld(p.number, old));
  const byPr = new Map(pulls.map((p) => [p.number, p]));
  const mark = async (r, patch) => { await io.mark(r.db, r.id, patch, r.data.state); Object.assign(r.data, patch); };
  const say = async (r, note) => { if (note !== r.data.note) await mark(r, { note }); };
  // where a send is, in plain words: sent, testing, live, or failed and why
  const tell = async (r, stage, note) => { if (stage !== r.data.stage || note !== r.data.note) await mark(r, { stage, note }); };
  // a build keeps its place in the line through every new commit: the line is ordered by when it was first asked
  const lineAt = (r) => String(r.data.since || r.data.askedAt);
  // main moved on past the branch: pull main in. The new commit is a new row (pass 1 closes this one)
  const pullMain = async (r) => {
    if (!(await io.github.behind(r.data.pr))) return { behind: false };
    const u = await io.github.update(r.data.pr, r.data.sha);
    return { behind: true, ok: u.ok === true, why: plain(u.why, 100) };
  };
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
        if (was.state === 'open') continue; // a draft, an old one, or not listed this time: leave it parked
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
  let sends = null;
  for (const p of pulls) {
    if (rows.some((r) => r.data.pr === p.number && r.data.sha === p.sha)) continue;
    // tweaks he sent live with the switch: that flip was his approval of exactly this commit, he is not asked again
    let sent = null;
    if (io.sends && /^land\//.test(p.branch)) {
      try { sends ??= await io.sends(); sent = sentLanding(p, sends, await io.github.files(p.number)); } catch (e) { io.log(`#${p.number}: the landing it may be could not be read, so it is asked like any build: ${plain(e?.message)}`); }
    }
    const before = rows.filter((r) => r.data.pr === p.number).sort((a, b) => String(a.data.askedAt).localeCompare(String(b.data.askedAt)));
    const lastNo = [...before].reverse().find((r) => r.data.state === 'denied');
    const data = {
      $axf: REVIEW_FRAME, kind: 'review', pr: p.number, branch: p.branch, sha: p.sha, state: 'asked', askedAt: stamp(), round: before.length + 1,
      ...(before.length ? { since: before.map(lineAt).sort()[0] } : {}),
      title: plain(p.title, 160), url: `https://github.com/${io.slug}/pull/${p.number}`,
      ...(lastNo ? { after: plain(lastNo.data.note, 300) || 'denied, no note' } : {}),
      ...(sent ? {
        state: 'approved', answeredAt: stamp(), send: 'tweaks', landing: sent.id, stage: 'sent', screens: true, ...(sent.ciAskedAt ? { ciAskedAt: sent.ciAskedAt } : {}),
        changed: plain(`${sent.undo ? 'Taken back' : 'Sent live'} from the sandbox with the switch: ${sent.changes.join('; ') || sent.title}`, 900),
        files: { count: sent.files.length, names: sent.files.slice(0, 25) },
        look: 'He already saw these tweaks in the sandbox and sent exactly them: he is not asked again unless the code has to change to merge.',
        note: 'Sent: CI is asked for on this commit; nothing merges until it is green',
      } : {}),
    };
    const id = reviewId(p.number, p.sha);
    try { await io.put(io.db, id, data); rows.push({ db: io.db, id, data }); did.push(sent ? `${id}: sent live with the switch, not asked again (#${p.number}, landing ${sent.id})` : `${id}: asked (#${p.number}, round ${data.round})`); } catch (e) { io.log(`${id}: could not be asked: ${plain(e?.message)}`); }
  }

  // 2b. does it change a screen? Judged once for each row, from the files the pull request really changes. Only a
  //     build the gate knows changes no screen passes without him; a list that cannot be read is tried again next
  //     pass, and the build waits meanwhile
  if (io.github.changes) {
    for (const r of rows.filter((x) => x.data.state === 'asked' && !x.data.judged)) {
      const d = r.data;
      try {
        const change = await io.github.changes(d.pr);
        if (change?.sha !== d.sha) continue; // the branch moved on: pass 1 closes this row, the new commit is judged
        const j = judgeChange(change);
        if (j.screens) { await mark(r, { judged: j.kind, screens: true, waits: plain(j.why, 400) }); continue; }
        const pull = byPr.get(d.pr) ?? { body: '' };
        const names = change.files.map((f) => plain(f.path, 160)).filter(Boolean);
        await mark(r, {
          state: 'approved', judged: 'none', send: GATE_NO_SCREEN, passedAt: stamp(), stage: 'sent', screens: false,
          changed: plain(pull.body, 900) || 'The build wrote nothing about this change.',
          files: { count: names.length, names: names.slice(0, 25) }, look: plain(j.why, 400),
          note: 'Sent: no screen changed, so it does not wait for Brett; CI is asked for on this commit and nothing merges until it is green',
        });
        did.push(`${r.id}: no screen changed, not put in the sandbox and not waiting for Brett (#${d.pr}, ${names.length} ${names.length === 1 ? 'file' : 'files'})`);
      } catch (e) { io.log(`${r.id}: its files could not be read, so it waits like a screen change and is judged again next pass: ${plain(e?.message)}`); }
    }
  }

  // 3a. a send he took back before it was live: that commit can no longer merge
  for (const r of rows.filter((x) => (x.data.state === 'approved' || x.data.state === 'merging') && x.data.back)) {
    const note = 'taken back by Brett before it was live';
    try {
      await send(r, 'denied', note);
      await io.github.comment(r.data.pr, `**Taken back in the sandbox** (commit \`${r.data.sha.slice(0, 12)}\`): Brett sent it live and took it back before it merged. This commit does not merge. A new commit on this branch goes back to the sandbox and is asked again.`).catch(() => {});
      await mark(r, { state: 'denied', told: true, stage: 'failed', note: `Failed: ${note}`, doneAt: stamp() }); did.push(`${r.id}: taken back before it merged (#${r.data.pr})`);
    } catch (e) { io.log(`${r.id}: taking it back could not be sent: ${plain(e?.message)}`); }
  }

  // 3. sent live and told to GitHub: CI runs now (never before he sent it), and that exact commit merges once it is
  //    green and everything else GitHub requires is too
  const fresh = (r) => r.data.stage !== 'failed' && io.now() - Date.parse(r.data.at || '') < GATE_MERGE_WAIT_MS;
  // a build Brett sent live that is still on its way into main: a no-screen pass merges right after it, never under it
  const hisOnTheWay = (me) => rows.some((x) => x !== me && x.data.send !== GATE_NO_SCREEN && !x.data.back && (x.data.state === 'approved' || (x.data.state === 'merging' && fresh(x))));
  for (const r of rows.filter((x) => x.data.state === 'merging')) {
    const d = r.data;
    const quiet = d.send === GATE_NO_SCREEN;
    const again = quiet ? 'is judged again' : 'comes back to the sandbox';
    try {
      const ci = ciOf(await io.github.checks(d.sha), io.required ?? []);
      if (ci.state === 'red') { await tell(r, 'failed', `Failed: CI failed on this commit (${ci.failed.join(', ')}). It did not merge; a fix is a new commit, which ${again}`); continue; }
      if (ci.state === 'none') {
        if (!d.ciAskedAt) { await io.github.startCi(d.branch); await mark(r, { ciAskedAt: stamp(), stage: 'sent', note: 'Sent: CI was started on this commit; nothing merges until it is green' }); did.push(`${r.id}: sent live, CI started (#${d.pr})`); }
        else if (io.now() - Date.parse(d.ciAskedAt) > GATE_STUCK_MS) await tell(r, 'failed', 'Failed: CI was started on this commit and never reported. Start it again on the branch, or push a new commit');
        continue;
      }
      if (ci.state === 'running') { await tell(r, 'testing', 'Testing: CI is running on this commit; it goes live when CI is green'); continue; }
      if (io.merge === false) { await tell(r, 'testing', 'Testing: CI is green; the merge queue merges it'); continue; } // the queue merges; pass 1 sees it merged
      if (quiet && hisOnTheWay(r)) { await tell(r, 'testing', 'Testing: CI is green; it merges right after the build Brett sent live, so main does not move under that one'); continue; }
      const m = await io.github.merge(d.pr, d.sha);
      if (m.merged) { await mark(r, { state: 'merged', mergedSha: SHA_RE.test(m.sha ?? '') ? m.sha : '', doneAt: stamp(), stage: 'live', note: 'Live: merged into main; the live console picks it up within minutes' }); did.push(`${r.id}: merged (#${d.pr})`); }
      else {
        // main moved on after he sent it: the code has to change to merge, so it goes back to the sandbox
        const moved = await pullMain(r).catch(() => ({ behind: false }));
        if (moved.behind && moved.ok) { await tell(r, 'failed', `Failed: main moved on before it merged. Main was pulled into the branch and the new commit ${again}`); did.push(`${r.id}: main pulled in after the approval (#${d.pr})`); }
        else if (moved.behind) await tell(r, 'failed', `Failed: main moved on and cannot be pulled into the branch (${moved.why || 'a conflict'})`);
        else await tell(r, 'testing', `Testing: CI is green; not merged yet: ${plain(m.why, 160) || 'GitHub is still waiting on its other checks'}`);
      }
    } catch (e) { io.log(`${r.id}: the merge could not be tried: ${plain(e?.message)}`); }
  }

  // 4. his answers: sign them and send them to GitHub
  for (const r of rows.filter((x) => x.data.state === 'approved')) {
    const quiet = r.data.send === GATE_NO_SCREEN;
    try {
      await send(r, quiet ? GATE_NO_SCREEN : 'approved');
      await mark(r, { state: 'merging', at: stamp(), stage: 'sent', note: quiet ? 'Sent: no screen changed, so it does not wait for Brett; CI is asked for on this commit and nothing merges until it is green' : 'Sent: CI is asked for on this commit; nothing merges until it is green' });
      did.push(quiet ? `${r.id}: no screen changed, the pass was sent to GitHub (#${r.data.pr})` : `${r.id}: approved, sent to GitHub (#${r.data.pr})`);
    } catch (e) { io.log(`${r.id}: the ${quiet ? 'no-screen pass' : 'approval'} could not be sent: ${plain(e?.message)}`); }
  }
  for (const r of rows.filter((x) => x.data.state === 'denied' && !x.data.told)) {
    const note = plain(r.data.note, 300);
    try {
      await send(r, 'denied', note);
      await io.github.comment(r.data.pr, `**Denied in the sandbox** (commit \`${r.data.sha.slice(0, 12)}\`, round ${r.data.round ?? 1}).\n\n${note ? `Brett's note: ${note}` : 'No note.'}\n\nA different version is a new commit on this branch: it goes back to the sandbox and is asked again.`);
      await mark(r, { told: true, doneAt: stamp() }); did.push(`${r.id}: denied, sent to GitHub (#${r.data.pr})`);
    } catch (e) { io.log(`${r.id}: the denial could not be sent: ${plain(e?.message)}`); }
  }

  // 5. the sandbox is one place: when nothing is in it waiting for him, and no build he sent live is still on its way
  //    into main, the first build in the line goes in (main pulled in; no CI: that runs when he sends it live)
  if (!rows.some((x) => x.data.state === 'showing' || x.data.state === 'building' || (x.data.state === 'merging' && fresh(x)))) {
    const line = rows.filter((x) => x.data.state === 'asked').sort((a, b) => lineAt(a).localeCompare(lineAt(b)) || a.id.localeCompare(b.id));
    for (const next of line.slice(0, GATE_LOOK)) {
      const d = next.data;
      const fail = async (note) => {
        await mark(next, { state: 'failed', note, doneAt: stamp() });
        await send(next, 'failed', note).catch((e) => io.log(`${next.id}: the failure could not be sent: ${plain(e?.message)}`));
        did.push(`${next.id}: failed (${note})`);
      };
      try {
        const checks = await io.github.checks(d.sha).catch(() => []);
        const ci = ciOf(checks, io.required ?? []);
        // CI that already ran red, and a conflict with main, do not hold the line up: the next build is looked at
        if (ci.state === 'red') { await say(next, `CI failed on this commit (${ci.failed.join(', ')}): it could not merge as it is, so it is not shown; a fix is a new commit`); continue; }
        const moved = await pullMain(next);
        if (moved.behind && !moved.ok) { await fail(plain(`main cannot be pulled into the branch (${moved.why || 'a conflict'})`, 100)); continue; }
        if (moved.behind) { await say(next, 'main moved on: main was pulled into the branch, and the new commit is asked in its place'); did.push(`${next.id}: main pulled into the branch (#${d.pr})`); break; }
        // nothing is tested here: work that stays in the sandbox runs no CI
        await mark(next, { state: 'building', at: stamp() });
        const put = await io.sandbox(d.branch, d.sha);
        if (put.moved) { await mark(next, { state: 'asked', note: 'the branch moved while it was being put in the sandbox' }); did.push(`${next.id}: not shown (the branch moved)`); break; }
        if (!put.ok) { await fail(plain(put.why, 100) || 'the sandbox could not be built from it'); break; }
        const files = await io.github.files(d.pr).catch(() => []);
        const pull = byPr.get(d.pr) ?? { title: d.title, body: '' };
        await mark(next, { state: 'showing', shownAt: stamp(), note: '', ...describeBuild({ pull, files, checks, judged: d.waits ? { why: d.waits } : null }) });
        await send(next, 'pending').catch((e) => io.log(`${next.id}: "waiting" could not be sent: ${plain(e?.message)}`));
        did.push(`${next.id}: in the sandbox, waiting for Brett (#${d.pr})`);
        break;
      } catch (e) { io.log(`${next.id}: could not be put in the sandbox: ${plain(e?.message)}`); break; }
    }
  }

  // 6. forget the oldest finished rows
  const finished = rows.filter((x) => !OPEN_STATES.includes(x.data.state) && !(x.data.state === 'denied' && !x.data.told)).sort((a, b) => String(a.data.askedAt).localeCompare(String(b.data.askedAt)));
  for (const r of finished.slice(0, Math.max(0, finished.length - GATE_KEEP))) { try { await io.drop(r.db, r.id); } catch { /* next pass */ } }
  return did;
}

/* ================================================================== his answer acts right away (the watch) */

/**
 * The rows a pass has work on right now because of something he said: an answer not sent to GitHub yet (approved,
 * denied; a no-screen pass the gate made itself is sent the same way), a send he took back, and an approval that was sent and whose CI has not been asked for. Each has a `key`
 * that changes when what he said changes, and `what` in plain words. Nothing else starts a pass early: a build
 * waiting for him, CI that is running and the line itself are the timer's. Pure.
 */
export function answersWaiting(rows = []) {
  const out = [];
  for (const r of rows) {
    const d = r?.data;
    if (!ID_RE.test(r?.id ?? '') || !d || typeof d !== 'object' || d.$axf !== REVIEW_FRAME || !Number.isInteger(d.pr) || !SHA_RE.test(d.sha ?? '')) continue;
    const add = (tag, what) => out.push({ id: r.id, pr: d.pr, key: `${r.id}:${tag}`, what });
    if ((d.state === 'approved' || d.state === 'merging') && d.back) add(`${d.state}:back`, 'he took the send back');
    else if (d.state === 'approved') add('approved', d.send === GATE_NO_SCREEN ? 'no screen changed: its pass is sent, it does not wait for him' : 'he approved it');
    else if (d.state === 'denied' && !d.told) add('denied', 'he denied it');
    else if (d.state === 'merging' && !d.ciAskedAt && d.stage !== 'failed') add('merging:ci', 'his approval was sent: CI is started on that commit');
  }
  return out;
}

/**
 * Which of the waiting answers are new to the watch. `seen` is the set of keys it already started a pass for; the
 * answer is `{ fresh, seen }` with the new set: the keys still waiting, so an answer that is done is forgotten and
 * one that could not be sent is not tried again by the watch (the timer does that). Pure.
 */
export function watchStep(seen, waiting) {
  const fresh = waiting.filter((w) => !seen.has(w.key));
  return { fresh, seen: new Set(waiting.map((w) => w.key)) };
}

/**
 * The watch: look for a new answer, and start a pass for it at once. `io` is `waiting()` (the review rows a pass may
 * have work on), `pass()` (run one pass: it waits for a pass that is already running, so there is one at a time),
 * `alive()` (false = leave), `sleep(ms)`, `every` and `log`. It starts passes and does nothing else: it signs
 * nothing, sends nothing and writes no row. Answers how many passes it started, for the test.
 */
export async function gateWatch(io) {
  // switched off: the watch has nothing to look for and leaves at once (cron starts the next one, which looks again)
  if (!(await gateSwitch(io)).on) return 0;
  let seen = new Set();
  let passes = 0;
  let trouble = '';
  while (io.alive()) {
    let waiting = null;
    try { waiting = answersWaiting(await io.waiting()); if (trouble) io.log('the watch can read his answers again'); trouble = ''; } catch (e) {
      // said once, not every 2 seconds; the timer goes on by itself
      const why = plain(e?.message) || 'no answer';
      if (why !== trouble) io.log(`the watch could not read his answers (${why}); it keeps trying, and the timer still runs every 5 minutes`);
      trouble = why;
    }
    if (waiting) {
      const step = watchStep(seen, waiting);
      seen = step.seen;
      if (step.fresh.length) {
        io.log(`the watch starts a pass now, not at the timer: ${step.fresh.map((w) => `${w.id} (#${w.pr}): ${w.what}`).join('; ')}`);
        try { await io.pass(); } catch (e) { io.log(`the pass the watch started did not finish (${plain(e?.message) || 'no reason given'}); the timer tries again within 5 minutes`); }
        passes += 1;
        continue; // look again at once: the pass may have left the next thing to do (CI to start after his approval)
      }
    }
    await io.sleep(io.every);
  }
  return passes;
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

/**
 * The files a pull request really changes, as GitHub lists them: every page, with how many GitHub says there are and
 * the commit the list is of. A list that moved while it was read is not a list of one commit: it throws.
 */
export async function changesOf(api, n) {
  const p = await api('GET', `/pulls/${n}`);
  const files = [];
  for (let page = 1; page <= GATE_FILES_MAX / 100; page++) {
    const list = await api('GET', `/pulls/${n}/files?per_page=100&page=${page}`);
    if (!Array.isArray(list)) throw new Error('GitHub did not list the files');
    files.push(...list.map((f) => ({ path: f.filename, ...(f.previous_filename ? { was: f.previous_filename } : {}) })));
    if (list.length < 100) break;
  }
  const after = await api('GET', `/pulls/${n}`);
  if (!p.head?.sha || after.head?.sha !== p.head.sha) throw new Error('the branch moved while its files were read');
  return { sha: p.head.sha, total: after.changed_files, files };
}

/* ================================================================== the VPS (only below this line is anything real touched) */

function realIo(env) {
  const live = env.AXF_DIR || resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const home = env.SANDBOX_HOME || '/srv/devconsole-sandbox';
  const state = env.SANDBOX_STATE_DIR || '/etc/devconsole-sandbox';
  const slug = env.GATE_REPO || 'MossesX/AmberX-AXF';
  const dbs = (env.GATE_DBS || 'amberx_sandbox').split(/\s+/).filter((d) => DB_RE.test(d));
  const oldUpTo = /^[0-9]+$/.test(env.GATE_OLD_UPTO ?? '') ? Number(env.GATE_OLD_UPTO) : GATE_OLD_UPTO;
  const letIn = (env.GATE_LET_IN || '').split(/[\s,]+/).filter((n) => /^[0-9]+$/.test(n)).map(Number);
  const noteDbs = (env.GATE_NOTE_DBS || 'amberx_sandbox amberx').split(/\s+/).filter((d) => DB_RE.test(d));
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
  let settings = null;
  return {
    // the Pipeline plugin's settings, where the pipeline host reads them (the console's pipeline.switch answer);
    // asked once per process. An answer that is not ok throws, which gateSwitch reads as off
    settings() {
      settings ??= consoleDoor(env).run(GATE_SWITCH_COMMAND).then((r) => {
        if (r?.ok !== true) throw new Error(plain(r?.message || r?.code || 'the console refused', 120));
        return r.settings;
      });
      return settings;
    },
    slug, live, state, keyFile, log, api, db: dbs[0], merge: env.GATE_MERGE !== 'off', now: () => Date.now(),
    required: REQUIRED_CHECKS, oldUpTo, letIn,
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
    // the watch's look, every 2 seconds: only the rows a pass may have work on, and only what says so
    async waiting() {
      const out = [];
      let read = 0;
      let last = null;
      for (const db of dbs) {
        let text = '';
        try {
          text = psql(db, `SELECT id, jsonb_build_object('$axf', data->'$axf', 'pr', data->'pr', 'sha', data->'sha', 'state', data->'state', 'back', data->'back', 'told', data->'told', 'ciAskedAt', data->'ciAskedAt', 'stage', data->'stage', 'send', data->'send')::text FROM amberx_rows WHERE owner = '${REVIEW_OWNER}' AND tbl = '${REVIEW_TABLE}' AND data->>'state' IN ('approved', 'merging', 'denied') AND NOT (data->>'state' = 'denied' AND coalesce(data->>'told', '') = 'true') ORDER BY id;\n`);
          read += 1;
        } catch (e) { last = e; continue; }
        for (const line of text.split('\n')) {
          const [id, ...rest] = line.split('\t');
          if (!ID_RE.test(id ?? '')) continue;
          try { out.push({ db, id, data: JSON.parse(rest.join('\t')) }); } catch { /* not JSON: not a review */ }
        }
      }
      if (!read) throw new Error(plain(String(last?.stderr || last?.message || 'the database did not answer').split('\n')[0], 120));
      return out;
    },
    // one pass, started by the watch: the same --tick under the same lock as the timer's. A pass that is already
    // running is waited for, so the answer is handled as soon as it ends; a fresh process, so always the live code
    async pass() {
      execFileSync('flock', ['-w', String(GATE_WATCH_WAIT_S), GATE_LOCK, process.execPath, fileURLToPath(import.meta.url), '--tick'], { stdio: ['ignore', 'inherit', 'inherit'] });
    },
    every: /^[0-9]{3,6}$/.test(env.GATE_WATCH_MS ?? '') ? Number(env.GATE_WATCH_MS) : GATE_WATCH_MS,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    async put(db, id, data) { rowOk(db, id); psql(db, `INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ('${REVIEW_OWNER}', '${REVIEW_TABLE}', '${id}', ${quoted(data)}) ON CONFLICT DO NOTHING;\n`); },
    async mark(db, id, patch, from) {
      rowOk(db, id);
      if (!/^[a-z]+$/.test(from ?? '')) throw new Error('not a state');
      psql(db, `UPDATE amberx_rows SET data = data || ${quoted(patch)}, updated_at = now() WHERE ${where(id)} AND data->>'state' = '${from}';\n`);
    },
    async drop(db, id) { rowOk(db, id); psql(db, `DELETE FROM amberx_rows WHERE ${where(id)};\n`); },
    // the landings of the sandbox's own database that are in CI: tweaks he may have sent live with the switch
    async sends() {
      const out = [];
      for (const db of dbs) {
        let text = '';
        try { text = psql(db, `SELECT owner, id, data::text FROM amberx_rows WHERE tbl = '${LAND_TABLE}' AND owner LIKE 'apps/%' AND data->>'state' = 'ci' ORDER BY id;\n`); } catch { continue; }
        for (const line of text.split('\n')) {
          const [owner, id, ...rest] = line.split('\t');
          if (!owner || !id) continue;
          try { out.push({ db, owner, id, data: JSON.parse(rest.join('\t')) }); } catch { /* not JSON: not a landing */ }
        }
      }
      return out;
    },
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
      // every page: a pull request that is not listed would be one nobody asks him about
      async pulls() {
        const out = [];
        for (let page = 1; page <= 20; page++) {
          const list = await api('GET', `/pulls?state=open&base=main&per_page=100&page=${page}`);
          if (!Array.isArray(list)) break;
          out.push(...list.map((p) => ({ number: p.number, title: p.title ?? '', body: p.body ?? '', branch: p.head?.ref, sha: p.head?.sha, draft: p.draft === true, sameRepo: p.head?.repo?.full_name === slug, createdAt: p.created_at ?? '' })));
          if (list.length < 100) break;
        }
        return out;
      },
      async pull(n) { const p = await api('GET', `/pulls/${n}`); return { state: p.state, merged: p.merged === true, mergeSha: p.merge_commit_sha, sha: p.head?.sha, base: p.base?.ref }; },
      async files(n) { const l = await api('GET', `/pulls/${n}/files?per_page=100`); return (Array.isArray(l) ? l : []).map((f) => f.filename); },
      changes: (n) => changesOf(api, n),
      async checks(sha) { const c = await api('GET', `/commits/${sha}/check-runs?per_page=100`); return (c.check_runs ?? []).map((x) => ({ name: x.name, conclusion: x.conclusion })); },
      async dispatch(payload) { await api('POST', '/dispatches', { event_type: GATE_EVENT, client_payload: payload }); },
      async merge(n, sha) {
        const r = await api('PUT', `/pulls/${n}/merge`, { sha, merge_method: 'merge' }, { soft: true });
        return r.status === 200 && r.data?.merged ? { merged: true, sha: r.data.sha } : { merged: false, why: r.data?.message ?? `GitHub answered ${r.status}` };
      },
      async comment(n, body) { await api('POST', `/issues/${n}/comments`, { body }); },
      // has main moved on past the build's branch (GitHub then refuses the merge: the branch has to be up to date)
      async behind(n) { const p = await api('GET', `/pulls/${n}`); const c = await api('GET', `/compare/main...${p.head.sha}?per_page=1`); return (c.behind_by ?? 0) > 0; },
      // GitHub pulls main into the branch, only if the branch is still at that commit
      async update(n, sha) {
        const r = await api('PUT', `/pulls/${n}/update-branch`, { expected_head_sha: sha }, { soft: true });
        return r.status === 202 ? { ok: true } : { ok: false, why: r.data?.message ?? `GitHub answered ${r.status}` };
      },
      async startCi(branch) { if (!branchOk(branch)) throw new Error('not a branch CI runs on'); await api('POST', `/actions/workflows/${GATE_CI_WORKFLOW}/dispatches`, { ref: branch }); },
    },
    // the one row that says whether main is protected: read from the first database that has it, written to every one
    // (the sandbox's and the live console's: his Sandbox page shows it in both). A database that is not there is skipped
    async note() {
      for (const db of noteDbs) {
        try {
          const text = psql(db, `SELECT data::text FROM amberx_rows WHERE owner = '${REVIEW_OWNER}' AND tbl = '${NOTE_TABLE}' AND id = '${NOTE_ID}';\n`).trim();
          if (text) return JSON.parse(text.split('\n')[0]);
        } catch { /* not there, or not JSON: the next one */ }
      }
      return null;
    },
    async putNote(row) {
      let wrote = 0;
      const at = `owner = '${REVIEW_OWNER}' AND tbl = '${NOTE_TABLE}' AND id = '${NOTE_ID}'`;
      for (const db of noteDbs) {
        try {
          psql(db, `UPDATE amberx_rows SET data = ${quoted(row)}, updated_at = now() WHERE ${at};\nINSERT INTO amberx_rows (owner, tbl, id, data) SELECT '${REVIEW_OWNER}', '${NOTE_TABLE}', '${NOTE_ID}', ${quoted(row)} WHERE NOT EXISTS (SELECT 1 FROM amberx_rows WHERE ${at});\n`);
          wrote += 1;
        } catch { /* a database that is not there yet */ }
      }
      if (!wrote) throw new Error('no database took the row');
    },
    // his phone, through Phone Connect's own command in the live console (it sends the same key once, and keeps to
    // his settings: notices off = not sent). Nothing is sent from here by another road
    async phone(notice) {
      if (env.GATE_PHONE === 'off') return { ok: false, why: 'GATE_PHONE=off' };
      const r = await consoleDoor(env).run('phone-connect.tell', { ...notice, by: 'sandbox-gate' });
      return r.ok === true ? { ok: true, why: plain(r.why ?? r.said ?? '', 160) } : { ok: false, why: plain(r.message || r.code || 'the console refused', 160) };
    },
    // main's ruleset: what GitHub has now, and (make: true) create it when there is none. A ruleset somebody switched
    // off stays off: that is the emergency path of branch-protection.mjs, and only `apply` turns it on again
    async protection({ make = false } = {}) {
      const list = await api('GET', '/rulesets?includes_parents=false', null, { soft: true });
      // GitHub did not say: nothing is known, so nothing is said or changed (the next pass asks again)
      if (list.status !== 200 || !Array.isArray(list.data)) return { on: false, unknown: true, why: `GitHub answered ${list.status} when asked for main's rules` };
      const hit = list.data.find((x) => x.name === RULESET_NAME);
      if (hit) return hit.enforcement === 'active' ? { on: true } : { on: false, off: true, why: `the ruleset "${RULESET_NAME}" is there but switched off (${plain(hit.enforcement, 20)})` };
      if (!make) return { on: false, token: tokenKind(token), why: `main has no ruleset "${RULESET_NAME}"` };
      // never a ruleset that waits for a check CI does not report: every approved build would be blocked for good
      let lost = [];
      try { lost = notReporting(readFileSync(join(live, '.github/workflows', GATE_CI_WORKFLOW), 'utf8')); } catch { lost = [{ check: GATE_CI_WORKFLOW, why: 'the workflow file could not be read' }]; }
      if (lost.length) return { on: false, lost: lost.map((x) => plain(`${x.check}: ${x.why}`, 160)), why: `the ruleset was not created: it would wait for checks CI does not report (${lost.map((x) => plain(x.check, 60)).join('; ')})` };
      const r = await api('POST', '/rulesets', ruleset(), { soft: true });
      return r.status === 201 ? { on: true, made: true } : { on: false, denied: r.status === 403 || r.status === 404, unknown: r.status >= 500 || r.status === 429, token: tokenKind(token), why: `GitHub answered ${r.status} to creating the ruleset${r.data?.message ? ` (${plain(r.data.message, 100)})` : ''}` };
    },
  };
}

/** Which kind of GitHub token the server holds, from its prefix only (never the token): app | fine | classic | unknown. */
export const tokenKind = (token) => {
  let t = '';
  try { t = String(typeof token === 'function' ? token() : token ?? ''); } catch { return 'unknown'; }
  return t.startsWith('ghs_') ? 'app' : t.startsWith('github_pat_') ? 'fine' : t.startsWith('ghp_') ? 'classic' : 'unknown';
};

/** Where on github.com the permission is given, by the kind of token the server holds. One place, plain words. */
const WHERE = Object.freeze({
  app: 'Settings > Developer settings > GitHub Apps > the app this server uses > Permissions & events > Repository permissions > Administration: Read and write > Save, then accept the new permission on its installation',
  fine: 'Settings > Developer settings > Personal access tokens > Fine-grained tokens > the token this server uses > Edit > Repository permissions > Administration: Read and write > Save',
  classic: 'Settings > Developer settings > Personal access tokens > the token this server uses > tick "repo" > Update token (the account has to be an admin of the repository)',
  unknown: 'Settings > Developer settings > the token or GitHub App this server uses > Repository permissions > Administration: Read and write > Save',
});

/**
 * The one plain line for Brett while main is not protected: what it means and what he has to do. `p` is what GitHub
 * said (`protection()`). Pure.
 */
export function protectLine(p = {}) {
  if (p.on) return 'Main is protected: nothing merges without your approval in the sandbox.';
  if (p.lost?.length) return `Main is not protected yet: its rules were not created, because they would wait for checks that CI does not report (${p.lost.join('; ')}) and no approved build could ever merge. This is fixed in the repo (REQUIRED_CHECKS in deploy/branch-protection.mjs), by a build you approve.`;
  if (p.off) return `Main is not protected: its rules ("${RULESET_NAME}") are there but switched off, so a change could reach main without your approval. Turn them back on, on the server: node deploy/branch-protection.mjs apply --yes`;
  return `Main is not protected yet: the new console's pipeline waits for your approval, but the old console's pipeline still lands on green tests and a merge by hand would still go through. Once, on github.com: ${WHERE[p.token] ?? WHERE.unknown}. Nothing is copied and no new token is made; the gate then protects main by itself within 5 minutes.`;
}

/** The same, as the lines the installer prints. */
export const PROTECT_STEPS = Object.freeze([
  'main is NOT protected yet: a merge by hand can still reach main without his approval. The server\'s GitHub token may not change repository rules.',
  `Brett, once, on github.com (signed in as the owner of the repository): ${WHERE.unknown}`,
  'The gate\'s next pass (within 5 minutes) then protects main by itself. Or at once: node deploy/branch-protection.mjs apply --yes',
]);

/**
 * What to say about main's protection, and whether to say it: once when it changes, never every pass. `p` is what
 * GitHub said now, `prev` the row written last time (or null). Answers `{ row, changed, tell }`: `row` is what the
 * Sandbox page shows, `changed` whether it has to be written and logged, `tell` whether his phone is still to be
 * told (only while main is not protected, and only until one notice went out for this spell). A read that says
 * nothing (`unknown`) changes nothing. Pure.
 */
export function protectionNote(p, prev, now) {
  const old = prev && typeof prev === 'object' && prev.$axf === NOTE_FRAME ? prev : null;
  if (!p || p.unknown) return { row: old, changed: false, tell: false };
  const state = p.on ? 'protected' : p.off ? 'off' : 'open';
  const line = protectLine(p);
  if (old && old.state === state && old.line === line) return { row: old, changed: false, tell: state !== 'protected' && !old.toldAt };
  const row = { $axf: NOTE_FRAME, kind: 'gate', state, protected: state === 'protected', line, why: plain(p.why, 200), since: new Date(now).toISOString(), toldAt: '' };
  return { row, changed: true, tell: state !== 'protected' };
}

/** The notice his phone gets, once per spell (Phone Connect sends the same key once). Pure. */
export const protectNotice = (row) => ({
  kind: 'approval', key: `main-not-protected:${row.state}:${row.since}`, url: SANDBOX_URL,
  title: row.state === 'off' ? 'Main is not protected: its rules are switched off' : 'Main is not protected yet: one step on github.com',
  body: row.line,
});

/** The cron line: it runs only once the live checkout's gate knows about the old pull requests (this version or later). */
export const cronLine = ({ node, live, logFile }) => `2-59/5 * * * * root grep -q GATE_OLD_UPTO ${join(live, 'deploy/sandbox-gate.mjs')} && flock -n ${GATE_LOCK} ${node} ${join(live, 'deploy/sandbox-gate.mjs')} --tick >> ${logFile} 2>&1\n`;
/**
 * The watch's cron line: every minute cron makes sure one watch is running (a second one leaves at once: its own
 * lock), only from a live checkout whose gate has the watch. The watch is what makes his answer act right away; the
 * line above stays as the backup.
 */
export const watchLine = ({ node, live, logFile }) => `* * * * * root grep -q GATE_WATCH_MS ${join(live, 'deploy/sandbox-gate.mjs')} && flock -n ${GATE_WATCH_LOCK} ${node} ${join(live, 'deploy/sandbox-gate.mjs')} --watch >> ${logFile} 2>&1\n`;
/** The whole cron file: the watch (his answer acts right away) and the 5-minute timer (the backup). */
export const cronFile = (o) => `# The sandbox gate (deploy/sandbox-gate.mjs): nothing merges into main without Brett's approval in the sandbox.\n# His answer acts right away (the watch); the 5-minute timer is the backup.\n${watchLine(o)}${cronLine(o)}`;
/** A cron file written before the watch, with the watch's line added and every line it had kept as it was. Pure. */
export const withWatch = (text, o) => `${text.endsWith('\n') ? text : `${text}\n`}# His answer acts right away (the watch); the timer above is the backup.\n${watchLine(o)}`;
/** Does a cron file written before the watch still lack its line? Pure. */
export const cronLacksWatch = (text) => typeof text === 'string' && /--tick\b/.test(text) && !/--watch\b/.test(text);

/**
 * Main's protection, every pass: created when there is none and the token may; said once when it is not there (the
 * row the Sandbox page shows, his phone, the log), and once again when it is. `quiet` = a pass of the tick: nothing
 * is logged unless something changed. Never throws.
 */
export async function protect(io, { make, quiet = false }) {
  let p = { on: false, unknown: true, why: 'GitHub could not be asked' };
  try { p = await io.protection({ make }); } catch (e) { p = { on: false, unknown: true, why: plain(e?.message) }; }
  let prev = null;
  try { prev = io.note ? await io.note() : null; } catch { prev = null; }
  const n = protectionNote(p, prev, io.now());
  const say = !quiet || n.changed || p.made === true;
  if (say && p.on) io.log(p.made ? `main is protected now: the ruleset "${RULESET_NAME}" was created (PRs only, CI green, up to date, "${GATE_CONTEXT}", no bypass)` : 'main is protected');
  else if (say && p.unknown) io.log(`whether main is protected is not known: ${p.why}`);
  else if (say) { io.log(`main is NOT protected: ${p.why}`); io.log(protectLine(p)); }
  if (!n.row || !io.putNote) return p;
  let row = n.row;
  if (n.changed) { try { await io.putNote(row); } catch (e) { io.log(`the line for the Sandbox page could not be written: ${plain(e?.message)}`); return p; } }
  if (n.tell && io.phone) {
    // told once: the row remembers it, and Phone Connect sends the same key once whatever happens here
    let sent = { ok: false, why: '' };
    try { sent = await io.phone(protectNotice(row)); } catch (e) { sent = { ok: false, why: plain(e?.message, 160) }; }
    if (sent.ok) {
      row = { ...row, toldAt: new Date(io.now()).toISOString() };
      try { await io.putNote(row); io.log('his phone was told once that main is not protected (through Phone Connect)'); } catch { /* asked again with the same key: Phone Connect drops it */ }
    } else if (n.changed) io.log(`his phone could not be told yet (${sent.why || 'no answer'}); it is tried again each pass until one notice went out`);
  }
  return p;
}

async function install(env) {
  const io = realIo(env);
  // switched off, the gate is never installed: installing would create main's ruleset, which requires its status
  const sw = await gateSwitch(io);
  if (!sw.on) throw new Error(`${GATE_OFF_LINE} Nothing was installed and main's rules were not touched (${sw.why}). Brett switches it on in the Pipeline's settings first.`);
  const reach = await reachSandbox();
  if (!reach.ok) throw new Error(`the sandbox (${SANDBOX_URL}) does not answer with a valid certificate: ${reach.why}. Nothing was switched on: a build would wait where Brett cannot look at it. Fix the sandbox (bash deploy/install-sandbox.sh), then run this again.`);
  io.log(`the sandbox answers with a valid certificate (${SANDBOX_URL}, ${reach.status})`);
  mkdirSync(io.state, { recursive: true, mode: 0o700 });
  if (!existsSync(io.keyFile)) { writeFileSync(io.keyFile, newGateKey().privatePem, { mode: 0o600 }); io.log(`made the gate's key (${io.keyFile}, root only; it never leaves the VPS)`); }
  chmodSync(io.keyFile, 0o600);
  const value = publicLineOf(readFileSync(io.keyFile, 'utf8'));
  if (value === GATE_PUBLIC_LINE) io.log('the key on this server is the one main checks answers against (GATE_PUBLIC_LINE)');
  else throw new Error(`the key on this server is not the one in deploy/sandbox-gate.mjs: GitHub would refuse every answer. Put this line in GATE_PUBLIC_LINE (a pull request, which the old key's owner has to approve), or bring the old key back to ${io.keyFile}:\n${value}`);
  const dir = env.GATE_CRON_DIR || '/etc/cron.d';
  const logFile = env.GATE_LOG || '/var/log/sandbox-gate.log';
  writeFileSync(join(dir, 'sandbox-gate'), cronFile({ node: process.execPath, live: io.live, logFile }), { mode: 0o644 });
  io.log(`his answer starts a pass at once (the watch) and the timer runs every 5 minutes as the backup (${join(dir, 'sandbox-gate')}); its log is ${logFile}`);
  await protect(io, { make: true });
}

/**
 * A gate that was switched on before the watch has a cron file with the timer only: the timer's own pass adds the
 * watch's line, once, so nobody has to run --install again. A gate that is not switched on (no file) stays off.
 * Never throws.
 */
function keepCron(env, io) {
  try {
    const file = join(env.GATE_CRON_DIR || '/etc/cron.d', 'sandbox-gate');
    if (!existsSync(file)) return;
    const text = readFileSync(file, 'utf8');
    if (!cronLacksWatch(text)) return;
    // the timer's line is kept exactly as it is on this server (it is the backup); only the watch's line is added
    writeFileSync(file, withWatch(text, { node: process.execPath, live: io.live, logFile: env.GATE_LOG || '/var/log/sandbox-gate.log' }), { mode: 0o644 });
    io.log(`the watch was added to the gate's cron file (${file}): his answer now starts a pass at once; the timer stays as the backup`);
  } catch (e) { io.log(`the watch could not be added to the gate's cron file: ${plain(e?.message)}`); }
}

async function record(env) {
  const slug = env.GITHUB_REPOSITORY || '';
  const api = githubApi(slug, () => env.GITHUB_TOKEN || '', 'amberx-merge-gate');
  let payload = null;
  try { payload = JSON.parse(env.GATE_PAYLOAD || ''); } catch { throw new Error('refused: no answer was sent'); }
  // GitHub's runner is outside: when a build starts waiting, check that Brett can reach the sandbox it waits in
  const reach = payload?.state === 'pending' ? await reachSandbox() : null;
  const r = await recordAnswer(payload, {
    publicLine: GATE_PUBLIC_LINE || env[GATE_PUBKEY_VAR] || '', repo: slug, now: Date.now(), reach,
    github: {
      async pull(n) { const p = await api('GET', `/pulls/${n}`); return { state: p.state, sha: p.head?.sha, base: p.base?.ref }; },
      async status(sha, body) { await api('POST', `/statuses/${sha}`, body); },
      changes: (n) => changesOf(api, n),
    },
  });
  console.log(r.recorded ? `[merge-gate] #${r.pr} ${r.sha.slice(0, 12)}: ${r.status} (${r.description})` : `[merge-gate] nothing recorded: ${r.why}`);
  if (reach) console.log(reach.ok ? `[merge-gate] the sandbox answers from outside with a valid certificate (${reach.status})` : `::error::The sandbox (${SANDBOX_URL}) does not answer from outside: ${reach.why}`);
  if (reach && !reach.ok) process.exitCode = 1;
}

async function main() {
  const mode = process.argv[2] ?? '';
  if (mode === '--record') return record(process.env);
  if (mode === '--install') return install(process.env);
  if (!['--tick', '--watch', '--check', '--old'].includes(mode)) { console.error('usage: sandbox-gate.mjs --tick | --watch | --check | --old | --install | --record'); process.exit(2); }
  const io = realIo(process.env);
  if (mode === '--old') {
    const groups = groupOld(await io.github.pulls(), { upTo: io.oldUpTo, letIn: io.letIn });
    const n = (draft) => groups.filter((g) => g.draft === draft).reduce((a, g) => a + g.count, 0);
    console.log(`Old pull requests (open before the gate was on: #${io.oldUpTo} and lower), kept out of Brett's line: ${n(false) + n(true)}. ${n(false)} would line up for his approval if let in; ${n(true)} are drafts. Nothing closes them.`);
    for (const g of groups) console.log(`\n${g.group}: ${g.count} (${g.from} to ${g.to})\n  ${g.numbers.map((x) => `#${x}`).join(' ')}`);
    return;
  }
  const sw = await gateSwitch(io);
  if (!sw.on && mode === '--watch') return; // nothing to watch; cron looks again within the minute
  if (!sw.on && mode === '--tick') { for (const line of await gateOff(io)) io.log(line); return; }
  const keyOk = existsSync(io.keyFile) && publicLineOf(readFileSync(io.keyFile, 'utf8')) === GATE_PUBLIC_LINE;
  if (mode === '--check') {
    const rows = (await io.rows()).filter((r) => OPEN_STATES.includes(r.data?.state) || (r.data?.state === 'denied' && !r.data?.told));
    io.log(keyOk ? `the gate's key is there (${io.keyFile}) and is the one main checks answers against` : `no key, or not the one in deploy/sandbox-gate.mjs (${io.keyFile}): run --install`);
    const reach = await reachSandbox();
    io.log(reach.ok ? `the sandbox answers with a valid certificate (${SANDBOX_URL}, ${reach.status})` : `the sandbox does NOT answer (${SANDBOX_URL}): ${reach.why}`);
    // switched off: main's protection is only looked at, never written down or told to his phone
    if (sw.on) await protect(io, { make: false });
    else { for (const line of await gateOff(io)) io.log(line); io.log(`(${sw.why})`); }
    if (!rows.length) io.log('no build is waiting');
    // a build that changes no screen is never in the sandbox: its row says so (send: noscreen) and where its merge is
    for (const r of rows) io.log(`${r.id} (${r.db}): #${r.data.pr} ${plain(r.data.branch, 100)}, ${r.data.state}${GATE_STAGES.includes(r.data.stage) ? ` (${r.data.stage})` : ''}${r.data.send === GATE_NO_SCREEN ? ', no screen changed (not waiting for Brett)' : ''}${r.data.note ? `, ${plain(r.data.note)}` : ''}`);
    return;
  }
  if (!keyOk) { io.log(`no key, or not the one in deploy/sandbox-gate.mjs (${io.keyFile}): run --install`); process.exit(1); }
  if (mode === '--watch') {
    // it leaves when this file changed (a new version went live) or after its time; cron starts the next one
    const self = fileURLToPath(import.meta.url);
    const stamp = () => { try { return statSync(self).mtimeMs; } catch { return -1; } };
    const [was, since] = [stamp(), Date.now()];
    const n = await gateWatch({ ...io, alive: () => stamp() === was && Date.now() - since < GATE_WATCH_LIFE_MS });
    io.log(`the watch leaves (${stamp() === was ? 'its time is up' : 'a new version of the gate is live'}; it started ${n} ${n === 1 ? 'pass' : 'passes'}); cron starts the next one within the minute`);
    return;
  }
  keepCron(process.env, io);
  // every pass: main stays protected (created when there is none and the token may; said loudly when it may not)
  await protect(io, { make: true, quiet: true });
  for (const line of await gateTick(io)) io.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`[sandbox-gate] ${e?.message ?? e}`); process.exit(1); });
}
