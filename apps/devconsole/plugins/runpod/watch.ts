/**
 * The RunPod watcher: looks at RunPod once a minute and keeps the strip (strip.ts) and Brett's phone told.
 *
 *   const w = createWatch({ key: rp.key, guard: rp.guard, pods, settings: ctx.settings, tell: phoneTell(ctx.run) });
 *   await w.look();                       // the key, RunPod's pods and the credits left; the strip shows it
 *   const off = w.every();                // the same every minute
 *   await stopAllPods(w, {});             // asks first: { ok: false, code: 'ask', pods, said }
 *   await stopAllPods(w, { yes: true });  // stops them all
 *
 * Warnings on his phone (through Phone Connect's `tell`, kind `note`; a missing Phone Connect is a line in the log,
 * never a failure):
 *   - a pod has run longer than the time he set (setting `podHoursMax`, hours; 0 = no warning): once per pod and
 *     run (its id and when it started make the notice's key, so Phone Connect sends it once even after a restart)
 *   - credits are low (setting `lowCredits`, US dollars; 0 = no warning): once per drop under the mark; only after
 *     the credits are back over the mark can a later drop warn again
 *
 * Stop all pods asks first: the question names every pod and says a stop keeps the volume disk, which still costs.
 * Only `yes: true` stops anything. The app's pods stop through the pod manager (so their tabs know); pods on the
 * RunPod account the app does not know of are stopped through the service's guard.
 *
 * RunPod not answering: the last numbers are kept and the strip marks them old. Nothing is stored anywhere: the key
 * and the settings are on axHub, the rest is this look, in memory.
 */
import { setStripMoney, money, STOP_KEEPS_DISK, STRIP_COMMANDS, type StripMoney, type StripPod } from './strip';
import type { Balance, Pod, RunpodResult } from './service/index';
import type { PodRow } from './pods/manager';

/** The settings the watcher reads (to go in plugin.json → settings, in the Warnings section). */
export const WATCH_SETTINGS = Object.freeze([
  Object.freeze({ key: 'podHoursMax', label: 'Warn me when a pod has run longer than', type: 'number', default: 4, min: 0, max: 720, step: 0.5, unit: 'hours', level: 'simple', section: 'Warnings', hint: 'A warning goes to your phone once for each pod that runs longer than this. 0: no warning.' }),
  Object.freeze({ key: 'lowCredits', label: 'Warn me when credits drop under', type: 'number', default: 5, min: 0, max: 10000, step: 1, unit: 'US dollars', level: 'simple', section: 'Warnings', hint: 'A warning goes to your phone once each time your RunPod credits drop under this. 0: no warning.' }),
]);
export const WATCH_DEFAULTS = Object.freeze({ podHoursMax: 4, lowCredits: 5 });
/** How often it looks, when nobody says. */
export const WATCH_EVERY_MS = 60_000;
/** The commands a later step registers (`runpod.<id>`): stop all (asks first), and the answer "keep them". */
export const STOP_ALL_COMMAND = STRIP_COMMANDS.stopAll;
export const STOP_ALL_KEEP_COMMAND = STRIP_COMMANDS.keep;

/** One warning for the phone. The same key is sent once. */
export interface PhoneNotice { key: string; title: string; body: string; kind: 'note' }
export type Tell = (n: PhoneNotice) => Promise<unknown>;

export interface WatchOptions {
  key: { has(): Promise<RunpodResult<{ has: boolean }>> };
  guard: { listPods(): Promise<RunpodResult<Pod[]>>; balance(): Promise<RunpodResult<Balance>>; stopPod(id: string): Promise<RunpodResult<Pod>> };
  /** the app's pods (pods/manager.ts) */
  pods: { overview(): { pods: PodRow[] }; stopAll(): Promise<{ stopped: PodRow[]; failed: Array<{ pod: PodRow; message: string }> }> };
  settings: { get(key: string): Promise<unknown> };
  tell: Tell;
  now?: () => number;
  log?: (line: string) => void;
  /** hand each look to the strip (default true) */
  publish?: boolean;
}

