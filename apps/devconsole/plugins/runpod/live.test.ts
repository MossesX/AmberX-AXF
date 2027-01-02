/**
 * The RunPod app on the live console: the real plugin, loaded through the real shell and the host's own plugin source,
 * as the new console loads it.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/live.test.ts
 *
 * Made-up answers only: a made-up RunPod behind the service's own client (fetch), a made-up Claude handed to the
 * host's `amberx.claude.ask` (the door every plugin's context gets; nothing reaches a real Claude), a made-up Phone
 * Connect. Nothing reaches RunPod, Claude or the phone.
 *
 * Fails when:
 *   - a command plugin.json declares is not registered through the shell
 *   - a press on any tab (Claude, Pods, Website, Lessons, Power), the strip or the Ask Claude box is not a registered
 *     command, or runs nothing (the Website's live picture and side panel are left to the step that connects them)
 *   - a question in the Claude tab, or in the Ask Claude box under another tab, is not answered by Claude through
 *     amberx.claude.ask, or is not in the chat's table after a reload
 *   - with read-aloud on, an answer does not carry `speak`; Talk does not ask the desk to listen
 *   - a pod the chat makes is not in the Pods tab
 *   - a pod running too long, or low credits, sends no warning to the phone, or more than one
 *   - the title bar badge does not show the running pods
 *   - Stop all pods does not ask first, or after the yes a pod of the made-up RunPod is still running
 *   - after a reload a tab does not draw
 *   - uninstalled, anything of it is left
 */
import { pageActions, pageProblems, type PageDoc } from '../../../../framework/core/engines/page';
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';
import type { CpuType, GpuType, Pod } from './service/client';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};

const GPUS: GpuType[] = [
  { id: 'NVIDIA RTX 4090', name: 'RTX 4090', memory: 24, secure: true, community: true, price: { secure: 0.5, community: 0.34 }, maxCount: 8, availability: 'HIGH' },
];
const CPUS: CpuType[] = [
  { id: 'cpu3g', name: 'General', group: 'cpu3', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 4, price: { securePerVcpu: 0.04 }, availability: 'HIGH' },
];
const HOUR = 3_600_000;

/* ---------------------------------------------------------------- a made-up RunPod, behind the service's own client */
const rp = {
  // a pod started on the RunPod account outside the app, three hours ago: over the 1 hour warning set below
  pods: [{ id: 'outside1', name: 'Left running', status: 'RUNNING', cost: 0.25, gpu: null, cpu: { vcpuCount: 2 }, disk: 20, template: null, startedAt: new Date(Date.now() - 3 * HOUR).toISOString() }] as Pod[],
  balance: 10,
  calls: [] as string[],
};
const answer = (status: number, body: unknown) => ({ status, ok: status < 400, text: async () => (body === undefined ? '' : JSON.stringify(body)), body: null });
const madeUpFetch = async (u: string, init: { method: string; body?: string }) => {
  const at = new URL(u); const route = at.pathname; const m = init.method;
  rp.calls.push(`${m} ${route}`);
  if (m === 'GET' && route === '/v2/pods') return answer(200, { pods: rp.pods });
  if (m === 'POST' && route === '/v2/pods') {
    const input = JSON.parse(init.body ?? '{}');
    const pod: Pod = { id: `made${rp.pods.length + 1}`, name: input.name, status: 'RUNNING', cost: 0.5 * (input.gpu?.count ?? 1), gpu: input.gpu ?? null, cpu: input.cpu ?? null, disk: input.disk ?? 20, template: input.templateId ?? null, startedAt: new Date().toISOString() };
    rp.pods.push(pod);
    return answer(200, pod);
  }
  const one = route.match(/^\/v2\/pods\/([^/]+)(\/action)?$/);
  if (one) {
    const pod = rp.pods.find((x) => x.id === one[1]);
    if (!pod) return answer(404, { error: 'not found' });
    if (one[2]) { const act = JSON.parse(init.body ?? '{}').action; pod.status = act === 'stop' ? 'EXITED' : 'RUNNING'; }
    return answer(200, pod);
  }
  if (route === '/v2/catalog/gpus') return answer(200, { gpus: GPUS });
  if (route === '/v2/catalog/cpus') return answer(200, { cpus: CPUS });
  if (route === '/v2/templates') return answer(200, { templates: [{ id: 'tpl-torch', name: 'PyTorch 2.4', image: 'runpod/pytorch:2.4' }] });
  if (route === '/v2/billing/balance') return answer(200, { balanceAmount: rp.balance, billingMode: 'PREPAID' });
  if (route === '/v2/account/limits') return answer(200, { spendRate: { limit: null, current: 0 } });
  return answer(404, { error: 'not made up' });
};

