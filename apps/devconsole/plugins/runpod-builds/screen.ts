/**
 * The Builds tab's screen: what it reads, and the page it draws from that. It only watches.
 *
 * Brett, Dec 31 2026: "Builds are really controlled from the console. The plugin, all it needs to do is monitor the
 * slots." So the page shows, live:
 *
 *   the switch      which side the console's switch is on (VPS slots or RunPod slots), and whether new steps wait
 *   build slots     each slot: free, or the step in it, the build it is from, how long it has run, RunPod or VPS
 *   build pods      how many are in use, how busy, what they cost an hour, what they cost today
 *   a note          when the pipeline is paused
 *
 * Where it comes from: Build Studio's read commands, through the shell (`WATCH_CALLS`). Every slot comes from the
 * pipeline (`build-studio.pipeline.slots`) and where its step runs from the place written on the step when it
 * started (`build-studio.pipeline.running`): a step with no place ran on the VPS, so the page works before any build
 * runs on RunPod. The switch and the build pods' money come from `build-studio.slots.which`.
 *
 * There is no press here that starts, stops or queues anything, and none that changes the switch. A tap on a busy
 * slot opens its build in Build Studio, a tap on the switch opens the switch in Build Studio (`OPEN_CALLS`: both are
 * read commands that only show something).
 *
 * Pure: no DOM, no clock of its own (the time is handed in), nothing stored. It imports nothing.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;
export type Block = Rec;

export const PLUGIN = 'runpod-builds';
/** The plugin that owns the builds, the slots and the switch. */
export const STUDIO = 'build-studio';
/** What the page reads: read commands only. */
export const WATCH_CALLS = Object.freeze({
  slots: `${STUDIO}.pipeline.slots`,
  running: `${STUDIO}.pipeline.running`,
  switch: `${STUDIO}.slots.which`,
} as const);
/** What a tap runs to show something in Build Studio: read commands only, and the shell's "open an app". */
export const OPEN_CALLS = Object.freeze({
  /** show one build: `{ id }` */
  build: `${STUDIO}.plan`,
  /** show Settings → Pipeline, where the switch is */
  switch: `${STUDIO}.brake`,
  /** bring Build Studio's window up */
  app: 'amberx.open',
} as const);

export type Side = 'vps' | 'runpod';
const SIDE_SAID: Record<Side, string> = { vps: 'VPS', runpod: 'RunPod' };
const SIDE_LABEL: Record<Side, string> = { vps: 'VPS slots', runpod: 'RunPod slots' };

export interface SlotLook {
  slot: number;
  free: boolean;
  /** the build's id and title; the step's id, number and title */
  build: string;
  title: string;
  step: string;
  n: number;
  stepTitle: string;
  /** ms the step has run; null when not known */
  runningMs: number | null;
  /** where its step runs (busy), or where the next step goes (free) */
  where: Side;
  /** the build pod it runs on (RunPod only; '' when not known) */
  pod: string;
}

export interface BuildsLook {
  /** Build Studio answered */
  ok: boolean;
  /** why not, in plain words */
  problem: string;
  slots: SlotLook[];
  total: number;
  used: number;
  /** more steps run than there are slots (the setting was lowered while they ran) */
  over: boolean;
  paused: boolean;
  pausedWhy: string;
  /** the switch; null when it could not be read */
  switch: null | { where: Side; label: string; line: string; waiting: boolean; why: string; usingVps: boolean };
  /** steps running now on each side */
  running: Record<Side, number>;
  pods: {
    /** build pods in use */
    count: number;
    /** slots busy on them, and slots they hold */
    busy: number;
    capacity: number;
    /** USD an hour right now */
    perHour: number;
    /** USD spent on build pods today (UTC); null when not known */
    spentToday: number | null;
  };
}

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const whole = (v: unknown): number => Math.max(0, Math.trunc(num(v)));
const s = (n: number) => (n === 1 ? '' : 's');
const sideOf = (v: unknown): Side => (v === 'runpod' ? 'runpod' : 'vps');

/** What a shell answer holds when it worked: the answer itself, else null. */
const answered = (r: unknown): Rec | null => (isObj(r) && r.ok !== false ? r : null);

/**
 * The look, from what Build Studio answered (each answer as the shell gave it, `{ ok, … }`). `nowMs` is the time now.
 * Pure: anything missing or odd is read as nothing, never thrown.
 */
