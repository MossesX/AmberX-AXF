/**
 * Build Studio's screen, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * The shell asks for it (`build-studio.screen`, with the window's size) and draws what this answers; nothing here
 * runs in a browser. Every press on it is one of Build Studio's own commands with its arguments, so what a tap does,
 * voice, REST and MCP do too.
 *
 *   navigation   a bar with drop-downs, never tabs: Plans (Plans, By app, App list, New plan), Orchestrator (Builds,
 *                Queue, Step slots, pause and resume), Testing (Test lane, Test runs, Fix Library), Archive, Settings
 *                (the plugin's settings page, where builds at once lives; who drives the builds; the pipeline)
 *   plans        made, edited, sorted, filtered, sent, recalled and archived by a tap; a plan opens in place with its
 *                editor and its steps as rows that open
 *   orchestrator the step slots as badges in one row (free, or what runs there scrolling across, animated as its
 *                build's status), the builds in the order they run, each row opening to everything about it
 *   slots        a tap on a badge opens the dialog: every slot in a grid, the tapped one open, in focus and flashing;
 *                a row opens to everything about that run
 *   testing      the test lane, the test runs, and the Fix Library
 *   archive      search, filter, open, bring back (as a plan, pending or queued), delete for good (asked first)
 *
 * What is kept: the filters and the sort of the lists are one part of Build Studio's document on axHub (`view`).
 * What is open (a plan, a step, a dialog, the section) belongs to the running screen and starts fresh after a restart.
 *
 * This file puts the screen together. Its pieces are in `screen/`: `shared.ts` (what every piece uses), `nav.ts`,
 * `plan-menu.ts`, `plan-detail.ts`, `steps.ts` and `plans.ts`; the pieces still here are the next to move.
 */
