/**
 * The RunPod app's strip: what is running and what it costs, always in sight. Drawn at the top of the app above
 * every tab (page@1 blocks), and as a badge in its title bar.
 *
 *   pods running · cost an hour · credits left        read from RunPod's API (watch.ts) once the key is on axHub
 *   "RunPod is not connected yet"                     before that: one small line, its button opens RunPod's settings
 *   "RunPod is not answering"                         the last numbers stay, marked as old, with when they were read
 *   Stop all pods                                     asks first: names the pods, says their disk is kept and costs
 *
 * The app mounts both (app.ts): `stripBlocks` above the tab row, `stripTitleBar` in the page's `titleBar` under the
 * badge piece `STRIP_BADGE`. What RunPod answered is handed in as `money` (a `StripMoney`, made by the watcher in
 * watch.ts); when the app hands none, the watcher's latest look is used (`setStripMoney`, kept in memory only).
 * Before the first look nothing is drawn, so the strip never shows a number it has not read.
 *
 * Pure apart from that one latest look in memory: no DOM, nothing stored.
 */
import type { AppPodView } from './tabs/contract';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Block = Record<string, any>;

/** The app's id, and the commands the strip's presses run (`runpod.<id>`). */
export const STRIP_PLUGIN = 'runpod';
export const STRIP_COMMANDS = Object.freeze({
  /** open RunPod's settings (the app's own command; app.ts OPEN_SETTINGS_COMMAND) */
  connect: 'connect.show',
  /** stop every pod: without `yes: true` it asks first (watch.ts → stopAllPods) */
  stopAll: 'pods.stop-all',
  /** the answer "keep them running" to the stop-all question */
  keep: 'pods.stop-all.keep',
} as const);
const cmd = (local: string) => `${STRIP_PLUGIN}.${local}`;
/** The not-connected line's button: the same words as every other way to RunPod's settings (app.ts OPEN_SETTINGS_LABEL). */
export const STRIP_SETTINGS_LABEL = 'Open RunPod settings';
const STRIP_ADDRESS = 'view:amberx-desktop/panel:runpod/strip';
const act = (id: string, label: string, local: string, args: Record<string, unknown> = {}, more: Block = {}): Block =>
  ({ id, label, command: cmd(local), ...(Object.keys(args).length ? { args } : {}), address: `${STRIP_ADDRESS}/button:${id}`, ...more });

/** One pod running on RunPod, as the strip shows it. */
export interface StripPod { id: string; name: string; perHour: number; startedAt?: string | null }

/** What RunPod answered, as the watcher keeps it (watch.ts). */
export interface StripMoney {
  /** the key on axHub: kept, none, or axHub could not say */
  key: 'kept' | 'none' | 'unknown';
  /** the last numbers RunPod gave, and when (ms); null before the first answer */
  last: { running: StripPod[]; credits: number | null; readAt: number } | null;
  /** the last look got an answer from RunPod */
  answering: boolean;
  /** why not, in plain words */
  problem?: string;
  /** the low-credits mark, US dollars (0 = no mark) */
  lowCredits: number;
  /** the stop-all question is open, naming these pods */
  asking?: { pods: string[] } | null;
  /** what the last stop all did, in plain words */
  said?: { tone: 'success' | 'warning'; text: string } | null;
}

/** What the strip is given each time the app is drawn. */
export interface StripArgs {
  /** every pod of every open tab */
  pods: readonly AppPodView[];
  narrow: boolean;
  /** what RunPod answered; none = the watcher's latest look */
  money?: StripMoney | null;
  /** the clock, ms (how old the last numbers are) */
  now?: number;
}

/** The title bar piece the strip fills (to go in plugin.json → titleBar), and the id its value goes under. */
export const STRIP_BADGE = Object.freeze({ kind: 'badge', id: 'pods', label: 'Pods', value: 'Not connected', priority: 5, command: cmd(STRIP_COMMANDS.connect) });

let latest: StripMoney | null = null;
/** The watcher's latest look, for an app that hands none (memory only; null clears it). */
export function setStripMoney(m: StripMoney | null): void { latest = m; }
export function stripMoney(): StripMoney | null { return latest; }

