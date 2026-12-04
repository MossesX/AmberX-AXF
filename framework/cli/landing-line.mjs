#!/usr/bin/env node
/**
 * landing-line — the landing line as it stands, read-only (landing-line@1 on the builds store; the VPS lander,
 * deploy/lander/run.mjs, does the landing). One line a build in the order it lands, and under a build whose CI was red
 * its fix chain (fix-pr@1: the fix goes out as its own PR off main, the build lands on top).
 *
 *   node framework/cli/landing-line.mjs status [--json]     the line: place, state, what it waits for, the fix chain
 *   node framework/cli/landing-line.mjs fixes [--json]      only the builds with a fix chain (open ones first)
 * --json prints { ok, $axf: 'landing-line-status@1', at, landing, line: [{ build, position, state, fixState, fixPrs,
 * fixFor, waitingFor, text, why, whyCode }], fixChains } (the same rows as `node deploy/lander/run.mjs line --json`).
 * AXF_BUILDS_STORE points at another store (tests).
 *
 * `why` says in one plain line why a build is not merging right now, `whyCode` in one word (WHY_CODES):
 *   held       it was stopped and finished while stopped (pipeline.heldAt): out of the line, no place, the next build
 *              lands; it returns to the line when it is released
 *   stopped    the lander stopped on it and it needs Brett (failure.retry: hold): no place until it is re-sent
 *   ci         its PR waits on CI
 *   main-hold  main is held until it is green again (main-hold@1): nothing lands but the fix-forward
 *   fix-pr     its CI was red: it waits for its fix PR
 *   retry      its last landing attempt failed: the lander tries again
 *   behind     it waits for the build ahead of it
 *   next       nothing is ahead of it: the lander picks it up on its next run
 * Both are '' on the build that is merging.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStoreNow } from './builds-store.mjs';
import * as L from '../../deploy/lander/lander-core.mjs';
import * as F from '../core/fix-pr.mjs';
import * as H from '../core/main-hold.mjs';
import { WAIT_CODES } from '../core/landing-line.mjs';

export const FRAME = 'landing-line-status@1';

/** The one-word reasons a row carries (`whyCode`): the landing line's own (landing-line@1 WAIT_CODES) and the lander's retry. */
export const WHY_CODES = Object.freeze([...WAIT_CODES, 'retry']);

/** The hold on a stopped build (pipeline.heldAt), or null. */
const stopOf = (b) => (b?.pipeline && typeof b.pipeline === 'object' && b.pipeline.heldAt ? b.pipeline : null);
/** Is this a stopped build that finished: it would be in the merge line but for its hold? */
export const finishedStopped = (b) => !!stopOf(b) && !b.deleted && L.isLanding({ ...b, pipeline: { ...b.pipeline, heldAt: '' } });
const nameOf = (w) => (w ? (w.number != null && w.number !== '' ? `build ${w.number}` : w.buildId || w.id || '') : '');

/**
 * Why a build in the line is not merging right now → { whyCode, why }. Pure. `m` is its place ({ position, waitingFor }),
 * `mainHold` the main hold record (main-hold@1) or null, `front` whether nothing that can land stands ahead of it.
 */
export function whyOf(b, m, { mainHold = null, front = false } = {}) {
  const stop = stopOf(b);
  if (stop) return { whyCode: 'held', why: `held: stopped${stop.heldBy ? ` by ${stop.heldBy}` : ''}${stop.heldWhy ? ` (${stop.heldWhy})` : ''} and finished while stopped. It is out of the merge line; release it and it returns.` };
  if (L.isHeld(b)) return { whyCode: 'stopped', why: `stopped, needs Brett: ${b.failure?.stopped || b.failure?.why || 'the lander ran out of retries'}. It has no place until it is re-sent (lander retry ${b.id}).`.slice(0, 500) };
  if (L.waitsOnFix(b)) { const l = F.normFixPrs(b.fixPrs).at(-1); return { whyCode: 'fix-pr', why: `waiting for its fix PR${l ? `: ${l.build}${l.pr ? ` #${l.pr}` : ''} (attempt ${l.attempt})` : ''}` }; }
  if (mainHold && H.blocksLanding(mainHold, b)) return { whyCode: 'main-hold', why: `main hold: ${H.describe(mainHold) || 'main is held until it is green again'}` };
  if (!front && m?.waitingFor) return { whyCode: 'behind', why: `behind ${nameOf(m.waitingFor)}` };
  if (b.status === 'running-ci') return { whyCode: 'ci', why: 'waiting on CI' };
  if (b.status === 'failed') return { whyCode: 'retry', why: `its last landing attempt failed${b.failure?.kind ? ` (${b.failure.kind})` : ''}: the lander tries again${b.failure?.notBefore ? ` after ${b.failure.notBefore}` : ''}` };
  if (b.status === 'build-complete') return { whyCode: 'next', why: 'next to merge: the lander picks it up on its next run' };
  return { whyCode: '', why: '' };
}

