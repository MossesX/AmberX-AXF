/**
 * The built-in Power tab (`power.ts`). Made-up answers only: made-up pods, VPS, steps, spending limit, Claude
 * accounts, usage history and offers, and a made-up buyer that counts what it really bought. Nothing here reaches
 * RunPod.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/tabs/power.test.ts
 *
 * Fails when:
 *   - no pods, one small pod, several different pods, a GPU pod that does not help builds, a pod lost in the middle
 *     of a build, the spending limit running out first, his own number too high, back to automatic, more than 12
 *     slots full at once, or the VPS alone is not listed, worked out and said as it should be
 *   - the expected use does not say it is a guess until enough steps were measured
 *   - a lower limit stops a running step instead of letting new ones wait, or does not say so
 *   - buying without a yes buys anything, or the ask does not show the price per hour
 *   - a technical word has no plain line under it; at phone width the page would scroll sideways
 *   - a press is not one of the tab's commands, or a command is not declared in plugin.json word for word
 */
import { pageActions, pageProblems, type PageDoc } from '../../../../../framework/core/engines/page';
import { ENOUGH_MEASUREMENTS, historyOf, type Measurement } from '../power/usage-store';
import type { BuyOption, OfferInput, PodInput, StepInput, VpsInput } from '../power/model';
import { BUILTIN_TABS } from './builtin';
import * as powerTab from './power';
import {
  POWER_PLAIN, POWER_TAB_COMMANDS, POWER_TAB_MANIFEST, createPowerTab, hasSaid, offersFromRunpod, podFromRunpod, powerBuyer, powerSlotStore,
  type PowerBuyer, type PowerSources,
} from './power';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};

/* ---------------------------------------------------------------- made-up answers */

const small: PodInput = { id: 'pod-s', name: 'Small pod', cpu: 'AMD EPYC', cores: 4, memGb: 8, diskGb: 20, perHour: 0.16 };
const mid: PodInput = { id: 'pod-m', name: 'Mid pod', cpu: 'AMD EPYC', cores: 16, memGb: 64, diskGb: 40, perHour: 0.64 };
const big: PodInput = { id: 'pod-b', name: 'Big pod', cpu: 'Intel Xeon', cores: 32, memGb: 128, diskGb: 80, perHour: 1.28 };
const gpuPod: PodInput = { id: 'pod-g', name: 'GPU pod', cpu: 'AMD EPYC', cores: 2, memGb: 4, diskGb: 50, perHour: 0.69, gpus: [{ name: 'RTX 4090', memGb: 24 }] };
const vps: VpsInput = { name: 'Hostinger VPS', cpu: 'AMD EPYC', cores: 8, memGb: 32, diskGb: 400, liveApps: { cores: 1, memGb: 6 } };
const offers: OfferInput[] = [{ id: 'cpu-8', name: '8-core pod', cores: 8, memGb: 32, perHour: 0.32 }];

const measured = (n: number, cpu = 1, mem = 2, secs = 600): Measurement[] => Array.from({ length: n }, (_, i) => ({
  id: `m-${i}`, build: 'b', step: `s-${i}`, attempt: 1, where: 'pod', cpuCores: cpu, memGb: mem, seconds: secs, at: '2027-01-01T00:00:00.000Z',
} as any));

function world(init: { side?: 'runpod' | 'vps'; pods?: PodInput[]; vps?: VpsInput | null; steps?: StepInput[]; spending?: any; accounts?: any; history?: Measurement[]; offers?: OfferInput[] } = {}) {
  const w = { side: init.side ?? 'runpod', pods: init.pods ?? [], vps: init.vps ?? null, steps: init.steps ?? [], spending: init.spending ?? null, accounts: init.accounts ?? null, history: init.history ?? measured(ENOUGH_MEASUREMENTS), offers: init.offers ?? offers, down: new Set<string>() };
  const at = <T>(name: string, f: () => T) => () => { if (w.down.has(name)) throw new Error(`${name} is not answering`); return f(); };
  const sources: PowerSources = {
    side: at('side', () => w.side), pods: at('pods', () => w.pods), vps: at('vps', () => w.vps), steps: at('steps', () => w.steps),
    spending: at('spending', () => w.spending), accounts: at('accounts', () => w.accounts), history: at('history', () => historyOf(w.history)), offers: at('offers', () => w.offers),
  };
  return { w, sources };
}

