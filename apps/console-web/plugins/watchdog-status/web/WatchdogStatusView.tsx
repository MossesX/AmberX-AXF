/**
 * Builds → Watchdog status (`view:watchdog-status`): every watcher of the pipeline on one screen, so a watchdog that
 * stops is seen (watchdog-status@1, `GET /api/plugins/watchdog-status/status`).
 *
 * Top to bottom: the page toolbar (Refresh), a note naming what needs attention, then
 *   - one row per watcher: when it last passed (time ago), how that pass went, its issues and actions, its last log
 *     line and Run now (confirm; `POST run/<watcher>`). Failed or stale watchers sort first;
 *   - the standing sessions (the one list) and whether each is running;
 *   - the builds that stand still, each with a link to its build row (`row:<build>`).
 *
 * Layouts (setting `watchdog-status.layout`, UI Review choice set `watchdog-status-layout`; the container assets in
 * assets/container carry the same ids): `table` is one grid row a watcher; `cards` is one card a watcher; `attention`
 * puts everything that needs a look (failed or stale watchers, stuck builds) in one panel on top and the rest under it.
 *
 * A status route that does not answer (the server part is off or not installed yet) is an empty state, not an error
 * page: the screen says so and keeps asking.
 *
 * console-control@1: `view:watchdog-status`, the page toolbar `view:watchdog-status` (Refresh), `panel:watchdog-status`
 * (state: the counts), `grid:watchdog-status.watchers/row:<watcher>` (table) or `row:watcher.<watcher>` (cards,
 * attention), `row:watcher.<watcher>/button:run`, `row:standing.<session>`, `row:stuck.<build>` and
 * `row:stuck.<build>/button:open`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, Container, Icon, Note, PageToolbar, SkinScope, useControlTargets, useIsPhone, usePublishPageState, useRuntime, useToolbarHandlers, type ControlTargetDef } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { pluginApi } from '@console/plugins';
import './watchdog-status.css';

export const PLUGIN_ID = 'ai.amberx.axf.console.watchdog-status';
export const FOLDER = 'watchdog-status';
export const VIEW_ID = 'watchdog-status';
export const LAYOUT_KEY = 'watchdog-status.layout';
/** The page's layouts (UI Review choice set `watchdog-status-layout`). */
export const LAYOUTS = ['table', 'cards', 'attention'] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_DEFAULT: Layout = 'table';
const POLL_MS = 15_000;

export interface Watcher {
  id: string; label: string; every: string; lastPassAt: string; lastResult: 'ok' | 'failed' | 'never'; lastLine: string;
  /** numbers where the watcher's trace says them, null where it does not */
  issues: number | null; actions: number | null; stale: boolean; staleAfterMin: number;
  /** `off` and `retired` are on purpose (never stale); `missing` must be there and is not */
  state?: 'on' | 'off' | 'retired' | 'missing' | 'unknown'; source?: string;
}
export interface StandingSession { id: string; pattern: string; running: boolean }
export interface StuckBuild { build: string; status: string; minutes: number; why?: string }
export interface WatchdogStatus { at: string; watchers: Watcher[]; standingSessions: StandingSession[]; stuck: StuckBuild[]; error?: string }
interface RunAnswer { ok?: boolean; say?: string; requested?: boolean }

const api = pluginApi(FOLDER, 'Watchdog status', { unavailable: 'The Watchdog status plugin is switched off or its server part is not running.' });

type ChipTone = 'accent' | 'success' | 'warning' | 'danger' | undefined;

