/**
 * How fast was it: the speed numbers of a build, as the Pipeline's page shows them (`screen.ts`).
 *
 * The numbers are worked out on the VPS by other parts of the pipeline and come with the state the page already gets.
 * This file only turns them into what is shown, and shows nothing when a field is missing:
 *
 *   on a build   "speed": { minutes, landed, slots, slotsBusyAvg, longestChainMinutes, longestChain: [step ids],
 *                           lost: [{ cause, minutes }] (biggest first), line: "plain words", partial }
 *   on the state "speedHistory": [{ id, title, minutes, slotsBusyAvg, landed }] (the last 20, oldest first)
 *                "slotLine": a string or null (why a slot is empty while something is queued)
 *
 *   speedOf        a build's numbers, cleaned (null when there are none)
 *   rowText        the row's short text: minutes, slots busy, the longest chain, the biggest loss
 *   pageLines      the build page's lines (facts), the biggest loss first
 *   partialMark    the mark when the numbers are not final yet
 *   chartPoints    the chart's geometry: time as bars, slots busy as a line, every one of the builds at any width
 *   sparkBars / sparkLine  the same chart drawn small as a line of text, with the framework's text block
 *   chartBlocks    the Pipeline page's chart: the small drawing and, under it, a grid of meters (what a screen reader reads)
 *   slotNote       the one line on why a slot is empty, or nothing
 *
 * Pure: no I/O, no clock, no DOM.
 */
import type { Rec } from './shared';

export const LOSS_CAUSES = Object.freeze(['waiting on another step', 'tests', 'checks', 'tries that failed', 'an empty slot'] as const);
export type LossCause = (typeof LOSS_CAUSES)[number];
export const HISTORY_MAX = 20;
export const DEFAULT_SLOTS = 6;

