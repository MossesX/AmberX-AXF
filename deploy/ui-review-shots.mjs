#!/usr/bin/env node
/**
 * UI Review shots (ui-review-shots@1): the VPS job behind the one UI Review shots rule. Rules 41 and 67 of the Tighten
 * Up Watchdog review (Dec 7 2026) were the same job said twice (41: every UI change goes to UI Review with desktop and
 * phone shots; 67: the items a build records are really in the live console), so 67 merged into 41 and this job does
 * both halves:
 *
 *   1. Send. For a build that changed UI (the files its branches or its merge touched; with no files to read, the
 *      build's own `ui` flag or its words) the job reads the live console's UI Review. When the build has no desktop or
 *      no phone shot there, it captures the missing ones itself (framework/cli/rebuild-shots.mjs under the agent cap,
 *      the build's screens from framework/core/ui-predict.mjs) and submits them through the UI Review CLI
 *      (`review.mjs submit … --console`), as one item named after the build, in the group
 *      "<build id> - <Mon D h:mm AM/PM>". Shots are sent whether the UI Review hold is on or off.
 *   2. Check. Once the build is installed (its record says so, or the deploy log has a console deploy with its merge
 *      commit in it), every item this job submitted must be in the live console, the build must hold a desktop and a
 *      phone shot there, and every one of those pictures must open from the live console.
 *
 * A miss (shots that could not be captured or sent, an item or a picture that is not in the live console after the
 * install) is a systems check item: a finding kept in this job's state file and raised once per episode through the
 * console's alert hub with the systems check's own key (`system:ui-review-shots:<build>`, source `system`), with the
 * exact steps in it. It closes by itself on the first clean pass.
 *
 * Build-rules row (build-rules@1, the Build rules tab; `node deploy/ui-review-shots.mjs rule --json` prints it):
 *
 *   id       ui-review-submit                    (takes in ui-review-posted, which stays switched off)
 *   title    Every UI change has its desktop and phone shots in the live UI Review
 *   text     Every build that changes UI has desktop and phone shots of it in the live console's UI Review. The VPS
 *            does it (deploy/ui-review-shots.mjs): when a build that changed UI has no shots there, it captures the
 *            missing ones and submits them through review.mjs, and after the build is installed it checks that the
 *            submitted screens are really in the live console. A miss is a systems check item. A build session that
 *            has its own shots still sends them the same way (`review.mjs submit … --console`, desktop and phone).
 *   doer vps · kind mechanical · phase after · check gate:ui-review · autofix ui-review-submit · applies builds · when ui
 *
 *   node deploy/ui-review-shots.mjs run <build> [--worktree <dir>] [--no-capture] [--dry-run] [--json]
 *   node deploy/ui-review-shots.mjs sweep [--days 7] [--no-capture] [--dry-run] [--json]   every recent build with a PR or a merge
 *   node deploy/ui-review-shots.mjs findings [--json]        the open misses
 *   node deploy/ui-review-shots.mjs rule [--json]            the build-rules row above
 *     exit 0: nothing missing · 1: a miss (a systems check item is open) · 2: usage, no such build, console not read
 *
 * State: <AXF_UI_REVIEW_SHOTS_DIR | /opt/axf/.axf-console/ui-review-shots>/state.json (what was submitted per build,
 * when it was verified, the open findings). The console is AXF_CONSOLE_URL + AXF_TOKEN, else the console's env file on
 * the VPS; a token is never printed. `checkBuild` takes every IO call as `io`, so the test drives it with fakes.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../framework/core/ui-predict.mjs';
import * as D from '../framework/core/deploy-log.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SCHEMA = 'ui-review-shots@1';
/** The review rules this job stands for: 41 kept, 67 merged into it. */
export const RULES = Object.freeze([41, 67]);
export const VIEWPORTS = Object.freeze(['desktop', 'phone']);
export const ALERT_PREFIX = 'system:ui-review-shots:';
export const SERVICE = 'ui-review@1';
const BY = 'ui-review-shots';

