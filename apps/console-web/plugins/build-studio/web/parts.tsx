/**
 * Build Studio's shared parts: Eastern date / time text, the three-line grid cell (a bigger header line, two smaller
 * lines), the status badge, the auto-growing text area, remembered column choices (hide / show / sort) and a live timer.
 * Every look is a token (build-studio.css); nothing here sizes or colours anything itself.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Field, useRuntime } from '@console/axf/react';
import type { GridSort } from '@console/axf/libs/datagrid';
import { STATUS, type Status } from './api';
import { animAttrs, buildKey } from './anim';
import { hiddenDiffers } from './orchorder';

/* ---------------------------------------------------------------- dates and times, always Eastern */

const TZ = 'America/New_York';
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const ok = (iso?: string | null) => !!iso && !Number.isNaN(Date.parse(iso));
export const day = (iso?: string | null) => (ok(iso) ? dayFmt.format(new Date(iso!)) : '—');
export const time = (iso?: string | null) => (ok(iso) ? timeFmt.format(new Date(iso!)) : '');
export const stamp = (iso?: string | null) => (ok(iso) ? `${day(iso)}, ${time(iso)}` : '—');
export function span(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}
export const ago = (iso?: string | null, now = Date.now()) => (ok(iso) ? `${span(now - Date.parse(iso!))} ago` : '');
export const ts = (iso?: string | null) => (ok(iso) ? Date.parse(iso!) : 0);

/** Re-renders every `ms` (live timers). */
export function useTick(ms = 1000): number {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setN(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return n;
}

/* ---------------------------------------------------------------- the three-line cell */

/** One grid cell: a header line in bigger text, then two lines of smaller details. Everything wraps; nothing is cut. */
export function Cell({ head, a, b, mono, title }: { head: ReactNode; a?: ReactNode; b?: ReactNode; mono?: boolean; title?: string }) {
  return (
    <span className={`axp-bs-cell ${mono ? 'axp-bs-cell--mono' : ''}`} title={title}>
      <span className="axp-bs-cell__head">{head ?? '—'}</span>
      <span className="axp-bs-cell__line">{a ?? ' '}</span>
      <span className="axp-bs-cell__line axp-bs-cell__line--faint">{b ?? ' '}</span>
    </span>
  );
}

/** A date column: the day, the Eastern time, and how long ago. */
export function DateCell({ iso, extra }: { iso?: string | null; extra?: ReactNode }) {
  return <Cell head={day(iso)} a={time(iso) || ' '} b={extra ?? (ago(iso) || ' ')} />;
}

/** Long text shown in a row: the start, and when there is more, a plain "more in the editor" (never a silent ellipsis). */
export function excerpt(text: string, n = 180): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')} … (${t.length - n} more characters)` : t;
}

/** A build's status badge; it animates as that status when a status-animations provider answers (anim.ts), plain otherwise. */
export function StatusBadge({ status, emergency }: { status: Status | string; emergency?: boolean }) {
  const s = STATUS[status as Status];
  return (
    <span className="axp-bs-badge" data-tone={s?.tone ?? 'muted'} title={s?.help} {...animAttrs(buildKey(String(status)), 'badge')}>
      {emergency && <span className="axp-bs-badge__em" aria-label="Emergency">!</span>}
      {s?.label ?? status}
    </span>
  );
}

/* ---------------------------------------------------------------- auto-growing text */

type AreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void; onCommit?: (v: string) => void };

/** A multi-line text box that grows with its text (and wraps). `onCommit` runs on blur / Ctrl+Enter when the text changed. */
export function AutoText({ value, onChange, onCommit, className, onKeyDown, onBlur, ...rest }: AreaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const start = useRef(value);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [value]);
  const commit = () => { if (onCommit && value !== start.current) { start.current = value; onCommit(value); } };
  return (
    <textarea ref={ref} rows={1} className={`fx-input axp-bs-autotext ${className ?? ''}`} value={value} spellCheck
      onFocus={() => { start.current = value; }}
      onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => { commit(); onBlur?.(e); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); } onKeyDown?.(e); }}
      data-bs-ctx="text" {...rest} />
  );
}

