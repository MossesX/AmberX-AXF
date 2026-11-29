/**
 * Pipeline Autofixer: the totals strip on top of the screen.
 *
 * The run's state chip, the overall progress bar, the pass / fail / running counts, the cost so far, the elapsed
 * time, what the session is doing now and what is next (both from its task memory), what it could not get by itself,
 * and the Start / Stop toolbar (the page toolbar asset `view:pipeline-autofixer`, handlers `pipeline-autofixer.start |
 * stop | refresh`; the handwritten bar is its fallback while the asset is not loaded). Stop is two-step: the first
 * press asks the server for a confirm token and shows what stopping ends; "Stop the run" sends it.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Button, Chip, Icon, Meter, PageToolbar, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { formatElapsed, formatUsd, runElapsedMs, type ActionResult, type Autofix, type Feed, type Missing, type RunState } from './useAutofix';

const TITLE = 'Pipeline Autofixer';
/** The view whose page toolbar asset (assets/toolbar/pipeline-autofixer.json) draws Start / Stop / Refresh. */
const VIEW = 'pipeline-autofixer';

type Tone = 'accent' | 'success' | 'warning' | 'danger' | undefined;

const STATE_LABEL: Record<RunState, string> = {
  starting: 'Starting', running: 'Running', stuck: 'Stuck', restarting: 'Restarting', 'waiting-missing': 'Waiting on something missing', passed: 'Passed', stopped: 'Stopped',
};
const STATE_TONE: Record<RunState, Tone> = {
  starting: 'accent', running: 'accent', stuck: 'warning', restarting: 'warning', 'waiting-missing': 'warning', passed: 'success', stopped: undefined,
};
const STATE_ICON: Record<RunState, string> = {
  starting: 'rocket', running: 'zap', stuck: 'alert', restarting: 'refresh', 'waiting-missing': 'key', passed: 'check-circle', stopped: 'pause',
};
const FEED_LABEL: Record<Feed, string> = { connecting: 'Connecting…', live: 'Live', polling: 'Reconnecting, reading every 5 s' };
const MISSING_KIND: Record<Missing['kind'], string> = { token: 'Token', key: 'Key', tool: 'Tool', other: 'Other' };

/** The chip's words and tone: a run that never started, a silent one and a dead one say so instead of their paper state. */
export function runChip(a: Pick<Autofix, 'run' | 'stale' | 'dead'>): { label: string; tone: Tone; icon: string } {
  const { run } = a;
  if (!run.id) return { label: 'Not started', tone: undefined, icon: 'pause' };
  if (run.state === 'stopped') return { label: 'Stopped', tone: 'danger', icon: 'x-circle' };
  if (a.stale) return { label: `${STATE_LABEL[run.state]}, silent`, tone: 'danger', icon: 'alert' };
  return { label: STATE_LABEL[run.state], tone: STATE_TONE[run.state], icon: STATE_ICON[run.state] };
}

function clock(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
}

function Stat({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="axp-pipeline-autofixer__stat" data-axf-target={`stat:autofix.${id}`}>
      <dt className="axp-pipeline-autofixer__statlabel fx-small fx-muted">{label}</dt>
      <dd className="axp-pipeline-autofixer__statvalue">{children}</dd>
    </div>
  );
}

