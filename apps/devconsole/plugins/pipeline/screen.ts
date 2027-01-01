/**
 * The Pipeline's page, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * One page, top to bottom in the order that matters:
 *
 *   head     how the pipeline is, in a sentence, with its switch (asked first), Settings and Help
 *   note     the one thing that stands in the way, when something does: Build Studio missing, the driver still off
 *            here, the old pipeline still on, the VPS not making passes, the pipeline paused
 *   facts    the switch, who drives, the last pass, the rules a build reads, the step slots
 *   section  the switch from the old pipeline and back (`switchover.ts`): who is in charge, the one press, its steps
 *   section  the proof (`proof.ts`): whether the port is proven, the proof build's checks, the button to run one
 *   grid     what needs a look: builds that are stuck, fixing themselves, waiting for an account, or waiting for
 *            Brett in the sandbox. Each row says what the pipeline is doing about it; a stuck one can be given up on
 *   grid     the builds in the pipeline (when handed in): sub builds set in under their build, the pieces line, and
 *            under each build its plan steps with the splitter's pieces set in under them (Build Studio's row data)
 *   grid     what the last pass did, line by line (the live line, then the test lane)
 *   grid     what it has to tell (alerts), with Clear
 *
 * Every press is one of the shell's registered commands; a word always goes with a status, never a colour alone. A
 * narrow window (a phone) gets the same page with fewer columns.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';
import { ARM_MS, BS, PLUGIN, STATE_LABELS, ago, type Rec, type Status } from './shared';
import { OPEN_STATES, sectionOf, type Held, type Sides } from './switchover';
import { OPEN_STATES as PROOF_OPEN, sectionOf as proofSection, type Held as ProofHeld } from './proof';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${PLUGIN}`;
export const PAGE_ASSET = 'page:pipeline.screen';
const REFRESH_ON = 15;
const REFRESH_OFF = 60;

const TONES: Record<string, string> = { off: 'muted', starting: 'accent', silent: 'danger', blocked: 'danger', waiting: 'warning', stuck: 'danger', paused: 'warning', working: 'accent', ready: 'success' };
const ANIMS: Record<string, string> = { starting: 'waiting', working: 'building', stuck: 'failed', silent: 'failed', blocked: 'failed', waiting: 'waiting' };
const cut = (v: unknown, n: number): string => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const act = (id: string, label: string, command: string, args: Rec = {}, more: Rec = {}): Rec => ({ id, label, command: `${PLUGIN}.${command}`, ...(Object.keys(args).length ? { args } : {}), ...more });

/** The rows of "what needs a look", from the last pass of each lane: one per build and reason. */
export function looks(st: Status): Rec[] {
  const out: Rec[] = [];
  for (const lane of ['live', 'test']) {
    const p = st.passes[lane];
    if (!p || !st.on) continue;
    const tag = lane === 'test' ? ' (test lane)' : '';
    for (const x of (p.stuck ?? []) as Rec[]) out.push({ kind: 'stuck', word: 'Stuck', tone: 'danger', anim: 'failed', id: x.id, title: `${x.title || x.id || 'The queue'}${tag}`, why: x.why, doing: x.doing, giveUp: !!x.id });
    for (const x of (p.signin ?? []) as Rec[]) {
      const usage = x.kind === 'usage';
      out.push({ kind: 'account', word: x.state === 'wait' ? (usage ? 'Limit reached' : 'Needs a sign-in') : 'On another account', tone: x.state === 'wait' ? 'warning' : 'muted', anim: x.state === 'wait' ? 'waiting' : 'running', id: x.id, title: `${x.title || x.id}${tag}`, why: `${x.account}: ${x.why}`, doing: x.doing, giveUp: false });
    }
    for (const x of (p.fixing ?? []) as Rec[]) out.push({ kind: 'fixing', word: 'Fixing itself', tone: 'accent', anim: 'fixing', id: x.id, title: `${x.title || x.id}${tag}`, why: x.why, doing: x.doing, giveUp: !!x.id });
    for (const x of (p.parked ?? []) as Rec[]) {
      const [word, tone, anim, doing] = x.gate === 'approved' ? ['Approved, merging', 'success', 'merging', 'nothing: the sandbox gate merges the commit you approved once its checks are green']
        : x.gate === 'queued' ? ['In line', 'muted', 'waiting', 'nothing: the sandbox shows one build at a time, and this one waits its turn']
        : x.gate === 'unread' ? ['Gate not read', 'warning', 'waiting', 'nothing merges while the sandbox gate cannot be read; it is read again every pass']
        : x.gate === 'off' ? ['Gate not on', 'warning', 'waiting', 'nothing merges without your approval; the sandbox gate has to be switched on on the host first']
          : ['Needs your answer', 'warning', 'waiting', 'nothing until you answer in the sandbox: it is parked, with no time cap'];
      out.push({ kind: 'parked', word, tone, anim, id: x.id, title: `${x.title || x.id}${tag}`, why: x.why, doing, giveUp: false });
    }
  }
  return out;
}

