/**
 * runpod-builds: the Builds tab of the RunPod app (runpod-tab@1), made with `create-tab-plugin.mjs`. It only watches.
 *
 * Brett, Dec 31 2026: "Builds are really controlled from the console. The plugin, all it needs to do is monitor the
 * slots." So it shows each build slot (free, or the step in it, its build, how long it has run, RunPod or VPS), the
 * build pods (how many, how busy, the price an hour, what they cost today) and which side the console's switch is on.
 * Nothing here starts, stops or queues a build, and nothing changes the switch: builds are run from the console.
 *
 * It is an AmberX plugin like any other (amberx-plugin@1): everything it adds is in plugin.json, and this file only
 * supplies what each command runs. Its tab needs no pod of its own (`pods: []`). It reads Build Studio through the
 * shell, with Build Studio's read commands only (`WATCH_CALLS` in screen.ts); a tap shows something in Build Studio
 * with a read command (`OPEN_CALLS`). With Build Studio missing it says so, and nothing breaks.
 *
 * It imports nothing from outside its folder and stores nothing: its one setting is kept by the shell on axHub, and
 * the open tabs are known in memory only (the app tells it again when it opens a tab again).
 */
import { OPEN_CALLS, WATCH_CALLS, lookPage, lookSaid, readLook, type BuildsLook, type SlotLook } from './screen';

/** The app the tab is in. */
const APP = 'runpod';

type Args = Record<string, unknown>;
type Answer = { ok: boolean; [k: string]: unknown };
type Ctx = {
  id: string;
  engines: { get(name: string): any };
  settings: { get(key: string): Promise<unknown> };
  run(command: string, args?: Args): Promise<Answer>;
};

/** The open tabs of it. In memory only. It is given no key it uses: it has no pod. */
const tabs = new Set<string>();

const words = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** A command through the shell that never throws: a missing plugin answers `not_available`. */
const ask = async (ctx: Ctx, command: string, args: Args = {}): Promise<Answer> => {
  try { return await ctx.run(command, args); } catch (e) { return { ok: false, code: 'failed', message: e instanceof Error ? e.message : String(e) }; }
};

/** What it sees now: three reads of Build Studio, side by side. */
async function look(ctx: Ctx): Promise<BuildsLook> {
  const [slots, running, sw] = await Promise.all([ask(ctx, WATCH_CALLS.slots), ask(ctx, WATCH_CALLS.running), ask(ctx, WATCH_CALLS.switch)]);
  return readLook({ slots, running, switch: sw }, Date.now());
}

const refreshOf = async (ctx: Ctx): Promise<number> => {
  const n = Number(await ctx.settings.get('refreshSeconds'));
  return Number.isInteger(n) && n >= 2 && n <= 60 ? n : 10;
};

/** What a tab of it needs: no pod at all. */
const manifest = (ctx: Ctx) => ({
  $axf: 'runpod-tab@1',
  plugin: ctx.id,
  label: 'Builds',
  description: 'Watches the build slots: what runs in each and where, the build pods, and which side the switch is on. Needs no pod.',
  icon: 'build-studio',
  pods: [],
  screen: 'tab.screen',
});

const page = async (args: Args, ctx: Ctx) => lookPage(ctx.engines.get('page'), await look(ctx), { width: Number(args.width), refresh: await refreshOf(ctx) });

/** Show something in Build Studio: the read command first, then its window. */
async function showInStudio(ctx: Ctx, command: string, args: Args, done: string): Promise<{ shown: boolean; said: string }> {
  const r = await ask(ctx, command, args);
  if (!r.ok) {
    return { shown: false, said: r.code === 'not_available' ? 'Build Studio is not installed, so there is nothing to open.' : words(r.message) || 'Build Studio could not show it.' };
  }
  await ask(ctx, OPEN_CALLS.app, { app: 'build-studio' });
  return { shown: true, said: done };
}

/** The slot a build.open means: by its number, else by the build's id or words of its title. */
function slotFor(l: BuildsLook, args: Args): SlotLook | null {
  const busy = l.slots.filter((x) => !x.free);
  const said = words(args.words);
  const n = Math.trunc(Number(args.slot ?? said.match(/^\d+$/)?.[0]));
  if (n) return l.slots.find((x) => x.slot === n) ?? null;
  const id = words(args.id) || said;
  if (!id) return null;
  const low = id.toLowerCase();
  return busy.find((x) => x.build === id) ?? busy.find((x) => x.title.toLowerCase().includes(low)) ?? null;
}

export const commands = {
  tab: async (_args: Args, ctx: Ctx) => ({ manifest: manifest(ctx) }),

  'tab.open': async (args: Args) => {
    const tab = words(args.tab);
    if (!tab) return { opened: false, said: 'A tab is opened with its id.' };
    tabs.add(tab);
    return { opened: true, tab };
  },

  'tab.close': async (args: Args) => {
    const tab = words(args.tab);
    return { closed: tabs.delete(tab), tab };
  },

  /** The page of one open tab: the same live page wherever it is drawn. */
  'tab.screen': page,

  /** Its page when it is opened on its own, from the desktop: the same page. */
  screen: page,

  /** What is in the slots, said out (by voice). */
  slots: async (_args: Args, ctx: Ctx) => {
    const l = await look(ctx);
    const busy = l.slots.filter((x) => !x.free);
    return { look: l, said: `${lookSaid(l)}${busy.length ? ` ${busy.map((x) => `Slot ${x.slot}: step ${x.n} of ${x.title}, on ${x.where === 'runpod' ? 'RunPod' : 'the VPS'}.`).join(' ')}` : ''}` };
  },

  /** A tap on a busy slot: its build in Build Studio. Only shows it. */
  'build.open': async (args: Args, ctx: Ctx) => {
    const l = await look(ctx);
    const x = slotFor(l, args);
    if (x?.free) return { shown: false, said: `Slot ${x.slot} is free: there is no build in it.` };
    const id = x?.build || words(args.id) || words(args.words);
    if (!id) return { shown: false, said: 'Say which build: its slot\'s number, or its name.' };
    const r = await showInStudio(ctx, OPEN_CALLS.build, { id, ...(x?.step ? { step: x.step } : {}) }, `Build Studio shows ${x?.title ?? id}.`);
    return { ...r, build: id };
  },

  /** A tap on the switch's state: the switch in Build Studio (Settings, Pipeline). Only shows it. */
  'switch.open': async (_args: Args, ctx: Ctx) => showInStudio(ctx, OPEN_CALLS.switch, {}, 'Build Studio shows the switch: Settings, Pipeline.'),

  /** Open a new tab of it in the RunPod app. */
  open: async (_args: Args, ctx: Ctx) => {
    const r = await ask(ctx, `${APP}.tab.add`, { plugin: ctx.id });
    if (r.ok) return { opened: true, ...(typeof r.tab === 'string' ? { tab: r.tab } : {}), said: 'Opened in a new RunPod tab.' };
    return { opened: false, said: r.code === 'not_available' ? 'RunPod is not installed, so there is no tab to open it in.' : words(r.message) || 'RunPod could not open the tab.' };
  },
};

