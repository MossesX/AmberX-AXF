/**
 * Builds → Claude accounts → Switches (account-switch@1, framework/spec/ACCOUNT-SWITCH.md): every time a job moved to
 * another Claude account because its account ran out of credit or hit a usage limit (from → to, model, why, job, time),
 * and the jobs waiting for an account with their model. The API overflow setting and the retry pass sit above them.
 *
 * Everything here is the same REST the API, MCP (plugin commands), the CLI and voice use:
 *   GET switches (build, account, since, outcome) · GET waiting · POST retry-waiting · GET/POST settings (apiOverflow)
 *   CLI: node deploy/claude-workers.mjs switches | waiting | retry-waiting | overflow on|off|get
 *
 * console-control@1: the page tab `tab:claude-accounts.tabs=switches` (deep link: view:claude-accounts/tab:switches,
 * console_show / console_open), the grids `grid:claude-accounts-switches` and `grid:claude-accounts-waiting`, each
 * switch `grid:claude-accounts-switches/row:<switch id>`, each waiting job `grid:claude-accounts-waiting/row:<id>`,
 * `button:claude-accounts.retry-waiting`, the switch `API overflow`.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Chip, Note, SelectField, Switch, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridSort } from '@console/axf/libs/datagrid';
import { pluginFetch } from '@console/plugins';
import list from '../assets/settings/claude-accounts-switches-list.json';
import split from '../assets/settings/claude-accounts-switches-split.json';
import compact from '../assets/settings/claude-accounts-switches-compact.json';

const FOLDER = 'claude-accounts';
const POLL_MS = 30000;
/** The tab's layout: a settings asset (UI Review choice set claude-accounts-switches), picked by this setting. */
export const SWITCHES_LAYOUT_KEY = 'axf.claude-accounts.switches.layout';
export const SWITCHES_ASSETS = [list, split, compact] as const;
type Layout = 'list' | 'split' | 'compact';

export interface SwitchRow {
  id: string; jobKind: string; job: string; build?: string; step?: string; from: string; to: string; toKind?: string;
  model: string; why: string; at: string; outcome: string; waitReason?: string; retryAt?: string; resumedOn?: string; resumedAt?: string; by?: string;
}
interface ByModel { model: string; jobs: number; since: string; retryAt: string }
interface State { switches: SwitchRow[]; waiting: SwitchRow[]; byModel: ByModel[]; overflow: boolean; error: string; busy: boolean; note: string }

const MODEL: Record<string, string> = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
const model = (m: string) => MODEL[m] ?? m;
const when = (iso: string) => (iso ? iso.slice(0, 16).replace('T', ' ') : '');
const job = (r: SwitchRow) => `${r.jobKind} · ${r.build ? `${r.build}${r.step ? `/${r.step}` : ''}` : r.job}`;
const why = (r: SwitchRow) => (r.why === 'credits' ? 'Out of credit' : 'Usage limit');
const TONE: Record<string, string> = { switched: 'accent', resumed: 'success', waiting: 'danger', dropped: 'muted' };
/** Grid tracks in text units (the columns hold text): n ≈ characters. */
const W = (n: number) => `calc(var(--fx-font-size) * ${n})`;

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await pluginFetch(FOLDER, path, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(String((body as { detail?: string }).detail ?? r.statusText));
  return body as T;
}

