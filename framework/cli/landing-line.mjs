#!/usr/bin/env node
/**
 * landing-line — the landing line as it stands, read-only (landing-line@1 on the builds store; the VPS lander,
 * deploy/lander/run.mjs, does the landing). One line a build in the order it lands, and under a build whose CI was red
 * its fix chain (fix-pr@1: the fix goes out as its own PR off main, the build lands on top).
 *
 *   node framework/cli/landing-line.mjs status [--json]     the line: place, state, what it waits for, the fix chain
 *   node framework/cli/landing-line.mjs fixes [--json]      only the builds with a fix chain (open ones first)
 * --json prints { ok, $axf: 'landing-line-status@1', at, landing, line: [{ build, position, state, fixState, fixPrs,
 * fixFor, waitingFor, text }], fixChains } (the same rows as `node deploy/lander/run.mjs line --json`).
 * AXF_BUILDS_STORE points at another store (tests).
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStoreNow } from './builds-store.mjs';
import * as L from '../../deploy/lander/lander-core.mjs';
import * as F from '../core/fix-pr.mjs';

export const FRAME = 'landing-line-status@1';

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
  const [cmd = 'status', ...rest] = process.argv.slice(2).filter((x) => x !== '--json');
  const json = process.argv.includes('--json');
  try {
    if (cmd !== 'status' && cmd !== 'fixes') { console.error('usage: landing-line.mjs status [--json] | fixes [--json]'); process.exit(2); }
    const s = lineStatus();
    const out = cmd === 'fixes' ? { ...s, line: s.line.filter((r) => r.fixPrs?.length || r.fixFor) } : s;
    void rest;
    console.log(json ? JSON.stringify(out) : statusText(out));
  } catch (e) {
    if (json) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(e.message);
    process.exit(1);
  }
}