export function Totals({ autofix: a }: { autofix: Autofix }) {
  const rt = useRuntime();
  const { run, totals, task } = a;
  const chip = runChip(a);
  const [now, setNow] = useState(() => Date.now());

  // The elapsed clock ticks only while the run is live.
  useEffect(() => {
    setNow(Date.now());
    if (!a.live) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [a.live, run.id]);

  const elapsed = runElapsedMs(run, a.live, now, a.clockSkewMs);
  const say = (r: ActionResult) => { if (r.message) rt.toast(r.message, r.ok ? 'success' : 'danger', TITLE); };
  const canStart = !a.live || a.stale;
  const canStop = a.live;
  const canAct = a.loaded && !a.busy && !a.pendingStop;
  usePublishPageState(VIEW, { canStart: canAct && canStart, canStop: canAct && canStop, state: run.id ? run.state : 'none' });
  useToolbarHandlers(VIEW, {
    'pipeline-autofixer.start': async () => { const r = await a.start(); say(r); return r; },
    'pipeline-autofixer.stop': async () => { const r = await a.stop(); say(r); return r; },
    'pipeline-autofixer.refresh': () => { a.refresh(); return { ok: true }; },
  });
  const next = task.next[0] ?? totals.next;
  const later = Math.max(0, task.next.length - 1);
  const started = clock(run.startedAt);
  const reread = task.reread;

  return (
    <section className="axp-pipeline-autofixer__totals" aria-label="Totals" data-axf-target="section:autofix-totals">
      <div className="axp-pipeline-autofixer__head">
        <div className="axp-pipeline-autofixer__state" role="status" data-axf-target="status:autofix.run-state" data-state={run.id ? run.state : 'none'}>
          <Chip tone={chip.tone}><Icon name={chip.icon} size={12} /> {chip.label}</Chip>
          {a.failingProbes > 0 && <Chip tone="warning">{a.failingProbes} failing probe{a.failingProbes === 1 ? '' : 's'}</Chip>}
          <span className="axp-pipeline-autofixer__runline fx-small fx-muted">
            {run.id ? <>Run <code className="axp-pipeline-autofixer__runid">{run.id}</code>{started && ` · started ${started}`}{run.model && ` · ${run.model}`}</> : 'No run yet'}
            {` · ${FEED_LABEL[a.feed]}`}
          </span>
        </div>
        {a.pendingStop ? (
          <div className="axp-pipeline-autofixer__actions fx-row fx-row--tight" role="group" aria-label="Confirm stopping the run">
            <Button tone="danger" size="sm" icon="x-circle" busy={a.busy === 'stop'} data-axf-target="button:autofix.confirm-stop" onClick={() => void a.confirmStop().then(say)}>Stop the run</Button>
            <Button tone="quiet" size="sm" icon="x" disabled={a.busy === 'stop'} data-axf-target="button:autofix.cancel-stop" onClick={a.cancelStop}>Keep running</Button>
          </div>
        ) : (
          <PageToolbar view={VIEW} label="Autofixer run" className="axp-pipeline-autofixer__actions" fallback={(
            <div className="axp-pipeline-autofixer__actions fx-row fx-row--tight" role="toolbar" aria-label="Autofixer run">
              <Button tone="primary" size="sm" icon="play" busy={a.busy === 'start'} disabled={!a.loaded || !canStart} title={canStart ? 'Start the headless session on the VPS' : 'The session is already running'} data-axf-target="button:autofix.start" onClick={() => void a.start().then(say)}>Start</Button>
              <Button tone="neutral" size="sm" icon="pause" busy={a.busy === 'stop'} disabled={!a.loaded || !canStop} title={canStop ? 'Stop the session (asks first)' : 'Nothing is running'} data-axf-target="button:autofix.stop" onClick={() => void a.stop().then(say)}>Stop</Button>
            </div>
          )} />
        )}
      </div>

      {a.pendingStop && <p className="axp-pipeline-autofixer__note fx-small" role="alert" data-axf-target="note:autofix.stop-confirm">{a.pendingStop.message.replace(/\s*Send the same call again with this confirm token\.?/, '')}</p>}
      {a.error && <p className="axp-pipeline-autofixer__note axp-pipeline-autofixer__note--error fx-small" role="alert" data-axf-target="note:autofix.error">{a.error}</p>}

      <div className="axp-pipeline-autofixer__progress" data-axf-target="stat:autofix.progress">
        <Meter value={totals.progressPct} active={a.live && !a.stale} done={run.state === 'passed'} label="Overall progress" />
        <span className="axp-pipeline-autofixer__pct">{totals.progressPct}%</span>
        <span className="fx-small fx-muted">{task.done.length} done{task.doing ? ' · 1 in hand' : ''} · {task.next.length} to go</span>
      </div>

      <dl className="axp-pipeline-autofixer__stats">
        <Stat id="pass" label="Pass"><Chip tone="success">{totals.pass}</Chip></Stat>
        <Stat id="fail" label="Fail"><Chip tone={totals.fail ? 'danger' : undefined}>{totals.fail}</Chip></Stat>
        <Stat id="running" label="Running"><Chip tone={totals.running ? 'accent' : undefined}>{totals.running}</Chip></Stat>
        <Stat id="cost" label="Cost so far"><span className="axp-pipeline-autofixer__figure">{formatUsd(totals.costUsd)}</span></Stat>
        <Stat id="elapsed" label="Elapsed"><span className="axp-pipeline-autofixer__figure">{elapsed === null ? '–' : formatElapsed(elapsed)}</span></Stat>
      </dl>

      <div className="axp-pipeline-autofixer__memory">
        <div className="axp-pipeline-autofixer__memo" data-axf-target="stat:autofix.doing">
          <span className="axp-pipeline-autofixer__statlabel fx-small fx-muted"><Icon name="zap" size={12} /> Doing now</span>
          <p className="axp-pipeline-autofixer__memotext">{task.doing || (a.live ? 'Deciding what to fix next.' : 'Nothing: the session is not running.')}</p>
          {a.lastActivity && a.lastActivity.runId === run.id && a.lastActivity.state === 'running' && <p className="axp-pipeline-autofixer__memosub fx-small fx-muted">{a.lastActivity.title}</p>}
        </div>
        <div className="axp-pipeline-autofixer__memo" data-axf-target="stat:autofix.next">
          <span className="axp-pipeline-autofixer__statlabel fx-small fx-muted"><Icon name="arrow-right" size={12} /> Next</span>
          <p className="axp-pipeline-autofixer__memotext">{next || (run.state === 'passed' ? 'Nothing: the full pipeline test passed.' : 'Nothing queued yet.')}</p>
          {(later > 0 || reread) && (
            <p className="axp-pipeline-autofixer__memosub fx-small fx-muted">
              {later > 0 && `+${later} more after that`}
              {later > 0 && reread && ' · '}
              {reread && (reread.due ? 'task memory due for a re-read' : `re-reads its task memory in ${reread.inMin} min`)}
            </p>
          )}
        </div>
      </div>

      {(a.missing.length > 0 || a.missingCount > 0) && (
        <div className="axp-pipeline-autofixer__missing" role="group" aria-label="Missing" data-axf-target="list:autofix-missing">
          <span className="axp-pipeline-autofixer__statlabel fx-small"><Icon name="alert" size={12} /> Missing: {a.missingCount} thing{a.missingCount === 1 ? '' : 's'} it can't get itself</span>
          <ul className="axp-pipeline-autofixer__missinglist">
            {a.missing.map((m) => (
              <li key={m.id} className="axp-pipeline-autofixer__missingrow" data-axf-target={`row:autofix-missing.${m.id}`}>
                <Chip tone="warning">{MISSING_KIND[m.kind]}</Chip>
                <span className="axp-pipeline-autofixer__missingwhat">{m.what || m.id}</span>
                {m.why && <span className="axp-pipeline-autofixer__missingwhy fx-small fx-muted">{m.why}</span>}
                <span className="axp-pipeline-autofixer__missingat fx-small fx-muted">{clock(m.at)}{m.notified ? ' · told' : ' · not told yet'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