export type StopAllAnswer =
  | { ok: false; code: 'ask'; pods: string[]; said: string }
  | { ok: true; stopped: string[]; failed: Array<{ pod: string; message: string }>; said: string };

export interface Watch {
  look(): Promise<StripMoney>;
  money(): StripMoney;
  /** stop every pod; without `yes: true` it only asks */
  stopAll(args?: { yes?: unknown }): Promise<StopAllAnswer>;
  /** the answer "keep them running": the question closes, nothing stops */
  keep(): { ok: true; said: string };
  /** look every `ms` (a minute by default); answers how to stop it */
  every(ms?: number): () => void;
}

/** Phone Connect's `tell` through the shell; a missing Phone Connect answers and breaks nothing. */
export function phoneTell(run: (command: string, args: Record<string, unknown>) => Promise<unknown>, log: (l: string) => void = () => {}): Tell {
  return async (n) => {
    try { return await run('phone-connect.tell', { kind: n.kind, key: n.key, title: n.title, body: n.body }); } catch (e) {
      log(`runpod: the phone was not told (${String((e as Error)?.message ?? e)})`);
      return null;
    }
  };
}

const num = (v: unknown, d: number): number => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) && n >= 0 ? n : d; };
const hours = (h: number) => (h === 1 ? '1 hour' : `${Math.round(h * 10) / 10} hours`);
const list = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

