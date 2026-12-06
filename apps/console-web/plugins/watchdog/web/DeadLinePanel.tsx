/**
 * Watchdog: the console screen of the rule "Nothing dead may hold the line" (Dec 5 2026).
 *
 *   DeadLinePanel     the Watchdog page: a Run now toolbar, the status card (rule on/off, the last host pass with a
 *                     stale warning, the active build and whether it is dead, the ghost steps there are now), the
 *                     cleared log (when, build, step, what was done, why) and the rule's three settings
 *   DeadLineSettings  the three settings alone (Settings → Plugins → Watchdog shows the same control, the same store)
 *
 * Server (the plugin's own routes, /api/plugins/watchdog/…):
 *   GET  dead-line            { enabled, deadHolderMinutes, ghostStepMinutes, lastHostPassAt,
 *                               active: { buildId, dead, action, reason }, ghosts: [{ buildId, stepId, minutesDead }] }
 *   GET  dead-line/cleared    rows { at, kind, buildId, stepId, action, reason }, newest first (a list, or { rows })
 *   POST dead-line/run        run the stage now: only what the timer does
 *   PUT  dead-line/settings   { enabled?, deadHolderMinutes?, ghostStepMinutes? }
 * A 404 on the first route means the server part is not there yet: the page says "not installed yet" and keeps asking.
 *
 * Layouts (setting `watchdog.deadLine.layout`, UI Review choice set `watchdog-dead-line-layout`; the container assets
 * in ../assets/container carry the same ids): `card-first` status card and settings on top, the log under them;
 * `log-first` the log on top; `compact` one status line, a dense log, the settings folded. On a phone every layout is
 * one column.
 *
 * console-control@1 targets, relative to the page (`view:watchdog/…`): `panel:dead-line`, `panel:dead-line-status`,
 * `button:dead-line-run` (the page toolbar's Run now, asset or fallback), `grid:watchdog.dead-line.cleared/row:<id>` (the DataGrid registers its rows),
 * `setting:watchdog.deadLine.enabled | deadHolderMinutes | ghostStepMinutes`.
 * Tokens and framework controls only (Container, Button, Switch, TextField, DataGrid, Chip, Note, PageToolbar).
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Button, Chip, Container, Note, PageToolbar, Switch, TextField, useControlTarget, useIsPhone, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { pluginApi } from '@console/plugins';
import './dead-line.css';

export const FOLDER = 'watchdog';
export const VIEW_ID = 'watchdog';
export const RULE_TITLE = 'Nothing dead may hold the line';
export const RUN_HANDLER = 'watchdog.dead-line.run';
export const GRID_ID = 'watchdog.dead-line.cleared';

export const LAYOUT_KEY = 'watchdog.deadLine.layout';
export const LAYOUTS = ['card-first', 'log-first', 'compact'] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_DEFAULT: Layout = 'card-first';
export const isLayout = (v: unknown): v is Layout => (LAYOUTS as readonly unknown[]).includes(v);

export const SETTING_KEYS = {
  enabled: 'watchdog.deadLine.enabled',
  deadHolderMinutes: 'watchdog.deadLine.deadHolderMinutes',
  ghostStepMinutes: 'watchdog.deadLine.ghostStepMinutes',
} as const;
export const MINUTES_MIN = 1;
export const MINUTES_MAX = 120;

/** The host pass runs every minute or two; one older than this has stopped (it sat unseen from Nov 30 to Dec 5 2026). */
export const STALE_PASS_MINUTES = 10;
const POLL_MS = 15_000;

export interface ActiveBuild { buildId?: string | null; dead?: boolean; action?: string | null; reason?: string | null }
export interface GhostStep { buildId: string; stepId: string; minutesDead: number; reason?: string }
export interface DeadLineState { enabled: boolean; deadHolderMinutes: number; ghostStepMinutes: number; lastHostPassAt?: string | null; active?: ActiveBuild | null; ghosts?: GhostStep[] }
export interface ClearedRow { at: string; kind: string; buildId: string; stepId?: string | null; action: string; reason: string }
export type SettingsPatch = Partial<Pick<DeadLineState, 'enabled' | 'deadHolderMinutes' | 'ghostStepMinutes'>>;

const api = pluginApi(FOLDER, 'Watchdog');

/* ---------------- plain words ---------------- */

