/**
 * Build Studio keeps the shell's plugin contract (amberx-plugin@1, framework/core/AMBERX-PLUGIN-CONTRACT.md): it is
 * one folder, it talks to other plugins only through the shell, and it runs on its own.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/contract.test.ts
 *
 * The test reads the folder as the Dev Console's host reads it and names nothing of Build Studio's insides: whatever
 * commands, settings, tables and events its manifest lists are what is held to the contract, so the test keeps
 * holding as the plugin grows.
 *
 * Fails when:
 *   - its own contract (build-studio-contract@1) does not name sub-steps (the step field, one level, the fields, the
 *     actions, how a pipeline gets them), or the model and the pipeline hook do not keep what it says
 *   - its own folder: the folder breaks a rule of the contract (manifest, code that imports from outside the folder,
 *     anything stored by itself, another plugin named as needed), or a file of it reaches into the old console
 *   - through the shell only: a command of another plugin it runs is not asked through the shell, it asks the store
 *     for a part that is not its own, or it breaks when the plugin it asks answers nothing useful
 *   - on its own: with no other plugin around it (its app holding nothing else), it does not load, an action of its manifest is not a
 *     registered command with an address and words to say, a phrase of it does not reach its command, or a command
 *     breaks (answers `failed` or throws) instead of answering
 *   - nothing left behind: after an uninstall a command, a phrase, a nav entry or one saved row of it is still there
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { checkPlugin, type PluginFolder, type PluginManifest, type PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

const ID = 'build-studio';
/** What a command may answer with when it cannot do what was asked. `failed` is not one of them: that is a crash. */
const ANSWERS = Object.freeze(['invalid', 'not_available', 'not_signed_in']);
/** A command id written out where it is run: `ctx.run('<plugin>.<command>'` (any quote). */
const RUN_RE = /\.run\(\s*['"`]([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([a-z][a-z0-9]*(?:[.-][a-z0-9]+)*)['"`]/g;
/** The old console, spelled in parts so this file never holds the path it forbids. */
const OLD_CONSOLE_RE = new RegExp(['console', 'web'].join('-') + '|axf-' + 'console\\b');
/** Lines that read or load something: where a path into the old console would be a use of it, not a note about it. */
const USE_RE = /\b(?:import|require|fetch|from)\b|readFile|\.open\(/;

async function main() {
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const fs: any = await import('node:fs');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const pluginsDir = path.resolve(here, '..');

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  };

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);

  /* ---------------------------------------------------------------- its own folder */

  const mine = readPluginFolders(pluginsDir).find((f) => f.folder === ID);
  check('the host finds the build-studio folder', !!mine);
  if (!mine) { console.log(`build-studio contract: ${passed} passed, ${failed} failed`); proc.exit(1); return; }
  const manifest = (mine.manifest ?? {}) as PluginManifest;
  const kept = checkPlugin(mine);
  check('the folder keeps every rule of the plugin contract', kept.ok, kept.findings.map((f) => `[${f.rule}] ${f.message}`).join('\n     '));
  check('its id is its folder', manifest.id === ID, String(manifest.id));
  check('its code starts in index.ts', typeof mine.files['index.ts'] === 'string', Object.keys(mine.files).join(', '));
  check('its tests are not shipped as its code', !Object.keys(mine.files).some((f) => /\.test\.[a-z]+$/.test(f)), Object.keys(mine.files).join(', '));

  // every file of the folder, code or not: nothing in it reads or loads from the old console
  const reaches: string[] = [];
  const walk = (rel = '') => {
    for (const e of fs.readdirSync(path.join(here, rel), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(at); continue; }
      if (e.isSymbolicLink()) { reaches.push(`${at}: a link out of the folder`); continue; }
      if (/\.test\.[a-z]+$/.test(e.name) || !/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|sh|json)$/.test(e.name)) continue;
      const lines = String(fs.readFileSync(path.join(here, at), 'utf8')).split('\n');
      lines.forEach((line: string, i: number) => { if (OLD_CONSOLE_RE.test(line) && USE_RE.test(line)) reaches.push(`${at}:${i + 1}: ${line.trim().slice(0, 120)}`); });
    }
  };
  walk();
  check('no file of it reads or loads from the old console', reaches.length === 0, reaches.join('\n     '));

  /* ---------------------------------------------------------------- its own contract: sub-steps under a step */

  {
    const { CONTRACT } = await import('./contract');
    const M = await import('./model');
    const P = await import('./pipeline');
    const sub = CONTRACT.subSteps;
    check('the contract names sub-steps: the step field they are in, one level, their fields, what an edit may change and the most a step holds',
      sub.field === 'subSteps' && sub.levels === 1 && JSON.stringify(sub.fields) === JSON.stringify(['id', 'title', 'text', 'createdAt', 'updatedAt']) && JSON.stringify(sub.edit) === JSON.stringify(['title', 'text'])
      && Number.isInteger(sub.max) && sub.max >= 1 && !(sub.fields as readonly string[]).includes(sub.field), JSON.stringify(sub));
    check('it names every action on one, and the undo entry a removed one is kept in',
      JSON.stringify(sub.actions) === JSON.stringify(['add', 'edit', 'move-up', 'move-down', 'move-to-step', 'remove', 'undo-remove']) && sub.undoKind === 'sub-step' && sub.numbering === '<step>.<n>', JSON.stringify(sub.actions));
    check('it says how a pipeline gets them: in the step\'s text and its brief, under one heading line', JSON.stringify(sub.brief.in) === JSON.stringify(['text', 'brief']) && sub.brief.head.length > 10 && !sub.brief.head.includes('\n'), JSON.stringify(sub.brief));
    check('the contract is not to be written: it is frozen', Object.isFrozen(CONTRACT));
    // the model and the pipeline hook keep what the contract says
    const kept = M.normSubStep({ id: 'ss-a', title: 'A', text: 'B', done: true, model: 'opus', files: ['x'], subSteps: [{ title: 'deeper' }] });
    check('a sub-step as it is kept is exactly the contract\'s fields: nothing else, never sub-steps of its own', JSON.stringify(Object.keys(kept)) === JSON.stringify(sub.fields), JSON.stringify(kept));
    const step = M.normStep({ id: 's-a', title: 'S', text: 'T', [sub.field]: [{ id: 'ss-a', title: 'A', text: 'B' }, { id: 'ss-b', title: 'C', text: '' }] });
    check('they are kept in the step field the contract names, and a step with none has no such field', M.subStepCount(step) === 2 && Array.isArray(step[sub.field]) && !(sub.field in M.normStep({ id: 's-b', title: 'S' })) && !(sub.field in M.normStep({ id: 's-c', title: 'S', [sub.field]: [] })));
    check('they are numbered the way the contract says', JSON.stringify(M.numberedSubSteps(step, 3).map((x) => x.n)) === JSON.stringify(['3.1', '3.2']) && sub.numbering.replace('<step>', '3').replace('<n>', '2') === M.subStepNumber(3, 1));
    const sentStep = P.withSubSteps(step, 3);
    check('what a pipeline is sent holds them where the contract says, under its heading line', sentStep.text === `T\n\n${sub.brief.head}\n\n3.1 A\nB\n\n3.2 C` && P.stepBrief('', sentStep).includes(`${sub.brief.head}\n\n3.1 A\nB\n\n3.2 C`) && M.SUB_STEPS_HEAD === sub.brief.head, sentStep.text);
    check('the model keeps the contract\'s cap and undo kind', M.SUB_STEPS_MAX === sub.max && M.SUB_STEP_UNDO === sub.undoKind
      && M.subStepCount(M.normStep({ id: 's-d', title: 'S', [sub.field]: Array.from({ length: sub.max + 5 }, (_x, i) => ({ title: `u${i}` })) })) === sub.max);

    // the switch: RunPod slots or VPS slots, the same setting everywhere
    const sw = CONTRACT.slotsSwitch;
    check('the contract names the switch: VPS slots and RunPod slots, and it starts out on the VPS', JSON.stringify(sw.sides.map((x) => x.id)) === JSON.stringify(['vps', 'runpod']) && sw.default === 'vps' && sw.sides.every((x) => x.label && x.said && x.help), JSON.stringify(sw.sides));
    check('"use the VPS when RunPod is down" is off to begin with, and the most per day is not set (0) inside its range', sw.fallbackToVps.default === false && !!sw.fallbackToVps.label && sw.mostPerDay.default === 0 && sw.mostPerDay.min === 0 && sw.mostPerDay.max > 0, JSON.stringify([sw.fallbackToVps, sw.mostPerDay]));
    check('it says what "RunPod is down" means: no key, no credit, not answering', ['no_key', 'no_credit', 'not_answering'].every((c) => sw.down.includes(c)) && !sw.down.includes('over_limit') && !sw.down.includes('full'), JSON.stringify(sw.down));
    const D = await import('./dispatch');
    check('the model reads the switch from the contract, not a second list, and its sides are the dispatch\'s places',
      JSON.stringify(M.SLOTS_SIDES) === JSON.stringify(sw.sides.map((x) => x.id)) && JSON.stringify([...M.SLOTS_SIDES].sort()) === JSON.stringify([...D.WHERES].sort()) && M.SLOTS_SIDES.every((x) => M.SLOTS_SIDE_SAID[x] === D.WHERE_SAID[x])
      && M.SLOTS_SIDE_DEFAULT === sw.default && M.DAY_LIMIT_MAX === sw.mostPerDay.max && JSON.stringify(M.RUNPOD_DOWN) === JSON.stringify(sw.down));
    const start = M.normSlotsSwitch(null);
    check('a switch nobody set reads as the contract\'s start: VPS, the fallback off, no limit', start.where === 'vps' && start.fallbackToVps === false && start.mostPerDay === 0 && M.slotsSwitchIsDefault(start) && M.normSlotsSwitch({ where: 'moon', fallbackToVps: 'yes', mostPerDay: -4 }).where === 'vps' && M.slotsSwitchIsDefault(M.normSlotsSwitch({ where: 'moon', fallbackToVps: 'yes', mostPerDay: -4 })), JSON.stringify(start));
    check('what the pipeline reports names the same two places', P.stepWhere({ place: { where: 'runpod', podName: 'p' } }).whereSaid === M.SLOTS_SIDE_SAID.runpod && P.stepWhere({}).whereSaid === M.SLOTS_SIDE_SAID.vps);

    // the slot limit: worked out from the power, automatic to begin with, no fixed top on RunPod
    const lim = CONTRACT.pipelineControl.slotLimit;
    const byHand = CONTRACT.pipelineControl.stepSlots;
    check('the contract names the slot limit: automatic is how it starts out, his own number can take its place', lim.schema === 'build-studio-slot-limit@1' && lim.default === 'automatic' && JSON.stringify(lim.modes.map((x) => x.id)) === JSON.stringify(['automatic', 'own']) && lim.modes.every((x) => x.label && x.help) && lim.own.min === 1, JSON.stringify(lim.modes));
    check('the fixed top of 12 is gone on RunPod and stays on the VPS, where it is the top of the number set by hand', lim.top.runpod === null && lim.top.vps === byHand.max && byHand.max === 12 && byHand.default === 6 && !('max' in lim.own), JSON.stringify(lim.top));
    check('it says what can run out first: CPU, memory, the spending limit, the Claude accounts\' usage limits', JSON.stringify(lim.runsOut.map((x) => x.id)) === JSON.stringify(['cpu', 'memory', 'spending', 'accounts']) && lim.runsOut.every((x) => x.said));
    check('it is worked out again when a pod is added, changed, stopped or lost', ['pod_added', 'pod_changed', 'pod_stopped', 'pod_lost'].every((x) => lim.again.includes(x)) && lim.freshMs > 0);
    check('the model reads the slot limit from the contract, not a second list', M.SLOT_LIMIT_SCHEMA === lim.schema && M.SLOT_MODE_DEFAULT === lim.default && JSON.stringify(M.SLOT_MODES) === JSON.stringify(lim.modes.map((x) => x.id)) && M.slotsTop('vps') === lim.top.vps && M.slotsTop('runpod') === null
      && M.OWN_SLOTS_MIN === lim.own.min && lim.runsOut.every((x) => M.RUNS_OUT_SAID[x.id] === x.said) && M.SLOTS_SIDES.every((x) => x in lim.top));
    const keptLimit = M.normSlotLimit({ limit: 22, mode: 'automatic', automatic: 22, on: 'runpod', runsOutFirst: 'cpu', why: 'CPU runs out first.' });
    check('a limit past 12 is keptLimit whole on RunPod and stops at the top on the VPS; what is not a limit is none', keptLimit?.limit === 22 && keptLimit.top === null && M.normSlotLimit({ limit: 22, on: 'vps' })?.limit === 12 && M.normSlotLimit({ limit: -1 }) === null && M.normSlotLimit({ limit: 2.5 }) === null && M.normSlotLimit('12') === null && M.normSlotLimit({ limit: 0, on: 'runpod' })?.limit === 0);
    {
      const doc0 = M.openDoc(M.normalize({ items: [] }), { buildsAtOnce: 2, stepSlots: 6, queueLimit: 20, stepMinutes: 30 } as any);
      const by6 = M.stepSlots(doc0);
      M.withSlotLimit(doc0, keptLimit);
      const by22 = M.stepSlots(doc0);
      const live = M.control(doc0);
      const closed = M.closeDoc(doc0);
      check('the step slots follow the limit once one is handed over, it is not a pause field, and it is never saved with the document', by6.total === 6 && by6.from === 'setting' && by6.max === 12 && by22.total === 22 && by22.from === 'power' && by22.max === null && by22.limit?.limit === 22 && /^Automatic, from the power on RunPod\. CPU runs out first\.$/.test(by22.why)
        && live.stepSlots.total === 22 && !('slotLimit' in live) && !JSON.stringify(closed).includes('slotLimit'), JSON.stringify([by6.total, by22.total, by22.why]));
      const doc1 = M.withSlotLimit(M.withSlotLimit(M.openDoc(M.normalize({ items: [] }), { stepSlots: 6 } as any), keptLimit), null);
      check('taking the limit away again leaves the number set by hand', M.stepSlots(doc1).total === 6 && M.stepSlots(doc1).from === 'setting');
    }
    check('what the pipeline reports names the number and where it came from', P.limitReport(M.stepSlots(M.withSlotLimit(M.openDoc(M.normalize({ items: [] }), { stepSlots: 6 } as any), keptLimit))).limit === 22 && P.limitReport(M.stepSlots(M.withSlotLimit(M.openDoc(M.normalize({ items: [] }), { stepSlots: 6 } as any), keptLimit))).limitFrom === 'power'
      && P.limitReport(M.stepSlots(M.openDoc(M.normalize({ items: [] }), { stepSlots: 6 } as any))).limitFrom === 'setting');

    // a step tests only what it touched (Brett, Jan 1 2027): the brief's Done means names `ci-scope.mjs tests --step`,
    // the old line (`tests --run`, "exactly what CI runs") is gone, and the framework rules say the same words
    const done = CONTRACT.stepBrief.doneMeans as readonly string[];
    const sent = P.stepBrief('', { title: 'T', text: 'Do it', files: ['a.ts'] });
    check('the Done means line sends a step to its own tests only: tests --step, in the foreground, once, never the whole set, what CI runs or a second copy of main',
      done.some((c) => c.includes('`node framework/cli/ci-scope.mjs tests --step --run <the files this step touched>` and nothing more, in the foreground, once') && c.includes('Never the whole set, never what CI runs, never against a second copy of main'))
      && sent.includes('ci-scope.mjs tests --step --run'), done.join('\n'));
    check('the old line is out of the brief', !sent.includes('ci-scope.mjs tests --run') && !sent.includes('exactly what CI runs') && done.every((c) => !c.includes('ci-scope.mjs tests --run')), sent);
    const { readFileSync } = await import('node:fs');
    const rules = JSON.parse(readFileSync(new URL('../../../../framework/schemas/framework-rules.json', import.meta.url), 'utf8')).store.rows as Array<Record<string, any>>;
    const dm = rules.find((r) => r.id === 'pipeline-step-done-means');
    const only = rules.find((r) => r.id === 'pipeline-step-tests-only-what-it-touched');
    check('the framework rule pipeline-step-done-means holds the same Done means words', !!dm && dm.owner === 'pipeline' && JSON.stringify(dm.value?.doneMeans) === JSON.stringify(done), JSON.stringify(dm?.value));
    check('and the rule "A step tests only what it touched" sits next to it: on, for all builds, Brett\'s words as the why',
      !!only && only.title === 'A step tests only what it touched' && only.owner === 'pipeline' && only.state === 'on' && JSON.stringify(only.appliesTo) === '["all"]'
      && String(only.why).includes('I want all builds to only run any tests on what was touched, except the end.') && rules.indexOf(only) === rules.indexOf(dm!) + 1, JSON.stringify(only));
  }

  /* ---------------------------------------------------------------- through the shell only */

  const commandIds = (manifest.commands ?? []).map((c) => c.id);
  const foreign = new Map<string, Set<string>>();
  const wrongOwn: string[] = [];
  for (const [file, text] of Object.entries(mine.files)) {
    for (const m of text.matchAll(RUN_RE)) {
      const [, plugin = '', command = ''] = m;
      if (plugin !== ID) { if (!foreign.has(plugin)) foreign.set(plugin, new Set()); foreign.get(plugin)!.add(command); continue; }
      if (!commandIds.includes(command) && !command.startsWith('settings')) wrongOwn.push(`${file}: ${plugin}.${command}`);
    }
  }
  check('every command of its own that it runs is one its manifest names', wrongOwn.length === 0, wrongOwn.join(', '));

  /** A shell with Build Studio in it and, when asked, stand-ins for the plugins it talks to. Nothing else. */
  const world = async (standIns: 'none' | 'empty' | 'broken') => {
    const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
    const asked = new Set<string>();
    const store = (owner: string): PluginStore => { asked.add(owner); return ownerStore(data, owner); };
    const others: PluginFolder[] = standIns === 'none' ? [] : [...foreign.entries()].filter(([p]) => p !== 'amberx').map(([plugin, commands]) => {
      const run: PluginRun = standIns === 'broken' ? () => { throw new Error('the stand-in broke'); } : () => ({});
      return {
        folder: plugin,
        manifest: { $axf: 'amberx-plugin@1', id: plugin, label: plugin, version: '1.0.0', commands: [...commands].map((id) => ({ id, label: `${plugin} ${id}`, phrases: [`stand in ${plugin} ${id.replace(/[.-]/g, ' ')}`] })) } as PluginManifest,
        files: { 'index.ts': 'export const commands = {};\n' },
        load: () => ({ commands: Object.fromEntries([...commands].map((id) => [id, run])) }),
      };
    });
    const shell = createAmberxShell({ store });
    const own = await pluginSource([mine])();
    const loader = createPluginLoader({ shell, source: () => [...own, ...others], store });
    // a plugin of an app arrives with its app: here an app that holds Build Studio and nothing else
    const apps = manifest.app
      ? createAppRegistry({ shell, catalog: [{ $axf: 'amberx-app@1', id: manifest.app, name: manifest.app, icon: 'layers', version: '1.0.0', plugins: [ID] }], loader, store })
      : null;
    const loaded: any = apps ? await apps.restore() : await loader.load(ID);
    for (const o of others) await loader.load(o.folder);
    const keys = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);
    return { shell, loader, apps, loaded, asked, keys };
  };

  /** Run every command of the manifest with nothing asked of it: each one answers, none breaks. */
  const runAll = async (w: Awaited<ReturnType<typeof world>>, label: string) => {
    for (const id of commandIds) {
      let r: any;
      try { r = await w.shell.run(`${ID}.${id}`, {}); } catch (e) { r = { ok: false, code: 'threw', message: String(e) }; }
      check(`${label}: ${ID}.${id} answers (never breaks)`, r && (r.ok === true || ANSWERS.includes(r.code)), JSON.stringify(r).slice(0, 400));
    }
  };

  /* ---------------------------------------------------------------- on its own */

  const alone = await world('none');
  check('it loads with no other plugin around it', alone.loaded.ok && alone.loader.plugins().some((p) => p.id === ID) && alone.loader.plugins().length === 1, JSON.stringify(alone.loaded).slice(0, 600));
  const registered = alone.shell.commands(ID);
  for (const id of commandIds) {
    const c = registered.find((x) => x.id === `${ID}.${id}`);
    check(`${ID}.${id} is a registered command with an address and words to say`, !!c && !!c.address && c.phrases.length > 0, JSON.stringify(c));
    for (const phrase of c?.phrases ?? []) {
      const said = phrase.replace(/\*/g, 'something');
      const m = alone.shell.match(said);
      check(`by voice: "${said}" reaches ${ID}.${id}`, m?.command === `${ID}.${id}`, JSON.stringify(m));
    }
  }
  check('it has actions', commandIds.length > 0);
  if (manifest.nav) {
    const nav = alone.loader.nav().filter((n) => n.plugin === ID);
    check('its one nav entry opens a command of its own', nav.length === 1 && nav[0]!.command === `${ID}.${manifest.nav.command}`, JSON.stringify(nav));
  }
  // Brett, Dec 25 2026: Build Studio has its icon on the desktop, which opens it in a window of its own
  if (manifest.app) {
    const me = alone.shell.apps().find((a) => a.id === ID);
    check('its icon is on the desktop (Show on desktop on) and has a screen of its own to open', manifest.desktop === true && me?.screen === true && me.desktop === true
      && (await alone.shell.desktop()).tiles.some((t) => t.id === ID), JSON.stringify(me));
    const opened: any = await alone.shell.run('amberx.open', { app: ID });
    check('its icon opens it in a window of its own', opened.ok && (await alone.shell.workspace()).windows.some((w) => w.app === ID), JSON.stringify(opened).slice(0, 200));
    await alone.shell.run('amberx.window.close', { app: ID });
  }
  for (const p of foreign.keys()) {
    if (p === 'amberx') continue;
    for (const c of foreign.get(p)!) {
      const r: any = await alone.shell.run(`${p}.${c}`, {});
      check(`alone, ${p}.${c} is "not available" (the plugin it belongs to is not there)`, !r.ok && r.code === 'not_available', JSON.stringify(r));
    }
  }
  await runAll(alone, 'alone');
  const owners = [...alone.asked].filter((o) => o !== 'plugins/amberx-shell' && o !== `plugins/${ID}` && !o.startsWith('apps/'));
  check('it asks the store only for its own part', owners.length === 0, owners.join(', '));

  /* ---------------------------------------------------------------- the plugins it talks to, there but no help */

  for (const kind of ['empty', 'broken'] as const) {
    if (![...foreign.keys()].some((p) => p !== 'amberx')) break;
    const w = await world(kind);
    check(`it loads beside the plugins it talks to (${kind} answers)`, w.loaded.ok && w.loader.plugins().some((p) => p.id === ID), JSON.stringify(w.loaded).slice(0, 600));
    await runAll(w, `with ${kind} answers from the plugins it talks to`);
    const reached = [...w.asked].filter((o) => o.startsWith('plugins/') && o !== 'plugins/amberx-shell' && o !== `plugins/${ID}` && !foreign.has(o.slice('plugins/'.length)));
    check(`it reaches no other plugin's part of the store (${kind} answers)`, reached.length === 0, reached.join(', '));
    w.apps?.dispose();
    w.loader.dispose();
  }

  /* ---------------------------------------------------------------- the largest pipeline report, answered whole through the shell */

  // The splitter's design of a big plan comes in as one report through the shell (`pipeline.report`): at the rules'
  // most, 40 build steps of 12,000 characters each, about 500 KB of a report that may be 1 MB. It is taken whole, and
  // the answer the pipeline gets back (as the console's door sends it: JSON) holds every step's whole text.
  {
    const run = (c: string, args: Record<string, unknown> = {}): Promise<any> => alone.shell.run(`${ID}.${c}`, args);
    await run('driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'contract test' });
    const STEPS = 40;
    const CHARS = 12_000;
    const texts = Array.from({ length: STEPS }, (_x, i) => { let t = `Build step ${i + 1}: `; for (let j = 0; t.length < CHARS; j++) t += `${(i + 1) * 1000 + j} `; return t.slice(0, CHARS); });
    const added = await run('plan.add', { title: 'Largest design (contract)', steps: [{ title: 'Everything', text: 'the plan' }, { title: 'The rest', text: 'more' }] });
    const [p1, p2] = (added.plan?.steps ?? []).map((x: any) => x.id);
    const sentIt = await run('emergency', { id: added.plan?.id });
    const report = { id: added.plan?.id, status: 'splitting', design: { slots: 6, steps: texts.map((text, i) => ({ id: `b${i + 1}`, title: `Part ${i + 1}`, text, covers: [i % 2 ? p2 : p1], files: [`apps/y/part-${i + 1}.ts`] })) } };
    const reportBytes = new TextEncoder().encode(JSON.stringify({ command: `${ID}.pipeline.report`, args: { report } })).length;
    const answer = await run('pipeline.report', { report });
    const wire = JSON.parse(JSON.stringify(answer));
    const back: any[] = wire.build?.buildSteps ?? [];
    check('the largest design (40 steps of 12,000 characters, under 1 MB) is taken through the shell', added.ok && sentIt.ok !== false && answer.ok !== false && reportBytes < 1000 * 1024 && reportBytes > 450 * 1024,
      JSON.stringify({ reportBytes, ok: answer.ok, message: answer.message }));
    check('the answer that comes back is not cut short: every build step, every character, in order', back.length === STEPS && back.every((st, i) => st.text === texts[i] && st.title === `Part ${i + 1}` && st.files?.[0] === `apps/y/part-${i + 1}.ts`)
      && typeof wire.said === 'string' && wire.said.length > 0, JSON.stringify(back.map((st) => String(st.text ?? '').length)));
    const again = await run('plan', { id: added.plan?.id });
    check('asked again, the build still holds the whole design', (again.plan?.buildSteps ?? []).length === STEPS && again.plan.buildSteps.every((st: any, i: number) => st.text === texts[i]));
    await run('driver.release', { confirm: true, by: 'contract test' });
  }

  /* ---------------------------------------------------------------- turned off, then uninstalled: nothing left behind */

  const firstPhrase = registered.flatMap((c) => c.phrases).map((p) => p.replace(/\*/g, 'something'))[0] ?? '';
  const off = await alone.loader.unload(ID);
  check('it turns off', off.ok, JSON.stringify(off));
  check('turned off, no command of it is left', alone.shell.commands(ID).length === 0, alone.shell.commands(ID).map((c) => c.id).join(', '));
  check('turned off, no phrase of it is heard', !firstPhrase || alone.shell.match(firstPhrase)?.command?.startsWith(`${ID}.`) !== true, firstPhrase);
  check('turned off, its nav entry is gone', alone.loader.nav().every((n) => n.plugin !== ID));
  const offRun: any = await alone.shell.run(`${ID}.${commandIds[0] ?? 'open'}`, {});
  check('turned off, its commands answer "not available" and break nothing', !offRun.ok && offRun.code === 'not_available', JSON.stringify(offRun));

  const back = await alone.loader.load(ID);
  check('it comes back', back.ok && alone.shell.commands(ID).length === registered.length, JSON.stringify(back).slice(0, 400));
  if ((manifest.settings ?? []).length) {
    const s = manifest.settings![0]!;
    const set: any = await alone.shell.run(`${ID}.settings.set`, { key: s.key, value: s.default });
    check('its settings are the shell\'s to keep (set through the shell)', set.ok, JSON.stringify(set));
  }
  await runAll(alone, 'back on');
  const gone = alone.apps ? await alone.apps.uninstall(String(manifest.app)) : await alone.loader.uninstall(ID);
  if (alone.apps) await alone.apps.idle();
  await alone.loader.idle();
  check('it uninstalls', gone.ok, JSON.stringify(gone));
  const left = await alone.loader.leftovers(ID);
  check('nothing of it is left (commands, nav, data)', left.clean, JSON.stringify(left));
  check('no command of it is left', alone.shell.commands(ID).length === 0);
  check('no phrase of it is heard', !firstPhrase || alone.shell.match(firstPhrase)?.command?.startsWith(`${ID}.`) !== true, firstPhrase);
  const rows = await alone.keys(`plugins/${ID}`);
  check('its part of the store is empty', rows.length === 0, rows.slice(0, 20).join(', '));
  alone.apps?.dispose();
  alone.loader.dispose();

  console.log(`build-studio contract: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
