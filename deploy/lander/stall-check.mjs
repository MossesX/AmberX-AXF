#!/usr/bin/env node
/**
 * Lander stall check (lander-stall@1). Dec 4 2026: PR 1092, part 2 of 2 of the X Gallery mockup build, sat mergeable
 * and clean for four hours after part 1 (PR 1090) had merged; the lander never merged it and nothing said so. A lander
 * PR that is mergeable and clean (open, no conflicts, CI green on its current head) and still not merged after
 * `thresholdMin` minutes (default 15) is a stall. This file finds them. It is read-only: it reads the builds store, the
 * lander's service files and GitHub, and writes nothing (no store write, no cache file, no merge).
 *
 *   findStalls     pure: build records + PR states + now → { stalls, unknown, checked }. No IO, no clock of its own.
 *   prsToCheck     pure: which PRs of which builds are worth reading (linked in the store, or on a lander branch).
 *   readPrStates   reads those PRs from GitHub through an injected client (the lander's makeGitHub).
 *   run            store + GitHub + service files → the same report (the CLI's body; everything can be injected).
 *
 *   node deploy/lander/stall-check.mjs [--json] [--threshold <minutes>]
 *   Exit 0: the check ran (stalls or not: read the report). Exit 2: the check itself could not run.
 *
 * A PR whose state cannot be read (GitHub down, mergeable not worked out yet, no time on record for when it went
 * clean) is listed under `unknown` with why. It is never reported as a stall and never as fine.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from './lander-core.mjs';

export const SCHEMA = 'lander-stall@1';
export const DEFAULT_THRESHOLD_MIN = 15;

const str = (v, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const ms = (v) => { const t = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(str(v, 40)); return Number.isFinite(t) ? t : NaN; };
const sameSha = (a, b) => { const x = str(a, 64).toLowerCase(), y = str(b, 64).toLowerCase(); return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x)); };
/** "#1092", "1092", a PR URL → 1092. */
const prNo = (v) => num(typeof v === 'number' ? v : (str(v, 300).match(/(\d+)\s*$/) || [])[1]);
const GREEN = new Set(['success', 'green', 'passed', 'pass']);
const CI_WORDS = new Set([...GREEN, 'failure', 'failed', 'red', 'running', 'pending', 'in_progress', 'queued', 'missing', 'none']);

/** The threshold in force: a positive number of minutes, else the default. */
export const thresholdOf = (v) => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) && n > 0 ? n : DEFAULT_THRESHOLD_MIN; };

/** The build's PRs in landing order, from its steps (then `build.pr`): [pr]. A split build has more than one. */
export function partsOf(b) {
  const out = [];
  for (const s of L.landSteps(b)) { const n = num(s.prNumber); if (n && !out.includes(n)) out.push(n); }
  const own = prNo(b?.pr); if (own && !out.includes(own)) out.push(own);
  return out;
}

/** Which part of build `b` is a lander branch (`lander/<id>` = 1, `lander/<id>-<k>` = k)? 0: not this build's. */
export function branchPart(b, branch) {
  const br = str(branch, 300); const id = str(b?.id, 200);
  if (!br || !id) return 0;
  if (br === L.groupBranch(id)) return 1;
  const m = br.startsWith(`lander/${id}-`) ? br.slice(`lander/${id}-`.length).match(/^(\d+)$/) : null;
  return m && num(m[1]) > 1 ? num(m[1]) : 0;
}

const live = (b) => !!b && typeof b === 'object' && !!str(b.id) && !b.deleted;

/**
 * The PRs worth reading: every PR a build links (its steps' prNumber, `build.pr`) that the store does not already
 * record as merged or closed, plus every open PR on a lander branch of a build (`openPrs`: [{ number, head: { ref } }]
 * or [{ pr, branch }]), linked in the store or not. → [{ build, pr, part, parts, linked }], one row per PR.
 */