const ACTION_LABEL: Record<string, string> = {
  none: 'Nothing to do',
  'close-landed': 'Closed as already landed',
  'step-aside': 'Stepped aside',
  'reset-relaunch': 'Reset and relaunched',
  reset: 'Reset and relaunched',
};
/** What the rule did, or will do, in plain words; an action it has no words for reads as it was sent. */
export const actionLabel = (action?: string | null): string => (action ? ACTION_LABEL[action] ?? action.replace(/[-_]+/g, ' ') : '');
const KIND_LABEL: Record<string, string> = { 'dead-holder': 'Dead holder', 'ghost-step': 'Ghost step' };
export const kindLabel = (kind?: string | null): string => (kind ? KIND_LABEL[kind] ?? kind.replace(/[-_]+/g, ' ') : '');

/** Whole minutes since `iso`; null when it is missing or unreadable. */
export function minutesSince(iso: string | null | undefined, now = Date.now()): number | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 60_000)) : null;
}
export function agoWords(minutes: number | null): string {
  if (minutes === null) return 'never';
  if (minutes < 1) return 'just now';
  if (minutes < 90) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}
export function whenWords(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
/** The host pass is stale when it has never run or is older than STALE_PASS_MINUTES. */
export function passStale(iso: string | null | undefined, now = Date.now()): boolean {
  const m = minutesSince(iso, now);
  return m === null || m > STALE_PASS_MINUTES;
}
/** The cleared log from either answer shape: a list, or { rows } / { items } / { cleared }. Rows without a time are dropped. */
export function clearedRows(answer: unknown): ClearedRow[] {
  const a = answer as { rows?: unknown; items?: unknown; cleared?: unknown } | unknown[] | null;
  const list = Array.isArray(a) ? a : a && typeof a === 'object' ? [a.rows, a.items, a.cleared].find(Array.isArray) ?? [] : [];
  return (list as Partial<ClearedRow>[])
    .filter((r) => r && typeof r === 'object' && typeof r.at === 'string')
    .map((r) => ({ at: r.at as string, kind: String(r.kind ?? ''), buildId: String(r.buildId ?? ''), stepId: r.stepId ? String(r.stepId) : '', action: String(r.action ?? ''), reason: String(r.reason ?? '') }));
}
/** A row's id, safe inside a console-control address (`row:<id>`): the time in ms, the build and the step or the kind. */
export const rowKey = (r: ClearedRow) => [Date.parse(r.at) || r.at, r.buildId, r.stepId || r.kind].join('-').replace(/[^\w.-]+/g, '-');

/* ---------------- one shared poll ---------------- */

interface Store { state: DeadLineState | null; rows: ClearedRow[]; missing: boolean; error: string; loaded: boolean }
let st: Store = { state: null, rows: [], missing: false, error: '', loaded: false };
const subs = new Set<() => void>();
const set = (p: Partial<Store>) => { st = { ...st, ...p }; subs.forEach((f) => f()); };
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let again = false;
const statusOf = (e: unknown) => Number((e as { status?: number })?.status) || 0;

async function load(): Promise<void> {
  if (inFlight) { again = true; return; }
  inFlight = true;
  try {
    const state = await api.call<DeadLineState>('dead-line');
    let rows = st.rows;
    let error = '';
    try { rows = clearedRows(await api.call<unknown>('dead-line/cleared')); } catch (e) { if (statusOf(e) !== 404) error = (e as Error).message; }
    set({ state, rows, missing: false, error, loaded: true });
  } catch (e) {
    if (statusOf(e) === 404) set({ state: null, missing: true, error: '', loaded: true });
    else set({ error: (e as Error).message, loaded: true });
  } finally { inFlight = false; }
  if (again) { again = false; await load(); }
}
function subscribe(f: () => void) {
  subs.add(f);
  if (!timer) { void load(); timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS); }
  return () => { subs.delete(f); if (!subs.size && timer) { clearInterval(timer); timer = null; } };
}
const snapshot = () => st;
export function useDeadLine(): Store { return useSyncExternalStore(subscribe, snapshot); }

/** A minute tick, so "3 min ago" and the stale warning move without a new answer. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  return now;
}

/** The page's layout, live: a change in Settings shows on the open page at once. */
export function useLayout(): Layout {
  const rt = useRuntime();
  const [, setTick] = useState(0);
  useEffect(() => rt.settings.onChange(LAYOUT_KEY, () => setTick((t) => t + 1)), [rt]);
  let v: unknown;
  try { v = rt.settings.get(LAYOUT_KEY); } catch { v = undefined; }
  return isLayout(v) ? v : LAYOUT_DEFAULT;
}

/* ---------------- settings ---------------- */

