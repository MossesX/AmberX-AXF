/**
 * The Builds tab (runpod-builds) watches the build slots and changes nothing. Made-up answers only: Build Studio is a
 * stand-in app on the real shell that answers what the test says, the RunPod app is a stand-in too, and nothing
 * reaches RunPod, the pipeline or axHub.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod-builds/screen.test.ts
 *
 * Fails when:
 *   - the plugin breaks the shell's plugin contract, is not a tab plugin, asks for a pod, or is not under Add tab
 *   - a page (all free, all full, some on each, no build pods, the pipeline paused, Build Studio missing) is not a
 *     page@1 document, a piece of it cannot be picked in edit mode, or it shows the wrong thing
 *   - on a phone a slot's grid has more than two columns (it would scroll sideways)
 *   - anything on its pages, or any command it sends, could start, stop or queue a build or change the switch
 *   - a tap on a slot does not open that build in Build Studio, or a tap on the switch does not open the switch
 *   - it does not work by voice
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugin } from '../../../../framework/core/amberx-plugin-contract';
import { ICON_NAMES } from '../../../../framework/core/icon-names';
import { editPageProblems } from '../../../../framework/core/edit-pages';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';
import { APP_COMMANDS, APP_ID, TAB_COMMANDS, tabPluginProblems } from '../runpod/tabs/contract';
import { createTabRegistry } from '../runpod/tabs/registry';
import { OPEN_CALLS, WATCH_CALLS, ranFor, readLook } from './screen';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);
const ID = 'runpod-builds';

/* ------------------------------------------------------------------ made-up answers of Build Studio */

const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
interface Made { total: number; busy: Array<{ build: string; title: string; step: string; n: number; stepTitle: string; min: number; where?: 'runpod' | 'vps'; pod?: string }>; where: 'vps' | 'runpod'; paused?: string | false; perHourNow?: number; spent?: number; waiting?: string }
function made(m: Made) {
  const slots = [
    ...m.busy.map((b, i) => ({ slot: i + 1, id: b.build, title: b.title, lane: 'live', step: b.step, stepTitle: b.stepTitle, n: b.n, since: ago(b.min), model: 'opus' })),
    ...Array.from({ length: Math.max(0, m.total - m.busy.length) }, (_x, i) => ({ slot: m.busy.length + i + 1, empty: true })),
  ];
  const builds = [...new Set(m.busy.map((b) => b.build))].map((id) => ({
    id, title: m.busy.find((b) => b.build === id)!.title,
    steps: m.busy.filter((b) => b.build === id).map((b) => ({ id: b.step, title: b.stepTitle, status: 'running', ...(b.where ? { place: { where: b.where, ...(b.pod ? { podName: b.pod } : {}) } } : {}) })),
  }));
  const rp = { id: 'runpod', label: 'RunPod slots', said: 'RunPod', on: m.where === 'runpod', slots: m.total, pods: Math.ceil(m.total / 2), perHour: 0.4 * Math.ceil(m.total / 2) };
  const run = { vps: m.busy.filter((b) => b.where !== 'runpod').length, runpod: m.busy.filter((b) => b.where === 'runpod').length };
  return {
    slots: { slots: { total: m.total, used: m.busy.length, free: Math.max(0, m.total - m.busy.length), over: m.busy.length > m.total, slots }, said: '' },
    running: { lane: 'live', builds, control: { paused: !!m.paused, why: m.paused || '' }, said: '' },
    switch: {
      switch: {
        where: m.where, said: m.where === 'runpod' ? 'RunPod' : 'VPS', label: m.where === 'runpod' ? 'RunPod slots' : 'VPS slots',
        sides: [{ id: 'vps', slots: m.total, pods: 0, perHour: 0 }, rp], perHourNow: m.perHourNow ?? 0,
        today: { day: '2027-01-02', spent: m.spent ?? 0, limit: 20, set: true, left: 20, reached: false, noticed: false },
        waiting: !!m.waiting, why: m.waiting ?? '', usingVps: false, running: run, line: m.where === 'runpod' ? 'RunPod slots are on: 4 slots on 2 build pods.' : 'VPS slots are on: 4 slots, nothing extra an hour.',
      },
      said: '',
    },
  };
}

