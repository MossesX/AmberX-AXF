/**
 * Build Studio's screen tests, Settings: who drives the builds (the screen while the old Build Studio drives, the switch) and the pipeline and brake page.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/settings.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when a press that would change the builds fails instead of saying why while the old one drives, the switch is not asked first, or the pipeline page changes the brake's numbers instead of sending him to settings.
 * And for the switch for RunPod slots or VPS slots in Settings, Pipeline: "use the VPS when RunPod is down" is not
 * there and off to begin with, the most per day cannot be set from its field, RunPod with no key, no credit or not
 * answering does not say so and wait (or say it uses the VPS with the fallback on), the limit reached does not say
 * new steps wait, a switch by voice does not say the steps running carry on, or the switch in settings and the one
 * over the slots show something different. RunPod is made up here (its pool's view), never the real one.
 */
import { pageActions } from '../../../../../framework/core/engines/page';
import type { PoolView } from '../build-pods';
import { createStore, type StoreContext } from '../store';
import { createRunpodCheck, createSwitch, withCheck } from '../switch';
import { createSlotLimit, type PowerInput, type PowerAnswer, type PowerPod } from '../slotlimit';
import { screenCommands } from './commands';
import { slotsSwitch } from './orchestrator';
import { checkBlocks, slotLimitSection, switchSection } from './settings';
import { ID, isMain, type Phases } from './test-setup';

/** A made-up Build Studio store (its rows in memory) and a made-up RunPod (the pool's view), for the switch alone. */
function madeUp() {
  const tables = new Map<string, Map<string, unknown>>();
  const table = (id: string) => {
    if (!tables.has(id)) tables.set(id, new Map());
    const m = tables.get(id)!;
    return { get: async (k: string) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null), put: async (k: string, v: unknown) => { m.set(k, JSON.parse(JSON.stringify(v))); }, delete: async (k: string) => { m.delete(k); }, rows: async () => [...m.keys()] };
  };
  const settings = new Map<string, unknown>();
  const ctx = { table, settings: { all: async () => Object.fromEntries(settings), get: async (k: string) => settings.get(k), set: async (k: string, v: unknown) => { settings.set(k, v); return v; }, reset: async () => { settings.clear(); } } } as unknown as StoreContext;
  const store = createStore(ctx);
  const rp = { trouble: null as PoolView['trouble'], spent: 0, perHour: 0 };
  const view = async (): Promise<PoolView> => ({ on: true, pods: 0, starting: 0, ready: 0, stopped: 0, slots: 0, busy: 0, free: 0, busyPct: 0, perHour: rp.perHour, spent: rp.spent, said: '', trouble: rp.trouble, dead: [], list: [] });
  const running: Array<{ id: string; where: 'vps' | 'runpod' }> = [{ id: 'b1/s1', where: 'vps' }];
  const sw = createSwitch({ store, pods: { view }, podPrice: () => 0.32, running: () => running, notify: () => ({ ok: true }) });
  const deps = { read: async () => ({}), change: async () => ({}), store: () => store, driverSaid: () => '', slotsSwitch: () => sw } as any;
  const cmds = screenCommands(deps);
  const pctx = { id: ID } as any;
  const down = (code: string) => { rp.trouble = { code, message: code, at: new Date().toISOString() } as any; };
  return { sw, rp, running, cmds, pctx, down, note: async () => { const st = await sw.state(); return { st, set: switchSection(st), slots: slotsSwitch(st) }; } };
}
/**
 * The RunPod check on a made-up RunPod (the door), a made-up runner and a made-up GitHub, with a clock that moves only
 * when it sleeps: the switch with the check in it, drawn in both places. `mode` is what goes wrong.
 */