function MinutesSetting({ id, label, hint, value, disabled, onSave }: { id: string; label: string; hint: string; value: number; disabled: boolean; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => { setV(String(value)); }, [value]);
  const n = Number(v);
  const bad = v.trim() === '' || !Number.isInteger(n) || n < MINUTES_MIN || n > MINUTES_MAX;
  return (
    <div className="axp-watchdog-dl__num" data-axf-target={`setting:${id}`} data-value={value}>
      <TextField label={label} type="number" value={v} onChange={setV} hint={hint} disabled={disabled} error={bad ? `A whole number, ${MINUTES_MIN} to ${MINUTES_MAX}` : undefined} />
      <Button size="sm" disabled={disabled || bad || n === value} onClick={() => onSave(n)}>Save</Button>
    </div>
  );
}

/** The rule's three settings: the switch and the two thresholds. Saved through PUT dead-line/settings; the next pass reads them. */
export function DeadLineSettings() {
  const rt = useRuntime();
  const { state, missing, error, loaded } = useDeadLine();
  const [busy, setBusy] = useState(false);
  const save = async (patch: SettingsPatch) => {
    setBusy(true);
    try { await api.put<unknown>('dead-line/settings', patch); await load(); rt.toast('Saved: the next watchdog pass uses it', 'success'); }
    catch (e) { rt.toast(statusOf(e) === 404 ? 'Not installed yet: nothing was saved' : (e as Error).message, 'danger'); }
    finally { setBusy(false); }
  };
  if (missing) return <Note tone="warning">Not installed yet: the Watchdog server part is not on this console, so there is nothing to set. This page keeps checking.</Note>;
  if (!state) return error ? <Note tone="danger">{error}</Note> : <p className="fx-small fx-muted">{loaded ? 'No answer yet.' : 'Loading…'}</p>;
  return (
    <div className="axp-watchdog-dl__settings">
      <div className="axp-watchdog-dl__switch" data-axf-target={`setting:${SETTING_KEYS.enabled}`} data-value={state.enabled ? 'on' : 'off'}>
        <Switch label="Rule on" checked={!!state.enabled} disabled={busy} onChange={(v) => void save({ enabled: v })}
          hint="Every watchdog pass checks the active build and every building step. Off: the pass skips this rule, clears nothing and sends nothing." />
      </div>
      <MinutesSetting id={SETTING_KEYS.deadHolderMinutes} label="Dead holder gives up the place after (minutes)" value={state.deadHolderMinutes} disabled={busy} onSave={(v) => void save({ deadHolderMinutes: v })}
        hint="A failed build, or one whose branch has no diff against main, may hold the active place this long (default 5)." />
      <MinutesSetting id={SETTING_KEYS.ghostStepMinutes} label="Ghost step is reset after (minutes)" value={state.ghostStepMinutes} disabled={busy} onSave={(v) => void save({ ghostStepMinutes: v })}
        hint="A step may say building with no live session this long, whatever its time estimate says (default 5)." />
    </div>
  );
}

/* ---------------- status ---------------- */