/** "45 s", "12 min", "10 h 33 min", "5 d 3 h": a length of time in minutes-and-up words. */
export function span(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}
/** When a watcher last passed, as time ago. */
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  return iso && Number.isFinite(t) ? `${span(now - t)} ago` : 'never';
}
const retired = (w: Watcher) => w.state === 'off' || w.state === 'retired';
/** A watcher that needs a look: its last pass failed, or it has gone quiet. */
export const needsLook = (w: Watcher) => !retired(w) && (w.stale || w.lastResult === 'failed');
/** Failed or stale first, then the ones passing, then the ones off on purpose; the server's order inside each. */
export function sortWatchers(list: Watcher[]): Watcher[] {
  const rank = (w: Watcher) => (needsLook(w) ? 0 : retired(w) ? 2 : 1);
  return list.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map((x) => x.w);
}
function resultChip(w: Watcher): { label: string; tone: ChipTone; icon: string } {
  if (w.state === 'retired') return { label: 'Retired', tone: undefined, icon: 'pause' };
  if (w.state === 'off') return { label: 'Switched off', tone: undefined, icon: 'pause' };
  if (w.lastResult === 'failed') return { label: 'Failed', tone: 'danger', icon: 'x-circle' };
  if (w.lastResult === 'ok') return { label: 'OK', tone: 'success', icon: 'check-circle' };
  return w.state === 'missing' ? { label: 'Not installed', tone: 'danger', icon: 'x-circle' } : { label: 'Never passed', tone: w.stale ? 'danger' : undefined, icon: 'clock' };
}
const counts = (w: Watcher) => (w.issues == null && w.actions == null ? '' : `${w.issues ?? 0} issue${w.issues === 1 ? '' : 's'} · ${w.actions ?? 0} action${w.actions === 1 ? '' : 's'}`);
const rowTone = (w: Watcher) => (retired(w) ? 'muted' : w.lastResult === 'failed' || (w.stale && w.lastResult === 'never') ? 'danger' : w.stale ? 'warning' : w.lastResult === 'ok' ? 'success' : 'muted');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The watchdog-status@1 document, read again every few seconds while the page is in view. */
function useStatus() {
  const [doc, setDoc] = useState<WatchdogStatus | null>(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const live = useRef(true);
  const load = useCallback(async () => {
    try {
      const j = await api.call<WatchdogStatus>('status');
      if (!live.current) return;
      if (!j || !Array.isArray(j.watchers)) throw new Error('the status route did not answer a watchdog-status@1 document');
      setDoc({ ...j, standingSessions: Array.isArray(j.standingSessions) ? j.standingSessions : [], stuck: Array.isArray(j.stuck) ? j.stuck : [] });
      setError('');
    } catch (e) {
      if (live.current) setError((e as Error).message || 'the status route did not answer');
    } finally {
      if (live.current) setLoaded(true);
    }
  }, []);
  useEffect(() => {
    live.current = true;
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, POLL_MS);
    return () => { live.current = false; window.clearInterval(t); };
  }, [load]);
  return { doc, error, loaded, load };
}

function useNow(ms = 10_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), ms); return () => window.clearInterval(t); }, [ms]);
  return now;
}

/** The layout setting, live: a change in Settings shows on the open page at once. */
export function useLayout(): Layout {
  const rt = useRuntime();
  const [, setTick] = useState(0);
  useEffect(() => rt.settings.onChange(LAYOUT_KEY, () => setTick((t) => t + 1)), [rt]);
  let v: unknown;
  try { v = rt.settings.get(LAYOUT_KEY); } catch { v = undefined; }
  return (LAYOUTS as readonly unknown[]).includes(v) ? (v as Layout) : LAYOUT_DEFAULT;
}

/** One pass of a watcher now. The server needs `confirm: true`; the button asks first. */
function RunNow({ w, onRan }: { w: Watcher; onRan: () => void }) {
  const rt = useRuntime();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post<RunAnswer>(`run/${encodeURIComponent(w.id)}`, { confirm: true });
      rt.toast(r?.say || (r?.requested ? `${w.label}: a pass was asked of the VPS` : `${w.label}: a pass started`), 'success');
    } catch (e) {
      rt.toast(`${w.label}: ${(e as Error).message}`, 'danger');
    } finally {
      setBusy(false);
      onRan();
    }
  };
  return (
    <Button size="sm" icon="play" busy={busy} disabled={w.state === 'retired'} title={w.state === 'retired' ? `${w.label} is retired: there is nothing to run` : `Run one pass of ${w.label} now`}
      confirm={`Run ${w.label} now? This starts one pass on the VPS.`} onClick={() => void run()} data-axf-target={`row:watcher.${w.id}/button:run`}>Run now</Button>
  );
}

function ResultChips({ w }: { w: Watcher }) {
  const c = resultChip(w);
  return (
    <span className="axp-watchdog-status__chips" data-result={w.lastResult} data-stale={w.stale ? 'true' : 'false'}>
      <Chip tone={c.tone}><Icon name={c.icon} size={12} /> {c.label}</Chip>
      {w.stale && !retired(w) && <Chip tone="warning"><Icon name="alert" size={12} /> Stale</Chip>}
    </span>
  );
}