import type { PluginContext, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import * as A from './apps';
import { CONTRACT } from './contract';
import * as D from './driver';
import * as F from './fixes';
import * as M from './model';
import { defaultOrder, queuedAt, raisedLimit, shortStamp } from './orchorder';
import * as P from './pipeline';
import { KNOBS, knobOf } from './rows';
import { nav, notes } from './screen/nav';
import { itemRow } from './screen/plan-detail';
import { itemMenu } from './screen/plan-menu';
import { appsSection, byAppSection, plansSection } from './screen/plans';
import { PLUGIN, PAGE_ADDRESS, PAGE_ASSET, VIEW_PART, SECTIONS, isSection, SECTION_WORDS, PLAN_FILTERS, BUILD_FILTERS, FILTER_LABEL, NONE, COLUMNS, ARCHIVE_PAGE, FLASH_MS, REFRESH_BUSY, REFRESH_IDLE, defaultView, savedView, liveOf, str, s, label, safe, cut, firstLine, ms, span, act, statusChip, STEP_LABEL, stepChip, RUN_CHIP, typeLabel, appName, mut, modelOptions, inFilter } from './screen/shared';
import type { Rec, Args, SavedView, ScreenDeps, Draw } from './screen/shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

/* What moved to `screen/shared.ts` and was exported from here is still exported from here, under the same names. */
export { PLUGIN, APP, PAGE_ADDRESS, PAGE_ASSET, VIEW_PART, SECTIONS, COLUMNS, defaultView, savedView, span, planText } from './screen/shared';
export type { Section, SavedView, ScreenDeps } from './screen/shared';

/* ------------------------------------------------------------------ the screen */

export function createScreen(deps: ScreenDeps) {
  /** Change the saved view (filters, sort): Build Studio's own, whoever drives. */
  const saveView = (ctx: PluginContext, fn: (v: SavedView) => void) => deps.change(ctx, (doc) => { const v = savedView(doc); fn(v); doc[VIEW_PART] = v; return v; }, 'own');

  /* ---------------- Orchestrator ---------------- */

  /** What a step slot is doing, in words: the badge, its ticker and the dialog's row. */
  function slotViews(d: Draw): Rec[] {
    const slots: Rec[] = M.stepSlots(d.doc).slots;
    return slots.map((r) => {
      if (r.empty) return { slot: r.slot, free: true, text: 'free' };
      const it = d.doc.items.find((x) => x.id === r.id);
      const total = it ? M.runSteps(it).length : 0;
      const st = it ? M.runSteps(it).find((x) => x.id === r.step) : null;
      const chip = it ? statusChip(it, d.at) : { label: 'Running', anim: 'running' };
      const anim = st?.kill ? 'fixing' : chip.anim && chip.anim !== 'failed' ? chip.anim : 'running';
      const ran = span(d.at - ms(r.since));
      return {
        slot: r.slot, free: false, id: r.id, step: r.step, n: r.n, total, title: r.title, stepTitle: r.stepTitle, lane: r.lane, model: r.model, since: r.since, result: r.result, anim, st, it,
        text: `s${r.n}/${total} · ${cut(String(r.title), 28)}`,
        ticker: `step ${r.n} of ${total}: ${r.stepTitle} · ${r.title} · ${M.modelLabel(r.model)} · ${chip.label.toLowerCase()} · ${ran}${st?.overtime ? ' · running long' : ''}${st?.kill ? ' · asked to stop' : ''}`,
        ran,
      };
    });
  }
  const slotBadges = (d: Draw): Rec => ({
    kind: 'badges', id: 'slots', label: 'Step slots',
    items: slotViews(d).map((v) => ({
      id: `slot-${v.slot}`, label: `${v.slot}`, text: v.text, ...(v.free ? {} : { ticker: v.ticker, anim: v.anim }),
      action: act(`slot-${v.slot}`, 'Open the step slots', 'slots', { slot: v.slot }, { hint: v.free ? `Slot ${v.slot} is free` : `Slot ${v.slot}: ${v.ticker}` }),
    })),
  });

  function buildsSection(d: Draw, lane: 'live' | 'test'): Rec[] {
    const { doc, view } = d;
    const q = M.queue(doc, lane);
    const brake = M.control(doc, lane);
    const pipe = P.status(doc.pipeline);
    const picked = lane === 'live' ? view.builds.status : [];
    const all = M.inLane(doc, lane).filter((it) => it.status !== 'planned');
    const shown = defaultOrder(all.filter((it) => inFilter(it, picked)).map((it) => ({ ...it, id: it.id, status: it.status, queueRank: it.queueRank })), q.map((it) => it.id)) as unknown as M.Item[];
    const open = d.live.item ? doc.items.find((it) => it.id === d.live.item && M.laneOf(it) === lane && it.status !== 'planned') : null;
    const rows = open && !shown.some((it) => it.id === open.id) ? [open, ...shown] : shown;
    const count = (st: string) => all.filter((it) => inFilter(it, [st])).length;
    const going = all.filter((it) => M.IN_PIPELINE.has(it.status)).length;
    const slots = M.stepSlots(doc);
    const head = lane === 'live'
      ? { kind: 'head', title: 'Orchestrator', text: `${going} of ${brake.cap} build${s(brake.cap)} running, ${q.length} queued of ${brake.queueLimit.limit}. Step slots: ${slots.used} of ${slots.total} in use.${D.drives(doc) && pipe.state === 'off' ? ' No pipeline is running: queued builds wait in queue order.' : pipe.state !== 'off' ? ` ${pipe.label} is ${pipe.state}.` : ''}` }
      : { kind: 'head', title: 'Test lane', text: `${CONTRACT.lanes.list.find((x) => x.id === 'test')!.help} ${going} running, ${q.length} queued.`,
        actions: [brake.paused ? mut(d, act('resume', 'Resume the test lane', 'test-lane.resume', {}, { say: true, tone: 'primary' })) : mut(d, act('pause', 'Pause the test lane', 'test-lane.pause', {}, { say: true }))] };
    const cols = d.narrow
      ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }]
      : [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'steps', label: 'Steps', size: 'narrow' }, { id: 'time', label: 'Time', size: 'narrow' }, { id: 'pr', label: 'PR', size: 'narrow' }, { id: 'when', label: 'Since', size: 'narrow' }].filter((c) => !view.builds.hidden.includes(c.id));
    return [
      head,
      ...(lane === 'test' && brake.paused ? [{ kind: 'note', id: 'test-paused', tone: 'warning', title: 'The test lane is paused', text: `No test build starts; one already started carries on.${brake.why ? ` Why: ${brake.why}.` : ''}` }] : []),
      ...(lane === 'live' ? [slotBadges(d), { kind: 'toolbar', id: 'builds', label: 'Filter the builds', groups: [
        { label: 'Status', caption: 'Status', items: BUILD_FILTERS.map((st) => act(`status-${st}`, `${FILTER_LABEL[st]} ${count(st)}`, 'filter', { list: 'builds', key: 'status', value: st }, { on: picked.includes(st), hint: `Show the builds that are ${FILTER_LABEL[st]!.toLowerCase()}` })) },
        { label: 'Pipeline', items: [brake.paused ? mut(d, act('resume', 'Resume', 'resume', {}, { say: true, hint: 'Let builds start again' })) : mut(d, act('pause', 'Pause', 'dialog', { dialog: 'pause' }, { hint: 'Nothing new starts; builds already started carry on' }))] },
      ] }] : []),
      { kind: 'grid', id: lane === 'live' ? 'builds' : 'test-builds', label: lane === 'live' ? 'Builds' : 'Test builds', columns: cols, rows: rows.map((it) => itemRow(d, it, lane === 'live' ? 'builds' : 'test-lane')),
        count: `${rows.length} of ${all.length} build${s(all.length)}`,
        empty: all.length
          ? { kind: 'state', state: 'empty', title: 'Nothing matches', text: 'No build is in the statuses picked above. Pick another status to see the rest.', actions: [act('clear', 'Show what is going on', 'filter.clear', { list: 'builds' }, { tone: 'primary' })] }
          : { kind: 'state', state: 'empty', title: lane === 'live' ? 'No builds yet' : 'No test builds yet', text: lane === 'live' ? 'A plan becomes a build when it is sent to pending or to the queue. Send one from Plans.' : 'Send a plan to the test lane from its menu in Plans: a real build through the real pipeline that never lands on main.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
      },
    ];
  }

  function queueSection(d: Draw): Rec[] {
    const { doc } = d;
    const q = M.queue(doc);
    const limit = M.queueLimit(doc);
    const held: Rec[] = M.control(doc).held ?? [];
    return [
      { kind: 'head', title: 'Queue', text: `${limit.count} of ${limit.limit} queued. Builds start from the top; an emergency send goes to the front. The limit is in Build Studio settings.`,
        actions: [{ id: 'settings', label: 'Queue limit', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'The queue limit is one of Build Studio\'s settings' }] },
      { kind: 'grid', id: 'queue', label: 'Queue',
        columns: d.narrow ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'place', label: 'Place', size: 'narrow', align: 'end' }, { id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'queued', label: 'Queued', size: 'narrow' }, { id: 'waiting', label: 'Waiting', size: 'narrow' }],
        rows: q.map((it, i) => {
          const why = held.find((h) => h.id === it.id);
          const sub = [typeLabel(it.type), appName(doc, it.app), why?.why ? `waits: ${str(why.why, 160)}` : ''].filter(Boolean).join(' · ');
          return {
            id: it.id, cells: d.narrow ? [{ text: `${i + 1}. ${it.title}`, sub }, { chip: statusChip(it, d.at) }] : [{ text: String(i + 1) }, { text: it.title, sub }, { chip: statusChip(it, d.at) }, { text: shortStamp(queuedAt(it as Rec)) }, { text: span(d.at - ms(it.sentAt || it.statusAt)) }],
            action: act('open', 'Open the build', 'plan', { id: it.id, in: 'builds' }), menu: itemMenu(d, it, 'queue').filter((m) => m.id !== 'open'),
          };
        }),
        empty: { kind: 'state', state: 'empty', title: 'Nothing is queued', text: 'Queue a plan from Plans and it waits here until the pipeline takes it.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
      },
    ];
  }

  /* ---------------- Testing ---------------- */

  async function testRunsSection(d: Draw): Promise<Rec[]> {
    const st = deps.store(d.ctx);
    const { rows, total } = await st.testLogList({ limit: 100 });
    const open = d.live.run ? await st.testLogGet(d.live.run) : null;
    return [
      { kind: 'head', title: 'Test runs', text: 'Every build that went through the test lane, the newest first. Open one for everything that happened in it.' },
      { kind: 'grid', id: 'test-runs', label: 'Test runs',
        columns: d.narrow ? [{ id: 'run', label: 'Run', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }] : [{ id: 'run', label: 'Run', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'steps', label: 'Steps', size: 'narrow', align: 'end' }, { id: 'started', label: 'Started', size: 'narrow' }, { id: 'finished', label: 'Finished', size: 'narrow' }],
        rows: rows.map((r) => {
          const id = String(r.id);
          const isOpen = open && String(open.id) === id;
          const chip = RUN_CHIP[String(r.state)] ?? { label: String(r.state || 'Unknown'), tone: 'muted' };
          const events: Rec[] = isOpen && Array.isArray(open.events) ? (open.events as Rec[]) : [];
          return {
            id, open: !!isOpen,
            cells: d.narrow ? [{ text: String(r.title), sub: `${shortStamp(String(r.startedAt))}${r.startedBy ? ` · by ${String(r.startedBy)}` : ''}` }, { chip }] : [{ text: String(r.title), sub: r.startedBy ? `sent by ${String(r.startedBy)}` : '' }, { chip }, { text: String(r.steps ?? 0) }, { text: shortStamp(String(r.startedAt)) }, { text: shortStamp(String(r.finishedAt || '')) }],
            action: act('open', isOpen ? 'Close' : 'Open', 'test-log.run', { id, toggle: true }),
            ...(isOpen ? { detail: [{ kind: 'grid', id: `run-${safe(id)}`, label: `What happened in ${String(r.title)}`, columns: [{ id: 'what', label: 'What happened', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
              rows: events.map((e, i) => ({ id: `e${i}`, cells: [{ text: str(e.text ?? e.note ?? e.status ?? e.kind, 600) || String(e.kind ?? 'event'), sub: [e.kind, e.by ? `by ${e.by}` : ''].filter(Boolean).join(' · ') }, { text: shortStamp(e.at) }] })),
              empty: { kind: 'state', state: 'empty', title: 'Nothing recorded', text: 'This run has no events.' } }] } : {}),
          };
        }),
        count: total > rows.length ? `The newest ${rows.length} of ${total} runs` : `${total} run${s(total)}`,
        empty: { kind: 'state', state: 'empty', title: 'No test run yet', text: 'A run shows up here when a plan is sent to the test lane.', actions: [act('test-lane', 'Go to the test lane', 'go', { to: 'test-lane' }, { tone: 'primary' })] },
      },
    ];
  }

  function fixesSection(d: Draw): Rec[] {
    const { doc, live } = d;
    const all = F.fixes(doc);
    const rows = F.searchFixes(doc, live.q.fixes ?? '');
    const undo = !!doc[F.FIXES_UNDO_PART];
    return [
      { kind: 'head', title: 'Fix Library', text: 'Failures that were seen before, each with what fixes it. A fix run of the pipeline reads it first, so a known failure is never worked out twice.' },
      { kind: 'form', id: 'new-fix', label: 'New fix', fields: [
        { id: 'title', kind: 'text', label: 'New fix', placeholder: 'What goes wrong, in a few words', required: true, wide: true, max: 200 },
        { id: 'fails', kind: 'area', label: 'What fails', placeholder: 'The words the log shows, and when it happens', rows: 3, max: 8000 },
        { id: 'fix', kind: 'area', label: 'What fixes it', placeholder: 'What to do about it', rows: 3, max: 8000 },
        { id: 'app', kind: 'select', label: 'App', value: '', options: [{ id: '', label: 'Every app' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string }))] },
      ], actions: [act('add', 'Add fix', 'fix.add', {}, { tone: 'primary', fields: ['title', 'fails', 'fix', 'app'] })] },
      ...(all.length || undo ? [{ kind: 'toolbar', id: 'fixes', label: 'Find a fix', groups: [{ label: 'Find', items: [
        { kind: 'search', id: 'q', label: 'Search the Fix Library', placeholder: 'Search the Fix Library', value: live.q.fixes ?? '', arg: 'q', action: act('search', 'Search the Fix Library', 'search', { list: 'fixes' }) },
        ...(undo ? [act('undo', 'Undo removal', 'fix.undo', {}, { say: true, hint: 'Bring the fix removed last back' })] : []),
      ] }] }] : []),
      { kind: 'grid', id: 'fixes', label: 'Fix Library',
        columns: d.narrow ? [{ id: 'fix', label: 'Fix', size: 'main' }] : [{ id: 'fix', label: 'Fix', size: 'main' }, { id: 'app', label: 'App', size: 'narrow' }, { id: 'changed', label: 'Changed', size: 'narrow' }],
        rows: rows.map((f) => {
          const open = live.fix === f.id;
          const remove = act('remove', 'Remove', 'fix.remove', { id: f.id }, { tone: 'danger', hint: 'It can be brought back with Undo' });
          return {
            id: f.id, open, cells: d.narrow ? [{ text: f.title, sub: [f.app ? appName(doc, f.app) : '', firstLine(f.fails, 100)].filter(Boolean).join(' · ') }] : [{ text: f.title, sub: firstLine(f.fails) }, { text: f.app ? appName(doc, f.app) : 'Every app' }, { text: shortStamp(f.updatedAt), sub: f.updatedBy ? `by ${f.updatedBy}` : '' }],
            action: act('open', open ? 'Close' : 'Open', 'fix.show', { id: f.id, toggle: true }), menu: [act('open', open ? 'Close' : 'Open', 'fix.show', { id: f.id, toggle: true }), act('text', 'Copy as text', 'fix.show', { id: f.id, copy: true }, { say: true }), { separator: true }, remove],
            ...(open ? { detail: [
              { kind: 'form', id: `fix-${safe(f.id)}`, label: `Fix: ${f.title}`, fields: [
                { id: 'title', kind: 'text', label: 'Name', value: f.title, required: true, wide: true, max: 200, save: act('save-title', 'Save the name', 'fix.edit', { id: f.id }) },
                { id: 'fails', kind: 'area', label: 'What fails', value: f.fails, rows: 4, max: 8000, save: act('save-fails', 'Save what fails', 'fix.edit', { id: f.id }) },
                { id: 'fix', kind: 'area', label: 'What fixes it', value: f.fix, rows: 4, max: 8000, save: act('save-fix', 'Save what fixes it', 'fix.edit', { id: f.id }) },
                { id: 'app', kind: 'select', label: 'App', value: f.app, options: [{ id: '', label: 'Every app' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string })), ...(f.app && !d.apps.some((a) => a.id === f.app) ? [{ id: f.app, label: f.app }] : [])], save: act('save-app', 'Set the app', 'fix.edit', { id: f.id }) },
              ] },
              { kind: 'facts', items: [{ label: 'Added', value: `${shortStamp(f.addedAt)}${f.addedBy ? ` by ${f.addedBy}` : ''}` }, { label: 'Changed', value: `${shortStamp(f.updatedAt)}${f.updatedBy ? ` by ${f.updatedBy}` : ''}` }] },
              { kind: 'actions', id: `fix-acts-${safe(f.id)}`, items: [remove] },
            ] } : {}),
          };
        }),
        count: rows.length === all.length ? `${all.length} fix${all.length === 1 ? '' : 'es'}` : `${rows.length} of ${all.length} fixes`,
        empty: all.length
          ? { kind: 'state', state: 'empty', title: 'Nothing found', text: 'No fix holds those words. Clear the search to see them all.', actions: [act('clear', 'Clear the search', 'search', { list: 'fixes', q: '' }, { tone: 'primary' })] }
          : { kind: 'state', state: 'empty', title: 'The Fix Library is empty', text: 'When a failure and its fix are worth keeping, write them on the lines above. The next fix run reads them before it starts.' },
      },
    ];
  }

  /* ---------------- Archive ---------------- */

  async function archiveSection(d: Draw): Promise<Rec[]> {
    const { live, view } = d;
    const st = deps.store(d.ctx);
    const got = await st.archiveList({ q: live.q.archive ?? '', kind: view.archive.kind, source: view.archive.source, limit: live.archiveLimit, offset: 0 });
    const open = live.archived ? await st.archiveGet(live.archived) : null;
    const KIND: Record<string, string> = { plan: 'Plan', step: 'Step', 'build-record': 'Build record' };
    const sources = Object.keys(got.counts.sourceSet ?? {}).sort();
    const filtered = !!(live.q.archive || view.archive.kind || view.archive.source);
    return [
      { kind: 'head', title: 'Archive', text: 'Archived plans, steps and old build records. They never come back by themselves: bring one back as a plan, or delete it for good.' },
      { kind: 'toolbar', id: 'archive', label: 'Find in the archive', groups: [{ label: 'Find', items: [
        { kind: 'search', id: 'q', label: 'Search the archive', placeholder: 'Search the archive', value: live.q.archive ?? '', arg: 'q', action: act('search', 'Search the archive', 'search', { list: 'archive' }) },
        { kind: 'select', id: 'kind', label: 'Kind', value: view.archive.kind, arg: 'value', options: [{ id: '', label: 'Every kind' }, ...CONTRACT.archiveKinds.map((k) => ({ id: k, label: `${KIND[k] ?? k}s${got.counts.kind?.[k] ? ` (${got.counts.kind[k]})` : ''}` }))], action: act('kind', 'Filter by kind', 'filter', { list: 'archive', key: 'kind' }) },
        ...(sources.length > 1 ? [{ kind: 'select', id: 'source', label: 'Where it came from', value: view.archive.source, arg: 'value', options: [{ id: '', label: 'Every source' }, ...sources.map((x) => ({ id: x, label: `${x} (${got.counts.sourceSet[x]})` }))], action: act('source', 'Filter by source', 'filter', { list: 'archive', key: 'source' }) }] : []),
        ...(filtered ? [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' })] : []),
      ] }] },
      { kind: 'grid', id: 'archive', label: 'Archive',
        columns: d.narrow ? [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }] : [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }, { id: 'status', label: 'It was', size: 'narrow' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: got.rows.map((r) => {
          const id = String(r.id);
          const isOpen = open && String(open.id) === id;
          const item: Rec = isOpen && open.item && typeof open.item === 'object' ? (open.item as Rec) : {};
          const steps: Rec[] = Array.isArray(item.steps) ? item.steps : [];
          const acts = [
            mut(d, act('restore', 'Bring back as a plan', 'archive.restore', { id }, { say: true, tone: 'primary' })),
            mut(d, act('restore-pending', 'Bring back, pending', 'archive.restore', { id, to: 'pending' }, { say: true })),
            mut(d, act('restore-queued', 'Bring back and queue', 'archive.restore', { id, to: 'queued' }, { say: true })),
            act('text', 'Copy as text', 'archive.show', { id, copy: true }, { say: true }),
            mut(d, act('delete', 'Delete for good', 'archive.delete', { id }, { tone: 'danger', say: true, confirm: `Delete "${cut(String(r.title), 60)}" from the archive for good? It cannot be brought back.` })),
          ];
          return {
            id, open: !!isOpen,
            cells: d.narrow ? [{ text: String(r.title), sub: [`${shortStamp(String(r.archivedAt))} by ${String(r.archivedBy)}`, str(r.reason, 120)].filter(Boolean).join(' · ') }, { chip: { label: KIND[String(r.kind)] ?? String(r.kind), tone: 'muted' } }]
              : [{ text: String(r.title), sub: [r.plan && typeof r.plan === 'object' ? `from ${String((r.plan as Rec).title)}` : '', str(r.reason, 160)].filter(Boolean).join(' · ') }, { chip: { label: KIND[String(r.kind)] ?? String(r.kind), tone: 'muted' } }, { text: r.status ? label(String(r.status)) : '' }, { text: shortStamp(String(r.archivedAt)), sub: `by ${String(r.archivedBy)}` }],
            action: act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }),
            menu: [act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }), { id: 'restore', label: 'Bring back', items: acts.slice(0, 3) }, acts[3]!, { separator: true }, acts[4]!],
            ...(isOpen ? { detail: [
              { kind: 'facts', items: [
                { label: 'Archived', value: `${shortStamp(String(open.archivedAt))} by ${String(open.archivedBy)}` }, ...(open.reason ? [{ label: 'Why', value: str(open.reason, 2000) }] : []),
                { label: 'Came from', value: String(open.sourceSet ?? '') }, ...(item.type || item.app ? [{ label: 'Type and app', value: [typeLabel(String(item.type ?? '')), String(item.app ?? '')].filter(Boolean).join(' · ') }] : []),
              ] },
              ...(str(item.notes ?? item.text, 20_000) ? [{ kind: 'text', text: str(item.notes ?? item.text, 20_000) }] : []),
              ...(steps.length ? [{ kind: 'grid', id: `archived-steps-${safe(id)}`, label: `Steps of ${String(r.title)}`, columns: [{ id: 'step', label: 'Step', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }],
                rows: steps.map((x, i) => ({ id: String(x.id ?? i), cells: [{ text: `${i + 1}. ${str(x.title, 600)}`, sub: firstLine(x.text) }, { chip: stepChip(x) }] })) }] : []),
              { kind: 'actions', id: `archived-acts-${safe(id)}`, items: acts },
            ] } : {}),
          };
        }),
        count: got.total > got.rows.length ? `Showing ${got.rows.length} of ${got.total}` : `${got.total} archived`,
        ...(got.total > got.rows.length ? { more: act('more', 'Show more', 'archive.more', {}) } : {}),
        empty: filtered
          ? { kind: 'state', state: 'empty', title: 'Nothing found', text: 'Nothing in the archive fits. Clear the filters to see everything.', actions: [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' }, { tone: 'primary' })] }
          : { kind: 'state', state: 'empty', title: 'The archive is empty', text: 'A plan or a step that is archived is kept here, apart from the live plans.' },
      },
    ];
  }

  /* ---------------- Settings: who drives, the pipeline and the brake ---------------- */

  function driverSection(d: Draw): Rec[] {
    const v = D.view(d.doc);
    const take = act('take', 'Switch the driver over', 'driver.take', {}, { tone: 'primary', say: true, confirm: 'Switch the driver over? From then on this Build Studio drives the builds, and the old pipeline must stay off.', ...(v.on || v.canSwitch ? {} : { disabled: String(v.blocked) }) });
    const release = act('release', 'Hand the driver back', 'driver.release', {}, { say: true, confirm: 'Hand the driver back to the old Build Studio? This one stops driving and only shows the builds.', ...(v.on && !v.canSwitch ? { disabled: String(v.blocked) } : {}) });
    const log: Rec[] = (v.log as Rec[]).slice(0, 20);
    return [
      { kind: 'head', title: 'Who drives the builds', text: 'Only one Build Studio drives the builds: the old one, or this one. One switch hands them over, and back.' },
      { kind: 'note', id: 'driver', tone: v.on ? 'success' : 'warning', title: v.on ? 'This Build Studio drives the builds' : 'The old Build Studio drives the builds', text: deps.driverSaid(d.doc), actions: [v.on ? release : take] },
      { kind: 'facts', items: [
        { label: 'Driver', value: String(v.name), chip: { label: v.on ? 'On here' : 'Off here', tone: v.on ? 'success' : 'warning' } },
        ...(v.at ? [{ label: 'Since', value: `${shortStamp(v.at)}${v.by ? ` (${v.by})` : ''}` }] : []),
        ...(v.sync ? [{ label: 'Last reading of the old one', value: `${shortStamp(v.sync.at)}: ${v.sync.plans} plan${s(v.sync.plans)} and build${s(v.sync.plans)}, ${v.sync.building} building, ${v.sync.queued} queued` }] : [{ label: 'Last reading of the old one', value: 'Not read yet' }]),
        ...(v.blocked ? [{ label: v.on ? 'Before handing back' : 'Before the switch', value: String(v.blocked) }] : []),
      ] },
      ...(log.length ? [{ kind: 'section', id: 'driver-log', title: 'Hand-overs', blocks: [{ kind: 'grid', id: 'driver-log', label: 'Hand-overs', columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: log.map((e, i) => ({ id: `d${i}`, cells: [{ text: e.to === 'new' ? 'Switched over to this Build Studio' : 'Handed back to the old Build Studio', sub: [e.by ? `by ${e.by}` : '', str(e.why, 200)].filter(Boolean).join(' · ') }, { text: shortStamp(e.at) }] })) }] }] : []),
    ];
  }

  async function pipelineSection(d: Draw): Promise<Rec[]> {
    const { doc } = d;
    const pipe = P.status(doc.pipeline);
    const brake = M.control(doc);
    const log = await deps.store(d.ctx).knobLog();
    const settings = { id: 'settings', label: 'Change these in settings', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'Builds at once, step slots, the queue limit, the step time cap and the loop check are Build Studio\'s settings' };
    const loop = brake.loopCheck;
    return [
      { kind: 'head', title: 'Pipeline and brake', text: 'The pipeline builds what is queued. The brake says how much runs at once; its numbers are settings.' },
      { kind: 'section', id: 'pipeline', title: 'Pipeline', blocks: [
        { kind: 'facts', items: [
          { label: 'Pipeline', value: pipe.label, chip: pipe.state === 'off' ? { label: 'Off', tone: 'muted' } : { label: pipe.state[0]!.toUpperCase() + pipe.state.slice(1), ...(pipe.state === 'working' ? { anim: 'building' } : pipe.state === 'stuck' || pipe.state === 'error' ? { tone: 'danger' } : { tone: 'success' }) } },
          ...(pipe.note ? [{ label: 'It says', value: pipe.note }] : []), ...(pipe.at ? [{ label: 'Heard from', value: shortStamp(pipe.at) }] : []),
        ] },
        { kind: 'actions', id: 'pipeline-acts', items: [
          brake.paused ? mut(d, act('resume', 'Resume the pipeline', 'resume', {}, { tone: 'primary', say: true })) : mut(d, act('pause', 'Pause the pipeline', 'dialog', { dialog: 'pause' })),
          act('time-check', 'Check the step times', 'time-check', {}, { say: true, hint: 'Ask about steps over their time cap and stop one stuck in a loop' }),
        ] },
      ] },
      { kind: 'section', id: 'brake', title: 'The brake', actions: [settings], blocks: [{ kind: 'facts', items: [
        { label: 'Pipeline', value: brake.paused ? `Paused${brake.why ? `: ${brake.why}` : ''}` : 'Running', chip: brake.paused ? { label: 'Paused', tone: 'warning' } : { label: 'Running', tone: 'success' } },
        { label: 'Builds at once', value: `${brake.cap} (${brake.active} running, ${brake.room} more may start)` },
        { label: 'Step slots', value: `${brake.stepSlots.total} (${brake.stepSlots.used} in use)` },
        { label: 'Queue limit', value: `${brake.queueLimit.limit} (${brake.queueLimit.count} queued)` },
        { label: 'Step time cap', value: `${brake.stepCap.minutes} minutes, then a step is asked about; it is never stopped just for running long` },
        { label: 'Loop check', value: `Stopped after the same thing ${loop.repeats} times in a row, the same error ${loop.errors} times, or ${loop.stallMinutes} minutes with no progress` },
      ] }] },
      ...(log.length ? [{ kind: 'section', id: 'brake-log', title: 'Changes to the numbers', blocks: [{ kind: 'grid', id: 'brake-log', label: 'Changes to the numbers', columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: [...log].reverse().slice(0, 20).map((c, i) => ({ id: `k${i}`, cells: [{ text: `${knobOf(c.key)?.label ?? c.key}: ${c.from} to ${c.to}`, sub: [c.by ? `by ${c.by}` : '', c.why].filter(Boolean).join(' · ') }, { text: shortStamp(c.at) }] })) }] }] : []),
      { kind: 'section', id: 'statuses', title: 'Statuses and who moves them', blocks: [{ kind: 'grid', id: 'statuses', label: 'Statuses', columns: [{ id: 'status', label: 'Status', size: 'narrow' }, { id: 'help', label: 'What it means', size: 'main' }],
        rows: CONTRACT.statuses.map((x) => ({ id: x.id, cells: [{ chip: statusChip({ status: x.id, finishedAt: '' }, d.at) }, { text: x.help, sub: x.by === 'studio' ? 'Moved by you' : 'Moved by the pipeline' }] })) }] },
    ];
  }

  /* ---------------- dialogs ---------------- */

  function dialogOf(d: Draw): Rec | null {
    const g = d.live.dialog;
    if (!g) return null;
    const close = act('close', 'Close', 'dialog.close');
    if (g.kind === 'slots') {
      const views = slotViews(d);
      const flash = typeof g.slot === 'number' && d.at - Number(g.at) < FLASH_MS ? g.slot : 0;
      const open: number[] = Array.isArray(g.open) ? g.open : [];
      return {
        id: 'slots', title: 'Step slots', size: 'wide', asset: 'dialog:build-studio.slots', close,
        text: `${views.filter((v) => !v.free).length} of ${views.length} in use. A step run starts only in a free slot; how many there are is in Build Studio settings.`,
        blocks: [{ kind: 'grid', id: 'slots', label: 'Step slots',
          columns: d.narrow ? [{ id: 'slot', label: 'Slot', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'slot', label: 'Slot', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'model', label: 'Model', size: 'narrow' }, { id: 'time', label: 'Running for', size: 'narrow' }],
          rows: views.map((v) => {
            const isOpen = open.includes(v.slot);
            const chip = v.free ? { label: 'Free', tone: 'muted' } : { label: v.st ? stepChip(v.st).label : 'Running', anim: v.anim };
            const it: M.Item | undefined = v.it;
            const st: Rec | undefined = v.st;
            const detail: Rec[] = v.free
              ? [{ kind: 'text', tone: 'muted', text: 'Nothing runs in this slot. The next step that is due takes it.' }]
              : [
                { kind: 'facts', items: [
                  { label: 'Build', value: String(v.title), ...(it ? { chip: statusChip(it, d.at) } : {}) },
                  { label: 'Step', value: `${v.n} of ${v.total}: ${v.stepTitle}` },
                  { label: 'Lane', value: v.lane === 'test' ? 'Test lane' : 'Live' },
                  { label: 'Model', value: `${M.modelLabel(String(v.model))}${it && st ? ` (${M.pickedBy(M.stepModel(it, st).source)}): ${M.stepModel(it, st).why}` : ''}` },
                  { label: 'Running since', value: `${shortStamp(String(v.since))} (${v.ran})${st?.overtime ? `, past the ${M.stepCap(d.doc).minutes} minute cap` : ''}` },
                  ...(it ? [{ label: 'Steps done', value: `${M.runSteps(it).filter((x) => x.status === 'done').length} of ${v.total}` }] : []),
                  ...(st?.kill ? [{ label: 'Asked to stop', value: st.kill.reason === 'loop' ? 'Stuck in a loop' : `by ${st.kill.by || 'someone'}` }] : []),
                  ...((st?.files ?? []).length ? [{ label: 'Files', value: (st!.files as string[]).join(', ') }] : []),
                  ...(it?.build?.pipeline?.note ? [{ label: 'The pipeline says', value: str(it.build.pipeline.note, 600) }] : []),
                ] },
                ...(st?.text ? [{ kind: 'text', text: str(st.text, 6000) }] : []),
                ...(v.result ? [{ kind: 'section', id: `slot-result-${v.slot}`, title: 'What it said last', blocks: [{ kind: 'text', text: String(v.result), mono: true }] }] : []),
                { kind: 'actions', id: `slot-acts-${v.slot}`, items: [
                  act('build', 'Open the build', 'plan', { id: v.id, in: 'builds', step: v.step }, { tone: 'primary' }),
                  ...(st?.overtime && !st?.kill ? [mut(d, act('keep', 'Let it keep going', 'step.keep', { id: v.id, step: v.step }, { say: true }))] : []),
                  ...(!st?.kill ? [mut(d, act('kill', 'Stop this step', 'step.kill', { id: v.id, step: v.step }, { say: true, tone: 'danger', confirm: `Stop step ${v.n} of "${cut(String(v.title), 50)}"? It is reported failed and takes its normal fix or retry path.` }))] : []),
                ] },
              ];
            return {
              id: `slot-${v.slot}`, open: isOpen, detail, ...(flash === v.slot ? { flash: true } : {}), ...(v.free ? {} : { anim: v.anim }),
              cells: d.narrow ? [{ text: v.free ? `Slot ${v.slot}` : `Slot ${v.slot}: ${v.stepTitle}`, sub: v.free ? '' : `step ${v.n} of ${v.total} · ${v.title} · ${v.ran}` }, { chip }]
                : [{ text: v.free ? `Slot ${v.slot}` : `Slot ${v.slot}: ${v.stepTitle}`, sub: v.free ? '' : `step ${v.n} of ${v.total} · ${v.title}` }, { chip }, { text: v.free ? '' : M.modelLabel(String(v.model)) }, { text: v.free ? '' : String(v.ran) }],
              action: act('open', isOpen ? 'Close' : 'Open', 'slot.show', { slot: v.slot }),
            };
          }) }],
      };
    }
    const it = g.id ? d.doc.items.find((x) => x.id === g.id) : null;
    if (g.kind === 'models' && it) {
      const v = M.modelsView(it);
      const lock = v.closed ? 'This build has nothing left to run, so its models are not changed.' : d.lock;
      return {
        id: 'models', title: 'Model assignment', size: 'wide', asset: 'dialog:build-studio.models', close, text: `${v.title}. ${String(v.build.suggestedWhy)[0]!.toUpperCase()}${String(v.build.suggestedWhy).slice(1)}.${v.split ? ' It was split already: a change splits it again with these models.' : ''}`,
        blocks: [
          { kind: 'toolbar', id: 'models-build', label: 'For the whole build', groups: [{ label: 'For the whole build', items: [
            { kind: 'text', id: 'build-label', text: 'For the whole build:' },
            ...[['', 'Let the splitter pick'], ['fable', M.modelLabel('fable')], ['opus', M.modelLabel('opus')]].map(([id, text]) => ({ ...act(`build-${id || 'auto'}`, text!, 'model.set', { id: it.id, model: id || 'auto' }, { on: (it.model || '') === id }), ...(lock ? { disabled: lock } : {}) })),
          ] }] },
          { kind: 'form', id: 'models-steps', label: 'For each step', fields: (v.steps as Rec[]).map((st) => ({
            id: safe(String(st.id)), arg: 'model', kind: 'select', label: `${st.n}. ${cut(String(st.title), 80)}`, value: st.pick ?? '', hint: `Runs on ${M.modelLabel(String(st.model))}: ${st.why}.`,
            options: modelOptions(`Not picked (${st.source === 'build' ? 'the build\'s' : `suggested ${M.modelLabel(String(st.suggested))}`})`),
            save: act(`step-${safe(String(st.id))}`, `Set the model of step ${st.n}`, 'model.set', { id: it.id, step: st.id }),
            ...(st.locked ? { disabled: 'This step is running or has run: it keeps the model it ran on.' } : lock ? { disabled: lock } : {}),
          })) },
          ...((v.steps as Rec[]).length ? [] : [{ kind: 'text', tone: 'muted', text: 'It has no steps yet. The splitter picks a model for each step once there are some.' }]),
        ],
        actions: [act('done', 'Done', 'dialog.close', {}, { tone: 'primary' })],
      };
    }
    if (g.kind === 'queue-full' && it) {
      const limit = M.queueLimit(d.doc);
      const to = raisedLimit({ limit: limit.limit, count: limit.count, max: limit.max });
      return {
        id: 'queue-full', title: `Queue full (${limit.count} of ${limit.limit})`, size: 'small', asset: 'dialog:build-studio.queue-full', close: act('close', 'Cancel', 'dialog.close'),
        text: `"${cut(it.title, 80)}" was not queued. Raise the limit to queue it now, or cancel and leave it as it is.`,
        blocks: [{ kind: 'form', id: 'queue-full', label: 'Queue limit', fields: [{ id: 'limit', kind: 'number', label: `Queue limit (${limit.min} to ${limit.max})`, value: to, required: true }],
          actions: [mut(d, act('raise', 'Raise and queue', g.emergency ? 'emergency' : 'queue', { id: it.id }, { tone: 'primary', fields: ['limit'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }],
      };
    }
    if (g.kind === 'step-new' && it) {
      const [i] = g.step ? (() => { try { return M.findStep(it, g.step); } catch { return [-1]; } })() : [-1];
      const where = g.where === 'before' ? 'before' : 'after';
      return {
        id: 'step-new', title: i >= 0 ? `New step ${where === 'before' ? 'above' : 'below'} step ${i + 1}` : 'New step', size: 'small', asset: 'dialog:build-studio.step-new', close: act('close', 'Cancel', 'dialog.close'),
        blocks: [{ kind: 'form', id: 'step-new', label: 'New step', fields: [
          { id: 'title', kind: 'text', label: 'Step', placeholder: 'What this step builds', required: true, wide: true, max: 600 }, { id: 'text', kind: 'area', label: 'What to do', rows: 4, max: 100_000, wide: true },
        ], actions: [mut(d, act('add', 'Add step', 'step.add', { id: it.id, ...(g.step ? { [where]: g.step } : {}) }, { tone: 'primary', fields: ['title', 'text'] })), act('cancel', 'Cancel', 'dialog.close')] }],
      };
    }
    if (g.kind === 'step-move' && it) {
      const targets = d.doc.items.filter((x) => x.id !== it.id && M.EDITABLE.has(x.status));
      let title = '';
      try { title = String(M.findStep(it, g.step)[1].title); } catch { return null; }
      return {
        id: 'step-move', title: 'Move the step to another plan', size: 'small', asset: 'dialog:build-studio.step-move', close: act('close', 'Cancel', 'dialog.close'),
        text: `"${cut(title, 80)}" leaves "${cut(it.title, 60)}" and goes to the end of the plan picked.`,
        blocks: targets.length
          ? [{ kind: 'form', id: 'step-move', label: 'Move the step', fields: [{ id: 'to', kind: 'select', label: 'Plan', value: targets[0]!.id, options: targets.map((x) => ({ id: x.id, label: `${cut(x.title, 70)} (${label(x.status).toLowerCase()})` })) }],
            actions: [mut(d, act('move', 'Move it', 'step.move', { id: it.id, step: g.step }, { tone: 'primary', fields: ['to'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }]
          : [{ kind: 'state', state: 'empty', title: 'No other plan can take it', text: 'A step moves only to a plan that is not sent yet. Make another plan first.', actions: [act('cancel', 'Close', 'dialog.close', {}, { tone: 'primary' })] }],
      };
    }
    if (g.kind === 'columns') {
      const field = (which: 'plans' | 'builds', name: string) => COLUMNS[which].map(([id, text]) => ({
        id: `${which}-${id}`, arg: 'shown', kind: 'check', label: `${name}: ${text}`, value: !d.view[which].hidden.includes(id), save: act(`${which}-${id}`, `Show or hide ${text}`, 'column.show', { list: which, col: id }),
      }));
      return {
        id: 'columns', title: 'Columns', size: 'small', asset: 'dialog:build-studio.columns', close,
        text: 'Which columns the plans and the builds show on a computer. The name and the status always show; a phone shows those two.',
        blocks: [{ kind: 'form', id: 'columns', label: 'Columns', fields: [...field('plans', 'Plans'), ...field('builds', 'Builds')] }],
        actions: [act('reset', 'Show every column', 'column.show', { all: true }), act('done', 'Done', 'dialog.close', {}, { tone: 'primary' })],
      };
    }
    if (g.kind === 'pause') {
      return {
        id: 'pause', title: 'Pause the pipeline', size: 'small', asset: 'dialog:build-studio.pause', close: act('close', 'Cancel', 'dialog.close'),
        text: 'Nothing new starts while it is paused. Builds that already started carry on to the end.',
        blocks: [{ kind: 'form', id: 'pause', label: 'Pause the pipeline', fields: [{ id: 'why', kind: 'text', label: 'Why (shown to everyone while it is paused)', placeholder: 'main is red', wide: true, max: 400 }],
          actions: [mut(d, act('pause', 'Pause the pipeline', 'pause', {}, { tone: 'primary', fields: ['why'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }],
      };
    }
    return null;
  }

  /* ---------------- the page ---------------- */

  const screen: PluginRun = async (args, ctx) => {
    const engine = ctx.engines.get('page');
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const at = Date.now();
    const d: Draw = {
      ctx, doc, live, view: savedView(doc), narrow: engine.pageNarrow(Number(args.width)), at,
      lock: D.drives(doc) ? undefined : 'The old Build Studio drives the builds, so this is changed there. To change it here, switch the driver over (Settings, Who drives the builds).',
      apps: Array.isArray(doc.apps) ? (doc.apps as Rec[]) : [],
    };
    // what was open and is gone (removed, archived, by anyone) closes by itself
    if (live.item && !doc.items.some((it) => it.id === live.item)) { live.item = null; live.steps.clear(); }
    if (live.dialog?.id && !doc.items.some((it) => it.id === live.dialog!.id)) live.dialog = null;
    let body: Rec[];
    switch (live.section) {
      case 'by-app': body = byAppSection(d); break;
      case 'apps': body = appsSection(d); break;
      case 'builds': body = buildsSection(d, 'live'); break;
      case 'queue': body = queueSection(d); break;
      case 'test-lane': body = buildsSection(d, 'test'); break;
      case 'test-runs': body = await testRunsSection(d); break;
      case 'fixes': body = fixesSection(d); break;
      case 'archive': body = await archiveSection(d); break;
      case 'driver': body = driverSection(d); break;
      case 'pipeline': body = await pipelineSection(d); break;
      default: body = plansSection(d);
    }
    const dialog = dialogOf(d);
    if (!dialog) live.dialog = null;
    const busy = doc.items.some((it) => M.IN_PIPELINE.has(it.status)) || dialog?.id === 'slots';
    const c = (st: string) => doc.items.filter((it) => it.status === st).length;
    const sectionLabel = SECTIONS.find((x) => x.id === live.section)!.label;
    return {
      $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Build Studio', address: PAGE_ADDRESS, asset: PAGE_ASSET, section: live.section, narrow: d.narrow,
      refresh: busy ? REFRESH_BUSY : REFRESH_IDLE,
      blocks: [nav(d), ...notes(d), ...body], dialog,
      said: `Build Studio, ${sectionLabel}. ${c('planned') + c('pending')} plan${s(c('planned') + c('pending'))} not sent, ${c('queued')} queued, ${doc.items.filter((it) => M.IN_PIPELINE.has(it.status)).length} building.${dialog ? ` ${dialog.title} is open.` : ''}`,
    };
  };

  /* ---------------- the screen's own commands ---------------- */

  const go: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const said = M.fold(args.to ?? args.words);
    const to = isSection(args.to) ? args.to : SECTION_WORDS[said] ?? SECTION_WORDS[said.replace(/^the /, '')];
    if (!to) throw new M.Refused(`Build Studio has no page called "${str(args.to ?? args.words)}". Its pages: ${SECTIONS.map((x) => x.label).join(', ')}.`, 'not_found');
    live.section = to;
    live.dialog = null;
    if (args.new === true) { live.draft = { type: str(args.type).toLowerCase(), app: M.appSlug(args.app) }; live.item = null; }
    return { section: to, said: `Build Studio shows ${SECTIONS.find((x) => x.id === to)!.label}.`, ...(args.new === true ? { focus: 'new-plan' } : {}) };
  };

  const filter: PluginRun = async (args, ctx) => {
    const which = str(args.list) || 'plans';
    let key = str(args.key);
    let value = str(args.value);
    if (!key && args.words !== undefined) { // "filter the plans by fixes" / "by planned" / "by media drop"
      const said = M.fold(args.words).replace(/^(?:the )?plans by /, '');
      const status = PLAN_FILTERS.find((x) => x === said || FILTER_LABEL[x]!.toLowerCase() === said);
      const type = said === 'no type' ? NONE : CONTRACT.types.list.find((t) => [t.id, t.label.toLowerCase(), `${t.label.toLowerCase()}s`, `${t.label.toLowerCase()}es`].includes(said) || t.id.replace(/-/g, ' ') === said)?.id;
      if (status) { key = 'status'; value = status; } else if (type) { key = 'type'; value = type; } else { key = 'app'; value = said === 'no app' ? NONE : M.appSlug(said); }
    }
    const flip = (have: string[]) => (args.on === false || (args.on !== true && have.includes(value)) ? have.filter((x) => x !== value) : [...new Set([...have, value])]);
    const v = await saveView(ctx, (view) => {
      if (which === 'plans' && key === 'status' && (PLAN_FILTERS as readonly string[]).includes(value)) view.plans.status = flip(view.plans.status);
      else if (which === 'plans' && key === 'type' && value) view.plans.type = flip(view.plans.type);
      else if (which === 'plans' && key === 'app' && value) view.plans.app = flip(view.plans.app);
      else if (which === 'builds' && key === 'status' && (BUILD_FILTERS as readonly string[]).includes(value)) view.builds.status = flip(view.builds.status);
      else if (which === 'archive' && key === 'kind') view.archive.kind = CONTRACT.archiveKinds.includes(value) ? value : '';
      else if (which === 'archive' && key === 'source') view.archive.source = value;
      else throw new M.Refused('say what to filter: the plans by status, type or app; the builds by status; the archive by kind or source', 'invalid');
    });
    if (which === 'archive') liveOf(ctx).archiveLimit = ARCHIVE_PAGE;
    return { view: v, said: `Filtered the ${which}.` };
  };

  const filterClear: PluginRun = async (args, ctx) => {
    const which = str(args.list) || 'plans';
    const live = liveOf(ctx);
    const d = defaultView();
    const v = await saveView(ctx, (view) => { if (which === 'builds') view.builds = d.builds; else if (which === 'archive') view.archive = d.archive; else view.plans = { ...d.plans, sort: view.plans.sort, dir: view.plans.dir }; });
    delete live.q[which === 'builds' ? 'builds' : which];
    if (which === 'archive') live.archiveLimit = ARCHIVE_PAGE;
    return { view: v, said: `The ${which} are back on their first filters.` };
  };

  const sort: PluginRun = async (args, ctx) => {
    const said = M.fold(args.by ?? args.words);
    const by = ({ name: 'title', title: 'title', status: 'status', changed: 'updated', updated: 'updated', 'when they changed': 'updated', 'my order': '', 'my own order': '', order: '', '': '' } as Record<string, string>)[said] ?? said;
    const v = await saveView(ctx, (view) => {
      if (!['', 'title', 'status', 'updated'].includes(by)) throw new M.Refused('the plans sort by title, status or updated', 'invalid');
      view.plans.dir = args.dir === 'desc' || args.dir === 'asc' ? args.dir : view.plans.sort === by && view.plans.dir === 'asc' ? 'desc' : by === 'updated' && view.plans.sort !== by ? 'desc' : 'asc';
      view.plans.sort = by;
    });
    return { view: v, said: by ? `The plans are sorted by ${by === 'updated' ? 'when they changed' : by}, ${v.plans.dir === 'asc' ? 'first to last' : 'last to first'}.` : 'The plans are in your own order again.' };
  };

  const search: PluginRun = async (args, ctx) => {
    let which = str(args.list) || 'plans';
    let q = str(args.q, 200);
    if (args.q === undefined && args.words !== undefined) { // "search build studio plans for login" / "archive for …" / "fixes for …"
      const m = str(args.words, 300).match(/^(?:the )?(plans|archive|fixes|fix library)\s+for\s+(.+)$/i);
      which = m ? (m[1]!.toLowerCase() === 'fix library' ? 'fixes' : m[1]!.toLowerCase()) : 'plans';
      q = m ? m[2]! : str(args.words, 200);
    }
    if (!['plans', 'archive', 'fixes'].includes(which)) throw new M.Refused('search the plans, the archive or the fixes', 'invalid');
    const live = liveOf(ctx);
    live.section = which === 'fixes' ? 'fixes' : which === 'archive' ? 'archive' : live.section === 'plans' || args.words !== undefined ? 'plans' : live.section;
    if (q) live.q[which] = q; else delete live.q[which];
    if (which === 'archive') live.archiveLimit = ARCHIVE_PAGE;
    return { list: which, q, said: q ? `Searching the ${which} for "${q}".` : `Showing all the ${which}.` };
  };

  const stepShow: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    let plan = str(args.id ?? args.plan);
    let step = str(args.step);
    if (!plan) { // "show step 3 of the port"
      const m = str(args.words).match(/^(?:step\s+)?(.+?)\s+(?:of|in)\s+(.+)$/i);
      if (!m) throw new M.Refused('say which step and its plan: "show step 3 of the port"', 'invalid');
      step = m[1]!; plan = m[2]!;
    }
    const it = M.find(doc, plan);
    // a step is looked for among the steps that run first (the build steps the splitter made), then in the plan's own
    let list: M.Step[] = M.runSteps(it);
    let found: [number, M.Step];
    try { found = M.findStep(it, step, list); } catch (e) { if (!M.designed(it)) throw e; list = it.steps as M.Step[]; found = M.findStep(it, step, list); }
    const [i, st] = found;
    const ofPlan = M.designed(it) && list === it.steps;
    const was = live.item === it.id && live.steps.has(st.id);
    if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds'; }
    if (was && args.on !== true && args.words === undefined) live.steps.delete(st.id); else live.steps.add(st.id);
    return { plan: it.id, step: st.id, open: live.steps.has(st.id), said: ofPlan
      ? `Step ${i + 1} of the plan ${it.title}: ${st.title}. ${((M.designView(it)!.covers as Rec[])[i]!.by as number[]).length ? `Build step ${((M.designView(it)!.covers as Rec[])[i]!.by as number[]).join(', ')} of the splitter's do its work` : 'No build step does its work'}.${st.text ? ` ${cut(String(st.text), 300)}` : ''}`
      : `${M.designed(it) ? 'Build step' : 'Step'} ${i + 1} of ${it.title}: ${st.title}. It is ${(STEP_LABEL[st.status || 'todo'] ?? st.status).toLowerCase()}.${M.waitLines(list).get(st.id) ? ` ${M.waitLines(list).get(st.id)}.` : ''}${st.text ? ` ${cut(String(st.text), 300)}` : ''}` };
  };

  const stepsExpand: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const it = M.find(doc, str(args.id ?? args.plan ?? args.words));
    if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds'; }
    if (args.all === false) live.steps.clear(); else for (const st of [...(M.designed(it) ? (it.buildSteps as Rec[]) : []), ...(it.steps as Rec[])]) live.steps.add(st.id);
    return { plan: it.id, open: live.steps.size, said: args.all === false ? `The steps of ${it.title} are closed.` : `Every step of ${it.title} is open.` };
  };
  const stepsCollapse: PluginRun = (args, ctx) => stepsExpand({ ...args, all: false }, ctx);

  const appShow: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const id = str(args.id) || (args.words !== undefined ? M.appSlug(args.words) : '') || NONE;
    if (live.apps.has(id) && args.words === undefined) live.apps.delete(id); else live.apps.add(id);
    live.section = 'by-app';
    return { app: id, open: live.apps.has(id), said: live.apps.has(id) ? `Its plans are shown.` : 'Closed.' };
  };

  const appOpen: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const a = A.findApp(doc, str(args.id ?? args.app ?? args.words));
    live.app = live.app === a.id && args.words === undefined ? null : a.id;
    live.section = 'apps';
    return { app: A.appView(doc, a), open: live.app === a.id, said: `${a.name}${a.description ? `: ${a.description}` : ''}.` };
  };

  const slots: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const all = M.stepSlots(doc);
    const said = str(args.words).match(/\d+/)?.[0];
    const n = Math.trunc(Number(args.slot ?? said)) || 0;
    const slot = n >= 1 && n <= all.total ? n : 0;
    live.dialog = { kind: 'slots', slot, at: Date.now(), open: slot ? [slot] : [] };
    const busy = (all.slots as Rec[]).filter((x) => !x.empty);
    const one = slot ? (all.slots as Rec[])[slot - 1] : null;
    return {
      slots: { total: all.total, used: all.used, free: all.free }, slot,
      said: one ? (one.empty ? `Slot ${slot} is free.` : `Slot ${slot}: step ${one.n} of ${one.title}, ${one.stepTitle}, running for ${span(Date.now() - ms(one.since))}.`)
        : `${all.used} of ${all.total} step slots in use${busy.length ? `: ${busy.map((x) => `${x.stepTitle} of ${x.title}`).join('; ')}` : ''}.`,
    };
  };

  const slotShow: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const n = Math.trunc(Number(args.slot ?? str(args.words).match(/\d+/)?.[0])) || 0;
    if (live.dialog?.kind !== 'slots') live.dialog = { kind: 'slots', slot: 0, at: 0, open: [] };
    const open: number[] = live.dialog.open;
    live.dialog.open = open.includes(n) ? open.filter((x) => x !== n) : [...open, n];
    return { slot: n, open: live.dialog.open.includes(n), said: live.dialog.open.includes(n) ? `Slot ${n} is open.` : `Slot ${n} is closed.` };
  };

  const dialog: PluginRun = async (args, ctx) => {
    const kind = str(args.dialog ?? args.words).toLowerCase();
    if (!['step-new', 'step-move', 'pause', 'queue-full', 'columns'].includes(kind)) throw new M.Refused('that is not one of Build Studio\'s dialogs: say pause or columns', 'invalid');
    const doc = await deps.read(ctx);
    const id = kind === 'pause' || kind === 'columns' ? '' : M.find(doc, str(args.id)).id;
    liveOf(ctx).dialog = { kind, id, step: str(args.step), where: str(args.where), emergency: args.emergency === true };
    return { dialog: kind, said: kind === 'pause' ? 'Say why, then pause the pipeline.' : kind === 'columns' ? 'Tick the columns to show.' : kind === 'step-new' ? 'Type the new step.' : kind === 'step-move' ? 'Pick the plan it goes to.' : 'The queue is full.' };
  };

  const dialogClose: PluginRun = async (_args, ctx) => {
    liveOf(ctx).dialog = null;
    return { said: 'Closed.' };
  };

  /** Show or hide a column of the plans or the builds (`shown: false` hides; `all` shows every column again). */
  const columnSet = (shownByDefault: boolean): PluginRun => async (args, ctx) => {
    let which = str(args.list);
    let col = str(args.col);
    if (!col && args.words !== undefined) { // "hide the column model" / "show the column pr of the builds"
      const m = M.fold(args.words).match(/^(.+?)(?: (?:of|in) (?:the )?(plans|builds))?$/);
      const said = m?.[1] ?? '';
      which = m?.[2] ?? '';
      const lists = (which ? [which] : liveOf(ctx).section === 'builds' ? ['builds', 'plans'] : ['plans', 'builds']) as Array<'plans' | 'builds'>;
      for (const l of lists) { const hit = COLUMNS[l].find(([id, text]) => id === said || text.toLowerCase() === said); if (hit) { which = l; col = hit[0]; break; } }
    }
    const shown = args.shown === undefined ? shownByDefault : args.shown === true;
    const v = await saveView(ctx, (view) => {
      if (args.all === true) { view.plans.hidden = []; view.builds.hidden = []; return; }
      if ((which !== 'plans' && which !== 'builds') || !COLUMNS[which].some(([id]) => id === col)) throw new M.Refused(`say which column: ${COLUMNS.plans.map(([, t]) => t).join(', ')} of the plans; ${COLUMNS.builds.map(([, t]) => t).join(', ')} of the builds`, 'invalid');
      const have = view[which].hidden;
      view[which].hidden = shown ? have.filter((x) => x !== col) : [...new Set([...have, col])];
    });
    const name = which === 'plans' || which === 'builds' ? COLUMNS[which].find(([id]) => id === col)?.[1] : '';
    return { view: v, said: args.all === true ? 'Every column is shown again.' : `${name} of the ${which} is ${shown ? 'shown' : 'hidden'}.` };
  };

  const archiveMore: PluginRun = async (_args, ctx) => {
    const live = liveOf(ctx);
    live.archiveLimit = Math.min(2000, live.archiveLimit + ARCHIVE_PAGE);
    live.section = 'archive';
    return { limit: live.archiveLimit, said: `Showing up to ${live.archiveLimit} archived rows.` };
  };

  /**
   * What a command of the plugin does to the screen once it ran: a person's command (no `by`: a tap, voice) shows
   * what it is about; a dialog whose press went through closes. A command that names who asked (`by`: a pipeline, an
   * agent over REST) never moves his screen.
   */
  function after(ctx: PluginContext, id: string, args: Args, result: Rec): void {
    const live = liveOf(ctx);
    const person = !str(args.by);
    const closeIf = (...kinds: string[]) => { if (live.dialog && kinds.includes(live.dialog.kind)) live.dialog = null; };
    switch (id) {
      case 'plans': if (person) live.section = 'plans'; break;
      case 'by-app': if (person) live.section = 'by-app'; break;
      case 'apps': if (person) live.section = 'apps'; break;
      case 'orchestrator': if (person) live.section = M.laneName(args.lane) === 'test' ? 'test-lane' : 'builds'; break;
      case 'queue.show': if (person) live.section = M.laneName(args.lane) === 'test' ? 'test-lane' : 'queue'; break;
      case 'test-log': if (person) live.section = 'test-runs'; break;
      case 'archive': if (person) { live.section = 'archive'; if (args.q !== undefined || args.words !== undefined) { const q = str(args.q ?? args.words, 200); if (q) live.q.archive = q; else delete live.q.archive; } } break;
      case 'driver': if (person) live.section = 'driver'; break;
      case 'brake': if (person) live.section = 'pipeline'; break;
      case 'fix-library': if (person) live.section = 'fixes'; break;
      case 'plan': {
        if (!person) break;
        const it: Rec = result.plan ?? {};
        const where = isSection(args.in) ? args.in : M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds';
        if (args.toggle === true && live.item === it.id) { live.item = null; live.steps.clear(); break; }
        if (live.item !== it.id) live.steps.clear();
        live.item = it.id;
        live.section = where === 'queue' ? 'builds' : where;
        if (args.step) live.steps.add(str(args.step));
        live.dialog = null;
        break;
      }
      case 'plan.add': if (person && result.plan?.id) { live.item = result.plan.id; live.steps.clear(); live.section = 'plans'; live.draft = null; } break;
      case 'archive.restore': if (person && result.plan?.id) { live.archived = null; live.item = result.plan.id; live.steps.clear(); live.section = M.EDITABLE.has(result.plan.status) ? 'plans' : 'builds'; } break;
      case 'plan.duplicate': if (person && result.plan?.id) { live.item = result.plan.id; live.steps.clear(); } break;
      case 'models': if (person && result.models?.id) live.dialog = { kind: 'models', id: result.models.id }; break;
      case 'archive.show': if (person && result.row?.id) { live.section = 'archive'; live.archived = args.toggle === true && live.archived === result.row.id ? null : String(result.row.id); } break;
      case 'archive.delete': if (result.deleted && live.archived === result.deleted) live.archived = null; break;
      case 'test-log.run': if (person && result.run?.id) { live.section = 'test-runs'; live.run = args.toggle === true && live.run === result.run.id ? null : String(result.run.id); } break;
      case 'fix.show': if (person && result.fix?.id && args.copy !== true) { live.section = 'fixes'; live.fix = args.toggle === true && live.fix === result.fix.id ? null : String(result.fix.id); } break;
      case 'fix.add': if (person && result.fix?.id) { live.fix = String(result.fix.id); live.section = 'fixes'; } break;
      case 'fix.remove': if (live.fix === result.removed?.id) live.fix = null; break;
      case 'app.add': if (person && result.app?.id) live.app = String(result.app.id); break;
      case 'step.add': closeIf('step-new'); if (person && result.step?.id) live.steps.add(String(result.step.id)); break;
      case 'step.move': closeIf('step-move'); break;
      case 'pause': closeIf('pause'); break;
      case 'queue': case 'emergency': if (result.plan) closeIf('queue-full'); break;
      default:
    }
  }

  return {
    commands: { screen, go, filter, 'filter.clear': filterClear, sort, search, 'step.show': stepShow, 'steps.expand': stepsExpand, 'steps.collapse': stepsCollapse, 'app.show': appShow, 'app.open': appOpen, slots, 'slot.show': slotShow, dialog, 'dialog.close': dialogClose, 'archive.more': archiveMore, 'column.show': columnSet(true), 'column.hide': columnSet(false) } as Record<string, PluginRun>,
    after,
    /** The queue was full when a tap asked to queue: the little pop-up comes up instead of a refusal. */
    queueFull: (ctx: PluginContext, id: string, emergency: boolean) => { liveOf(ctx).dialog = { kind: 'queue-full', id, emergency }; },
    live: liveOf,
  };
}

export type Screen = ReturnType<typeof createScreen>;
/** The knobs a settings page lists, by name (so the screen's words and the settings' are the same). */
export const KNOB_LABELS = Object.freeze(Object.fromEntries(KNOBS.map((k) => [k.key, k.label])));
