/**
 * Saved pod setups (`setups.ts`, and their part of the New pod dialog `screen.ts`). Made-up answers only: the
 * plugin's table held in memory, a made-up RunPod behind the real guard, a made-up Claude.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/newpod/setups.test.ts
 *
 * Fails when:
 *   - a pick saved under a name is not kept in the plugin's table (one row per setup), listed, or found again
 *   - a saved setup does not start again (today's price, nothing until the yes, then exactly that pod)
 *   - a setup is started on an old price, or one whose type RunPod no longer has is not said plainly
 *   - removing asks nothing first, or touches a pod
 *   - a row that is not a setup, or axHub not answering, breaks the list instead of saying so
 *   - anything is kept anywhere but the table (no file, no browser storage, no price)
 */
import { pageProblems, type PageDoc } from '../../../../../framework/core/engines/page';
import { NEWPOD_COMMANDS } from './screen';
import { SETUP_SCHEMA, SETUP_TABLES, T_SETUPS, createSetups, setupProblems, setupRowId } from './setups';
import { memoryTable, world } from './picker.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};

const PICK = {
  compute: 'gpu', type: 'NVIDIA GeForce RTX 4090', count: 1, memoryGb: 32, diskGb: 80, template: 'runpod-torch-v240',
  reason: 'A 4090 trains a small image model quickly.', cheaper: { compute: 'gpu', type: 'NVIDIA RTX A4000', count: 1, givesUp: 'Slower.' },
};
const PLAN = { compute: 'gpu' as const, typeId: 'NVIDIA GeForce RTX 4090', count: 1, memoryGb: 32, diskGb: 80, templateId: 'runpod-torch-v240' };
const asPage = (d: any): PageDoc => ({ kind: 'page', screen: 'runpod', title: 'Pods', address: 'view:amberx-desktop/panel:runpod/tab:pods', blocks: [], dialog: d } as any);
const words = (v: unknown) => JSON.stringify(v);

