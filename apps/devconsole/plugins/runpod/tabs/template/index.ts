/**
 * {{PLUGIN_ID}}: a tab of the RunPod app (runpod-tab@1), made by `create-tab-plugin.mjs`.
 *
 * It is an AmberX plugin like any other (amberx-plugin@1): everything it adds is in plugin.json, and this file only
 * supplies what each command runs. What makes it a tab is four commands the RunPod app runs:
 *
 *   tab          what a tab of it needs (`manifest()` below): its pods, and how long one may sit idle
 *   tab.screen   the page of one open tab, as data (page@1)
 *   tab.open     a tab of it was opened: it is given the tab's id and its key to the pods
 *   tab.close    that tab was closed
 *
 * Its pods. It never talks to RunPod and holds no RunPod key. The app starts and stops its pods, knows their price,
 * time and logs, stops one that sits idle, and asks for the yes. This file asks the app through the shell
 * (`pods()` below), with the key the app gave it. The key opens this plugin's pods only, and is kept in memory.
 *
 * It imports nothing from outside its folder and stores nothing by itself: what it needs comes from `ctx`.
 * The rules: framework/core/AMBERX-PLUGIN-CONTRACT.md and the RunPod app's tabs/contract.ts.
 */

const PLUGIN = '{{PLUGIN_ID}}';
/** The app the tab is in. */
const APP = 'runpod';
/** Its one pod. A tab may ask for several, or for none: the list in `manifest()` is all there is to change. */
const POD = 'main';

type Args = Record<string, unknown>;
type Answer = { ok: boolean; [k: string]: unknown };
type Ctx = {
  id: string;
  engines: { get(name: string): any };
  settings: { get(key: string): Promise<unknown> };
  run(command: string, args?: Args): Promise<Answer>;
};

/** The key to its pods, by open tab. In memory only: the app gives it again when it opens the tab again. */
const keys = new Map<string, string>();

const words = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** What a tab of it needs. Change the pod here: GPU or CPU, memory, disk, template, ports. */
async function manifest(ctx: Ctx) {
  const idle = Number(await ctx.settings.get('idleMinutes'));
  return {
    $axf: 'runpod-tab@1',
    plugin: ctx.id,
    label: '{{PLUGIN_NAME}}',
    description: '{{PLUGIN_DESCRIPTION}}',
    icon: '{{PLUGIN_ICON}}',
    idleMinutes: Number.isInteger(idle) && idle >= 1 && idle <= 1440 ? idle : 10,
    pods: [
      { id: POD, label: '{{PLUGIN_NAME}} pod', compute: 'cpu', cores: 2, memoryGb: 4, diskGb: 10, template: 'runpod/base:0.6.2-cpu', ports: [{ port: 8000, kind: 'http', label: 'Its page' }] },
    ],
    screen: 'tab.screen',
  };
}

/** Its own pods, asked of the app with the tab's key. Every call answers `{ ok, … }`; it never throws. */
function pods(ctx: Ctx, tab: string) {
  const ask = async (call: string): Promise<Answer> => {
    const key = keys.get(tab);
    if (!key) return { ok: false, code: 'not_available', message: 'This tab is not open in RunPod.' };
    const r = await ctx.run(`${APP}.pod.${call}`, { key, tab, pod: POD });
    if (!r.ok) return { ok: false, code: 'not_available', message: words(r.message) || 'RunPod is not available.' };
    return r.answer && typeof r.answer === 'object' ? (r.answer as Answer) : { ok: false, code: 'not_available', message: 'RunPod did not answer.' };
  };
  return { start: () => ask('start'), stop: () => ask('stop'), price: () => ask('price'), time: () => ask('time'), used: () => ask('used') };
}

const minutes = (seconds: unknown): string => {
  const m = Math.max(0, Math.round(Number(seconds) / 60));
  return `${m} minute${m === 1 ? '' : 's'}`;
};

