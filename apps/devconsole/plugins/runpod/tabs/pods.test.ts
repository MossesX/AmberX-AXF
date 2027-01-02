/**
 * The built-in Pods tab (`pods.ts`). Made-up answers only: a made-up RunPod behind the real guard
 * (`service/guard.ts`) and the real pod manager (`pods/manager.ts`) on a table held in memory, a made-up clock.
 * Nothing here reaches RunPod.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/tabs/pods.test.ts
 *
 * Fails when:
 *   - no pods does not say so with the way on (Add tab)
 *   - the pods of two plugins are not all listed with name, what each is for, state word, time, price, cost so far
 *   - a pod does not open in place with its details and its log
 *   - Start, Stop, Restart, Change or Delete does not do what it says, or shows where it does not work
 *   - a start, a bigger disk or a delete reaches RunPod without Brett's yes, or its dialog does not wait
 *   - the delete dialog does not say what will be lost; Stop does not say the disk is kept and still costs
 *   - a technical word has no plain line under it
 *   - at phone width the page would scroll sideways (too many columns, long unbroken cells, fixed sizes)
 *   - RunPod not answering breaks the tab instead of saying so
 *   - changing tabs stops a pod or resets the tab; a press is not a registered command of the app
 *   - the 'New pod' place is missing from the toolbar
 *   - through the real shell with a made-up RunPod and a made-up Claude: a pod made from New pod is not in the Pods
 *     tab (running, with its price), cannot be stopped there, or is gone after a reload; a press on the Pods tab or
 *     the New pod dialog runs nothing
 */
import { createGuard, type RunpodGuard } from '../service/index';
import type { CpuType, GpuType, LogLine, Pod, RunpodClient, RunpodResult } from '../service/client';
import type { RunpodKeyStore } from '../service/keystore';
import type { PluginTable } from '../../../../../framework/core/amberx-plugin-contract';
import { pageActions, pageProblems, type PageDoc } from '../../../../../framework/core/engines/page';
import { TAB_FRAME, createBrokerDoor, type TabManifest } from './contract';
import { createPodManager, type PodManager } from '../pods/manager';
import { createPodStore } from '../pods/store';
import { createRunpodApp, memoryTabStore } from '../app';
import { BUILTIN_TABS } from './builtin';
import * as podsTab from './pods';
import { PODS_PLAIN, PODS_TAB_COMMANDS, PODS_TAB_MANIFEST, createPodsTab, podActionsOf, runningFor } from './pods';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};

/* ---------------------------------------------------------------- a made-up RunPod */

const GPUS: GpuType[] = [
  { id: 'NVIDIA RTX 4090', name: 'RTX 4090', memory: 24, secure: true, community: true, price: { secure: 0.5, community: 0.34 }, maxCount: 8, availability: 'HIGH' },
];
const CPUS: CpuType[] = [
  { id: 'cpu3g', name: 'General', group: 'cpu3', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 4, price: { securePerVcpu: 0.04 }, availability: 'HIGH' },
];

function fakeRunpod() {
  const pods = new Map<string, Pod>();
  const calls: string[] = [];
  let down = false;
  let n = 0;
  const off = (): RunpodResult<never> => ({ ok: false, code: 'not_answering', message: 'RunPod is not answering right now. Try again in a minute.' });
  const gone = (): RunpodResult<never> => ({ ok: false, code: 'not_found', message: 'RunPod has no such thing.' });
  const at = <T>(fn: () => RunpodResult<T>) => async (): Promise<RunpodResult<T>> => (down ? off() : fn());
  const priceOf = (p: Pod) => (p.gpu ? 0.5 * (p.gpu.count ?? 1) : 0.04 * p.cpu!.vcpuCount);
  const act = (id: string, status: Pod['status'], word: string) => (down ? off() : (() => {
    calls.push(`${word} ${id}`);
    const p = pods.get(id); if (!p) return gone();
    p.status = status;
    return { ok: true as const, data: { ...p } };
  })());
  const client: RunpodClient = {
    listPods: at(() => ({ ok: true, data: [...pods.values()].map((p) => ({ ...p })) })),
    getPod: async (id) => (down ? off() : pods.has(id) ? { ok: true, data: { ...pods.get(id)! } } : gone()),
    createPod: async (input) => {
      if (down) return off();
      calls.push(`create ${input.name}`);
      const p: Pod = { id: `pod${++n}abc`, name: input.name, status: 'RUNNING', gpu: input.gpu ?? null, cpu: input.cpu ?? null, disk: input.disk, cloud: 'SECURE' };
      p.cost = priceOf(p);
      pods.set(p.id, p);
      return { ok: true, data: { ...p } };
    },
    updatePod: async (id, input) => { if (down) return off(); calls.push(`update ${id}`); const p = pods.get(id); if (!p) return gone(); Object.assign(p, input); return { ok: true, data: { ...p } }; },
    startPod: async (id) => act(id, 'RUNNING', 'start'),
    stopPod: async (id) => act(id, 'EXITED', 'stop'),
    restartPod: async (id) => act(id, 'RUNNING', 'restart'),
    deletePod: async (id) => { if (down) return off(); calls.push(`delete ${id}`); if (!pods.delete(id)) return gone(); return { ok: true, data: { id, deleted: true } }; },
    podLogs: async (id) => (down ? off() : pods.has(id) ? { ok: true, data: [{ source: 'container', line: `hello from ${id}`, ts: '2027-01-02T10:00:00Z' } as LogLine] } : gone()),
    gpuTypes: at(() => ({ ok: true, data: GPUS })),
    cpuTypes: at(() => ({ ok: true, data: CPUS })),
    dataCenter: at(() => ({ ok: true, data: { id: 'EU-RO-1', name: 'Romania' } })),
    templates: at(() => ({ ok: true, data: [] })),
    volumes: at(() => ({ ok: true, data: [] })),
    createVolume: async () => off(),
    updateVolume: async () => off(),
    deleteVolume: async () => off(),
    balance: at(() => ({ ok: true, data: { balanceAmount: 10, billingMode: 'PREPAID' as const } })),
    limits: at(() => ({ ok: true, data: { spendRate: { limit: null, current: 0 } } })),
    spending: at(() => ({ ok: true, data: { records: [], total: 0 } })),
  };
  return { client, pods, calls, setDown: (v: boolean) => { down = v; } };
}