function notes(st: Status): Rec[] {
  const out: Rec[] = [];
  const live = st.passes.live;
  if (!st.studio.there) {
    out.push({ kind: 'note', id: 'no-studio', tone: 'warning', title: 'Build Studio is not installed here', text: 'The pipeline builds what Build Studio queues. Without it there is nothing to take. Install the Dev Console app, then switch the pipeline on.' });
  } else if (!st.studio.driverOn) {
    out.push({ kind: 'note', id: 'driver-off', tone: 'warning', title: 'The old pipeline runs the builds',
      text: 'Build Studio\'s driver is off in this console, so the old Build Studio and its pipeline still move every build. Two pipelines never run at once. To move the builds here, press Switch to this pipeline under The switch: it does every step in order, and puts the old pipeline back in charge if a part fails.',
      actions: [{ id: 'driver', label: 'Who drives the builds', command: `${BS}.driver`, say: true, hint: 'Says who drives now and what stands in the way of the switch' }] });
  }
  if (st.state === 'blocked' && live) out.push({ kind: 'note', id: 'blocked', tone: 'danger', title: 'Held back: the old pipeline is still on', text: cut(live.note, 600) });
  if (st.state === 'silent') out.push({ kind: 'note', id: 'silent', tone: 'danger', title: 'The VPS is not making passes', text: 'The pipeline is on, but nothing has come from the VPS for over ten minutes, so no build moves. Its cron line (/etc/cron.d/devconsole-pipeline) may be gone or the host may be down: run deploy/install-devconsole.sh on the VPS.' });
  if (st.on && st.studio.paused) out.push({ kind: 'note', id: 'paused', tone: 'warning', title: 'Build Studio has the pipeline paused', text: 'Nothing new starts while it is paused. Builds that already started carry on. Resume it in Build Studio.', actions: [{ id: 'resume', label: 'Resume', command: `${BS}.resume`, say: true }] });
  if (st.on && live?.throttle?.on) out.push({ kind: 'note', id: 'throttle', tone: 'muted', title: 'Runs are slowed', text: cut(live.throttle.note, 400) });
  if (st.on && live?.rules?.source === 'unreachable') out.push({ kind: 'note', id: 'rules', tone: 'warning', title: 'The rules store does not answer', text: 'No run starts on a guess: each one waits at its start until the Rules plugin\'s store answers, then starts by itself.' });
  return out;
}

/* ------------------------------------------------------------------ builds: sub builds under their build, pieces under each plan step */

/*
 * The builds in the pipeline, drawn from Build Studio's own row data (build-studio-rows@1: `buildRows` and `stepRows`
 * in its rows.ts), asked for through the shell (`build-studio.pipeline.rows`): this plugin never reads Build Studio's
 * code, so the pairs, the fold lines, the status words and the pieces are worked out once, there, and read here.
 *
 *   build row    a sub build set in under the build it came from, joined to it by a line, with a Sub build chip; the
 *                build's own row with the arrow that folds its sub builds away and the fold line ("1 sub build,
 *                waiting for you"); the status words ("Landed, 2 steps moved to a sub build", never just Landed); the
 *                pieces line ("7 plan steps, 25 pieces: 8 done, 6 running, 11 to go", or that it is being split)
 *   steps        under each build, its plan steps, each with its count ("2 of 3 pieces done"), its fold arrow and its
 *                tick, and the splitter's pieces set in under it, read only: state, what it waits for, slot, model,
 *                minutes, how it ended; "Getting ready" on top; a step that moved stays, greyed, "Moved to the sub
 *                build" with why it failed, and a tap opens the sub build
 *
 * The folds are kept by Build Studio on axHub (its `subs.fold` and `pieces.fold`), so they stay as they were after a
 * reload; what is folded comes back folded in the rows it hands over.
 */