export function createWatch(o: WatchOptions): Watch {
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => {});
  const told = new Set<string>();
  let lowArmed = true;
  let drops = 0;
  let state: StripMoney = { key: 'unknown', last: null, answering: false, lowCredits: WATCH_DEFAULTS.lowCredits, asking: null, said: null };
  const show = () => { if (o.publish !== false) setStripMoney(state); return state; };

  async function tellOnce(n: PhoneNotice) {
    if (told.has(n.key)) return;
    told.add(n.key);
    await o.tell(n);
  }

  /** the pods that would stop: the app's live ones, and RunPod's running ones it does not know of */
  function toStop(): { app: PodRow[]; other: StripPod[] } {
    const rows = o.pods.overview().pods;
    const app = rows.filter((p) => p.state === 'running' || p.state === 'starting');
    const known = new Set(rows.map((p) => p.runpodId).filter(Boolean));
    const other = (state.last?.running ?? []).filter((p) => !known.has(p.id));
    return { app, other };
  }
  const names = (s: { app: PodRow[]; other: StripPod[] }) => [...s.app.map((p) => p.label), ...s.other.map((p) => p.name)];

  async function look(): Promise<StripMoney> {
    const [hoursMax, lowMark] = await Promise.all([o.settings.get('podHoursMax'), o.settings.get('lowCredits')]).catch(() => [undefined, undefined]);
    const maxH = num(hoursMax, WATCH_DEFAULTS.podHoursMax);
    const mark = num(lowMark, WATCH_DEFAULTS.lowCredits);
    state = { ...state, lowCredits: mark };
    const k = await o.key.has().catch(() => ({ ok: false as const, code: 'failed', message: 'axHub did not answer.' }));
    if (!k.ok) { state = { ...state, key: 'unknown', answering: false, problem: 'Whether a RunPod key is kept could not be read.' }; return show(); }
    if (!k.data.has) { state = { ...state, key: 'none', last: null, answering: false, problem: undefined, asking: null }; return show(); }
    const [pods, bal] = await Promise.all([o.guard.listPods(), o.guard.balance()]);
    if (!pods.ok || !bal.ok) {
      const bad = !pods.ok ? pods : bal as Exclude<typeof bal, { ok: true }>;
      state = { ...state, key: 'kept', answering: false, problem: bad.message };
      return show();
    }
    const running: StripPod[] = pods.data.filter((p) => p.status === 'RUNNING').map((p) => ({ id: p.id, name: p.name || p.id, perHour: typeof p.cost === 'number' ? p.cost : 0, startedAt: p.startedAt ?? null }));
    const credits = typeof bal.data.balanceAmount === 'number' ? bal.data.balanceAmount : null;
    const t = now();
    state = { ...state, key: 'kept', answering: true, problem: undefined, last: { running, credits, readAt: t } };

    // a pod over its time: once per pod and run
    if (maxH > 0) {
      for (const p of running) {
        const at = p.startedAt ? Date.parse(p.startedAt) : NaN;
        if (!Number.isFinite(at) || t - at <= maxH * 3_600_000) continue;
        await tellOnce({
          kind: 'note', key: `runpod-overtime-${p.id}-${p.startedAt}`, title: `RunPod: ${p.name} has run over ${hours(maxH)}`,
          body: `${p.name} has run ${hours((t - at) / 3_600_000)} at ${money(p.perHour)} an hour. Stop it in the RunPod app if you no longer need it.`,
        });
      }
    }
    // credits low: once per drop
    if (mark > 0 && credits !== null) {
      if (credits >= mark) lowArmed = true;
      else if (lowArmed) {
        lowArmed = false; drops++;
        await tellOnce({
          kind: 'note', key: `runpod-credits-low-${t}-${drops}`, title: `RunPod credits are low: ${money(credits)} left`,
          body: `Your RunPod credits are under your mark of ${money(mark)}. ${running.length ? `${running.length} pod${running.length === 1 ? '' : 's'} running, ${money(running.reduce((s, p) => s + p.perHour, 0))} an hour.` : 'No pod is running.'} Add credits on RunPod.`,
        });
      }
    }
    return show();
  }

  async function stopAll(args: { yes?: unknown } = {}): Promise<StopAllAnswer> {
    const s = toStop();
    const all = names(s);
    if (!all.length) {
      state = { ...state, asking: null, said: { tone: 'success', text: 'No pod is running, so nothing was stopped.' } }; show();
      return { ok: true, stopped: [], failed: [], said: 'No pod is running, so nothing was stopped.' };
    }
    if (args.yes !== true) {
      state = { ...state, asking: { pods: all }, said: null }; show();
      return { ok: false, code: 'ask', pods: all, said: `Stop ${all.length === 1 ? 'this pod' : `all ${all.length} pods`}: ${list(all)}? ${STOP_KEEPS_DISK} Say yes to stop.` };
    }
    const r = await o.pods.stopAll();
    const stopped = r.stopped.map((p) => p.label);
    const failed = r.failed.map((f) => ({ pod: f.pod.label, message: f.message }));
    for (const p of s.other) {
      const res = await o.guard.stopPod(p.id);
      if (res.ok) stopped.push(p.name); else failed.push({ pod: p.name, message: res.message });
    }
    const said = failed.length
      ? `Stopped ${stopped.length ? list(stopped) : 'none'}. Not stopped: ${failed.map((f) => `${f.pod} (${f.message})`).join('; ')}. Try again in a moment.`
      : `Stopped ${list(stopped)}. ${STOP_KEEPS_DISK}`;
    log(`runpod stop all: ${stopped.length} stopped, ${failed.length} not`);
    state = { ...state, asking: null, said: { tone: failed.length ? 'warning' : 'success', text: said } }; show();
    await look().catch(() => undefined);
    return { ok: true, stopped, failed, said };
  }

  return {
    look,
    money: () => state,
    stopAll,
    keep() { state = { ...state, asking: null, said: null }; show(); return { ok: true, said: 'Nothing was stopped. Your pods keep running.' }; },
    every(ms = WATCH_EVERY_MS) {
      const t = setInterval(() => { void look().catch((e) => log(`runpod look failed: ${String((e as Error)?.message ?? e)}`)); }, Math.max(1000, ms));
      (t as { unref?: () => void }).unref?.();
      return () => clearInterval(t);
    },
  };
}

/** Stop all pods (asks first): the one door a command, a button and voice all use. Only `yes: true` stops. */
export const stopAllPods = (w: Watch, args: { yes?: unknown } = {}): Promise<StopAllAnswer> => w.stopAll(args);