function memoryTable(): PluginTable {
  const rows = new Map<string, unknown>();
  return {
    get: async (r) => (rows.has(r) ? JSON.parse(JSON.stringify(rows.get(r))) : null),
    put: async (r, d) => { rows.set(r, JSON.parse(JSON.stringify(d))); },
    delete: async (r) => { rows.delete(r); },
    rows: async () => [...rows.keys()],
  };
}

function world() {
  let clock = Date.parse('2027-01-02T09:00:00Z');
  const rp = fakeRunpod();
  const settings = new Map<string, unknown>([['maxPerHour', 5]]);
  const guard: RunpodGuard = createGuard({
    keystore: {} as RunpodKeyStore, client: rp.client, now: () => clock,
    settings: { get: async (k) => settings.get(k) ?? null, set: async (k, v) => { settings.set(k, v); return v; }, reset: async () => { settings.clear(); } },
  });
  const table = memoryTable();
  const m: PodManager = createPodManager({ guard, store: createPodStore({ table: () => table }), now: () => clock });
  let adds = 0;
  const tab = createPodsTab({ pods: m, addTab: async () => { adds++; } });
  return { rp, m, tab, tick: (minutes: number) => { clock += minutes * 60_000; }, adds: () => adds };
}

const manifest = (plugin: string, label: string, description: string, more: Partial<TabManifest['pods'][number]> = {}): TabManifest => ({
  $axf: TAB_FRAME, plugin, label, description, screen: 'tab.screen', idleMinutes: 30,
  pods: [{ id: 'main', label: `${label} pod`, compute: 'gpu', gpus: 1, gpuMemoryGb: 24, memoryGb: 32, diskGb: 40, template: 'runpod-torch-v240', ports: [{ port: 8888, kind: 'http' }], ...more }] as TabManifest['pods'],
});

