/**
 * The Pipeline screen (view:pipeline): the whole pipeline in one place, read live from the VPS.
 *
 * One snapshot (pipeline-snapshot@1, GET /api/pipeline/status) drawn four ways, switched from the page toolbar
 * (page-toolbar@1, assets/toolbar/pipeline.json):
 *   Map        the stages left to right, every build a chip on its stage, the slot lanes, the gates
 *   Services   the lander, the watchdogs, the orchestrator tick, the check-in, the gate drill and every axf timer
 *   List       every build in one grid
 *   Activity   what happened, live
 *
 * Live or not: while the VPS answers with a fresh snapshot the screen is live. When it cannot be reached, or its
 * snapshot is stale, the last data stays on screen under a clear "VPS not reachable, last data hh:mm" and every live
 * marking (the active highlight, ticking times) is dropped: old data is never shown as now.
 *
 * Reached without the UI: REST GET /api/pipeline/status · /events · /service; MCP pipeline_status / pipeline_events /
 * pipeline_service; CLI `axf pipeline status|events|service`; voice ("how is the pipeline"). Deep links:
 * view:pipeline, view:pipeline/tab:pipeline.view=map|services|list|activity (also spelled view:pipeline/view=<id>),
 * action pipeline.show[:<view>[:<card or build>]]. A build's detail drawer: row:<build>/detail (the control address
 * view:pipeline/grid:pipeline.map/row:<build>/button:detail), or the action pipeline.detail:<build>.
 */
import { useCallback, useEffect, useState } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Chip, Note, PageToolbar, controlRegistry, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { BUILD_ACTIONS, actOnBuild, ageText, clockText, type Snapshot } from './api';
import { PIPELINE_VIEW, PIPELINE_VIEWS, parsePipelineArg, pipelineIntent, type PipelineViewId } from './intent';
import { DetailDrawer, DRAWER_ID, type DetailTarget } from './DetailDrawer';
import { MapView } from './MapView';
import { ServicesView } from './ServicesView';
import { usePipelineStatus, type PipelineData } from './usePipelineStatus';
import './pipeline.css';

export { PIPELINE_VIEW };
const T = 'Pipeline';
export const VIEW_LABEL: Record<PipelineViewId, string> = { map: 'Map', services: 'Services', list: 'List', activity: 'Activity' };
export const VIEW_ABOUT: Record<PipelineViewId, string> = {
  map: 'Every build on its stage, the slot lanes and the gates',
  services: 'The lander, the watchdogs, the check-in, the gate drill and every timer',
  list: 'Every build in one grid',
  activity: 'What happened, live',
};
/** The control address of the screen's view switch (a tab row in console-control's terms) and of one view. */
export const VIEW_ROW = `view:${PIPELINE_VIEW}/tab:pipeline.view`;
export const viewAddress = (v: PipelineViewId) => `${VIEW_ROW}=${v}`;
const isView = (v: unknown): v is PipelineViewId => (PIPELINE_VIEWS as readonly string[]).includes(String(v));

// the view on screen, shared with the actions and control targets registered outside the component
let current: PipelineViewId = 'map';
const listeners = new Set<() => void>();
export const pipelineView = () => current;
export function showPipelineView(v: PipelineViewId): void { if (v !== current) { current = v; for (const fn of listeners) fn(); } }

/**
 * Actions and control targets of the screen, registered once with the plugin so they work before it is ever opened:
 * pipeline.show[:<view>[:<focus>]] (voice, console actions, deep links) and the view switch as console-control targets.
 */
