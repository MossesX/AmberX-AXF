/**
 * Build Studio's screen: the step slots as badges, the builds of a lane (the Orchestrator and the test lane), and the queue.
 *
 * Sub builds and the splitter's pieces (build p-7955f404): every build row is drawn from `R.buildRows` (a sub build
 * set in under the build it came from, joined by a line, with the Sub build chip; the build's row with the fold arrow
 * and its fold line, its status words and its pieces line), and an open build's plan steps have their pieces set in
 * under them (read only). A sub build that waits for Brett's word says so and is never drawn as queued.
 */
import { CONTRACT } from '../contract';
import * as D from '../driver';
import * as M from '../model';
import { defaultOrder, queuedAt, shortStamp } from '../orchorder';
import * as P from '../pipeline';
import * as R from '../rows';
import * as SB from '../subbuilds';
import { itemRow } from './plan-detail';
import { itemMenu } from './plan-menu';
import { PLUGIN, BUILD_FILTERS, FILTER_LABEL, str, s, cut, ms, span, act, statusChip, typeLabel, appName, mut, safe, inFilter, buildRow, stepRow, piecesLineNote } from './shared';
import type { Rec, Draw, Section } from './shared';
import { stepsGrid, tablePieces } from './steps';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** What a step slot is doing, in words: the badge, its ticker and the dialog's row. */
export function slotViews(d: Draw): Rec[] {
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
export const slotBadges = (d: Draw): Rec => ({
  kind: 'badges', id: 'slots', label: 'Step slots',
  items: slotViews(d).map((v) => ({
    id: `slot-${v.slot}`, label: `${v.slot}`, text: v.text, ...(v.free ? {} : { ticker: v.ticker, anim: v.anim }),
    action: act(`slot-${v.slot}`, 'Open the step slots', 'slots', { slot: v.slot }, { hint: v.free ? `Slot ${v.slot} is free` : `Slot ${v.slot}: ${v.ticker}` }),
  })),
});

/* ------------------------------------------------------------------ sub builds and pieces on the Orchestrator and the queue */

/** A sub build that waits for Brett's word (none given yet, or given before its build landed). */
export const waitsForHim = (it: M.Item): boolean => SB.isSub(it as SB.SubItem) && SB.subState(it as SB.SubItem) === 'waiting';
/** The chip of a sub build that waits: it waits for him, or for its build to land once he gave his word; never "Queued". */
export const waitChip = (it: M.Item): Rec => (it.subQueue ? { label: 'Queued once its build lands', tone: 'accent' } : { label: 'Waiting for you', tone: 'warning' });

function withWaitChip(row: Rec, it: M.Item): Rec {
  if (!waitsForHim(it)) return row;
  return { ...row, cells: (row.cells as Rec[]).map((c) => (c.chip ? { ...c, chip: waitChip(it) } : c)), waitsForHim: true };
}

/**
 * Whether an open build's plan steps get the splitter's pieces set in under them on the Orchestrator. Off until the
 * plugin registers the fold press (`pieces.fold`, and `subs.fold` for the sub builds' arrow) and the designed-build
 * checks of screen/steps.test.ts expect the piece rows under the plan's own steps; both are outside this file. The
 * pieces line on every build's row, and the moved steps, are drawn whatever this says.
 */
export const PIECES_IN_OPEN_BUILD = true;

export interface OrchestratorOptions {
  /** set the pieces in under an open build's plan steps (default `PIECES_IN_OPEN_BUILD`) */
  pieces?: boolean;
}

/**
 * An open build's page blocks with what sub builds and pieces add: a step that moved to a sub build greyed, saying so
 * and why, a tap opening the sub build; with `pieces`, the pieces line on top and each plan step's pieces set in under
 * it (steps.ts, read only). A build with none of these is left as it was.
 */
export function withPieces(d: Draw, it: M.Item, detail: Rec[], pieces = PIECES_IN_OPEN_BUILD): Rec[] {
  // the build's page (plan-detail.ts) already sets the pieces and the moved steps in: never twice; on the
  // Orchestrator its pieces line is lifted to the top of the open build
  if (hasPiecesIn(detail, it.id)) return liftLine(detail, `pieces-line-${safe(it.id)}`);
  const bp = pieces ? tablePieces(d, it) : null;
  const moved = SB.movedSteps(it as SB.SubItem).length > 0;
  const swapIn = !!bp && (bp.pieces.length > 0 || bp.splitting);
  if (!swapIn && !moved) return detail;
  const table = moved ? R.stepRows(it, { doc: d.doc }) : null;
  const mark = (g: Rec): Rec => (!table ? g : { ...g, rows: (g.rows as Rec[]).map((row) => {
    const st = table.rows.find((x) => x.id === row.id && x.moved);
    return st ? stepRow(d, row, { ...st, pieces: null }, it.id) : row;
  }) });
  const swap = (bs: Rec[]): Rec[] => bs.map((b) => (b.kind === 'section' && Array.isArray(b.blocks) ? { ...b, blocks: swap(b.blocks) } : b.kind === 'grid' && b.id === 'steps' ? mark(swapIn ? stepsGrid(d, it, 'plan', bp) : b) : b));
  const line = R.piecesLineOf(it, d.doc);
  return [...(swapIn && (line.totals.pieces || line.splitting) ? [piecesLineNote(line, it.id)] : []), ...swap(detail)];
}

/** The page with its pieces line (`lineId`) taken from where it stands and put first. */
function liftLine(blocks: Rec[], lineId: string): Rec[] {
  let line: Rec | null = null;
  const take = (bs: Rec[]): Rec[] => bs.flatMap((b) => {
    if (b.kind === 'note' && b.id === lineId) { line ??= b; return []; }
    return Array.isArray(b.blocks) ? [{ ...b, blocks: take(b.blocks as Rec[]) }] : [b];
  });
  const rest = take(blocks);
  return line ? [line, ...rest] : blocks;
}

/** Whether a page's blocks already carry the pieces line or a piece row of this build (at any depth). */
function hasPiecesIn(blocks: Rec[], id: string): boolean {
  return blocks.some((b) => (b.kind === 'note' && b.id === `pieces-line-${safe(id)}`)
    || (b.kind === 'grid' && b.id === 'steps' && (b.rows as Rec[] | undefined)?.some((r) => r.kind === 'piece' || r.kind === 'piece-group'))
    || (Array.isArray(b.blocks) && hasPiecesIn(b.blocks as Rec[], id)));
}

/** One build's row in the Orchestrator or the queue: the plan-detail row with what sub builds and pieces add to it. */
function drawBuild(d: Draw, r: R.BuildRowData, where: Section, row?: Rec, o: OrchestratorOptions = {}): Rec {
  const out = withWaitChip(buildRow(d, row ?? itemRow(d, r.item, where), r, where), r.item);
  // a sub build drawn away from its build names that build by its title, not its id
  const head = (out.cells as Rec[])[0];
  const parent = r.parentId ? d.doc.items.find((x) => x.id === r.parentId) : null;
  if (head && parent && typeof head.sub === 'string') head.sub = head.sub.replace(`sub build of ${r.parentId}`, `sub build of "${cut(str(parent.title), 60)}"`);
  return out.open && Array.isArray(out.detail) ? { ...out, detail: withPieces(d, r.item, out.detail, o.pieces ?? PIECES_IN_OPEN_BUILD) } : out;
}

/**
 * The builds of a list as rows, each with its sub builds right under it. `order` is the list's order (a sort keeps
 * each pair together), `match` its filter (a hit on one of a pair shows the other; none = every build). A build folded
 * by him keeps its sub builds away, unless he is looking at it only because a sub build of it is a hit.
 * `fold` false (the queue): every build of the list shows, whatever is folded.
 */
export function pairedRows(d: Draw, items: readonly M.Item[], order: readonly M.Item[], match?: (it: M.Item) => boolean, fold = true): R.BuildRowData[] {
  const idx = new Map(order.map((it, i) => [it.id, i]));
  const at = (it: M.Item) => idx.get(it.id) ?? Number.MAX_SAFE_INTEGER;
  const rows = R.buildRows(items, { doc: d.doc, compare: (a, b) => at(a) - at(b), ...(match ? { match } : {}) });
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (!fold) return rows;
  return rows.filter((r) => { const p = r.joined && r.parentId ? byId.get(r.parentId) : null; return !(p && p.hit && !p.subsOpen); });
}

export function buildsSection(d: Draw, lane: 'live' | 'test', o: OrchestratorOptions = {}): Rec[] {
  const { doc, view } = d;
  const q = M.queue(doc, lane);
  const brake = M.control(doc, lane);
  const pipe = P.status(doc.pipeline);
  const picked = lane === 'live' ? view.builds.status : [];
  // a sub build is listed while it waits for his word too (it is planned until then), under the build it came from
  const all = M.inLane(doc, lane).filter((it) => it.status !== 'planned' || SB.isSub(it as SB.SubItem));
  const order = defaultOrder(all.map((it) => ({ ...it, id: it.id, status: it.status, queueRank: it.queueRank })), q.map((it) => it.id)) as unknown as M.Item[];
  // the one open on the screen stays whatever the filter; a sub build waiting for him always shows (it needs his word)
  const match = picked.length ? (it: M.Item) => inFilter(it, picked) || waitsForHim(it) || it.id === d.live.item : undefined;
  const paired = pairedRows(d, all, order, match);
  const open = d.live.item && !paired.some((r) => r.id === d.live.item) ? all.find((it) => it.id === d.live.item) : null;
  const openRows = open ? R.buildRows([open], { doc: d.doc }).map((r) => ({ ...r, subs: [], foldLine: '', joined: false })) : [];
  const where: Section = lane === 'live' ? 'builds' : 'test-lane';
  const rows = [...openRows, ...paired];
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
    { kind: 'grid', id: lane === 'live' ? 'builds' : 'test-builds', label: lane === 'live' ? 'Builds' : 'Test builds', columns: cols, rows: rows.map((r) => drawBuild(d, r, where, undefined, o)),
      count: `${rows.length} of ${all.length} build${s(all.length)}`,
      empty: all.length
        ? { kind: 'state', state: 'empty', title: 'Nothing matches', text: 'No build is in the statuses picked above. Pick another status to see the rest.', actions: [act('clear', 'Show what is going on', 'filter.clear', { list: 'builds' }, { tone: 'primary' })] }
        : { kind: 'state', state: 'empty', title: lane === 'live' ? 'No builds yet' : 'No test builds yet', text: lane === 'live' ? 'A plan becomes a build when it is sent to pending or to the queue. Send one from Plans.' : 'Send a plan to the test lane from its menu in Plans: a real build through the real pipeline that never lands on main.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
    },
  ];
}

export function queueSection(d: Draw): Rec[] {
  const { doc } = d;
  const q = M.queue(doc);
  const limit = M.queueLimit(doc);
  const held: Rec[] = M.control(doc).held ?? [];
  // the sub builds that wait for his word: never in the queue, listed under it so he sees what waits for him
  const waiting = doc.items.filter((it) => M.laneOf(it) === 'live' && waitsForHim(it));
  const paired = pairedRows(d, q, q, () => true, false);
  return [
    { kind: 'head', title: 'Queue', text: `${limit.count} of ${limit.limit} queued. Builds start from the top; an emergency send goes to the front. The limit is in Build Studio settings.`,
      actions: [{ id: 'settings', label: 'Queue limit', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'The queue limit is one of Build Studio\'s settings' }] },
    { kind: 'grid', id: 'queue', label: 'Queue',
      columns: d.narrow ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'place', label: 'Place', size: 'narrow', align: 'end' }, { id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'queued', label: 'Queued', size: 'narrow' }, { id: 'waiting', label: 'Waiting', size: 'narrow' }],
      rows: paired.map((r) => {
        const it = r.item;
        const i = q.findIndex((x) => x.id === it.id);
        const why = held.find((h) => h.id === it.id);
        const sub = [typeLabel(it.type), appName(doc, it.app), why?.why ? `waits: ${str(why.why, 160)}` : ''].filter(Boolean).join(' · ');
        const row = {
          id: it.id, cells: d.narrow ? [{ text: `${i + 1}. ${it.title}`, sub }, { chip: statusChip(it, d.at) }] : [{ text: String(i + 1) }, { text: it.title, sub }, { chip: statusChip(it, d.at) }, { text: shortStamp(queuedAt(it as Rec)) }, { text: span(d.at - ms(it.sentAt || it.statusAt)) }],
          action: act('open', 'Open the build', 'plan', { id: it.id, in: 'builds' }), menu: itemMenu(d, it, 'queue').filter((m) => m.id !== 'open'),
        };
        // the queue's place is its first cell on a computer: the build's own words go in the second
        if (d.narrow) return drawBuild(d, r, 'queue', row);
        const drawn = drawBuild(d, r, 'queue', { ...row, cells: row.cells.slice(1) });
        return { ...drawn, cells: [row.cells[0], ...(drawn.cells as Rec[])] };
      }),
      empty: { kind: 'state', state: 'empty', title: 'Nothing is queued', text: waiting.length ? `Nothing is queued. ${waiting.length} sub build${s(waiting.length)} wait${waiting.length === 1 ? 's' : ''} for your word below.` : 'Queue a plan from Plans and it waits here until the pipeline takes it.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
    },
    ...(waiting.length ? [{ kind: 'grid', id: 'queue-waiting', label: 'Sub builds waiting for your word',
      columns: [{ id: 'build', label: 'Sub build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }],
      count: `${waiting.length} sub build${s(waiting.length)} not queued`,
      rows: waiting.map((it) => {
        const r = R.buildRows([it], { doc: d.doc })[0]!;
        const sub = it.subQueue ? 'starts once that build has landed' : 'not queued until you say so';
        const row = { id: it.id, cells: [{ text: it.title, sub }, { chip: statusChip(it, d.at) }], action: act('open', 'Open the sub build', 'plan', { id: it.id, in: 'builds' }),
          menu: it.subQueue ? [] : [mut(d, act('sub-queue', 'Queue the sub build', 'sub-build.queue', { id: it.id }, { hint: 'Give your word: it starts once its build has landed' }))] };
        return drawBuild(d, { ...r, joined: false }, 'queue', row);
      }) }] : []),
  ];
}