function StatusFacts({ state, now, compact }: { state: DeadLineState; now: number; compact: boolean }) {
  const passMin = minutesSince(state.lastHostPassAt, now);
  const stale = passStale(state.lastHostPassAt, now);
  const active = state.active?.buildId ? state.active : null;
  const ghosts = state.ghosts ?? [];
  return (
    <div className={`axp-watchdog-dl__facts${compact ? ' is-compact' : ''}`} role="status" aria-label="Rule status" data-axf-target="panel:dead-line-status">
      <div className="axp-watchdog-dl__fact">
        <span className="axp-watchdog-dl__label fx-small fx-muted">Rule</span>
        <span className="axp-watchdog-dl__value"><Chip tone={state.enabled ? 'success' : 'warning'}>{state.enabled ? 'On' : 'Off'}</Chip>
          <span className="fx-small fx-muted">{state.enabled ? `Dead holder ${state.deadHolderMinutes} min · ghost step ${state.ghostStepMinutes} min` : 'The pass skips it: nothing is cleared'}</span></span>
      </div>
      <div className="axp-watchdog-dl__fact" data-stale={stale ? 'true' : 'false'}>
        <span className="axp-watchdog-dl__label fx-small fx-muted">Last host pass</span>
        <span className="axp-watchdog-dl__value"><Chip tone={stale ? 'danger' : 'success'}>{agoWords(passMin)}</Chip>
          {state.lastHostPassAt && <span className="fx-small fx-muted">{whenWords(state.lastHostPassAt)}</span>}</span>
      </div>
      <div className="axp-watchdog-dl__fact" data-dead={active?.dead ? 'true' : 'false'}>
        <span className="axp-watchdog-dl__label fx-small fx-muted">Active build</span>
        <span className="axp-watchdog-dl__value">
          {active
            ? <><b className="axp-watchdog-dl__id">{active.buildId}</b><Chip tone={active.dead ? 'danger' : 'success'}>{active.dead ? 'Dead' : 'Alive'}</Chip>
              {active.dead && <span className="fx-small">{[actionLabel(active.action) && `Next pass: ${actionLabel(active.action).toLowerCase()}`, active.reason].filter(Boolean).join(' · ')}</span>}</>
            : <span className="fx-small fx-muted">None: the active place is free</span>}
        </span>
      </div>
      <div className="axp-watchdog-dl__fact">
        <span className="axp-watchdog-dl__label fx-small fx-muted">Ghost steps now</span>
        <span className="axp-watchdog-dl__value">
          <Chip tone={ghosts.length ? 'danger' : 'success'}>{ghosts.length}</Chip>
          {ghosts.length
            ? <ul className="axp-watchdog-dl__ghosts" aria-label="Ghost steps">{ghosts.map((g) => <li key={`${g.buildId}/${g.stepId}`} className="fx-small"><b className="axp-watchdog-dl__id">{g.buildId}</b> {g.stepId} · no session for {g.minutesDead} min</li>)}</ul>
            : <span className="fx-small fx-muted">Every building step has a live session</span>}
        </span>
      </div>
      {stale && <Note tone="danger" className="axp-watchdog-dl__stale">{passMin === null ? 'The watchdog has never reported a host pass.' : `The watchdog's last host pass was ${agoWords(passMin)}.`} It is not running, so nothing dead is being cleared. Run now does one pass by hand; the systems check has the fix for its timer.</Note>}
    </div>
  );
}

/* ---------------- the cleared log ---------------- */

const em = (n: number) => `calc(var(--fx-font-size) * ${n})`;
const COLUMNS: GridColumn<ClearedRow>[] = [
  { id: 'at', label: 'When', width: em(9), fixed: true, sortValue: (r) => Date.parse(r.at) || 0, render: (r) => <span className="fx-small" title={r.at}>{whenWords(r.at)}</span> },
  { id: 'buildId', label: 'Build', width: em(13), render: (r) => <span className="fx-small axp-watchdog-dl__cell" title={r.buildId}>{r.buildId}</span> },
  { id: 'stepId', label: 'Step', width: em(4), render: (r) => (r.stepId ? <span className="fx-small fx-mono">{r.stepId}</span> : <span className="fx-muted">–</span>) },
  { id: 'action', label: 'What was done', width: em(12), render: (r) => <Chip tone={r.kind === 'ghost-step' ? 'warning' : 'accent'}>{actionLabel(r.action) || kindLabel(r.kind)}</Chip> },
  { id: 'reason', label: 'Reason', width: `minmax(${em(16)}, 1fr)`, render: (r) => <span className="fx-small axp-watchdog-dl__reason" title={r.reason}>{r.reason}</span> },
];

/** On a phone the grid keeps when, build and step; what was done and why wrap on a line under each row, so nothing is read sideways. */
const PHONE_COLUMNS = COLUMNS.filter((c) => c.id === 'at' || c.id === 'buildId' || c.id === 'stepId').map((c) => (c.id === 'buildId' ? { ...c, width: `minmax(${em(8)}, 1fr)` } : c.id === 'at' ? { ...c, width: em(8) } : c));

function ClearedLog({ rows, compact }: { rows: ClearedRow[]; compact: boolean }) {
  const phone = useIsPhone();
  const open = useMemo(() => (phone ? rows.map(rowKey) : []), [phone, rows]);
  const groups = useMemo(() => [{ id: 'cleared', title: `${rows.length} cleared`, rows, groups: [], fixed: true }], [rows]);
  if (!rows.length) return <p className="fx-small fx-muted axp-watchdog-dl__empty">Nothing cleared yet: no dead holder and no ghost step has needed it.</p>;
  return (
    <div className="axp-watchdog-dl__grid">
      <DataGrid<ClearedRow> id={GRID_ID} label="Cleared log" groups={groups} rowId={rowKey} rowLabel={(r) => `${r.buildId}${r.stepId ? ` ${r.stepId}` : ''}, ${whenWords(r.at)}`}
        rowTone={(r) => (r.kind === 'ghost-step' ? 'warning' : 'accent')} hidden={[]} compact={compact}
        columns={phone ? PHONE_COLUMNS : COLUMNS} expanded={open}
        renderDetail={phone ? (r) => <p className="axp-watchdog-dl__detail fx-small"><Chip tone={r.kind === 'ghost-step' ? 'warning' : 'accent'}>{actionLabel(r.action) || kindLabel(r.kind)}</Chip> {r.reason}</p> : undefined} />
    </div>
  );
}