/** AutoText with its label (the framework Field). */
export function AutoField({ label, hint, ...p }: AreaProps & { label: ReactNode; hint?: ReactNode }) {
  return <Field label={label} hint={hint}>{(id, d) => <AutoText id={id} aria-describedby={d} {...p} />}</Field>;
}

/** A text box that keeps its own draft while focused and saves on blur (server state never overwrites typing). */
export function Draft({ value, onSave, label, hint, placeholder, className }: { value: string; onSave: (v: string) => void; label?: ReactNode; hint?: ReactNode; placeholder?: string; className?: string }) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(value); }, [value]);
  const p = { value: draft, onChange: setDraft, placeholder, className, onFocus: () => { editing.current = true; }, onBlur: () => { editing.current = false; },
    onCommit: (v: string) => onSave(v) };
  return label ? <AutoField label={label} hint={hint} {...p} /> : <AutoText {...p} aria-label={placeholder} />;
}

/* ---------------------------------------------------------------- remembered column choices */

export interface GridPrefs { hidden: string[]; sort: GridSort; toggle: (col: string, show?: boolean) => void; showAll: () => void; setSort: (s: GridSort) => void; cycle: (col: string | null) => void }

/** Each grid's default hidden columns (by its short name, e.g. `orchestrator`), for "Reset columns". */
export const GRID_DEFAULTS = new Map<string, { hidden: string[] }>();
/** A grid's short name (`build-studio.orchestrator` → `orchestrator`), the part its settings keys use. */
export const gridName = (grid: string) => grid.replace(/^build-studio\./, '');
/** True when a grid's hidden columns differ from its defaults (so "Reset columns" would change something). */
export const columnsChanged = (grid: string, hidden: string[]) => hiddenDiffers(GRID_DEFAULTS.get(gridName(grid))?.hidden ?? [], hidden);

/** Hidden columns and the sort of one grid, remembered in settings (per device, like every view choice). */
export function useGridPrefs(grid: string, defaults: { hidden?: string[]; sort?: GridSort } = {}): GridPrefs {
  const rt = useRuntime();
  GRID_DEFAULTS.set(grid, { hidden: defaults.hidden ?? [] });
  const hk = `build-studio.grid.${grid}.hidden`, sk = `build-studio.grid.${grid}.sort`;
  const read = () => {
    const h = rt.settings.get(hk), s = rt.settings.get(sk);
    const sort = typeof s === 'string' && s ? (s === 'none' ? null : { col: s.split(':')[0]!, dir: (s.split(':')[1] === '-1' ? -1 : 1) as 1 | -1 }) : defaults.sort ?? null;
    return { hidden: Array.isArray(h) ? (h as string[]) : defaults.hidden ?? [], sort };
  };
  const [v, setV] = useState(read);
  useEffect(() => { const a = rt.settings.onChange(hk, () => setV(read())), b = rt.settings.onChange(sk, () => setV(read())); return () => { a(); b(); }; }); // eslint-disable-line react-hooks/exhaustive-deps
  const saveSort = (s: GridSort) => rt.settings.set(sk, s ? `${s.col}:${s.dir}` : 'none');
  return {
    ...v,
    toggle: (col, show) => { const on = show ?? v.hidden.includes(col); rt.settings.set(hk, on ? v.hidden.filter((x) => x !== col) : [...v.hidden, col]); },
    showAll: () => rt.settings.set(hk, []),
    setSort: saveSort,
    cycle: (col) => saveSort(!col ? null : v.sort?.col === col ? (v.sort.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 }),
  };
}

/** Rows sorted by a column's sortValue (numbers numerically, text naturally). */
export function sortBy<R>(rows: R[], sort: GridSort, value?: (r: R) => number | string): R[] {
  if (!sort || !value) return rows;
  return [...rows].sort((a, b) => { const x = value(a), y = value(b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir; });
}

/** A column's width: a fixed track (rows are max-content, so every row lines up), never wider than the phone. */
export const W = (n: number, vw = 40) => `min(calc(var(--fx-space) * ${n}), ${vw}vw)`;
