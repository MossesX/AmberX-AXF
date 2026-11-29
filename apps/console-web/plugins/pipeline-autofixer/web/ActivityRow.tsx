/**
 * Pipeline Autofixer, one row of the live activity list (autofix@1 activity, framework/spec/PIPELINE-AUTOFIX.md).
 *
 * The head is the summary the list holds (badge, kind icon, title, start, end, live duration, cost) in fixed-width
 * cells so a ticking duration or a new badge never moves the row. Tapping it opens the details, read from
 * GET activities/{id}: the commands it ran, its output, errors, files, PRs and CI runs. An open row reads its details
 * again whenever the summary changes (state, end time or what the details hold), so a running row's output follows.
 */
import { useEffect, useRef, useState } from 'react';
import { Chip, Icon } from '@console/axf/react';
import { pluginFetch } from '@console/plugins';

export const FOLDER = 'pipeline-autofixer';

export type ActivityState = 'running' | 'pass' | 'fail' | 'skipped';
export type ActivityKind = 'action' | 'check' | 'test' | 'fix' | 'ci' | 'merge' | 'restart';

export const ACTIVITY_STATES: ActivityState[] = ['running', 'pass', 'fail', 'skipped'];
export const ACTIVITY_KINDS: ActivityKind[] = ['action', 'check', 'test', 'fix', 'ci', 'merge', 'restart'];

export interface ActivityCounts { commands: number; errors: number; files: number; prs: number; ciRuns: number; output: number }

/** A list row: the activity without its details (GET activities, the events stream). */
export interface ActivitySummary {
  id: string;
  runId: string;
  kind: ActivityKind;
  title: string;
  state: ActivityState;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  costUsd: number;
  counts?: Partial<ActivityCounts>;
}

export interface ActivityPr { number?: number; url?: string; title?: string; state?: string }
export interface ActivityCiRun { id?: string | number; name?: string; url?: string; state?: string }
export interface ActivityDetails {
  commands: unknown[];
  output: string;
  errors: unknown[];
  files: unknown[];
  prs: ActivityPr[];
  ciRuns: ActivityCiRun[];
}

export const STATE_LABEL: Record<ActivityState, string> = { running: 'Running', pass: 'Pass', fail: 'Fail', skipped: 'Skipped' };
export const KIND_LABEL: Record<ActivityKind, string> = { action: 'Action', check: 'Check', test: 'Test', fix: 'Fix', ci: 'CI run', merge: 'Merge', restart: 'Restart' };
const STATE_TONE: Record<ActivityState, 'accent' | 'success' | 'danger' | undefined> = { running: 'accent', pass: 'success', fail: 'danger', skipped: undefined };
const KIND_ICON: Record<ActivityKind, string> = { action: 'zap', check: 'check-circle', test: 'play', fix: 'hammer', ci: 'cloud', merge: 'branch', restart: 'refresh' };

export function toMs(iso: string): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/** Live duration: a running row counts from its start to `now`; a finished one keeps the recorded figure. */
export function liveDuration(a: ActivitySummary, now: number): number {
  if (a.state !== 'running') return Math.max(0, a.durationMs || 0);
  const s = toMs(a.startedAt);
  return s === null ? Math.max(0, a.durationMs || 0) : Math.max(0, now - s, a.durationMs || 0);
}

