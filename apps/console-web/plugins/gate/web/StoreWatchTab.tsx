/**
 * VPS Configuration → Store watch: what the every-minute builds store check found (gate-store-watch@1, read-only).
 * Two parts: the state line (current state, last check, rows watched, dry run) and the events (`grid:gate.store-watch`,
 * a row per event: the row nobody asked for, the writer that added it, when, what was stopped, whether the alert was
 * sent; the row's detail says why it was rogue and whether it was quarantined). An empty list says so.
 * Reads GET store-watch (store-watch.mjs → the store watch's rows on data-store@1), the same as MCP vps_store_watch and
 * `axf gate store-watch`.
 * console-control@1: `tab:gate.tabs=store-watch`, the state `panel:gate.store-watch.state`, each part of it
 * `panel:gate.store-watch.state/<field>`, rows `grid:gate.store-watch/row:<event id>`, button `button:vps-store-watch-refresh`.
 */
import { useState } from 'react';
import { Button, Chip, Container } from '@console/axf/react';
import type { GridColumn } from '@console/axf/libs/datagrid';
import { GateList } from './GateList';
import { useGridRows } from './rows';
import { usePoll } from './usePoll';

export interface StoreWatchEvent {
  id: string; at: string; kind: 'rogue-row' | 'store-unreadable' | 'store-mismatch'; dryRun: boolean;
  row: { id: string; title: string; status: string; createdAt: string } | null;
  reason: string; reasonText: string; detail: string; writer: string; writerText: string; launcher: string;
  stopped: string; stopOk: boolean; stopTargets: string[]; quarantined: boolean; quarantineText: string; alertSent: boolean; alertText: string;
}
export interface StoreWatch {
  state: 'never' | 'ok' | 'late' | 'unreadable' | 'mismatch'; text: string; lastCheck: string | null; baselineAt: string | null;
  passes: number; rows: number | null; dryRun: boolean; events: StoreWatchEvent[]; counts: { events: number; rogue: number; total: number };
}

type Tone = 'accent' | 'success' | 'warning' | 'danger' | undefined;
const STATE_TONE: Record<StoreWatch['state'], Tone> = { ok: 'success', late: 'warning', never: undefined, unreadable: 'danger', mismatch: 'warning' };
const STATE_WORD: Record<StoreWatch['state'], string> = { ok: 'Watching', late: 'Late', never: 'Not run yet', unreadable: 'Store unreadable', mismatch: 'Other store' };
const KIND_WORD: Record<StoreWatchEvent['kind'], string> = { 'rogue-row': 'Rogue row', 'store-unreadable': 'Unreadable', 'store-mismatch': 'Other store' };
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const rowName = (e: StoreWatchEvent) => (e.row ? e.row.id || '(no id)' : KIND_WORD[e.kind]);