/** What the page reads of Build Studio's builds. Not there: it says why and draws nothing else of them. */
export interface BuildsView { there: boolean; message?: string; rows: Rec[]; steps: Record<string, Rec> }

export const ROWS_COMMAND = `${BS}.pipeline.rows`;
export const SUBS_FOLD_COMMAND = `${BS}.subs.fold`;
export const PIECES_FOLD_COMMAND = `${BS}.pieces.fold`;
export const OPEN_COMMAND = `${BS}.plan`;
const ROWS_SCHEMA = 'build-studio-rows@1';

/** Build Studio's rows for the builds in the pipeline, through the shell. Missing, it answers not there; nothing breaks. */
export async function buildsOf(ctx: PluginContext): Promise<BuildsView> {
  const r = await ctx.run(ROWS_COMMAND) as Rec;
  if (!r || !r.ok) return { there: false, message: String(r?.message || 'Build Studio does not hand its builds\' rows here'), rows: [], steps: {} };
  const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
  const steps: Record<string, Rec> = {};
  if (isRec(r.steps)) for (const [id, t] of Object.entries(r.steps)) if (isRec(t) && t.$axf === ROWS_SCHEMA && Array.isArray(t.rows)) steps[id] = t;
  return { there: true, rows: (Array.isArray(r.rows) ? r.rows : []).filter((x: unknown) => isRec(x) && typeof (x as Rec).id === 'string'), steps };
}

const BUILD_TONES: Record<string, [string, string]> = {
  planned: ['muted', ''], pending: ['warning', 'waiting'], queued: ['muted', 'waiting'], splitting: ['accent', 'splitting'], building: ['accent', 'building'], testing: ['accent', 'ci'],
  'fix-pr': ['warning', 'fixing'], landing: ['accent', 'merging'], built: ['success', ''], landed: ['success', 'landed'], live: ['success', ''], failed: ['danger', 'failed'],
};
const STEP_WORDS: Record<string, [string, string]> = { todo: ['To do', 'muted'], running: ['Running', 'accent'], done: ['Done', 'success'], failed: ['Failed', 'danger'], skipped: ['Skipped', 'muted'] };
export const SUB_BUILD_CHIP = Object.freeze({ label: 'Sub build', tone: 'accent' });
export const TICKED_CHIP = Object.freeze({ label: 'All pieces done', tone: 'success' });
export const MOVED_CHIP = Object.freeze({ label: 'Moved to the sub build', tone: 'muted' });
const arrow = (open: boolean) => (open ? '▾' : '▸');
const joinLine = (last: boolean) => (last ? '└─' : '├─');
const bits = (...xs: unknown[]) => xs.filter((x) => typeof x === 'string' && x).join(' · ');
const safeId = (v: unknown) => String(v ?? '').replace(/[^A-Za-z0-9._-]+/g, '-');
const modelWord = (m: unknown) => { const t = String(m ?? ''); return t ? t[0]!.toUpperCase() + t.slice(1) : 'Splitter picks'; };
const stepChipOf = (status: unknown): Rec => {
  const [label, tone] = STEP_WORDS[String(status)] ?? STEP_WORDS.todo!;
  return { label, tone, ...(status === 'running' ? { anim: 'running' } : status === 'failed' ? { anim: 'failed' } : {}) };
};

function piecesFold(buildId: string, st: Rec): Rec {
  const where = st.gettingReady ? '"Getting ready"' : `step ${st.n}`;
  const open = !!st.pieces?.open;
  return { id: 'pieces-fold', label: open ? `Fold the pieces of ${where}` : `Show the pieces of ${where}`, command: PIECES_FOLD_COMMAND, args: { id: buildId, step: st.id, open: !open }, hint: open ? 'Hide the pieces under it' : 'Show the pieces under it' };
}

/** What a plan step's row says of its pieces: the arrow and the count, ticked off when all are done. */
export function countWords(st: Rec): string {
  const c = st.pieces;
  if (!c) return '';
  if (!c.total) return `${arrow(!!c.open)} no pieces of its own, ${c.named} named here`;
  return `${arrow(!!c.open)} ${c.ticked ? '✓ ' : ''}${c.count}`;
}