async function main() {
  /* ---------------------------------------------------------------- the store itself */
  {
    const t = memoryTable();
    const s = createSetups({ table: () => t, now: () => Date.parse('2027-01-02T10:00:00Z') });
    check('the store names its table for plugin.json', SETUP_TABLES[0]!.id === T_SETUPS);
    const a = await s.save('Image model', { words: 'train a small image model', plan: PLAN, reason: 'Fast enough.' });
    check('a setup is saved under its name, one row in the table', a.ok && !a.replaced && t.rows_.size === 1 && t.rows_.has(setupRowId('Image model')), a);
    const row: any = t.rows_.get(setupRowId('Image model'));
    check('the row is a setup and keeps no price (read again at the start)', row.$axf === SETUP_SCHEMA && setupProblems(row).length === 0 && !('perHour' in row.plan) && !('perHour' in row), row);
    const b = await s.save('image  MODEL', { plan: { ...PLAN, diskGb: 120 } });
    check('the same name in another case replaces it, not a second row', b.ok && b.replaced && t.rows_.size === 1 && (t.rows_.get(setupRowId('Image model')) as any).plan.diskGb === 120);
    await s.save('Chat', { plan: { ...PLAN, typeId: 'NVIDIA RTX A4000' } });
    const l = await s.list();
    check('the list has every setup, by name', l.ok && l.setups.map((x) => x.name).join(',') === 'Chat,image MODEL', l);
    check('found again by name, whatever the case', (await s.get('IMAGE MODEL'))?.plan.diskGb === 120 && (await s.get('nothing')) === null);
    check('no name, or a name too long, is a plain no', !(await s.save('', { plan: PLAN })).ok && !(await s.save('x'.repeat(80), { plan: PLAN })).ok);
    check('a plan with no type cannot be kept', !(await s.save('Bad', { plan: { ...PLAN, typeId: '' } })).ok);
    t.rows_.set('setup-broken', { $axf: SETUP_SCHEMA, name: 'Broken' });
    const l2 = await s.list();
    check('a row that is not a setup is left out and named', l2.ok && l2.setups.length === 2 && s.problems().some((p) => /setup-broken/.test(p)), s.problems());
    const r = await s.remove('chat');
    check('remove takes the row away', r.ok && r.removed && !t.rows_.has(setupRowId('Chat')));
    check('removing one that is not there says so, nothing thrown', (await s.remove('chat')).ok);
    t.down(true);
    const off = await s.list();
    check('axHub not answering: the list is a plain no', !off.ok && /axHub did not answer/.test(off.said), off);
    check('axHub not answering: saving is a plain no', !(await s.save('X', { plan: PLAN })).ok);
  }

  /* ---------------------------------------------------------------- saved under a name and started again */
  {
    const w = world(PICK);
    await w.screen.open();
    await w.screen.run(NEWPOD_COMMANDS.pick, { words: 'train a small image model' });
    const sv = await w.screen.run(NEWPOD_COMMANDS.save, { name: 'Image model' });
    check('the pick is saved under a name from the dialog', sv.ok && /Saved the setup "Image model"/.test(sv.said) && w.table.rows_.size === 1, sv);
    check('saving started nothing', w.rp.calls.length === 0);
    const none = await w.screen.run(NEWPOD_COMMANDS.save, { name: '' });
    check('Save with no name asks for one', !none.ok && /name/.test(none.said));
    await w.screen.run(NEWPOD_COMMANDS.no);

    // later: the price went up a little on RunPod, Claude is not asked again
    const asked = w.claude.asked.length;
    await w.screen.open();
    let d: any = await w.screen.dialog();
    check('the saved setup is listed in New pod, with Use and Remove', /Saved setups \(1\)/.test(words(d)) && /Use Image model/.test(words(d)) && /Remove Image model/.test(words(d)));
    check('the dialog with setups is a valid page', pageProblems(asPage(d)).length === 0, pageProblems(asPage(d)));
    const use = await w.screen.run(NEWPOD_COMMANDS.use, { name: 'image model' });
    d = await w.screen.dialog();
    check('Use shows it with today\'s price, nothing started, Claude not asked', use.ok && /\$0\.690 an hour today/.test(use.said) && w.rp.calls.length === 0 && w.claude.asked.length === asked, use);
    check('the setup dialog keeps the reason and offers a cheaper choice', /New pod: Image model/.test(words(d)) && /trains a small image model quickly/.test(words(d)) && /A cheaper choice/.test(words(d)));
    const y = await w.screen.run(NEWPOD_COMMANDS.yes);
    check('started again: exactly that pod, named after the setup', y.ok && w.rp.made.length === 1 && w.rp.made[0].gpu.id === 'NVIDIA GeForce RTX 4090' && w.rp.made[0].volumeInGb === 80 && /Image model/.test(w.rp.made[0].name), w.rp.made);

    // a setup whose type RunPod no longer has
    w.table.rows_.set(setupRowId('Old'), { $axf: SETUP_SCHEMA, name: 'Old', words: 'x', reason: '', savedAt: '2026-01-01T00:00:00Z', plan: { ...PLAN, typeId: 'NVIDIA GTX 1080' } });
    const old = await w.screen.run(NEWPOD_COMMANDS.use, { name: 'Old' });
    check('a setup whose GPU RunPod no longer lists is said plainly, nothing started', !old.ok && /not a GPU in RunPod's list/.test(old.said) && /cannot start as it was saved/.test(words(await w.screen.dialog())) && w.rp.made.length === 1, old);
    // over the limit today
    w.settings.set('maxPerHour', 0.3);
    const over = await w.screen.run(NEWPOD_COMMANDS.use, { name: 'Image model' });
    check('a setup over today\'s limit is shown refused', over.ok && /over your limit/.test(over.said));
    check('…and its yes makes nothing', !(await w.screen.run(NEWPOD_COMMANDS.yes)).ok && w.rp.made.length === 1);

    // remove: asked first, no pod touched
    const ask = await w.screen.run(NEWPOD_COMMANDS.remove, { name: 'Image model' });
    d = await w.screen.dialog();
    check('remove by voice asks first', ask.ok && (ask as any).waiting && /"np-removing"/.test(words(d)) && w.table.rows_.has(setupRowId('Image model')));
    const tap = (d.blocks as any[]).flatMap((b: any) => (b.kind === 'section' ? b.blocks : [b])).flatMap((b: any) => [...(b.actions ?? []), ...(b.kind === 'actions' ? b.items : [])]).find((x: any) => x.id === 'np-remove-image-model');
    check('the Remove press asks in the page before it runs', typeof tap?.confirm === 'string' && /No pod is touched/.test(tap.confirm), tap);
    const gone = await w.screen.run(NEWPOD_COMMANDS.remove, { name: 'Image model', yes: true });
    check('with the yes it is removed, and no pod was touched', gone.ok && !w.table.rows_.has(setupRowId('Image model')) && w.rp.calls.filter((c) => !c.startsWith('create')).length === 0, gone);
    const missing = await w.screen.run(NEWPOD_COMMANDS.use, { name: 'Image model' });
    check('a setup that is gone is a plain no', !missing.ok && /no setup called/.test(missing.said));

    // axHub down: the dialog still opens, says so, and picking from words still works
    w.table.down(true);
    await w.screen.run(NEWPOD_COMMANDS.again);
    const dd: any = await (async () => { await w.screen.open(); return w.screen.dialog(); })();
    check('axHub not answering: the setups say so, the words box stays', /saved setups could not be read/.test(words(dd)) && /What do you want it for/.test(words(dd)), words(dd).slice(0, 300));
  }

  console.log(`${failed} failed, ${passed} passed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