/* ---------------------------------------------------------------- a made-up Claude, behind amberx.claude.ask */
const asked: Array<{ purpose: string; prompt: string }> = [];
const madeUpClaude = async (a: { system?: unknown; prompt?: unknown; purpose?: unknown }) => {
  const purpose = String(a.purpose ?? ''); const prompt = String(a.prompt ?? '');
  asked.push({ purpose, prompt });
  if (purpose === 'runpod.newpod.pick') return { purpose, text: JSON.stringify({ compute: 'gpu', type: 'NVIDIA RTX 4090', count: 1, diskGb: 40, template: 'tpl-torch', reason: 'A 4090 makes pictures fast.' }) };
  return { purpose, text: 'Made-up Claude: a GPU is the chip that does the heavy work.' };
};

const walk = (bs: any[]): any[] => { const out: any[] = []; for (const b of bs ?? []) { out.push(b); if (Array.isArray(b.blocks)) out.push(...walk(b.blocks)); } return out; };
const presses = (doc: any): any[] => [...pageActions({ blocks: doc.blocks ?? [] } as PageDoc), ...(doc.dialog ? [...(doc.dialog.actions ?? []), doc.dialog.close].filter(Boolean) : [])];
/** the Website's live picture and side panel: connected by a later step of this build */
const LATER = /^runpod\.website\./;
/** presses that spend money or remove: each is tested on its own below or in its tab's test */
const SPENDS = /\.(?:new\.yes|new\.cheaper|yes|delete|stop-all|close\.stop|restart|start|change|answer)$/;