/** A build's plan steps with the splitter's pieces set in under them, as the grid under its row. Read only. */
export function stepsGridOf(buildId: string, table: Rec, narrow: boolean): Rec {
  const fit = (head: Rec, model: Rec, chip: Rec): Rec[] => (narrow ? [head, { chip }] : [head, model, { chip }]);
  const rows: Rec[] = [];
  for (const st of (table.rows ?? []) as Rec[]) {
    const fold = st.pieces ? [piecesFold(buildId, st)] : [];
    const chips: Rec[] = [...(st.pieces?.ticked ? [TICKED_CHIP] : []), ...(st.moved ? [MOVED_CHIP] : [])];
    const head: Rec = {
      text: st.gettingReady ? String(st.title || 'Getting ready') : `${st.n}. ${cut(st.title, narrow ? 120 : 200)}`,
      sub: cut(bits(st.moved ? `${st.moved.label} · ${st.moved.why}` : '', countWords(st), st.gettingReady ? 'pieces the splitter made by itself' : '', st.ownSubSteps ? `${st.ownSubSteps} sub-step${st.ownSubSteps === 1 ? '' : 's'} of your own` : ''), 400),
      ...(chips.length ? { chips } : {}),
    };
    const row: Rec = { id: `step-${safeId(buildId)}-${safeId(st.id)}`, kind: st.kind, cells: fit(head, { text: '' }, st.moved ? { label: 'Moved', tone: 'muted' } : stepChipOf(st.status)), menu: [...fold], ...(st.pieces ? { pieces: { ...st.pieces } } : {}) };
    if (st.gettingReady) row.readOnly = true;
    if (st.moved) {
      row.greyed = true;
      row.movedTo = st.moved.opens;
      row.action = { id: 'open-sub', label: 'Open the sub build', command: OPEN_COMMAND, args: { id: st.moved.opens, in: 'builds' }, hint: `${st.moved.label}. ${st.moved.why}` };
      row.menu = [row.action, ...fold];
    }
    rows.push(row);
    for (const p of (st.pieceRows ?? []) as Rec[]) {
      const chip = stepChipOf(p.state);
      const title = `↳ Piece ${p.n}: ${cut(p.title, narrow ? 100 : 180)}`;
      if (p.named) {
        rows.push({ id: `${safeId(buildId)}-${safeId(p.id)}`, kind: 'piece', readOnly: true, named: true, piece: p.piece, under: p.under,
          cells: fit({ text: title, sub: `Also does this step; it stands under plan step ${p.standsUnderN} and is counted there` }, { text: '' }, chip), menu: [...fold] });
        continue;
      }
      const also = Array.isArray(p.alsoFor) && p.alsoFor.length ? `also does plan step${p.alsoFor.length === 1 ? '' : 's'} ${p.alsoFor.join(', ')}` : '';
      const sub = bits(p.waits, p.slot ? `slot ${p.slot}` : '', narrow ? modelWord(p.model) : '', p.minutes ? `${p.minutes} min` : '', also, p.ended ? `ended: ${p.ended}` : '');
      rows.push({ id: `${safeId(buildId)}-${safeId(p.id)}`, kind: 'piece', readOnly: true, piece: p.piece, under: p.under, ...(p.state === 'running' && !p.ended ? { anim: 'running' } : {}),
        cells: fit({ text: title, sub: cut(sub, 400) }, { text: modelWord(p.model), sub: p.slot ? `slot ${p.slot}` : 'piece' }, chip), menu: [...fold] });
    }
  }
  return {
    kind: 'grid', id: `steps-${safeId(buildId)}`, label: 'Plan steps and their pieces', count: String(table.line?.line ?? ''),
    columns: narrow ? [{ id: 'step', label: 'Step', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }]
      : [{ id: 'step', label: 'Plan step or piece', size: 'main' }, { id: 'model', label: 'Model', size: 'narrow' }, { id: 'state', label: 'State', size: 'narrow' }],
    rows,
    empty: { kind: 'state', state: 'empty', title: 'No plan steps', text: 'This build has no plan steps to show yet.' },
  };
}

