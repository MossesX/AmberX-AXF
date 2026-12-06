#!/usr/bin/env node
/**
 * landing-line — the landing line as it stands, read-only (landing-line@1 on the builds store; the VPS lander,
 * deploy/lander/run.mjs, does the landing). One line a build in the order it lands, and under a build whose CI was red
 * its fix chain (fix-pr@1: the fix goes out as its own PR off main, the build lands on top).
 *
 *   node framework/cli/landing-line.mjs status [--json]     the line: place, state, what it waits for, the fix chain
 *   node framework/cli/landing-line.mjs fixes [--json]      only the builds with a fix chain (open ones first)
 *   node framework/cli/landing-line.mjs status <build> --prs [--json]
 *                                                           one build's PRs: steps, head, state, the onFix each is landing
 *                                                           on, the last fix attempt, whether it is on main, and whether
 *                                                           CI is held on it (mayRunCi, read from the record)
 * --json prints { ok, $axf: 'landing-line-status@1', at, landing, line: [{ build, position, state, fixState, fixPrs,
 * fixFor, waitingFor, text }], fixChains } (the same rows as `node deploy/lander/run.mjs line --json`).
 * --prs --json prints { ok, $axf: 'landing-prs@1', build, status, lastFix, fixOnMain, prs: [{ number, steps, head, state,
 * onFix, onFixFrom, lastFixAttempt, fixOnMain, ciHeld: { held, why } }] } (the console serves the same answer as its landing PRs route).
 * AXF_BUILDS_STORE points at another store (tests).
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStoreNow } from './builds-store.mjs';
import * as L from '../../deploy/lander/lander-core.mjs';
import * as F from '../core/fix-pr.mjs';

export const FRAME = 'landing-line-status@1';
export const PRS_FRAME = 'landing-prs@1';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const txt = (v, n = 64) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const pos = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
/** An onFix entry in shape ({ attempt, head, at }), or null when it names no attempt. */
const normOnFix = (v) => (isObj(v) && pos(v.attempt) ? { attempt: pos(v.attempt), head: txt(v.head) || null, at: txt(v.at, 40) || null } : null);

/**
 * The per-PR entries of a landing record, by PR number. Read as `landing.prs` (an object keyed by PR number or a list of
 * `{ pr | number, head, onFix }`), with `landing.onFixByPr: { <pr>: { attempt, head, at } }` read too. Absent → empty.
 */
export function prEntries(landing) {
  const l = isObj(landing) ? landing : {}; const out = new Map();
  const put = (n, e) => { const k = pos(n); if (!k || !isObj(e)) return; out.set(k, { ...(out.get(k) || {}), ...e }); };
  if (Array.isArray(l.prs)) for (const e of l.prs) put(e?.pr ?? e?.number, e);
  else if (isObj(l.prs)) for (const [k, e] of Object.entries(l.prs)) put(k, e);
  if (isObj(l.onFixByPr)) for (const [k, e] of Object.entries(l.onFixByPr)) put(k, { onFix: e });
  return out;
}

/**
 * One build's PRs as the lander sees them (landing-prs@1), read-only and pure over the record. Per PR: its steps, its
 * head (from the PR's own entry, else the build's failure when it names that PR, else the build-level heads when it is
 * the one open PR), merged | closed |
 * open, the onFix it lands on (its own entry; the build-level `landing.onFix` as fallback, `onFixFrom` says which) and
 * `ciHeld`: the lander's mayRunCi answer for that PR with its onFix in place. A merged or closed PR is never held.
 * → null when the build is not in `builds`.
 */
export function prsStatus(build, builds = (readStoreNow().builds || []).filter((b) => !b.deleted), at = new Date().toISOString()) {
  const b = (Array.isArray(builds) ? builds : []).find((x) => x && x.id === build);
  if (!b) return null;
  const landing = isObj(b.landing) ? b.landing : {}; const lo = L.landingOf(b); const own = prEntries(landing);
  const last = F.lastFixPr(b); const buildOnFix = normOnFix(landing.onFix);
  const byPr = new Map();
  for (const st of L.landSteps(b)) { const n = pos(st.prNumber); if (!n) continue; if (!byPr.has(n)) byPr.set(n, []); byPr.get(n).push(st.id); }
  for (const n of own.keys()) if (!byPr.has(n)) byPr.set(n, []);
  for (const n of [...lo.merged, ...lo.closed]) if (!byPr.has(n)) byPr.set(n, []);
  const openCount = [...byPr.keys()].filter((k) => !lo.merged.includes(k) && !lo.closed.includes(k)).length;
  const prs = [...byPr.entries()].sort((x, y) => x[0] - y[0]).map(([number, steps]) => {
    const e = own.get(number) || {};
    const state = lo.merged.includes(number) ? 'merged' : lo.closed.includes(number) ? 'closed' : 'open';
    const ownFix = normOnFix(e.onFix);
    const onFix = ownFix || buildOnFix; const onFixFrom = ownFix ? 'pr' : buildOnFix ? 'build' : null;
    const f = isObj(b.failure) ? b.failure : {};
    // the build-level heads (main pulled in, CI started, green) belong to the one PR in flight: only read with one open PR
    const inFlight = state === 'open' && openCount === 1
      ? ['mainPull', 'fullKick', 'ciKick', 'green'].map((k) => txt(landing[k]?.head)).find(Boolean) || '' : '';
    const head = txt(e.head) || ownFix?.head || (pos(f.pr) === number ? txt(f.head) : '') || inFlight || null;
    let ciHeld = { held: false, why: state === 'open' ? '' : `PR #${number} is ${state}` };
    if (state === 'open') {
      // a lander core with per-PR onFix (recordOnFix) answers per PR itself; an older one is asked with this PR's onFix in place
      const r = typeof L.recordOnFix === 'function' ? L.mayRunCi(b, number, { head: head || '' })
        : L.mayRunCi({ ...b, landing: { ...landing, onFix: onFix ? { ...(onFixFrom === 'build' ? landing.onFix : e.onFix), attempt: onFix.attempt, head: onFix.head || '' } : null } }, head || '');
      ciHeld = { held: !r.ok, why: r.why || '' };
    }
    return { number, steps, head, state, onFix, onFixFrom, lastFixAttempt: last?.attempt || 0, fixOnMain: !!last && last.state === 'fix-landed', ciHeld };
  });
  return { ok: true, $axf: PRS_FRAME, at, build: b.id, title: String(b.title || b.id).slice(0, 200), status: b.status, split: lo.split,
    lastFix: last ? { attempt: last.attempt, build: last.build, pr: last.pr || null, state: last.state } : null, fixOnMain: !!last && last.state === 'fix-landed', prs };
}