/** a page@1 document around the tab's blocks, so the engine's own checks run on it */
const asPage = (v: { blocks: any[]; dialog: any }): PageDoc => ({ kind: 'page', screen: 'runpod', title: 'Pods', address: 'view:amberx-desktop/panel:runpod/tab:pods', blocks: v.blocks, dialog: v.dialog } as any);
const all = (v: { blocks: any[]; dialog: any }): any[] => {
  const out: any[] = [];
  const walk = (bs: any[]) => { for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') walk(b.blocks); if (b.kind === 'grid') for (const r of b.rows) walk(r.detail ?? []); } };
  walk(v.blocks); if (v.dialog) walk(v.dialog.blocks);
  return out;
};
const words = (v: { blocks: any[]; dialog: any }) => JSON.stringify(v);
const grid = (v: { blocks: any[] }) => v.blocks.find((b: any) => b.kind === 'grid' && b.id === 'pods');
const press = (v: { dialog: any }, id: string) => [...(v.dialog?.actions ?? []), v.dialog?.close].find((x: any) => x?.id === id);
const local = (command: string) => command.replace(/^runpod\./, '');
const presses = (v: { blocks: any[]; dialog: any }) => [...pageActions(asPage(v)), ...(v.dialog ? [...(v.dialog.actions ?? []), v.dialog.close] : [])];
/** press a button as the page would: its command and args, with what is typed in its fields */
const tapIn = (tab: ReturnType<typeof createPodsTab>, a: any, typed: Record<string, unknown> = {}) => tab.run(local(a.command), { ...(a.args ?? {}), ...typed });

async function main() {
  /* ---------------------------------------------------------------- the tab itself */
  check('the Pods tab is ready, titled Pods, second of the built-ins', podsTab.ready === true && podsTab.title === 'Pods' && BUILTIN_TABS[1]!.id === 'pods' && BUILTIN_TABS[1]!.ready);
  check('plain words for the times', runningFor(0) === 'Not running' && runningFor(40) === '40 s' && runningFor(720) === '12 min' && runningFor(7500) === '2 h 5 min' && runningFor(7200) === '2 h');
  const fs: any = await import(/* @vite-ignore */ `node:${'fs'}`);
  const manifestJson = JSON.parse(String(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')));
  const declared = new Map<string, any>(manifestJson.commands.map((c: any) => [c.id, c]));
  check('every command of the tab is declared in plugin.json, word for word', PODS_TAB_MANIFEST.every((c) => JSON.stringify(declared.get(c.id)) === JSON.stringify(c)), PODS_TAB_MANIFEST.filter((c) => JSON.stringify(declared.get(c.id)) !== JSON.stringify(c)).map((c) => c.id));
  check('every command the tab names is in that list', Object.values(PODS_TAB_COMMANDS).every((id) => PODS_TAB_MANIFEST.some((c) => c.id === id)));
  check('the yes and the no are the app\'s own (never a tool of another session)', ['pods.yes', 'pods.no'].every((id) => declared.get(id)?.effect === 'host'));
  check('every command has words to say', PODS_TAB_MANIFEST.every((c) => c.phrases.length > 0));
  const src = String(fs.readFileSync(new URL('./pods.ts', import.meta.url), 'utf8'));
  check('it draws nothing by hand: no sizes, colours or native pickers', !/\b\d+(?:px|rem|em)\b|#[0-9a-f]{3,6}\b|white-space|<select|confirm\(|alert\(|prompt\(/i.test(src.replace(/\/\*[\s\S]*?\*\//g, '')));
  check('it stores nothing by itself', !/localStorage|sessionStorage|writeFile|indexedDB|document\.cookie/.test(src));
  check('it has no tie to which tab is in view', !/\b(?:inView|focus|visible|onShow|onHide)\b/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')));
  check('what works on a pod: a stopped one with its disk', podActionsOf({ state: 'stopped', runpodId: 'x', tabOpen: true }).join() === 'start,change,remove');
  check('what works on a pod: a running one', podActionsOf({ state: 'running', runpodId: 'x', tabOpen: true }).join() === 'stop,restart,change,remove');
  check('what works on a pod: never made', podActionsOf({ state: 'stopped', runpodId: null, tabOpen: true }).join() === 'start,change');
  check('what works on a pod: its tab closed', podActionsOf({ state: 'stopped', runpodId: 'x', tabOpen: false }).join() === 'change,remove');

  /* ---------------------------------------------------------------- no pods */
  {
    const w = world();
    await w.m.load();
    const v = await w.tab.view({ width: 390 });
    const g = grid(v);
    check('no pods: an empty grid that says so, with Add tab as the way on', g && g.rows.length === 0 && g.empty?.state === 'empty' && /No pods yet/.test(g.empty.title) && g.empty.actions?.[0]?.command === 'runpod.tab.adding', g);
    check('no pods: the page is a valid page@1 document', !pageProblems(asPage(v)).length, pageProblems(asPage(v)));
    const tools = v.blocks.find((b: any) => b.kind === 'toolbar');
    const np = tools?.groups[0].items.find((x: any) => x.id === 'new');
    check('the toolbar has its New pod place', np && np.label === 'New pod' && np.command === 'runpod.pods.new', tools);
    await tapIn(w.tab, np);
    const nv = await w.tab.view({ width: 390 });
    check('New pod opens its dialog: a pod comes with a tab, nothing starts without a yes', nv.dialog?.id === 'pods-new' && /asked before it starts/.test(nv.dialog.text));
    await tapIn(w.tab, press(nv, 'new-add'));
    check('its Add tab closes it and opens the app\'s Add tab', w.adds() === 1 && (await w.tab.view()).dialog === null);
    check('totals read nothing running', v.blocks.find((b: any) => b.id === 'pods-totals')?.items.map((i: any) => i.value).join('|') === '0 of 0|$0.00|$0.00');
  }

  /* ---------------------------------------------------------------- pods of two plugins */
  const w = world();
  await w.m.load();
  w.m.open('llm-chat', 'chat-1', manifest('llm-chat', 'Chat', 'Talk to a model on its own graphics card'));
  w.m.open('notebook', 'nb-1', manifest('notebook', 'Notebook', 'A Jupyter notebook for trying things', { compute: 'cpu', gpus: undefined, gpuMemoryGb: undefined, memoryGb: 8 }));
  let v = await w.tab.view({ width: 1200 });
  let g = grid(v);
  check('both plugins\' pods are listed', g.rows.length === 2, g.rows.map((r: any) => r.id));
  const chatRow = g.rows.find((r: any) => r.cells[0].text === 'Chat pod');
  check('each row: its name, what it is for, state word, running for, price per hour, cost so far', chatRow && chatRow.cells[0].sub === 'Talk to a model on its own graphics card' && chatRow.cells[1].chip.label === 'Stopped'
    && chatRow.cells[2].text === 'Not running' && chatRow.cells[3].text === '$0.00' && chatRow.cells[4].text === '$0.00', chatRow);
  check('wide: five columns, the name takes the room', g.columns.length === 5 && g.columns[0].size === 'main');
  check('a status is a word, not a colour alone', g.rows.every((r: any) => typeof r.cells[1].chip.label === 'string' && r.cells[1].chip.label.length > 0));
  check('the page is a valid page@1 document', !pageProblems(asPage(v)).length, pageProblems(asPage(v)));
  check('a row\'s menu holds only what works on it (stopped, never made: Start, Change)', chatRow.menu.map((x: any) => x.label).join() === 'Details and log,Start,Change', chatRow.menu.map((x: any) => x.label));
  check('the pod line is under the heading', v.blocks[0].text === PODS_PLAIN.pod);

  /* ---------------------------------------------------------------- Start: nothing until the yes */
  const chatArgs = { tab: 'chat-1', pod: 'main' };
  let r = await w.tab.run('pods.start', chatArgs);
  check('Start asks first', r.ok && r.waiting === true && typeof r.ask === 'string', r);
  check('a start without a yes does nothing on RunPod', w.rp.calls.length === 0, w.rp.calls);
  v = await w.tab.view({ width: 390 });
  check('the ask is a dialog with the price per hour', v.dialog?.id === 'pods-ask' && /Start Chat pod\?/.test(v.dialog.title) && v.dialog.blocks.some((b: any) => b.kind === 'facts' && b.items.some((i: any) => i.label === 'Price per hour' && i.value === '$0.50')), v.dialog);
  check('the ask says what it costs in plain words', v.dialog?.blocks.some((b: any) => b.kind === 'text' && b.text.includes(PODS_PLAIN.perHour)));
  check('it is also listed as waiting for a yes', v.blocks.some((b: any) => b.id === 'pods-waiting' && b.badge === 1));
  check('its state reads "Waiting for a yes"', grid(v).rows.find((x: any) => x.id === 'pod-chat-1-main').cells[1].chip.label === 'Waiting for a yes');
  await tapIn(w.tab, press(v, 'ask-close'));
  v = await w.tab.view();
  check('Not now closes the dialog and starts nothing; the question keeps waiting', v.dialog === null && w.rp.calls.length === 0 && w.m.asks().length === 1);
  await w.tab.run('pods.ask', {});
  v = await w.tab.view();
  check('the waiting question opens again from its list', v.dialog?.id === 'pods-ask');
  await tapIn(w.tab, press(v, 'ask-no'));
  check('No takes it back: nothing starts', w.rp.calls.length === 0 && w.m.asks().length === 0 && w.m.overview().pods.find((p) => p.tab === 'chat-1')!.state === 'stopped');
  check('a yes nobody asked for does nothing', !(await w.tab.run('pods.yes', { ask: 'ask-made-up' })).ok && w.rp.calls.length === 0);
  await w.tab.run('pods.start', chatArgs);
  v = await w.tab.view();
  r = await tapIn(w.tab, press(v, 'ask-yes'));
  check('Yes starts it: only now RunPod is called', r.ok && /running/.test(r.said) && w.rp.calls.length === 1 && /^create /.test(w.rp.calls[0]!), [r, w.rp.calls]);
  w.tick(65);
  v = await w.tab.view({ width: 1200 });
  const runRow = grid(v).rows.find((x: any) => x.id === 'pod-chat-1-main');
  check('running: its time and its cost so far', runRow.cells[1].chip.label === 'Running' && runRow.cells[2].text === '1 h 5 min' && runRow.cells[3].text === '$0.50' && runRow.cells[4].text === '$0.54', runRow.cells);
  check('totals: one running, its price an hour, the cost so far', v.blocks.find((b: any) => b.id === 'pods-totals')?.items.map((i: any) => i.value).join('|') === '1 of 2|$0.50|$0.54');

  /* ---------------------------------------------------------------- details and logs */
  await w.tab.run('pods.details', chatArgs);
  v = await w.tab.view({ width: 1200 });
  const open = grid(v).rows.find((x: any) => x.id === 'pod-chat-1-main');
  const facts = open.detail?.find((b: any) => b.kind === 'facts');
  check('a tap opens it in place', open.open === true && Array.isArray(open.detail));
  check('its details: what for, tab, plugin, state, time, price, cost, disk, idle stop, name on RunPod', facts && ['What it is for', 'Tab', 'Plugin', 'Where it stands', 'Running for', 'Price per hour', 'Cost so far', 'Its own disk', 'Stops by itself after', 'Name on RunPod'].every((l) => facts.items.some((i: any) => i.label === l)), facts);
  check('every technical word has its plain line', open.detail.some((b: any) => b.kind === 'text' && [PODS_PLAIN.plugin, PODS_PLAIN.perHour, PODS_PLAIN.spent, PODS_PLAIN.disk, PODS_PLAIN.idle, PODS_PLAIN.runpodId].every((t) => b.text.includes(t))));
  const logSec = open.detail.find((b: any) => b.kind === 'section' && b.title === 'Log');
  check('its log: what the app wrote and what RunPod says', logSec && logSec.text === PODS_PLAIN.logs && /Brett said yes/.test(logSec.blocks[0].text) && /hello from pod1abc/.test(logSec.blocks[0].text), logSec);
  check('its presses are only what works on a running pod', open.detail.find((b: any) => b.kind === 'actions').items.map((x: any) => x.label).join() === 'Stop,Restart,Change,Delete,Close details');
  check('only one pod is open', grid(v).rows.filter((x: any) => x.open).length === 1);
  await tapIn(w.tab, open.action);
  check('a second tap closes it', !grid(await w.tab.view()).rows.some((x: any) => x.open));
  r = await w.tab.run('pods.details', { words: 'notebook pod' });
  check('by voice: a pod by its name', r.ok && /^Notebook pod: Stopped/.test(r.said), r);
  check('a name that is no pod says so', !(await w.tab.run('pods.details', { words: 'banana' })).ok);
  await w.tab.run('pods.back', {});

  /* ---------------------------------------------------------------- Restart */
  const before = w.rp.calls.length;
  r = await w.tab.run('pods.restart', chatArgs);
  check('Restart of a running pod starts it again', r.ok && w.rp.calls.slice(before).some((c) => c.startsWith('restart ')), [r, w.rp.calls.slice(before)]);

  /* ---------------------------------------------------------------- Change: a bigger disk, asked first */
  r = await w.tab.run('pods.change', chatArgs);
  v = await w.tab.view();
  const field = v.dialog?.blocks.find((b: any) => b.kind === 'form')?.fields[0];
  check('Change opens its question, with the size now and a plain line', v.dialog?.id === 'pods-change' && field?.kind === 'number' && field.arg === 'diskGb' && /It is 40 GB now/.test(field.hint) && words(v).includes(PODS_PLAIN.change));
  let calls = w.rp.calls.length;
  r = await tapIn(w.tab, press(v, 'change-go'), { diskGb: 30 });
  v = await w.tab.view();
  check('a smaller disk is refused in the dialog, in words', !r.ok && v.dialog?.id === 'pods-change' && v.dialog.blocks.some((b: any) => b.id === 'change-problem' && /only grow/.test(b.text)) && w.rp.calls.length === calls, r);
  r = await tapIn(w.tab, press(v, 'change-go'), { diskGb: 80 });
  v = await w.tab.view();
  check('a bigger disk asks first: nothing reached RunPod', w.rp.calls.length === calls && (r.waiting === true ? v.dialog?.id === 'pods-ask' && /bigger disk/.test(v.dialog.title) : false), [r, v.dialog?.title]);
  r = await tapIn(w.tab, press(v, 'ask-yes'));
  check('Yes makes it bigger', r.ok && w.rp.calls.slice(calls).some((c) => c.startsWith('update ')) && w.m.overview().pods.find((p) => p.tab === 'chat-1')!.diskGb === 80, [r, w.rp.calls.slice(calls)]);

  /* ---------------------------------------------------------------- Stop: the disk is kept, and still costs */
  calls = w.rp.calls.length;
  const stopPress = grid(await w.tab.view()).rows.find((x: any) => x.id === 'pod-chat-1-main').menu.find((x: any) => x.label === 'Stop');
  check('Stop says the disk is kept and still costs a little', stopPress && stopPress.hint.includes(PODS_PLAIN.stop));
  r = await tapIn(w.tab, stopPress);
  v = await w.tab.view({ width: 1200 });
  check('Stop stops it at once, and says its disk is kept', r.ok && /disk is kept/.test(r.said) && w.rp.calls.slice(calls).some((c) => c.startsWith('stop ')) && grid(v).rows.find((x: any) => x.id === 'pod-chat-1-main').cells[1].chip.label === 'Stopped', r);
  check('a stopped pod with its disk is shown as still costing', words(v).includes(PODS_PLAIN.stop) && words(v).includes(PODS_PLAIN.remove));
  check('Stop on a stopped pod says so', !(await w.tab.run('pods.stop', chatArgs)).ok);

  /* ---------------------------------------------------------------- Delete: what will be lost, asked first */
  calls = w.rp.calls.length;
  r = await w.tab.run('pods.delete', chatArgs);
  v = await w.tab.view({ width: 390 });
  check('Delete asks first: nothing reached RunPod', r.ok && r.waiting === true && w.rp.calls.length === calls, r);
  const loses = v.dialog?.blocks.find((b: any) => b.id === 'ask-loses');
  check('the delete dialog says what will be lost', v.dialog?.title === 'Delete Chat pod?' && loses?.tone === 'danger' && /80 GB disk and every file on it are wiped/.test(loses.text) && /cannot be undone/.test(loses.text), v.dialog);
  check('it says Stop keeps the files instead', v.dialog?.blocks.some((b: any) => b.kind === 'text' && /use Stop instead/.test(b.text)));
  check('its yes is marked as one that destroys, its no keeps it', press(v, 'ask-yes')?.tone === 'danger' && press(v, 'ask-yes').label === 'Yes, delete it' && press(v, 'ask-no').label === 'No, keep it');
  r = await tapIn(w.tab, press(v, 'ask-yes'));
  v = await w.tab.view({ width: 1200 });
  const delRow = grid(v).rows.find((x: any) => x.id === 'pod-chat-1-main');
  check('Yes deletes it on RunPod', r.ok && w.rp.calls.slice(calls).some((c) => c.startsWith('delete ')) && w.rp.pods.size === 0, [r, w.rp.calls.slice(calls)]);
  check('deleted, it can only be started again (made new), not deleted twice', delRow && !delRow.menu.some((x: any) => x.label === 'Delete') && delRow.menu.some((x: any) => x.label === 'Start'));
  check('the cost so far is kept after a delete', w.m.overview().spent > 0);

  /* ---------------------------------------------------------------- voice */
  r = await w.tab.run('pods.start', { words: 'notebook' });
  check('by voice: "start pod notebook" asks first', r.ok && r.waiting === true && w.rp.calls.every((c) => !/notebook/.test(c)), r);
  r = await w.tab.run('pods.no', {});
  check('by voice: "no" takes back the question on screen', r.ok && w.m.asks().length === 0);

  /* ---------------------------------------------------------------- RunPod not answering */
  await w.tab.run('pods.start', chatArgs);
  await w.tab.run('pods.yes', {});
  w.rp.setDown(true);
  r = await w.tab.run('pods.stop', chatArgs);
  v = await w.tab.view({ width: 390 });
  check('RunPod not answering: the press says so, nothing is marked stopped', !r.ok && /not answering/i.test(r.said) && w.m.overview().pods.find((p) => p.tab === 'chat-1')!.state === 'running', r);
  check('RunPod not answering: the tab shows a note with Check again, and still lists the pods', v.blocks.some((b: any) => b.id === 'pods-problem' && /not answering/i.test(b.title) && b.actions[0].command === 'runpod.pods.refresh') && grid(v).rows.length === 2);
  r = await w.tab.run('pods.refresh', {});
  check('Check again with RunPod down says what was read last', r.ok && r.stale === true && /not answering/.test(r.said), r);
  await w.tab.run('pods.details', chatArgs);
  v = await w.tab.view();
  check('the page is still valid with RunPod down, the log says it could not be read', !pageProblems(asPage(v)).length && /could not be read/.test(words(v)), pageProblems(asPage(v)));
  w.rp.setDown(false);
  r = await w.tab.run('pods.stop', chatArgs);
  v = await w.tab.view();
  check('RunPod back: Stop works and the note goes', r.ok && !v.blocks.some((b: any) => b.id === 'pods-problem'));
  check('a thrown error is a note, never a broken tab', (await createPodsTab({ pods: { ...w.m, overview: w.m.overview, start: async () => { throw new Error('socket hang up'); } } as any }).run('pods.start', chatArgs)).ok === false);

  /* ---------------------------------------------------------------- a phone: no sideways page scroll */
  {
    const long = world();
    await long.m.load();
    long.m.open('llm-chat', 'chat-1', manifest('llm-chat', 'A very long pod name that goes on and on past the width of any phone screen', 'What it is for, said in a long sentence that has to wrap on a phone instead of pushing the page sideways'));
    long.m.open('notebook', 'nb-1', manifest('notebook', 'Notebook', 'Notes'));
    await long.tab.run('pods.details', chatArgs);
    const pv = await long.tab.view({ width: 360 });
    const pg = grid(pv);
    check('phone: three columns, the name takes the room that is left', pg.columns.length === 3 && pg.columns.filter((c: any) => c.size === 'main').length === 1 && pg.columns[0].id === 'name');
    check('phone: price and cost still shown, stacked in one cell', pg.rows.every((x: any) => /\/h$/.test(x.cells[2].text) && /so far$/.test(x.cells[2].sub)));
    check('phone: no cell is drawn unbroken (no mono cells); long names are plain text that wraps', pg.rows.every((x: any) => x.cells.every((c: any) => !c.mono)) && pg.rows.some((x: any) => x.cells[0].text.length > 60));
    check('phone: nothing gives a fixed width', !/"(?:width|minWidth|min-width|nowrap|noWrap)"/.test(words(pv)));
    check('phone: the only unbroken text is the log, drawn inside its own section', all(pv).filter((b) => b.mono).every((b) => /^logs-/.test(b.id)));
    check('phone: the page is a valid page@1 document', !pageProblems({ ...asPage(pv), narrow: true } as any).length);
    const pv2 = await long.tab.view({ width: 360 });
    check('phone: drawing again is the same page (no jumping)', JSON.stringify(pv) === JSON.stringify(pv2));
  }

  /* ---------------------------------------------------------------- inside the app: dialog, commands, changing tabs */
  {
    const a2 = world();
    await a2.m.load();
    a2.m.open('llm-chat', 'chat-1', manifest('llm-chat', 'Chat', 'Chat'));
    a2.m.open('notebook', 'nb-1', manifest('notebook', 'Notebook', 'Notes'));
    const known = new Set([...PODS_TAB_MANIFEST.map((c) => `runpod.${c.id}`), 'runpod.tab.adding', 'runpod.tab.show']);
    const run = async (command: string, args: Record<string, unknown> = {}) => {
      if (command.startsWith('runpod.pods.')) { const x = await a2.tab.run(command.slice('runpod.'.length), args); return { ...x }; }
      if (command === 'amberx.apps') return { ok: true, apps: [] };
      return { ok: false, code: 'not_available', message: `no ${command}` };
    };
    const app = createRunpodApp({
      run: run as any, registry: { find: async () => ({ ok: true, found: [] }), addTab: () => [], manifest: () => null, refused: () => [], hello: () => true } as any,
      pods: a2.m, door: createBrokerDoor(a2.m), connect: { screen: async () => ({ blocks: [] }) }, hasKey: async () => true, store: memoryTabStore(),
    });
    await app.load();
    const first = BUILTIN_TABS.find((t) => t.ready)!.id;
    check('the app opens on the first ready built-in tab', app.current() === first, app.current());
    await app.show('pods');
    let p = await app.screen({ width: 390 });
    check('the Pods tab shows every pod in its grid', app.current() === 'pods' && p.blocks.some((b: any) => b.kind === 'grid' && b.id === 'pods'), app.current());
    await run('runpod.pods.start', { tab: 'chat-1', pod: 'main' });
    await a2.tab.run('pods.yes', {});
    await run('runpod.pods.start', { tab: 'nb-1', pod: 'main' });
    await a2.tab.run('pods.yes', {});
    await run('runpod.pods.delete', { tab: 'nb-1', pod: 'main' });
    p = await app.screen({ width: 390 });
    check('the tab\'s dialog is the app page\'s dialog', p.dialog?.id === 'pods-ask' && /Delete Notebook pod\?/.test(p.dialog.title), p.dialog);
    check('the whole app page is a valid page@1 document', !pageProblems(p as any).length, pageProblems(p as any));
    const unknown = [...pageActions(p as any), ...(p.dialog ? [...(p.dialog.actions ?? []), p.dialog.close] : [])].filter((x: any) => x.command.startsWith('runpod.pods.') || x.command === 'runpod.tab.adding').filter((x: any) => !known.has(x.command));
    check('every press of the tab is one of the app\'s commands, with an address', !unknown.length && presses(await a2.tab.view()).every((x: any) => known.has(x.command) && !!x.address), unknown);
    await a2.tab.run('pods.no', {});
    await app.show('pods'); await app.show('pods');
    check('changing tabs stops neither pod and resets nothing', a2.m.overview().pods.filter((x) => x.state === 'running').length === 2);
    await app.show('pods');
    check('the opened pod stays opened across showing the tab again', (await a2.tab.run('pods.details', { tab: 'chat-1', pod: 'main' })).ok && grid((await app.screen({ width: 390 })) as any).rows.some((x: any) => x.open));
    const away = await podsTab.screen({ tab: 'pods', narrow: true, run: async () => ({ ok: false, message: 'The shell did not answer.' }) }) as any[];
    check('the shell not answering is a state on the tab, with Try again', Array.isArray(away) && away[0].state === 'away' && /not touched/.test(away[0].text) && away[0].actions[0].command === 'runpod.tab.show');
  }

  /* ---------------------------------------------------------------- the real plugin, through the shell */
  {
    const path: any = await import(/* @vite-ignore */ `node:${'path'}`);
    const url: any = await import(/* @vite-ignore */ `node:${'url'}`);
    const { readPluginFolders } = await import('../../../server/files');
    const { pluginSource } = await import('../../../server/plugins');
    const { createAmberxShell } = await import('../../../../../framework/core/amberx-shell');
    const { createPluginLoader } = await import('../../../../../framework/core/amberx-plugin-loader');
    const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../../framework/core/data-store.${'mjs'}`);
    const here = path.dirname(url.fileURLToPath(import.meta.url));
    // the browser service (browser/) is its own container, not the app's code: left out here, tested by itself
    const folders = readPluginFolders(path.resolve(here, '..', '..')).filter((f: any) => f.folder === 'runpod')
      .map((f: any) => ({ ...f, files: Object.fromEntries(Object.entries(f.files ?? {}).filter(([k]) => !k.startsWith('browser/'))) }));
    const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
    const storeOf = (o: string) => ownerStore(data, o);
    const shell = createAmberxShell({ store: storeOf });
    const loader = createPluginLoader({ shell, source: pluginSource(folders), store: storeOf });
    const loaded = await loader.load('runpod');
    check('the plugin loads with the Pods tab in it', loaded.ok, loaded);
    const ids = new Set(shell.commands('runpod').map((c) => c.id));
    check('every Pods tab command is registered', PODS_TAB_MANIFEST.every((c) => ids.has(`runpod.${c.id}`)), PODS_TAB_MANIFEST.filter((c) => !ids.has(`runpod.${c.id}`)).map((c) => c.id));
    const pv: any = await shell.run('runpod.pods.view', { width: 390 });
    check('the tab draws through the shell', pv.ok && Array.isArray(pv.blocks) && grid(pv).rows.length === 0, pv);
    const allIds = new Set(shell.commands().map((c) => c.id));
    const missing = presses(pv).filter((x: any) => !allIds.has(x.command));
    check('every press on it is a registered command', !missing.length, missing.map((x: any) => x.command));
    const heard: any = await shell.voice('new pod');
    check('by voice from the phone: "new pod" opens the New pod dialog', heard.ok && /say what you want it for/i.test(heard.said ?? '') && ((await shell.run('runpod.pods.view', {})) as any).dialog?.id === 'pods-new', heard);
    const listed: any = await shell.voice('list my pods');
    check('by voice: "list my pods" answers in words, RunPod not answering included', listed.ok && /0 pods/.test(listed.said ?? ''), listed);
    const none: any = await shell.voice('start pod banana');
    check('by voice: a pod that is not there is a plain no', !none.ok && /no pod called/i.test(none.message ?? ''), none);
    const un = await loader.uninstall('runpod');
    check('uninstalled, no Pods tab command is left', un.ok && !shell.commands().some((c) => c.id.startsWith('runpod.pods.')));
  }

  /* ---------------------------------------------------------------- a pod made from New pod is in the Pods tab (real plugin, real shell) */
  {
    const path: any = await import(/* @vite-ignore */ `node:${'path'}`);
    const url: any = await import(/* @vite-ignore */ `node:${'url'}`);
    const { readPluginFolders } = await import('../../../server/files');
    const { pluginSource } = await import('../../../server/plugins');
    const { createAmberxShell } = await import('../../../../../framework/core/amberx-shell');
    const { createPluginLoader } = await import('../../../../../framework/core/amberx-plugin-loader');
    const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../../framework/core/data-store.${'mjs'}`);
    const here = path.dirname(url.fileURLToPath(import.meta.url));
    const folders = readPluginFolders(path.resolve(here, '..', '..')).filter((f: any) => f.folder === 'runpod')
      .map((f: any) => ({ ...f, files: Object.fromEntries(Object.entries(f.files ?? {}).filter(([k]) => !k.startsWith('browser/'))) }));
    // a made-up RunPod behind the service's own client: the real guard, the real picker, the real pod manager
    const made: Pod[] = [];
    const seen: string[] = [];
    const answer = (status: number, body: unknown) => ({ status, ok: status < 400, text: async () => (body === undefined ? '' : JSON.stringify(body)), body: null });
    const realFetch = (globalThis as any).fetch;
    (globalThis as any).fetch = async (u: string, init: { method: string; body?: string }) => {
      const at = new URL(u); const route = at.pathname; const m = init.method;
      seen.push(`${m} ${route}`);
      if (m === 'GET' && route === '/v2/pods') return answer(200, { pods: made });
      if (m === 'POST' && route === '/v2/pods') {
        const input = JSON.parse(init.body ?? '{}');
        const pod: Pod = { id: `made${made.length + 1}`, name: input.name, status: 'RUNNING', cost: 0.5 * (input.gpu?.count ?? 1), gpu: input.gpu ?? null, cpu: input.cpu ?? null, disk: input.disk ?? 20, template: input.templateId ?? null, startedAt: new Date().toISOString() };
        made.push(pod);
        return answer(200, pod);
      }
      const one = route.match(/^\/v2\/pods\/([^/]+)(\/action)?$/);
      if (one) {
        const pod = made.find((x) => x.id === one[1]);
        if (!pod) return answer(404, { error: 'not found' });
        if (one[2]) { const act = JSON.parse(init.body ?? '{}').action; pod.status = act === 'stop' ? 'EXITED' : 'RUNNING'; }
        return answer(200, pod);
      }
      if (route === '/v2/catalog/gpus') return answer(200, { gpus: GPUS });
      if (route === '/v2/catalog/cpus') return answer(200, { cpus: CPUS });
      if (route === '/v2/templates') return answer(200, { templates: [{ id: 'tpl-torch', name: 'PyTorch 2.4', image: 'runpod/pytorch:2.4' }] });
      if (route === '/v2/billing/balance') return answer(200, { balanceAmount: 40, billingMode: 'PREPAID' });
      if (route === '/v2/account/limits') return answer(200, { spendRate: { limit: null, current: 0 } });
      return answer(404, { error: 'not made up' });
    };
    try {
      const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
      const storeOf = (o: string) => ownerStore(data, o);
      const boot = async () => {
        const shell = createAmberxShell({ store: storeOf });
        // Claude on Brett's subscription, made up and handed to the host's amberx.claude.ask door (which every plugin's
        // context answers itself, so a made-up shell command would never be asked): it picks the RTX 4090 with the one template
        const claude = async (q: { purpose?: unknown }) => ({ purpose: String(q.purpose ?? ''), text: JSON.stringify({ compute: 'gpu', type: 'NVIDIA RTX 4090', count: 1, diskGb: 40, template: 'tpl-torch', reason: 'A 4090 makes pictures fast.' }) });
        const loader = createPluginLoader({ shell, source: pluginSource(folders, { claude: claude as any, log: () => {} }), store: storeOf });
        const loaded = await loader.load('runpod');
        return { shell, loader, loaded, run: (c: string, a: Record<string, unknown> = {}) => shell.run(c, a) as Promise<any> };
      };
      const a = await boot();
      check('New pod: the plugin loads', a.loaded.ok, a.loaded);
      const key = await a.run('runpod.connect.save', { key: 'rpa_MADEUPKEY0123456789ABCDEF' });
      const lim = await a.run('runpod.connect.limit', { value: 5 });
      check('New pod: a key and a most per hour are set', key.ok && lim.ok, [key, lim]);
      await a.run('runpod.pods.new');
      const pick = await a.run('runpod.pods.new.pick', { words: 'a pod for making pictures' });
      check('New pod: Claude\'s pick is shown with its price, nothing made yet', pick.ok && !made.length, pick);
      const yes = await a.run('runpod.pods.new.yes');
      check('New pod: the yes makes the pod on RunPod', yes.ok && made.length === 1, [yes, seen.slice(-6)]);
      const view = await a.run('runpod.pods.view', { width: 1200 });
      const row = grid(view).rows.find((x: any) => JSON.stringify(x.cells).includes(made[0]?.name ?? '~'));
      check('New pod: the pod made is in the Pods tab, running, with its price', !!row && /Running/.test(JSON.stringify(row)) && /0\.50/.test(JSON.stringify(row)), grid(view).rows.map((x: any) => x.cells?.[0]?.text));
      const said: any = await a.shell.voice('what is running on runpod');
      check('New pod: "what is running" names it', said.ok && said.said?.includes(made[0]!.name), said);
      // it works like any other pod: stop it from the Pods tab
      const stop = await a.run('runpod.pods.stop', { words: made[0]!.name });
      check('New pod: Stop on the Pods tab stops it on RunPod', stop.ok && made[0]!.status === 'EXITED', [stop, made[0]]);
      // every press on the Pods tab and the New pod dialog runs something (the ones that spend money are tested above)
      const spend = /\.(?:new\.yes|new\.cheaper|yes)$/;
      const dead: string[] = [];
      const pressAll = async (doc: any) => {
        const list = [...pageActions({ blocks: doc.blocks ?? [] } as any), ...(doc.dialog ? [...(doc.dialog.actions ?? []), doc.dialog.close].filter(Boolean) : [])];
        for (const x of list as any[]) {
          if (x.disabled || spend.test(x.command)) continue;
          const r = await a.run(x.command, x.args ?? {});
          if (!(r.ok || (r.message && r.code !== 'not_available'))) dead.push(`${x.command} ${JSON.stringify(r).slice(0, 160)}`);
        }
        return list.length;
      };
      const onPods = await pressAll(await a.run('runpod.pods.view', { width: 390 }));
      await a.run('runpod.pods.new');
      await a.run('runpod.pods.new.pick', { words: 'a pod for making pictures' });
      const onNew = await pressAll(await a.run('runpod.pods.view', { width: 390 }));
      check('New pod: every press on the Pods tab and the New pod dialog runs something', onPods > 2 && onNew > 2 && !dead.length, { onPods, onNew, dead });
      // after a reload it is still there
      const b = await boot();
      const again = await b.run('runpod.pods.view', { width: 1200 });
      check('New pod: after a reload the pod is still in the Pods tab', grid(again).rows.some((x: any) => JSON.stringify(x.cells).includes(made[0]!.name)), grid(again).rows.length);
      await b.loader.uninstall('runpod');
      await a.loader.uninstall('runpod');
    } finally { (globalThis as any).fetch = realFetch; }
  }

  console.log(`${failed} failed, ${passed} passed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