export function readLook(a: { slots?: unknown; running?: unknown; switch?: unknown }, nowMs: number): BuildsLook {
  const slotsA = answered(a.slots);
  const runA = answered(a.running);
  const swA = answered(a.switch);
  const sw: Rec | null = swA && isObj(swA.switch) ? swA.switch : null;
  const on: Side = sideOf(sw?.where);

  // where each running step runs: the place written on it when it started (none = the VPS)
  const places = new Map<string, { where: Side; pod: string }>();
  for (const b of Array.isArray(runA?.builds) ? runA!.builds : []) {
    if (!isObj(b)) continue;
    for (const st of Array.isArray(b.steps) ? b.steps : []) {
      if (!isObj(st) || typeof st.id !== 'string') continue;
      const p: Rec = isObj(st.place) ? st.place : {};
      const where = sideOf(p.where);
      places.set(`${String(b.id)}\u0000${st.id}`, { where, pod: where === 'runpod' ? str(p.podName, 120) || str(p.pod, 120) : '' });
    }
  }

  const table: Rec = slotsA && isObj(slotsA.slots) ? slotsA.slots : {};
  const rows: Rec[] = Array.isArray(table.slots) ? table.slots.filter(isObj) : [];
  const slots: SlotLook[] = rows.map((r, i): SlotLook => {
    const slot = whole(r.slot) || i + 1;
    if (r.empty) return { slot, free: true, build: '', title: '', step: '', n: 0, stepTitle: '', runningMs: null, where: on, pod: '' };
    const build = str(r.id, 120);
    const step = str(r.step, 120);
    const at = Date.parse(str(r.since, 40));
    const place = places.get(`${build}\u0000${step}`) ?? { where: 'vps' as Side, pod: '' };
    return {
      slot, free: false, build, title: str(r.title, 300) || build, step, n: whole(r.n), stepTitle: str(r.stepTitle, 300) || step,
      runningMs: Number.isNaN(at) ? null : Math.max(0, nowMs - at), where: place.where, pod: place.pod,
    };
  });

  const running: Record<Side, number> = { vps: 0, runpod: 0 };
  for (const x of slots) if (!x.free) running[x.where] += 1;

  // the build pods: the ones the running steps name, or as many as their cost an hour says, whichever is more
  const rp: Rec = (Array.isArray(sw?.sides) ? sw!.sides : []).find((x: unknown) => isObj(x) && x.id === 'runpod') ?? {};
  const perPod = whole(rp.pods) ? Math.max(1, Math.ceil(whole(rp.slots) / whole(rp.pods))) : 0;
  const podPrice = whole(rp.pods) && num(rp.perHour) > 0 ? num(rp.perHour) / whole(rp.pods) : 0;
  const perHour = Math.max(0, num(sw?.perHourNow));
  const named = new Set(slots.filter((x) => !x.free && x.where === 'runpod' && x.pod).map((x) => x.pod));
  const unnamed = slots.filter((x) => !x.free && x.where === 'runpod' && !x.pod).length;
  const count = Math.max(named.size + (unnamed ? Math.ceil(unnamed / Math.max(1, perPod)) : 0), podPrice > 0 ? Math.round(perHour / podPrice) : 0);
  const spent = isObj(sw?.today) && typeof sw!.today.spent === 'number' ? Math.max(0, sw!.today.spent) : null;

  const control: Rec = isObj(runA?.control) ? runA!.control : {};
  const problems = [!slotsA && 'the step slots', !swA && 'the switch'].filter(Boolean) as string[];
  const why = (r: unknown) => (isObj(r) && str(r.message) ? ` (${str(r.message)})` : '');
  return {
    ok: !!slotsA,
    problem: problems.length ? `Build Studio did not answer with ${problems.join(' or ')}${why(slotsA ? a.switch : a.slots)}.` : '',
    slots, total: whole(table.total) || slots.length, used: slots.filter((x) => !x.free).length, over: table.over === true,
    paused: control.paused === true, pausedWhy: str(control.why, 300),
    switch: sw ? { where: on, label: str(sw.label, 60) || SIDE_LABEL[on], line: str(sw.line, 600), waiting: sw.waiting === true, why: str(sw.why, 600), usingVps: sw.usingVps === true } : null,
    running,
    pods: { count, busy: running.runpod, capacity: count * perPod, perHour, spentToday: spent },
  };
}

/* ------------------------------------------------------------------ words */

/** How long a step has run, in words: "under a minute", "4 minutes", "1 hour 5 minutes". */
export function ranFor(ms: number | null): string {
  if (ms === null) return 'Not known';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'Under a minute';
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (!h) return `${m} minute${s(m)}`;
  return `${h} hour${s(h)}${rest ? ` ${rest} minute${s(rest)}` : ''}`;
}

/** US dollars, in words: "$0.42". */
export const usd = (n: number): string => `$${(Math.round(n * 100) / 100).toFixed(2)}`;

