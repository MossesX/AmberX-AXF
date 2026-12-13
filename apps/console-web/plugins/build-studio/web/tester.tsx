/**
 * The Tester tab: every Tester run (build.testerRuns, PIPELINE.md 2d) as a card, newest first, phone first (one column,
 * everything wraps, the card's own line says state, time, cost, PR and CI). Open a card for its timeline: the start,
 * what the pipeline did, the run's and each step's status moves, rule changes and fix builds it made, CI and the end,
 * then what was planted, each step's result and the run logs. Every button and menu item is a registered action
 * (`build-studio.tester-*`, index.tsx), so each is also a console-control@1 command (REST, MCP, `axf console`, voice).
 */
import { useMemo } from 'react';
import { Button, IconButton, ModelBadge, Note, PageToolbar, safeHref } from '@console/axf/react';
import { allRuns, byId, copyText, patchStore, runKey, runText, runTone, timeline, toggleRun, useStudio, type TesterRun } from './api';
import { openMenuFor } from './ctxmenu';
import { TesterAgentField } from './orchestrator';
import { span, stamp, ago, useTick } from './parts';

type Run = TesterRun & { build: string; title: string };
const STATE_LABEL: Record<string, string> = { running: 'Running', passed: 'Passed', failed: 'Failed', stopped: 'Stopped' };
const usd = (n?: number) => `$${(n ?? 0).toFixed(2)}`;

export function TesterTab() {
  const s = useStudio();
  const items = s.state?.items ?? [];
  const runs = useMemo(() => allRuns(items), [items]);
  const shown = runs.filter((r) => s.testerShow.includes(r.state) && (!s.testerBuild || r.build === s.testerBuild));
  const lane = s.state?.tester?.length ?? 0;
  const going = runs.filter((r) => r.state === 'running').length;
  const one = s.testerBuild ? byId(s.testerBuild) : null;
  const agent = s.state?.control?.testerAgent;

  return (
    <section className="axp-bs-main" data-bs-ctx="bg|tester" aria-label="Tester runs">
      <PageToolbar view="build-studio" slot="tester" label="Tester actions" className="axp-bs-toolbar" />
      <p className="axp-bs-muted" data-bs-ctx="bg|tester">
        Every Tester run, newest first: {runs.length} run{runs.length === 1 ? '' : 's'} recorded · {going} running · {lane} build{lane === 1 ? '' : 's'} in the Tester lane.
        Tap a run for its timeline. Right-click or long-press a run for what you can do to it.
      </p>
      {agent && <TesterAgentField a={agent} />}
      {one && (
        <Note tone="info">
          Only the runs of <b>{one.title}</b>. <Button icon="x" onClick={() => patchStore({ testerBuild: null })}>Show every build's runs</Button>
        </Note>
      )}
      {s.state && !runs.length && <Note tone="info">No Tester runs yet. Send a plan to the Tester lane (Plans or Orchestrator: Send to… → Tester lane); each run it gets is recorded here.</Note>}
      {!!runs.length && !shown.length && <Note tone="info">No run matches what is shown. Turn the run states back on from the toolbar.</Note>}
      <ol className="axp-bs-runs" aria-label="Tester runs">
        {shown.map((r) => <RunCard key={runKey(r.build, r.run)} r={r} open={s.testerOpen.includes(runKey(r.build, r.run))} />)}
      </ol>
    </section>
  );
}

/** One run: a header line you can tap (state, run number, build, time, cost, PR, CI); open, its timeline and details. */
export function RunCard({ r, open }: { r: Run; open: boolean }) {
  const now = useTick(r.state === 'running' ? 1000 : 60000);
  const key = runKey(r.build, r.run);
  const took = r.endedAt ? span((r.seconds || 0) * 1000) : r.startedAt ? `${span(now - Date.parse(r.startedAt))} so far` : '';
  return (
    <li className="axp-bs-run" data-tone={runTone(r.state)} data-open={open ? '' : undefined} data-bs-ctx={`trun|${r.build}|${r.run}`}>
      <header className="axp-bs-run__head">
        <span className="axp-bs-badge" data-tone={runTone(r.state)}>{STATE_LABEL[r.state] ?? r.state}</span>
        <span className="axp-bs-run__title">Run {r.run} · {r.test || r.title}</span>
        <IconButton icon={open ? 'chevron-up' : 'chevron-down'} label={open ? 'Close the timeline' : 'Open the timeline'} onClick={() => toggleRun(key)} />
        <IconButton icon="more" label="Everything you can do to this run" onClick={(e) => openMenuFor(e.currentTarget)} />
      </header>
      <div className="axp-bs-run__line">
        <span>{stamp(r.startedAt)}</span>
        {took && <span>{took}</span>}
        <span>{usd(r.cost?.usd)}{r.cost?.runs ? ` · ${r.cost.runs} step run${r.cost.runs === 1 ? '' : 's'}` : ''}</span>
        <span className="axp-bs-run__agent">{r.agent?.agent || 'default'} <ModelBadge model={r.agent?.model || 'opus'} compact /></span>
        {r.pr?.url && <a href={safeHref(r.pr.url)} target="_blank" rel="noreferrer">PR {r.pr.number}</a>}
        {r.ci?.state && (r.ci.url ? <a href={safeHref(r.ci.url)} target="_blank" rel="noreferrer">CI {r.ci.state}</a> : <span>CI {r.ci.state}</span>)}
        {(r.rules?.length ?? 0) > 0 && <span>{r.rules.length} rule change{r.rules.length === 1 ? '' : 's'}</span>}
        {(r.fixes?.length ?? 0) > 0 && <span>{r.fixes.length} fix build{r.fixes.length === 1 ? '' : 's'}</span>}
      </div>
      {r.test && r.test !== r.title && <div className="axp-bs-muted">Build: {r.title}</div>}
      {r.note && <div className="axp-bs-prose">{r.note}</div>}
      {open && <RunDetails r={r} />}
    </li>
  );
}