/**
 * The line → { $axf, at, landing, line, fixChains }. `builds` defaults to the live store. Pure over `builds` and
 * `mainHold` (the main hold record, or null). A stopped build that finished is not in the merge line: it is listed
 * after it, held, with no place, so the build behind it is first.
 */
export function lineStatus(builds = (readStoreNow().builds || []).filter((b) => !b.deleted), at = new Date().toISOString(), { mainHold = null } = {}) {
  const place = L.mergeLine(builds);
  const row = (b, m, extra = {}) => {
    const links = F.normFixPrs(b.fixPrs); const fixFor = F.normFixFor(b.fixFor);
    const fixState = links.length ? (L.landsOnFix(b) ? 'landing-on-fix' : F.fixFlowState(b)) : '';
    return {
      build: b.id, number: b.number ?? null, title: String(b.title || b.id).slice(0, 200), status: b.status, state: L.landingState(b), position: m?.position ?? 0,
      waitingFor: m?.waitingFor ?? null, text: L.lineText(m), ...whyOf(b, m, { mainHold, front: m?.position === 1 }), ...(L.isHeld(b) ? { needsBrett: true } : {}), ...extra,
      ...(links.length ? { fixState, fixPrs: links, needsLook: F.fixNeedsLook(b) } : {}), ...(fixFor ? { fixFor: { build: fixFor.build, attempt: fixFor.attempt } } : {}),
    };
  };
  const age = (b) => String(b.completedAt || b.builtAt || b.updatedAt || b.createdAt || '9');
  const held = (Array.isArray(builds) ? builds : []).filter(finishedStopped).sort((x, y) => age(x).localeCompare(age(y)));
  const line = [...L.lineOf(builds).map((b) => row(b, place.get(b.id) || null)), ...held.map((b) => row(b, null, { state: 'held', held: true }))];
  const landing = line.find((r) => !r.held && r.status !== 'build-complete' && r.status !== 'failed')?.build || '';
  return { ok: true, $axf: FRAME, at, landing, line, fixChains: L.fixChains(builds) };
}

/** The line as text: one line a build, its fix chain indented under it. */
export function statusText(s) {
  const rows = s.line.flatMap((r) => [
    `${r.position ? String(r.position).padStart(2) : ' -'}. ${r.build}${r.number != null ? ` (build ${r.number})` : ''} · ${r.fixState ? F.FIX_STATE_LABEL[r.fixState] : r.needsBrett ? 'stopped, needs Brett' : r.state || r.status}${r.fixFor ? ` · fixes ${r.fixFor.build} (attempt ${r.fixFor.attempt})` : ''}${r.text && r.waitingFor ? ` · ${r.text}` : ''}${r.why && ['held', 'stopped', 'main-hold', 'ci', 'retry'].includes(r.whyCode) ? ` · ${r.why}` : ''}${r.needsLook ? ' · the fix PRs before it were red' : ''}`,
    ...(r.fixPrs || []).map((l) => `      └ fix ${l.attempt}: ${l.build}${l.pr ? ` #${l.pr}` : ''} · ${l.branch} · ${F.FIX_STATE_LABEL[l.state] || l.state}`),
  ]);
  return rows.join('\n') || 'nothing waits to land';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd = 'status', ...rest] = process.argv.slice(2).filter((x) => x !== '--json');
  const json = process.argv.includes('--json');
  try {
    if (cmd !== 'status' && cmd !== 'fixes') { console.error('usage: landing-line.mjs status [--json] | fixes [--json]'); process.exit(2); }
    // the main hold, when it can be read: a build that waits on it says so (never a reason to fail the read of the line)
    let mainHold = null;
    try { const { readHold } = await import('./main-hold.mjs'); mainHold = H.norm(await readHold()); } catch { mainHold = null; }
    const s = lineStatus(undefined, undefined, { mainHold });
    const out = cmd === 'fixes' ? { ...s, line: s.line.filter((r) => r.fixPrs?.length || r.fixFor) } : s;
    void rest;
    console.log(json ? JSON.stringify(out) : statusText(out));
  } catch (e) {
    if (json) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(e.message);
    process.exit(1);
  }
}