/** The one line the page says, and the voice reads out. */
export function lookSaid(l: BuildsLook): string {
  if (!l.ok) return `The build slots could not be read. ${l.problem}`;
  const busy = l.slots.filter((x) => !x.free);
  const head = busy.length === 0 ? `All ${l.total} build slot${s(l.total)} are free.` : busy.length >= l.total ? `All ${l.total} build slot${s(l.total)} are busy.` : `${busy.length} of ${l.total} build slots are busy.`;
  const where = busy.length ? ` ${(['runpod', 'vps'] as const).filter((k) => l.running[k]).map((k) => `${l.running[k]} on ${SIDE_SAID[k]}`).join(', ')}.` : '';
  const paused = l.paused ? ' The pipeline is paused.' : '';
  const sw = l.switch ? ` The switch is on ${l.switch.label}.` : '';
  return `${head}${where}${paused}${sw}`;
}

/* ------------------------------------------------------------------ the page */

const ADDRESS = `view:${PLUGIN}`;
const address = (kind: string, id: string) => `${ADDRESS}/${kind}:${id.replace(/[^A-Za-z0-9._=-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'}`;
const cmd = (local: string) => `${PLUGIN}.${local}`;

/** The press on a busy slot: its build in Build Studio. */
const slotPress = (x: SlotLook) => ({
  id: `open-${x.slot}`, label: `Open ${x.title} in Build Studio`, command: cmd('build.open'), args: { id: x.build, slot: x.slot },
  address: address('row', `slot-${x.slot}`), hint: `Shows ${x.title} in Build Studio, with step ${x.n || x.stepTitle}`,
});

/** The press on the switch's state: the switch in Build Studio (Settings, Pipeline). */
const switchPress = (label: string) => ({
  id: 'open-switch', label, command: cmd('switch.open'), address: address('button', 'open-switch'),
  hint: 'Opens the switch in Build Studio: Settings, Pipeline. It is changed there, not here.',
});

const whereChip = (w: Side) => ({ label: SIDE_SAID[w], tone: w === 'runpod' ? 'accent' : 'muted' });

function slotsGrid(l: BuildsLook, narrow: boolean): Block {
  const columns = narrow
    ? [{ id: 'slot', label: 'Slot', size: 'main' }, { id: 'where', label: 'Where', size: 'narrow', align: 'end' }]
    : [{ id: 'slot', label: 'Slot', size: 'narrow' }, { id: 'step', label: 'What runs in it', size: 'main' }, { id: 'where', label: 'Where', size: 'narrow' }, { id: 'time', label: 'Running for', size: 'narrow', align: 'end' }];
  const rows = l.slots.map((x) => {
    if (x.free) {
      const sub = `Free. The next step goes to ${SIDE_SAID[x.where]}.`;
      return {
        id: `slot-${x.slot}`,
        cells: narrow
          ? [{ text: `Slot ${x.slot}`, sub, chip: { label: 'Free', tone: 'muted' } }, { text: '' }]
          : [{ text: `Slot ${x.slot}`, chip: { label: 'Free', tone: 'muted' } }, { text: 'Free', sub: `The next step goes to ${SIDE_SAID[x.where]}.` }, { text: '' }, { text: '' }],
      };
    }
    const what = `Step ${x.n || '?'}: ${x.stepTitle}`;
    const from = `From ${x.title}`;
    const pod = x.where === 'runpod' && x.pod ? ` on ${x.pod}` : '';
    return {
      id: `slot-${x.slot}`, anim: 'running',
      cells: narrow
        ? [{ text: `Slot ${x.slot}: ${what}`, sub: `${from}. Running for ${ranFor(x.runningMs).toLowerCase()}${pod}.`, chip: { label: 'Busy', tone: 'success', anim: 'running' } }, { text: '', chip: whereChip(x.where) }]
        : [{ text: `Slot ${x.slot}`, chip: { label: 'Busy', tone: 'success', anim: 'running' } }, { text: what, sub: from }, { text: '', chip: whereChip(x.where), ...(pod ? { sub: x.pod } : {}) }, { text: ranFor(x.runningMs) }],
      action: slotPress(x),
    };
  });
  return {
    kind: 'grid', id: 'slots-grid', label: 'Build slots', columns, rows,
    count: `${l.used} of ${l.total} busy`,
    empty: { kind: 'state', id: 'no-slots', state: 'empty', title: 'There are no build slots', text: 'Build Studio has no step slots set. They are set in Build Studio, Settings, Pipeline.' },
  };
}