function LastPass({ w, now }: { w: Watcher; now: number }) {
  return (
    <span className="axp-watchdog-status__cell">
      <span title={w.lastPassAt ? new Date(w.lastPassAt).toLocaleString() : 'No pass on record'}>{ago(w.lastPassAt, now)}</span>
      <span className="fx-small fx-muted">{retired(w) ? 'not watched for staleness' : `stale after ${w.staleAfterMin} min`}</span>
    </span>
  );
}

const LogLine = ({ w, wrap = false }: { w: Watcher; wrap?: boolean }) => (
  w.lastLine
    ? <code className={`axp-watchdog-status__line${wrap ? ' is-wrap' : ''}`} title={w.lastLine}>{w.lastLine}</code>
    : <span className="fx-small fx-muted">no log line</span>
);

/** A watcher as a card (layouts `cards` and `attention`). */
function WatcherCard({ w, now, onRan }: { w: Watcher; now: number; onRan: () => void }) {
  return (
    <article className="axp-watchdog-status__card fx-surface" data-tone={rowTone(w)} data-axf-target={`row:watcher.${w.id}`} aria-label={`${w.label}: ${resultChip(w).label}${w.stale ? ', stale' : ''}`}>
      <header className="axp-watchdog-status__cardhead">
        <span className="axp-watchdog-status__cell"><b>{w.label}</b><span className="fx-small fx-muted">{w.every}</span></span>
        <ResultChips w={w} />
      </header>
      <p className="axp-watchdog-status__facts">
        <Icon name="clock" size={12} />
        <span>{[ago(w.lastPassAt, now), counts(w)].filter(Boolean).join(' · ')}</span>
        <span className="fx-muted">{retired(w) ? '· not watched for staleness' : `· stale after ${w.staleAfterMin} min`}</span>
      </p>
      <LogLine w={w} wrap />
      <div className="axp-watchdog-status__acts" role="toolbar" aria-label={`${w.label} actions`}><RunNow w={w} onRan={onRan} /></div>
    </article>
  );
}

function WatcherGrid({ list, now, onRan, loading }: { list: Watcher[]; now: number; onRan: () => void; loading: boolean }) {
  const phone = useIsPhone();
  const [expanded, setExpanded] = useState<string[]>([]);
  const w = (wide: number, narrow: number) => `calc(var(--fx-font-size) * ${phone ? narrow : wide})`;
  const cols: GridColumn<Watcher>[] = [
    { id: 'watcher', label: 'Watcher', width: w(14, 10), fixed: true, render: (r) => <span className="axp-watchdog-status__cell"><b>{r.label}</b><span className="fx-small fx-muted">{r.every}</span></span> },
    { id: 'last', label: 'Last pass', width: w(8, 6), render: (r) => <LastPass w={r} now={now} /> },
    { id: 'result', label: 'Result', width: w(10, 7), render: (r) => <ResultChips w={r} /> },
    { id: 'counts', label: 'Issues / actions', width: w(9, 8), render: (r) => <span className="fx-small">{counts(r) || <span className="fx-muted">not counted</span>}</span> },
    { id: 'line', label: 'Last log line', width: w(16, 14), render: (r) => <LogLine w={r} /> },
    { id: 'run', label: 'Run', width: w(7, 7), render: (r) => <span className="axp-watchdog-status__acts" role="toolbar" aria-label={`${r.label} actions`}><RunNow w={r} onRan={onRan} /></span> },
  ];
  const detail = (r: Watcher) => (
    <div className="axp-watchdog-status__detail" data-axf-target={`row:watcher.${r.id}/detail`}>
      <p className="fx-small"><b>{r.label}</b> runs {r.every}. Last pass {ago(r.lastPassAt, now)}{r.lastPassAt ? ` (${new Date(r.lastPassAt).toLocaleString()})` : ''}; it counts as stale after {r.staleAfterMin} minutes without one.</p>
      {counts(r) && <p className="fx-small">{counts(r)} on its last pass.</p>}
      <LogLine w={r} wrap />
      {r.source && <p className="fx-small fx-muted">Read from {r.source}.</p>}
    </div>
  );
  return (
    <DataGrid<Watcher>
      id="watchdog-status.watchers" label="Pipeline watchers" compact={phone}
      groups={[{ id: 'watchers', title: `Watchers (${list.length})`, rows: list, groups: [], fixed: true }]}
      columns={phone ? cols.filter((c) => ['watcher', 'result', 'run'].includes(c.id)) : cols}
      rowId={(r) => r.id} rowLabel={(r) => `${r.label}: ${resultChip(r).label}${r.stale ? ', stale' : ''}`} hidden={[]} rowTone={rowTone}
      expanded={expanded} onToggleExpand={(id) => setExpanded((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))} renderDetail={detail}
      selected={null} empty={<p className="fx-muted">{loading ? 'Reading the watchers…' : 'No watcher has reported yet.'}</p>}
    />
  );
}