export function prsToCheck(builds, openPrs = []) {
  const rows = new Map();
  const list = (Array.isArray(builds) ? builds : []).filter(live);
  for (const b of list) {
    const l = L.landingOf(b); const parts = partsOf(b);
    parts.forEach((pr, i) => {
      if (l.merged.includes(pr) || l.closed.includes(pr) || rows.has(pr)) return;
      rows.set(pr, { build: b.id, pr, part: i + 1, parts: parts.length, linked: true });
    });
  }
  for (const p of Array.isArray(openPrs) ? openPrs : []) {
    const pr = num(p?.pr ?? p?.number); const branch = str(p?.branch ?? p?.head?.ref, 300);
    if (!pr || rows.has(pr) || !branch) continue;
    // an exact `lander/<id>` wins over `lander/<other>-<k>` (a build id may itself end in a number)
    const hit = list.map((b) => ({ b, k: branchPart(b, branch) })).filter((x) => x.k).sort((x, y) => x.k - y.k)[0];
    if (!hit) continue;
    const known = partsOf(hit.b).length;
    rows.set(pr, { build: hit.b.id, pr, part: hit.k, parts: Math.max(known + (partsOf(hit.b).includes(pr) ? 0 : 1), hit.k), linked: false });
  }
  return [...rows.values()];
}

/** One PR state, whatever shape it came in (ours or GitHub's) → plain fields; `undefined` where it does not say. */
function normPr(p) {
  const o = obj(p);
  const merged = o.merged === true || !!str(o.mergedAt ?? o.merged_at) || str(o.state).toLowerCase() === 'merged';
  const state = merged ? 'merged' : str(o.state, 20).toLowerCase();
  const ci = str(o.ci ?? o.conclusion, 20).toLowerCase();
  return {
    pr: num(o.pr ?? o.number), error: str(o.error, 300), state, draft: o.draft === true,
    mergeable: typeof o.mergeable === 'boolean' ? o.mergeable : undefined,
    mergeableState: str(o.mergeableState ?? o.mergeable_state, 20).toLowerCase(),
    head: str(o.headSha ?? o.head?.sha ?? (typeof o.head === 'string' ? o.head : ''), 64),
    ciHead: str(o.ciHead, 64), ci: o.ciGreen === true ? 'success' : ci, failing: Array.isArray(o.failing) ? o.failing.map((x) => str(x, 100)).filter(Boolean) : [],
    cleanSince: str(o.cleanSince ?? o.ciGreenAt, 40), branch: str(o.branch ?? o.head?.ref, 300),
  };
}

/** The PR states as a lookup by number: a Map, an array of states, or an object keyed by number. */
function prIndex(prs) {
  const by = new Map();
  if (prs instanceof Map) { for (const [k, v] of prs) by.set(num(k) || num(v?.pr ?? v?.number), v); return by; }
  if (Array.isArray(prs)) { for (const v of prs) { const n = num(v?.pr ?? v?.number); if (n) by.set(n, v); } return by; }
  for (const [k, v] of Object.entries(obj(prs))) { const n = num(k) || num(v?.pr ?? v?.number); if (n) by.set(n, v); }
  return by;
}

/**
 * Why the lander has not merged this PR, as far as the records say. `lander` = { paused, pausedAt, pausedBy, lastTick,
 * result, error, build } (the service and control files; all optional). '' when nothing readable explains it.
 */
