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
import { createSwitch } from '../switch';
import { screenCommands } from './commands';
import { slotsSwitch } from './orchestrator';
import { switchSection } from './settings';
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
    await go('pipeline');
    p = await page();
    sound(p, 'pipeline and brake');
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
    check('the RunPod press has the price an hour before he turns it on', /about \$0\.320 an hour while building/.test(noteOf(n.set).actions[1].confirm), noteOf(n.set).actions[1].confirm);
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
    check('"which is on" after it: VPS, and what RunPod would give and cost', /^VPS slots are on/.test(w1.said) && /RunPod slots would give 6 slots, about \$0\.320 an hour/.test(w1.said), w1.said);
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/settings.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