export const commands = {
  tab: async (_args: Args, ctx: Ctx) => ({ manifest: await manifest(ctx) }),

  'tab.open': async (args: Args) => {
    const tab = words(args.tab);
    const key = words(args.key);
    if (!tab || !key) return { opened: false, said: 'A tab is opened with its id and its key.' };
    keys.set(tab, key);
    return { opened: true, tab };
  },

  'tab.close': async (args: Args) => {
    const tab = words(args.tab);
    return { closed: keys.delete(tab), tab };
  },

  /** The page of one open tab, as data. Every press on it is one of this plugin's commands. */
  'tab.screen': async (args: Args, ctx: Ctx) => {
    const page = ctx.engines.get('page');
    const tab = words(args.tab);
    const base = { $axf: page.PAGE_CONTRACT, kind: page.PAGE_KIND, screen: PLUGIN, title: '{{PLUGIN_NAME}}', address: `view:${PLUGIN}`, narrow: page.pageNarrow(Number(args.width)) };
    if (!keys.has(tab)) {
      return { ...base, blocks: [{ kind: 'state', id: 'closed', state: 'away', title: 'This tab is not open', text: 'Open it from RunPod: Add tab, then {{PLUGIN_NAME}}.', actions: [{ id: 'open', label: 'Open in RunPod', command: `${PLUGIN}.open`, tone: 'primary' }] }], said: 'This tab is not open.' };
    }
    const mine = pods(ctx, tab);
    const [price, time] = await Promise.all([mine.price(), mine.time()]);
    if (!price.ok || !time.ok) {
      const why = words(price.ok ? time.message : price.message) || 'Its pod could not be reached.';
      return { ...base, blocks: [{ kind: 'state', id: 'unreachable', state: 'error', title: 'Its pod could not be reached', text: `${why} RunPod may be busy or turned off. Open the tab again in a moment.` }], said: why };
    }
    const running = time.startedAt !== null;
    const state = running ? 'Running' : 'Stopped';
    return {
      ...base,
      ...(running ? { refresh: 30 } : {}),
      blocks: [
        {
          kind: 'head', id: 'head', title: '{{PLUGIN_NAME}}', text: running ? `Its pod is running. It stops after ${minutes(Number(time.idleMinutes) * 60)} with nothing to do.` : 'Its pod is stopped and costs nothing.',
          actions: running
            ? [{ id: 'stop', label: 'Stop the pod', command: `${PLUGIN}.pod.stop`, args: { tab }, hint: 'Stops its pod, so it stops costing.' }]
            : [{ id: 'start', label: 'Start the pod', command: `${PLUGIN}.pod.start`, args: { tab }, tone: 'primary', hint: `Asks to start its pod, at $${Number(price.pricePerHour).toFixed(2)} an hour. It starts after a yes.` }],
        },
        {
          kind: 'facts', id: 'pod', title: 'Its pod',
          items: [
            { label: 'Pod', value: state },
            { label: 'Price', value: `$${Number(price.pricePerHour).toFixed(2)} an hour` },
            { label: 'Spent since it started', value: `$${Number(price.spent).toFixed(2)}` },
            { label: 'Running for', value: running ? minutes(time.runningSeconds) : 'Not running' },
            { label: 'Stops if idle in', value: running ? minutes(time.stopsInSeconds) : 'Not running' },
          ],
        },
      ],
      said: `${state}. $${Number(price.pricePerHour).toFixed(2)} an hour.`,
    };
  },

  'pod.start': async (args: Args, ctx: Ctx) => {
    const r = await pods(ctx, words(args.tab)).start();
    if (r.ok) return { started: true, said: 'Its pod is running.' };
    return { started: false, waiting: r.code === 'needs_yes', said: words(r.message) || 'Its pod could not be started.' };
  },

  'pod.stop': async (args: Args, ctx: Ctx) => {
    const r = await pods(ctx, words(args.tab)).stop();
    return r.ok ? { stopped: true, said: 'Its pod is stopped.' } : { stopped: false, said: words(r.message) || 'Its pod could not be stopped.' };
  },

  /** Its page when it is opened on its own, from the desktop: it lives in a RunPod tab, and says how to get there. */
  screen: async (args: Args, ctx: Ctx) => {
    const page = ctx.engines.get('page');
    return {
      $axf: page.PAGE_CONTRACT, kind: page.PAGE_KIND, screen: PLUGIN, title: '{{PLUGIN_NAME}}', address: `view:${PLUGIN}`, narrow: page.pageNarrow(Number(args.width)),
      blocks: [{ kind: 'state', id: 'lives-in-runpod', state: 'away', title: '{{PLUGIN_NAME}} opens in a RunPod tab', text: 'Each tab has its own pod. Open as many as you want.', actions: [{ id: 'open', label: 'Open in RunPod', command: `${PLUGIN}.open`, tone: 'primary' }] }],
      said: '{{PLUGIN_NAME}} opens in a RunPod tab.',
    };
  },

  /** Open a new tab of it in the RunPod app. */
  open: async (_args: Args, ctx: Ctx) => {
    const r = await ctx.run(`${APP}.tab.add`, { plugin: ctx.id });
    if (r.ok) return { opened: true, ...(typeof r.tab === 'string' ? { tab: r.tab } : {}), said: 'Opened in a new RunPod tab.' };
    return { opened: false, said: r.code === 'not_available' ? 'RunPod is not installed, so there is no tab to open it in.' : words(r.message) || 'RunPod could not open the tab.' };
  },
};