export function reasonOf(b, row, { lander = null, now = null, thresholdMin = DEFAULT_THRESHOLD_MIN, head = '' } = {}) {
  const why = []; const sv = obj(lander); const at = ms(now);
  if (sv.paused === true) why.push(`the lander is paused${str(sv.pausedAt, 40) ? ` since ${str(sv.pausedAt, 40)}` : ''}${str(sv.pausedBy, 80) ? ` by ${str(sv.pausedBy, 80)}` : ''}`);
  const tick = ms(sv.lastTick);
  if (Number.isFinite(tick) && Number.isFinite(at) && at - tick > thresholdMin * 60e3) why.push(`the lander last ticked ${Math.floor((at - tick) / 60e3)} minutes ago`);
  if (str(sv.error)) why.push(`the lander's last tick failed: ${str(sv.error, 200)}`);
  const status = str(b?.status, 40);
  if (status === 'failed') {
    const f = obj(b.failure);
    why.push(`the build is failed in ${str(f.status, 40) || 'an unrecorded phase'}${str(f.kind, 40) ? ` (${str(f.kind, 40)})` : ''}${str(f.why) ? `: ${str(f.why, 200)}` : ''}${L.isHeld(b) ? '; it is stopped until someone starts it again' : str(f.notBefore, 40) ? `; next retry not before ${str(f.notBefore, 40)}` : ''}`);
  } else if (status === 'landed') {
    why.push('the build is marked landed, so the lander no longer looks at it');
  } else if (status) {
    why.push(`the build is in ${status}${str(b.statusAt, 40) ? ` since ${str(b.statusAt, 40)}` : ''}${status === 'merging-main' ? '' : ', not merging-main'}`);
  }
  const line = L.storedLine(b);
  if (line && num(line.position) > 1) why.push(L.lineText(line));
  const inFlight = L.prInFlight(b);
  if (!row.linked) why.push(`the builds store does not link PR #${row.pr} to a step of the build`);
  else if (inFlight && inFlight !== row.pr) why.push(`the lander is working on PR #${inFlight} of this build, not this one`);
  const green = obj(obj(b?.landing).green);
  if (str(green.head) && head && !sameSha(green.head, head)) why.push(`the lander recorded green on head ${str(green.head, 9)}, the PR is on ${str(head, 9)}`);
  if (row.part > 1) {
    const before = partsOf(b).slice(0, row.part - 1); const merged = L.landingOf(b).merged;
    if (before.length && before.every((n) => merged.includes(n))) why.push(`earlier part${before.length === 1 ? '' : 's'} merged (${before.map((n) => `PR #${n}`).join(', ')})`);
  }
  const note = (Array.isArray(b?.notes) ? b.notes : []).filter((n) => /^lander/i.test(str(n?.by, 40)) && str(n?.text)).at(-1);
  if (note) why.push(`last lander note: ${str(note.text, 200)}`);
  return why.filter(Boolean).join('; ');
}

/**
 * The stalls. Pure.
 *
 *   builds   build records from the builds store
 *   prs      PR states by number (Map, array or object). One state: { pr, state: 'open' | 'closed' | 'merged',
 *            mergeable: true | false, mergeableState?, draft?, headSha, ci: 'success' | 'failure' | 'running' |
 *            'missing' | 'none', ciHead? (the head CI was read on), cleanSince (ISO: when it went green and clean),
 *            branch?, error? (could not be read) }. GitHub's own field names read the same.
 *   now      ISO time, Date or ms
 *   options  { thresholdMin = 15, lander = { paused, lastTick, error, … } }
 *
 * → { ok, $axf, at, thresholdMin,
 *     stalls:  [{ build, title, status, pr, part, parts, head, since, minutes, reason }]   oldest first
 *     unknown: [{ build, pr, part, parts, why }]                                             never counted as stalls
 *     checked: [{ build, pr, part, parts, verdict, minutes? }] }   every PR looked at: stall | clean (under the
 *                                                                   threshold) | not-clean | merged | closed | unknown
 */
export function findStalls({ builds = [], prs = [], now = null, thresholdMin, lander = null } = {}) {
  const limit = thresholdOf(thresholdMin);
  const at = ms(now);
  const out = { ok: true, $axf: SCHEMA, at: Number.isFinite(at) ? new Date(at).toISOString() : '', thresholdMin: limit, stalls: [], unknown: [], checked: [] };
  const by = prIndex(prs);
  const list = (Array.isArray(builds) ? builds : []).filter(live);
  const open = [...by.values()].map(normPr).filter((p) => p.pr && p.state === 'open' && p.branch).map((p) => ({ pr: p.pr, branch: p.branch }));
  for (const row of prsToCheck(list, open)) {
    const b = list.find((x) => x.id === row.build);
    const base = { build: row.build, pr: row.pr, part: row.part, parts: row.parts };
    const unknown = (why) => { out.unknown.push({ ...base, why }); out.checked.push({ ...base, verdict: 'unknown' }); };
    const seen = (verdict, more = {}) => out.checked.push({ ...base, verdict, ...more });
    if (!by.has(row.pr) || !by.get(row.pr)) { unknown('no PR state was read'); continue; }
    const p = normPr(by.get(row.pr));
    if (p.error) { unknown(`the PR could not be read: ${p.error}`); continue; }
    if (p.state === 'merged' || p.state === 'closed') { seen(p.state); continue; }
    if (p.state !== 'open') { unknown(p.state ? `PR state "${p.state}" is not one this check knows` : 'the PR state is missing'); continue; }
    // definite reasons it is not clean come first: a red or conflicting PR is never a stall, whatever else is unread
    if (p.draft) { seen('not-clean', { why: 'draft' }); continue; }
    if (p.mergeable === false || p.mergeableState === 'dirty') { seen('not-clean', { why: 'conflicts with main' }); continue; }
    if (p.mergeableState === 'blocked' || p.mergeableState === 'draft') { seen('not-clean', { why: `GitHub says ${p.mergeableState}` }); continue; }
    if (p.ci && CI_WORDS.has(p.ci) && !GREEN.has(p.ci)) { seen('not-clean', { why: `CI ${p.ci}${p.failing.length ? `: ${p.failing.slice(0, 4).join(', ')}` : ''}` }); continue; }
    if (!p.head) { unknown('the PR head is missing'); continue; }
    if (p.ciHead && !sameSha(p.ciHead, p.head)) { seen('not-clean', { why: `CI was read on ${p.ciHead.slice(0, 9)}, the head is ${p.head.slice(0, 9)}` }); continue; }
    if (p.mergeable === undefined || p.mergeableState === 'unknown') { unknown('GitHub has not said whether the PR is mergeable'); continue; }
    if (!GREEN.has(p.ci)) { unknown(p.ci ? `CI state "${p.ci}" is not one this check knows` : 'CI on the head could not be read'); continue; }
    if (!Number.isFinite(at)) { unknown('no valid `now` was given'); continue; }
    // since when: what the reader saw (CI's last check done on this head), else the lander's own green record for this head
    const green = obj(obj(b?.landing).green);
    const since = Number.isFinite(ms(p.cleanSince)) ? ms(p.cleanSince) : str(green.head) && sameSha(green.head, p.head) ? ms(green.at) : NaN;
    if (!Number.isFinite(since)) { unknown('mergeable and clean, but no time is on record for when it went clean'); continue; }
    if (since > at) { unknown('the time it went clean is after `now`'); continue; }
    const waited = at - since; const minutes = Math.floor(waited / 60e3);
    if (waited <= limit * 60e3) { seen('clean', { minutes }); continue; }
    seen('stall', { minutes });
    out.stalls.push({ ...base, title: str(b?.title || b?.id, 200), status: str(b?.status, 40), head: p.head, since: new Date(since).toISOString(), minutes, reason: reasonOf(b, row, { lander, now: at, thresholdMin: limit, head: p.head }) });
  }
  out.stalls.sort((a, b) => b.minutes - a.minutes || a.pr - b.pr);
  return out;
}

/**
 * Read the PR states `findStalls` needs from GitHub. `gh(method, path)` is the lander's client (git.mjs makeGitHub);
 * only GET is ever sent. One list call for the open PRs, then per open candidate the PR itself (mergeable) and the
 * check runs on its head. A PR the store links that is not open is not read again. Anything that fails comes back as
 * `{ pr, error }`, so it is reported unknown.
 * → { prs: [state], error }
 */
export async function readPrStates({ gh, slug, builds = [], required = [] } = {}) {
  const get = (path) => gh('GET', path);
  const linked = prsToCheck(builds).map((r) => r.pr);
  let open = [];
  try {
    for (let page = 1; page <= 10; page++) {
      const r = await get(`/repos/${slug}/pulls?state=open&per_page=100&page=${page}`);
      if (!Array.isArray(r)) throw new Error('the open PR list is not a list');
      open.push(...r); if (r.length < 100) break;
    }
  } catch (e) {
    const error = `open PRs: ${str(e?.message) || 'read failed'}`;
    return { prs: linked.map((pr) => ({ pr, error })), error };
  }
  open = open.map((p) => ({ pr: num(p?.number), branch: str(p?.head?.ref, 300) })).filter((p) => p.pr);
  const isOpen = new Set(open.map((p) => p.pr));
  const prs = [];
  for (const row of prsToCheck(builds, open)) {
    // linked in the store but not in the open list: merged or closed (the lander's own sync records which)
    if (!isOpen.has(row.pr)) { prs.push({ pr: row.pr, state: 'closed' }); continue; }
    try {
      const p = await get(`/repos/${slug}/pulls/${row.pr}`);
      const head = str(p?.head?.sha, 64);
      const st = { pr: row.pr, state: str(p?.state, 20), merged: p?.merged === true, draft: p?.draft === true, mergeable: typeof p?.mergeable === 'boolean' ? p.mergeable : undefined, mergeableState: str(p?.mergeable_state, 20), headSha: head, branch: str(p?.head?.ref, 300) };
      if (head && st.state === 'open') {
        const runs = [];
        for (let page = 1; page <= 10; page++) {
          const r = await get(`/repos/${slug}/commits/${head}/check-runs?per_page=100&page=${page}`);
          const got = Array.isArray(r?.check_runs) ? r.check_runs : [];
          runs.push(...got); if (got.length < 100) break;
        }
        const ci = L.ciOf(runs, { required });
        st.ci = ci.ci; st.ciHead = head; st.failing = [...(ci.failing || []), ...(ci.ci === 'missing' ? ci.missing || [] : [])];
        // clean since: the moment the last check on this head finished (a PR opened later counts from its opening)
        const done = runs.map((r) => ms(r?.completed_at)).filter(Number.isFinite);
        const from = Math.max(...done, Number.isFinite(ms(p?.created_at)) ? ms(p.created_at) : -Infinity);
        if (ci.ci === 'success' && done.length && Number.isFinite(from)) st.cleanSince = new Date(from).toISOString();
      }
      prs.push(st);
    } catch (e) { prs.push({ pr: row.pr, error: str(e?.message) || 'read failed' }); }
  }
  return { prs, error: '' };
}

/** The report in plain lines. */
export function text(r) {
  const lines = [];
  const part = (x) => (x.parts > 1 ? `, part ${x.part} of ${x.parts}` : '');
  if (r.error) lines.push(`stall check: ${r.error}`);
  for (const s of r.stalls || []) lines.push(`STALL  ${s.build}  PR #${s.pr}${part(s)}: mergeable and clean for ${s.minutes} min (since ${s.since}), not merged. ${s.reason ? `Why: ${s.reason}` : 'No reason on record.'}`);
  for (const u of r.unknown || []) lines.push(`UNKNOWN  ${u.build}  PR #${u.pr}${part(u)}: ${u.why}`);
  const n = (r.checked || []).length;
  if (!(r.stalls || []).length) lines.push(`no stalled lander PR (${n} PR${n === 1 ? '' : 's'} checked, threshold ${r.thresholdMin} min${(r.unknown || []).length ? `, ${r.unknown.length} unknown` : ''})`);
  return lines.join('\n');
}

/**
 * The whole check against the real store and GitHub (each part can be injected). Reads only.
 * → the `findStalls` report, plus `error` when the PRs could not be listed.
 */
export async function run({ s, store, gh, cfg, lander, now = new Date().toISOString(), thresholdMin } = {}) {
  if (!s || !store || !gh) {
    // the lander's own settings, store seam and GitHub client, loaded only when the real check runs
    const [R, G, S] = await Promise.all([import('./run.mjs'), import('./git.mjs'), import('./store.mjs')]);
    s ??= R.settings();
    cfg ??= R.readConfig(s);
    store ??= await S.makeStore({ repo: s.repo });
    gh ??= G.makeGitHub(s); // its cache file is only written by gh.save(), which is never called here
    if (!lander) {
      const svc = G.readJson(R.files(s).service, {}) || {}; const ctl = R.readControl(s);
      lander = { paused: ctl.paused === true, pausedAt: ctl.pausedAt || '', pausedBy: ctl.pausedBy || '', lastTick: svc.at || '', result: svc.result || '', error: svc.error || '', build: svc.build || '' };
    }
  }
  const builds = store.read();
  const read = await readPrStates({ gh, slug: s.slug, builds, required: obj(cfg).requiredChecks || [] });
  return { ...findStalls({ builds, prs: read.prs, now, thresholdMin, lander }), ...(read.error ? { error: read.error } : {}) };
}

export async function main(argv = []) {
  const json = argv.includes('--json');
  const i = argv.indexOf('--threshold');
  const inline = argv.find((a) => a.startsWith('--threshold='));
  const thresholdMin = thresholdOf(inline ? inline.slice('--threshold='.length) : i >= 0 ? argv[i + 1] : process.env.AXF_LANDER_STALL_MIN);
  if (argv.includes('--help') || argv.includes('-h')) { console.log('node deploy/lander/stall-check.mjs [--json] [--threshold <minutes>]\nLists every lander PR that has been mergeable and clean for longer than the threshold (default 15 min) without being merged. Read-only.'); return; }
  let r;
  try { r = await run({ thresholdMin }); }
  catch (e) { r = { ok: false, $axf: SCHEMA, at: new Date().toISOString(), thresholdMin, stalls: [], unknown: [], checked: [], error: str(e?.message) || 'the stall check could not run' }; process.exitCode = 2; }
  console.log(json ? JSON.stringify(r, null, 1) : text(r));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