/** The build-rules row (build-rule@1 fields; the Build rules tab applies it to the store). */
export const RULE = Object.freeze({
  id: 'ui-review-submit',
  title: 'Every UI change has its desktop and phone shots in the live UI Review',
  text: 'Every build that changes UI has desktop and phone shots of it in the live console\'s UI Review. The VPS does it (`deploy/ui-review-shots.mjs`): when a build that changed UI has no shots there, it captures the missing ones and submits them through `review.mjs`, and after the build is installed it checks that the submitted screens are really in the live console. A miss is a systems check item. A build session that has its own shots still sends them the same way (`review.mjs submit … --console`, desktop and phone).',
  doer: 'vps', kind: 'mechanical', phase: 'after', enabled: true, check: 'gate:ui-review', autofix: 'ui-review-submit', briefBlock: 'rules', applies: 'builds', when: Object.freeze({ ui: true }),
  note: 'Tighten Up Watchdog review, rules 41 and 67 (Dec 7 2026): ui-review-posted merged into this rule.',
});
/** The rule that merged into RULE (kept in the store, switched off). */
export const MERGED_RULE = 'ui-review-posted';

const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const line = (v, n = 300) => str(v, n * 4).replace(/\s+/g, ' ').trim().slice(0, n);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const prOf = (v) => { const m = /(\d+)\s*$/.exec(str(v, 300)); return m ? Number(m[1]) : 0; };

/* ------------------------------------------------------------------ pure: the build */

/** Every branch a build's work is on: its own, its steps', the lander's. */
export function branchesOf(build) {
  const b = isObj(build) ? build : {};
  const out = [str(b.branch, 200), ...(Array.isArray(b.steps) ? b.steps.map((s) => str(s?.branch, 200)) : []), b.id ? `lander/${str(b.id, 120)}` : '', b.id ? `claude/${str(b.id, 120)}` : ''];
  return [...new Set(out.map((x) => x.trim()).filter(Boolean))];
}

/** The merge on a build's record (the `landed` evidence, the build's own, the lander's last merge). */
export function mergeOf(build) {
  const b = isObj(build) ? build : {};
  const l = isObj(b.landed) ? b.landed : {};
  const m = isObj(b.landing?.lastMerge) ? b.landing.lastMerge : {};
  const mergedAt = str(l.mergedAt, 40) || str(b.mergedAt, 40) || str(m.at, 40);
  return { merged: !!mergedAt, mergedAt, sha: D.normSha(l.sha) || D.normSha(m.sha), pr: Number(l.pr) || Number(m.pr) || prOf(b.pr) };
}

/**
 * Did the build change UI? The files it touched decide when there are any (a build whose words say "screen" and
 * whose files are all scripts changed no UI); with no files to read, its `ui` flag, else its words.
 */
export function changedUi(build, files = []) {
  const list = (Array.isArray(files) ? files : []).map((f) => str(f, 400)).filter(Boolean);
  if (list.length) return P.touchesUi({}, list);
  return typeof build?.ui === 'boolean' ? build.ui : P.touchesUi(build, []);
}

/* ------------------------------------------------------------------ pure: what the live console holds */

/** The live UI Review items of one build: by build id, by any of its branches, by its PR. */
export function itemsFor(items, build) {
  const id = str(build?.id, 120); const branches = new Set(branchesOf(build)); const pr = mergeOf(build).pr || prOf(build?.pr);
  return (Array.isArray(items) ? items : []).filter((it) => isObj(it) && !str(it.id, 80).startsWith('pack:')
    && ((id && str(isObj(it.build) ? it.build.id : it.build, 120) === id) || (it.branch && branches.has(str(it.branch, 200))) || (pr && prOf(it.pr) === pr)));
}

/** An item's real pictures (a predicted mockup or a "before" is not a shot of the build's UI). */
export const realShots = (item) => (Array.isArray(item?.shots) ? item.shots : []).filter((s) => isObj(s) && s.src && P.roleOf(s.src) === 'real');
const deviceOf = (s) => (str(s.device, 20) === 'phone' || /(^|[-_.])phone([-_.]|$)/i.test(str(s.src, 400).split('/').pop()) ? 'phone' : 'desktop');

/** How a build's items cover the two viewports. → { items, desktop, phone, missing: ['desktop' | 'phone'] }. */
export function coverage(items) {
  const n = { desktop: 0, phone: 0 };
  for (const it of Array.isArray(items) ? items : []) for (const s of realShots(it)) n[deviceOf(s)] += 1;
  return { items: (items ?? []).length, ...n, missing: VIEWPORTS.filter((v) => !n[v]) };
}

/* ------------------------------------------------------------------ pure: capture + submit */

