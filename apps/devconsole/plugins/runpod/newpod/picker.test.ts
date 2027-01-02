/**
 * New pod from plain words (`picker.ts`, with the dialog `screen.ts`). Made-up answers only: a made-up RunPod behind
 * the real guard (`service/guard.ts`), a made-up Claude. Nothing here reaches RunPod or Claude.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/newpod/picker.test.ts
 *
 * Fails when:
 *   - plain words do not end in a pick with the reason, the real price per hour and a cheaper choice, and a yes
 *   - anything reaches RunPod's "make a pod" without Brett's yes (pick, No, closing the dialog)
 *   - the cheaper choice is not cheaper, does not say what it gives up, or is not what The cheaper one makes
 *   - a pick that is not in RunPod's list (type, template) is not thrown out; a price is taken from Claude
 *   - what Brett names (a part, a disk, a count, CPU only) is not what he gets
 *   - a pick over the most-per-hour limit is not shown as refused with why, or can still be made
 *   - RunPod or Claude not answering breaks the dialog instead of saying so
 *   - a technical word has no plain line; a press is not a registered command; "new pod for …" by voice fails
 */
import { createGuard, type RunpodGuard } from '../service/index';
import type { CpuType, GpuType, Pod, RunpodClient, RunpodResult, Template } from '../service/client';
import type { RunpodKeyStore } from '../service/keystore';
import type { PluginTable } from '../../../../../framework/core/amberx-plugin-contract';
import { pageProblems, type PageDoc } from '../../../../../framework/core/engines/page';
import { answerOf, checkPlan, createPodPicker, namedIn, refusalOf, type ClaudeAsk } from './picker';
import { NEWPOD_COMMANDS, NEWPOD_MANIFEST, NEWPOD_PLAIN, createNewPodScreen } from './screen';
import { createSetups } from './setups';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};

/* ---------------------------------------------------------------- a made-up RunPod and a made-up Claude */

const GPUS: GpuType[] = [
  { id: 'NVIDIA RTX A4000', name: 'RTX A4000', memory: 16, secure: true, community: true, price: { secure: 0.25, community: 0.17 }, maxCount: 8, availability: 'HIGH' },
  { id: 'NVIDIA GeForce RTX 4090', name: 'RTX 4090', memory: 24, secure: true, community: true, price: { secure: 0.69, community: 0.44 }, maxCount: 8, availability: 'HIGH' },
  { id: 'NVIDIA A100 80GB PCIe', name: 'A100 80GB', memory: 80, secure: true, community: false, price: { secure: 1.64, community: 0 }, maxCount: 8, availability: 'LOW' },
  { id: 'NVIDIA H100 80GB HBM3', name: 'H100 80GB', memory: 80, secure: true, community: false, price: { secure: 2.99, community: 0 }, maxCount: 8, availability: 'NONE' },
];
const CPUS: CpuType[] = [
  { id: 'cpu3c', name: 'Compute', group: 'cpu3', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 2, price: { securePerVcpu: 0.03 }, availability: 'HIGH' },
  { id: 'cpu3g', name: 'General', group: 'cpu3', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 4, price: { securePerVcpu: 0.04 }, availability: 'HIGH' },
];
const TEMPLATES: Template[] = [
  { id: 'runpod-torch-v240', name: 'RunPod Pytorch 2.4', image: 'runpod/pytorch:2.4.0', category: 'NVIDIA' },
  { id: 'runpod-ubuntu', name: 'RunPod Ubuntu', image: 'runpod/base:ubuntu', category: 'CPU' },
  { id: 'sls-only', name: 'Serverless worker', serverless: true },
];

