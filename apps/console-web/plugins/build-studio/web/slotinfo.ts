/**
 * What a step slot is doing, in words (the slot badges' ticker, the slots dialog's rows and their expanded detail).
 * Brought back from the old orchestrator's slots strip (build-orchestrator SlotsStrip, Nov 13 2026: one chip per slot,
 * "free" or the build and step running there) and grown to say what is going on, not just a timer (Brett, Dec 18 2026).
 *
 * Pure: no React, no runtime, so test.mts checks it under Node.
 */
import type { Item } from './api';
import type { StepSlot } from './pipeline';

export interface SlotView {
  slot: number; free: boolean;
  /** the step's status key for the animations (`step:running`), null while free */
  status: string | null;
  /** the build's status key (`build:building`), null while free */
  buildStatus: string | null;
  id: string; title: string; step: string; stepTitle: string; n: number; total: number; done: number; pct: number;
  lane: string; model: string; since: string; startedAt: string; result: string; note: string; files: string[];
  /** what it is doing right now, one line */
  doing: string;
  /** the build title cut short (the badge and the dialog row say it after the step) */
  short: string;
  /** the step first, then the build cut short ("s6/8 · James's hub access…"): what the badge shows before it scrolls,
   *  so slots running different builds or steps read differently at a glance (free = "free") */
  label: string;
  /** the words the badge scrolls across (free = "free") */
  ticker: string;
  /** what a screen reader says for the badge */
  aria: string;
}

const okIso = (iso?: string | null) => !!iso && !Number.isNaN(Date.parse(iso));
/** "4m 12s", "2h 5m", "1d 3h". */
export function dur(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}
const oneLine = (t?: string | null) => (t ?? '').replace(/\s+/g, ' ').trim();
/** Cut at a word to at most `max` characters, with an ellipsis when cut. */
export function cut(t: string, max = 32): string {
  const s = oneLine(t);
  if (s.length <= max) return s;
  const head = s.slice(0, max - 1), sp = head.lastIndexOf(' ');
  return `${(sp > max / 2 ? head.slice(0, sp) : head).replace(/[\s,:;.·-]+$/, '')}…`;
}

export function slotView(sl: StepSlot, it?: Item | null, now = Date.now()): SlotView {
  if (sl.empty) {
    return { slot: sl.slot, free: true, status: null, buildStatus: null, id: '', title: '', step: '', stepTitle: '', n: 0, total: 0, done: 0, pct: 0,
      lane: '', model: '', since: '', startedAt: '', result: '', note: '', files: [], doing: 'free', short: '', label: 'free', ticker: 'free', aria: `Step slot ${sl.slot}: free` };
  }
  const st = it?.steps.find((x) => x.id === sl.step);
  const total = it?.steps.length ?? 0;
  const done = it?.stepsDone ?? 0;
  const note = oneLine(it?.build?.pipeline?.note);
  const result = oneLine(sl.result || st?.result);
  const doing = result || note || `running step ${sl.n}`;
  const running = okIso(sl.since) ? dur(now - Date.parse(sl.since)) : '';
  const short = cut(sl.title || sl.id);
  const label = `s${sl.n}${total ? `/${total}` : ''} · ${short}`;
  const ticker = [
    label,
    `step ${sl.n}${total ? ` of ${total}` : ''}: ${oneLine(sl.stepTitle)}`,
    doing,
    running ? `running ${running}` : '',
    total ? `${done}/${total} steps done` : '',
    sl.lane === 'test' ? 'test lane' : '',
  ].filter(Boolean).join(' · ');
  return {
    slot: sl.slot, free: false, status: `step:${st?.status || 'running'}`, buildStatus: it ? `build:${it.status}` : null,
    id: sl.id, title: sl.title, step: sl.step, stepTitle: sl.stepTitle, n: sl.n, total, done, pct: total ? Math.round((done / total) * 100) : 0,
    lane: sl.lane, model: sl.model || st?.model || '', since: sl.since, startedAt: it?.startedAt ?? '', result, note, files: st?.files ?? [],
    doing, short, label, ticker, aria: `Step slot ${sl.slot}: ${sl.title}, step ${sl.n}${total ? ` of ${total}` : ''}: ${oneLine(sl.stepTitle)}`,
  };
}

/** Every slot, in order (the badges row and the dialog's grid). */
export const slotViews = (slots: StepSlot[], byId: (id: string) => Item | null | undefined, now = Date.now()) =>
  slots.map((sl) => slotView(sl, sl.empty ? null : byId(sl.id), now));