/**
 * What to capture for the missing viewports: the build's screens (ui-predict's registry, plugin files → their view)
 * as rebuild-shots entries named real-<screen>. → { screens, shots, skipped } (skipped = screens no capture reaches).
 */
export function capturePlanFor(build, files = [], missing = VIEWPORTS, { plugins = {} } = {}) {
  const screens = P.screensFor(build, files, { plugins });
  const shots = P.capturePlan({ screens }, { viewports: [...missing], before: false, role: 'real' });
  const reached = new Set(shots.map((s) => s.name.replace(/^real-/, '')));
  return { screens: screens.filter((s) => reached.has(s.id)), shots, skipped: screens.filter((s) => !reached.has(s.id)) };
}

/** "<build id> - <Mon D h:mm AM/PM>" in the console's zone: the group a headless sender names after its build. */
export function groupName(buildId, now = new Date(), tz = process.env.AXF_SHOT_TZ || 'America/New_York') {
  const d = new Date(now);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(d).replace(/ /g, ' ');
  return `${str(buildId, 120)} - ${day} ${time}`;
}

/** The `review.mjs submit` arguments for the captured pictures (one item, the build as the sender, posted to the console). */
export function submitArgs({ build, files = [], screens = [], missing = VIEWPORTS, now = new Date() } = {}) {
  const id = str(build?.id, 120); const m = mergeOf(build); const branch = branchesOf(build)[0] ?? '';
  const title = line(build?.title, 120) || id;
  const args = ['submit', '--kind', 'screen', '--name', `${title}: ${missing.join(' and ')} shots`.slice(0, 200),
    '--app', str(screens[0]?.app, 60) || 'console-web', '--screen', screens.map((s) => s.title).join(', ').slice(0, 200) || title,
    '--group', groupName(id, now), '--shots', files.join(','), '--build', id, '--source', 'headless', '--by', `build:${id}`,
    '--single-option', 'Captured by the VPS from the build as built: the build sent no shots of its own, so there is one look to show.',
    '--notes', `Captured and sent by the VPS (${BY}): the build had no ${missing.join(' or ')} shots in UI Review.`];
  if (branch) args.push('--branch', branch);
  if (m.pr) args.push('--pr', String(m.pr));
  return [...args, '--console', '--json'];
}

/* ------------------------------------------------------------------ pure: the verdict + the systems check item */

/**
 * The check after the install: every item this job submitted is in the live console, the build holds a desktop and a
 * phone shot there, and every picture opens. `opens` = { <src>: true | false } for the pictures that were asked.
 * → the misses, each { code, why }.
 */
export function verifyMisses({ submitted = [], items = [], opens = {} } = {}) {
  const misses = [];
  const live = new Set(items.map((it) => str(it.id, 80)));
  const gone = submitted.map((s) => str(s.id, 80)).filter((id) => id && !live.has(id));
  if (gone.length) misses.push({ code: 'item-missing', why: `submitted but not in the live console: ${gone.join(', ')}` });
  const cov = coverage(items);
  if (cov.missing.length) misses.push({ code: 'shots-missing', why: `no ${cov.missing.join(' or ')} shot of the build in the live UI Review` });
  const dead = items.flatMap(realShots).map((s) => s.src).filter((src) => opens[src] === false);
  if (dead.length) misses.push({ code: 'picture-missing', why: `${dead.length} picture(s) do not open from the live console: ${dead.slice(0, 4).join(', ')}${dead.length > 4 ? '…' : ''}` });
  return misses;
}

/** The finding kept for a build with misses (the systems check item's record). */
export function findingFor(build, misses, { at = new Date().toISOString(), since = '' } = {}) {
  const id = str(build?.id, 120);
  return { $axf: 'ui-review-shots-finding@1', id: `${BY}:${id}`, build: id, title: line(build?.title, 120) || id, state: 'open', since: since || at, at, misses: misses.map((m) => ({ code: str(m.code, 40), why: line(m.why, 400) })), sig: misses.map((m) => m.code).sort().join('+') };
}

