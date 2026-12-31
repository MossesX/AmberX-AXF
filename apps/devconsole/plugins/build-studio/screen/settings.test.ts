/**
 * Build Studio's screen tests, Settings: who drives the builds (the screen while the old Build Studio drives, the switch) and the pipeline and brake page.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/settings.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when a press that would change the builds fails instead of saying why while the old one drives, the switch is not asked first, or the pipeline page changes the brake's numbers instead of sending him to settings.
 */
import { pageActions } from '../../../../../framework/core/engines/page';
import { ID, isMain, type Phases } from './test-setup';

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
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/settings.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