export const money = (n: number): string => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** How long ago, in plain words. */
export function agoWords(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${plural(m, 'minute')} ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${plural(h, 'hour')} ago` : `${plural(Math.floor(h / 24), 'day')} ago`;
}

/** The pods running and their cost an hour: RunPod's own list once read, the app's pods before that. */
function runningOf(a: StripArgs, m: StripMoney): StripPod[] {
  if (m.last) return m.last.running;
  return a.pods.filter((p) => p.state === 'running').map((p) => ({ id: `${p.tab}/${p.pod}`, name: p.label, perHour: p.pricePerHour, startedAt: p.startedAt ?? null }));
}
const isLow = (m: StripMoney) => !!(m.lowCredits > 0 && m.last && typeof m.last.credits === 'number' && m.last.credits < m.lowCredits);

/** The strip's page@1 blocks, drawn above the tab row. */
export function stripBlocks(a: StripArgs): Block[] {
  const m = a.money ?? latest;
  if (!m) return [];
  if (m.key === 'none') {
    // one small line: it leads to RunPod's settings and opens nothing by itself
    return [{ kind: 'note', id: 'strip-connect', tone: 'muted', title: 'RunPod is not connected yet', text: 'Pods running, their cost and your credits show here once it is.', actions: [act('strip-connect', STRIP_SETTINGS_LABEL, STRIP_COMMANDS.connect, {}, { hint: 'Put in your RunPod key in RunPod settings' })] }];
  }
  const now = a.now ?? Date.now();
  const old = !m.answering && !!m.last;
  const mark = old ? ' (old)' : '';
  const out: Block[] = [];
  if (!m.answering) {
    out.push({
      kind: 'note', id: 'strip-away', tone: 'warning', title: m.key === 'unknown' ? 'axHub is not answering' : 'RunPod is not answering',
      text: `${m.problem ? `${m.problem} ` : ''}${m.last ? `These are the last numbers, read ${agoWords(now - m.last.readAt)}, marked old.` : 'Nothing was read yet.'} It is tried again by itself; your pods are not touched.`,
    });
  }
  const running = runningOf(a, m);
  const perHour = running.reduce((s, p) => s + (p.perHour > 0 ? p.perHour : 0), 0);
  const credits = m.last?.credits;
  const low = isLow(m);
  out.push({
    kind: 'badges', id: 'strip', label: 'What is running and what it costs',
    items: [
      { id: 'running', label: 'Pods running', text: `${running.length}${mark}`, tone: running.length ? 'accent' : 'muted', ...(running.length ? { ticker: running.map((p) => p.name).join(', ') } : {}) },
      { id: 'per-hour', label: 'Cost an hour', text: `${money(perHour)}${mark}`, tone: perHour > 0 ? 'accent' : 'muted' },
      { id: 'credits', label: 'Credits left', text: typeof credits === 'number' ? `${money(credits)}${mark}${low ? ', low' : ''}` : 'Not read yet', tone: low ? 'warning' : typeof credits === 'number' ? 'success' : 'muted' },
    ],
  });
  if (low) out.push({ kind: 'note', id: 'strip-low', tone: 'warning', title: 'Credits are low', text: `${money(credits!)} left, under your mark of ${money(m.lowCredits)}. Add credits on RunPod, or stop pods you do not need.` });
  if (m.asking) {
    const n = m.asking.pods.length;
    out.push({
      kind: 'note', id: 'strip-ask', tone: 'danger', title: `Stop ${n === 1 ? 'this pod' : `all ${n} pods`}?`,
      text: `${m.asking.pods.join(', ')}. ${STOP_KEEPS_DISK}`,
      actions: [
        act('strip-stop-yes', n === 1 ? 'Yes, stop it' : 'Yes, stop them all', STRIP_COMMANDS.stopAll, { yes: true }, { tone: 'danger', hint: 'Stops every pod named here' }),
        act('strip-stop-keep', 'Keep them running', STRIP_COMMANDS.keep, {}, { tone: 'primary', hint: 'Nothing changes' }),
      ],
    });
  } else if (running.length) {
    out.push({ kind: 'actions', id: 'strip-acts', align: 'end', items: [act('strip-stop-all', 'Stop all pods', STRIP_COMMANDS.stopAll, {}, { tone: 'danger', hint: 'Asks first, naming every pod' })] });
  }
  if (m.said) out.push({ kind: 'note', id: 'strip-said', tone: m.said.tone, text: m.said.text });
  return out;
}

/** What Stop all says about the disk, word for word everywhere. */
export const STOP_KEEPS_DISK = 'Stopping keeps each pod\'s volume disk, so its files are still there, and that disk still costs money until it is deleted.';

/** The strip's title bar values, by piece id (`{ pods: { text, tone } }`). */
export function stripTitleBar(a: StripArgs): Record<string, unknown> {
  const m = a.money ?? latest;
  if (!m) return {};
  if (m.key === 'none') return { [STRIP_BADGE.id]: { text: 'Not connected', tone: 'muted' } };
  const running = runningOf(a, m);
  const perHour = running.reduce((s, p) => s + (p.perHour > 0 ? p.perHour : 0), 0);
  const old = !m.answering;
  const text = running.length ? `${running.length} running, ${money(perHour)} an hour` : 'None running';
  const tone = old || isLow(m) ? 'warning' : running.length ? 'accent' : 'muted';
  const why = old ? (m.key === 'unknown' ? 'axHub is not answering' : 'RunPod is not answering') : isLow(m) ? 'credits are low' : '';
  const short = `${running.length ? `${running.length} running` : 'None running'}${old ? ', old' : isLow(m) ? ', low credits' : ''}`;
  const full = why ? `${text}; ${why}` : text;
  return { [STRIP_BADGE.id]: { text: a.narrow ? short : full, tone, hint: full } };
}