/** The systems check alert for a finding: what is missing, what it costs, the exact steps. */
export function alertFor(finding) {
  const f = finding;
  return {
    source: 'system', key: `${ALERT_PREFIX}${f.build}`, severity: 'error', link: 'view:ui-review',
    title: `UI Review shots missing: ${f.title}`.slice(0, 200),
    body: [`Build ${f.build} changed UI and its shots are not in the live UI Review:`, ...f.misses.map((m) => `• ${m.why}`),
      'What it costs: the UI change is live or landing with nothing to look at or approve.',
      `Fix: node deploy/ui-review-shots.mjs run ${f.build}   (captures and sends what is missing, then checks again)`,
      `By hand: node apps/console-web/plugins/*/review.mjs submit --kind screen --name "…" --app <app> --screen <screen> --group "${f.build} - <Mon D h:mm AM/PM>" --shots a-desktop.png,a-phone.png --build ${f.build} --console`].join('\n').slice(0, 1500),
    meta: { kind: 'ui-review-shots.miss', build: f.build, misses: f.misses.map((m) => m.code), since: f.since },
  };
}

/* ------------------------------------------------------------------ state */

export const liveRoot = (env = process.env) => resolve(env.AXF_CONSOLE_ROOT || '/opt/axf');
export const stateDir = (env = process.env) => resolve(env.AXF_UI_REVIEW_SHOTS_DIR || join(liveRoot(env), '.axf-console', 'ui-review-shots'));
const emptyState = () => ({ $axf: SCHEMA, builds: {}, findings: {} });
export function readState(dir = stateDir()) {
  try { const j = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')); return { ...emptyState(), ...j, builds: isObj(j.builds) ? j.builds : {}, findings: isObj(j.findings) ? j.findings : {} }; } catch { return emptyState(); }
}
export function writeState(state, dir = stateDir()) {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'state.json'); const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600 }); renameSync(tmp, f);
}

/* ------------------------------------------------------------------ the job, one build */

/**
 * One build, both halves. `io` = { changedFiles(build), listItems(), installed(build), checkout(build), capture({ repo,
 * shots, out }), submit(args), opens(src), alert(alert), resolveAlert(key), plugins() }; each may be async and each
 * failure is a reason in the result, never a throw. `state` is read and changed in place (the caller saves it).
 * → { build, ui, ok, action, missing, submitted, installed, verified, misses, finding, alerted, why }
 */