export function fakeRunpod() {
  const pods = new Map<string, Pod>();
  const calls: string[] = [];
  const made: any[] = [];
  let down = false;
  let n = 0;
  const off = (): RunpodResult<never> => ({ ok: false, code: 'not_answering', message: 'RunPod is not answering right now. Try again in a minute.' });
  const at = <T>(fn: () => RunpodResult<T>) => async (): Promise<RunpodResult<T>> => (down ? off() : fn());
  const client = {
    listPods: at(() => ({ ok: true, data: [...pods.values()] })),
    getPod: async (id: string) => (pods.has(id) ? { ok: true, data: pods.get(id)! } : { ok: false, code: 'not_found', message: 'RunPod has no such thing.' }),
    createPod: async (input: any) => {
      if (down) return off();
      calls.push(`create ${input.name}`); made.push(input);
      const p: Pod = { id: `pod${++n}xyz`, name: input.name, status: 'RUNNING', gpu: input.gpu ?? null, cpu: input.cpu ?? null, disk: input.disk, cloud: 'SECURE' };
      pods.set(p.id, p);
      return { ok: true, data: { ...p } };
    },
    gpuTypes: at(() => ({ ok: true, data: GPUS })),
    cpuTypes: at(() => ({ ok: true, data: CPUS })),
    templates: at(() => ({ ok: true, data: TEMPLATES })),
  } as unknown as RunpodClient;
  return { client, calls, made, setDown: (v: boolean) => { down = v; } };
}

export function memoryTable(): PluginTable & { rows_: Map<string, unknown>; down: (v: boolean) => void } {
  const rows = new Map<string, unknown>();
  let off = false;
  const no = () => { if (off) throw new Error('axHub is not answering'); };
  return {
    rows_: rows, down: (v) => { off = v; },
    get: async (r) => { no(); return rows.has(r) ? JSON.parse(JSON.stringify(rows.get(r))) : null; },
    put: async (r, d) => { no(); rows.set(r, JSON.parse(JSON.stringify(d))); },
    delete: async (r) => { no(); rows.delete(r); },
    rows: async () => { no(); return [...rows.keys()]; },
  };
}

/** a made-up Claude: answers what the test says, and keeps what it was asked */
export function fakeClaude(answer: unknown) {
  const asked: Array<{ system: string; prompt: string }> = [];
  let next: unknown = answer;
  const ask: ClaudeAsk = async (q) => {
    asked.push(q);
    if (next instanceof Error) throw next;
    return typeof next === 'string' ? next : `Here is my pick:\n\`\`\`json\n${JSON.stringify(next)}\n\`\`\``;
  };
  return { ask, asked, say: (v: unknown) => { next = v; } };
}

export function world(answer: unknown, limit = 5) {
  const rp = fakeRunpod();
  const settings = new Map<string, unknown>([['maxPerHour', limit]]);
  const guard: RunpodGuard = createGuard({
    keystore: {} as RunpodKeyStore, client: rp.client,
    settings: { get: async (k: string) => settings.get(k) ?? null, set: async (k: string, v: unknown) => { settings.set(k, v); return v; }, reset: async () => { settings.clear(); } } as any,
  });
  const claude = fakeClaude(answer);
  const picker = createPodPicker({ guard, claude: claude.ask });
  const table = memoryTable();
  const setups = createSetups({ table: () => table, now: () => Date.parse('2027-01-02T10:00:00Z') });
  let refreshed = 0;
  const screen = createNewPodScreen({ picker, setups, made: () => { refreshed++; } });
  return { rp, guard, claude, picker, setups, table, screen, settings, refreshed: () => refreshed };
}

const IMAGE_PICK = {
  compute: 'gpu', type: 'NVIDIA GeForce RTX 4090', count: 1, memoryGb: 32, diskGb: 80, template: 'runpod-torch-v240',
  reason: 'A 4090 trains a small image model quickly, and 24 GB of graphics memory is plenty for it.', perHour: 0.01,
  cheaper: { compute: 'gpu', type: 'NVIDIA RTX A4000', count: 1, givesUp: 'It takes about twice as long.' },
};

const asPage = (d: any): PageDoc => ({ kind: 'page', screen: 'runpod', title: 'Pods', address: 'view:amberx-desktop/panel:runpod/tab:pods', blocks: [], dialog: d } as any);
const words = (v: unknown) => JSON.stringify(v);
const press = (d: any, id: string) => [...(d?.actions ?? []), d?.close, ...walk(d?.blocks ?? []).flatMap((b: any) => [...(b.actions ?? []), ...(b.kind === 'actions' ? b.items : [])])].find((x: any) => x?.id === id);
function walk(bs: any[]): any[] { const out: any[] = []; for (const b of bs) { out.push(b); if (b.kind === 'section') out.push(...walk(b.blocks)); } return out; }
const local = (c: string) => c.replace(/^runpod\./, '');