/** One build's PRs as text: one line a PR, why CI is held under it. */
export function prsText(s) {
  const head = `${s.build} · ${s.status}${s.lastFix ? ` · fix attempt ${s.lastFix.attempt} ${s.fixOnMain ? 'is on main' : `is ${F.FIX_STATE_LABEL[s.lastFix.state] || s.lastFix.state}`}` : ' · no fix chain'}`;
  const rows = s.prs.flatMap((p) => [
    `  #${p.number} ${p.state} · ${p.steps.join(', ') || 'no steps'} · head ${p.head ? p.head.slice(0, 9) : 'unknown'} · onFix ${p.onFix ? `attempt ${p.onFix.attempt}${p.onFix.head ? ` at ${p.onFix.head.slice(0, 9)}` : ', no head'}${p.onFixFrom === 'build' ? ' (build-level)' : ''}` : 'none'} · CI ${p.ciHeld.held ? 'held' : 'may run'}`,
    ...(p.ciHeld.held ? [`      └ ${p.ciHeld.why}`] : []),
  ]);
  return [head, ...(rows.length ? rows : ['  no PRs yet'])].join('\n');
}

/** The line → { $axf, at, landing, line, fixChains }. `builds` defaults to the live store. Pure over `builds`. */
export function lineStatus(builds = (readStoreNow().builds || []).filter((b) => !b.deleted), at = new Date().toISOString()) {
  const place = L.mergeLine(builds);
  const line = L.lineOf(builds).map((b) => {
    const m = place.get(b.id) || null; const links = F.normFixPrs(b.fixPrs); const fixFor = F.normFixFor(b.fixFor);
    const fixState = links.length ? (L.landsOnFix(b) ? 'landing-on-fix' : F.fixFlowState(b)) : '';
    return {
      build: b.id, number: b.number ?? null, title: String(b.title || b.id).slice(0, 200), status: b.status, state: L.landingState(b), position: m?.position ?? 0,
      waitingFor: m?.waitingFor ?? null, text: L.lineText(m), ...(L.isHeld(b) ? { needsBrett: true } : {}),
      ...(links.length ? { fixState, fixPrs: links, needsLook: F.fixNeedsLook(b) } : {}), ...(fixFor ? { fixFor: { build: fixFor.build, attempt: fixFor.attempt } } : {}),
    };
  });
  const landing = line.find((r) => r.status !== 'build-complete' && r.status !== 'failed')?.build || '';
  return { ok: true, $axf: FRAME, at, landing, line, fixChains: L.fixChains(builds) };
}

/** The line as text: one line a build, its fix chain indented under it. */
export function statusText(s) {
  const rows = s.line.flatMap((r) => [
    `${r.position ? String(r.position).padStart(2) : ' -'}. ${r.build}${r.number != null ? ` (build ${r.number})` : ''} · ${r.fixState ? F.FIX_STATE_LABEL[r.fixState] : r.needsBrett ? 'stopped, needs Brett' : r.state || r.status}${r.fixFor ? ` · fixes ${r.fixFor.build} (attempt ${r.fixFor.attempt})` : ''}${r.text && r.waitingFor ? ` · ${r.text}` : ''}${r.needsLook ? ' · the fix PRs before it were red' : ''}`,
    ...(r.fixPrs || []).map((l) => `      └ fix ${l.attempt}: ${l.build}${l.pr ? ` #${l.pr}` : ''} · ${l.branch} · ${F.FIX_STATE_LABEL[l.state] || l.state}`),
  ]);
  return rows.join('\n') || 'nothing waits to land';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd = 'status', ...rest] = process.argv.slice(2).filter((x) => x !== '--json' && x !== '--prs');
  const json = process.argv.includes('--json');
  try {
    if (cmd !== 'status' && cmd !== 'fixes') { console.error('usage: landing-line.mjs status [--json] | status <build> --prs [--json] | fixes [--json]'); process.exit(2); }
    if (cmd === 'status' && (process.argv.includes('--prs') || rest[0])) {
      if (!rest[0] || !process.argv.includes('--prs')) { console.error('usage: landing-line.mjs status <build> --prs [--json]'); process.exit(2); }
      const p = prsStatus(rest[0]);
      if (!p) { if (json) console.log(JSON.stringify({ ok: false, error: `no build ${rest[0]}` })); else console.error(`no build ${rest[0]}`); process.exit(3); }
      console.log(json ? JSON.stringify(p) : prsText(p));
      process.exit(0);
    }
    const s = lineStatus();
    const out = cmd === 'fixes' ? { ...s, line: s.line.filter((r) => r.fixPrs?.length || r.fixFor) } : s;
    void rest;
    console.log(json ? JSON.stringify(out) : statusText(out));
  } catch (e) {
    if (json) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(e.message);
    process.exit(1);
  }
}