export async function checkBuild({ build, io, state = emptyState(), now = () => new Date(), capture = true, dry = false } = {}) {
  const id = str(build?.id, 120);
  const out = { $axf: SCHEMA, build: id, ui: false, ok: true, action: 'none', missing: [], submitted: [], installed: false, verified: false, misses: [], finding: null, alerted: false, why: '' };
  if (!id) return { ...out, ok: false, action: 'skipped', why: 'no build named' };
  const at = now().toISOString();
  const mem = isObj(state.builds[id]) ? state.builds[id] : (state.builds[id] = { submitted: [] });
  if (!Array.isArray(mem.submitted)) mem.submitted = [];
  let files = []; try { files = (await io.changedFiles(build)) || []; } catch { files = []; }
  out.ui = changedUi(build, files);
  if (!out.ui) { mem.checkedAt = at; mem.ui = false; return { ...out, why: 'the build changed no UI' }; }
  mem.ui = true;

  let all; try { all = await io.listItems(); } catch (e) { return { ...out, ok: false, action: 'skipped', why: `the live UI Review was not read: ${line(e?.message || e, 200)}` }; }
  let mine = itemsFor(all, build);
  const misses = [];
  out.missing = coverage(mine).missing;

  // 1. send what is missing
  if (out.missing.length && capture) {
    let plugins = {}; try { plugins = (await io.plugins?.()) || {}; } catch { plugins = {}; }
    const plan = capturePlanFor(build, files, out.missing, { plugins });
    let repo = ''; try { repo = str(await io.checkout(build), 1000); } catch { repo = ''; }
    if (!plan.shots.length) misses.push({ code: 'cannot-capture', why: `no capture reaches the build's screen(s) (${plan.skipped.map((s) => s.title).join(', ') || 'none found'}): the shots have to be sent by hand` });
    else if (!repo) misses.push({ code: 'cannot-capture', why: 'no checkout with the build in it to capture from (no worktree, and the merge is not in the live checkout yet)' });
    else if (dry) out.action = 'would-capture';
    else {
      try {
        const pics = (await io.capture({ repo, shots: plan.shots, build })) || [];
        const got = new Set(pics.map((f) => deviceOf({ src: f })));
        const short = out.missing.filter((v) => !got.has(v));
        if (!pics.length || short.length) misses.push({ code: 'capture-failed', why: `the capture gave no ${short.length ? short.join(' or ') : 'pictures'} (${plan.screens.map((s) => s.title).join(', ')})` });
        if (pics.length) {
          const r = await io.submit(submitArgs({ build, files: pics, screens: plan.screens, missing: out.missing.filter((v) => got.has(v)), now: now() }));
          const item = r?.item;
          if (!item?.id) throw new Error('UI Review answered without an item');
          const rec = { id: str(item.id, 80), at, viewports: [...got], screens: plan.screens.map((s) => s.id), shots: pics.length };
          mem.submitted.push(rec); out.submitted.push(rec); out.action = 'submitted';
          try { all = await io.listItems(); mine = itemsFor(all, build); } catch { /* the check below runs on the next pass */ }
        }
      } catch (e) { misses.push({ code: 'send-failed', why: `capture or submit failed: ${line(e?.message || e, 240)}` }); }
    }
  }

  // 2. after the install: is it really there?
  try { out.installed = !!(await io.installed(build)); } catch { out.installed = false; }
  if (out.installed && !dry) {
    const opens = {};
    for (const s of mine.flatMap(realShots)) { try { opens[s.src] = !!(await io.opens(s.src)); } catch { opens[s.src] = false; } }
    const found = verifyMisses({ submitted: mem.submitted, items: mine, opens });
    // a capture that could not run is already said: the "no shots" line would only repeat it
    const said = misses.length > 0;
    for (const m of found) if (!(m.code === 'shots-missing' && said)) misses.push(m);
    out.verified = !misses.length;
    if (out.verified) mem.verifiedAt = at;
  }
  mem.checkedAt = at;
  out.misses = misses; out.ok = !misses.length;

  // 3. a miss is a systems check item; a clean pass closes it
  const open = state.findings[id];
  if (dry) return { ...out, finding: misses.length ? findingFor(build, misses, { at, since: open?.since }) : null };
  if (misses.length) {
    const f = findingFor(build, misses, { at, since: open?.since });
    f.alertedAt = open?.sig === f.sig ? open.alertedAt || '' : '';
    if (!f.alertedAt) { try { if (await io.alert(alertFor(f))) { f.alertedAt = at; out.alerted = true; } } catch { /* sent again on the next pass */ } }
    state.findings[id] = f; out.finding = f; out.action = out.action === 'submitted' ? 'submitted' : 'miss';
  } else if (open) {
    delete state.findings[id];
    try { await io.resolveAlert(`${ALERT_PREFIX}${id}`); } catch { /* the hub closes it when the key goes quiet */ }
    if (out.action === 'none') out.action = 'cleared';
  }
  return out;
}

/** The builds a sweep looks at: a PR or a merge on record, touched in the last `days`, not verified yet. */
export function sweepList(builds, state = emptyState(), { now = Date.now(), days = 7 } = {}) {
  const since = now - days * 86_400_000;
  return (Array.isArray(builds) ? builds : []).filter((b) => {
    if (!isObj(b) || !b.id) return false;
    const m = mergeOf(b);
    if (!m.merged && !m.pr) return false;
    const mem = state.builds?.[b.id];
    if ((mem?.ui === false && m.merged) || (mem?.verifiedAt && !state.findings?.[b.id])) return false;
    const t = Date.parse(m.mergedAt || b.updatedAt || b.createdAt || '');
    return state.findings?.[b.id] ? true : Number.isFinite(t) && t >= since;
  });
}

/* ------------------------------------------------------------------ IO (the VPS) */

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
const checkouts = (env) => [...new Set([liveRoot(env), ROOT])].filter((d) => existsSync(join(d, '.git')));

