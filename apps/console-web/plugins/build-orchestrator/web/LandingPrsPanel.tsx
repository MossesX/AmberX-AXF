/**
 * Landing PRs on the merge queue screen (read-only): every PR of a build in the landing line as its own row. A build
 * over the size cap lands as several PRs, and each PR carries its own onFix record (attempt and head) once main is
 * merged into it after a fix landed. The Dec 5 2026 X Gallery stall was a leftover PR (1105, steps s21, s22) with no
 * onFix record: the lander answered "main is not merged into the build yet" on every pass. This panel shows, per PR:
 * number, steps, head, state, "fix attempt N on main", "onFix recorded (head)" or "onFix missing", the CI hold reason
 * when CI is held, and a chip once a PR has waited on "main is not merged into the build yet" for more than 3 passes.
 *
 * API: GET /api/plugins/build-orchestrator/landing/<build>/prs
 *   [{ number, steps, head, state, onFix: {attempt, head, at} | null, lastFixAttempt, fixOnMain, ciHeld: {held, why} }]
 * The builds come from the merge queue (GET table, the queue statuses) plus any build with a lander stall record; the
 * pass count comes from that stall record (GET lander/stalls) or `ciHeld.passes` when the route sends it. The route
 * absent (an older server part): an empty state that says so.
 *
 * Layouts (setting landing.prsLayout, UI Review choice set landing-prs-panel): rows (default), cards, strips.
 * Console-control targets: panel:build-orchestrator.landing-prs, row:<build>/pr:<n> on every PR (data-axf-target).
 */
import { useCallback, useEffect, useState } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Chip, Container, Note, controlRegistry, useRuntime } from '@console/axf/react';
import { pluginApi } from '@console/plugins';
import { QUEUE_VIEW } from './status-table-core.mjs';
import { FOLDER } from './ui';
import type { LanderStall } from './LanderStallPanel';
import './landing-prs.css';

export type LandingPr = {
  number: number; steps: string[]; head: string; state: string;
  onFix: { attempt: number; head: string; at: string } | null;
  lastFixAttempt: number; fixOnMain: boolean;
  ciHeld: { held: boolean; why: string; passes?: number };
};
type BuildPrs = { build: string; prs: LandingPr[]; passes: number };

const T = 'Landing PRs';
const PANEL = 'panel:build-orchestrator.landing-prs';
export const LAYOUT_KEY = 'landing.prsLayout';
export const LAYOUTS = ['rows', 'cards', 'strips'] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_LABEL: Record<Layout, string> = { rows: 'Row per PR', cards: 'Card per PR', strips: 'Strip per PR' };
/** The CI hold line of the Dec 5 stall, and how many passes on it earn the chip. */
export const MAIN_NOT_MERGED = 'main is not merged into the build yet';
export const WAIT_PASSES = 3;

const api = pluginApi(FOLDER, 'The build orchestrator', { unavailable: 'The build orchestrator is switched off or its server part is not running.' });

const short = (sha: string) => (sha || '').slice(0, 8);
const when = (iso: string) => (iso ? new Date(iso).toLocaleString() : '');
/** Steps as ranges: s1, s2 … s20 reads "s1–s20"; ids that are not s<n> stay as they are. */
export function stepsText(steps: string[]): string {
  if (!steps?.length) return 'no steps';
  const out: string[] = [];
  let run: number[] = [];
  const flush = () => { if (run.length) out.push(run.length > 2 ? `s${run[0]}–s${run[run.length - 1]}` : run.map((n) => `s${n}`).join(', ')); run = []; };
  for (const id of steps) {
    const m = /^s(\d+)$/.exec(id);
    if (m && run.length && Number(m[1]) === (run.at(-1) ?? -1) + 1) run.push(Number(m[1]));
    else { flush(); if (m) run.push(Number(m[1])); else out.push(id); }
  }
  flush();
  return out.join(', ');
}
export const rowTarget = (build: string, n: number) => `row:${build}/pr:${n}`;
export const fixText = (p: LandingPr) => (p.lastFixAttempt > 0 ? `fix attempt ${p.lastFixAttempt} ${p.fixOnMain ? 'on main' : 'not on main yet'}` : 'no fix');
/** Passes this PR has waited on "main is not merged into the build yet": its own count, else the build's stall record. */
export const waitPasses = (p: LandingPr, buildPasses: number) => (p.ciHeld?.held && String(p.ciHeld.why).includes(MAIN_NOT_MERGED) ? p.ciHeld.passes ?? buildPasses : 0);
const STATE_TONE: Record<string, 'accent' | 'success' | 'warning' | 'danger'> = { merged: 'success', landed: 'success', open: 'accent', 'ci-running': 'accent', 'ci-red': 'danger', closed: 'danger', held: 'warning' };

