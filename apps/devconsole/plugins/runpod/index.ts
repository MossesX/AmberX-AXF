/**
 * RunPod (amberx-plugin@1): a desktop app of its own, with as many tabs as Brett wants, each one a plugin with its
 * own pod, all open and running at once. Made for a phone first.
 *
 * This file is the commands and nothing else: what the app is (the tabs, the page) is `app.ts`; the tab plugins'
 * contract and the Add tab list are `tabs/`; the pods are `pods/manager.ts` (kept in the `pods` table); RunPod
 * itself is reached only through `service/` (the key on axHub, every cost asked first); Connect is `connect.ts`.
 *
 * Every press on its page is one of these commands, so it works the same by a tap, by voice from the phone, by REST
 * and by MCP. Its settings page is made by the framework from plugin.json (the key, the most per hour).
 *
 * It stores nothing by itself: the open tabs, the pods and the questions waiting for a yes are rows of its own
 * tables on axHub, the key and the limit are its settings on axHub. It imports nothing from outside its folder but
 * the framework's contract types and page engine.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { createRunpodApp, tableTabStore, type RunpodApp } from './app';
import { createConnect, type Connect } from './connect';
import { createPodManager, type PodManager } from './pods/manager';
import { createPodStore } from './pods/store';
import { createRunpodService } from './service';
import { BROKER_CALLS, createBrokerDoor, type BrokerCall, type BrokerDoor } from './tabs/contract';
import { createTabRegistry, type TabRegistry } from './tabs/registry';
import { PODS_TAB_MANIFEST, createPodsTab, type PodsTab } from './tabs/pods';
import { claudeThroughShell, createPodPicker } from './newpod/picker';
import { createNewPodScreen } from './newpod/screen';
import { T_SETUPS, createSetups } from './newpod/setups';
import { POWER_TAB_MANIFEST, createPowerTab, powerBuyer, powerSlotStore, powerSources, type PowerTab } from './tabs/power';
import { createUsageStore } from './power/usage-store';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Args = Record<string, unknown>;
type Rec = Record<string, any>;

const PLUGIN = 'runpod';

interface Parts { app: RunpodApp; connect: Connect; pods: PodManager; door: BrokerDoor; registry: TabRegistry; podsTab: PodsTab; powerTab: PowerTab; loaded: Promise<unknown> }
const parts = new WeakMap<PluginContext, Parts>();
const clocks = new Set<() => void>();

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function partsOf(ctx: PluginContext): Parts {
  let p = parts.get(ctx);
  if (p) return p;
  const service = createRunpodService({ settings: ctx.settings as any, asks: ctx.table('asks') });
  const pods = createPodManager({ guard: service.guard, store: createPodStore(ctx) });
  const door = createBrokerDoor(pods);
  const registry = createTabRegistry({ run: ctx.run as any, self: ctx.id });
  const connect = createConnect({ service, id: ctx.id });
  const app = createRunpodApp({
    id: ctx.id, run: ctx.run as any, registry, pods, door, connect, store: tableTabStore(ctx.table('tabs')),
    hasKey: async () => { const r = await service.key.has(); return r.ok ? r.data.has : null; },
  });
  // the built-in Pods tab: every pod of every tab, on the same manager (tabs/pods.ts)
  // New pod from plain words (newpod/): Claude's pick on Brett's subscription, checked against RunPod's list
  const picker = createPodPicker({ guard: service.guard, claude: claudeThroughShell(ctx.run as any) });
  const newPod = createNewPodScreen({ id: ctx.id, picker, setups: createSetups({ table: () => ctx.table(T_SETUPS) }), made: () => pods.refresh() });
  const podsTab = createPodsTab({ id: ctx.id, pods, addTab: () => app.adding(), newPod });
  // the built-in Power tab: everything he has, the slot limit worked out from it, what buying more would give
  const usage = createUsageStore(ctx);
  const powerTab = createPowerTab({
    id: ctx.id, sources: powerSources({ guard: service.guard, usage, run: ctx.run as any }),
    slots: powerSlotStore(ctx.table('power-state')), buyer: powerBuyer(service.guard),
  });
  // the pods first (what the store keeps), then the tabs that were open
  const loaded = pods.load().then(() => app.load()).catch(() => undefined);
  p = { app, connect, pods, door, registry, podsTab, powerTab, loaded };
  parts.set(ctx, p);
  return p;
}
const ready = async (ctx: PluginContext): Promise<Parts> => { const p = partsOf(ctx); await p.loaded; return p; };

/** An answer of the app: a "no" goes back as the shell's failure, with its plain words. */
const answered = (r: { ok: boolean; said: string; code?: string; [k: string]: unknown }): Rec => {
  if (!r.ok) throw fail(r.code ?? 'failed', r.said);
  const { ok: _ok, ...rest } = r;
  return { screen: PLUGIN, ...rest };
};

/** The plugin a spoken name means ("a chat tab" → the plugin whose Add tab name is Chat). */
function pluginOf(p: Parts, args: Args): string {
  const given = str(args.plugin, 80);
  if (given) return given;
  const w = norm(str(args.words, 80)).replace(/^(?:a|an|the)\s+/, '').replace(/\s+tab$/, '');
  if (!w) return '';
  const list = p.registry.addTab();
  return (list.find((e) => norm(e.label) === w) ?? list.find((e) => norm(e.label).startsWith(w)) ?? list.find((e) => e.plugin === w.replace(/ /g, '-')))?.plugin ?? w.replace(/ /g, '-');
}
const tabOf = (args: Args) => str(args.tab ?? args.words, 120);