/** An open run: its timeline, then what was planted, each step's result, the run logs and the run's own buttons. */
export function RunDetails({ r }: { r: Run }) {
  const ev = timeline(r);
  const steps = Object.entries(r.steps ?? {});
  const title = (id: string) => r.plantedSteps?.find((x) => x.id === id)?.title ?? id;
  return (
    <div className="axp-bs-run__body fx-stack">
      <h3 className="axp-bs-h3">Timeline <span className="axp-bs-muted">{ev.length} event{ev.length === 1 ? '' : 's'}</span></h3>
      <ol className="axp-bs-tline" aria-label={`Timeline of run ${r.run}`}>
        {ev.map((e, i) => (
          <li key={i} className="axp-bs-tline__ev" data-kind={e.kind} data-tone={e.tone}>
            <span className="axp-bs-tline__dot" aria-hidden="true" />
            <div className="axp-bs-tline__body">
              <div className="axp-bs-tline__text">{e.text}</div>
              {e.why && <div className="axp-bs-muted axp-bs-prose">{e.why}</div>}
              <div className="axp-bs-tline__at">{stamp(e.at)}{e.at ? ` · ${ago(e.at)}` : ''}</div>
            </div>
          </li>
        ))}
      </ol>
      <h3 className="axp-bs-h3">Planted <span className="axp-bs-muted">{r.plantedSteps?.length ?? 0} step{r.plantedSteps?.length === 1 ? '' : 's'}</span></h3>
      {r.planted && <div className="axp-bs-prose">{r.planted}</div>}
      <ol className="axp-bs-tline__list">
        {(r.plantedSteps ?? []).map((st) => (
          <li key={st.id}><b>{st.title}</b>{st.files.length ? <div className="axp-bs-mono axp-bs-muted">{st.files.join(', ')}</div> : null}</li>
        ))}
      </ol>
      {!!steps.length && <>
        <h3 className="axp-bs-h3">Step results</h3>
        <ul className="axp-bs-tline__list">
          {steps.map(([id, st]) => (
            <li key={id}><span className="axp-bs-badge" data-tone={runTone(st.status)}>{st.status}</span> <b>{title(id)}</b>{st.result ? <div className="axp-bs-prose axp-bs-muted">{st.result}</div> : null}</li>
          ))}
        </ul>
      </>}
      {!!r.logs?.length && <>
        <h3 className="axp-bs-h3">Logs</h3>
        <ul className="axp-bs-tline__list axp-bs-mono">{r.logs.map((l) => <li key={l}>{l}</li>)}</ul>
      </>}
      <dl className="axp-bs-meta">
        <dt>Started</dt><dd>{stamp(r.startedAt)}{r.by ? ` by ${r.by}` : ''}</dd>
        <dt>Ended</dt><dd>{r.endedAt ? `${stamp(r.endedAt)} · ${span((r.seconds || 0) * 1000)}` : 'still running'}</dd>
        <dt>Build status</dt><dd>{r.statusAtStart || '—'} → {r.statusAtEnd || (r.endedAt ? '—' : 'running')}</dd>
        <dt>Cost</dt><dd>{usd(r.cost?.usd)} over {r.cost?.runs ?? 0} step run{r.cost?.runs === 1 ? '' : 's'}</dd>
      </dl>
      <div className="axp-bs-actions">
        <Button icon="copy" onClick={() => void copyText(runText(r), 'Copied the run.')}>Copy text</Button>
        <Button icon="layers" onClick={() => patchStore({ tab: 'orchestrator', build: r.build })}>Show the build</Button>
        <Button icon="sliders" onClick={() => patchStore({ testerBuild: r.build })}>Only this build's runs</Button>
      </div>
    </div>
  );
}