// ---------------------------------------------------------------- the API

/** 404 with no landing detail, or no answer at all: the route is not on this server. */
async function absent(r: Response | null): Promise<boolean> {
  if (!r) return true;
  if (r.status !== 404) return false;
  const body = await r.clone().json().catch(() => null) as { detail?: string } | null;
  return !/landing|build/i.test(String(body?.detail ?? ''));
}

async function queueBuilds(): Promise<string[]> {
  const ids = new Set<string>();
  const t = await api.call<{ ok: boolean; rows?: { id: string; status: string; fix?: { state?: string } | null }[] }>(
    `table?status=${encodeURIComponent(QUEUE_VIEW.join(','))}&landed=0&limit=50&offset=0`).catch(() => null);
  for (const r of t?.rows ?? []) if (r.status !== 'failed' || r.fix?.state) ids.add(r.id);
  return [...ids];
}

async function stallPasses(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const s = await api.call<{ stalls?: LanderStall[] }>('lander/stalls').catch(() => null);
  for (const x of s?.stalls ?? []) if (x.state === 'open' && String(x.line).includes(MAIN_NOT_MERGED)) out.set(x.build, x.passes);
  return out;
}

export async function loadLandingPrs(): Promise<{ builds: BuildPrs[]; missing: boolean }> {
  const [ids, passes] = await Promise.all([queueBuilds(), stallPasses()]);
  for (const b of passes.keys()) if (!ids.includes(b)) ids.push(b);
  const builds: BuildPrs[] = [];
  let missing = false;
  for (const build of ids) {
    const r = await api.fetch(`landing/${encodeURIComponent(build)}/prs`).catch(() => null);
    if (await absent(r)) { missing = true; break; }
    if (!r || !r.ok) continue;
    const body = await r.json().catch(() => null) as LandingPr[] | { prs?: LandingPr[] } | null;
    const prs = Array.isArray(body) ? body : body?.prs ?? [];
    if (prs.length) builds.push({ build, prs: [...prs].sort((a, b) => a.number - b.number), passes: passes.get(build) ?? 0 });
  }
  return { builds: missing ? [] : builds, missing };
}

// ---------------------------------------------------------------- console-control target and the layout setting

export function registerLandingPrsTargets(rt: AxfRuntime): void {
  controlRegistry(rt).register({
    address: PANEL, kind: 'panel', label: T, keywords: ['landing', 'pr', 'prs', 'onfix', 'on fix', 'fix attempt', 'ci held', 'main not merged', 'size cap', 'split'],
    open: () => rt.navigate('merge-queue'),
    get: () => null,
  });
}

function useLayout(): Layout {
  const rt = useRuntime();
  const [v, setV] = useState<unknown>(() => rt.settings.get(LAYOUT_KEY));
  useEffect(() => rt.settings.onChange(LAYOUT_KEY, (x) => setV(x)), [rt]);
  return (LAYOUTS as readonly string[]).includes(String(v)) ? (v as Layout) : 'rows';
}

// ---------------------------------------------------------------- one PR, the pieces every layout uses

function Facts({ p, build, passes }: { p: LandingPr; build: string; passes: number }) {
  const waited = waitPasses(p, passes);
  return (
    <>
      <span className="axp-build-orchestrator__lprs-pr fx-mono">#{p.number}</span>
      <span className="axp-build-orchestrator__lprs-steps fx-small" title={`Steps: ${(p.steps ?? []).join(', ')}`}>{stepsText(p.steps)}</span>
      <span className="axp-build-orchestrator__lprs-head fx-mono fx-small fx-muted" title={p.head ? `Head ${p.head}` : 'No head yet'}>{short(p.head) || '—'}</span>
      <span className="axp-build-orchestrator__lprs-chips">
        <Chip tone={STATE_TONE[p.state]}>{p.state || 'unknown'}</Chip>
        <span title={`Last fix attempt of ${build}: ${p.lastFixAttempt || 'none'}`}><Chip tone={p.lastFixAttempt > 0 ? (p.fixOnMain ? 'success' : 'warning') : undefined}>{fixText(p)}</Chip></span>
        {p.onFix?.head
          ? <span title={`onFix: attempt ${p.onFix.attempt}, head ${p.onFix.head}${p.onFix.at ? `, ${when(p.onFix.at)}` : ''}`}><Chip tone="success">onFix recorded ({short(p.onFix.head)})</Chip></span>
          : <span title="No onFix record for this PR: CI waits until the lander records the merge of main after the fix"><Chip tone={p.lastFixAttempt > 0 ? 'danger' : undefined}>onFix missing</Chip></span>}
        {waited > WAIT_PASSES && <span title={`Waited on "${MAIN_NOT_MERGED}" for ${waited} passes`}><Chip tone="danger">waiting {waited} passes</Chip></span>}
      </span>
      {p.ciHeld?.held && <span className="axp-build-orchestrator__lprs-why fx-small" title={p.ciHeld.why}>CI held: {p.ciHeld.why}</span>}
    </>
  );
}

