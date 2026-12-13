/**
 * The Orchestrator tab: every build (a plan from pending on) in one framework DataGrid driven by status, filtered from
 * the toolbar (no tabs). Each row: the build, its status badge, model, steps, a live timer, its PR and its dates (Eastern).
 * Expand a row for its steps; click it for the detail drawer (timeline, steps with results, pipeline, PR, CI, fix PRs).
 *
 * The pipeline is the adapter that provides build-pipeline@1 (Pipeline v1, PIPELINE.md); the banner on top always says
 * which adapter answers, its state (ready, working, stuck, paused, off) and what its driver did last.
 */
import { useMemo } from 'react';
import { Button, IconButton, ModelBadge, Note, PageToolbar, SelectField, safeHref } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { MODELS, STATUS, STUDIO_MOVES, byId, patchStore, queueMove, recall, send, setTesterAgent, useStudio, type Item, type Status } from './api';
import { GRIDS, openMenuFor } from './ctxmenu';
import { Cell, DateCell, Draft, StatusBadge, W, ago, sortBy, span, stamp, ts, useGridPrefs, useTick } from './parts';
import type { TesterAgent } from './pipeline';

export const ORCH_GRID = 'build-studio.orchestrator';
const STAGE: Record<string, (it: Item) => boolean> = {
  pending: (it) => it.status === 'pending', queued: (it) => it.status === 'queued', tester: (it) => it.status === 'tester', pipeline: (it) => it.stage === 'pipeline', done: (it) => it.stage === 'done',
};
const ORDER: Record<string, number> = Object.fromEntries(['queued', 'splitting', 'building', 'testing', 'fix-pr', 'built', 'landing', 'tester', 'pending', 'landed', 'failed'].map((s, i) => [s, i]));
const cap = (m: string) => (m ? m[0]!.toUpperCase() + m.slice(1) : '');

/** How long a build has been at it: queued → waiting since sent; in the pipeline → since it started; done → how long it took. */
function timer(it: Item, now: number): { head: string; a: string } {
  if (it.stage === 'done' && it.startedAt) return { head: span(ts(it.finishedAt) - ts(it.startedAt)), a: `took · ${it.label.toLowerCase()}` };
  if (it.stage === 'pipeline' && it.startedAt) return { head: span(now - ts(it.startedAt)), a: 'running' };
  if (it.status === 'queued') return { head: span(now - ts(it.sentAt || it.statusAt)), a: 'waiting in the queue' };
  if (it.status === 'tester') return { head: span(now - ts(it.statusAt)), a: 'in the Tester lane' };
  if (it.status === 'pending') return { head: span(now - ts(it.statusAt)), a: 'pending' };
  return { head: '—', a: '' };
}

/** The pipeline banner's tone by the adapter's state (pipeline/status). */
const PIPE_TONE: Record<string, 'info' | 'success' | 'warning' | 'danger'> = { working: 'info', ready: 'success', idle: 'success', stuck: 'danger', error: 'danger', paused: 'warning', off: 'warning' };