function podsBlocks(l: BuildsLook): Block[] {
  const p = l.pods;
  const spent = p.spentToday === null ? 'Not known' : usd(p.spentToday);
  if (p.count === 0 && p.perHour === 0) {
    const onRunpod = l.switch?.where === 'runpod';
    return [
      { kind: 'state', id: 'no-pods', state: 'empty', title: 'No build pods are running', text: onRunpod ? 'A build pod starts when a step needs one, and stops by itself after a while with nothing to do.' : 'Every step runs on the VPS. Build pods start only while the switch is on RunPod slots.' },
      { kind: 'facts', id: 'pods-today', title: 'Build pods today', items: [{ label: 'Spent today (UTC)', value: spent }] },
    ];
  }
  const pct = p.capacity ? Math.round((p.busy / p.capacity) * 100) : 0;
  return [{
    kind: 'facts', id: 'pods-facts', title: 'Build pods',
    items: [
      { label: 'Build pods', value: `${p.count} running` },
      { label: 'How busy', value: p.capacity ? `${p.busy} of ${p.capacity} slots (${pct}%)` : `${p.busy} step${s(p.busy)}`, chip: { label: p.busy ? 'Busy' : 'Idle', tone: p.busy ? 'success' : 'muted' } },
      { label: 'Price per hour', value: `${usd(p.perHour)} an hour` },
      { label: 'Spent today (UTC)', value: spent },
    ],
  }];
}

function switchBlocks(l: BuildsLook): Block[] {
  const sw = l.switch;
  if (!sw) return [{ kind: 'state', id: 'switch-unknown', state: 'error', title: 'The switch could not be read', text: 'Build Studio did not say which side it is on. The page reads it again by itself.' }];
  const state = sw.waiting ? 'New steps wait' : sw.usingVps ? 'RunPod is down: the VPS for now' : 'Steps start';
  return [
    {
      kind: 'badges', id: 'switch-badge', label: 'The switch',
      items: [{ id: 'switch', label: 'Switch', text: sw.label, ticker: `${sw.label}. ${state}.`, tone: sw.waiting ? 'warning' : sw.where === 'runpod' ? 'accent' : '', action: switchPress(`The switch: ${sw.label}. Open it in Build Studio`) }],
    },
    { kind: 'text', id: 'switch-line', label: 'What the switch says', text: sw.waiting && sw.why ? `New steps wait: ${sw.why}` : sw.line || `${sw.label} are on.`, ...(sw.waiting ? { tone: 'warning' } : {}) },
  ];
}

/**
 * The page's blocks (page@1) from a look. `narrow` = drawn as a phone draws it: two columns, everything else in the
 * lines under them, so nothing scrolls sideways.
 */
export function lookBlocks(l: BuildsLook, o: { narrow: boolean }): Block[] {
  const head: Block = {
    kind: 'head', id: 'head', title: 'Builds', eyebrow: 'Watching only',
    text: l.ok ? lookSaid(l) : 'The build slots come from Build Studio. This page only watches them: builds are run from the console.',
  };
  if (!l.ok) {
    return [head, { kind: 'state', id: 'not-answering', state: 'error', title: 'Build Studio is not answering', text: `${l.problem} The page reads it again by itself. If it stays like this, open Build Studio to see why.` }];
  }
  const blocks: Block[] = [head];
  if (l.paused) blocks.push({ kind: 'note', id: 'paused', tone: 'warning', title: 'The pipeline is paused', text: `${l.pausedWhy ? `${l.pausedWhy}. ` : ''}Steps that run finish; no new step starts until it is resumed in Build Studio.` });
  if (l.over) blocks.push({ kind: 'note', id: 'over', tone: 'warning', title: 'More steps than slots', text: 'The step slots were lowered while steps ran. Those steps finish; no new one starts until a slot is free.' });
  blocks.push(
    { kind: 'section', id: 'switch', title: 'The switch', text: 'Which side new steps go to. It is set in Build Studio.', blocks: switchBlocks(l) },
    { kind: 'section', id: 'slots', title: 'Build slots', text: 'Tap a busy slot to open its build in Build Studio.', badge: l.used, blocks: [slotsGrid(l, o.narrow)] },
    { kind: 'section', id: 'pods', title: 'Build pods', text: 'The RunPod computers steps run on while the switch is on RunPod slots.', blocks: podsBlocks(l) },
  );
  return blocks;
}

/** A whole page (page@1) from a look. `page` is the shell's page engine (`ctx.engines.get('page')`). */
export function lookPage(page: { PAGE_CONTRACT: string; PAGE_KIND: string; pageNarrow(w: number): boolean }, l: BuildsLook, o: { width?: number; refresh: number }): Rec {
  const narrow = page.pageNarrow(Number(o.width));
  return { $axf: page.PAGE_CONTRACT, kind: page.PAGE_KIND, screen: PLUGIN, title: 'Builds', address: ADDRESS, narrow, refresh: o.refresh, blocks: lookBlocks(l, { narrow }), said: lookSaid(l) };
}