export function registerPipeline(rt: AxfRuntime): void {
  const open = (v?: PipelineViewId, focus = '') => { pipelineIntent.set({ ...(v ? { view: v } : {}), ...(focus ? { focus } : {}) }); if (v) showPipelineView(v); rt.navigate(PIPELINE_VIEW); };
  rt.actions.register('pipeline.show', ([a = '', ...rest]) => {
    // `services:service.lander`, `map`, or the deep link's own spelling `view=services`
    const arg = [decodeURIComponent(a).replace(/^view=/, ''), ...rest.map((x) => decodeURIComponent(x))].filter(Boolean).join(':');
    const want = parsePipelineArg(arg);
    open(want.view, want.focus ?? '');
  }, { label: 'Open the Pipeline screen (map, services, list or activity)', params: true, effect: 'navigate' });
  // pipeline.detail:<build>: the map with that build's detail drawer open (the deep link row:<build>/detail)
  rt.actions.register('pipeline.detail', ([build = '']) => { const b = decodeURIComponent(build).trim(); if (!b) { rt.toast('Say which build, for example pipeline.detail:my-build.', 'warning', T); return; } open('map', `row:${b}/detail`); },
    { label: 'Pipeline: open a build\'s detail (status history, session, PR, log tail)', params: true, effect: 'navigate' });
  // pipeline.act:<action>:<build>: the drawer's actions that do not ask first (hold, release, retry). Stop and archive
  // are pressed (their buttons ask) or sent through the pipeline-act command with confirm.
  rt.actions.register('pipeline.act', ([action = '', ...rest]) => {
    const a = BUILD_ACTIONS.find((x) => x.id === action && !x.confirm); const b = rest.map((x) => decodeURIComponent(x)).join(':').trim();
    if (!a || !b) { rt.toast('Say hold, release or retry and a build, for example pipeline.act:retry:my-build. Stop and archive ask first: press them on the build\'s detail.', 'warning', T); return; }
    void actOnBuild(b, a.id, 'voice / console action').then((r) => rt.toast(r.say || `${b}: ${r.label}`, 'success', T), (e: unknown) => rt.toast(e instanceof Error ? e.message : String(e), 'warning', T));
  }, { label: 'Pipeline: hold, release or retry a build', params: true, effect: 'write' });
  const reg = controlRegistry(rt);
  reg.register({ address: VIEW_ROW, kind: 'tab', label: 'Pipeline views', detail: T, keywords: ['pipeline', 'map', 'services', 'list', 'activity', ...PIPELINE_VIEWS], open: () => open(),
    get: () => current, set: (v: unknown) => { if (isView(v)) open(v); return current; } });
  for (const v of PIPELINE_VIEWS) {
    reg.register({ address: viewAddress(v), kind: 'tab', label: `Pipeline: ${VIEW_LABEL[v]}`, detail: VIEW_ABOUT[v], keywords: ['pipeline', v, VIEW_LABEL[v]], open: () => open(v), invoke: () => { open(v); return v; }, get: () => current === v });
  }
}

/** "VPS not reachable, last data 14:05": shown instead of the live markings while the snapshot is not live. */
export function StaleNote({ data }: { data: PipelineData }) {
  if (data.live || data.loading) return null;
  const at = clockText(data.lastDataAt);
  return (
    <Note tone="warning" icon="alert" className="axp-pipeline__stale">
      <strong>VPS not reachable{at ? `, last data ${at}` : ''}.</strong>{' '}
      {data.snapshot ? 'What you see is that last snapshot, not the pipeline as it is now.' : 'There is no pipeline data to show yet.'}
      {data.problem ? <span className="axp-pipeline__stale-why"> {data.problem}</span> : null}
    </Note>
  );
}

/** The one-line summary under the title: counts, the active build, how fresh the data is. */
function Eyebrow({ s, data }: { s: Snapshot | null; data: PipelineData }) {
  if (!s) return <p className="fx-eyebrow">Pipeline</p>;
  const busy = s.slots ? `${s.slots.used}/${s.slots.cap} slots busy` : '';
  const live = data.live ? `live · updated ${clockText(s.generatedAt)}` : `last data ${clockText(s.generatedAt)}`;
  return <p className="fx-eyebrow">{[`${s.counts.builds ?? 0} builds on the map`, busy, live].filter(Boolean).join(' · ')}</p>;
}