export function OrchestratorTab() {
  const s = useStudio();
  const now = useTick(1000);
  const items = s.state?.items ?? [];
  const queue = s.state?.queue ?? [];
  const lane = s.state?.tester ?? [];
  const pipe = s.state?.pipeline;
  const brake = s.state?.control;
  const prefs = useGridPrefs('orchestrator', { hidden: ['created', 'updated'] });
  const builds = useMemo(() => items.filter((it) => it.status !== 'planned' && s.filters.orchestrator.some((f) => STAGE[f]?.(it))), [items, s.filters.orchestrator]);
  const qpos = (id: string) => queue.indexOf(id);
  const cols = useMemo<GridColumn<Item>[]>(() => [
    { id: 'title', label: 'Build', width: W(76, 62), fixed: true, sortable: true, sortValue: (r) => r.title.toLowerCase(),
      render: (r) => <Cell head={r.title} a={qpos(r.id) >= 0 ? `#${qpos(r.id) + 1} in the queue${r.emergency ? ' · emergency' : ''}` : lane.indexOf(r.id) >= 0 ? `#${lane.indexOf(r.id) + 1} in the Tester lane` : r.id}
        b={r.build?.pipeline?.note || (r.status === 'queued' ? 'Waiting for pipeline' : STATUS[r.status]?.help)} /> },
    { id: 'status', label: 'Status', width: W(30), sortable: true, sortValue: (r) => ORDER[r.status] ?? 99,
      render: (r) => <Cell head={<StatusBadge status={r.status} emergency={r.emergency} />} a={`since ${stamp(r.statusAt)}`} b={r.build?.pipeline?.adapter ? `adapter: ${r.build.pipeline.adapter}` : ' '} /> },
    { id: 'model', label: 'Model', width: W(20), sortable: true, sortValue: (r) => r.model,
      render: (r) => <Cell head={r.model ? <ModelBadge model={r.model} compact /> : 'Any'} a={r.priority || 'no priority'} b={[...new Set(r.steps.map((x) => x.model).filter(Boolean))].map(cap).join(', ') || ' '} /> },
    { id: 'steps', label: 'Steps', width: W(22), sortable: true, sortValue: (r) => r.steps.length ? r.stepsDone / r.steps.length : 0,
      render: (r) => <Cell head={`${r.stepsDone}/${r.steps.length}`} a={`${r.steps.filter((x) => x.status === 'running').length} running`} b={`${r.steps.filter((x) => x.status === 'failed').length} failed`} /> },
    { id: 'timer', label: 'Timer', width: W(24), sortable: true, sortValue: (r) => ts(r.startedAt || r.sentAt || r.statusAt),
      render: (r) => { const t = timer(r, now); return <Cell head={t.head} a={t.a} b={r.finishedAt ? `finished ${stamp(r.finishedAt)}` : ' '} />; } },
    { id: 'pr', label: 'PR', width: W(24), sortable: true, sortValue: (r) => r.build?.pr?.number ?? 0,
      render: (r) => <Cell head={r.build?.pr?.url ? <a href={safeHref(r.build.pr.url)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>PR {r.build.pr.number}</a> : '—'}
        a={r.build?.ci?.state ? `CI ${r.build.ci.state}` : r.build?.branch || ' '} b={r.build?.fixPrs?.length ? `${r.build.fixPrs.length} fix PR${r.build.fixPrs.length === 1 ? '' : 's'}` : r.build?.pr?.stackedOn ? `stacked on PR ${r.build.pr.stackedOn}` : ' '} /> },
    { id: 'sent', label: 'Sent', width: W(30), sortable: true, sortValue: (r) => ts(r.sentAt), render: (r) => <DateCell iso={r.sentAt} /> },
    { id: 'started', label: 'Started', width: W(30), sortable: true, sortValue: (r) => ts(r.startedAt), render: (r) => (r.startedAt ? <DateCell iso={r.startedAt} /> : <Cell head="Not started" a={r.status === 'queued' ? 'waiting for pipeline' : ' '} />) },
    { id: 'finished', label: 'Finished', width: W(30), sortable: true, sortValue: (r) => ts(r.finishedAt), render: (r) => (r.finishedAt ? <DateCell iso={r.finishedAt} /> : <Cell head="—" />) },
    { id: 'created', label: 'Created', width: W(30), sortable: true, sortValue: (r) => ts(r.createdAt), render: (r) => <DateCell iso={r.createdAt} /> },
    { id: 'updated', label: 'Updated', width: W(30), sortable: true, sortValue: (r) => ts(r.updatedAt), render: (r) => <DateCell iso={r.updatedAt} /> },
  ], [queue, now]); // eslint-disable-line react-hooks/exhaustive-deps
  GRIDS.set(ORCH_GRID, { label: 'Orchestrator', columns: cols, hidden: prefs.hidden, sort: prefs.sort });
  // pipeline order by default: the queue as the pipeline takes it, then what's running, then the rest
  const ordered = useMemo(() => prefs.sort ? sortBy(builds, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue)
    : [...builds].sort((a, b) => (ORDER[a.status] ?? 99) - (ORDER[b.status] ?? 99) || (qpos(a.id) - qpos(b.id)) || ts(b.statusAt) - ts(a.statusAt)), [builds, prefs.sort, cols]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = s.build ? byId(s.build) : null;

  return (
    <div className={`axp-bs-split ${cur ? 'has-side' : ''}`}>
      <section className="axp-bs-main" data-bs-ctx="bg|orchestrator" aria-label="Orchestrator">
        <PageToolbar view="build-studio" slot="orchestrator" label="Orchestrator actions" className="axp-bs-toolbar" />
        {pipe && <Note tone={PIPE_TONE[pipe.state] ?? 'info'}>Pipeline: {pipe.label || pipe.id} · {pipe.state}. {pipe.note}</Note>}
        {brake && (
          <Note tone={brake.paused ? 'warning' : 'info'}>
            {brake.paused ? `Brake on: paused${brake.by ? ` by ${brake.by}` : ''}${brake.at ? ` ${stamp(brake.at)}` : ''}${brake.why ? ` (${brake.why})` : ''}. Nothing new starts; builds already started keep going.`
              : `Brake off: ${brake.active} of ${brake.cap} build${brake.cap === 1 ? '' : 's'} at a time in the pipeline, ${brake.room} free.`} Up to {brake.fixCap} fix PRs per build. Pause or resume from the toolbar; the caps change only by a PR (contract.json).
          </Note>
        )}
        {brake?.testerAgent && <TesterAgentField a={brake.testerAgent} />}
        <div className="axp-bs-gridwrap">
          <DataGrid<Item> id={ORCH_GRID} label="Orchestrator: builds" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
            groups={[{ id: 'builds', title: `${builds.length} build${builds.length === 1 ? '' : 's'}${prefs.sort ? '' : ' · in pipeline order'} · ${queue.length} queued`, rows: ordered, groups: [], fixed: true }]}
            hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
            rowTone={(r) => r.tone} selected={s.build} rowCtx={(r) => ({ target: 'bs-build', payload: r.id })}
            onRowClick={(r) => patchStore({ build: s.build === r.id ? null : r.id })}
            expanded={s.expanded} onToggleExpand={(id) => patchStore({ expanded: s.expanded.includes(id) ? s.expanded.filter((x) => x !== id) : [...s.expanded, id] })} renderDetail={(r) => <BuildSteps it={r} />}
            empty={<div className="fx-empty">No builds with the statuses picked on the toolbar. Send a plan to pending, queued or the Tester lane from the Plans tab.</div>} />
        </div>
      </section>
      {cur && <aside className="axp-bs-side" aria-label="Build details"><BuildDrawer it={cur} pos={qpos(cur.id)} /></aside>}
    </div>
  );
}

/** Who runs the Tester lane's runs: an agent's name (empty = none assigned yet) and its model (empty = the default,
 *  Opus). Saved on the server (tester-agent); also `build-studio.tester-agent:<agent>:<model>` by voice, REST and MCP. */
export function TesterAgentField({ a }: { a: TesterAgent }) {
  const models = [{ value: '', label: `Default (${cap(a.default)})` }, ...MODELS.filter(Boolean).map((m) => ({ value: m, label: cap(m) }))];
  return (
    <div className="axp-bs-row2" data-axf-target="build-studio.tester-agent" aria-label="Tester agent">
      <Draft label="Tester agent" value={a.agent} placeholder="None yet: Tester runs use the default"
        hint={`Tester runs go as ${a.agent || 'the default agent'} on ${cap(a.runsModel)}${a.at ? ` · set ${a.by ? `by ${a.by} ` : ''}${stamp(a.at)}` : ''}.`}
        onSave={(v) => { if (v.trim() !== a.agent) void setTesterAgent(v, a.model); }} />
      <SelectField label="Tester model" value={a.model} options={models} onChange={(m) => void setTesterAgent(a.agent, m)} />
    </div>
  );
}

/** A build's steps under its row: number, title (wrapped), status, model, result. */
export function BuildSteps({ it }: { it: Item }) {
  if (!it.steps.length) return <p className="axp-bs-muted">No steps.</p>;
  return (
    <ol className="axp-bs-buildsteps">
      {it.steps.map((st, i) => (
        <li key={st.id} className={`axp-bs-buildstep is-${st.status}`} data-bs-ctx={`bstep|${it.id}|${st.id}`}>
          <span className="axp-bs-step__n">{i + 1}</span>
          <div className="axp-bs-step__body">
            <div className="axp-bs-step__title-ro">{st.title}</div>
            {st.text && <div className="axp-bs-prose axp-bs-muted">{st.text}</div>}
            {st.result && <div className="axp-bs-prose">{st.result}</div>}
          </div>
          <span className="axp-bs-badge" data-tone={st.status === 'done' ? 'success' : st.status === 'failed' ? 'danger' : st.status === 'running' ? 'accent' : 'muted'}>{st.status}</span>
          {st.model && <ModelBadge model={st.model} compact />}
        </li>
      ))}
    </ol>
  );
}

/** The detail drawer: what the build is, where it is, what can be done to it now, and its whole timeline. */
export function BuildDrawer({ it, pos }: { it: Item; pos: number }) {
  const next = STUDIO_MOVES[it.status as Status] ?? [];
  const b = it.build ?? {};
  return (
    <div className="axp-bs-editor fx-stack" data-bs-ctx={`build|${it.id}`}>
      <header className="axp-bs-editor__head">
        <StatusBadge status={it.status} emergency={it.emergency} />
        <span className="axp-bs-muted">{pos >= 0 ? `#${pos + 1} in the queue` : it.id}</span>
        <IconButton icon="more" label="Everything you can do to this build" onClick={(e) => openMenuFor(e.currentTarget)} />
        <IconButton icon="x" label="Close the details" onClick={() => patchStore({ build: null })} />
      </header>
      <h2 className="axp-bs-title-ro">{it.title}</h2>
      {it.notes && <div className="axp-bs-prose">{it.notes}</div>}
      <div className="axp-bs-actions">
        {next.includes('queued') && <Button icon="list" tone="primary" onClick={() => void send(it.id, 'queued')}>Send to queued</Button>}
        {(next.includes('queued') || (it.status === 'queued' && !it.emergency)) && <Button icon="zap" onClick={() => void send(it.id, 'queued', true)}>Emergency: front of the queue</Button>}
        {it.status === 'queued' && <Button icon="chevron-up" onClick={() => void queueMove(it.id, -1)}>Earlier</Button>}
        {it.status === 'queued' && <Button icon="chevron-down" onClick={() => void queueMove(it.id, 1)}>Later</Button>}
        {next.includes('tester') && <Button icon="eye" disabled={!it.steps.length} onClick={() => void send(it.id, 'tester')}>Send to Tester</Button>}
        {next.includes('pending') && <Button icon="clock" onClick={() => void (it.status === 'queued' ? recall(it.id, 'pending') : send(it.id, 'pending'))}>{it.status === 'queued' ? 'Back to pending' : 'Send to pending'}</Button>}
        {next.includes('planned') && <Button icon="undo" onClick={() => void recall(it.id)}>{it.status === 'failed' ? 'Re-plan' : 'Recall to planned'}</Button>}
        {it.editable && <Button icon="edit" onClick={() => patchStore({ tab: 'plans', selected: it.id })}>Edit in Plans</Button>}
      </div>
      <dl className="axp-bs-meta">
        <dt>Pipeline</dt><dd>{b.pipeline ? `${b.pipeline.adapter ?? ''}: ${b.pipeline.note || b.pipeline.state || ''}` : it.status === 'pending' ? 'not sent to the pipeline yet' : '—'}</dd>
        {b.branch && <><dt>Branch</dt><dd className="axp-bs-mono">{b.branch}</dd></>}
        {b.pr?.url && <><dt>PR</dt><dd><a href={safeHref(b.pr.url)} target="_blank" rel="noreferrer">PR {b.pr.number}</a>{b.pr.stackedOn ? ` · stacked on PR ${b.pr.stackedOn}` : ''}{b.pr.state ? ` · ${b.pr.state}` : ''}</dd></>}
        {b.ci?.state && <><dt>CI</dt><dd>{b.ci.url ? <a href={safeHref(b.ci.url)} target="_blank" rel="noreferrer">{b.ci.state}</a> : b.ci.state} · {stamp(b.ci.at)}</dd></>}
        {b.fixPrs?.map((f) => <span key={f.number} className="axp-bs-contents"><dt>Fix PR</dt><dd>{f.url ? <a href={safeHref(f.url)} target="_blank" rel="noreferrer">PR {f.number}</a> : `PR ${f.number}`} · {f.state} · retests {f.retest?.length ?? 0} step{f.retest?.length === 1 ? '' : 's'}</dd></span>)}
        {b.merged?.at && <><dt>Merged</dt><dd>{stamp(b.merged.at)}{b.merged.sha ? ` · ${b.merged.sha.slice(0, 9)}` : ''}</dd></>}
        <dt>Created</dt><dd>{stamp(it.createdAt)}</dd>
        <dt>Sent</dt><dd>{it.sentAt ? `${stamp(it.sentAt)} (${ago(it.sentAt)})` : '—'}</dd>
        <dt>Started</dt><dd>{it.startedAt ? stamp(it.startedAt) : 'not yet'}</dd>
        <dt>Finished</dt><dd>{it.finishedAt ? stamp(it.finishedAt) : '—'}</dd>
      </dl>
      <h3 className="axp-bs-h3">Steps <span className="axp-bs-muted">{it.stepsDone}/{it.steps.length} done</span></h3>
      <BuildSteps it={it} />
      <h3 className="axp-bs-h3">Timeline</h3>
      <ol className="axp-bs-timeline">{[...it.history].reverse().map((h, i) => <li key={i}><b>{h.from || 'new'} → {h.to}</b> · {stamp(h.at)}{h.by ? ` · ${h.by}` : ''}{h.why ? <div className="axp-bs-muted">{h.why}</div> : null}</li>)}</ol>
    </div>
  );
}