async function main() {
  const path: any = await import(/* @vite-ignore */ `node:${'path'}`);
  const url: any = await import(/* @vite-ignore */ `node:${'url'}`);
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const folders = readPluginFolders(path.resolve(here, '..')).filter((f: any) => f.folder === 'runpod');
  const manifest = folders[0]!.manifest as any;
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const storeOf = (o: string): PluginStore => ownerStore(data, o);
  const told: any[] = [];

  const boot = async () => {
    const shell = createAmberxShell({ store: storeOf });
    // Phone Connect, made up: what the phone would be told
    shell.install({ id: 'phone-connect', label: 'Phone Connect (made up)', commands: [{ id: 'tell', label: 'Tell my phone', run: (args: any) => { told.push(args); return { queued: true }; } }] } as any);
    const loader = createPluginLoader({ shell, source: pluginSource(folders, { claude: madeUpClaude as any, log: () => {} }), store: storeOf });
    const loaded = await loader.load('runpod');
    return { shell, loader, loaded, run: (c: string, a: Record<string, unknown> = {}) => shell.run(c, a) as Promise<any> };
  };

  const realFetch = (globalThis as any).fetch;
  (globalThis as any).fetch = madeUpFetch;
  try {
    const a = await boot();
    check('the plugin loads through the host\'s plugin source', a.loaded.ok, a.loaded);
    const registered = new Set(a.shell.commands('runpod').map((c) => c.id));
    const missing = (manifest.commands as any[]).map((c) => `runpod.${c.id}`).filter((id) => !registered.has(id));
    check(`every command plugin.json declares is registered (${manifest.commands.length})`, !missing.length, missing);
    const known = new Set(a.shell.commands().map((c) => c.id));

    // the warnings set low enough to fire on the made-up RunPod, a most per hour, then the key (Connect looks at once)
    const h = await a.run('runpod.settings.set', { key: 'podHoursMax', value: 1 });
    const c = await a.run('runpod.settings.set', { key: 'lowCredits', value: 50 });
    const lim = await a.run('runpod.connect.limit', { value: 5 });
    const key = await a.run('runpod.connect.save', { key: 'rpa_MADEUPKEY0123456789ABCDEF' });
    check('a key, a most per hour and the two warnings are set', key.ok && lim.ok && h.ok && c.ok, [key, lim, h, c]);

    /* ---------------------------------------------------------------- the first draw: the strip, the badge, the warnings */
    const first = await a.run('runpod.screen', { width: 1200 });
    check('the page is a valid page@1 document', first.ok && !pageProblems(first).length, pageProblems(first));
    check('the app opens on the Claude tab', walk(first.blocks).some((b) => b.id === 'claude-box'), first.blocks.map((b: any) => b.id));
    const strip = walk(first.blocks).find((b) => b.id === 'strip');
    check('the strip shows RunPod\'s pods running and the credits left', strip && /^1/.test(strip.items.find((x: any) => x.id === 'running')?.text ?? '') && /10\.00/.test(JSON.stringify(strip)), strip);
    check('the title bar badge shows the running pods', /^1 running/.test(first.titleBar?.pods?.text ?? ''), first.titleBar);
    const over = told.filter((n) => /runpod-overtime-outside1/.test(n.key));
    const low = told.filter((n) => /runpod-credits-low/.test(n.key));
    check('a pod running too long sends one warning to his phone', over.length === 1 && /Left running/.test(over[0].title), told);
    check('low credits send one warning to his phone', low.length === 1 && /\$10\.00/.test(low[0].title), told);

    /* ---------------------------------------------------------------- the Claude tab */
    const q1 = await a.run('runpod.chat.say', { words: 'what is a gpu' });
    check('a question in the Claude tab is answered by Claude through amberx.claude.ask', q1.ok && /Made-up Claude/.test(q1.said ?? '') && asked.some((x) => x.purpose === 'runpod.chat' && /what is a gpu/i.test(x.prompt)), q1);
    check('with read-aloud off, the answer is text only', !q1.speak);
    const ra = await a.run('runpod.chat.read-aloud', { on: true });
    check('read-aloud turns on (the setting on axHub)', ra.ok && ra.on === true && (await a.run('runpod.settings')).settings?.find((s: any) => s.key === 'chatReadAloud')?.value === true, ra);
    const q2 = await a.run('runpod.chat.say', { words: 'what does a pod cost' });
    check('with read-aloud on, the answer carries speak for the desk', q2.ok && typeof q2.speak === 'string' && q2.speak === q2.said, q2);
    const talk = await a.run('runpod.chat.talk');
    check('Talk asks the desk to listen once and send it to chat.say', talk.ok && talk.listen?.command === 'runpod.chat.say' && talk.listen?.arg === 'words', talk);
    await a.run('runpod.chat.read-aloud', { on: false });

    // the Ask Claude box under another tab
    await a.run('runpod.tab.show', { tab: 'pods' });
    const onPods = await a.run('runpod.screen', { width: 390 });
    const box = walk(onPods.blocks).find((b) => b.id === 'chatbox');
    const ask = box?.actions?.find((x: any) => x.id === 'chatbox-ask');
    check('the Ask Claude box is under the Pods tab, and its press is a registered command', !!ask && known.has(ask.command), box);
    const viaBox = await a.run(ask.command, { ...(ask.args ?? {}), words: 'is anything running' });
    check('a question in the Ask Claude box is answered by Claude', viaBox.ok && typeof viaBox.said === 'string' && viaBox.said.length > 0, viaBox);
    const afterBox = await a.run('runpod.tabs');
    check('the Ask Claude box opens the Claude tab with the answer', afterBox.tabs.find((t: any) => t.inView)?.id === 'claude', afterBox.tabs);
    const talkBox = box.actions.find((x: any) => x.id === 'chatbox-talk');
    const tb = await a.run(talkBox.command, talkBox.args ?? {});
    check('Talk under another tab listens for the chat', tb.ok && tb.listen?.command === 'runpod.chat.say', tb);

    // a pod from the chat: a card, then the yes; the Pods tab lists it
    const card = await a.run('runpod.chat.say', { words: 'set up a 4090' });
    check('a pod asked for in the chat comes back as a card, nothing made yet', card.ok && !!card.card && rp.pods.length === 1, [card, rp.pods.length]);
    const yes = await a.run('runpod.chat.say', { words: 'yeah' });
    check('"yeah" makes it on RunPod', yes.ok && rp.pods.length === 2, [yes, rp.calls.slice(-5)]);
    const pods = await a.run('runpod.pods.view', { width: 1200 });
    check('the pod the chat made is in the Pods tab', JSON.stringify(pods.blocks).includes(rp.pods[1]!.name), pods.blocks.map((b: any) => b.id));
    const two = await a.run('runpod.screen', { width: 1200 });
    check('the badge counts it (RunPod\'s list is read again after the yes)', /^2 running/.test(two.titleBar?.pods?.text ?? ''), two.titleBar);

    /* ---------------------------------------------------------------- every press on every tab runs something */
    const dead: string[] = []; const unknown: string[] = []; const later: string[] = [];
    let total = 0;
    for (const tab of ['claude', 'pods', 'website', 'lessons', 'power']) {
      await a.run('runpod.tab.show', { tab });
      const doc = await a.run('runpod.screen', { width: 390 });
      check(`the ${tab} tab draws a valid page`, doc.ok && !pageProblems(doc).length, pageProblems(doc));
      for (const x of presses(doc)) {
        total++;
        if (LATER.test(x.command)) { later.push(x.command); continue; }
        if (!known.has(x.command)) { unknown.push(`${tab}: ${x.command}`); continue; }
        if (x.disabled || SPENDS.test(x.command)) continue;
        const r = await a.run(x.command, { ...(x.args ?? {}), ...(x.fields?.includes('words') ? { words: 'what is running' } : {}) });
        if (!(r.ok || (r.message && r.code !== 'not_available'))) dead.push(`${tab}: ${x.command} ${JSON.stringify(r).slice(0, 160)}`);
        await a.run('runpod.tab.show', { tab });
      }
    }
    check(`every press on every tab is a registered command (${total} presses)`, total > 20 && !unknown.length, unknown);
    check('every press on every tab runs something', !dead.length, dead);
    if (later.length) console.log(`  (left for the Website step: ${[...new Set(later)].join(', ')})`);

    /* ---------------------------------------------------------------- one warning each, not one a look */
    const before = told.length;
    await a.run('runpod.pods.stop-all.keep');
    await a.run('runpod.screen', { width: 1200 });

    /* ---------------------------------------------------------------- Stop all pods */
    // (the presses above stopped the chat's pod from the Pods tab: start it again on RunPod, so two are running)
    rp.pods.forEach((p) => { p.status = 'RUNNING'; });
    await a.run('runpod.pods.refresh');
    await a.run('runpod.connect.test');
    const askStop = await a.run('runpod.pods.stop-all');
    check('Stop all pods asks first, naming every pod, and stops nothing', askStop.ok && askStop.waiting === true && rp.pods.every((p) => p.status === 'RUNNING' && (askStop.pods ?? []).some((n: string) => n === p.name || n.includes(p.name) || p.name.includes(n))), [askStop, rp.pods.map((p) => p.name)]);
    const stripAsk = walk((await a.run('runpod.screen', { width: 1200 })).blocks).find((b) => b.id === 'strip-ask');
    const stripYes = stripAsk?.actions?.find((x: any) => x.id === 'strip-stop-yes');
    check('the strip shows the question with its yes', !!stripYes && known.has(stripYes.command), stripAsk);
    const stopped = await a.run(stripYes.command, stripYes.args ?? {});
    check('after the yes every pod of the made-up RunPod is stopped', stopped.ok && rp.pods.every((p) => p.status === 'EXITED'), [stopped, rp.pods.map((p) => `${p.id}:${p.status}`)]);
    const none = await a.run('runpod.screen', { width: 1200 });
    check('the badge says none are running', /^None running/.test(none.titleBar?.pods?.text ?? ''), none.titleBar);
    check('no warning was sent twice', told.length === before && told.filter((n) => /overtime/.test(n.key)).length === 1 && told.filter((n) => /credits-low/.test(n.key)).length === 1, told.map((n) => n.key));

    await a.loader.uninstall('runpod');
  } finally { (globalThis as any).fetch = realFetch; }
}