const tone = (p: LandingPr, passes: number) => (waitPasses(p, passes) > WAIT_PASSES ? 'danger' : p.ciHeld?.held ? 'warning' : 'none');

function BuildPrsView({ b, layout }: { b: BuildPrs; layout: Layout }) {
  const head = <h4 className="axp-build-orchestrator__lprs-build fx-mono fx-small" title={b.build}>{b.build} · {b.prs.length} PR{b.prs.length === 1 ? '' : 's'}</h4>;
  if (layout === 'cards') {
    return (
      <div className="fx-stack axp-build-orchestrator__lprs-group">{head}
        <div className="axp-build-orchestrator__lprs-cards">
          {b.prs.map((p) => (
            <div key={p.number} className="axp-build-orchestrator__lprs-card" data-axf-target={rowTarget(b.build, p.number)} data-tone={tone(p, b.passes)}>
              <Container title={`PR #${p.number}`} icon="git-merge"><div className="axp-build-orchestrator__lprs-cardbody"><Facts p={p} build={b.build} passes={b.passes} /></div></Container>
            </div>))}
        </div>
      </div>
    );
  }
  return (
    <div className="fx-stack axp-build-orchestrator__lprs-group">{head}
      <ul className={`axp-build-orchestrator__lprs-list axp-build-orchestrator__lprs-list--${layout}`} aria-label={`PRs of ${b.build}`}>
        {b.prs.map((p) => (
          <li key={p.number} className="axp-build-orchestrator__lprs-row" data-axf-target={rowTarget(b.build, p.number)} data-tone={tone(p, b.passes)}>
            <Facts p={p} build={b.build} passes={b.passes} />
          </li>))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- the card

export function LandingPrsPanel() {
  const layout = useLayout();
  const [data, setData] = useState<{ builds: BuildPrs[]; missing: boolean } | null>(null);
  const [error, setError] = useState('');

  const reload = useCallback(() => loadLandingPrs().then((r) => { setData(r); setError(''); }, (e: Error) => setError(e.message)), []);
  useEffect(() => {
    void reload();
    const t = window.setInterval(() => { void reload(); }, 30000);
    return () => window.clearInterval(t);
  }, [reload]);

  const builds = data?.builds ?? [];
  const prs = builds.reduce((n, b) => n + b.prs.length, 0);
  const held = builds.reduce((n, b) => n + b.prs.filter((p) => p.ciHeld?.held).length, 0);
  return (
    <div className="axp-build-orchestrator__lprs" data-axf-target={PANEL} data-layout={layout}>
      <Container title={T} icon="git-merge"
        actions={<div className="fx-row" role="toolbar" aria-label="Landing PRs">
          {data && !data.missing && <Chip tone={held ? 'warning' : 'success'}>{held ? `${held} of ${prs} CI held` : `${prs} PR${prs === 1 ? '' : 's'}, none held`}</Chip>}
          <Button size="sm" tone="quiet" icon="refresh" title="Read the landing PRs again" onClick={() => void reload()}>Refresh</Button></div>}>
        <div className="fx-stack axp-build-orchestrator__lprs-body">
          {error && <Note tone="danger">{error}</Note>}
          {!data && !error && <p className="fx-muted fx-small">Loading…</p>}
          {data?.missing && <p className="fx-muted fx-small axp-build-orchestrator__lprs-empty">The landing PRs API is not on this server yet: nothing to show.</p>}
          {data && !data.missing && (builds.length
            ? builds.map((b) => <BuildPrsView key={b.build} b={b} layout={layout} />)
            : <p className="fx-muted fx-small axp-build-orchestrator__lprs-empty">No build in the landing line has a PR yet.</p>)}
        </div>
      </Container>
    </div>
  );
}