export function StoreWatchTab({ refreshSec }: { refreshSec: number }) {
  const rows = useGridRows();
  const [open, setOpen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { data, error, reload } = usePoll<StoreWatch>('store-watch', refreshSec);
  const refresh = async () => { setBusy(true); await reload(); setBusy(false); };
  const toggle = (id: string) => setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));
  const events = data?.events ?? [];

  const columns: GridColumn<StoreWatchEvent>[] = [
    { id: 'at', label: 'When', width: 'calc(var(--fx-space) * 36)', fixed: true, sortable: true, sortValue: (e) => e.at, render: (e) => <span>{when(e.at)}</span> },
    { id: 'row', label: 'Row', width: 'calc(var(--fx-space) * 64)', sortable: true, sortValue: rowName, render: (e) => (
      <span className="axp-gate__cell"><strong>{rowName(e)}</strong>{rows === 2 && <span className="axp-gate__sub">{e.row?.title || e.reasonText}</span>}</span>
    ) },
    { id: 'kind', label: 'Kind', width: 'calc(var(--fx-space) * 28)', render: (e) => <Chip tone={e.kind === 'rogue-row' ? 'warning' : 'danger'}>{KIND_WORD[e.kind]}</Chip> },
    { id: 'writer', label: 'Writer', width: 'calc(var(--fx-space) * 48)', sortable: true, sortValue: (e) => e.writer, render: (e) => <span className="axp-gate__sub">{e.writer || (e.kind === 'rogue-row' ? 'unknown' : '')}</span> },
    { id: 'stopped', label: 'Stopped', width: 'calc(var(--fx-space) * 72)', render: (e) => <span className="axp-gate__sub">{e.stopped}</span> },
    { id: 'alert', label: 'Alert', width: 'calc(var(--fx-space) * 20)', render: (e) => <Chip tone={e.alertSent ? 'success' : undefined}>{e.alertSent ? 'sent' : 'not sent'}</Chip> },
  ];

  const s = data;
  return (
    <>
      <div className="axp-gate__bar" role="toolbar" aria-label="Store watch" data-axf-toolbar="gate.store-watch">
        {s && <Chip tone={STATE_TONE[s.state]}>{STATE_WORD[s.state]}</Chip>}
        <span className="axp-gate__sub">{s ? (s.lastCheck ? `Last check ${when(s.lastCheck)}` : 'No check yet') : 'Loading the store watch…'}</span>
        <span className="axp-gate__bar-end">
          <Button id="vps-store-watch-refresh" icon="refresh" busy={busy} onClick={() => void refresh()}>Refresh</Button>
        </span>
      </div>
      {error && <p className="axp-gate__err" role="alert">{error}</p>}
      {s && (
        <Container title="Store watch" icon="eye">
          <div className="axp-gate__status" data-axf-target="panel:gate.store-watch.state" role="status" aria-label={`Store watch: ${STATE_WORD[s.state]}`}>
            <div className="axp-gate__stat" data-axf-target="panel:gate.store-watch.state/state"><span className="axp-gate__label">State</span><span><Chip tone={STATE_TONE[s.state]}>{STATE_WORD[s.state]}</Chip></span><span className="axp-gate__sub">{s.text}</span></div>
            <div className="axp-gate__stat" data-axf-target="panel:gate.store-watch.state/last-check"><span className="axp-gate__label">Last check</span><span>{s.lastCheck ? when(s.lastCheck) : 'never'}</span>{s.passes > 0 && <span className="axp-gate__sub">{s.passes} checks{s.baselineAt ? ` since ${when(s.baselineAt)}` : ''}</span>}</div>
            <div className="axp-gate__stat" data-axf-target="panel:gate.store-watch.state/rows"><span className="axp-gate__label">Rows watched</span><span>{s.rows ?? 'not known yet'}</span>{s.dryRun && <span className="axp-gate__sub">dry run: nothing is quarantined or stopped</span>}</div>
            <div className="axp-gate__stat" data-axf-target="panel:gate.store-watch.state/events"><span className="axp-gate__label">Events</span><span>{s.counts.total}</span><span className="axp-gate__sub">{s.counts.rogue} rogue rows shown</span></div>
          </div>
        </Container>
      )}
      <GateList<StoreWatchEvent>
        id="gate.store-watch" label="Store watch events" title={`Events (${events.length})`} rows={events} columns={columns}
        rowId={(e) => e.id} rowLabel={(e) => `${KIND_WORD[e.kind]} ${rowName(e)}`}
        expanded={open} onToggleExpand={toggle} onRowClick={(e) => toggle(e.id)}
        rowTone={(e) => (e.kind === 'rogue-row' ? 'warning' : 'danger')}
        renderDetail={(e) => (
          <div className="axp-gate__detail">
            {e.kind === 'rogue-row' && <div className="axp-gate__stat"><span className="axp-gate__label">Why</span><span>{e.reasonText}</span>{e.detail && e.detail !== e.reasonText && <span className="axp-gate__sub">{e.detail}</span>}</div>}
            {e.kind !== 'rogue-row' && <div className="axp-gate__stat"><span className="axp-gate__label">What happened</span><span>{e.detail}</span></div>}
            {e.row?.title && <div className="axp-gate__stat"><span className="axp-gate__label">Row title</span><span>{e.row.title}</span>{e.row.createdAt && <span className="axp-gate__sub">added {when(e.row.createdAt)}</span>}</div>}
            {e.kind === 'rogue-row' && <div className="axp-gate__stat"><span className="axp-gate__label">Writer</span><span>{e.writerText}</span>{e.launcher && <span className="axp-gate__sub">launcher {e.launcher}</span>}</div>}
            {e.quarantineText && <div className="axp-gate__stat"><span className="axp-gate__label">Quarantine</span><span>{e.quarantineText}</span></div>}
            <div className="axp-gate__stat"><span className="axp-gate__label">Stopped</span><span>{e.stopped}</span></div>
            <div className="axp-gate__stat"><span className="axp-gate__label">Alert</span><span>{e.alertText}</span></div>
          </div>
        )}
        empty={<p className="axp-gate__sub">{data ? 'No events: the store watch has found no row nobody asked for.' : 'Loading the events…'}</p>}
      />
    </>
  );
}