function madeCheck() {
  const tables = new Map<string, Map<string, unknown>>();
  const table = (id: string) => {
    if (!tables.has(id)) tables.set(id, new Map());
    const m = tables.get(id)!;
    return { get: async (k: string) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null), put: async (k: string, v: unknown) => { m.set(k, JSON.parse(JSON.stringify(v))); }, delete: async (k: string) => { m.delete(k); }, rows: async () => [...m.keys()] };
  };
  const settings = new Map<string, unknown>();
  const ctx = { table, settings: { all: async () => Object.fromEntries(settings), get: async (k: string) => settings.get(k), set: async (k: string, v: unknown) => { settings.set(k, v); return v; }, reset: async () => { settings.clear(); } } } as unknown as StoreContext;
  const store = createStore(ctx);
  let clock = Date.parse('2027-01-02T12:00:00Z');
  const w = { mode: 'no_key' as string, hold: null as null | (() => void) };
  const pods: any[] = [];
  const branches = new Map<string, string>();
  const no = (): any => (w.mode === 'no_key' ? { ok: false, code: 'no_key', message: 'no key' } : null);
  const door: any = {
    balance: async () => no() ?? { ok: true, data: { balanceAmount: 9, billingMode: 'PREPAID' } },
    priceOf: async () => no() ?? { ok: true, data: 0.08 },
    listPods: async () => ({ ok: true, data: pods.map((x) => ({ ...x })) }),
    stopPod: async (id: string) => { const x = pods.find((q) => q.id === id); if (x) x.status = 'EXITED'; return { ok: true, data: {} }; },
    startPod: async () => ({ ok: false, code: 'invalid', message: '' }),
    createPod: async (input: any, y: any = {}) => { if (!y.yes) return { ok: false, code: 'ask', message: '', ask: { id: 'a1', perHour: 0.08 } }; const x = { id: 'chk1', name: input.name, status: 'RUNNING', cost: 0.08 }; pods.push(x); return { ok: true, data: { ...x } }; },
  };
  const runner: any = {
    health: async () => ({ ok: w.mode !== 'pull_fails' }),
    running: async () => ({ ok: true, steps: [] }),
    start: async (_p: any, b: any) => { branches.set(b.branch, 'c0ffee1'); if (w.hold) await new Promise<void>((r) => { w.hold = r; }); return { ok: true, step: { id: b.id, state: 'running', ended: false, why: '', exitCode: null, branch: b.branch, commit: '', pushed: false, left: 0, bootId: 'b', usage: null } }; },
    state: async (_p: any, id: string) => ({ ok: true, step: { id, state: 'done', ended: true, why: '', exitCode: 0, branch: '', commit: 'c0ffee1', pushed: true, left: 0, bootId: 'b', usage: null } }),
    log: async () => ({ ok: true, next: 0, lines: [] }), stop: async () => ({ ok: false, code: 'unknown', message: '' }), forget: async () => ({ ok: true }),
  };
  if (w.mode === 'pull_fails') pods.forEach((x) => { x.status = 'EXITED'; });
  const fetch = async (url: string, init: any = {}) => {
    const path = new URL(url).pathname; const m = init.method ?? 'GET';
    const name = decodeURIComponent(path.replace(/^.*\/(branches|heads)\//, ''));
    if (m === 'GET') return { status: branches.has(name) ? 200 : 404, json: async () => ({ commit: { sha: branches.get(name) } }) };
    return { status: branches.delete(name) ? 204 : 422, json: async () => null };
  };
  const raw = createSwitch({ store, now: () => clock });
  const check = createRunpodCheck({ store: { get: () => table('runpod-check').get('check'), put: (r) => table('runpod-check').put('check', r) }, door, runner, fetch, sw: () => raw, now: () => clock, sleep: async (ms) => { clock += ms; if (w.mode === 'pull_fails') pods.forEach((x) => { x.status = 'EXITED'; }); },
    spec: async () => ({ image: 'ghcr.io/mossesx/axf-build-pod:stable', env: { AXF_POD_TOKEN: 't' } }), image: async () => 'ghcr.io/mossesx/axf-build-pod:stable' });
  const sw = withCheck(raw, check);
  const deps = { read: async () => ({}), change: async () => ({}), store: () => store, driverSaid: () => '', slotsSwitch: () => sw } as any;
  const keys = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-madeup-0000000000', GITHUB_TOKEN: 'ghs_madeup000000000000000000' };
  return { w, raw, sw, check, cmds: screenCommands(deps), pctx: { id: ID } as any, keys, pods, tick: (ms: number) => { clock += ms; },
    drawn: async () => { const st = await sw.state(); const set = switchSection(st); const slots = slotsSwitch(st); return { st, set, slots, note: set.blocks.find((b: any) => b.id === 'runpod-check'), parts: set.blocks.find((b: any) => b.id === 'runpod-check-parts') }; } };
}

/**
 * A made-up power model (the RunPod app's is never used here): a step takes 2 cores and 4 GB; on the VPS the live
 * apps keep 4 cores and 8 GB; a pod's slots are its cores and memory over that. His own number above what automatic
 * gives is too high, and says what would be needed.
 */
function madePower(input: PowerInput): PowerAnswer {
  const per = { cores: 2, memGb: 4 };
  const keeps = { cores: 4, memGb: 8 };
  const podSlots = (p: PowerPod) => (p.state === 'running' ? Math.min(Math.floor(p.cores / per.cores), Math.floor(p.memGb / per.memGb)) : 0);
  const vps = input.vps ? Math.max(0, Math.min(Math.floor((input.vps.cores - keeps.cores) / per.cores), Math.floor((input.vps.memGb - keeps.memGb) / per.memGb))) : 0;
  const pods = (input.pods ?? []).map((p) => ({ id: p.id, name: p.name, slots: podSlots(p), paidFor: true, running: p.state === 'running' }));
  const auto = input.slotsOn === 'runpod' ? pods.reduce((n, p) => n + p.slots, 0) : vps;
  const cpu = auto; const memory = auto + 1;
  const own = input.setting?.mode === 'own' ? input.setting.slots : null;
  const limit = own ?? auto;
  const short = own !== null ? own - auto : 0;
  return {
    step: { cpuCores: per.cores, memGb: per.memGb, guess: false },
    slots: { limit, mode: own !== null ? 'own' : 'automatic', automatic: auto, own, runsOutFirst: 'cpu', why: `CPU runs out first: ${auto} steps of ${per.cores} cores each.`,
      caps: { cpu, memory, power: auto, spending: null, accounts: null }, guess: false,
      tooHigh: own !== null && short > 0 ? { own, carries: auto, short, held: false, says: `Your number, ${own}, is more than the power can carry (${auto}). It would need ${short * per.cores} more cores and ${short * per.memGb} GB more memory: about one more pod of ${short * per.cores} cores.` } : null },
    pods, vps: input.vps ? { slots: vps, keeps } : null,
  };
}
/** A made-up slot limit on a made-up RunPod and VPS, handed to the screen's commands as the pipeline's own. */
function madeLimit(on: 'vps' | 'runpod', pods: PowerPod[]) {
  const side = { on };
  const running: Array<{ id: string; state: 'running' }> = [];
  const limiter = createSlotLimit({ power: madePower, sources: { side: () => side.on, pods: () => pods, vps: () => ({ cores: 12, memGb: 24 }), steps: () => running } });
  const deps = { read: async () => ({}), change: async () => ({}), store: () => ({}), driverSaid: () => '', slotLimit: () => limiter } as any;
  return { side, running, limiter, cmds: screenCommands(deps), pctx: { id: ID } as any, sec: async () => slotLimitSection(await limiter.work(), 6) };
}
const big = (id: string, cores: number): PowerPod => ({ id, name: id, cores, memGb: cores * 2, state: 'running' });
const noteOf = (sec: any, id = 'slots-switch') => sec.blocks.find((b: any) => b.kind === 'note' && b.id === id);

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'driver-off': async (h) => {
    const { check, run, page, block, tap, go, sound } = h;
    /* ---------------------------------------------------------------- while the old Build Studio drives */

    let p = await page();
    sound(p, 'driver off, nothing read yet');
    check('it says who drives, over the page', p.blocks.some((b: any) => b.kind === 'note' && b.id === 'driver-off' && /old Build Studio drives/.test(b.title)));
    const lockedAdd = block(p, 'form', 'new-plan').actions[0];
    check('a press that would change the builds says why it cannot, instead of failing', typeof lockedAdd.disabled === 'string' && /switch the driver over/.test(lockedAdd.disabled), lockedAdd);
    check('with no plans it says what happened and what to do', block(p, 'grid', 'plans').rows.length === 0 && block(p, 'grid', 'plans').empty.state === 'empty' && block(p, 'grid', 'plans').empty.title.length > 0);
    await go('fixes');
    p = await page();
    const fixAdd = block(p, 'form', 'new-fix').actions[0];
    const fx0 = await tap(fixAdd, { title: 'Early fix', fails: 'it fails', fix: 'do this' });
    check('the Fix Library is this Build Studio\'s own: it is changed whoever drives', !fixAdd.disabled && fx0.ok && fx0.fix.title === 'Early fix', fx0);
    await run('fix.remove', { id: fx0.fix.id });
    await go('driver');
    p = await page();
    sound(p, 'who drives the builds');
    const takeIt = block(p, 'note', 'driver').actions[0];
    check('the driver page has the switch, asked first', takeIt.command === `${ID}.driver.take` && typeof takeIt.confirm === 'string', takeIt);

    const driven = await run('driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'test' });
    check('the driver is switched over; the rest is what the screen does then', driven.ok && driven.switched === true, driven);
    await go('plans');
  },
  'driver-pipeline': async (h) => {
    const { check, page, block, go, sound } = h;
    let p: any;
    await go('driver');
    p = await page();
    sound(p, 'driver, on');
    check('the driver page says this one drives, and offers to hand back (asked first)', /This Build Studio drives/.test(block(p, 'note', 'driver').title) && block(p, 'note', 'driver').actions[0].command === `${ID}.driver.release` && typeof block(p, 'note', 'driver').actions[0].confirm === 'string');
    const driverHead = p.blocks.find((b: any) => b.kind === 'head');
    check('polish: the driver page header says who drives in a word, and its facts sit in a card, not loose on the page', driverHead?.id === 'head' && driverHead.eyebrow === 'Build Studio · Settings' && driverHead.text.startsWith('This one drives. ') && !p.blocks.some((b: any) => b.kind === 'facts') && block(p, 'section', 'driver-facts')?.blocks[0].kind === 'facts', driverHead);
    await go('pipeline');
    p = await page();
    sound(p, 'pipeline and brake');
    const pipeHead = p.blocks.find((b: any) => b.kind === 'head');
    check('polish: the pipeline page header says its state in a word, and nothing on it is a loose fact list', pipeHead?.id === 'head' && pipeHead.eyebrow === 'Build Studio · Settings' && /^(Paused|Pipeline \w+)\. /.test(pipeHead.text ?? '') && !p.blocks.some((b: any) => b.kind === 'facts'), pipeHead);
    const brakeFacts = block(p, 'section', 'brake').blocks[0].items.map((f: any) => f.label);
    check('the pipeline page reads the brake\'s numbers and sends him to settings to change them', ['Builds at once', 'Step slots', 'Queue limit', 'Step time cap', 'Loop check'].every((l) => brakeFacts.includes(l)) && block(p, 'section', 'brake').actions[0].command === 'amberx.settings.show' && !pageActions(p).some((a) => a.command === `${ID}.builds-at-once`), brakeFacts);
    check('every change to a number is listed with who made it', block(p, 'grid', 'brake-log')?.rows.length >= 1);
    check('the statuses and who moves them are explained', block(p, 'grid', 'statuses').rows.length === 11);

    /* ---------------------------------------------------------------- the switch in Settings, Pipeline */
    const sec = block(p, 'section', 'slots-switch');
    const form = sec?.blocks.find((b: any) => b.kind === 'form' && b.id === 'slots-switch-settings');
    const fb = form?.fields.find((f: any) => f.id === 'fallbackToVps');
    const lim = form?.fields.find((f: any) => f.id === 'mostPerDay');
    check('Settings, Pipeline has the switch, on VPS to begin with', noteOf(sec)?.title === 'VPS slots are on' && noteOf(sec).actions.map((a: any) => [a.id, a.on]).join() === 'slots-vps,true,slots-runpod,false', noteOf(sec));
    check('"Use the VPS when RunPod is down" is there and off to begin with; the most per day is a field', fb?.kind === 'check' && fb.value === false && fb.label === 'Use the VPS when RunPod is down' && fb.save.command === `${ID}.slots.fallback` && lim?.kind === 'number' && lim.value === 0 && lim.save.command === `${ID}.slots.day-limit`, form);
    const setLim = await h.tap(lim.save, { value: '7.5' });
    const setFb = await h.tap(fb.save, { on: true });
    p = await page();
    const f2 = block(p, 'form', 'slots-switch-settings');
    check('the fields save by themselves: the most per day and the fallback', setLim.ok && setLim.switch.mostPerDay === 7.5 && setFb.ok && setFb.switch.fallbackToVps === true && f2.fields.find((f: any) => f.id === 'mostPerDay').value === 7.5 && f2.fields.find((f: any) => f.id === 'fallbackToVps').value === true, [setLim, setFb]);
    const rpQ = noteOf(block(p, 'section', 'slots-switch')).actions.find((a: any) => a.id === 'slots-runpod').confirm;
    check('the RunPod press says the limit it turns on within', /at most \$7\.50 a day/.test(rpQ), rpQ);
    const fbVoice = await h.say('vps fallback off');
    check('by voice: "vps fallback off"', fbVoice.ok && fbVoice.switch.fallbackToVps === false, fbVoice);
    await h.run('slots.day-limit', { value: 0 });
    const wrong = await h.run('slots.day-limit', { value: 'a lot' });
    check('a wrong most per day changes nothing and says what it takes', wrong.ok === false && (await h.run('slots.which')).switch.mostPerDay === 0, wrong);
    const phone = await page(h.PHONE);
    sound(phone, 'pipeline and brake, phone');
    check('on a phone the switch is the same, one column (no side-by-side form)', noteOf(block(phone, 'section', 'slots-switch'))?.title === 'VPS slots are on' && !block(phone, 'form', 'slots-switch-settings').inline);

    // with a made-up RunPod: no key, no credit, not answering, the limit reached
    const m = madeUp();
    let n = await m.note();
    check('made up: VPS at the start, the same in settings and over the slots', noteOf(n.set).title === 'VPS slots are on' && JSON.stringify(noteOf(n.set)) === JSON.stringify(noteOf(n.slots)), noteOf(n.set));
    check('the RunPod press has the price an hour before he turns it on', /about \$0\.640 an hour while building/.test(noteOf(n.set).actions[1].confirm), noteOf(n.set).actions[1].confirm);
    const a1 = await m.cmds['slots.runpod']!({}, m.pctx) as any;
    const a2 = await m.cmds['slots.runpod']!({}, m.pctx) as any;
    check('by voice in the middle of a build: asked first, then on; the step running on the VPS finishes there', a1.confirm === true && a2.changed === true && a2.switch.where === 'runpod' && /1 on the VPS is running and finishes there/.test(a2.said), [a1.said, a2.said]);
    await m.sw.set({ mostPerDay: 5 }, 'test');
    m.down('no_key');
    n = await m.note();
    check('RunPod with no key: it says so and waits', n.st.waiting && noteOf(n.set).title === 'RunPod slots are on: new steps wait' && /no key yet/.test(noteOf(n.set, 'slots-switch-why').text) && /wait/.test(noteOf(n.set, 'slots-switch-why').text), noteOf(n.set, 'slots-switch-why'));
    m.down('no_credit');
    n = await m.note();
    check('RunPod with no credit: it says so and waits', n.st.waiting && /no credit left/.test(noteOf(n.set, 'slots-switch-why').text) && JSON.stringify(n.set.blocks.slice(0, 3)) === JSON.stringify(n.slots.blocks.slice(0, 3)), noteOf(n.set, 'slots-switch-why'));
    m.down('not_answering');
    n = await m.note();
    check('RunPod not answering: it says so and waits, the same in both places', n.st.waiting && /not answering/.test(noteOf(n.slots, 'slots-switch-why').text) && JSON.stringify(n.set.blocks.slice(0, 3)) === JSON.stringify(n.slots.blocks.slice(0, 3)), noteOf(n.slots, 'slots-switch-why'));
    await m.sw.set({ fallbackToVps: true }, 'test');
    n = await m.note();
    check('with the fallback on, RunPod down says new steps use the VPS', !n.st.waiting && n.st.usingVps && noteOf(n.set).title === 'RunPod slots are on: RunPod is down, new steps use the VPS' && /run on the VPS until RunPod is back/.test(noteOf(n.set, 'slots-switch-why').text), noteOf(n.set));
    m.rp.trouble = null; m.rp.spent = 6;
    n = await m.note();
    check('the most per day reached: it says new steps wait (the fallback does not help)', n.st.waiting && n.st.code === 'day_limit' && noteOf(n.set, 'slots-switch-why').title === 'The most per day is reached: new steps wait' && noteOf(n.set, 'slots-switch-why').tone === 'danger' && n.set.blocks[2].items.find((f: any) => f.label === 'Most per day').chip?.label === 'Reached', noteOf(n.set, 'slots-switch-why'));
    m.running.push({ id: 'b1/s2', where: 'runpod' });
    const back = await m.cmds['slots.vps']!({}, m.pctx) as any;
    check('by voice back to VPS with the limit reached: at once, not asked, and the steps running carry on', back.changed === true && back.switch.where === 'vps' && /1 on the VPS and 1 on RunPod are running and finish there/.test(back.said), back.said);
    const w1 = await m.cmds['slots.which']!({}, m.pctx) as any;
    check('"which is on" after it: VPS, and what RunPod would give and cost', /^VPS slots are on/.test(w1.said) && /RunPod slots would give 6 slots, about \$0\.640 an hour/.test(w1.said), w1.said);

    /* ---------------------------------------------------------------- the RunPod check, drawn in both places */
    {
      const c = madeCheck();
      let d = await c.drawn();
      check('check: nothing shows of a check that never ran', !d.note && !d.parts && checkBlocks(undefined, d.st).length === 0);
      const press = await c.cmds['slots.runpod']!({ confirm: true }, c.pctx).then(() => null, (e: any) => e);
      d = await c.drawn();
      check('check: no key and no limit: the press is a "no" that says both; the switch stays on the VPS', press && /not connected yet/.test(press.message) && /most-per-day limit/.test(press.message) && d.st.where === 'vps', press?.message);
      check('check: the page says RunPod needs a key and a limit, with a button to RunPod\'s settings and the number asked right there', d.note?.title === 'RunPod needs a key and a most-per-day limit first' && d.note.tone === 'warning' && d.note.actions?.[0]?.command === 'runpod.connect.show' && d.note.actions[0].label === 'Open RunPod settings' && d.set.blocks.some((b: any) => b.id === 'runpod-check-limit' && b.fields[0].id === 'mostPerDay'), d.note);
      check('check: the button is only shown: nothing was opened, no pod was started', c.pods.length === 0 && !d.set.blocks.some((b: any) => b.kind === 'dialog'));
      check('check: the same in Settings and over the slots', JSON.stringify(d.set.blocks) === JSON.stringify(d.slots.blocks.slice(0, d.set.blocks.length - 1).concat(d.set.blocks.slice(-1))) || JSON.stringify(d.set.blocks.filter((b: any) => String(b.id).startsWith('runpod-check'))) === JSON.stringify(d.slots.blocks.filter((b: any) => String(b.id).startsWith('runpod-check'))));
      c.w.mode = 'ok';
      c.tick(60_000);   // RunPod is asked again whether it has a key after half a minute
      await c.cmds['slots.day-limit']!({ value: 5 }, c.pctx);
      d = await c.drawn();
      check('check: key and limit there: it is checked first, waiting for the pipeline\'s next step, with the price', d.note?.title === 'RunPod is checked first: waiting for the pipeline\'s next step' && /about \$0\.080 an hour/.test(d.note.text) && d.parts.items.slice(0, 7).every((f: any) => f.chip.label === 'To do') && d.st.where === 'vps', d.note);
      check('check: the RunPod press says it is checked first, with the price', /First it is checked: one small build pod \(about \$0\.080 an hour\)/.test(d.set.blocks[0].actions.find((a: any) => a.id === 'slots-runpod').confirm));
      c.w.hold = () => undefined;
      c.check.lend(c.keys, 'https://github.com/MossesX/AmberX-AXF.git');
      for (let i = 0; i < 50 && (await c.drawn()).parts?.items[3].chip.label !== 'Running'; i++) await new Promise((r) => setTimeout(r, 2));
      d = await c.drawn();
      check('check: as it goes each part says where it is, in words and a colour: passed, running, to do', d.note?.title === 'Checking RunPod with one real step' && ['Passed', 'Passed', 'Passed', 'Running', 'To do', 'To do', 'To do'].every((x, i) => d.parts.items[i].chip.label === x) && d.parts.items[3].chip.anim === 'building' && /costs about \$0\.080 an hour/.test(d.note.text), d.parts?.items.map((f: any) => f.chip?.label));
      const mid = await c.cmds['slots.check.show']!({}, c.pctx) as any;
      check('check: "show the runpod check" says the same, part by part', /Checking RunPod/.test(mid.said) && /Start one small build pod: passed/.test(mid.said), mid.said);
      c.w.hold?.(); c.w.hold = null;
      await c.check.settled();
      d = await c.drawn();
      check('check passed: RunPod is on, the note says passed with when it was checked, every part Passed', d.st.where === 'runpod' && d.note?.title === 'RunPod check passed' && d.note.tone === 'success' && /^Last checked 2027-01-02 12:\d\d UTC: passed\./.test(d.note.text) && d.parts.items.slice(0, 7).every((f: any) => f.chip.label === 'Passed') && d.parts.items.some((f: any) => f.label === 'Last checked'), d.note);
      check('check passed: a way to check again, as a command', d.note.actions?.[0]?.command === `${ID}.slots.check` && d.note.actions[0].label === 'Check RunPod now');
      check('check passed: the switch over it says RunPod is on', d.set.blocks[0].title === 'RunPod slots are on');
      // a failed check: the image cannot be pulled
      const f = madeCheck();
      f.w.mode = 'ok';
      await f.cmds['slots.day-limit']!({ value: 5 }, f.pctx);
      await f.cmds['slots.runpod']!({ confirm: true }, f.pctx);
      f.w.mode = 'pull_fails';
      f.check.lend(f.keys, 'https://github.com/MossesX/AmberX-AXF.git');
      await f.check.settled();
      d = await f.drawn();
      const todo = d.set.blocks.find((b: any) => b.id === 'runpod-check-todo');
      check('check failed: it says which part failed, in red and in words, and that RunPod stays off', d.st.where === 'vps' && d.note?.tone === 'danger' && /^RunPod check failed: the pod's runner answers/.test(d.note.title) && /stays off/.test(d.note.text) && d.parts.items[2].chip.label === 'Failed' && d.parts.items[2].chip.tone === 'danger', d.note);
      check('check failed: what to do is its own note, and the pod was stopped', /Build pod image/.test(todo?.text ?? '') && f.pods.every((x) => x.status === 'EXITED') && d.parts.items[6].chip.label === 'Passed' && d.note.actions?.[0]?.label === 'Check RunPod again', [todo, d.parts.items[6]]);
      const sPhone = switchSection(d.st);
      check('check: the same blocks on a phone (one column, drawn by the page)', JSON.stringify(sPhone.blocks.filter((b: any) => String(b.id).startsWith('runpod-check'))) === JSON.stringify(d.set.blocks.filter((b: any) => String(b.id).startsWith('runpod-check'))));
    }

    /* ---------------------------------------------------------------- the step slots: the number worked out from the power */
    p = await page();
    const handSet = block(p, 'section', 'slot-limit');
    check('with no slot limit handed over, the step slots say they are the number set by hand, and where to change it', /: set by hand$/.test(noteOf(handSet, 'slot-limit')?.title ?? '') && noteOf(handSet, 'slot-limit').actions[0].command === 'amberx.settings.show' && !handSet.blocks.some((b: any) => b.kind === 'form'), noteOf(handSet, 'slot-limit'));
    const heard = await h.say('what is the slot limit and why');
    check('by voice: "what is the slot limit and why" is heard, and with none handed over says where the number is set', heard.command === `${ID}.slots.limit` || /not worked out from the power yet/.test(String(heard.said ?? heard.error ?? heard.message ?? '')), heard);

    // the VPS alone: automatic, with its reason and the room kept for the live apps
    const v = madeLimit('vps', []);
    let sl = await v.sec();
    check('automatic to begin with: the number, "automatic", and what runs out first', noteOf(sl, 'slot-limit').title === '4 step slots: automatic' && /Automatic, from the power on VPS\. CPU runs out first/.test(noteOf(sl, 'slot-limit').text) && sl.blocks.find((b: any) => b.id === 'slot-limit-facts').items.find((f: any) => f.label === 'What runs out first').value === 'CPU.', noteOf(sl, 'slot-limit'));
    check('the VPS alone: room is always kept for the live apps, and it says so; the top is 12 there', /4 cores and 8 GB are never used by steps/.test(sl.blocks.find((b: any) => b.id === 'slot-limit-facts').items.find((f: any) => f.label === 'Live apps')?.value ?? '') && /stops at 12/.test(sl.blocks.find((b: any) => b.id === 'slot-limit-own').fields[0].label + sl.blocks.find((b: any) => b.id === 'slot-limit-own').fields[0].hint), sl.blocks);
    const why = await v.cmds['slots.limit']!({ words: 'what is the slot limit and why' }, v.pctx) as any;
    check('by voice: the slot limit and why, with the live apps\' room on the VPS', /^4 step slots on VPS\. Automatic, from the power on VPS\. CPU runs out first/.test(why.said) && /Room is always kept on the VPS for the live apps/.test(why.said), why.said);
    const vHigh = await v.cmds['slots.limit.set']!({ value: 13 }, v.pctx).then(() => null, (e: any) => e);
    check('on the VPS a number past 12 is refused and says RunPod has no fixed top', vHigh && /stop at 12/.test(vHigh.message) && (await v.limiter.setting()).mode === 'automatic', vHigh?.message);

    // his own number by tap, then too high, then back to automatic
    const ownForm = sl.blocks.find((b: any) => b.id === 'slot-limit-own');
    const tapped = await v.cmds['slots.limit.set']!({ ...(ownForm.fields[0].save.args ?? {}), value: 3 }, v.pctx) as any;
    sl = await v.sec();
    check('by tap: his own number from the field takes the place of automatic, and says what automatic would give', ownForm.fields[0].save.command === `${ID}.slots.limit.set` && tapped.changed === true && tapped.limit.limit === 3 && noteOf(sl, 'slot-limit').title === '3 step slots: your number' && /Automatic would give 4/.test(tapped.said) && noteOf(sl, 'slot-limit').actions[0].command === `${ID}.slots.limit.automatic`, tapped.said);
    check('lowering it says no running step is stopped and new ones wait', /Lowered from 4 to 3: no running step is stopped/.test(tapped.said) && /never stopped/.test(tapped.said), tapped.said);
    const tooHigh = await v.cmds['slots.limit.set']!({ words: '9 slots' }, v.pctx) as any;
    sl = await v.sec();
    check('by voice: "set the slots to 9" is his own number; too high, it says so and what would be needed', tooHigh.limit.limit === 9 && tooHigh.tooHigh === true && /more than the power can carry \(4\)/.test(tooHigh.said) && /would need 10 more cores/.test(tooHigh.said) && /more than the power can carry/.test(noteOf(sl, 'slot-limit-too-high')?.text ?? '') && noteOf(sl, 'slot-limit').tone === 'warning', tooHigh.said);
    const auto = await v.cmds['slots.limit.automatic']!({}, v.pctx) as any;
    sl = await v.sec();
    check('back to automatic: the worked-out number again, and it says so', auto.changed === true && auto.limit.mode === 'automatic' && auto.limit.limit === 4 && /^Back to automatic\./.test(auto.said) && noteOf(sl, 'slot-limit').title === '4 step slots: automatic' && !noteOf(sl, 'slot-limit-too-high'), auto.said);
    const auto2 = await v.cmds['slots.limit.set']!({ words: 'automatic' }, v.pctx) as any;
    check('by voice "set the slots to automatic" says nothing changed when it already is', auto2.changed === false && /already so/.test(auto2.said), auto2.said);

    // a lower limit with steps running: none is stopped, the rest wait
    v.running.push({ id: 'b/s1', state: 'running' }, { id: 'b/s2', state: 'running' }, { id: 'b/s3', state: 'running' });
    const low = await v.cmds['slots.limit.set']!({ value: 1 }, v.pctx) as any;
    sl = await v.sec();
    check('lowered under what runs: the steps running finish, new ones wait, and it says so', low.limit.over === 2 && /2 over the limit finish, and new steps wait until fewer than 1 run/.test(low.said) && /a lower limit never stops a running step/.test(noteOf(sl, 'slot-limit-over')?.text ?? ''), low.said);
    await v.cmds['slots.limit.automatic']!({}, v.pctx);

    // more than 12 on RunPod
    const r = madeLimit('runpod', [big('pod-a', 16), big('pod-b', 16), big('pod-c', 8)]);
    sl = await r.sec();
    check('on RunPod the control does not stop at 12: 20 slots from the power of three pods', noteOf(sl, 'slot-limit').title === '20 step slots: automatic' && /No fixed top on RunPod/.test(sl.blocks.find((b: any) => b.id === 'slot-limit-facts').items.find((f: any) => f.label === 'Top').value) && !/ to \d+\)/.test(sl.blocks.find((b: any) => b.id === 'slot-limit-own').fields[0].label) && !sl.blocks.find((b: any) => b.id === 'slot-limit-facts').items.some((f: any) => f.label === 'Live apps'), noteOf(sl, 'slot-limit'));
    const r18 = await r.cmds['slots.limit.set']!({ words: '18' }, r.pctx) as any;
    check('by voice on RunPod his own 18 is taken (more than 12), inside the power', r18.limit.limit === 18 && r18.limit.mode === 'own' && !r18.tooHigh && /No fixed top on RunPod/.test(r18.said), r18.said);
    const rr = await r.cmds['slots.limit']!({}, r.pctx) as any;
    check('the same number read back by "what is the slot limit": 18 on RunPod, his own', /^18 step slots on RunPod\. Your own number, 18\. Automatic would give 20/.test(rr.said), rr.said);
    const none = madeLimit('runpod', []);
    const noPods = await none.cmds['slots.limit']!({}, none.pctx) as any;
    check('RunPod with no pods: 0 slots, new steps wait, and it says so', noPods.limit.limit === 0 && noteOf(await none.sec(), 'slot-limit').tone === 'warning', noPods.said);
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/settings.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