const ALL_FREE: Made = { total: 4, busy: [], where: 'vps' };
const ALL_FULL: Made = {
  total: 4, where: 'runpod', perHourNow: 0.8, spent: 1.234,
  busy: [
    { build: 'b-one', title: 'RunPod app', step: 's1', n: 1, stepTitle: 'The app shell', min: 75, where: 'runpod', pod: 'build-pod-a' },
    { build: 'b-one', title: 'RunPod app', step: 's2', n: 2, stepTitle: 'The strip', min: 30, where: 'runpod', pod: 'build-pod-a' },
    { build: 'b-two', title: 'Skins gallery', step: 's1', n: 1, stepTitle: 'A very long step title that goes on and on so the words have to wrap on a phone screen without a sideways scroll', min: 4, where: 'runpod', pod: 'build-pod-b' },
    { build: 'b-two', title: 'Skins gallery', step: 's3', n: 3, stepTitle: 'Tests', min: 0, where: 'runpod', pod: 'build-pod-b' },
  ],
};
const SOME_EACH: Made = {
  total: 4, where: 'vps', perHourNow: 0.4, spent: 0.5,
  busy: [
    { build: 'b-one', title: 'RunPod app', step: 's4', n: 4, stepTitle: 'Builds tab', min: 12, where: 'runpod', pod: 'build-pod-a' },
    { build: 'b-three', title: 'Phone Connect', step: 's1', n: 1, stepTitle: 'Pairing', min: 3 },
    { build: 'b-three', title: 'Phone Connect', step: 's2', n: 2, stepTitle: 'Approvals', min: 2, where: 'vps' },
  ],
};
const NO_PODS: Made = { total: 3, where: 'runpod', waiting: 'RunPod slots are on, but no most-per-day limit is set.', busy: [{ build: 'b-three', title: 'Phone Connect', step: 's1', n: 1, stepTitle: 'Pairing', min: 1 }] };
const PAUSED: Made = { ...SOME_EACH, paused: 'Brett paused it for the night' };