/* ---------------- the page ---------------- */

export function DeadLinePanel({ layout: forced }: { layout?: Layout }) {
  const rt = useRuntime();
  const picked = useLayout();
  const layout = forced ?? picked;
  const compact = layout === 'compact';
  const { state, rows, missing, error, loaded } = useDeadLine();
  const now = useNow();
  const [running, setRunning] = useState(false);
  const ready = !!state && !missing;

  const run = async (): Promise<{ ok: boolean }> => {
    if (running) return { ok: false };
    setRunning(true);
    try { await api.post<unknown>('dead-line/run', {}); await load(); rt.toast('The dead-line stage ran: see the cleared log', 'success'); return { ok: true }; }
    catch (e) { rt.toast(statusOf(e) === 404 ? 'Not installed yet: nothing ran' : (e as Error).message, 'danger'); return { ok: false }; }
    finally { setRunning(false); }
  };
  usePublishPageState(VIEW_ID, { ready, running, rows: rows.length > 0 });
  useToolbarHandlers(VIEW_ID, { [RUN_HANDLER]: run });
  // one address for Run now whether the bar is the page toolbar asset or its handwritten fallback
  const runRef = useControlTarget({ address: 'button:dead-line-run', kind: 'button', label: 'Run now', detail: 'Run the dead-line stage now: only what the timer does', icon: 'play', keywords: ['watchdog', 'dead line', 'run', 'pass'], invoke: () => run(), isDisabled: () => !ready || running });

  const status = (
    <Container title={compact ? undefined : RULE_TITLE} icon="shield" className="axp-watchdog-dl__status">
      {state && <StatusFacts state={state} now={now} compact={compact} />}
    </Container>
  );
  const log = (
    <Container title={`Cleared log${rows.length ? ` (${rows.length})` : ''}`} icon="list" className="axp-watchdog-dl__log">
      <ClearedLog rows={rows} compact={compact} />
    </Container>
  );
  const settings = (
    <Container title="Settings" icon="sliders" className="axp-watchdog-dl__set" collapsible={compact} defaultOpen={!compact}>
      <DeadLineSettings />
    </Container>
  );

  return (
    <section className={`axp-watchdog-dl is-layout-${layout}`} aria-label={RULE_TITLE} data-axf-target="panel:dead-line" data-layout={layout} data-installed={missing ? 'false' : 'true'} aria-busy={!loaded}>
      <div className="axp-watchdog-dl__bar">
        <span className="axp-watchdog-dl__run" ref={runRef}>
        <PageToolbar view={VIEW_ID} label="Dead line" fallback={(
          <div className="axp-watchdog-dl__tools" role="toolbar" aria-label="Dead line" data-axf-toolbar="watchdog.dead-line">
            <Button size="sm" tone="primary" icon="play" id="watchdog-dead-line-run" disabled={!ready} busy={running} title="Run the dead-line stage now: only what the timer does" onClick={() => void run()}>Run now</Button>
          </div>
        )} />
        </span>
        {state && <span className="fx-small fx-muted axp-watchdog-dl__bar-note">{state.enabled ? 'The rule runs with every watchdog pass.' : 'The rule is off.'}</span>}
      </div>
      {missing && <Note tone="warning" className="axp-watchdog-dl__missing"><b>Not installed yet.</b> The Watchdog server part is not on this console, so there is no rule state to show. This page keeps checking and fills in by itself once it lands.</Note>}
      {error && <Note tone="danger">{error}</Note>}
      {!loaded && <p className="fx-small fx-muted">Loading…</p>}
      {ready && (
        <div className="axp-watchdog-dl__body">
          {layout === 'log-first' ? <>{log}<div className="axp-watchdog-dl__pair">{status}{settings}</div></> : null}
          {layout === 'card-first' ? <><div className="axp-watchdog-dl__pair">{status}{settings}</div>{log}</> : null}
          {compact ? <>{status}{log}{settings}</> : null}
        </div>
      )}
    </section>
  );
}
