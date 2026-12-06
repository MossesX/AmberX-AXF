/**
 * Lander stalls (lander-stalls@1) on the merge queue screen: a lander line repeated pass after pass with no change,
 * as the watchdog recorded it. The Dec 5 2026 loop ("main is not merged into the build yet" every minute after a
 * failed fetch, while the build kept the active place and every slot sat free) is the case this panel shows.
 *
 * Per stalled build: the build id, the repeated line, passes in a row, since when, what the watchdog did and whether
 * the phone was alerted, and Clear (POST lander/stalls/<build>/clear with confirm: true), which re-arms the watchdog
 * for that build. Nothing stalled: an empty state.
 *
 * API: GET /api/plugins/build-orchestrator/lander/stalls (server/lander_stalls.py). When the route is absent (a
 * worktree console, the server part off) the panel shows a marked sample so it still renders; Clear there only
 * changes the sample.
 *
 * Console-control targets: panel:build-orchestrator.lander-stalls (the card; console_show opens the merge queue),
 * lander-stall:<build> on each row and button:clear-stall-<build> on each Clear button; the grid itself is
 * grid:build-orchestrator.lander-stalls with its rows.
 */
import { useCallback, useEffect, useState } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Chip, Container, Note, controlRegistry, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { pluginApi } from '@console/plugins';
import { FOLDER } from './ui';
import './lander-stall.css';

export type LanderStall = {
  build: string; line: string; passes: number; since: string | null; lastSeenAt: string | null;
  state: 'open' | 'cleared'; action: string | null; alertedAt: string | null; clearedBy: string | null; clearedAt: string | null;
};
type StallList = { ok: boolean; stalls: LanderStall[]; total: number; open: number };

const T = 'Lander stalls';
const PANEL = 'panel:build-orchestrator.lander-stalls';
const api = pluginApi(FOLDER, 'The build orchestrator', { unavailable: 'The build orchestrator is switched off or its server part is not running.' });

