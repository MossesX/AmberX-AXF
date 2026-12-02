/**
 * The Pipeline screen's Activity view: what happened, as it happens.
 *
 * A live feed of the pipeline's events (pipeline-events@1: status changes and steps from the builds journal, the
 * lander's log, the watchdog's log), newest first. It starts with the newest events and then asks only for what
 * happened since (the feed's cursor), every few seconds while the view is open and visible.
 *   Build / Service   narrow the feed (the server filters: the same ?build= and ?service= the API takes)
 *   Pause             the feed stops asking; what is on screen stays. Resume picks up from where it stopped, so nothing
 *                     that happened meanwhile is lost
 * A click on an event's build opens that build's detail drawer.
 *
 * The same feed without the screen: GET /api/pipeline/events, the MCP tool pipeline_events, `axf pipeline events
 * [--build id] [--service s] [--since cursor]` and voice ("what happened in the pipeline").
 * Deep links: pipeline.show:activity, pipeline.show:activity:build=<id>, pipeline.show:activity:service=<id>;
 * the pause button is view:pipeline/button:activity-pause, the filters setting:pipeline.activity.build | .service.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, Note, SelectField, useControlTargets } from '@console/axf/react';
import { clockText, loadEvents, type PipelineEvent, type Snapshot } from './api';
import { PIPELINE_VIEW } from './intent';
import { POLL_MS } from './usePipelineStatus';

const KEEP = 400;
const FIRST = 100;
const TONE: Record<string, 'danger' | 'warning' | 'success' | 'accent' | undefined> = { failed: 'danger', stuck: 'warning', kill: 'warning', held: 'warning', landed: 'success', fix: 'accent' };
const SOURCE: Record<PipelineEvent['source'], string> = { builds: 'Builds', lander: 'Lander', watchdog: 'Watchdog' };
const base = `view:${PIPELINE_VIEW}/tab:pipeline.view=activity`;
/** `build=<id>` / `service=<id>` from an "open it there" (pipeline.show:activity:build=my-build). */
export function activityFilterOf(focus: string): { build?: string; service?: string } {
  const m = /^(build|service)=(.+)$/.exec(focus);
  return m ? { [m[1] as 'build' | 'service']: m[2]! } : {};
}

