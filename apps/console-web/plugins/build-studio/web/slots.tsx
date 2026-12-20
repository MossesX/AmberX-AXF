/**
 * Step slot badges and the slots dialog (Build Studio's own code; the animations come from whichever plugin provides
 * `axf.status-animations@1`, read through anim.ts, and nothing here names it).
 *
 * Brought back from the old orchestrator's slots strip (one chip per agent slot, "free" or what runs there): one badge
 * per step slot in one row across (as many as the Step slots setting, 6 by default). A free slot reads "free"; a busy
 * one scrolls what it is doing across the badge (ticker) and animates as its step's status. Tapping a badge opens the
 * slots dialog: every slot in the framework grid with expanding rows, the tapped slot's row already open, scrolled into
 * view, focused and flashing. Tapping a row opens everything about that process.
 *
 * Every badge, dialog and row action is a registered action (index.tsx: build-studio.slots / slot-expand / slot-build /
 * slot-menu), so voice, REST and MCP do the same as a tap.
 */
import { useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from 'react';
import { Button, Meter, ModelBadge, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { byId, getStore, reload, useStudio } from './api';
import type { StepSlot } from './pipeline';
import { animAttrs, onAnimations, paintGridRows } from './anim';
import { slotView, slotViews, type SlotView } from './slotinfo';
import { ContextRoot } from './ctxmenu';
import { Cell, StatusBadge, W, stamp, useTick } from './parts';

export const SLOTS_DIALOG = 'build-studio.slots-dialog';
export const SLOTS_GRID = 'build-studio.slots';
const FLASH_MS = 2400;

/* ---------------------------------------------------------------- the dialog's own state (open rows, the flash) */

interface SlotsUi { open: number[]; focus: number; flashAt: number }
let ui: SlotsUi = { open: [], focus: 0, flashAt: 0 };
const subs = new Set<() => void>();
const setUi = (p: Partial<SlotsUi>) => { ui = { ...ui, ...p }; subs.forEach((f) => f()); };
export const getSlotsUi = () => ui;
const useSlotsUi = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, getSlotsUi, getSlotsUi);

/** Opens on a slot: its row open (others as they were), focused and flashing. */
export function focusSlot(n: number) { setUi({ open: ui.open.includes(n) ? ui.open : [...ui.open, n], focus: n, flashAt: Date.now() }); }
/** Opens or folds a slot's row (`how` = open, closed or flip). */
export function toggleSlot(n: number, how: 'open' | 'closed' | 'flip' = 'flip') {
  const on = how === 'open' ? true : how === 'closed' ? false : !ui.open.includes(n);
  setUi({ open: on ? [...new Set([...ui.open, n])] : ui.open.filter((x) => x !== n) });
}
/** The slot's view now (the menu and the actions read it). */
export function slotNow(n: number): SlotView | null {
  const sl = getStore().state?.control?.stepSlots?.slots.find((x) => x.slot === n);
  return sl ? slotView(sl, sl.empty ? null : byId(sl.id)) : null;
}

/** Re-renders when the animations load, change or go away (the attributes come and go with the provider). */
export function useAnimations() {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onAnimations(bump), []);
}

/** How often the slots re-read the pipeline while they are on screen (the rest of Build Studio reads every 15 s). */
export const SLOTS_LIVE_MS = 5000;
/** Keeps the slots live while they are on screen: a step that starts or finishes shows within a few seconds, and
 *  coming back to the tab reads at once. Nothing runs while the page is hidden. */
export function useSlotsLive(ms = SLOTS_LIVE_MS) {
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const read = () => { if (document.visibilityState === 'visible') void reload(); };
    const t = setInterval(read, ms);
    document.addEventListener('visibilitychange', read);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', read); };
  }, [ms]);
}

/* ---------------------------------------------------------------- the badges */

