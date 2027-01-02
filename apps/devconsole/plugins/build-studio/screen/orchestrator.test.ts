/**
 * Build Studio's screen tests, The orchestrator: the step slot badges, the slots dialog, the builds and their animations, the queue and the pause.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/orchestrator.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when the step slots are not one badge each, a free one does not say free, a busy one does not scroll or animate; the slots dialog does not open on the tapped row; building, CI, merging and landing have no animation; builds at once is on the main screen; the queue or the pause does not work.
 * And for the switch for RunPod slots or VPS slots over the slots: it does not start on VPS, a slot does not say where its step runs, turning RunPod on is not asked first with the price, switching by tap or by voice (either way, in the middle of a build) stops the running step or does not say it carries on, or the switch over the slots and the one in Settings, Pipeline ever show something different.
 */
import { pageActions } from '../../../../../framework/core/engines/page';
import { ID, isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'orchestrator': async (h) => {
    const { check, run, say, page, block, blocksOf, tap, inMenu, go, sound } = h;
    const { made, second } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- the orchestrator: slot badges, the dialog, the animations */

    await run('pipeline.hello', { adapter: 'test-pipeline', label: 'Test pipeline', state: 'working' });
    const report = (r: Record<string, unknown>) => run('pipeline.report', { report: r });
    await report({ id: made.plan.id, status: 'building' });
    const buildSteps = (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps;
    await report({ id: made.plan.id, steps: [{ id: buildSteps[0].id, status: 'running' }] });
    await go('builds');
    p = await page();
    sound(p, 'orchestrator');
    const badges = block(p, 'badges', 'slots');
    const slotsTotal = (await run('pipeline.slots', {})).slots.total;
    check('the step slots are one badge each, in one row', badges.items.length === slotsTotal && slotsTotal === 6 && p.blocks.filter((b: any) => b.kind === 'badges').length === 1, badges.items.length);
    check('a free slot says free', badges.items.slice(1).every((b: any) => b.text === 'free' && !b.ticker && !b.anim), badges.items.slice(1));
    const busy = badges.items[0];
    check('a busy slot scrolls what it is doing across the badge', typeof busy.ticker === 'string' && busy.ticker.includes(buildSteps[0].title) && busy.ticker.includes('Fix the queue crash') && /step 1 of/.test(busy.ticker), busy);
    check('and animates as its build\'s status', busy.anim === 'building', busy.anim);
    const orchHead = p.blocks.find((b: any) => b.kind === 'head');
    check('polish: the Orchestrator header is the shared page header with its state in a word, not a bare title', orchHead?.id === 'head' && orchHead.title === 'Orchestrator' && orchHead.eyebrow === 'Build Studio · Orchestrator' && /^(\d+ running|\d+ queued|Paused|Nothing running)\. /.test(orchHead.text ?? ''), orchHead);
    check('the page asks to be read again by itself while something runs', p.refresh >= 2 && p.refresh <= 10, p.refresh);
    const noCap = ['plans', 'by-app', 'apps', 'builds', 'queue', 'test-lane', 'test-runs', 'fixes', 'archive'];
    let capOnScreen = false;
    for (const sec of noCap) { await go(sec); const x = await page(); if (pageActions(x).some((a) => [`${ID}.builds-at-once`, `${ID}.step-slots`].includes(a.command)) || blocksOf(x).some((b) => b.kind === 'form' && b.fields.some((f: any) => /builds at once/i.test(f.label)))) capOnScreen = true; }
    check('builds at once is not on the main screen: it lives in settings', !capOnScreen);
    await go('builds');

    const tapped = await tap(badges.items[1].action);
    p = await page();
    sound(p, 'slots dialog');
    const slotGrid = block(p, 'grid', 'slots');
    check('a tap on a badge opens a dialog with every slot in a grid', tapped.ok && p.dialog?.id === 'slots' && slotGrid.rows.length === slotsTotal, p.dialog?.id);
    check('the tapped row is open and flashing (and takes the keyboard); no other is', slotGrid.rows[1].open === true && slotGrid.rows[1].flash === true && slotGrid.rows.filter((r: any) => r.open).length === 1 && slotGrid.rows.filter((r: any) => r.flash).length === 1, slotGrid.rows.map((r: any) => [r.open, r.flash]));
    const freeSlot = slotGrid.rows[1].detail;
    check('polish: an open free slot says so as the shared empty state, not a bare grey line', freeSlot.length === 1 && freeSlot[0].kind === 'state' && freeSlot[0].state === 'empty' && /Slot 2 is free/.test(freeSlot[0].title), freeSlot);
    await tap(slotGrid.rows[0].action);
    p = await page();
    const openSlot = block(p, 'grid', 'slots').rows[0];
    const facts = openSlot.detail.find((b: any) => b.kind === 'facts').items.map((f: any) => f.label);
    check('a tap on a row shows everything about it: the build, the step, the lane, the model, since when, the files', openSlot.open === true && ['Build', 'Step', 'Lane', 'Model', 'Running since', 'Steps done', 'Files'].every((l) => facts.includes(l)), facts);
    const slotActs = openSlot.detail.find((b: any) => b.kind === 'actions').items;
    check('and what can be done about it: open the build, stop the step (asked first)', slotActs.some((a: any) => a.id === 'build') && typeof slotActs.find((a: any) => a.id === 'kill')?.confirm === 'string', slotActs.map((a: any) => a.id));
    await tap(slotGrid.rows[0].action);
    check('a second tap closes the row', block(await page(), 'grid', 'slots').rows[0].open === false);
    await tap(slotActs.find((a: any) => a.id === 'build'));
    p = await page();
    const buildRow = block(p, 'grid', 'builds').rows.find((r: any) => r.id === made.plan.id);
    check('Open the build closes the dialog and opens the build in the orchestrator, on that step', !p.dialog && p.section === 'builds' && buildRow?.open === true && block(p, 'grid', 'steps').rows.find((r: any) => r.id === buildSteps[0].id)?.open === true, [p.dialog?.id, p.section, buildRow?.open]);
    const buildFacts = buildRow.detail.find((b: any) => b.kind === 'facts').items.map((f: any) => f.label);
    check('an open build shows its status, times, lane, model and what happened', ['Status', 'Queued', 'Started', 'Finished', 'Lane', 'Model'].every((l) => buildFacts.includes(l)) && buildRow.detail.some((b: any) => b.kind === 'section' && b.id === 'history'), buildFacts);
    check('a running build can be stopped (asked first) and its running step too', typeof pageActions(p).find((a) => a.id === 'stop')?.confirm === 'string' && block(p, 'grid', 'steps').rows[0].menu.some((m: any) => m.id === 'kill'));
    const chipOf = async (id: string) => block(await page(), 'grid', 'builds').rows.find((r: any) => r.id === id)?.cells[1].chip;
    check('building has its animation', (await chipOf(made.plan.id)).anim === 'building');

    /* ---------------------------------------------------------------- the switch over the slots: RunPod slots or VPS slots */
    const switchOn = async (where: string) => { await go(where); const x = await page(); const sec = block(x, 'section', 'slots-switch'); return { x, sec, note: sec?.blocks.find((b: any) => b.kind === 'note' && b.id === 'slots-switch'), facts: sec?.blocks.find((b: any) => b.kind === 'facts') }; };
    /** The switch over the slots and the one in Settings, Pipeline show the same thing. */
    const bothSame = async () => {
      const a = await switchOn('builds'); const b = await switchOn('pipeline');
      const k = (n: any) => JSON.stringify([n?.title, n?.text, n?.tone, n?.actions.map((x: any) => [x.id, x.on, x.confirm ?? ''])]);
      await go('builds');
      return { same: !!a.note && k(a.note) === k(b.note) && JSON.stringify(a.facts) === JSON.stringify(b.facts), a, b };
    };
    const stepRuns = async () => (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps[0].status === 'running';
    let sw = await switchOn('builds');
    sound(sw.x, 'orchestrator with the switch');
    const rpPress = sw.note?.actions.find((a: any) => a.id === 'slots-runpod');
    check('the switch is over the slots and starts on VPS slots', sw.note?.title === 'VPS slots are on' && sw.note.actions.find((a: any) => a.id === 'slots-vps')?.on === true && rpPress?.on === false, sw.note);
    check('it says how many slots that gives and what it costs an hour while building', ['On now', 'Slots', 'Cost an hour while building', 'Most per day', 'Running now'].every((l) => sw.facts.items.some((f: any) => f.label === l)) && /6 slots/.test(sw.facts.items.find((f: any) => f.label === 'Slots').value), sw.facts?.items);
    check('turning RunPod on is asked first, says it is the yes for build pods to start, with the price an hour', typeof rpPress?.confirm === 'string' && /yes for RunPod build pods to start/.test(rpPress.confirm) && /an hour|price not known/.test(rpPress.confirm) && /running finish where they are/.test(rpPress.confirm), rpPress?.confirm);
    check('every technical word has a plain line under it', /A slot is one place/.test(sw.sec.blocks.find((b: any) => b.id === 'slots-switch-words')?.text ?? '') && /build pod is a computer rented on RunPod/.test(sw.sec.blocks.find((b: any) => b.id === 'slots-switch-words')?.text ?? ''));
    const limHere = block(sw.x, 'section', 'slot-limit');
    const limThere = block((await switchOn('pipeline')).x, 'section', 'slot-limit');
    await go('builds');
    check('the step slots control is over the slots, the same as in Settings, Pipeline, and says where its number came from', !!limHere && JSON.stringify(limHere) === JSON.stringify(limThere) && /step slot/.test(limHere.blocks[0].title) && limHere.blocks[0].text.length > 0, limHere);
    const slotB = block(sw.x, 'badges', 'slots').items;
    check('each slot says where it runs: a busy one its step\'s side, a free one where the next step goes', /^VPS · s1\//.test(slotB[0].text) && /runs on VPS/.test(slotB[0].ticker) && /next step goes to VPS/.test(slotB[1].action.hint), [slotB[0], slotB[1].action.hint]);
    check('the switch over the slots and the one in Settings, Pipeline are the same', (await bothSame()).same);
    const which = await say('which slots are on');
    check('by voice: "which slots are on" says VPS, the slots and the cost', which.ok && which.command === `${ID}.slots.which` && /^VPS slots are on: 6 slots/.test(which.said), which);

    // by voice, in the middle of a build: to RunPod (asked first) and back
    const ask = await say('switch to runpod');
    check('by voice: "switch to RunPod" first asks, with the price, and changes nothing yet', ask.ok && ask.confirm === true && ask.changed === false && /yes for RunPod build pods to start/.test(ask.said) && (await run('slots.which')).switch.where === 'vps', ask);
    // the RunPod app is not loaded here (it is an app of its own), so RunPod is not answering: turning it on needs a
    // RunPod that says it has a key, and a limit, before anything starts
    const toRp = await say('switch to runpod');
    check('said again with no RunPod key and no limit: it is the shell\'s "no", says both, and nothing started', toRp.ok === false && /RunPod is not answering, so it cannot say it has a key/.test(toRp.message) && /most-per-day limit/.test(toRp.message) && /nothing was started/.test(toRp.message) && (await run('slots.which')).switch.where === 'vps', toRp);
    check('the running step was not stopped', await stepRuns());
    sw = await switchOn('builds');
    const needs = sw.sec.blocks.find((b: any) => b.id === 'runpod-check');
    check('over the slots it says RunPod needs its key and a limit, with a button to RunPod\'s settings', sw.note?.title === 'VPS slots are on' && needs?.tone === 'warning' && /not answering: nothing was started/.test(needs.title) && needs.actions?.[0]?.command === 'runpod.connect.show' && needs.actions[0].label === 'Open RunPod settings', needs);
    check('and asks for the most per day right there', sw.sec.blocks.some((b: any) => b.kind === 'form' && b.id === 'runpod-check-limit' && b.fields[0].save.command === `${ID}.slots.day-limit`));
    check('nothing opened by itself: no dialog over the page', !(await page()).dialog);
    check('the two places still show the same', (await bothSame()).same && JSON.stringify(needs) === JSON.stringify((await switchOn('pipeline')).sec.blocks.find((b: any) => b.id === 'runpod-check')));
    const lim = await say('set the most per day to $5');
    check('by voice: "set the most per day to $5"', lim.ok && lim.switch.mostPerDay === 5 && /Most per day: \$5/.test(lim.said), lim);
    sw = await switchOn('builds');
    const needsKey = sw.sec.blocks.find((b: any) => b.id === 'runpod-check');
    check('with the limit set it still needs the key, and only says that now', /not answering/.test(needsKey?.title ?? '') && !sw.sec.blocks.some((b: any) => b.id === 'runpod-check-limit') && needsKey.actions?.[0]?.command === 'runpod.connect.show', needsKey);
    const check1 = await say('check runpod');
    check('by voice: "check runpod" says RunPod must answer with a key first, with the way to RunPod\'s settings, and starts nothing', check1.ok === false && check1.command === `${ID}.slots.check` && /cannot say it has a key/.test(check1.message) && /Open RunPod settings/.test(check1.message), check1);
    const shown = await say('show the runpod check');
    check('by voice: "show the runpod check" says what it needs', shown.ok && /not answering/.test(shown.said), shown);

    // by tap: the RunPod press (asked first, then sent with the yes) still needs the key; the VPS press stays on
    sw = await switchOn('builds');
    const tRp = await tap(sw.note.actions.find((a: any) => a.id === 'slots-runpod'));
    check('by tap: the RunPod press with no key is the same "no", with the way to RunPod\'s settings named', tRp.ok === false && /Open RunPod settings/.test(tRp.message) && (await run('slots.which')).switch.where === 'vps', tRp);
    check('the RunPod press says RunPod is checked first, with the price', /First it is checked: one small build pod/.test(sw.note.actions.find((a: any) => a.id === 'slots-runpod').confirm));
    const tVps = await tap(sw.note.actions.find((a: any) => a.id === 'slots-vps'));
    check('by tap: the VPS press says VPS slots are on already; the running step runs on', tVps.ok && tVps.switch.where === 'vps' && (await stepRuns()), tVps);
    check('and both places show VPS', (await bothSame()).same && (await switchOn('builds')).note.title === 'VPS slots are on');
    await run('slots.day-limit', { value: 0 });
    await go('builds');
    await report({ id: made.plan.id, steps: buildSteps.map((x: any) => ({ id: x.id, status: 'done' })) });
    await report({ id: made.plan.id, status: 'testing', ci: { state: 'running' } });
    check('CI has its animation, and says so in words', (await chipOf(made.plan.id)).anim === 'ci' && /CI/.test((await chipOf(made.plan.id)).label));
    await report({ id: made.plan.id, status: 'built' });
    await report({ id: made.plan.id, status: 'landing' });
    check('merging has its animation', (await chipOf(made.plan.id)).anim === 'merging' && (await chipOf(made.plan.id)).label === 'Merging');
    await report({ id: made.plan.id, status: 'landed' });
    await run('filter', { list: 'builds', key: 'status', value: 'done' });
    check('landing has its animation: a build that just landed lights up', (await chipOf(made.plan.id)).anim === 'landed' && (await chipOf(made.plan.id)).label === 'Landed');
    check('with nothing running every slot is free again', block(await page(), 'badges', 'slots').items.every((b: any) => b.text === 'free'));
    const spoken = await say('show slot 3');
    check('by voice: "show slot 3" opens the dialog on it and says what is there', spoken.ok && spoken.command === `${ID}.slots` && spoken.slot === 3 && /Slot 3 is free/.test(spoken.said) && (await page()).dialog?.id === 'slots', spoken);
    check('"close the slots" closes it', (await say('close the slots')).ok && !(await page()).dialog);

    await go('queue');
    p = await page();
    sound(p, 'queue');
    const qHead = p.blocks.find((b: any) => b.kind === 'head');
    check('polish: the Queue header says how full it is in a word', qHead?.id === 'head' && qHead.eyebrow === 'Build Studio · Orchestrator' && /^(\d+ queued|Full|Empty)\. /.test(qHead.text ?? ''), qHead);
    const qRow = block(p, 'grid', 'queue').rows.find((r: any) => r.id === second.plan.id);
    check('the queue lists what waits, in order, each with its moves', !!qRow && !!inMenu(qRow.menu, 'queue-move', 'front') && !!inMenu(qRow.menu, 'recall', 'recall-planned'), qRow?.menu?.map((m: any) => m.id));

    await run('dialog', { dialog: 'pause' });
    p = await page();
    sound(p, 'pause dialog');
    const paused = await tap(block(p, 'form', 'pause').actions[0], { why: 'main is red' });
    p = await page();
    check('Pause asks why in a small dialog, pauses, and closes', paused.ok && paused.brake.paused === true && !p.dialog, paused);
    const pausedNote = p.blocks.find((b: any) => b.kind === 'note' && b.id === 'paused');
    check('a paused pipeline says so over the page, with why and the way on', /main is red/.test(pausedNote?.text ?? '') && pausedNote.actions[0].command === `${ID}.resume`, pausedNote);
    await tap(pausedNote.actions[0]);
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/orchestrator.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