async function main() {
  /* ---------------------------------------------------------------- plain words to a yes */
  {
    const w = world(IMAGE_PICK);
    await w.screen.open();
    let d: any = await w.screen.dialog();
    check('New pod opens on a box for the plain words', d?.id === 'pods-new' && walk(d.blocks).some((b: any) => b.kind === 'form' && b.fields.some((f: any) => f.id === 'words' && f.kind === 'area')), d);
    check('the dialog is a valid page@1 dialog (words box)', pageProblems(asPage(d)).length === 0, pageProblems(asPage(d)));
    const r = await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a small image model overnight' });
    check('Claude picks from plain words', r.ok && /RTX 4090/.test(r.said) && /\$0\.690 an hour/.test(r.said), r);
    check('Claude was given the real list: types, stock and prices', /RTX 4090/.test(w.claude.asked[0]!.prompt) && /0\.69/.test(w.claude.asked[0]!.prompt) && /HIGH/.test(w.claude.asked[0]!.prompt) && /runpod-torch-v240/.test(w.claude.asked[0]!.prompt));
    check('out-of-stock types and serverless templates are not offered to Claude', !/H100/.test(w.claude.asked[0]!.prompt) && !/sls-only/.test(w.claude.asked[0]!.prompt));
    d = await w.screen.dialog();
    const text = words(d);
    check('the pick shows with its reason', /Why Claude picked it/.test(text) && /trains a small image model quickly/.test(text));
    check('the price per hour is RunPod\'s, never the one Claude said', /\$0\.690/.test(text) && !/\$0\.010/.test(text));
    check('the pick shows GPU, graphics memory, disk and template', /RTX 4090/.test(text) && /24 GB/.test(text) && /80 GB/.test(text) && /RunPod Pytorch 2\.4/.test(text));
    check('a cheaper choice with what it gives up', /A cheaper choice: \$0\.250 an hour/.test(text) && /What you give up/.test(text) && /less graphics memory \(16 GB instead of 24 GB\)/i.test(text) && /twice as long/.test(text), text.slice(0, 400));
    check('every technical word has a plain line under it', [NEWPOD_PLAIN.gpu, NEWPOD_PLAIN.gpuMemory, NEWPOD_PLAIN.disk, NEWPOD_PLAIN.template, NEWPOD_PLAIN.perHour, NEWPOD_PLAIN.stock].every((p) => text.includes(p)));
    check('the pick dialog is valid page@1', pageProblems(asPage(d)).length === 0, pageProblems(asPage(d)));
    check('yes, the cheaper one, save and no are there', ['np-yes', 'np-cheaper', 'np-save', 'np-no'].every((id) => press(d, id)));
    check('picking started nothing on RunPod', w.rp.calls.length === 0, w.rp.calls);
    const yes = press(d, 'np-yes');
    const y = await w.screen.run(local(yes.command), yes.args ?? {});
    check('Brett\'s yes makes the pod on RunPod, once, as picked', y.ok && w.rp.calls.length === 1 && w.rp.made[0].gpu.id === 'NVIDIA GeForce RTX 4090' && w.rp.made[0].gpu.count === 1 && w.rp.made[0].volumeInGb === 80 && w.rp.made[0].templateId === 'runpod-torch-v240', { y, made: w.rp.made });
    check('after the yes the dialog says it was made and how to stop it', /Pod made/.test(words(await w.screen.dialog())) && /Stop it on the Pods tab/.test(words(await w.screen.dialog())) && w.refreshed() === 1);
  }

  /* ---------------------------------------------------------------- no yes starts nothing */
  {
    const w = world(IMAGE_PICK);
    await w.screen.open();
    await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a small image model' });
    const n = await w.screen.run(NEWPOD_COMMANDS.no);
    check('No closes the dialog and says nothing was started', n.ok && /Nothing was started/.test(n.said) && !w.screen.isOpen() && (await w.screen.dialog()) === null);
    check('no yes: nothing reached RunPod\'s "make a pod"', w.rp.calls.length === 0, w.rp.calls);
    const y = await w.screen.run(NEWPOD_COMMANDS.yes);
    check('a yes with nothing picked makes nothing', !y.ok && w.rp.calls.length === 0);
  }

  /* ---------------------------------------------------------------- the cheaper choice */
  {
    const w = world(IMAGE_PICK);
    await w.screen.open();
    await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a small image model' });
    const c = await w.screen.run(NEWPOD_COMMANDS.cheaper);
    check('The cheaper one makes the cheaper pod, not the pick', c.ok && w.rp.made.length === 1 && w.rp.made[0].gpu.id === 'NVIDIA RTX A4000', w.rp.made);
    // Claude's cheaper one is dearer: the picker finds its own step down
    const w2 = world({ ...IMAGE_PICK, cheaper: { compute: 'gpu', type: 'NVIDIA A100 80GB PCIe', count: 1, givesUp: 'nothing' } });
    const p = await w2.picker.pick('train a small image model');
    check('a cheaper choice that is not cheaper is replaced by a real step down', p.ok && p.cheaper?.typeId === 'NVIDIA RTX A4000' && p.cheaper.perHour < p.pick.perHour, p);
    const w3 = world({ ...IMAGE_PICK, type: 'NVIDIA RTX A4000', cheaper: null });
    const p3 = await w3.picker.pick('a small test job');
    check('the cheapest GPU that fits has no cheaper choice, and the dialog says so', p3.ok && p3.cheaper === null, p3);
    await w3.screen.open(); await w3.screen.run(NEWPOD_COMMANDS.pick, { words: 'a small test job' });
    const d3: any = await w3.screen.dialog();
    check('…and no cheaper-one press is drawn', /already the cheapest/.test(words(d3)) && !press(d3, 'np-cheaper'));
  }

  /* ---------------------------------------------------------------- a pick that is not in RunPod's list */
  {
    const w = world({ ...IMAGE_PICK, type: 'NVIDIA RTX 9090 Ti Super' });
    await w.screen.open();
    const r = await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a big model' });
    check('a GPU that RunPod does not list is thrown out', !r.ok && /not a GPU in RunPod's list/.test(r.said), r);
    check('the dialog says it was thrown out and how to go on', /thrown out/.test(words(await w.screen.dialog())) && /name the part you want/.test(words(await w.screen.dialog())));
    const t = await world({ ...IMAGE_PICK, template: 'my-secret-template' }).picker.pick('train a big model');
    check('a template that RunPod does not list is thrown out', !t.ok && t.code === 'not_in_list' && /template/.test(t.said), t);
    const s = await world({ ...IMAGE_PICK, template: 'sls-only' }).picker.pick('train a big model');
    check('a serverless template is not a pod template: thrown out', !s.ok && s.code === 'not_in_list', s);
    const h = await world({ ...IMAGE_PICK, type: 'NVIDIA H100 80GB HBM3' }).picker.pick('train a huge model');
    check('a type with none free is thrown out, said plainly', !h.ok && h.code === 'none_fits' && /no H100 80GB free/.test(h.said), h);
    const junk = await world('I think a 4090 would be nice!').picker.pick('train a model');
    check('an answer that is not JSON picks nothing', !junk.ok && junk.code === 'claude_failed', junk);
    const many = await world({ ...IMAGE_PICK, count: 12 }).picker.pick('train a model');
    check('more GPUs than a pod can have is thrown out', !many.ok && /at most 8/.test(many.said), many);
    check('the list check is by RunPod id or name, nothing else', checkPlan({ compute: 'gpu', typeId: 'rtx 4090', templateId: 'runpod-torch-v240', count: 1, memoryGb: 0, diskGb: 40 }, { gpus: GPUS, cpus: CPUS, templates: TEMPLATES }).ok
      && !checkPlan({ compute: 'gpu', typeId: '4090-ish', templateId: 'runpod-torch-v240', count: 1, memoryGb: 0, diskGb: 40 }, { gpus: GPUS, cpus: CPUS, templates: TEMPLATES }).ok);
    check('nothing thrown out reached RunPod', w.rp.calls.length === 0);
  }

  /* ---------------------------------------------------------------- what he names is what he gets */
  {
    const cat = { gpus: GPUS, cpus: CPUS, templates: TEMPLATES };
    const n = namedIn('two 4090s with a 200 GB disk and 64 GB of RAM', cat);
    check('a part, a count, a disk and memory are read from his words', n.gpuId === 'NVIDIA GeForce RTX 4090' && n.count === 2 && n.diskGb === 200 && n.memoryGb === 64, n);
    check('"H100 80GB" is the H100, not any 80 GB card', namedIn('an h100 80gb please', cat).gpuId === 'NVIDIA H100 80GB HBM3');
    check('CPU only, with cores', (() => { const c = namedIn('cpu only, 8 cores, for a website', cat); return c.compute === 'cpu' && c.count === 8; })());
    const w = world({ ...IMAGE_PICK, type: 'NVIDIA RTX A4000', count: 1, diskGb: 50 });
    const p = await w.picker.pick('fine-tune a model on two 4090s with 200 GB disk');
    check('named beats Claude: 2 × RTX 4090 and 200 GB, whatever Claude said', p.ok && p.pick.typeId === 'NVIDIA GeForce RTX 4090' && p.pick.count === 2 && p.pick.diskGb === 200 && Math.abs(p.pick.perHour - 1.38) < 1e-9, p);
    check('what he named is listed in plain words', p.ok && p.named.some((l) => /RTX 4090/.test(l)) && p.named.includes('2 GPUs') && p.named.includes('200 GB disk'), p.ok && p.named);
    check('Claude is told what he named', /2 GPUs/.test(w.claude.asked[0]!.prompt) && /200 GB disk/.test(w.claude.asked[0]!.prompt));
    const c = await world({ compute: 'cpu', type: 'cpu3g', count: 2, memoryGb: 16, diskGb: 20, template: 'runpod-ubuntu', reason: 'A website needs no GPU.' }).picker.pick('host a small website, cpu only');
    check('a CPU pick gets enough vCPUs for its memory, priced per vCPU', c.ok && c.pick.compute === 'cpu' && c.pick.count === 4 && c.pick.memoryGb === 16 && Math.abs(c.pick.perHour - 0.16) < 1e-9, c);
  }

  /* ---------------------------------------------------------------- over the limit */
  {
    const w = world(IMAGE_PICK, 0.5);
    await w.screen.open();
    const r = await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a small image model' });
    const d: any = await w.screen.dialog();
    check('a pick over the most-per-hour limit is shown as refused, with why', r.ok && /over your limit of \$0\.500 an hour/.test(words(d)) && /Refused/.test(words(d)), words(d).slice(0, 300));
    check('its yes cannot be pressed, and says why', /over your limit/.test(press(d, 'np-yes')?.disabled ?? ''), press(d, 'np-yes'));
    check('the cheaper one within the limit can still be made', !press(d, 'np-cheaper')?.disabled);
    const y = await w.screen.run(NEWPOD_COMMANDS.yes);
    check('a yes by voice over the limit is refused, nothing made', !y.ok && y.code === 'failed' && w.rp.calls.length === 0, y);
    const none = await world(IMAGE_PICK, 0).picker.pick('train a model');
    check('with no limit set, the pick is refused and says to set it', none.ok && /No most-per-hour limit is set/.test(none.pick.refused ?? ''), none);
    check('refusal words', refusalOf(1, 2) === undefined && /over your limit/.test(refusalOf(3, 2) ?? ''));
  }

  /* ---------------------------------------------------------------- RunPod or Claude not answering */
  {
    const w = world(IMAGE_PICK);
    await w.screen.open();
    w.rp.setDown(true);
    const r = await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a small image model' });
    const d: any = await w.screen.dialog();
    check('RunPod not answering: a plain no, the dialog stays up and says so', !r.ok && r.code === 'not_available' && /RunPod is not answering/.test(words(d)) && /Nothing was started/.test(r.said), r);
    check('RunPod down: Claude was not even asked', w.claude.asked.length === 0);
    check('RunPod down: the dialog is still a valid page', pageProblems(asPage(d)).length === 0);
    w.rp.setDown(false);
    await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a small image model' });
    w.rp.setDown(true);
    const y = await w.screen.run(NEWPOD_COMMANDS.yes);
    check('RunPod down at the yes: nothing made, said plainly, the pick kept to try again', !y.ok && /not answering/.test(y.said) && /RTX 4090/.test(words(await w.screen.dialog())), y);
    const c = world(new Error('timed out'));
    const cr = await c.picker.pick('train a small image model');
    check('Claude not answering: a plain no', !cr.ok && cr.code === 'not_answering' && /^Claude is not answering/.test(cr.said), cr);
    const slow = world(IMAGE_PICK);
    const late = createPodPicker({ guard: slow.guard, claude: () => new Promise(() => undefined), timeoutMs: 20 });
    const lr = await late.pick('train a model');
    check('Claude taking too long is not answering, not a hang', !lr.ok && lr.code === 'not_answering', lr);
  }

  /* ---------------------------------------------------------------- small parts */
  check('the JSON is found inside prose and fences', answerOf('ok:\n```json\n{"type":"x"}\n```')?.type === 'x' && answerOf('no json') === null);
  check('every dialog command is declared host, read, change or remove', NEWPOD_MANIFEST.every((c) => ['host', 'read', 'change', 'remove'].includes(c.effect)));
  check('the yes and the cheaper one are the app\'s own (never a tool of another session)', NEWPOD_MANIFEST.filter((c) => c.id === 'pods.new.yes' || c.id === 'pods.new.cheaper').every((c) => c.effect === 'host'));
  check('removing a setup is a remove (asked first)', NEWPOD_MANIFEST.find((c) => c.id === 'pods.setup.remove')?.effect === 'remove');

  /* ---------------------------------------------------------------- through the shell, by voice */
  {
    const path: any = await import(/* @vite-ignore */ `node:${'path'}`);
    const url: any = await import(/* @vite-ignore */ `node:${'url'}`);
    const { readPluginFolders } = await import('../../../server/files');
    const { pluginSource } = await import('../../../server/plugins');
    const { createAmberxShell } = await import('../../../../../framework/core/amberx-shell');
    const { createPluginLoader } = await import('../../../../../framework/core/amberx-plugin-loader');
    if (typeof createPluginLoader === 'function') {
      const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../../framework/core/data-store.${'mjs'}`);
      const here = path.dirname(url.fileURLToPath(import.meta.url));
      const folders = readPluginFolders(path.resolve(here, '..', '..')).filter((f: any) => f.folder === 'runpod')
        .map((f: any) => ({ ...f, files: Object.fromEntries(Object.entries(f.files ?? {}).filter(([k]) => !k.startsWith('browser/'))) }));
      const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
      const storeOf = (o: string) => ownerStore(data, o);
      const shell = createAmberxShell({ store: storeOf });
      const loader = createPluginLoader({ shell, source: pluginSource(folders), store: storeOf });
      const loaded = await loader.load('runpod');
      check('the plugin loads with New pod in it', loaded.ok, loaded);
      const ids = new Set(shell.commands('runpod').map((c: any) => c.id));
      check('every New pod command is registered', NEWPOD_MANIFEST.every((c) => ids.has(`runpod.${c.id}`)), NEWPOD_MANIFEST.filter((c) => !ids.has(`runpod.${c.id}`)).map((c) => c.id));
      await shell.run('runpod.pods.new', {});
      const v: any = await shell.run('runpod.pods.view', { width: 390 });
      const all = new Set(shell.commands().map((c: any) => c.id));
      const ps = [...(v.dialog?.actions ?? []), v.dialog?.close, ...walk(v.dialog?.blocks ?? []).flatMap((b: any) => [...(b.actions ?? []), ...(b.kind === 'actions' ? b.items : [])])].filter(Boolean);
      check('the New pod dialog comes up through the shell, every press a registered command', v.dialog?.id === 'pods-new' && ps.length > 0 && ps.every((x: any) => all.has(x.command)), ps.filter((x: any) => !all.has(x.command)).map((x: any) => x.command));
      const heard: any = await shell.voice('new pod for training a small image model');
      check('by voice from the phone: "new pod for …" answers in plain words, no RunPod key is a plain no', heard.ok === false && /RunPod key|not answering|Connect/i.test(heard.message ?? ''), heard);
      const setupsHeard: any = await shell.voice('list my pod setups');
      check('by voice: "list my pod setups" answers in words', setupsHeard.ok && /No setups are saved yet/.test(setupsHeard.said ?? ''), setupsHeard);
      const un = await loader.uninstall('runpod');
      check('uninstalled, no New pod command is left', un.ok && !shell.commands().some((c: any) => c.id.startsWith('runpod.pods.new') || c.id.startsWith('runpod.pods.setup')));
    } else check('the shell\'s plugin loader is found', false);
  }

  console.log(`${failed} failed, ${passed} passed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

// run when this file is run (setups.test.ts borrows its made-up RunPod and Claude without running these)
if (/picker\.test\.ts$/.test(String((globalThis as any).process?.argv?.[1] ?? ''))) main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