export function fmtDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function fmtTime(iso: string): string {
  const t = toMs(iso);
  if (t === null) return '';
  return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtCost(usd: number): string {
  if (!usd) return '$0.00';
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

function text(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of ['cmd', 'command', 'message', 'path', 'file', 'text']) if (typeof o[k] === 'string') return o[k] as string;
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return v === null || v === undefined ? '' : String(v);
}

function ciTone(state: string | undefined): 'accent' | 'success' | 'danger' | undefined {
  return state && state in STATE_TONE ? STATE_TONE[state as ActivityState] : undefined;
}

/** The pass / fail / running / skipped badge; a running one animates. */
export function StateBadge({ state }: { state: ActivityState }) {
  return (
    <span className={`axp-autofix-acts__badge${state === 'running' ? ' axp-autofix-acts__badge--running' : ''}`}>
      <Chip tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Chip>
    </span>
  );
}

/** What the details hold, so a change re-reads them. */
function detailsSig(a: ActivitySummary): string {
  const c = a.counts ?? {};
  return [a.state, a.endedAt, c.commands, c.errors, c.files, c.prs, c.ciRuns, c.output].join('|');
}

function Details({ activity }: { activity: ActivitySummary }) {
  const [details, setDetails] = useState<ActivityDetails | null>(null);
  const [error, setError] = useState('');
  const sig = detailsSig(activity);
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    const q = activity.runId ? `?run=${encodeURIComponent(activity.runId)}` : '';
    pluginFetch(FOLDER, `activities/${encodeURIComponent(activity.id)}${q}`)
      .then(async (r) => {
        const j = (await r.json().catch(() => ({}))) as { details?: ActivityDetails; detail?: string };
        if (mine !== seq.current) return;
        if (!r.ok) { setError(typeof j.detail === 'string' ? j.detail : `Could not read the details (${r.status}).`); return; }
        setError('');
        setDetails(j.details ?? null);
      })
      .catch((e: unknown) => { if (mine === seq.current) setError(e instanceof Error ? e.message : 'Could not read the details.'); });
  }, [activity.id, activity.runId, sig]);

  if (error && !details) return <p className="axp-autofix-acts__note fx-small" role="alert">{error}</p>;
  if (!details) return <p className="axp-autofix-acts__note fx-small fx-muted">Reading the details…</p>;
  const empty = !details.commands.length && !details.output && !details.errors.length && !details.files.length && !details.prs.length && !details.ciRuns.length;
  return (
    <div className="axp-autofix-acts__details">
      <dl className="axp-autofix-acts__facts">
        <dt>Kind</dt><dd>{KIND_LABEL[activity.kind]}</dd>
        <dt>Started</dt><dd>{activity.startedAt || '—'}</dd>
        <dt>Ended</dt><dd>{activity.endedAt || (activity.state === 'running' ? 'still running' : '—')}</dd>
        <dt>Cost</dt><dd>{fmtCost(activity.costUsd)}</dd>
        <dt>Id</dt><dd className="fx-mono">{activity.id}</dd>
      </dl>
      {empty && <p className="axp-autofix-acts__note fx-small fx-muted">No commands, output or links recorded yet.</p>}
      {details.commands.length > 0 && (
        <section className="axp-autofix-acts__section" aria-label="Commands">
          <h4 className="axp-autofix-acts__h">Commands</h4>
          <pre className="axp-autofix-acts__pre fx-mono">{details.commands.map(text).map((c) => `$ ${c}`).join('\n')}</pre>
        </section>
      )}
      {details.errors.length > 0 && (
        <section className="axp-autofix-acts__section" aria-label="Errors">
          <h4 className="axp-autofix-acts__h">Errors</h4>
          <ul className="axp-autofix-acts__list axp-autofix-acts__errors">
            {details.errors.map((e, i) => <li key={i} className="fx-mono">{text(e)}</li>)}
          </ul>
        </section>
      )}
      {details.output && (
        <section className="axp-autofix-acts__section" aria-label="Output">
          <h4 className="axp-autofix-acts__h">Output</h4>
          <pre className="axp-autofix-acts__pre axp-autofix-acts__output fx-mono">{details.output}</pre>
        </section>
      )}
      {details.files.length > 0 && (
        <section className="axp-autofix-acts__section" aria-label="Files">
          <h4 className="axp-autofix-acts__h">Files</h4>
          <ul className="axp-autofix-acts__list">
            {details.files.map((f, i) => <li key={i} className="fx-mono">{text(f)}</li>)}
          </ul>
        </section>
      )}
      {details.prs.length > 0 && (
        <section className="axp-autofix-acts__section" aria-label="Pull requests">
          <h4 className="axp-autofix-acts__h">Pull requests</h4>
          <ul className="axp-autofix-acts__list">
            {details.prs.map((p, i) => (
              <li key={p.url || p.number || i} className="axp-autofix-acts__link">
                {p.url ? <a href={p.url} target="_blank" rel="noreferrer">{p.number ? `#${p.number}` : p.url}</a> : <span>{p.number ? `#${p.number}` : '—'}</span>}
                {p.title && <span className="axp-autofix-acts__linktitle">{p.title}</span>}
                {p.state && <Chip tone={p.state === 'merged' ? 'success' : p.state === 'closed' ? 'danger' : 'accent'}>{p.state}</Chip>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {details.ciRuns.length > 0 && (
        <section className="axp-autofix-acts__section" aria-label="CI runs">
          <h4 className="axp-autofix-acts__h">CI runs</h4>
          <ul className="axp-autofix-acts__list">
            {details.ciRuns.map((c, i) => (
              <li key={String(c.id ?? c.url ?? i)} className="axp-autofix-acts__link">
                {c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.name || String(c.id ?? 'CI run')}</a> : <span>{c.name || String(c.id ?? 'CI run')}</span>}
                {c.state && c.state in STATE_LABEL ? <StateBadge state={c.state as ActivityState} /> : c.state ? <Chip tone={ciTone(c.state)}>{c.state}</Chip> : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {error && <p className="axp-autofix-acts__note fx-small" role="alert">{error}</p>}
    </div>
  );
}

export function ActivityRow({ activity, now, expanded, onToggle }: {
  activity: ActivitySummary;
  /** the list's ticking clock (ms) */
  now: number;
  expanded: boolean;
  onToggle: (id: string) => void;
}) {
  const a = activity;
  const errs = a.counts?.errors ?? 0;
  const detailsId = `axp-autofix-act-${a.id}`;
  return (
    <li className={`axp-autofix-acts__item axp-autofix-acts__item--${a.state}${expanded ? ' is-open' : ''}`} data-axf-target={`row:${a.id}`}>
      <button type="button" data-fx-row className="axp-autofix-acts__head" aria-expanded={expanded} aria-controls={detailsId} onClick={() => onToggle(a.id)}>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--state"><StateBadge state={a.state} /></span>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--kind" title={KIND_LABEL[a.kind]}>
          <Icon name={KIND_ICON[a.kind]} size={16} /><span className="axp-autofix-acts__kind fx-small">{KIND_LABEL[a.kind]}</span>
        </span>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--title" title={a.title}>
          <span className="axp-autofix-acts__title">{a.title || '(untitled)'}</span>
          {errs > 0 && <span className="axp-autofix-acts__errs fx-small">{errs} error{errs === 1 ? '' : 's'}</span>}
        </span>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--time" title={a.startedAt}>{fmtTime(a.startedAt) || '—'}</span>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--time" title={a.endedAt}>{a.state === 'running' ? '…' : fmtTime(a.endedAt) || '—'}</span>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--num">{fmtDuration(liveDuration(a, now))}</span>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--num axp-autofix-acts__cell--cost">{fmtCost(a.costUsd)}</span>
        <span className="axp-autofix-acts__cell axp-autofix-acts__cell--chev" aria-hidden="true"><Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} /></span>
      </button>
      {expanded && <div id={detailsId} className="axp-autofix-acts__body"><Details activity={a} /></div>}
    </li>
  );
}