/** Where the console is and its token: the environment, else the console's env file on the VPS. Never printed. */
export function consoleEnv(env = process.env) {
  const fromFile = (name) => { try { const m = readFileSync(env.AXF_CONSOLE_ENV || join(liveRoot(env), '.axf-console', 'env'), 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm')); return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : ''; } catch { return ''; } };
  const tok = env.AXF_TOKEN || fromFile('AXF_TOKEN');
  const url = env.AXF_CONSOLE_URL || fromFile('AXF_CONSOLE_URL') || (!env.AXF_TOKEN && tok ? 'https://console.amberxai.com' : '');
  return { url: url.replace(/\/+$/, ''), tok };
}

/** The UI Review CLI: the review.mjs of the console plugin that provides ui-review@1 (found by what it provides). */
export function reviewCli(root = ROOT) {
  const dir = join(root, 'apps/console-web/plugins');
  for (const f of existsSync(dir) ? readdirSync(dir).sort() : []) {
    try { const j = JSON.parse(readFileSync(join(dir, f, 'plugin.json'), 'utf8')); if ((j.provides ?? []).some((p) => String(p).endsWith(SERVICE)) && existsSync(join(dir, f, 'review.mjs'))) return join(dir, f, 'review.mjs'); } catch { /* not a plugin */ }
  }
  return '';
}

function pluginTitles(root = ROOT) {
  const dir = join(root, 'apps/console-web/plugins'); const out = {};
  for (const f of existsSync(dir) ? readdirSync(dir) : []) { try { const j = JSON.parse(readFileSync(join(dir, f, 'plugin.json'), 'utf8')); out[f] = j.tabable?.label || j.name || f; } catch { /* not a plugin */ } }
  return out;
}

/** The IO of the real job. `opts.worktree` names the checkout to capture from. */
export function defaultIo({ env = process.env, worktree = '' } = {}) {
  const cli = reviewCli();
  const review = (args) => {
    if (!cli) throw new Error(`no console plugin provides ${SERVICE} with a review.mjs`);
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 180_000, maxBuffer: 256 * 1024 * 1024 });
    if (r.error || r.status !== 0) throw new Error(line(r.stderr || r.error?.message || `review.mjs exited ${r.status}`, 300));
    return JSON.parse(r.stdout);
  };
  const api = async (path, body) => {
    const { url, tok } = consoleEnv(env);
    if (!url || !tok) throw new Error('no console address or token (AXF_CONSOLE_URL + AXF_TOKEN, or the console env file)');
    return fetch(`${url}${path}`, { method: body ? 'POST' : 'GET', redirect: 'error', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', 'User-Agent': 'axf-ui-review-shots' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
  };
  const hasDeps = (d) => !!d && existsSync(join(d, 'apps/console-web/node_modules'));
  return {
    plugins: () => pluginTitles(),
    changedFiles(build) {
      const m = mergeOf(build); const files = new Set();
      for (const cwd of checkouts(env)) {
        if (m.sha) { const r = git(cwd, ['diff', '--name-only', `${m.sha}^1`, m.sha]); if (r.status === 0) r.stdout.split('\n').filter(Boolean).forEach((f) => files.add(f)); }
        if (!files.size) for (const b of branchesOf(build)) { const r = git(cwd, ['diff', '--name-only', `origin/main...origin/${b}`]); if (r.status === 0) r.stdout.split('\n').filter(Boolean).forEach((f) => files.add(f)); }
        if (files.size) break;
      }
      return [...files];
    },
    listItems: () => review(['list', '--console', '--json']).items ?? [],
    installed(build) {
      if (build?.landed?.installOk === true) return true;
      const m = mergeOf(build); if (!m.merged || !m.sha) return false;
      let records = []; try { records = D.parseLog(readFileSync(env.AXF_DEPLOY_LOG || join(liveRoot(env), '.axf-console', 'deploys', 'log.jsonl'), 'utf8')).records; } catch { return false; }
      const contains = (deploySha, mergeSha) => checkouts(env).some((cwd) => git(cwd, ['merge-base', '--is-ancestor', mergeSha, deploySha]).status === 0);
      return !!D.firstContaining(records, 'console', m.sha, contains);
    },
    checkout(build) {
      for (const d of [worktree, str(build?.worktree, 1000), ...(Array.isArray(build?.steps) ? build.steps.map((s) => str(s?.worktree, 1000)) : [])]) if (hasDeps(d)) return resolve(d);
      const m = mergeOf(build);
      // once merged, a checkout that has the merge commit shows the build as built
      for (const cwd of checkouts(env)) if (m.merged && hasDeps(cwd) && (!m.sha || git(cwd, ['merge-base', '--is-ancestor', m.sha, 'HEAD']).status === 0)) return cwd;
      return '';
    },
    capture({ repo, shots }) {
      const dir = mkdtempSync(join(tmpdir(), 'axf-ui-review-shots-'));
      const plan = join(dir, 'shots.json'); writeFileSync(plan, JSON.stringify(shots));
      // Playwright + vite: under the VPS-wide heavy lock
      const r = spawnSync(process.execPath, [join(ROOT, 'framework/cli/agent-slots.mjs'), 'heavy', '--', process.execPath, join(ROOT, 'framework/cli/rebuild-shots.mjs'), '--repo', repo, '--out', dir, '--shots', plan, '--label', 'after'], { cwd: ROOT, env, encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024 });
      const out = join(dir, 'after');
      const pics = existsSync(out) ? readdirSync(out).filter((n) => /\.png$/i.test(n)).sort().map((n) => join(out, n)) : [];
      if (!pics.length && (r.error || r.status !== 0)) throw new Error(line(r.stderr || r.error?.message || `rebuild-shots exited ${r.status}`, 300));
      return pics;
    },
    submit: (args) => review(args),
    async opens(src) { const r = await api(`/api/plugins/${basename(dirname(cli))}/shot?path=${encodeURIComponent(src)}`); try { await r.body?.cancel(); } catch { /* closed */ } return r.ok; },
    async alert(alert) { return (await api('/api/alerts', alert)).ok; },
    async resolveAlert(key) { return (await api('/api/alerts/resolve', { keys: [key] })).ok; },
  };
}

/* ------------------------------------------------------------------ CLI */

const say = (r) => `${r.build}: ${!r.ui ? 'no UI change' : r.ok ? `${r.action === 'submitted' ? `sent ${r.submitted.map((s) => s.id).join(', ')}; ` : ''}${r.verified ? 'shots are in the live console' : r.installed ? 'ok' : 'shots in UI Review, install not seen yet'}` : r.misses.length ? `MISS: ${r.misses.map((m) => m.why).join('; ')}` : r.why}`;

export async function main(argv = process.argv.slice(2), env = process.env) {
  const pos = []; const flags = {};
  for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (!a.startsWith('--')) { pos.push(a); continue; } const n = argv[i + 1]; if (n !== undefined && !n.startsWith('--')) { flags[a.slice(2)] = n; i++; } else flags[a.slice(2)] = true; }
  const [cmd = 'help', name = ''] = pos; const json = !!flags.json;
  const print = (v, text) => console.log(json ? JSON.stringify(v, null, 1) : text);
  if (cmd === 'rule') return print({ rule: RULE, mergedIn: MERGED_RULE, reviewRules: RULES }, `${RULE.id}: ${RULE.title}\n${RULE.text}\ndoer ${RULE.doer} · kind ${RULE.kind} · phase ${RULE.phase} · check ${RULE.check} · autofix ${RULE.autofix} · takes in ${MERGED_RULE}`);
  const dir = stateDir(env);
  if (cmd === 'findings') { const f = Object.values(readState(dir).findings); if (f.length) process.exitCode = 1; return print({ findings: f }, f.length ? f.map((x) => `${x.build} (since ${x.since}): ${x.misses.map((m) => m.why).join('; ')}`).join('\n') : 'no open misses'); }
  if (cmd !== 'run' && cmd !== 'sweep') { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(33, 38).map((l) => l.replace(/^ \*\s?/, '')).join('\n')); process.exitCode = cmd === 'help' ? 0 : 2; return; }
  const store = await import('../framework/cli/builds-store.mjs');
  const state = readState(dir); const dry = !!flags['dry-run'];
  const io = defaultIo({ env, worktree: typeof flags.worktree === 'string' ? flags.worktree : '' });
  let builds;
  if (cmd === 'run') {
    const b = name ? store.loadBuild(name) : null;
    if (!b) { console.error(`ui-review-shots: no build ${name || '(none named)'}`); process.exitCode = 2; return; }
    builds = [b];
  } else builds = sweepList(store.loadStore().builds, state, { days: Number(flags.days) || 7 });
  const results = [];
  for (const build of builds) {
    results.push(await checkBuild({ build, io, state, capture: !flags['no-capture'], dry }));
    if (!dry) writeState(state, dir);
  }
  print({ $axf: SCHEMA, results }, results.length ? results.map(say).join('\n') : 'no build to look at');
  process.exitCode = results.some((r) => r.misses.length) ? 1 : results.some((r) => !r.ok) ? 2 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`ui-review-shots: ${line(e?.message || e, 400)}`); process.exit(2); });
}