/** One badge: the slot number, then "free" or what it is doing, scrolling across. */
export function SlotBadge({ sl, onOpen }: { sl: StepSlot; onOpen: (n: number) => void }) {
  const now = useTick(1000);
  const v = slotView(sl, sl.empty ? null : byId(sl.id), now);
  const words = v.aria;
  return (
    <li className={`axp-bs-slotbadge ${v.free ? 'is-free' : 'is-busy'}`} data-bs-ctx={`slot|${v.slot}`}>
      <Button size="sm" tone={v.free ? 'quiet' : 'neutral'} id={`build-studio-slot-${v.slot}`} className="axp-bs-slotbadge__btn" data-help="build-studio.step-slot"
        aria-label={words} title={`${v.ticker} · tap for every slot`} onClick={() => onOpen(v.slot)} {...animAttrs(v.status, 'badge')}>
        <span className="axp-bs-slotbadge__n">{v.slot}</span>
        {v.free ? <span className="axp-bs-slotbadge__free">free</span> : <Ticker text={v.ticker} />}
      </Button>
    </li>
  );
}

/** Text scrolling across its box, twice end to end so it loops without a jump; still (and wrapped) under reduced motion. */
export function Ticker({ text }: { text: string }) {
  return (
    <span className="axp-bs-ticker" data-bs-ticker="">
      <span className="axp-bs-ticker__track" style={{ ['--axp-bs-ticker-len' as string]: String(Math.max(8, text.length)) }}>
        <span className="axp-bs-ticker__text">{text}</span>
        <span className="axp-bs-ticker__text" aria-hidden="true">{text}</span>
      </span>
    </span>
  );
}

/* ---------------------------------------------------------------- the slots dialog */

const cols: GridColumn<SlotView>[] = [
  { id: 'slot', label: 'Slot', width: W(10, 14), fixed: true, render: (v) => <Cell head={String(v.slot)} a={v.free ? 'free' : v.lane === 'test' ? 'test lane' : 'busy'} /> },
  { id: 'doing', label: 'What it is doing', width: W(60, 56), fixed: true,
    render: (v) => (v.free ? <Cell head="Free" a="Waiting for the next step to start" /> : <Cell head={`Step ${v.n}${v.total ? ` of ${v.total}` : ''} · ${v.short}`} a={v.stepTitle || v.doing} b={v.doing !== v.stepTitle ? v.doing : ' '} />) },
  { id: 'progress', label: 'Progress', width: W(22), render: (v) => (v.free ? <Cell head="—" /> : (
    <Cell head={`${v.done}/${v.total} steps`} a={<Meter value={v.pct} small active label={`${v.pct}%`} />} b={`${v.pct}% done`} />)) },
  { id: 'time', label: 'Time', width: W(26), render: (v) => (v.free ? <Cell head="—" /> : <SlotTime v={v} />) },
];