function madeUpBuyer() {
  const bought: string[] = [];
  const asked = new Map<string, BuyOption>();
  let n = 0;
  const buyer: PowerBuyer = {
    async buy(option) { const id = `ask-${++n}`; asked.set(id, option); return { ok: false, code: 'needs_yes', message: `Make a new pod on ${option.name}.`, ask: { id, what: `Make a new pod on ${option.name}.`, pricePerHour: option.perHour } }; },
    async yes(ask) { const o = asked.get(ask); if (!o) return { ok: false, code: 'invalid', message: 'That was already answered, or never asked.' }; asked.delete(ask); bought.push(o.id); return { ok: true, said: `${o.name} is bought and starting.` }; },
    no(ask) { asked.delete(ask); return { ok: true }; },
  };
  return { buyer, bought, asked };
}

function memorySlots() {
  let row: unknown = null;
  const writes: unknown[] = [];
  return { store: { get: async () => row, set: async (s: any) => { row = s; writes.push(s); } }, writes, row: () => row };
}

const asPage = (v: { blocks: any[]; dialog: any }): PageDoc => ({ kind: 'page', screen: 'runpod', title: 'Power', address: 'view:amberx-desktop/panel:runpod/tab:power', blocks: v.blocks, dialog: v.dialog } as any);
const all = (v: { blocks: any[]; dialog: any }): any[] => {
  const out: any[] = [];
  const walk = (bs: any[]) => { for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') walk(b.blocks); if (b.kind === 'grid') for (const r of b.rows) walk(r.detail ?? []); } };
  walk(v.blocks); if (v.dialog) walk(v.dialog.blocks);
  return out;
};
const words = (v: unknown) => JSON.stringify(v);
const byId = (v: { blocks: any[]; dialog: any }, id: string) => all(v).find((b) => b.id === id);
const fact = (v: any, label: string) => byId(v, 'slot-facts')?.items.find((i: any) => i.label === label)?.value;
const grid = (v: { blocks: any[] }) => v.blocks.find((b: any) => b.kind === 'grid' && b.id === 'power-list');
const local = (command: string) => command.replace(/^runpod\./, '');
const presses = (v: { blocks: any[]; dialog: any }) => [...pageActions(asPage(v)), ...(v.dialog ? [...(v.dialog.actions ?? []), v.dialog.close] : [])];
const valid = (name: string, v: any, narrow = false) => { const p = pageProblems({ ...asPage(v), ...(narrow ? { narrow: true } : {}) } as any); check(`${name}: the page is a valid page@1 document`, !p.length, p); };

async function main() {
  /* ---------------------------------------------------------------- the tab itself */
  check('the Power tab is ready, titled Power, last of the built-ins', powerTab.ready === true && powerTab.title === 'Power' && BUILTIN_TABS[4]!.id === 'power' && BUILTIN_TABS[4]!.ready);
  const fs: any = await import(/* @vite-ignore */ `node:${'fs'}`);
  const manifestJson = JSON.parse(String(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')));
  const declared = new Map<string, any>(manifestJson.commands.map((c: any) => [c.id, c]));
  check('every command of the tab is declared in plugin.json, word for word', POWER_TAB_MANIFEST.every((c) => JSON.stringify(declared.get(c.id)) === JSON.stringify(c)), POWER_TAB_MANIFEST.filter((c) => JSON.stringify(declared.get(c.id)) !== JSON.stringify(c)).map((c) => c.id));
  check('every command the tab names is in that list', Object.values(POWER_TAB_COMMANDS).every((id) => POWER_TAB_MANIFEST.some((c) => c.id === id)));
  check('the yes and the no of a buy are the app\'s own (never a tool of another session)', ['power.yes', 'power.no'].every((id) => declared.get(id)?.effect === 'host'));
  check('every command has words to say', POWER_TAB_MANIFEST.every((c) => c.phrases.length > 0));
  const src = String(fs.readFileSync(new URL('./power.ts', import.meta.url), 'utf8'));
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  check('it draws nothing by hand: no sizes, colours or native pickers', !/\b\d+(?:px|rem|em)\b|#[0-9a-f]{3,6}\b|white-space|<select|confirm\(|alert\(|prompt\(/i.test(code));
  check('it stores nothing by itself', !/localStorage|sessionStorage|writeFile|indexedDB|document\.cookie/.test(src));
  check('what a machine has, in words', hasSaid({ cores: 4, memGb: 8, gpuMemGb: 24, gpus: 1, diskGb: 20 }) === '4 cores, 8 GB memory, 1 GPU, 24 GB graphics memory, 20 GB disk' && hasSaid({ cores: 0, memGb: 0, gpuMemGb: 0, gpus: 0, diskGb: 0 }) === 'Not known');

  /* ---------------------------------------------------------------- no pods */
  {
    const { sources } = world({ pods: [] });
    const tab = createPowerTab({ sources, buyer: madeUpBuyer().buyer });
    const v = await tab.view({ width: 1200 });
    check('no pods: the list is empty and says what to do next', grid(v).rows.length === 0 && grid(v).empty.state === 'empty' && /Add a tab with a pod, or buy a pod/.test(grid(v).empty.text));
    check('no pods: the slot limit is 0 and says why in one line', fact(v, 'Slot limit') === '0' && /There are no pods/.test(byId(v, 'slot-why').text) && !/\n/.test(byId(v, 'slot-why').text));
    check('no pods: buying is still offered, with what it would give', /8-core pod: 7 more slots, \$0\.32 an hour/.test(words(byId(v, 'buy-cpu-8'))), byId(v, 'buy-cpu-8'));
    check('no pods: automatic is how it starts out', fact(v, 'How it is set') === 'Automatic');
    valid('no pods', v);
  }

  /* ---------------------------------------------------------------- one small pod */
  {
    const { sources } = world({ pods: [small] });
    const tab = createPowerTab({ sources });
    const v = await tab.view({ width: 1200 });
    const rows = grid(v).rows;
    check('one small pod: it and its CPU are listed', rows.length === 2 && rows[0].cells[0].text === 'Small pod' && rows[1].cells[1].text === 'CPU');
    check('one small pod: what it has (cores, memory, disk)', rows[0].cells[2].text === '4 cores, 8 GB memory, 20 GB disk');
    check('one small pod: what it is good for, in plain English', /Carries 3 build steps at once\. No GPU: good for builds, not for AI models\./.test(rows[0].cells[0].sub), rows[0].cells[0].sub);
    check('one small pod: 3 slots, CPU runs out first', fact(v, 'Slot limit') === '3' && fact(v, 'Runs out first') === 'CPU' && /^CPU runs out first/.test(byId(v, 'slot-why').text));
    check('one small pod: the totals, used and free', /4 cores, 8 GB memory/.test(words(byId(v, 'totals'))) && byId(v, 'totals').items.some((i: any) => i.label === 'Free now'));
    check('without a buyer, buying says it is not available and draws no buy button', /not available here right now/.test(words(v)) && !presses(v).some((p: any) => p.command === 'runpod.power.buy'));
    const r = await tab.run('power.buy', { option: 'cpu-8' });
    check('without a buyer, a buy is a plain no', !r.ok && r.code === 'not_available' && /Nothing was bought/.test(r.said));
    valid('one small pod', v);
  }

  /* ---------------------------------------------------------------- several different pods, with the VPS next to them */
  {
    const { sources } = world({ pods: [small, mid, big], vps });
    const tab = createPowerTab({ sources });
    const v = await tab.view({ width: 1200 });
    const kinds = grid(v).rows.map((r: any) => r.cells[1].text);
    check('several pods: every pod and every CPU, and the VPS next to them', kinds.join() === 'Pod,CPU,Pod,CPU,Pod,CPU,VPS,CPU', kinds);
    check('several pods: the slots add up from each pod\'s power', fact(v, 'Slot limit') === String(3 + 15 + 31), fact(v, 'Slot limit'));
    check('several pods: the total is every running pod', /52 cores, 200 GB memory, 140 GB disk/.test(words(byId(v, 'totals'))), byId(v, 'totals'));
    check('several pods: the VPS is shown beside them, with what its apps keep', /Runs the live apps/.test(words(v)) && byId(v, 'vps-totals'));
    const d = await tab.run('power.show', { words: 'big pod' });
    const v2 = await tab.view({ width: 1200 });
    check('a row opens in place with what it has and what it is good for', d.ok && grid(v2).rows.find((r: any) => r.open)?.detail?.some((b: any) => b.id === 'good-pod-b'));
    check('its details say what a pod is, in plain words', words(grid(v2).rows.find((r: any) => r.open).detail).includes(POWER_PLAIN.pod));
    valid('several pods', v2);
  }

  /* ---------------------------------------------------------------- a GPU pod that does not help builds */
  {
    const { sources } = world({ pods: [gpuPod, small] });
    const tab = createPowerTab({ sources });
    const v = await tab.view({ width: 1200 });
    const gpuRow = grid(v).rows.find((r: any) => r.cells[1].text === 'GPU');
    check('GPU pod: the GPU is listed with its graphics memory', gpuRow && gpuRow.cells[2].text === '1 GPU, 24 GB graphics memory');
    check('GPU pod: it says the GPU adds no slots', /adds no slots/.test(gpuRow.cells[0].sub) && gpuRow.cells[3].text === 'None');
    check('GPU pod: the slots come only from CPU and memory', fact(v, 'Slot limit') === String(1 + 3), fact(v, 'Slot limit'));
    check('GPU pod: the limit says a GPU only counts for work that uses one', /A GPU only counts for work that uses one/.test(byId(v, 'slot-gpu').text));
    check('GPU pod: the plain line for GPU and graphics memory is there', words(v).includes(POWER_PLAIN.gpu));
    valid('GPU pod', v);
  }

  /* ---------------------------------------------------------------- a pod lost in the middle of a build */
  {
    const steps: StepInput[] = [...Array.from({ length: 15 }, (_, i) => ({ id: `r${i}`, state: 'running' as const, on: i < 3 ? 'pod-s' : 'pod-m' })), { id: 'q1', state: 'queued' }];
    const { w, sources } = world({ pods: [small, mid], steps });
    const tab = createPowerTab({ sources });
    const before = await tab.view({ width: 1200 });
    check('before: 18 slots, 15 running', fact(before, 'Slot limit') === '18' && fact(before, 'Steps running now') === '15 of 18');
    w.pods = [small];
    const v = await tab.view({ width: 1200 });
    check('a pod lost: the limit is worked out again, from and to', /Mid pod was lost: the slot limit went from 18 to 3/.test(byId(v, 'slot-again')?.text ?? ''), byId(v, 'slot-again'));
    check('a pod lost: no running step is stopped; new ones wait, and it says so', /12 running steps are past the limit of 3\. None is stopped/.test(byId(v, 'slot-over')?.text ?? '') && /new steps wait/.test(byId(v, 'slot-again').text));
    check('a pod lost: it is no longer listed', !grid(v).rows.some((r: any) => r.cells[0].text.startsWith('Mid pod')));
    w.pods = [small, { ...mid, state: 'lost' }];
    const v2 = await tab.view({ width: 1200 });
    check('a pod RunPod says is lost is listed as Lost, carrying nothing', grid(v2).rows.some((r: any) => r.cells[0].text === 'Mid pod (Lost)' && r.cells[3].text === '0'));
    valid('a pod lost', v);
  }

  /* ---------------------------------------------------------------- the spending limit as what runs out first */
  {
    const { sources } = world({ pods: [small, mid, big], spending: { perHour: 1 } });
    const tab = createPowerTab({ sources });
    const v = await tab.view({ width: 1200 });
    check('spending: it is what runs out first', fact(v, 'Runs out first') === 'The spending limit' && /^The spending limit runs out first: \$1\.00 an hour pays for/.test(byId(v, 'slot-why').text), byId(v, 'slot-why').text);
    check('spending: fewer slots than the power carries', Number(fact(v, 'Slot limit')) < 49);
    check('spending: it says what the spending limit is, in plain words', byId(v, 'slot-spending')?.text === POWER_PLAIN.spending);
    valid('spending', v);
  }

  /* ---------------------------------------------------------------- the Claude accounts as what runs out first */
  {
    const { sources } = world({ pods: [big], accounts: [{ id: 'a', atOnce: 4 }, { id: 'b', atOnce: 2 }] });
    const v = await createPowerTab({ sources }).view({ width: 1200 });
    check('accounts: their usage limits run out first, with a plain line', fact(v, 'Runs out first') === 'The Claude accounts\' usage limits' && fact(v, 'Slot limit') === '6' && byId(v, 'slot-accounts')?.text === POWER_PLAIN.accounts);
  }

  /* ---------------------------------------------------------------- expected use: a guess until enough was measured */
  {
    const steps: StepInput[] = [{ id: 'r1', state: 'running', on: 'pod-m' }, { id: 'q1', state: 'queued' }, { id: 'q2', state: 'queued' }];
    const few = await createPowerTab({ sources: world({ pods: [mid], steps, history: measured(3) }).sources }).view({ width: 1200 });
    check('few measured: it says it is a guess', /A guess/.test(byId(few, 'step-said').text) && words(byId(few, 'totals')).includes('A guess') && /This is a guess/.test(byId(few, 'expected-said').text));
    const enough = await createPowerTab({ sources: world({ pods: [mid], steps }).sources }).view({ width: 1200 });
    check('enough measured: it is from what steps really used, no guess', !/A guess/.test(byId(enough, 'step-said').text) && /from the last 20 measured steps/.test(byId(enough, 'step-said').text), byId(enough, 'step-said').text);
    check('expected use of the running and queued steps is shown', /1 running step and 2 queued are expected to use about 3 cores and 6 GB/.test(byId(enough, 'expected-said').text), byId(enough, 'expected-said').text);
  }

  /* ---------------------------------------------------------------- his own number too high, then back to automatic */
  {
    const { sources } = world({ pods: [small] });
    const slots = memorySlots();
    const shop = madeUpBuyer();
    const tab = createPowerTab({ sources, slots: slots.store, buyer: shop.buyer });
    const asked = await tab.run('power.own', {});
    let v = await tab.view({ width: 1200 });
    check('own number: a tap opens the question, with the number field', asked.ok && v.dialog?.id === 'power-own' && v.dialog.blocks.some((b: any) => b.kind === 'form' && b.fields[0].kind === 'number'));
    const bad = await tab.run('power.own', { value: 0 });
    check('own number: 0 is refused in plain words, nothing saved', !bad.ok && bad.code === 'invalid' && !slots.writes.length);
    const r = await tab.run('power.own', { value: 14 });
    v = await tab.view({ width: 1200 });
    check('own number: his number takes the place of automatic, kept as a row', r.ok && fact(v, 'Slot limit') === '14' && fact(v, 'How it is set') === 'Your own number' && (slots.row() as any)?.slots === 14);
    check('own number too high: it says so and what would be needed', /Your number, 14, is more than the power can carry \(3\)/.test(byId(v, 'slot-too-high')?.text ?? '') && /more cores/.test(byId(v, 'slot-too-high').text), byId(v, 'slot-too-high'));
    check('own number too high: it offers a buy, asked first, and back to automatic', byId(v, 'slot-too-high').actions.some((a: any) => a.command === 'runpod.power.buy') && byId(v, 'slot-too-high').actions.some((a: any) => a.command === 'runpod.power.automatic'));
    check('own number: the toolbar shows Back to automatic', words(byId(v, 'power-tools')).includes('Back to automatic'));
    valid('own number too high', v);
    const back = await tab.run('power.automatic');
    v = await tab.view({ width: 1200 });
    check('back to automatic: the worked-out limit again, kept as a row', back.ok && /Back to automatic/.test(back.said) && fact(v, 'Slot limit') === '3' && fact(v, 'How it is set') === 'Automatic' && (slots.row() as any)?.mode === 'automatic');
    check('back to automatic: no too-high note is left', !byId(v, 'slot-too-high'));
    const again = await tab.run('power.automatic');
    check('back to automatic twice: says it already was', again.ok && /already automatic/.test(again.said));
    const fresh = createPowerTab({ sources, slots: slots.store });
    await fresh.run('power.own', { words: '5' });
    const other = createPowerTab({ sources, slots: slots.store });
    const v3 = await other.view({ width: 1200 });
    check('the setting is read from its row: another run of the tab sees his number', fact(v3, 'Slot limit') === '5');
  }

  /* ---------------------------------------------------------------- more than 12 slots full at once */
  {
    const steps: StepInput[] = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, state: 'running' as const, on: 'pod-b' }));
    const v = await createPowerTab({ sources: world({ pods: [big], steps }).sources }).view({ width: 1200 });
    check('more than 12 full: no fixed top of 12 on RunPod', fact(v, 'Slot limit') === '31' && fact(v, 'Steps running now') === '14 of 31');
    check('more than 12 full: nothing is over the limit', !byId(v, 'slot-over'));
  }

  /* ---------------------------------------------------------------- the VPS alone */
  {
    const { sources } = world({ side: 'vps', pods: [], vps });
    const v = await createPowerTab({ sources }).view({ width: 1200 });
    check('VPS alone: listed with its CPU, nothing else', grid(v).rows.map((r: any) => r.cells[1].text).join() === 'VPS,CPU');
    check('VPS alone: slots are on the VPS, with room kept for the live apps', fact(v, 'Slots are on') === 'the VPS' && /kept for the live apps/.test(byId(v, 'slot-why').text) && fact(v, 'Slot limit') === '6', byId(v, 'slot-why').text);
    check('VPS alone: the plain line for the VPS is there', words(v).includes(POWER_PLAIN.vps));
    valid('VPS alone', v);
  }

  /* ---------------------------------------------------------------- buying: nothing without a yes */
  {
    const { w, sources } = world({ pods: [small] });
    const shop = madeUpBuyer();
    const tab = createPowerTab({ sources, buyer: shop.buyer });
    let v = await tab.view({ width: 1200 });
    const buyPress = presses(v).find((p: any) => p.id === 'buy-cpu-8');
    check('what buying more would give: this size, this many more slots, this much per hour', /8-core pod: 7 more slots, \$0\.32 an hour/.test(byId(v, 'buy-cpu-8').title) && buyPress);
    check('another pod like one he has is offered too', byId(v, 'buy-like-pod-s'));
    const r = await tab.run(local(buyPress.command), buyPress.args);
    v = await tab.view({ width: 1200 });
    check('buy: it asks first, with the price per hour, and buys nothing', r.ok && r.waiting === true && !shop.bought.length && v.dialog?.id === 'power-ask' && words(v.dialog).includes('$0.32'));
    check('buy: the dialog has Yes and No, Not now keeps nothing', v.dialog.actions.map((a: any) => a.command).join() === 'runpod.power.no,runpod.power.yes' && v.dialog.close.command === 'runpod.power.close');
    valid('buy ask', v);
    await tab.run('power.close');
    check('closing the question buys nothing', !shop.bought.length && !(await tab.view({})).dialog);
    const r2 = await tab.run('power.buy', { words: '8-core' });
    await tab.run('power.no', { ask: r2.ask });
    check('No buys nothing', !shop.bought.length);
    const r3 = await tab.run('power.yes', { ask: 'ask-999' });
    check('a yes to nothing asked buys nothing', !r3.ok && !shop.bought.length);
    const r4 = await tab.run('power.buy', { option: 'cpu-8' });
    w.pods = [small, { id: 'pod-new', name: 'New pod', cores: 8, memGb: 32, perHour: 0.32 }];
    const yes = await tab.run('power.yes', { ask: r4.ask });
    check('only the yes buys, once, and the limit is worked out again', yes.ok && shop.bought.join() === 'cpu-8' && /10 step slots/.test(yes.said), yes);
    const twice = await tab.run('power.yes', { ask: r4.ask });
    check('a yes is used once', !twice.ok && shop.bought.length === 1);
    const v5 = await tab.view({});
    check('the new pod shows as added, the limit from and to', /New pod was added: the slot limit went from 3 to 10/.test(byId(v5, 'slot-again')?.text ?? ''), byId(v5, 'slot-again'));
  }

  /* ---------------------------------------------------------------- the real wiring: guard-gated buying */
  {
    const calls: string[] = [];
    const guard: any = {
      listPods: async () => ({ ok: true, data: [{ id: 'p1', name: 'Builder', status: 'RUNNING', cost: 0.32, cpu: { id: 'cpu3g', vcpuCount: 8 }, disk: 20 }, { id: 'p2', name: 'Chat', status: 'EXITED', cost: 0.69, gpu: { id: 'NVIDIA RTX 4090', count: 1 }, vcpuCount: 6, memoryInGb: 31 }] }),
      cpuTypes: async () => ({ ok: true, data: [{ id: 'cpu3g', name: 'General', ramGbPerVcpu: 4, vcpu: { min: 2, max: 32 }, price: { securePerVcpu: 0.04 } }] }),
      gpuTypes: async () => ({ ok: true, data: [{ id: 'NVIDIA RTX 4090', name: 'RTX 4090', memory: 24 }] }),
      getLimit: async () => 2,
      createPod: async (input: any, y: any = {}) => { calls.push(`create ${y.yes ?? 'no-yes'}`); return y.yes ? { ok: true, data: { name: input.name } } : { ok: false, code: 'ask', message: 'asks', ask: { id: 'g-ask-1', what: `Make a new pod "${input.name}".`, perHour: 0.32 } }; },
      no: async (id: string) => { calls.push(`no ${id}`); return { ok: true }; },
    };
    const mapped = podFromRunpod((await guard.listPods()).data[0], (await guard.cpuTypes()).data, (await guard.gpuTypes()).data);
    check('a RunPod pod as the model takes it: cores and memory from its CPU type', mapped.cores === 8 && mapped.memGb === 32 && mapped.state === 'running' && mapped.perHour === 0.32);
    const gpuMapped = podFromRunpod((await guard.listPods()).data[1], [], (await guard.gpuTypes()).data);
    check('a RunPod GPU pod: its GPU and graphics memory, stopped', gpuMapped.gpus?.[0]?.memGb === 24 && gpuMapped.cores === 6 && gpuMapped.state === 'stopped');
    check('offers: 8, 16 and 32 cores of the cheapest CPU type, with the price', offersFromRunpod((await guard.cpuTypes()).data).map((o) => `${o.cores}:${o.perHour}`).join() === '8:0.32,16:0.64,32:1.28');
    const { powerSources } = await import('./power');
    const slots = memorySlots();
    const table = { rows: new Map<string, unknown>(), get: async (id: string) => table.rows.get(id) ?? null, put: async (id: string, d: unknown) => { table.rows.set(id, d); } };
    const tab = createPowerTab({ sources: powerSources({ guard, usage: { history: async () => historyOf(measured(20)) } }), slots: powerSlotStore(table), buyer: powerBuyer(guard) });
    void slots;
    const v = await tab.view({ width: 390 });
    check('wired: the pods come from the guard, the spending limit from its most per hour', grid(v).rows.some((r: any) => r.cells[0].text === 'Builder') && /Chat \(Stopped\)/.test(words(grid(v))));
    check('wired: where the slots are is not read without the shell, and it says so', /where the slots are/.test(byId(v, 'power-unread')?.text ?? ''));
    const r = await tab.run('power.buy', { option: 'cpu-cpu3g-16' });
    check('wired: a buy only asks the guard (no yes), and nothing is made', r.ok && r.waiting && calls.join() === 'create no-yes');
    const y = await tab.run('power.yes', {});
    check('wired: the yes makes it through the guard, with that ask', y.ok && calls.join() === 'create no-yes,create g-ask-1', calls);
    await tab.run('power.buy', { option: 'like-p2' });
    await tab.run('power.no', {});
    check('wired: another like a pod he has asks too; No tells the guard', calls.slice(-2).join() === 'create no-yes,no g-ask-1', calls);
    await tab.run('power.own', { value: 3 });
    check('wired: his own number is the slot-setting row', (table.rows.get('slot-setting') as any)?.slots === 3);
  }

  /* ---------------------------------------------------------------- a source not answering */
  {
    const { w, sources } = world({ pods: [small, mid] });
    const tab = createPowerTab({ sources });
    await tab.view({});
    w.down.add('pods');
    const v = await tab.view({ width: 1200 });
    check('a source not answering: what it last said is shown, and it is named', /the pods: what was read last is shown/.test(byId(v, 'power-unread')?.text ?? '') && fact(v, 'Slot limit') === '18');
    valid('a source not answering', v);
  }

  /* ---------------------------------------------------------------- a phone: no sideways page scroll */
  {
    const long: PodInput = { ...mid, id: 'pod-long', name: 'A very long pod name that goes on and on past the width of any phone screen you could hold' };
    const { sources } = world({ pods: [long, gpuPod], vps, steps: [{ id: 'q', state: 'queued' }] });
    const tab = createPowerTab({ sources, buyer: madeUpBuyer().buyer });
    const pv = await tab.view({ width: 390 });
    const g = grid(pv);
    check('phone: two columns, the name takes the room that is left', g.columns.length === 2 && g.columns[0].size === 'main');
    check('phone: what it has and what it is good for stacked under the name', g.rows.every((r: any) => /:/.test(r.cells[0].sub)));
    check('phone: nothing unbroken and no fixed width', all(pv).every((b) => !b.mono) && !/"(?:width|minWidth|min-width|nowrap|noWrap)"/.test(words(pv)));
    valid('phone', pv, true);
    const pv2 = await tab.view({ width: 390 });
    check('phone: drawing again is the same page (no jumping)', words(pv) === words(pv2));
  }

  /* ---------------------------------------------------------------- every technical word has a plain line */
  {
    const { sources } = world({ pods: [gpuPod, small], vps, spending: { perHour: 0.2 } });
    const v = await createPowerTab({ sources, buyer: madeUpBuyer().buyer }).view({ width: 1200 });
    const text = words(v);
    const missing = (['power', 'pod', 'vps', 'cpu', 'memory', 'gpu', 'slot', 'automatic', 'expected', 'spending', 'buy'] as const).filter((k) => !text.includes(POWER_PLAIN[k]));
    check('every technical word on the page has its plain line', !missing.length, missing);
  }

  /* ---------------------------------------------------------------- every press is a command of the tab */
  {
    const { sources } = world({ pods: [small], steps: [{ id: 'r', state: 'running', on: 'pod-s' }] });
    const tab = createPowerTab({ sources, buyer: madeUpBuyer().buyer, slots: memorySlots().store });
    await tab.run('power.own', { value: 9 });
    const v = await tab.view({ width: 1200 });
    const known = new Set([...POWER_TAB_MANIFEST.map((c) => `runpod.${c.id}`), 'runpod.tab.show']);
    const stray = presses(v).filter((p: any) => !known.has(p.command));
    check('every press on the tab is one of its commands', !stray.length, stray.map((p: any) => p.command));
    check('every press has an address', presses(v).every((p: any) => /^view:amberx-desktop\/panel:runpod\/tab:power\/button:/.test(p.address)));
    const bad = await tab.run('power.nope');
    check('an unknown command is a plain no', !bad.ok && bad.code === 'not_available');
  }

  /* ---------------------------------------------------------------- the screen through the shell */
  {
    const away = await powerTab.screen({ tab: 'power', narrow: true, run: async () => ({ ok: false, message: 'The shell did not answer.' }) }) as any[];
    check('the shell not answering is a state on the tab, with a way on', away[0]?.kind === 'state' && /could not be read/.test(away[0].title) && away[0].actions[0].command === 'runpod.tab.show');
    const tab = createPowerTab({ sources: world({ pods: [small] }).sources });
    const drawn: any = await powerTab.screen({ tab: 'power', narrow: false, width: 1200, run: async (c: string, a: any) => tab.run(c.replace(/^runpod\./, ''), a) as any });
    check('the screen draws what runpod.power.view answers', Array.isArray(drawn.blocks) && drawn.blocks[0].id === 'power-head');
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
    const folders = readPluginFolders(path.resolve(here, '..', '..')).filter((f: any) => f.folder === 'runpod')
      .map((f: any) => ({ ...f, files: Object.fromEntries(Object.entries(f.files ?? {}).filter(([k]) => !k.startsWith('browser/'))) }));
    const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
    const storeOf = (o: string) => ownerStore(data, o);
    const shell = createAmberxShell({ store: storeOf });
    const loader = createPluginLoader({ shell, source: pluginSource(folders), store: storeOf });
    const loaded = await loader.load('runpod');
    check('the plugin loads with the Power tab in it', loaded.ok, loaded);
    const ids = new Set(shell.commands('runpod').map((c) => c.id));
    check('every Power tab command is registered', POWER_TAB_MANIFEST.every((c) => ids.has(`runpod.${c.id}`)), POWER_TAB_MANIFEST.filter((c) => !ids.has(`runpod.${c.id}`)).map((c) => c.id));
    const pv: any = await shell.run('runpod.power.view', { width: 390 });
    // no key: no pods; the VPS the console runs on is read all the same (index.ts), so only its rows are listed
    check('the tab draws through the shell (no key: no pods, only the VPS)', pv.ok && Array.isArray(pv.blocks) && grid(pv).rows.every((r: any) => /^row-vps/.test(String(r.id))), pv);
    const allIds = new Set(shell.commands().map((c) => c.id));
    const missing = presses(pv).filter((x: any) => !allIds.has(x.command));
    check('every press on it is a registered command', !missing.length, missing.map((x: any) => x.command));
    const heard: any = await shell.voice('what is the slot limit');
    check('by voice from the phone: "what is the slot limit" answers the number and why', heard.ok && /step slots? at once/.test(heard.said ?? ''), heard);
    const own: any = await shell.voice('set my own slot limit to 7');
    check('by voice: "set my own slot limit to 7" sets his number', own.ok && /Your own number is on: 7/.test(own.said ?? ''), own);
    const auto: any = await shell.voice('slot limit back to automatic');
    check('by voice: "slot limit back to automatic" goes back', auto.ok && /Back to automatic/.test(auto.said ?? ''), auto);
    const un = await loader.uninstall('runpod');
    check('uninstalled, no Power tab command is left', un.ok && !shell.commands().some((c) => c.id.startsWith('runpod.power.')));
  }

  console.log(`${failed} failed, ${passed} passed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