/** The switch log, the waiting list and the overflow setting, polled while the tab is open. */
export function useSwitches() {
  const [s, set] = useState<State>({ switches: [], waiting: [], byModel: [], overflow: false, error: '', busy: false, note: '' });
  const load = useCallback(async () => {
    try {
      const [a, w, st] = await Promise.all([
        getJson<{ switches: SwitchRow[] }>('switches'),
        getJson<{ waiting: SwitchRow[]; byModel: ByModel[] }>('waiting'),
        getJson<{ apiOverflow: boolean }>('settings'),
      ]);
      set((x) => ({ ...x, switches: a.switches, waiting: w.waiting, byModel: w.byModel, overflow: st.apiOverflow, error: '' }));
    } catch (e) { set((x) => ({ ...x, error: (e as Error).message })); }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  const act = useCallback(async (path: string, body?: unknown) => {
    set((x) => ({ ...x, busy: true }));
    try {
      const r = await getJson<{ message?: string }>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      set((x) => ({ ...x, note: r.message ?? '', error: '' }));
    } catch (e) { set((x) => ({ ...x, error: (e as Error).message })); }
    set((x) => ({ ...x, busy: false }));
    await load();
  }, [load]);
  return { s, load, act };
}

function useSort(initial: GridSort) {
  const [sort, setSort] = useState<GridSort>(initial);
  const [hidden, setHidden] = useState<string[]>([]);
  return {
    sort, hidden,
    onSort: (c: string | null) => setSort((cur) => (!c ? null : cur?.col === c ? { col: c, dir: cur.dir === 1 ? -1 : 1 } : { col: c, dir: 1 })),
    onToggleColumn: (c: string, show?: boolean) => setHidden((h) => ((show ?? h.includes(c)) ? h.filter((x) => x !== c) : [...h, c])),
    onShowAll: () => setHidden([]),
  };
}

const SWITCH_COLUMNS: GridColumn<SwitchRow>[] = [
  { id: 'move', label: 'From → to', width: `minmax(${W(10)}, 2fr)`, fixed: true, render: (r) => <span>{r.from} → {r.to || r.resumedOn || '…'}{r.toKind === 'api' ? ' (API)' : ''}</span>, sortValue: (r) => r.from },
  { id: 'model', label: 'Model', width: W(6), sortable: true, render: (r) => <Chip>{model(r.model)}</Chip>, sortValue: (r) => r.model },
  { id: 'why', label: 'Why', width: W(8), sortable: true, render: (r) => why(r), sortValue: (r) => r.why },
  { id: 'job', label: 'Job', width: `minmax(${W(16)}, 5fr)`, render: (r) => <span className="axp-claude-accounts__job">{job(r)}</span>, sortValue: (r) => job(r) },
  { id: 'outcome', label: 'Now', width: W(7), sortable: true, render: (r) => r.outcome, sortValue: (r) => r.outcome },
  { id: 'at', label: 'When', width: W(9), sortable: true, align: 'end', render: (r) => when(r.at), sortValue: (r) => r.at },
];
const WAIT_COLUMNS: GridColumn<SwitchRow>[] = [
  { id: 'job', label: 'Job', width: `minmax(${W(12)}, 3fr)`, fixed: true, render: (r) => job(r), sortValue: (r) => job(r) },
  { id: 'model', label: 'Needs', width: W(6), sortable: true, render: (r) => <Chip>{model(r.model)}</Chip>, sortValue: (r) => r.model },
  { id: 'from', label: 'Stopped on', width: W(8), render: (r) => `${r.from} (${why(r).toLowerCase()})` },
  { id: 'reason', label: 'Why waiting', width: `minmax(${W(10)}, 2fr)`, render: (r) => r.waitReason ?? '' },
  { id: 'at', label: 'Since', width: W(9), sortable: true, render: (r) => when(r.at), sortValue: (r) => r.at },
  { id: 'retryAt', label: 'Account back', width: W(9), sortable: true, align: 'end', render: (r) => when(r.retryAt ?? ''), sortValue: (r) => r.retryAt ?? '' },
];

/** The Switches tab. Layout (setting axf.claude-accounts.switches.layout, or `layout` fixed by the host): list (the grids
 *  stacked), split (waiting beside the log), compact (dense rows). */
export function Switches({ layout: fixed }: { layout?: Layout }) {
  const { s, act } = useSwitches();
  const rt = useRuntime();
  const picked = useSyncExternalStore((fn) => rt.settings.subscribe(fn), () => String(rt.settings.get(SWITCHES_LAYOUT_KEY) ?? ''), () => '');
  const asset = SWITCHES_ASSETS.find((a) => a.id === picked) ?? list;
  const layout = (fixed ?? asset.data.view) as Layout;
  const a = useSort({ col: 'at', dir: -1 });
  const w = useSort({ col: 'at', dir: 1 });
  const dense = layout === 'compact';
  const waitingGrid = (
    <DataGrid<SwitchRow> id="claude-accounts-waiting" label="Jobs waiting for an account" compact={dense}
      groups={[{ id: 'waiting', title: `Waiting for an account (${s.waiting.length})`, icon: 'clock', rows: s.waiting, groups: [], fixed: true }]}
      columns={WAIT_COLUMNS} rowId={(r) => r.id} rowLabel={job} rowTone={() => 'danger'} {...w}
      empty="No job is waiting: every limit so far found another account with the same model." />
  );
  const switchGrid = (
    <DataGrid<SwitchRow> id="claude-accounts-switches" label="Account switches" compact={dense}
      groups={[{ id: 'all', title: `Switches (${s.switches.length})`, icon: 'shuffle', rows: s.switches, groups: [], fixed: true }]}
      columns={SWITCH_COLUMNS} rowId={(r) => r.id} rowLabel={(r) => `${r.from} → ${r.to || '…'} ${job(r)}`} rowTone={(r) => TONE[r.outcome] ?? 'muted'} {...a}
      empty="No account switch yet." />
  );
  return (
    <div className="fx-stack axp-claude-accounts__switches" data-layout={layout}>
      <p className="fx-muted">When a job's account runs out of credit or hits a usage limit, it moves to the next account that has the same model: subscriptions first, an API account only with overflow on. The model never changes; with no account left for it, the job waits and resumes by itself.</p>
      {s.byModel.length > 0 && <Note tone="danger">{s.byModel.map((m) => `${m.jobs} job${m.jobs === 1 ? ' waits' : 's wait'} for ${model(m.model)} since ${when(m.since)}${m.retryAt ? ` (an account is back ${when(m.retryAt)})` : ''}`).join(' · ')}</Note>}
      {s.error && <Note tone="danger">{s.error}</Note>}
      {s.note && <Note>{s.note}</Note>}
      <div className="axp-claude-accounts__switch-bar">
        <Switch label="API overflow" hint="With no subscription left for a job's model, it may move to an API account with that model (billed per token). Turning it on is your own click." checked={s.overflow} disabled={s.busy}
          onChange={(v) => void act('settings', { apiOverflow: v })} />
        {!fixed && <SelectField label="Layout" value={asset.id} options={SWITCHES_ASSETS.map((a) => ({ value: a.id, label: a.name }))} onChange={(v) => rt.settings.set(SWITCHES_LAYOUT_KEY, v)} />}
        <Button size="sm" tone="ghost" icon="refresh" data-control="button:claude-accounts.retry-waiting" disabled={s.busy || !s.waiting.length} onClick={() => void act('retry-waiting')}>Retry waiting jobs</Button>
      </div>
      {layout === 'split'
        ? <div className="axp-claude-accounts__switch-split">{waitingGrid}{switchGrid}</div>
        : <>{waitingGrid}{switchGrid}</>}
    </div>
  );
}