const connectRun = (name: string): PluginRun => async (args, ctx) => {
  const p = await ready(ctx);
  if (name === 'connect.show') p.app.connect();
  const r = await p.connect.run(name, args);
  if (!r.ok && r.code !== 'wrong_key' && r.code !== 'not_answering' && r.code !== 'rate_limited' && r.code !== 'invalid' && r.code !== 'no_key') throw fail(r.code ?? 'failed', r.said);
  // a key that was refused is an answer on the screen (the note says why), not a broken command
  const { ok, ...rest } = r;
  return { screen: PLUGIN, ...rest, done: ok };
};

const broker = (call: BrokerCall): PluginRun => async (args, ctx) => {
  const p = await ready(ctx);
  return { answer: await p.door.run(call, args) };
};

/** A command of the Pods tab: a "no" goes back as the shell's failure, with its plain words. */
const podsRun = (name: string): PluginRun => async (args, ctx) => {
  const r = await (await ready(ctx)).podsTab.run(name, args);
  if (!r.ok) throw fail(r.code ?? 'failed', r.said);
  const { ok: _ok, ...rest } = r;
  return { screen: PLUGIN, ...rest };
};

/** A command of the Power tab: a "no" goes back as the shell's failure, with its plain words. */
const powerRun = (name: string): PluginRun => async (args, ctx) => {
  const r = await (await ready(ctx)).powerTab.run(name, args);
  if (!r.ok) throw fail(r.code ?? 'failed', r.said);
  const { ok: _ok, ...rest } = r;
  return { screen: PLUGIN, ...rest };
};

const own: Record<string, PluginRun> = {
  screen: async (args, ctx) => (await ready(ctx)).app.screen({ width: Number(args.width) || undefined }),

  open: async (_args, ctx) => {
    const p = await ready(ctx);
    const r = (await ctx.run('amberx.open', { app: ctx.id })) as Rec;
    if (r && r.ok === false) throw fail(String(r.code ?? 'failed'), String(r.message ?? 'RunPod could not be opened.'));
    const tabs = p.app.tabs();
    return { screen: PLUGIN, tabs: tabs.length, said: tabs.length ? `RunPod is open, on ${tabs.find((t) => t.inView)?.label ?? tabs[0]!.label}.` : 'RunPod is open. No tabs yet: say "add tab".' };
  },

  tabs: async (_args, ctx) => {
    const p = await ready(ctx);
    const tabs = p.app.tabs();
    return { screen: PLUGIN, tabs, said: tabs.length ? `${tabs.length} tab${tabs.length === 1 ? '' : 's'}: ${tabs.map((t) => t.label).join(', ')}.` : 'No tabs are open.' };
  },

  'tab.show': async (args, ctx) => answered(await (await ready(ctx)).app.show(tabOf(args))),
  'tab.adding': async (_args, ctx) => answered(await (await ready(ctx)).app.adding()),
  'tab.add': async (args, ctx) => {
    const p = await ready(ctx);
    const r = answered(await p.app.add(pluginOf(p, args)));
    ctx.emit('tab.opened', { tab: r.tab });
    return r;
  },
  'tab.close': async (args, ctx) => {
    const p = await ready(ctx);
    const r = answered(await p.app.close(tabOf(args), { confirm: args.confirm === true || args.yes === true, stop: args.stop === true }));
    if (r.closed) ctx.emit('tab.closed', { tab: r.closed, stopped: r.stopped });
    return r;
  },
  'tab.close.stop': async (args, ctx) => {
    const p = await ready(ctx);
    const r = answered(await p.app.close(tabOf(args) || p.app.current(), { confirm: true, stop: true }));
    if (r.closed) ctx.emit('tab.closed', { tab: r.closed, stopped: r.stopped });
    return r;
  },
  'tab.keep': async (_args, ctx) => answered((await ready(ctx)).app.keep()),
  'tab.find': async (_args, ctx) => answered(await (await ready(ctx)).app.find()),
  'tab.hello': async (args, ctx) => {
    const p = partsOf(ctx);
    const ok = p.registry.hello(str(args.plugin, 80));
    if (!ok) throw fail('invalid', 'A tab plugin says hello with its own id.');
    return { heard: true, said: 'RunPod will ask it on the next look.' };
  },

  ...Object.fromEntries(BROKER_CALLS.map((c) => [`pod.${c}`, broker(c)])),
  ...Object.fromEntries(PODS_TAB_MANIFEST.map((c) => [c.id, podsRun(c.id)])),
  ...Object.fromEntries(POWER_TAB_MANIFEST.map((c) => [c.id, powerRun(c.id)])),
  ...Object.fromEntries(['connect.show', 'connect.save', 'connect.test', 'connect.replace', 'connect.remove', 'connect.limit', 'connect.close'].map((n) => [n, connectRun(n)])),
};

export const commands: PluginModule['commands'] = own;

/** The idle stop: every minute, pods that sat idle longer than their tab allows are stopped. */
export function start(ctx: PluginContext): void {
  const p = partsOf(ctx);
  void p.loaded.then(() => { clocks.add(p.pods.every()); });
}

export function stop(): void {
  for (const off of clocks) { try { off(); } catch { /* already stopped */ } }
  clocks.clear();
}