export interface Loss { cause: LossCause; minutes: number }
export interface Speed {
  minutes: number | null;
  landed: boolean;
  slots: number | null;
  slotsBusyAvg: number | null;
  longestChainMinutes: number | null;
  longestChain: string[];
  lost: Loss[];
  line: string;
  partial: boolean;
}
export interface HistoryItem { id: string; title: string; minutes: number | null; slotsBusyAvg: number | null; landed: boolean }

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const str = (v: unknown, cap = 300): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, cap) : '');
const s = (n: number) => (n === 1 ? '' : 's');
/** A row id the page engine takes, whatever a build is called. */
export const rowId = (...parts: Array<string | number>): string => parts.join('-').replace(/[^A-Za-z0-9._:-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 120) || 'speed';

/** Minutes as words: "under a minute", "1 minute", "42 minutes", "2 h 5 min". */
export function mins(n: number): string {
  const m = Math.round(n);
  if (m < 1) return 'under a minute';
  if (m < 120) return `${m} minute${s(m)}`;
  const h = Math.floor(m / 60);
  return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
/** The same, short, for a row and a chart: "42 min", "2 h 5 min". */
export function minsShort(n: number): string {
  const m = Math.round(n);
  if (m < 1) return '<1 min';
  if (m < 120) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
const one = (n: number): string => (Math.round(n * 10) / 10).toFixed(1);

/** A build's speed numbers, cleaned; null when the build has none (it then shows nothing). */
export function speedOf(build: unknown): Speed | null {
  const sp = isObj(build) ? build.speed : null;
  if (!isObj(sp)) return null;
  const lost: Loss[] = (Array.isArray(sp.lost) ? sp.lost : [])
    .filter((l): l is Rec => isObj(l) && (LOSS_CAUSES as readonly string[]).includes(l.cause) && num(l.minutes) !== null)
    .map((l) => ({ cause: l.cause as LossCause, minutes: l.minutes as number }))
    // they come sorted, biggest first; kept so whatever comes (a stable sort keeps their order on a tie)
    .sort((a, b) => b.minutes - a.minutes);
  const slots = num(sp.slots);
  return {
    minutes: num(sp.minutes),
    landed: sp.landed === true,
    slots: slots !== null && slots >= 1 ? Math.round(slots) : null,
    slotsBusyAvg: num(sp.slotsBusyAvg),
    longestChainMinutes: num(sp.longestChainMinutes),
    longestChain: (Array.isArray(sp.longestChain) ? sp.longestChain : []).map((x) => str(x, 40)).filter(Boolean).slice(0, 30),
    lost,
    line: str(sp.line, 400),
    partial: sp.partial === true,
  };
}

/** The numbers say nothing at all (every field missing): nothing is shown. */
export const isEmpty = (sp: Speed | null): boolean => !sp || (sp.minutes === null && sp.slotsBusyAvg === null && sp.longestChainMinutes === null && !sp.lost.length && !sp.line);

/** The mark when the numbers are not final: still running, or a part could not be measured. */
export function partialMark(sp: Speed | null): string | null {
  if (!sp || isEmpty(sp)) return null;
  if (sp.partial) return sp.landed ? 'Partial: a part of it could not be measured' : 'So far: it has not landed yet';
  if (!sp.landed) return 'So far: it has not landed yet';
  return null;
}

const busyText = (sp: Speed): string => `${one(sp.slotsBusyAvg!)}${sp.slots !== null ? ` of ${sp.slots}` : ''} slot${sp.slotsBusyAvg === 1 && sp.slots === null ? '' : 's'} busy`;
const lossWords = (l: Loss): string => `${minsShort(l.minutes)} lost to ${l.cause}`;

/** The row's short text: "42 min to landed · 1.3 of 6 slots busy · chain 18 min · 12 min lost to tests". Empty = nothing. */
export function rowText(sp: Speed | null): string {
  if (!sp || isEmpty(sp)) return '';
  const parts: string[] = [];
  if (sp.minutes !== null) parts.push(`${minsShort(sp.minutes)} ${sp.landed ? 'to landed' : 'so far'}`);
  if (sp.slotsBusyAvg !== null) parts.push(busyText(sp));
  if (sp.longestChainMinutes !== null) parts.push(`chain ${minsShort(sp.longestChainMinutes)}`);
  const big = sp.lost.find((l) => l.minutes >= 0.5);
  if (big) parts.push(lossWords(big));
  const t = parts.join(' · ');
  return sp.partial && t ? `${t} (partial)` : t;
}

/** The build page's lines, as facts: the numbers, then every loss with the biggest first, then the plain words. */
export function pageLines(sp: Speed | null): Array<{ label: string; value: string; chip?: { label: string; tone: string } }> {
  if (!sp || isEmpty(sp)) return [];
  const out: Array<{ label: string; value: string; chip?: { label: string; tone: string } }> = [];
  const mark = partialMark(sp);
  if (sp.minutes !== null) out.push({ label: sp.landed ? 'Start to landed' : 'Since it started', value: mins(sp.minutes), chip: sp.landed && !sp.partial ? { label: 'Landed', tone: 'success' } : { label: mark?.startsWith('Partial') ? 'Partial' : 'So far', tone: 'warning' } });
  if (sp.slotsBusyAvg !== null) out.push({ label: 'Slots busy on average', value: `${one(sp.slotsBusyAvg)}${sp.slots !== null ? ` of ${sp.slots}` : ''}` });
  if (sp.longestChainMinutes !== null || sp.longestChain.length) {
    const chain = sp.longestChain.length ? `${sp.longestChain.length} step${s(sp.longestChain.length)}: ${sp.longestChain.join(' → ')}` : '';
    out.push({ label: 'Longest chain', value: [sp.longestChainMinutes !== null ? mins(sp.longestChainMinutes) : '', chain].filter(Boolean).join(', ') });
  }
  for (const l of sp.lost) out.push({ label: `Lost to ${l.cause}`, value: mins(l.minutes) });
  if (!sp.lost.length && sp.minutes !== null) out.push({ label: 'Lost', value: 'Nothing measured' });
  if (sp.line) out.push({ label: 'In plain words', value: sp.line });
  if (mark) out.push({ label: 'These numbers', value: mark });
  return out;
}

/** The last builds' numbers, cleaned, oldest first, at most 20 (the newest kept). */
export function historyOf(v: unknown): HistoryItem[] {
  return (Array.isArray(v) ? v : []).filter(isObj).map((h) => ({ id: str(h.id, 80), title: str(h.title, 200) || str(h.id, 80), minutes: num(h.minutes), slotsBusyAvg: num(h.slotsBusyAvg), landed: h.landed === true }))
    .filter((h) => h.id).slice(-HISTORY_MAX);
}

export interface ChartPoints {
  width: number;
  height: number;
  maxMinutes: number;
  slots: number;
  bars: Array<{ id: string; x: number; y: number; w: number; h: number; minutes: number | null }>;
  line: Array<{ id: string; x: number; y: number; slotsBusyAvg: number | null }>;
  /** the line as an SVG path ("M x y L x y …"), gaps where a build has no number */
  path: string;
}

/** The chart's geometry in a box of `width` × `height`: one bar per build (time) and the slots-busy line over them. */
export function chartPoints(history: HistoryItem[], o: { width: number; height: number; slots?: number }): ChartPoints {
  const width = Math.max(1, o.width);
  const height = Math.max(1, o.height);
  const slots = o.slots && o.slots >= 1 ? o.slots : DEFAULT_SLOTS;
  const n = history.length;
  const maxMinutes = Math.max(1, ...history.map((h) => h.minutes ?? 0));
  const step = n ? width / n : width;
  const gap = Math.min(step * 0.2, 2);
  const bars = history.map((h, i) => {
    const hh = h.minutes === null ? 0 : (h.minutes / maxMinutes) * height;
    return { id: h.id, x: i * step + gap / 2, y: height - hh, w: Math.max(0.5, step - gap), h: hh, minutes: h.minutes };
  });
  const line = history.map((h, i) => ({ id: h.id, x: i * step + step / 2, y: h.slotsBusyAvg === null ? NaN : height - (Math.min(h.slotsBusyAvg, slots) / slots) * height, slotsBusyAvg: h.slotsBusyAvg }));
  let path = '';
  let pen = false;
  for (const p of line) {
    if (Number.isNaN(p.y)) { pen = false; continue; }
    path += `${path ? ' ' : ''}${pen ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    pen = true;
  }
  return { width, height, maxMinutes, slots, bars, line, path };
}

const BARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
const LINE = ['⎽', '⎼', '─', '⎻', '⎺'];
/** Time as bars, one character per build ("·" where a build has no number). */
export const sparkBars = (history: HistoryItem[]): string => {
  const max = Math.max(1, ...history.map((h) => h.minutes ?? 0));
  return history.map((h) => (h.minutes === null ? '·' : BARS[Math.min(BARS.length - 1, Math.round((h.minutes / max) * (BARS.length - 1)))])).join('');
};
/** Slots busy as a line, one character per build, from none to every slot. */
export const sparkLine = (history: HistoryItem[], slots = DEFAULT_SLOTS): string =>
  history.map((h) => (h.slotsBusyAvg === null ? '·' : LINE[Math.min(LINE.length - 1, Math.round((Math.min(h.slotsBusyAvg, slots) / slots) * (LINE.length - 1)))])).join('');

/** Did it get faster: the newest half against the oldest half, in words. */
export function trendWords(history: HistoryItem[]): string {
  const m = history.map((h) => h.minutes).filter((x): x is number => x !== null);
  if (m.length < 4) return '';
  const half = Math.floor(m.length / 2);
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const old = avg(m.slice(0, half));
  const nu = avg(m.slice(-half));
  const d = Math.round(nu - old);
  return Math.abs(d) < 1 ? 'About as fast as before.' : d < 0 ? `Faster: the last ${half} took ${minsShort(-d)} less on average than the ${half} before.` : `Slower: the last ${half} took ${minsShort(d)} more on average than the ${half} before.`;
}

/** The Pipeline page's chart of the last builds; nothing when there are none. */
export function chartBlocks(history: HistoryItem[], narrow: boolean, slots = DEFAULT_SLOTS): Rec[] {
  if (!history.length) return [];
  const maxM = Math.max(1, ...history.map((h) => h.minutes ?? 0));
  const trend = trendWords(history);
  const rows = history.map((h, i) => {
    const time = h.minutes === null ? { text: 'Not measured' } : { text: minsShort(h.minutes), meter: { value: Math.round(h.minutes), max: Math.round(maxM) } };
    const busy = h.slotsBusyAvg === null ? { text: 'Not measured' } : { text: `${one(h.slotsBusyAvg)} of ${slots}`, meter: { value: Math.min(h.slotsBusyAvg, slots), max: slots } };
    const landed = { chip: h.landed ? { label: 'Landed', tone: 'success' } : { label: 'Not landed', tone: 'warning' } };
    const name = { text: h.title, ...(narrow ? { sub: `${h.slotsBusyAvg === null ? 'slots busy not measured' : `${one(h.slotsBusyAvg)} of ${slots} slots busy`} · ${h.landed ? 'landed' : 'not landed'}` } : {}) };
    return { id: rowId('speed', i, h.id), cells: narrow ? [name, time] : [name, time, busy, landed] };
  });
  return [
    { kind: 'text', id: 'speed-bars', mono: true, text: `Time      ${sparkBars(history)}` },
    { kind: 'text', id: 'speed-line', mono: true, text: `Slots     ${sparkLine(history, slots)}` },
    { kind: 'text', id: 'speed-key', tone: 'muted', text: `Oldest on the left, newest on the right. Bars: minutes from start to landed (the longest ${minsShort(maxM)}). Line: slots busy on average, out of ${slots}.${trend ? ` ${trend}` : ''}` },
    {
      kind: 'grid', id: 'speed-history', label: `The last ${history.length} build${s(history.length)}, oldest first`,
      columns: narrow
        ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'time', label: 'Time', size: 'narrow' }]
        : [{ id: 'build', label: 'Build', size: 'main' }, { id: 'time', label: 'Start to landed', size: 'wide' }, { id: 'busy', label: 'Slots busy', size: 'wide' }, { id: 'landed', label: 'Landed', size: 'narrow' }],
      rows,
    },
  ];
}

/** Why a slot is empty while something is queued, in one line; nothing when the host says nothing. */
export function slotNote(slotLine: unknown): Rec | null {
  const t = str(slotLine, 400);
  return t ? { kind: 'note', id: 'slot-empty', tone: 'muted', title: 'A slot is empty', text: t } : null;
}

/** The build's speed section for its page (the opened row): the lines, or nothing. */
export function buildSpeedBlocks(build: unknown): Rec[] {
  const sp = speedOf(build);
  const lines = pageLines(sp);
  return lines.length ? [{ kind: 'facts', id: 'speed', items: lines }] : [];
}