async function main() {
  const fs: any = await import('node:fs');
  const os: any = await import('node:os');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const studioManifest = JSON.parse(fs.readFileSync(path.join(here, '..', 'build-studio', 'plugin.json'), 'utf8'));
  const studioEffect = (local: string) => (studioManifest.commands as any[]).find((c) => c.id === local)?.effect;

  // the plugin is loaded from a copy of its folder, the way the host loads any plugin
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runpod-builds-'));
  try {
    fs.mkdirSync(path.join(root, ID));
    for (const f of fs.readdirSync(here)) if (!/\.test\./.test(f)) fs.copyFileSync(path.join(here, f), path.join(root, ID, f));

    /* ------------------------------------------------------------ the shell's plugin contract */

    const folder = readPluginFolders(root).find((f) => f.folder === ID)!;
    const kept = checkPlugin(folder, { lists: { icons: ICON_NAMES } });
    check('it keeps every rule of the shell\'s plugin contract', kept.ok, kept.findings.map((x) => `[${x.rule}] ${x.message}`).join('\n     '));
    check('it is a tab plugin: its plugin.json names the four tab commands', tabPluginProblems(folder.manifest).length === 0, tabPluginProblems(folder.manifest).join('\n     '));
    const m = folder.manifest as any;
    check('every command has words to say, and every setting a plain name, a type and a default', m.commands.every((c: any) => c.label && c.phrases?.length) && m.settings.every((x: any) => x.key && x.label && x.type && x.default !== undefined));
    check('its code imports only its own screen', !/\bfrom\s+['"](?!\.\/screen['"])/.test(folder.files['index.ts'] ?? '') && !/\bfrom\s+['"]/.test(folder.files['screen.ts'] ?? ''));

    /* ------------------------------------------------------------ nothing in it can change a build: by its source */

    const source = Object.values(folder.files).join('\n');
    const named = [...source.matchAll(/\$\{STUDIO\}\.([a-z][a-z0-9.-]*)/g)].map((x) => x[1]!);
    check('it names Build Studio\'s read commands only', named.length >= 5 && named.every((c) => studioEffect(c) === 'read'), j(named.map((c) => [c, studioEffect(c)])));
    check('every command it may send to Build Studio is a read command', [...Object.values(WATCH_CALLS), OPEN_CALLS.build, OPEN_CALLS.switch].every((c) => c.startsWith('build-studio.') && studioEffect(c.slice('build-studio.'.length)) === 'read'));
    const CHANGERS = /['"`](?:build-studio\.)?(?:queue|pend|emergency|test-lane|recall|pause|resume|step\.kill|step\.keep|builds-at-once|step-slots|slots\.runpod|slots\.vps|slots\.fallback|slots\.day-limit|driver\.take|driver\.release|pipeline\.report|pipeline\.hello|runpod\.pod\.(?:start|stop)|pods\.stop-all)['"`]/;
    check('its code holds no command that starts, stops or queues a build or changes the switch', !CHANGERS.test(source), String(source.match(CHANGERS)?.[0]));
    check('its own commands change nothing but the RunPod app\'s tabs (Open Builds in a RunPod tab)', (m.commands as any[]).filter((c) => c.effect === 'change' || c.effect === 'remove').map((c) => c.id).join() === 'open');

    /* ------------------------------------------------------------ the real shell, with a stand-in Build Studio */

    const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
    const store = (owner: string): PluginStore => ownerStore(data, owner);
    const shell = createAmberxShell({ store });
    const loader = createPluginLoader({ shell, store, source: () => pluginSource(readPluginFolders(root), { root })() });
    let answers = made(ALL_FREE);
    const sent: Array<{ command: string; args: Record<string, unknown> }> = [];
    const stand = (local: string, run: (args: Record<string, unknown>) => unknown) => ({ id: local, label: `Stand-in ${local}`, effect: studioEffect(local), phrases: [`stand-in build studio ${local.replace(/[.-]/g, ' ')}`], run: (args: Record<string, unknown>) => { sent.push({ command: `build-studio.${local}`, args }); return run(args); } });
    // every command of the real Build Studio, so a changing one would be seen if it were sent
    const studioCommands = (studioManifest.commands as any[]).map((c) => c.id as string);
    const installStudio = () => shell.install({
      id: 'build-studio', label: 'Build Studio', kind: 'app',
      commands: studioCommands.map((local) => stand(local, (args) => {
        if (local === 'pipeline.slots') return answers.slots;
        if (local === 'pipeline.running') return answers.running;
        if (local === 'slots.which') return answers.switch;
        if (local === 'plan') return { plan: { id: args.id }, said: 'shown' };
        if (local === 'brake') return { said: 'shown' };
        return { said: `${local} ran` };
      })),
    });
    const loaded = await loader.load(ID);
    check('the host loads it from its folder alone', loaded.ok, j(loaded));

    const page = shell.engines.get('page') as any;
    const draw = async (m2: Made | null, width = 1280) => {
      if (m2) answers = made(m2);
      const r = await shell.run(`${ID}.${TAB_COMMANDS.screen}`, { tab: 't1', width });
      return r as any;
    };
    const grid = (p: any) => p.blocks.find((b: any) => b.id === 'slots').blocks[0];
    const facts = (p: any) => p.blocks.find((b: any) => b.id === 'pods').blocks.find((b: any) => b.kind === 'facts');
    const rowsText = (p: any) => grid(p).rows.map((r: any) => r.cells.map((c: any) => [c.text, c.sub, c.chip?.label].filter(Boolean).join(' ')).join(' | '));
    const allActions = (p: any) => page.pageActions(p) as any[];

    // Build Studio missing first: it says so and breaks nothing
    const missing = await draw(ALL_FREE);
    check('with Build Studio missing the page says so, and nothing breaks', missing.ok && missing.blocks.some((b: any) => b.kind === 'state' && b.id === 'not-answering' && /not answering/.test(b.title)) && page.pageProblems(missing).length === 0, j(missing.blocks));
    const missTap = await shell.run(`${ID}.switch.open`);
    check('with Build Studio missing a tap on the switch says so', missTap.ok && missTap.shown === false && /not installed/.test(String(missTap.said)), j(missTap));
    check('Build Studio stands in', installStudio().ok);

    const pages: Array<[string, any]> = [];
    const keep = (name: string, p: any) => { pages.push([name, p]); return p; };

    // all free
    const free = keep('all free', await draw(ALL_FREE));
    check('all free: every slot says free, and where the next step goes', grid(free).rows.length === 4 && rowsText(free).every((t: string) => /Free/.test(t) && /next step goes to VPS/.test(t)), j(rowsText(free)));
    check('all free: the head says so, and a free slot has no press', /All 4 build slots are free/.test(free.said) && grid(free).rows.every((r: any) => !r.action));
    check('all free: no build pods, said in words', free.blocks.find((b: any) => b.id === 'pods').blocks.some((b: any) => b.id === 'no-pods' && /No build pods are running/.test(b.title) && /runs on the VPS/.test(b.text)));
    check('all free: the switch shows VPS slots', free.blocks.find((b: any) => b.id === 'switch').blocks[0].items[0].text === 'VPS slots');

    // all full
    const full = keep('all full', await draw(ALL_FULL));
    const fullRows = rowsText(full);
    check('all full: every slot shows its step, its build, how long it ran and RunPod', fullRows.length === 4 && /Step 1: The app shell/.test(fullRows[0]) && /From RunPod app/.test(fullRows[0]) && /1 hour 15 minutes/.test(fullRows[0]) && fullRows.every((t: string) => /RunPod/.test(t) && /Busy/.test(t)), j(fullRows));
    check('all full: the head says every slot is busy', /All 4 build slots are busy\. 4 on RunPod/.test(full.said), full.said);
    const fullFacts = facts(full).items.map((x: any) => `${x.label}: ${x.value}`);
    check('all full: build pods, how busy, the price an hour and what they cost today', j(fullFacts) === j(['Build pods: 2 running', 'How busy: 4 of 4 slots (100%)', 'Price per hour: $0.80 an hour', 'Spent today (UTC): $1.23']), j(fullFacts));
    check('all full: the switch shows RunPod slots', full.blocks.find((b: any) => b.id === 'switch').blocks[0].items[0].text === 'RunPod slots');

    // some on each
    const each = keep('some on each', await draw(SOME_EACH));
    const eachRows = rowsText(each);
    check('some on each: one on RunPod, two on the VPS (a step with no place ran on the VPS), one free', /RunPod/.test(eachRows[0]) && /build-pod-a/.test(eachRows[0]) && /VPS/.test(eachRows[1]) && /VPS/.test(eachRows[2]) && /Free/.test(eachRows[3]), j(eachRows));
    check('some on each: said with both sides', /3 of 4 build slots are busy\. 1 on RunPod, 2 on VPS/.test(each.said), each.said);
    check('some on each: one build pod, one of its two slots busy', j(facts(each).items.slice(0, 2).map((x: any) => x.value)) === j(['1 running', '1 of 2 slots (50%)']), j(facts(each).items));

    // no build pods, RunPod on and waiting
    const none = keep('no build pods', await draw(NO_PODS));
    check('no build pods: said in words, with RunPod on it says when one starts', none.blocks.find((b: any) => b.id === 'pods').blocks.some((b: any) => b.id === 'no-pods' && /starts when a step needs one/.test(b.text)));
    check('no build pods: the switch says new steps wait, and why', /New steps wait: RunPod slots are on, but no most-per-day limit is set/.test(none.blocks.find((b: any) => b.id === 'switch').blocks[1].text) && none.blocks.find((b: any) => b.id === 'switch').blocks[0].items[0].tone === 'warning');

    // the pipeline paused
    const paused = keep('the pipeline paused', await draw(PAUSED));
    const note = paused.blocks.find((b: any) => b.id === 'paused');
    check('the pipeline paused: a note says it, why, and that running steps finish', note?.kind === 'note' && /Brett paused it for the night/.test(note.text) && /Steps that run finish/.test(note.text) && !(note.actions ?? []).length && /The pipeline is paused/.test(paused.said), j(note));
    check('not paused: no such note', !each.blocks.some((b: any) => b.id === 'paused'));

    // on a phone
    const phone = keep('on a phone', await draw(ALL_FULL, 390));
    check('on a phone it is drawn narrow, the slots in two columns, the rest in the lines under them', phone.narrow === true && full.narrow === false && grid(phone).columns.length === 2 && grid(full).columns.length === 4 && /Slot 3: Step 1: A very long step title/.test(grid(phone).rows[2].cells[0].text) && /Running for 4 minutes on build-pod-b/.test(grid(phone).rows[2].cells[0].sub), j(grid(phone).rows[2]));
    check('the page reads itself again, as often as its setting says', free.refresh === 10 && (await (async () => { await shell.run(`${ID}.settings.set`, { key: 'refreshSeconds', value: 5 }); const r = await draw(null); await shell.run(`${ID}.settings.reset`, { key: 'refreshSeconds' }); return r.refresh === 5; })()));

    /* ------------------------------------------------------------ every page: page@1, edit mode, looks, and no changing press */

    const allowedPress = new Set([`${ID}.build.open`, `${ID}.switch.open`]);
    for (const [name, p] of pages) {
      check(`${name}: a page@1 document`, page.pageProblems(p).length === 0, j(page.pageProblems(p)));
      check(`${name}: every piece can be picked in edit mode (an id and a name on each)`, editPageProblems(p).length === 0, editPageProblems(p).join('\n     '));
      check(`${name}: every press only opens something in Build Studio`, allActions(p).every((a) => allowedPress.has(a.command) && !a.confirm && a.tone !== 'danger'), j(allActions(p).map((a) => a.command)));
      check(`${name}: no press starts, stops or queues anything, or flips the switch`, allActions(p).every((a) => !/\b(start|stop|queue|pause|resume|kill|turn|switch to|cancel|give up)\b/i.test(`${a.label} ${a.id}`)), j(allActions(p).map((a) => a.label)));
      check(`${name}: no look of its own: no colours, sizes or styles in the page`, !/#[0-9a-f]{3,8}\b|\d(px|rem|em)\b|"style"|rgb\(/i.test(j(p.blocks)));
      check(`${name}: every status is a word`, JSON.stringify(p.blocks).match(/"chip":\{[^}]*\}/g)?.every((c: string) => /"label":"[A-Za-z]/.test(c)) ?? true);
    }

    /* ------------------------------------------------------------ taps open, never change */

    answers = made(SOME_EACH);
    sent.length = 0;
    const row0 = grid(each).rows[0];
    const tap = await shell.run(row0.action.command, row0.action.args);
    check('a tap on a busy slot opens that build in Build Studio', tap.ok && tap.shown === true && sent.some((x) => x.command === OPEN_CALLS.build && x.args.id === 'b-one' && x.args.step === 's4'), j({ tap, sent }));
    const sw = each.blocks.find((b: any) => b.id === 'switch').blocks[0].items[0].action;
    const swTap = await shell.run(sw.command, sw.args ?? {});
    check('a tap on the switch\'s state opens the switch in Build Studio (Settings, Pipeline)', swTap.ok && swTap.shown === true && sent.some((x) => x.command === OPEN_CALLS.switch), j(swTap));
    const freeTap = await shell.run(`${ID}.build.open`, { slot: 4 });
    check('asked for a free slot it says there is no build in it', freeTap.ok && freeTap.shown === false && /Slot 4 is free/.test(String(freeTap.said)), j(freeTap));
    check('everything it sent to Build Studio, on every page and tap, was a read command', sent.length > 0 && sent.every((x) => studioEffect(x.command.slice('build-studio.'.length)) === 'read'), j([...new Set(sent.map((x) => x.command))]));

    /* ------------------------------------------------------------ by voice */

    sent.length = 0;
    const said = await shell.voice('what is in the build slots');
    check('by voice: "what is in the build slots" says each slot and where it runs', said.ok && /3 of 4 build slots are busy/.test(String(said.said)) && /Slot 1: step 4 of RunPod app, on RunPod/.test(String(said.said)), j(said));
    const spoken = await shell.voice('open the build in slot 2');
    check('by voice: "open the build in slot 2" opens Phone Connect\'s build in Build Studio', spoken.ok && spoken.shown === true && sent.some((x) => x.command === OPEN_CALLS.build && x.args.id === 'b-three'), j(spoken));
    const swVoice = await shell.voice('open the slots switch');
    check('by voice: "open the slots switch" opens it in Build Studio', swVoice.ok && swVoice.shown === true, j(swVoice));
    check('by voice too, only read commands reached Build Studio', sent.every((x) => studioEffect(x.command.slice('build-studio.'.length)) === 'read'));

    /* ------------------------------------------------------------ it shows under Add tab, and needs no pod */

    const appAsked: string[] = [];
    shell.install({
      id: APP_ID, label: 'RunPod', kind: 'app',
      commands: [{ id: APP_COMMANDS.addTab, label: 'Add a tab', phrases: ['runpod add tab *'], run: (args) => { appAsked.push(String(args.plugin)); return { tab: `tab-of-${String(args.plugin)}` }; } }],
    });
    const registry = createTabRegistry({ run: (c, a) => shell.run(c, a) });
    const found = await registry.find();
    const line = found.tabs.find((t) => t.plugin === ID);
    check('it shows under Add tab, by its name, needing no pod', !!line && line.label === 'Builds' && line.pods === 0 && line.needs === 'No pod' && line.icon === 'build-studio' && found.refused.length === 0, j(found));
    check('its manifest says it needs no pod of its own', j(registry.manifest(ID)?.pods) === '[]');
    const opened = await shell.run(`${ID}.open`);
    check('Open Builds asks the RunPod app for a new tab of it', opened.ok && opened.opened === true && appAsked.join() === ID, j(opened));
    const told = await shell.run(`${ID}.${TAB_COMMANDS.open}`, { tab: 'tab-of-runpod-builds', key: 'made-up-key' });
    const closed = await shell.run(`${ID}.${TAB_COMMANDS.close}`, { tab: 'tab-of-runpod-builds' });
    check('it is told its tab opened and closed', told.ok && told.opened === true && closed.ok && closed.closed === true);

    /* ------------------------------------------------------------ the pure parts */

    check('how long a step ran, in words', j(['Not known', 'Under a minute', '1 minute', '59 minutes', '1 hour', '2 hours 5 minutes'].map((x) => x)) === j([null, 30_000, 60_000, 59 * 60_000, 60 * 60_000, 125 * 60_000].map((x) => ranFor(x as any))));
    const odd = readLook({ slots: { ok: true, slots: { total: 2, slots: [{ slot: 1, id: 'x', step: 's', since: 'not a date' }, 'junk'] } }, running: { ok: false }, switch: null }, NOW);
    check('odd answers are read as nothing, never thrown: a bad time is not known, a missing switch is said', odd.ok && odd.slots.length === 1 && odd.slots[0]!.runningMs === null && odd.slots[0]!.where === 'vps' && odd.switch === null && /the switch/.test(odd.problem), j(odd));

    await loader.uninstall(ID);
    check('uninstalled, none of its commands is left', !shell.commands().some((c: any) => String(c.id).startsWith(`${ID}.`)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => {
  console.log(`runpod-builds: ${passed} passed, ${failed} failed`);
  if (failed) proc.exitCode = 1;
}).catch((e) => {
  console.error(e);
  proc.exitCode = 1;
});