/** One build's row: a sub build set in under its build, or a build with its fold arrow, status words and pieces line. */
export function buildRowOf(r: Rec, table: Rec | undefined, narrow: boolean): Rec {
  const it: Rec = r.item ?? {};
  const subs: string[] = Array.isArray(r.subs) ? r.subs : [];
  const line = String(r.pieces?.line ?? '');
  const head: Rec = {
    text: `${r.sub && r.joined ? `${joinLine(!!r.last)} ` : ''}${cut(it.title || r.id, narrow ? 120 : 200)}`,
    sub: cut(bits(r.sub && !r.joined ? `sub build of ${r.parentId}` : '', subs.length ? `${arrow(!!r.subsOpen)} ${r.foldLine}` : '', narrow ? line : ''), 400),
    ...(r.sub ? { chips: [SUB_BUILD_CHIP] } : {}),
  };
  const [tone, anim] = BUILD_TONES[String(it.status)] ?? ['muted', ''];
  const chip = { label: String(r.statusWords || r.statusLabel || it.status || ''), tone, ...(anim ? { anim } : {}) };
  const menu: Rec[] = [];
  if (r.sub && r.joined) menu.push({ id: 'parent-open', label: 'Open the build it came from', command: OPEN_COMMAND, args: { id: r.parentId, in: 'builds' }, hint: 'Open the build this sub build came from' });
  if (subs.length) menu.push({ id: 'subs-fold', label: r.subsOpen ? `Fold away ${r.foldLine}` : `Show ${r.foldLine}`, command: SUBS_FOLD_COMMAND, args: { id: r.id, open: !r.subsOpen }, hint: r.subsOpen ? 'Hide the sub builds under it' : 'Show the sub builds under it' });
  menu.push({ id: 'open', label: 'Open in Build Studio', command: OPEN_COMMAND, args: { id: r.id, in: 'builds' }, hint: 'Open this build\'s page in Build Studio' });
  const row: Rec = {
    id: `build-${safeId(r.id)}`, kind: r.kind, depth: r.depth ? 1 : 0, cells: narrow ? [head, { chip }] : [head, { text: line || 'Not split yet' }, { chip }], menu,
    ...(r.sub ? { sub: true, parentId: r.parentId, joined: !!r.joined } : {}),
    ...(subs.length ? { subs: { count: subs.length, open: !!r.subsOpen, line: r.foldLine } } : {}),
    ...(r.pieces?.running || r.pieces?.splitting ? { anim: r.pieces.splitting ? 'splitting' : 'running' } : {}),
  };
  if (table) {
    row.detail = [stepsGridOf(r.id, table, narrow)];
    // open while the build runs (its pieces are open then too); a row drawn only as a search partner stays folded
    row.open = !r.partner && !!r.pieces?.running;
  }
  if (r.partner) row.folded = true;
  return row;
}

/** The section of the builds in the pipeline, or null when the page was given none to draw. */
export function buildsSectionOf(view: BuildsView, narrow: boolean): Rec {
  if (!view.there) {
    return { kind: 'section', id: 'builds', title: 'Builds in the pipeline', blocks: [{ kind: 'state', id: 'builds-away', state: 'away', title: 'The builds cannot be shown here', text: `${cut(view.message, 300)}. The pipeline still moves them; open Build Studio to see them.` }] };
  }
  const tops = view.rows.filter((r) => !r.sub || !r.joined).length;
  const grid: Rec = {
    kind: 'grid', id: 'builds', label: 'Builds in the pipeline',
    columns: narrow ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }]
      : [{ id: 'build', label: 'Build and its sub builds', size: 'main' }, { id: 'pieces', label: 'Pieces', size: 'wide' }, { id: 'state', label: 'State', size: 'narrow' }],
    rows: view.rows.map((r) => buildRowOf(r, view.steps[String(r.id)], narrow)),
    empty: { kind: 'state', state: 'empty', title: 'No builds in the pipeline', text: 'A build shows here, with its sub builds and pieces, once Build Studio queues it.' },
  };
  return { kind: 'section', id: 'builds', title: 'Builds in the pipeline', ...(tops ? { badge: tops } : {}), blocks: [grid] };
}