export function PipelinePage() {
  const rt = useRuntime();
  const data = usePipelineStatus();
  const [view, setViewState] = useState<PipelineViewId>(() => pipelineIntent.take()?.view ?? current);
  const [focus, setFocus] = useState('');
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  // what an "open it there" asks for: `row:<build>/detail` (or `<build>/detail`) opens the drawer, anything else is brought into view
  const applyFocus = useCallback((f: string) => {
    const m = /^(?:row:)?(.+)\/detail$/.exec(f);
    if (m) { setDetail({ kind: 'build', id: m[1]! }); setFocus(m[1]!); } else setFocus(f.replace(/^row:/, ''));
  }, []);
  const setView = useCallback((v: PipelineViewId) => { showPipelineView(v); setViewState(v); }, []);
  // the view switch from outside (an action, a control target) and a pending "open it there" intent
  useEffect(() => {
    current = view;
    const onView = () => setViewState(current);
    listeners.add(onView);
    const applyIntent = () => { const w = pipelineIntent.take(); if (!w) return; if (w.view) setView(w.view); if (w.focus) applyFocus(w.focus); };
    applyIntent();
    const off = pipelineIntent.subscribe(applyIntent);
    return () => { listeners.delete(onView); off(); };
  }, [view, setView, applyFocus]);
  // the drawer follows the keyboard: Escape closes it
  useEffect(() => { if (!detail) return; const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDetail(null); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [detail]);
  const s = data.snapshot;
  const servicesBad = (s?.services ?? []).filter((x) => x.state === 'failed' || (x.known && x.state === 'missing')).length;
  usePublishPageState(PIPELINE_VIEW, {
    view, onMap: view === 'map', onServices: view === 'services', onList: view === 'list', onActivity: view === 'activity',
    live: data.live, servicesBad: servicesBad ? String(servicesBad) : '', builds: s?.counts.builds ?? 0, active: s?.active?.id ?? '',
  });
  useToolbarHandlers(PIPELINE_VIEW, {
    'pipeline.view-map': () => { setView('map'); return { view: 'map' }; },
    'pipeline.view-services': () => { setView('services'); return { view: 'services' }; },
    'pipeline.view-list': () => { setView('list'); return { view: 'list' }; },
    'pipeline.view-activity': () => { setView('activity'); return { view: 'activity' }; },
    'pipeline.settings': () => { rt.dispatch('settings.open:build-orchestrator'); return { opened: 'settings' }; },
  });
  return (
    <div className={`fx-stack fx-stack--lg axp-pipeline${data.live ? ' is-live' : ' is-stale'}`} data-axf-target={`view:${PIPELINE_VIEW}`} data-pipeline-view={view} aria-busy={data.loading}>
      <header className="fx-pagehead">
        <div>
          <Eyebrow s={s} data={data} />
          <h1>Pipeline</h1>
          <p className="fx-muted">{VIEW_ABOUT[view]}.</p>
        </div>
      </header>
      <PageToolbar view={PIPELINE_VIEW} label="Pipeline: view switch and settings" className="axp-pipeline__bar" />
      <StaleNote data={data} />
      {s && s.missing.length > 0 && <Note tone="warning">Could not be read on the VPS: {s.missing.join('; ')}.</Note>}
      <div className={`axp-pipeline__main${detail && s ? ' has-drawer' : ''}`}>
        <section className="axp-pipeline__body" aria-label={`Pipeline: ${VIEW_LABEL[view]}`} data-focus={focus || undefined} aria-controls={detail ? DRAWER_ID : undefined}>
          {!s ? (data.loading ? <p className="fx-muted">Reading the pipeline…</p> : null) : <ViewBody view={view} s={s} data={data} focus={focus} onOpen={setDetail} />}
        </section>
        {detail && s && <DetailDrawer target={detail} s={s} live={data.live} onClose={() => setDetail(null)} onOpen={setDetail} onActed={data.reload} />}
      </div>
    </div>
  );
}

/** The body of the picked view. Each view is its own file; one not built yet says what it will show. */
function ViewBody({ view, s, data, focus, onOpen }: { view: PipelineViewId; s: Snapshot; data: PipelineData; focus: string; onOpen: (t: DetailTarget) => void }) {
  if (view === 'map') return <MapView s={s} live={data.live} focus={focus} onOpen={onOpen} />;
  if (view === 'services') return <ServicesView s={s} live={data.live} focus={focus} onActed={data.reload} />;
  return (
    <div className="axp-pipeline__summary">
      <p className="fx-muted">{VIEW_LABEL[view]}: {VIEW_ABOUT[view].toLowerCase()}.</p>
      <ul className="axp-pipeline__counts" aria-label="Builds per stage">
        {s.stages.map((st) => <li key={st.id}><Chip tone={st.count ? 'accent' : undefined}>{st.label} {st.count}</Chip></li>)}
      </ul>
      {s.active && <p>Active: <strong>{s.active.title}</strong> · {s.active.label}{data.live ? ` for ${ageText(s.active.ageSec)}` : ''}</p>}
    </div>
  );
}