function StandingSessions({ list }: { list: StandingSession[] }) {
  return (
    <Container title={`Standing sessions (${list.length})`} icon="terminal" className="axp-watchdog-status__panel">
      {list.length ? (
        <ul className="axp-watchdog-status__list" aria-label="Standing sessions">
          {list.map((s) => (
            <li key={s.id} className="axp-watchdog-status__item" data-axf-target={`row:standing.${s.id}`} data-running={s.running ? 'true' : 'false'}>
              <span className="axp-watchdog-status__cell"><b>{s.id}</b><code className="axp-watchdog-status__line">{s.pattern}</code></span>
              <Chip tone={s.running ? 'success' : undefined}>{s.running ? 'Running' : 'Not running'}</Chip>
            </li>
          ))}
        </ul>
      ) : <p className="fx-small fx-muted">No standing session is listed. These are the sessions that may run without a build ID (the overnight check-in, the autofixer).</p>}
    </Container>
  );
}

function StuckRow({ b }: { b: StuckBuild }) {
  const rt = useRuntime();
  return (
    <li className="axp-watchdog-status__item" data-axf-target={`row:stuck.${b.build}`} data-status={b.status}>
      <span className="axp-watchdog-status__cell">
        <b>{b.build}</b>
        <span className="fx-small fx-muted">at {b.status} for {span(b.minutes * 60_000)}{b.why ? ` · ${b.why}` : ''}</span>
      </span>
      <span className="axp-watchdog-status__acts" role="toolbar" aria-label={`${b.build} actions`}>
        <Chip tone={b.status === 'failed' ? 'danger' : 'warning'}>{b.status}</Chip>
        <Button size="sm" tone="quiet" icon="arrow-right" title={`Open the build row of ${b.build}`} onClick={() => { rt.actions.dispatch(`control.open:row:${b.build}`, { runtime: rt }); }} data-axf-target={`row:stuck.${b.build}/button:open`}>Open build</Button>
      </span>
    </li>
  );
}

function StuckBuilds({ list, bare = false }: { list: StuckBuild[]; bare?: boolean }) {
  const body = list.length
    ? <ul className="axp-watchdog-status__list" aria-label="Stuck builds">{list.map((b) => <StuckRow key={`${b.build}:${b.status}`} b={b} />)}</ul>
    : <p className="fx-small fx-muted">No build is standing still.</p>;
  if (bare) return body;
  return <Container title={`Stuck builds (${list.length})`} icon="alert" className="axp-watchdog-status__panel">{body}</Container>;
}