export function screenOf(args: Record<string, unknown>, ctx: PluginContext, st: Status, over?: { held: Held; sides: Sides; proof?: ProofHeld; builds?: BuildsView }): Rec {
  const engine = ctx.engines.get('page');
  const narrow = engine.pageNarrow(Number(args.width));
  const at = Date.now();
  const live = st.passes.live;
  const test = st.passes.test;
  const chip = { label: st.label, tone: TONES[st.state] ?? '', ...(ANIMS[st.state] ? { anim: ANIMS[st.state] } : {}) };
  const sw = st.on
    ? act('off', 'Switch off', 'off', {}, { confirm: `Switch the pipeline off? Nothing more is taken, started or landed. Press again within ${ARM_MS / 1000} seconds.`, say: true, hint: 'Stops the pipeline taking and moving builds' })
    : act('on', 'Switch on', 'on', {}, { tone: 'primary', confirm: `Switch the pipeline on? It takes the queue from Build Studio within two minutes. Press again within ${ARM_MS / 1000} seconds.`, say: true,
      ...(!st.studio.there ? { disabled: 'Build Studio is not installed here' } : !st.studio.driverOn ? { disabled: 'The old pipeline still runs the builds: use Switch to this pipeline, under The switch' } : {}) });

  const facts: Rec[] = [
    { label: 'Pipeline', value: st.on ? `On${st.sw.at ? ` since ${ago(at - Date.parse(st.sw.at))}` : ''}${st.sw.by ? `, by ${st.sw.by}` : ''}` : `Off${st.sw.at ? ` since ${ago(at - Date.parse(st.sw.at))}` : ' (it starts off)'}`, chip },
    { label: 'Who drives the builds', value: !st.studio.there ? 'Build Studio is not installed' : st.studio.driverOn ? 'This Build Studio' : 'The old Build Studio', chip: { label: st.studio.driverOn ? 'Here' : 'Not here', tone: st.studio.driverOn ? 'success' : 'warning' } },
    { label: 'In Build Studio', value: st.studio.there ? `${st.studio.active} in progress, ${st.studio.queued} queued${st.studio.paused ? ', paused' : ''}` : 'Nothing' },
    { label: 'Last pass', value: live ? `${ago(at - Date.parse(String(live.seenAt)))}${live.host ? ` on ${live.host}` : ''}` : 'None yet' },
    ...(live?.rules ? [{ label: 'Rules a build reads', value: live.rules.source === 'unreachable' ? 'Not read: the rules store does not answer' : `${live.rules.count} from ${live.rules.source === 'store' ? 'the Rules plugin' : 'the framework\'s defaults'}, version ${live.rules.version}` }] : []),
    ...(live?.stepSlots ? [{ label: 'Step slots', value: `${live.stepSlots.used} of ${live.stepSlots.total} in use` }] : []),
  ];

  const rows = looks(st);
  // one sentence in the head: what the last pass did has its own list, and what stands in the way its own note
  const headline = !st.studio.there || !st.studio.driverOn ? `${st.said.split('. ')[0].replace(/\.$/, '')}.` : st.said.split(' Last pass')[0]!;
  const lookGrid: Rec = {
    kind: 'grid', id: 'looks', label: 'What needs a look',
    // two columns at every size: what holds a build and what the pipeline does about it are sentences, and a
    // sentence has to wrap under the build's name (a third column would cut it off at the window's edge)
    // (short words in the State column and a short heading on a phone: the column must fit beside the row's menu)
    columns: [{ id: 'build', label: narrow ? 'Build' : 'Build, why, and what the pipeline is doing', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }],
    rows: rows.map((r, i) => ({
      id: `${r.kind}-${r.id || 'queue'}-${i}`, ...(r.anim ? { anim: r.anim } : {}),
      cells: [{ text: cut(r.title, narrow ? 120 : 200), sub: cut(`${r.why}. Now: ${r.doing}`, narrow ? 400 : 600) }, { chip: { label: r.word, tone: r.tone } }],
      ...(r.giveUp ? { menu: [act('give-up', 'Give up on this build', 'give-up', { id: r.id }, { tone: 'danger', say: true, confirm: `Give up on ${cut(r.title, 80)}? It is reported failed and the next queued build starts. Press again within ${ARM_MS / 1000} seconds.` })] } : {}),
    })),
    empty: { kind: 'state', state: 'empty', title: st.on ? 'Nothing needs a look' : 'The pipeline is off', text: st.on ? 'No build is stuck, waiting for an account or waiting for your answer.' : 'Nothing is taken from the queue until it is switched on.' },
  };

  const did = [...((live?.did ?? []) as string[]).map((t) => ({ t, lane: 'Live' })), ...((test?.did ?? []) as string[]).map((t) => ({ t, lane: 'Test lane' }))];
  const didGrid: Rec = {
    kind: 'grid', id: 'did', label: 'What the last pass did',
    columns: narrow ? [{ id: 'what', label: 'What', size: 'main' }] : [{ id: 'what', label: 'What', size: 'main' }, { id: 'lane', label: 'Lane', size: 'narrow' }],
    rows: did.map((d, i) => ({ id: `did-${i}`, cells: narrow ? [{ text: cut(d.t, 300), sub: d.lane }] : [{ text: cut(d.t, 300) }, { text: d.lane }] })),
    empty: { kind: 'state', state: 'empty', title: live ? 'Nothing to do' : 'No pass yet', text: live ? `The last pass found nothing to move: ${cut(live.note, 200) || 'idle'}.` : st.on ? 'The first pass comes from the VPS within two minutes.' : 'A pass is made every two minutes once the pipeline is on.' },
  };

  const alertGrid: Rec = {
    kind: 'grid', id: 'alerts', label: 'What the pipeline has to tell',
    columns: narrow ? [{ id: 'what', label: 'What', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }] : [{ id: 'what', label: 'What', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }, { id: 'since', label: 'Since', size: 'narrow' }],
    rows: st.alerts.slice(0, 30).map((a, i) => {
      const loud = a.severity === 'error' || a.severity === 'critical';
      const kind = { label: loud ? 'Needs you' : a.severity === 'warning' ? 'Warning' : a.severity === 'success' ? 'Done' : 'For your information', tone: loud ? 'danger' : a.severity === 'warning' ? 'warning' : a.severity === 'success' ? 'success' : 'muted' };
      const since = ago(at - Number(a.firstAt || a.at || at));
      return { id: `alert-${i}`, cells: narrow ? [{ text: cut(a.title, 160), sub: cut(`${a.body} · ${since}`, 500) }, { chip: kind }] : [{ text: cut(a.title, 200), sub: cut(a.body, 500) }, { chip: kind }, { text: since }] };
    }),
    empty: { kind: 'state', state: 'empty', title: 'Nothing to tell', text: 'A stuck build, an account that needs a sign-in or a build given up on shows here.' },
  };

  return {
    $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Pipeline', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow,
    refresh: st.on || (over?.held.run && OPEN_STATES.includes(over.held.run.state)) || (over?.proof?.run && PROOF_OPEN.includes(over.proof.run.state)) ? REFRESH_ON : REFRESH_OFF,
    blocks: [
      { kind: 'head', id: 'head', title: 'Pipeline', eyebrow: STATE_LABELS[st.state] ?? st.label, text: cut(headline, 400),
        actions: [sw, { id: 'settings', label: 'Settings', command: `${PLUGIN}.settings`, icon: 'settings', hint: 'The pipeline\'s settings' }, act('help', 'Help', 'help', {}, { say: true, tone: 'quiet', hint: 'What the pipeline is and how to drive it' })] },
      ...notes(st),
      { kind: 'facts', id: 'facts', items: facts },
      ...(over ? [sectionOf(over.held, over.sides, narrow, at)] : []),
      ...(over?.proof ? [proofSection(over.proof, over.sides, narrow, at)] : []),
      { kind: 'section', id: 'looks', title: 'What needs a look', ...(rows.length ? { badge: rows.length } : {}), blocks: [lookGrid] },
      ...(over?.builds ? [buildsSectionOf(over.builds, narrow)] : []),
      { kind: 'section', id: 'did', title: 'What the last pass did', blocks: [didGrid] },
      { kind: 'section', id: 'alerts', title: 'What the pipeline has to tell', ...(st.alerts.length ? { badge: st.alerts.length } : {}),
        ...(st.alerts.length ? { actions: [act('clear', 'Clear', 'alerts.clear', {}, { say: true, hint: 'Clears the list; one that is still true comes back on the next pass' })] } : {}), blocks: [alertGrid] },
    ],
    dialog: null,
    said: st.said,
  };
}