export function ActivityView({ s, focus, onOpen }: { s: Snapshot; focus: string; onOpen: (t: { kind: 'build'; id: string }) => void }) {
  const [events, setEvents] = useState<PipelineEvent[]>([]);
  const [build, setBuild] = useState('');
  const [service, setService] = useState('');
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [waiting, setWaiting] = useState(0);
  const cursor = useRef('');
  const busy = useRef(false);
  // an "open it there" sets the filter
  useEffect(() => { const f = activityFilterOf(focus); if (f.build !== undefined) setBuild(f.build); if (f.service !== undefined) setService(f.service); }, [focus]);
  // a new filter starts the feed over
  useEffect(() => { cursor.current = ''; setEvents([]); setLoading(true); setWaiting(0); }, [build, service]);
  const read = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const first = !cursor.current;
      const r = await loadEvents(cursor.current, { build: build || undefined, service: service || undefined, limit: first ? FIRST : 200 });
      cursor.current = r.cursor || cursor.current;
      if (r.events.length || first) setEvents((old) => { const seen = new Set(old.map((e) => e.id)); return [...r.events.filter((e) => !seen.has(e.id)).reverse(), ...(first ? [] : old)].slice(0, KEEP); });
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { busy.current = false; setLoading(false); }
  }, [build, service]);
  useEffect(() => {
    if (paused) return;
    void read();
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') void read(); }, POLL_MS);
    return () => window.clearInterval(id);
  }, [read, paused]);
  // while paused: count what is waiting, without drawing it (the cursor is not moved, so Resume gets them all)
  useEffect(() => {
    if (!paused) { setWaiting(0); return; }
    const count = () => { if (document.visibilityState === 'visible' && cursor.current) void loadEvents(cursor.current, { build: build || undefined, service: service || undefined, limit: 200 }).then((r) => setWaiting(r.events.length), () => {}); };
    const id = window.setInterval(count, POLL_MS * 2);
    return () => window.clearInterval(id);
  }, [paused, build, service]);

  // the choices: every build on the map plus any the feed names, every service plus any the feed names
  const builds = useMemo(() => [...new Set([...s.stages.flatMap((st) => st.builds.map((b) => b.id)), ...events.map((e) => e.build).filter(Boolean), ...(build ? [build] : [])])].sort(), [s, events, build]);
  const services = useMemo(() => {
    const label = new Map((s.services ?? []).map((x) => [x.id, x.label]));
    for (const id of ['orchestrator', 'model-triage', 'lander']) if (!label.has(id)) label.set(id, id);
    for (const e of events) if (e.service && !label.has(e.service)) label.set(e.service, e.service);
    if (service && !label.has(service)) label.set(service, service);
    return [...label].map(([value, l]) => ({ value, label: l })).sort((a, b) => a.label.localeCompare(b.label));
  }, [s, events, service]);
  const titleOf = useMemo(() => { const m = new Map(s.stages.flatMap((st) => st.builds.map((b) => [b.id, b.title] as const))); return (id: string) => m.get(id) ?? id; }, [s]);
  useControlTargets([
    { address: `${base}/setting:pipeline.activity.build`, kind: 'setting' as const, label: 'Activity: only this build', detail: 'Pipeline › Activity', keywords: ['pipeline', 'activity', 'filter', 'build'], get: () => build, set: (v: unknown) => { setBuild(String(v ?? '')); return String(v ?? ''); } }, // axf-not-plugin:activity
    { address: `${base}/setting:pipeline.activity.service`, kind: 'setting' as const, label: 'Activity: only this service', detail: 'Pipeline › Activity', keywords: ['pipeline', 'activity', 'filter', 'service'], get: () => service, set: (v: unknown) => { setService(String(v ?? '')); return String(v ?? ''); } }, // axf-not-plugin:activity
    { address: `${base}/panel:activity`, kind: 'panel' as const, label: 'Pipeline activity feed', detail: `${events.length} event${events.length === 1 ? '' : 's'}`, keywords: ['pipeline', 'activity', 'events', 'feed', 'log'], // axf-not-plugin:activity
      element: () => document.getElementById('axp-pipeline-activity'), get: () => events.length, state: () => ({ events: events.length, paused, build, service, newest: events[0]?.at ?? '' }) },
  ], `${build}|${service}|${paused}|${events.length}`);

  return (
    <div className="axp-pipeline-activity" id="axp-pipeline-activity">
      <div className="axp-pipeline-activity__bar" role="group" aria-label="Activity: filters and pause">
        <SelectField className="axp-pipeline-activity__pick" label="Build" value={build} empty="Every build" options={builds.map((id) => ({ value: id, label: titleOf(id) }))} onChange={setBuild} />
        <SelectField className="axp-pipeline-activity__pick" label="Service" value={service} empty="Every service" options={services} onChange={setService} />
        <div className="axp-pipeline-activity__buttons">
          {(build || service) && <Button id="activity-clear" size="sm" tone="quiet" icon="x" onClick={() => { setBuild(''); setService(''); }}>Clear filters</Button>}
          <Button id="activity-pause" size="sm" icon={paused ? 'play' : 'pause'} tone={paused ? 'primary' : 'neutral'} aria-pressed={paused} onClick={() => setPaused((p) => !p)}>{paused ? `Resume${waiting ? ` (${waiting}${waiting >= 200 ? '+' : ''} new)` : ''}` : 'Pause'}</Button>
        </div>
      </div>
      {error && <Note tone="warning">The feed could not be read: {error} What is below is the last answer.</Note>}
      <p className="fx-small fx-muted" aria-live="polite">{paused ? 'Paused. Nothing new is drawn until you resume.' : loading ? 'Reading the feed…' : `Live · ${events.length} event${events.length === 1 ? '' : 's'}${build || service ? ' with these filters' : ''}, newest first`}</p>
      {events.length > 0 ? (
        <ol className="axp-pipeline-activity__feed" aria-label="Pipeline events, newest first">
          {events.map((e) => (
            <li key={e.id} className="axp-pipeline-event" data-source={e.source}>
              <time className="axp-pipeline-event__at" dateTime={e.at} title={e.at}>{clockText(e.at)}</time>
              <span className="axp-pipeline-event__who"><Chip tone={TONE[e.kind]}>{e.kind || SOURCE[e.source]}</Chip></span>
              <span className="axp-pipeline-event__text">
                {e.build ? <Button className="axp-pipeline-event__build" size="sm" tone="quiet" title={`Open ${e.build}`} onClick={() => onOpen({ kind: 'build', id: e.build })}>{titleOf(e.build)}</Button> : null}
                <span>{e.text}</span>
              </span>
              <span className="axp-pipeline-event__from">{e.service || SOURCE[e.source]}{e.by && e.by !== e.service ? ` · ${e.by}` : ''}</span>
            </li>
          ))}
        </ol>
      ) : !loading && <div className="fx-empty">{build || service ? 'Nothing has happened that matches these filters.' : 'Nothing has happened yet.'}</div>}
    </div>
  );
}