function SlotTime({ v }: { v: SlotView }) {
  const now = useTick(1000);
  const run = v.since ? Math.max(0, now - Date.parse(v.since)) : NaN;
  return <Cell head={Number.isFinite(run) ? fmt(run) : '—'} a={v.since ? `since ${stamp(v.since)}` : ' '} b={v.startedAt ? `build started ${stamp(v.startedAt)}` : ' '} />;
}
const fmt = (ms: number) => { const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60); return h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`; };

/** Everything about one slot's process (the open row). */
function SlotDetail({ v, close }: { v: SlotView; close: () => void }) {
  const rt = useRuntime();
  if (v.free) return <p className="axp-bs-muted">Slot {v.slot} is free: the next step that is due starts here.</p>;
  const it = byId(v.id);
  return (
    <div className="axp-bs-slotdetail" data-bs-ctx={`slot|${v.slot}`}>
      <dl className="axp-bs-meta">
        <dt>Build</dt><dd>{v.title} {it && <StatusBadge status={it.status} emergency={it.emergency} />}</dd>
        <dt>Step</dt><dd>step {v.n}{v.total ? ` of ${v.total}` : ''}: {v.stepTitle} <span className="axp-bs-badge" data-tone="accent" {...animAttrs(v.status, 'badge')}>{(v.status ?? '').replace(/^step:/, '')}</span></dd>
        <dt>Doing</dt><dd className="axp-bs-prose">{v.doing}</dd>
        {v.note && v.note !== v.doing && <><dt>Pipeline</dt><dd className="axp-bs-prose">{v.note}</dd></>}
        <dt>Progress</dt><dd><Meter value={v.pct} active label={`${v.done} of ${v.total} steps done · ${v.pct}%`} /></dd>
        <dt>Step running</dt><dd>{v.since ? `since ${stamp(v.since)}` : '—'}</dd>
        <dt>Build started</dt><dd>{v.startedAt ? stamp(v.startedAt) : '—'}</dd>
        <dt>Lane</dt><dd>{v.lane === 'test' ? 'test lane' : 'live'}</dd>
        {v.model && <><dt>Model</dt><dd><ModelBadge model={v.model} compact /></dd></>}
        {v.files.length > 0 && <><dt>Files</dt><dd className="axp-bs-mono axp-bs-prose">{v.files.join('\n')}</dd></>}
      </dl>
      <div className="axp-bs-actions">
        <Button size="sm" icon="layers" data-help="build-studio.slot-open-build" onClick={() => { close(); rt.dispatch(`build-studio.slot-build:${v.slot}`); }}>Open the build</Button>
      </div>
    </div>
  );
}

export function SlotsDialog({ props, close }: { props: Record<string, unknown>; close: () => void }) {
  const s = useStudio();
  const now = useTick(1000);
  const u = useSlotsUi();
  useAnimations();
  useSlotsLive();
  const ref = useRef<HTMLDivElement>(null);
  const slots = s.state?.control?.stepSlots;
  const views = slotViews(slots?.slots ?? [], byId, now);
  const first = Number(props.slot ?? props.arg ?? 0) || 0;
  useEffect(() => { if (first) focusSlot(first); }, [first]);
  // every row animates as its step's status (or not at all with no provider)
  useLayoutEffect(() => paintGridRows(ref.current, SLOTS_GRID, (id) => views.find((v) => String(v.slot) === id)?.status ?? null, 'dialog'));
  // the tapped slot: scrolled into view, focused, flashing a few times
  useEffect(() => {
    if (!u.focus || !u.flashAt) return;
    const t = setTimeout(() => {
      const row = ref.current?.querySelector<HTMLElement>(`[data-axf-grid="${SLOTS_GRID}"] [data-axf-row="${u.focus}"]`);
      if (!row) return;
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
      row.classList.remove('axp-bs-flash');
      void row.offsetWidth;
      row.classList.add('axp-bs-flash');
      setTimeout(() => row.classList.remove('axp-bs-flash'), FLASH_MS);
    }, 60);
    return () => clearTimeout(t);
  }, [u.focus, u.flashAt]);
  if (!slots) return <p className="axp-bs-muted">The step slots aren't known yet (the pipeline hasn't answered).</p>;
  return (
    <ContextRoot className="axp-bs-slotsdlg fx-stack">
      <div ref={ref} className="axp-bs-gridwrap" data-bs-ctx="bg|slots">
        <p className="axp-bs-muted">{slots.used} of {slots.total} step slots busy, {slots.free} free{slots.over ? ' · over the limit: nothing new starts until enough finish' : ''}. Tap a row for everything about it.</p>
        <DataGrid<SlotView> id={SLOTS_GRID} label="Step slots" columns={cols} rowId={(v) => String(v.slot)} rowLabel={(v) => `Slot ${v.slot}`} dataset={false}
          groups={[{ id: 'slots', title: `${slots.total} slot${slots.total === 1 ? '' : 's'}`, rows: views, groups: [], fixed: true }]}
          hidden={[]} rowTone={(v) => (v.free ? 'muted' : 'accent')} selected={u.focus ? String(u.focus) : null}
          rowCtx={(v) => ({ target: 'bs-slot', payload: String(v.slot) })}
          onRowClick={(v) => { toggleSlot(v.slot); setUi({ focus: v.slot }); }}
          expanded={u.open.map(String)} onToggleExpand={(id) => toggleSlot(Number(id))}
          renderDetail={(v) => <SlotDetail v={v} close={close} />} />
      </div>
    </ContextRoot>
  );
}
