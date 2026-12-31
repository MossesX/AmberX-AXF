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
 *   note     why a slot is empty while something is queued, in one line (`speed.ts`, the host's `slotLine`)
 *   section  how fast (`speed.ts`): each build's row with its numbers and, opened under it, its page (the biggest loss
 *            first); the last 20 builds as a small chart of time and slots busy. Nothing when the host sent no numbers
 *   grid     what needs a look: builds that are stuck, fixing themselves, waiting for an account, or waiting for
 *            Brett in the sandbox. Each row says what the pipeline is doing about it; a stuck one can be given up on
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
import { buildSpeedBlocks, chartBlocks, historyOf, partialMark, rowId, rowText, slotNote, speedOf, DEFAULT_SLOTS } from './speed';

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

/** The builds that carry speed numbers: on the state, or on a lane's last pass (each build once, the first seen kept). */
export function speedBuilds(st: Status): Rec[] {
  const seen = new Set<string>();
  const out: Rec[] = [];
  const from = [(st as Rec).builds, st.passes.live?.builds, st.passes.test?.builds];
  for (const list of from) for (const b of (Array.isArray(list) ? list : []) as Rec[]) {
    if (!b || typeof b !== 'object' || typeof b.id !== 'string' || !b.id || seen.has(b.id) || !rowText(speedOf(b))) continue;
    seen.add(b.id);
    out.push(b);
  }
  return out;
}

/** "How fast": the builds' rows with their pages, and the chart of the last 20; null when there is nothing to show. */
export function speedSection(st: Status, narrow: boolean, args: Record<string, unknown> = {}): Rec | null {
  const live = st.passes.live;
  const history = historyOf((st as Rec).speedHistory ?? live?.speedHistory);
  const builds = speedBuilds(st);
  if (!builds.length && !history.length) return null;
  const slots = builds.map((b) => speedOf(b)?.slots).find((n) => typeof n === 'number') ?? live?.stepSlots?.total ?? DEFAULT_SLOTS;
  const blocks: Rec[] = [];
  if (builds.length) {
    blocks.push({
      kind: 'grid', id: 'speed-builds', label: 'How fast each build is',
      columns: [{ id: 'build', label: 'Build', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }],
      rows: builds.map((b) => {
        const sp = speedOf(b)!;
        const mark = partialMark(sp);
        return {
          id: rowId('speed', b.id), open: true, ...(args.build === b.id ? { flash: true } : {}),
          cells: [{ text: cut(b.title || b.id, narrow ? 120 : 200), sub: rowText(sp) }, { chip: sp.landed && !sp.partial ? { label: 'Landed', tone: 'success' } : { label: mark?.startsWith('Partial') ? 'Partial' : 'So far', tone: 'warning' } }],
          detail: buildSpeedBlocks(b),
        };
      }),
    });
  }
  blocks.push(...chartBlocks(history, narrow, Number(slots) || DEFAULT_SLOTS));
  return { kind: 'section', id: 'speed', title: 'How fast', text: history.length ? `The last ${history.length} build${history.length === 1 ? '' : 's'}: did it get faster?` : 'The numbers of the builds in the pipeline.', blocks };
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
  const slot = slotNote((st as Rec).slotLine ?? live?.slotLine);
  if (st.on && slot) out.push(slot);
  if (st.on && live?.rules?.source === 'unreachable') out.push({ kind: 'note', id: 'rules', tone: 'warning', title: 'The rules store does not answer', text: 'No run starts on a guess: each one waits at its start until the Rules plugin\'s store answers, then starts by itself.' });
  return out;
}

export function screenOf(args: Record<string, unknown>, ctx: PluginContext, st: Status, over?: { held: Held; sides: Sides; proof?: ProofHeld }): Rec {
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
  const speed = speedSection(st, narrow, args);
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
      ...(speed ? [speed] : []),
      { kind: 'section', id: 'did', title: 'What the last pass did', blocks: [didGrid] },
      { kind: 'section', id: 'alerts', title: 'What the pipeline has to tell', ...(st.alerts.length ? { badge: st.alerts.length } : {}),
        ...(st.alerts.length ? { actions: [act('clear', 'Clear', 'alerts.clear', {}, { say: true, hint: 'Clears the list; one that is still true comes back on the next pass' })] } : {}), blocks: [alertGrid] },
    ],
    dialog: null,
    said: st.said,
  };
}