export function WatchdogStatusView() {
  const layout = useLayout();
  const { doc, error, loaded, load } = useStatus();
  const now = useNow();
  const watchers = useMemo(() => sortWatchers(doc?.watchers ?? []), [doc]);
  const bad = useMemo(() => watchers.filter(needsLook), [watchers]);
  const fine = useMemo(() => watchers.filter((w) => !needsLook(w)), [watchers]);
  const sessions = doc?.standingSessions ?? [];
  const stuck = doc?.stuck ?? [];
  const attention = bad.length + stuck.length;

  usePublishPageState(VIEW_ID, { watchers: watchers.length, attention, stuck: stuck.length });
  useToolbarHandlers(VIEW_ID, { 'watchdog-status.refresh': async () => { await load(); return { watchers: watchers.length, attention }; } });
  const targets = useMemo<ControlTargetDef[]>(() => [{
    address: 'panel:watchdog-status', kind: 'panel', label: 'Watchdog status', keywords: ['watchdog', 'watcher', 'stale', 'stuck', 'check-in', 'audit', 'layer 2'],
    get: () => (doc ? { at: doc.at, watchers: watchers.map((w) => ({ id: w.id, lastResult: w.lastResult, stale: w.stale, lastPassAt: w.lastPassAt })), stuck: stuck.map((b) => b.build), standingSessions: sessions.map((s) => ({ id: s.id, running: s.running })) } : null),
  }], [doc, watchers, stuck, sessions]);
  useControlTargets(targets, doc?.at ?? '');

  const cards = (list: Watcher[]) => <div className="axp-watchdog-status__cards">{list.map((w) => <WatcherCard key={w.id} w={w} now={now} onRan={() => void load()} />)}</div>;

  return (
    <SkinScope kind="plugin" id={PLUGIN_ID} className={`axp-watchdog-status is-layout-${layout}`} attrs={{ 'data-axf-target': `view:${VIEW_ID}`, 'data-layout': layout }}>
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Builds</p>
          <h1>Watchdog status</h1>
          <p className="fx-muted">Every watcher of the pipeline: when it last passed, how that went, and what stands still. A watcher that stops shows here first.</p>
        </div>
      </header>
      <PageToolbar view={VIEW_ID} />

      <div className="axp-watchdog-status__summary" role="status" data-axf-target="panel:watchdog-status" data-attention={attention}>
        {doc ? (
          <>
            <Chip tone={bad.length ? 'danger' : 'success'}>{bad.length ? `${plural(bad.length, 'watcher')} need${bad.length === 1 ? 's' : ''} a look` : `${plural(watchers.length, 'watcher')}, all passing`}</Chip>
            <Chip tone={stuck.length ? 'warning' : undefined}>{stuck.length ? plural(stuck.length, 'stuck build') : 'No stuck builds'}</Chip>
            <span className="fx-small fx-muted">Read {ago(doc.at, now)}</span>
          </>
        ) : <span className="fx-small fx-muted">{loaded ? 'No watchdog status yet.' : 'Reading the watchers…'}</span>}
      </div>

      {!doc && loaded && (
        <Note tone="warning"><b>No watchdog status yet.</b> The status route is not answering ({error || 'no answer'}), so nothing can be said about the watchers from here. This page keeps asking and fills in as soon as it answers.</Note>
      )}
      {doc && error && <Note tone="warning"><b>Showing the last answer</b> (read {ago(doc.at, now)}): the status route stopped answering ({error}).</Note>}
      {doc?.error && <Note tone="danger"><b>The watchers could not be read</b>: {doc.error}. Every watcher shows as never passed until the reader runs again.</Note>}
      {doc && layout !== 'attention' && bad.length > 0 && (
        <Note tone="danger" data-axf-target="panel:watchdog-status.attention">
          <b>{bad.length === 1 ? 'A watcher needs a look' : `${bad.length} watchers need a look`}</b>: {bad.map((w) => `${w.label} (${w.lastResult === 'failed' ? 'failed' : w.lastResult === 'never' ? 'never passed' : `quiet, last pass ${ago(w.lastPassAt, now)}`})`).join(', ')}. What {bad.length === 1 ? 'it watches' : 'they watch'} is not being watched until {bad.length === 1 ? 'it passes' : 'they pass'} again.
        </Note>
      )}

      {layout === 'table' && <WatcherGrid list={watchers} now={now} onRan={() => void load()} loading={!loaded} />}
      {layout === 'cards' && (watchers.length ? cards(watchers) : <p className="fx-muted">{loaded ? 'No watcher has reported yet.' : 'Reading the watchers…'}</p>)}
      {layout === 'attention' && (
        <>
          <Container title={`Needs a look (${attention})`} icon="alert" className="axp-watchdog-status__panel axp-watchdog-status__attention">
            {attention ? <>{bad.length > 0 && cards(bad)}{stuck.length > 0 && <StuckBuilds list={stuck} bare />}</> : <p className="fx-small fx-muted">{doc ? 'Nothing needs a look: every watcher is passing and no build stands still.' : loaded ? 'No watcher has reported yet.' : 'Reading the watchers…'}</p>}
          </Container>
          {fine.length > 0 && <Container title={`Passing (${fine.length})`} icon="check-circle" className="axp-watchdog-status__panel">{cards(fine)}</Container>}
        </>
      )}

      <div className="axp-watchdog-status__lists">
        <StandingSessions list={sessions} />
        {layout !== 'attention' && <StuckBuilds list={stuck} />}
      </div>
    </SkinScope>
  );
}