const ACTION: Record<string, string> = {
  'merge-main': 'merged main into the build',
  'retry-fetch': 'retried the fetch of main',
  'release-active': 'released the active place',
  'alert-only': 'alerted only',
};
const actionText = (a: string | null) => (a ? ACTION[a] ?? a : 'nothing yet');
const ago = (iso: string | null) => {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');

// ---------------------------------------------------------------- the API, with a sample when the route is absent

const minsAgo = (m: number) => new Date(Date.now() - m * 60000).toISOString();
let sample: LanderStall[] | null = null;
function sampleRows(): LanderStall[] {
  return (sample ??= [{
    build: 'x-gallery-photo-video-gallery-app-2', line: 'fix attempt 1 is on main, and main is not merged into the build yet: CI runs on the merged head only',
    passes: 12, since: minsAgo(12), lastSeenAt: minsAgo(0), state: 'open', action: 'merge-main', alertedAt: minsAgo(2), clearedBy: null, clearedAt: null,
  }]);
}

/** The route is missing (404 without a stall detail) or the server is not reachable: the sample stands in. */
async function absent(r: Response | null): Promise<boolean> {
  if (!r) return true;
  if (r.status !== 404) return false;
  const body = await r.clone().json().catch(() => null) as { detail?: string } | null;
  return !String(body?.detail ?? '').startsWith('no lander stall');
}

export async function loadStalls(): Promise<{ list: StallList; mock: boolean }> {
  const r = await api.fetch('lander/stalls').catch(() => null);
  if (await absent(r)) {
    const rows = sampleRows();
    return { mock: true, list: { ok: true, stalls: rows, total: rows.length, open: rows.filter((x) => x.state === 'open').length } };
  }
  return { mock: false, list: await api.call<StallList>('lander/stalls') };
}

export async function clearStall(build: string, mock: boolean): Promise<LanderStall> {
  if (mock) {
    const row = sampleRows().find((x) => x.build === build);
    if (!row) throw new Error(`no lander stall for ${build}`);
    Object.assign(row, { state: 'cleared', clearedBy: 'console:sample', clearedAt: new Date().toISOString() });
    return row;
  }
  return (await api.post<{ ok: boolean; stall: LanderStall }>(`lander/stalls/${encodeURIComponent(build)}/clear`, { confirm: true, why: 'Cleared from the merge queue screen' })).stall;
}

// ---------------------------------------------------------------- console-control targets (registered at start)

let lastOpen = 0;
export function registerLanderStallTargets(rt: AxfRuntime): void {
  controlRegistry(rt).register({
    address: PANEL, kind: 'panel', label: T, keywords: ['lander', 'stall', 'stalls', 'stuck', 'repeated line', 'main not merged', 'watchdog'],
    open: () => rt.navigate('merge-queue'),
    get: () => lastOpen,
  });
}

// ---------------------------------------------------------------- the card

export function LanderStallPanel() {
  const rt = useRuntime();
  const [list, setList] = useState<StallList | null>(null);
  const [mock, setMock] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const reload = useCallback(() => loadStalls().then(
    (r) => { setList(r.list); setMock(r.mock); setError(''); lastOpen = r.list.open; },
    (e: Error) => setError(e.message),
  ), []);
  useEffect(() => {
    void reload();
    const t = window.setInterval(() => { void reload(); }, 30000);
    return () => window.clearInterval(t);
  }, [reload]);

  const clear = async (s: LanderStall) => {
    if (!window.confirm(`Clear the lander stall on ${s.build}? The watchdog re-arms for this build and acts again if the line keeps repeating.`)) return;
    setBusy(s.build);
    try { await clearStall(s.build, mock); rt.toast(`Cleared the lander stall on ${s.build}`, 'success', T); await reload(); }
    catch (e) { rt.toast((e as Error).message, 'danger', T); }
    finally { setBusy(''); }
  };

  const cols: GridColumn<LanderStall>[] = [
    { id: 'build', label: 'Build', fixed: true, width: 'minmax(calc(var(--fx-font-size) * 10), 1fr)',
      render: (s) => <span className="axp-build-orchestrator__stall-build fx-mono fx-small" data-axf-target={`lander-stall:${s.build}`} title={s.build}>{s.build}</span> },
    { id: 'line', label: 'Repeated line', width: 'minmax(calc(var(--fx-font-size) * 16), 2fr)',
      render: (s) => <span className="axp-build-orchestrator__stall-line fx-small" title={s.line}>{s.line}</span> },
    { id: 'passes', label: 'Passes', width: 'calc(var(--fx-font-size) * 5)', align: 'end', sortValue: (s) => s.passes,
      render: (s) => <span className="fx-mono fx-small">{s.passes}</span> },
    { id: 'since', label: 'Since', width: 'calc(var(--fx-font-size) * 7)',
      render: (s) => <span className="fx-small fx-muted" title={when(s.since)}>{ago(s.since)}</span> },
    { id: 'action', label: 'Watchdog did', width: 'calc(var(--fx-font-size) * 11)',
      render: (s) => <span className="fx-small">{actionText(s.action)}</span> },
    { id: 'alerted', label: 'Phone', width: 'calc(var(--fx-font-size) * 7)',
      render: (s) => (s.alertedAt ? <span title={`Alerted ${when(s.alertedAt)}`}><Chip tone="warning">alerted</Chip></span> : <Chip>not alerted</Chip>) },
    { id: 'state', label: 'State', width: 'calc(var(--fx-font-size) * 9)',
      render: (s) => (s.state === 'cleared'
        ? <span title={`Cleared ${when(s.clearedAt)}${s.clearedBy ? ` by ${s.clearedBy}` : ''}`}><Chip tone="success">cleared</Chip></span>
        : <span data-axf-target={`button:clear-stall-${s.build}`}><Button size="sm" tone="neutral" icon="check" disabled={busy === s.build} title="Clear this stall: the watchdog re-arms for the build" onClick={() => void clear(s)}>Clear</Button></span>) },
  ];

  const rows = list?.stalls ?? [];
  const open = list?.open ?? 0;
  return (
    <div className="axp-build-orchestrator__stalls" data-axf-target={PANEL}>
      <Container title={T} icon="alert"
        actions={<div className="fx-row" role="toolbar" aria-label="Lander stalls"><Chip tone={open ? 'danger' : 'success'}>{open ? `${open} stalled` : 'none stalled'}</Chip>
          <Button size="sm" tone="quiet" icon="refresh" title="Read the stalls again" onClick={() => void reload()}>Refresh</Button></div>}>
        <div className="fx-stack axp-build-orchestrator__stalls-body">
          {mock && <Note tone="info">Sample data: the lander stalls API is not reachable here, so this shows how a stall looks. Clear only changes the sample.</Note>}
          {error && <Note tone="danger">{error}</Note>}
          {!list && !error && <p className="fx-muted fx-small">Loading…</p>}
          {list && (rows.length
            ? <DataGrid<LanderStall> id="build-orchestrator.lander-stalls" label={T} dataset={false}
                groups={[{ id: 'stalls', title: `${rows.length} stall${rows.length === 1 ? '' : 's'}`, rows, groups: [], fixed: true }]}
                columns={cols} rowId={(s) => s.build} rowLabel={(s) => `${s.build}: ${s.passes} passes`} hidden={[]}
                rowTone={(s) => (s.state === 'open' ? 'danger' : 'muted')} />
            : <p className="fx-muted fx-small axp-build-orchestrator__stalls-empty">Nothing stalled: no lander line has repeated without a change.</p>)}
        </div>
      </Container>
    </div>
  );
}
