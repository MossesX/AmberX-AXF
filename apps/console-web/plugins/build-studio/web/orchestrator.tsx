/**
 * The Orchestrator tab: every build (a plan from pending on) in one framework DataGrid driven by status, filtered from
 * the toolbar (no tabs). Each row: the build, its status badge, model, steps, a live timer, its PR and its dates (Eastern).
 * Expand a row for its steps; click it for the detail drawer (timeline, steps with results, pipeline, PR, CI, fix PRs).
 *
 * The pipeline is the adapter that provides build-pipeline@1 (Pipeline v1, PIPELINE.md); the banner on top always says
 * which adapter answers, its state (ready, working, stuck, paused, off) and what its driver did last.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Button, IconButton, ModelBadge, Note, PageToolbar, SelectField, safeHref, useControlTargets, useRuntime, type ControlTargetDef } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { STATUS, STUDIO_MOVES, byId, getStore, patchStore, queueMove, queueTo, recall, send, setBuildsAtOnce, setLoopCheck, setQueueLimit, setStepCap, setStepSlots, toast, useStudio, type Item, type Status } from './api';
import type { LoopCheck, LoopLimit, PipelineControl, QueueLimit as QLimit, StepCap, StepSlots as Slots } from './pipeline';
import { GRIDS, openMenuFor } from './ctxmenu';
import { Cell, DateCell, StatusBadge, W, ago, sortBy, span, stamp, ts, useGridPrefs, useTick } from './parts';
import { animProvider, buildKey, ensureAnimations, paintGridRows } from './anim';
import { SlotBadge, useAnimations, useSlotsLive } from './slots';
import { StepGrid } from './steps';
import { ORDER_WORDS, defaultOrder, dropPlace, shortStamp, statusRank, timesLine } from './orchorder';

export const ORCH_GRID = 'build-studio.orchestrator';
const STAGE: Record<string, (it: Item) => boolean> = {
  pending: (it) => it.status === 'pending', queued: (it) => it.status === 'queued', pipeline: (it) => it.stage === 'pipeline', done: (it) => it.stage === 'done',
};
const cap = (m: string) => (m ? m[0]!.toUpperCase() + m.slice(1) : '');

/** How long a build has been at it: queued → waiting since sent; in the pipeline → since it started; done → how long it took. */
function timer(it: Item, now: number): { head: string; a: string } {
  if (it.stage === 'done' && it.startedAt) return { head: span(ts(it.finishedAt) - ts(it.startedAt)), a: `took · ${it.label.toLowerCase()}` };
  if (it.stage === 'pipeline' && it.startedAt) return { head: span(now - ts(it.startedAt)), a: 'running' };
  if (it.status === 'queued') return { head: span(now - ts(it.sentAt || it.statusAt)), a: 'waiting in the queue' };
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
  const pipe = s.state?.pipeline;
  const brake = s.state?.control;
  const prefs = useGridPrefs('orchestrator', { hidden: ['created', 'updated'] });
  const builds = useMemo(() => items.filter((it) => it.status !== 'planned' && s.filters.orchestrator.some((f) => STAGE[f]?.(it))), [items, s.filters.orchestrator]);
  const qpos = (id: string) => queue.indexOf(id);
  const cols = useMemo<GridColumn<Item>[]>(() => [
    { id: 'title', label: 'Build', width: W(76, 62), fixed: true, sortable: true, sortValue: (r) => r.title.toLowerCase(),
      render: (r) => <Cell head={r.title} a={qpos(r.id) >= 0 ? `#${qpos(r.id) + 1} in the queue${r.emergency ? ' · emergency' : ''}` : r.id}
        b={r.build?.pipeline?.note || (r.status === 'queued' ? 'Waiting for pipeline' : STATUS[r.status]?.help)} /> },
    { id: 'status', label: 'Status', width: W(30), sortable: true, sortValue: (r) => statusRank(r.status),
      render: (r) => <Cell head={<StatusBadge status={r.status} emergency={r.emergency} />} a={`since ${stamp(r.statusAt)}`} b={r.build?.pipeline?.adapter ? `adapter: ${r.build.pipeline.adapter}` : ' '} /> },
    { id: 'when', label: 'Date and time', width: W(30), sortable: true, sortValue: (r) => ts(r.statusAt),
      render: (r) => <Cell head={shortStamp(r.statusAt)} a={`${STATUS[r.status]?.label ?? r.status} since then`} b={ago(r.statusAt) || ' '} title={`Entered ${STATUS[r.status]?.label ?? r.status} ${stamp(r.statusAt)}`} /> },
    { id: 'model', label: 'Model', width: W(20), sortable: true, sortValue: (r) => r.model,
      // the build's pick by hand (else the splitter picks per step), then how many steps run on each model as they stand
      render: (r) => <Cell head={r.model ? <ModelBadge model={r.model} compact /> : 'Splitter picks'} a={Object.entries(r.models?.runs ?? {}).map(([m, n]) => `${n} ${cap(m)}`).join(' · ') || 'no steps'}
        b={(() => { const n = r.steps.filter((x) => x.model).length; return n ? `${n} step${n === 1 ? '' : 's'} picked by hand` : r.priority || ' '; })()} /> },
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
  // by status by default (building, testing, merging, queued, pending, then the rest; queue order inside a status),
  // live as builds move; a column header sorts by that column until "Default order" puts it back
  const ordered = useMemo(() => prefs.sort ? sortBy(builds, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue)
    : defaultOrder(builds, queue), [builds, queue, prefs.sort, cols]);
  const cur = s.build ? byId(s.build) : null;
  const rt = useRuntime();
  const gridRef = useRef<HTMLDivElement>(null);
  useAnimations();
  useEffect(() => ensureAnimations(rt), [rt]);
  // where statuses play, for the animations provider's "Show where it plays" (nothing when no provider answers)
  useEffect(() => animProvider()?.registerJump({ id: 'build-studio.orchestrator', label: 'Build Studio · Orchestrator', jump: () => rt.dispatch('build-studio.tab:orchestrator') }), [rt, !!animProvider()]); // eslint-disable-line react-hooks/exhaustive-deps
  // every row animates as its build's status
  useLayoutEffect(() => paintGridRows(gridRef.current, ORCH_GRID, (id) => { const it = byId(id); return it ? buildKey(it.status) : null; }));

  return (
    <div className={`axp-bs-split ${cur ? 'has-side' : ''}`}>
      <section className="axp-bs-main" data-bs-ctx="bg|orchestrator" aria-label="Orchestrator">
        <PageToolbar view="build-studio" slot="orchestrator" label="Orchestrator actions" className="axp-bs-toolbar" />
        {pipe && <Note tone={PIPE_TONE[pipe.state] ?? 'info'}>Pipeline: {pipe.label || pipe.id} · {pipe.state}. {pipe.note}</Note>}
        {brake && (
          <Note tone={brake.paused ? 'warning' : 'info'}>
            {brake.paused ? `Brake on: paused${brake.by ? ` by ${brake.by}` : ''}${brake.at ? ` ${stamp(brake.at)}` : ''}${brake.why ? ` (${brake.why})` : ''}. Nothing new starts; builds already started keep going.`
              : `Brake off: ${brake.active} of ${brake.cap} build${brake.cap === 1 ? '' : 's'} at a time in the pipeline, ${brake.room} free.`} Up to {brake.fixCap} fix PRs per build. Pause or resume from the toolbar.
          </Note>
        )}
        {brake && <BuildsAtOnce brake={brake} />}
        {brake?.queueLimit && <QueueLimitPicker ql={brake.queueLimit} />}
        {brake?.stepSlots && <StepSlots slots={brake.stepSlots} />}
        {brake?.stepCap && <StepTimeCap cap={brake.stepCap} loop={brake.loopCheck} />}
        <div className="axp-bs-gridwrap" ref={gridRef}>
          <DataGrid<Item> id={ORCH_GRID} label="Orchestrator: builds" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
            groups={[{ id: 'builds', title: `${builds.length} build${builds.length === 1 ? '' : 's'}${prefs.sort ? '' : ` · by status (${ORDER_WORDS})`} · ${queue.length} queued`, rows: ordered, groups: [], fixed: true }]}
            hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
            rowTone={(r) => r.tone} selected={s.build} rowCtx={(r) => ({ target: 'bs-build', payload: r.id })}
            onRowClick={(r) => patchStore({ build: s.build === r.id ? null : r.id })}
            onMove={prefs.sort ? undefined : (from, to, pos) => {
              // drag a queued build up or down the queue: the others shift and the pipeline takes the new order
              if (from.kind !== 'row' || to.kind !== 'row') return;
              const q = queue.includes(from.id) ? queue : s.state?.testQueue ?? [];
              if (!q.includes(from.id)) { toast('Only a queued build moves in the queue.', 'warning'); return; }
              const place = dropPlace(q, items, from.id, to.id, pos);
              if (place) void queueTo(from.id, { place });
              else if (!q.includes(to.id)) toast('Drop it on another queued build to change its place.', 'info');
            }}
            expanded={s.expanded} onToggleExpand={(id) => patchStore({ expanded: s.expanded.includes(id) ? s.expanded.filter((x) => x !== id) : [...s.expanded, id] })} renderDetail={(r) => <><BuildTimes it={r} /><BuildSteps it={r} /></>}
            empty={<div className="fx-empty">No builds with the statuses picked on the toolbar. Send a plan to pending or queued from the Plans tab.</div>} />
        </div>
      </section>
      {cur && <aside className="axp-bs-side" aria-label="Build details"><BuildDrawer it={cur} pos={qpos(cur.id)} /></aside>}
    </div>
  );
}

/** Builds at once, beside the brake: running of limit, the picker (contract.json's range) and the last change. The same
 *  setting is the console-control target `view:build-studio/setting:build-studio.builds-at-once`, the action
 *  `build-studio.builds-at-once:<n>`, the server's POST pipeline/cap and voice "set builds at once to 2". */
function BuildsAtOnce({ brake }: { brake: PipelineControl }) {
  const range = Array.from({ length: brake.capMax - brake.capMin + 1 }, (_, i) => String(brake.capMin + i));
  const target: ControlTargetDef = {
    address: 'setting:build-studio.builds-at-once', kind: 'setting', label: 'Builds at once', detail: 'Build Studio · Orchestrator · the brake',
    icon: 'layers', keywords: ['build studio', 'builds at once', 'pipeline cap', 'build limit', 'pipeline limit', 'how many builds'], can: ['state', 'set', 'focus', 'open'],
    element: () => (typeof document === 'undefined' ? null : document.querySelector('.axp-bs-cap select')),
    get: () => String(getStore().state?.control?.cap ?? brake.cap),
    set: (value) => { const v = String(value ?? '').trim(); if (!range.includes(v)) return `Builds at once takes ${range.join(', ')}`; void setBuildsAtOnce(v); return undefined; },
    state: () => ({ type: 'choice', options: range }),
  };
  useControlTargets([target], 'builds-at-once');
  const last = brake.capLog[brake.capLog.length - 1];
  return (
    <div className="axp-bs-new axp-bs-cap" data-bs-ctx="bg|orchestrator">
      <SelectField label={`Builds at once (${brake.active} running of ${brake.cap})`} value={String(brake.cap)}
        options={range.map((n) => ({ value: n, label: `${n}${Number(n) === brake.capDefault ? ' (default)' : ''}` }))}
        hint={`${brake.active > brake.cap ? 'Over the limit: nothing new starts until enough finish; running builds are never stopped. ' : ''}${last ? `Changed from ${last.from} to ${last.to}${last.by ? ` by ${last.by}` : ''} ${stamp(last.at)}.` : `The default, ${brake.capDefault}. Takes effect on the pipeline's next pass.`}`}
        onChange={(v) => void setBuildsAtOnce(v)} />
    </div>
  );
}

/** Queue limit, beside builds at once: how many builds may sit in the queue at once, queued now of the limit, the picker
 *  (contract.json's choices) and the last change. A send past it opens the small Queue full pop-up (queuefull.tsx). The
 *  same setting is the console-control target `view:build-studio/setting:build-studio.queue-limit`, the action
 *  `build-studio.queue-limit:<n>`, the server's POST pipeline/queue-limit and voice "set the queue limit to 3". */
function QueueLimitPicker({ ql }: { ql: QLimit }) {
  const range = choicesOf(ql.choices, ql.limit);
  const target: ControlTargetDef = {
    address: 'setting:build-studio.queue-limit', kind: 'setting', label: 'Queue limit', detail: 'Build Studio · Orchestrator · the queue',
    icon: 'list', keywords: ['build studio', 'queue limit', 'queue size', 'queue full', 'how many queued', 'max queue'], can: ['state', 'set', 'focus', 'open'],
    element: () => (typeof document === 'undefined' ? null : document.querySelector('.axp-bs-qlimit select')),
    get: () => String(getStore().state?.control?.queueLimit?.limit ?? ql.limit),
    set: (value) => { const v = Number(String(value ?? '').trim()); if (!Number.isInteger(v) || v < ql.min || v > ql.max) return `Queue limit takes ${ql.min} to ${ql.max}`; void setQueueLimit(v); return undefined; },
    state: () => ({ type: 'choice', options: range }),
  };
  useControlTargets([target], 'queue-limit');
  const last = ql.log[ql.log.length - 1];
  return (
    <div className="axp-bs-new axp-bs-qlimit" data-bs-ctx="bg|orchestrator">
      <SelectField label={`Queue limit (${ql.count} queued of ${ql.limit})`} value={String(ql.limit)}
        options={range.map((n) => ({ value: n, label: `${n}${Number(n) === ql.default ? ' (default)' : ''}` }))}
        hint={`${ql.full ? 'Full: a new send to queued asks to raise it first. ' : ''}${last ? `Changed from ${last.from} to ${last.to}${last.by ? ` by ${last.by}` : ''} ${stamp(last.at)}.` : `The default, ${ql.default}.`} Lowering it never unqueues a build.`}
        onChange={(v) => void setQueueLimit(v)} />
    </div>
  );
}

/** Step slots, under builds at once: slots used of the total, the picker (contract.json's range) and what is in each
 *  slot (the build, its lane and the step running there; tap one for the build's details). The same setting is the
 *  console-control target `view:build-studio/setting:build-studio.step-slots`, the action `build-studio.step-slots:<n>`,
 *  the server's POST pipeline/step-slots and voice "set step slots to 6". */
function StepSlots({ slots }: { slots: Slots }) {
  const range = Array.from({ length: slots.max - slots.min + 1 }, (_, i) => String(slots.min + i));
  const target: ControlTargetDef = {
    address: 'setting:build-studio.step-slots', kind: 'setting', label: 'Step slots', detail: 'Build Studio · Orchestrator · the brake',
    icon: 'layers', keywords: ['build studio', 'step slots', 'steps at once', 'step runs at once', 'parallel steps', 'how many steps'], can: ['state', 'set', 'focus', 'open'],
    element: () => (typeof document === 'undefined' ? null : document.querySelector('.axp-bs-slots select')),
    get: () => String(getStore().state?.control?.stepSlots?.total ?? slots.total),
    set: (value) => { const v = String(value ?? '').trim(); if (!range.includes(v)) return `Step slots takes ${range.join(', ')}`; void setStepSlots(v); return undefined; },
    state: () => ({ type: 'choice', options: range }),
  };
  useControlTargets([target], 'step-slots');
  useSlotsLive();
  const rt = useRuntime();
  const last = slots.log[slots.log.length - 1];
  return (
    <div className="axp-bs-slots" data-bs-ctx="bg|orchestrator">
      <div className="axp-bs-new">
        <SelectField label={`Step slots (${slots.used} used of ${slots.total})`} value={String(slots.total)}
          options={range.map((n) => ({ value: n, label: `${n}${Number(n) === slots.default ? ' (default)' : ''}` }))}
          hint={`Step runs at once across every build. ${slots.over ? 'Over the limit: no step starts until enough finish; running steps are never stopped. ' : ''}${last ? `Changed from ${last.from} to ${last.to}${last.by ? ` by ${last.by}` : ''} ${stamp(last.at)}.` : `The default, ${slots.default}.`}`}
          onChange={(v) => void setStepSlots(v)} />
      </div>
      <ul className="axp-bs-slotbadges" role="list" aria-label={`Step slots: ${slots.used} used of ${slots.total}`} data-bs-ctx="bg|orchestrator">
        {slots.slots.map((sl) => <SlotBadge key={sl.slot} sl={sl} onOpen={(n) => rt.dispatch(`build-studio.slots:${n}`)} />)}
      </ul>
    </div>
  );
}

/** A picker's choices: contract.json's list, plus the value set now when it isn't one of them. */
const choicesOf = (list: number[], now: number) => [...new Set([...list, now])].sort((a, b) => a - b).map(String);

/**
 * Step time cap, next to step slots (Brett, Dec 18 2026: "I don't want to kill it unless it's like stuck in some kind of
 * nasty loop."): minutes a step runs before Brett gets a Kill it / Keep going pop-up on his phone, and the steps over it
 * now; then the loop check's three limits (the only time a step is stopped on its own). Each is a console-control
 * setting (`setting:build-studio.step-time-cap`, `setting:build-studio.loop-<limit>`), the actions
 * `build-studio.step-cap:<n>` / `build-studio.loop-check:<limit>:<n>`, POST pipeline/step-cap | pipeline/loop-check and
 * voice ("set the step time cap to 45", "set loop repeats to 6"); every change is logged on the brake.
 */
function StepTimeCap({ cap, loop }: { cap: StepCap; loop?: LoopCheck }) {
  const rt = useRuntime();
  const range = choicesOf(cap.choices, cap.minutes);
  const LIMITS: LoopLimit[] = ['repeats', 'errors', 'stallMinutes'];
  const addr = (k: LoopLimit) => `setting:build-studio.loop-${k === 'stallMinutes' ? 'stall' : k}`;
  const targets: ControlTargetDef[] = [{
    address: 'setting:build-studio.step-time-cap', kind: 'setting', label: 'Step time cap', detail: 'Build Studio · Orchestrator · the brake',
    icon: 'clock', keywords: ['build studio', 'step time cap', 'step time limit', 'step timeout', 'over time', 'kill it', 'keep going', 'minutes'], can: ['state', 'set', 'focus', 'open'],
    element: () => (typeof document === 'undefined' ? null : document.querySelector('.axp-bs-timecap__cap select')),
    get: () => String(getStore().state?.control?.stepCap?.minutes ?? cap.minutes),
    set: (value) => { const v = Number(String(value ?? '').trim()); if (!Number.isInteger(v) || v < cap.min || v > cap.max) return `Step time cap takes ${cap.min} to ${cap.max} minutes`; void setStepCap(v); return undefined; },
    state: () => ({ type: 'choice', options: range }),
  }, ...(loop ? LIMITS.map((k): ControlTargetDef => {
    const d = loop.limits[k];
    const opts = choicesOf(d.choices, loop[k]);
    return {
      address: addr(k), kind: 'setting', label: `Loop check: ${d.label}`, detail: 'Build Studio · Orchestrator · the loop check',
      icon: 'refresh', keywords: ['build studio', 'loop check', 'stuck in a loop', 'stuck step', k === 'stallMinutes' ? 'no progress' : k], can: ['state', 'set', 'focus', 'open'],
      element: () => (typeof document === 'undefined' ? null : document.querySelector(`.axp-bs-timecap__${k} select`)),
      get: () => String(getStore().state?.control?.loopCheck?.[k] ?? loop[k]),
      set: (value) => { const v = Number(String(value ?? '').trim()); if (!Number.isInteger(v) || v < d.min || v > d.max) return `${d.label} takes ${d.min} to ${d.max}`; void setLoopCheck(k, v); return undefined; },
      state: () => ({ type: 'choice', options: opts }),
    };
  }) : [])];
  useControlTargets(targets, 'step-time-cap');
  const last = cap.log[cap.log.length - 1];
  const lastLoop = loop?.log[loop.log.length - 1];
  return (
    <div className="axp-bs-timecap" data-bs-ctx="bg|orchestrator">
      <div className="axp-bs-new axp-bs-timecap__cap">
        <SelectField label={`Step time cap (${cap.over.length} over it now)`} value={String(cap.minutes)}
          options={range.map((n) => ({ value: n, label: `${n} min${Number(n) === cap.default ? ' (default)' : ''}` }))}
          hint={`A step past it gets a Kill it / Keep going pop-up on your phone; it is never stopped just for being over time. ${last ? `Changed from ${last.from} to ${last.to}${last.by ? ` by ${last.by}` : ''} ${stamp(last.at)}.` : `The default, ${cap.default} min.`}`}
          onChange={(v) => void setStepCap(v)} />
      </div>
      {loop && (
        <div className="axp-bs-new" aria-label="Loop check">
          {LIMITS.map((k) => {
            const d = loop.limits[k];
            return (
              <span key={k} className={`axp-bs-timecap__${k}`}>
                <SelectField label={`Loop check: ${d.label}`} value={String(loop[k])}
                  options={choicesOf(d.choices, loop[k]).map((n) => ({ value: n, label: `${n}${Number(n) === d.default ? ' (default)' : ''}` }))}
                  onChange={(v) => void setLoopCheck(k, v)} />
              </span>
            );
          })}
        </div>
      )}
      <div className="axp-bs-actions">
        <Button icon="sliders" onClick={() => rt.dispatch('build-studio.quick-settings')}>Customize the right-click Settings menu…</Button>
      </div>
      {loop && <p className="axp-bs-muted">Only a loop stops a step on its own: the same thing {loop.repeats} times in a row, the same error {loop.errors} times, or no new file changes or commits for {loop.stallMinutes} min. {lastLoop ? `Last change: ${loop.limits[lastLoop.limit]?.label ?? lastLoop.limit} ${lastLoop.from} → ${lastLoop.to}${lastLoop.by ? ` by ${lastLoop.by}` : ''} ${stamp(lastLoop.at)}.` : ''}</p>}
      {cap.over.length > 0 && (
        <ul className="axp-bs-timecap__over" aria-label="Steps over the time cap">
          {cap.over.map((o) => (
            <li key={`${o.id}|${o.step}`} className="axp-bs-bit" data-tone={o.kill ? 'danger' : 'warning'} data-bs-ctx={`bstep|${o.id}|${o.step}`}>
              {o.title} · step {o.n} {o.stepTitle}: over time, {o.minutes} min of {o.cap}{o.kill ? ' · being stopped' : o.answer === 'keep' ? ' · keep going' : o.asks ? ' · asked on the phone' : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** An expanded row's times, Eastern: when the build was queued, started and finished. */
function BuildTimes({ it }: { it: Item }) {
  return <p className="axp-bs-times">{timesLine(it).map((x) => <span key={x.id} className="axp-bs-times__item"><b>{x.label}</b> {x.text}</span>)}</p>;
}

/** A build's steps: expandable two-line rows (steps.tsx), under its row and in the drawer. */
export function BuildSteps({ it, where = 'orchestrator' }: { it: Item; where?: 'orchestrator' | 'drawer' }) {
  if (!it.steps.length) return <p className="axp-bs-muted">No steps.</p>;
  return <StepGrid it={it} where={where} />;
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
      <BuildSteps it={it} where="drawer" />
      <h3 className="axp-bs-h3">Timeline</h3>
      <ol className="axp-bs-timeline">{[...it.history].reverse().map((h, i) => <li key={i}><b>{h.from || 'new'} → {h.to}</b> · {stamp(h.at)}{h.by ? ` · ${h.by}` : ''}{h.why ? <div className="axp-bs-muted">{h.why}</div> : null}</li>)}</ol>
    </div>
  );
}