/**
 * A restart: the same store, a new shell. The chat kept in the plugin's table is drawn again; each tab draws.
 * (Uninstall removes the rows, so this copy is booted beside the first one, not after its uninstall.)
 */
async function reload() {
  const path: any = await import(/* @vite-ignore */ `node:${'path'}`);
  const url: any = await import(/* @vite-ignore */ `node:${'url'}`);
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const folders = readPluginFolders(path.resolve(here, '..')).filter((f: any) => f.folder === 'runpod');
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const storeOf = (o: string): PluginStore => ownerStore(data, o);
  const boot = async () => {
    const shell = createAmberxShell({ store: storeOf });
    shell.install({ id: 'phone-connect', label: 'Phone Connect (made up)', commands: [{ id: 'tell', label: 'Tell my phone', run: () => ({ queued: true }) }] } as any);
    const loader = createPluginLoader({ shell, source: pluginSource(folders, { claude: madeUpClaude as any, log: () => {} }), store: storeOf });
    const loaded = await loader.load('runpod');
    return { shell, loader, loaded, run: (c: string, a: Record<string, unknown> = {}) => shell.run(c, a) as Promise<any> };
  };
  const realFetch = (globalThis as any).fetch;
  (globalThis as any).fetch = madeUpFetch;
  try {
    const a = await boot();
    await a.run('runpod.connect.save', { key: 'rpa_MADEUPKEY0123456789ABCDEF' });
    await a.run('runpod.chat.say', { words: 'kept across a reload please' });
    await a.run('runpod.tab.show', { tab: 'lessons' });
    const box = walk((await a.run('runpod.screen', { width: 390 })).blocks).find((b) => b.id === 'chatbox');
    const ask = box?.actions?.find((x: any) => x.id === 'chatbox-ask');
    await a.run(ask.command, { ...(ask.args ?? {}), words: 'asked from the lessons tab' });
    const mine = ownerStore(data, 'plugins/runpod');
    const keys = ((await mine.list()).items as any[]).map((i) => (typeof i === 'string' ? i : i.key ?? i.path ?? i.id)).map(String);
    const values = await Promise.all(keys.map((k) => mine.value(k.replace(/^plugins\/runpod\//, '')).catch(() => null)));
    check('the chat is rows of the plugin\'s own chat table on axHub', JSON.stringify(values).includes('kept across a reload please') && keys.some((k) => /chat/.test(k)), keys);

    const b = await boot();
    check('after a reload the plugin loads again', b.loaded.ok, b.loaded);
    const claude = await b.run('runpod.screen', { width: 1200 });
    const words = JSON.stringify(claude.blocks);
    check('after a reload the Claude tab shows the question from the Claude tab and its answer', words.includes('kept across a reload please') && words.includes('Made-up Claude'), claude.blocks.map((x: any) => x.id));
    check('after a reload the Claude tab shows the question from the Ask Claude box', words.includes('asked from the lessons tab'));
    for (const tab of ['claude', 'pods', 'website', 'lessons', 'power']) {
      const shown = await b.run('runpod.tab.show', { tab });
      const doc = await b.run('runpod.screen', { width: 390 });
      check(`after a reload the ${tab} tab works`, shown.ok && doc.ok && !pageProblems(doc).length && doc.blocks.length > 1, [shown, pageProblems(doc)]);
    }
    const readAloud = await b.run('runpod.chat.read-aloud', { on: true });
    const spoken = await b.run('runpod.chat.say', { words: 'say it out loud' });
    check('after a reload read-aloud still works', readAloud.ok && typeof spoken.speak === 'string', spoken);

    const un = await b.loader.uninstall('runpod');
    await a.loader.uninstall('runpod').catch(() => undefined);
    const left = b.shell.commands().filter((x) => x.id.startsWith('runpod.')).map((x) => x.id);
    let kept: unknown[] = [];
    try { kept = (await ownerStore(data, 'plugins/runpod').list()).items; } catch { kept = []; }
    check('uninstalled, no command, row or setting of it is left', un.ok && !left.length && kept.length === 0, { un, left, kept: kept.length });
  } finally { (globalThis as any).fetch = realFetch; }
}

async function run() {
  await main();
  await reload();
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod on the live console: ${passed} checks`);
  proc.exit(failed ? 1 : 0);
}

void run().catch((e) => { console.error(e); proc.exit(1); });
