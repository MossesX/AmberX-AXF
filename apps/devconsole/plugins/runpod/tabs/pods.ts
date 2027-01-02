/**
 * The built-in Pods tab of the RunPod app: every pod of every tab, what it costs, and the yes before one starts.
 *
 *   const tab = createPodsTab({ pods: manager });     // index.ts makes one per plugin context
 *   await tab.run('pods.view', { width: 390 })        // { blocks, dialog }: the tab's page@1 blocks and its dialog
 *   await tab.run('pods.start', { tab, pod })         // asks first: the dialog shows the price per hour and waits
 *   await tab.run('pods.yes', { ask })                // Brett's yes: only now does RunPod start it
 *
 * What it shows: every pod of every plugin (open tab or closed) with its name, what it is for, where it stands (a
 * word, never a colour alone), how long this run has lasted, its price per hour and what it cost so far, and the
 * totals. A tap on a pod opens it in place: its details and its last log lines. Each pod's menu and its details hold
 * only what works on it now: Start, Stop, Restart, Change (a bigger disk) and Delete.
 *
 * Nothing starts until Brett says yes: a start, a restart of a stopped pod, a bigger disk and a delete are asked by
 * the pod manager (pods/manager.ts, through the RunPod service's guard); the ask comes back here and is shown in a
 * dialog with the price per hour, or with what will be lost, and nothing happens until he presses Yes. Closing the
 * dialog leaves the question waiting (it is listed above the pods); No takes it back.
 *
 * Every technical word has a plain line under it (PODS_PLAIN). Stop keeps the pod's disk, which still costs a little;
 * Delete wipes it, and the dialog says so before anything is done.
 *
 * The screen is drawn through the shell (`runpod.pods.view`), so the tab works the same by a tap, by voice, by REST
 * and by MCP, and every press on it is one of the commands below (PODS_TAB_COMMANDS, declared in plugin.json).
 * The tab is open while another is in view: changing tabs sends nothing here and stops no pod.
 *
 * Pure: no DOM, nothing stored (the pods are the manager's, in its table on axHub; which pod is opened and which
 * dialog is up belong to the running screen, like any open window's).
 */
import type { BuiltinScreen, Block } from './builtin';
import type { BrokerAnswer, PodAsk } from './contract';
import { NEWPOD_MANIFEST, isNewPodCommand, type NewPodScreen } from '../newpod/screen';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const title = 'Pods';
export const ready = true;

/** The app's id: its commands are `runpod.<local id>`. */
const APP = 'runpod';

/** The Pods tab's commands (local ids, run as `runpod.<id>`). */
export const PODS_TAB_COMMANDS = Object.freeze({
  view: 'pods.view', details: 'pods.details', back: 'pods.back', refresh: 'pods.refresh', add: 'pods.new',
  start: 'pods.start', stop: 'pods.stop', restart: 'pods.restart', change: 'pods.change', remove: 'pods.delete',
  ask: 'pods.ask', yes: 'pods.yes', no: 'pods.no', close: 'pods.close',
} as const);

/**
 * How each command is declared in plugin.json (the test holds plugin.json to this list). `host` = only the app's
 * own window and voice on the phone run it, never a tool of another session: the yes is Brett's.
 */
export const PODS_TAB_MANIFEST = Object.freeze([
  { id: 'pods.view', label: 'The Pods tab', effect: 'host', takes: '{ width? }', phrases: ['draw the pods tab'], group: 'Pods' },
  { id: 'pods.details', label: 'Show one pod', effect: 'read', takes: '{ tab, pod } or { words: its name }', phrases: ['show pod *', 'pod details *', 'what is pod * doing'], group: 'Pods' },
  { id: 'pods.back', label: 'Close the pod details', effect: 'read', phrases: ['hide pod details', 'back to all pods'], group: 'Pods' },
  { id: 'pods.refresh', label: 'Read the pods from RunPod again', effect: 'read', phrases: ['check the pods again', 'refresh the pods', 'list my pods', 'show my pods', 'what pods are running', 'how much are my pods costing'], group: 'Pods' },
  { id: 'pods.new', label: 'New pod', effect: 'read', phrases: ['new pod', 'make a new pod', 'add a pod'], group: 'Pods' },
  { id: 'pods.start', label: 'Start a pod', effect: 'change', takes: '{ tab, pod } or { words } (asks first, with the price per hour)', phrases: ['start pod *', 'start the * pod'], group: 'Pods' },
  { id: 'pods.stop', label: 'Stop a pod', effect: 'change', takes: '{ tab, pod } or { words } (its disk is kept)', phrases: ['stop pod *', 'stop the * pod'], group: 'Pods' },
  { id: 'pods.restart', label: 'Restart a pod', effect: 'change', takes: '{ tab, pod } or { words }', phrases: ['restart pod *', 'restart the * pod'], group: 'Pods' },
  { id: 'pods.change', label: 'Give a pod a bigger disk', effect: 'change', takes: '{ tab, pod, diskGb? } (without diskGb it opens the question; asks first)', phrases: ['change pod *', 'make the disk of pod * bigger'], group: 'Pods' },
  { id: 'pods.delete', label: 'Delete a pod', effect: 'remove', takes: '{ tab, pod } or { words } (asks first, saying what will be lost)', phrases: ['delete pod *', 'delete the * pod'], group: 'Pods' },
  { id: 'pods.ask', label: 'Show a question that waits for a yes', effect: 'read', takes: '{ ask }', phrases: ['what is waiting for my yes', 'show the pod question'], group: 'Pods' },
  { id: 'pods.yes', label: 'Yes: do what the pod question asks', effect: 'host', takes: '{ ask? } (none = the question on screen)', phrases: ['yes start the pod', 'yes delete the pod', 'yes make the disk bigger', 'yes go ahead with the pod'], group: 'Pods' },
  { id: 'pods.no', label: 'No: take the pod question back', effect: 'host', takes: '{ ask? } (none = the question on screen)', phrases: ['no do not start the pod', 'no keep the pod', 'no leave the pod'], group: 'Pods' },
  { id: 'pods.close', label: 'Close the pod dialog', effect: 'read', takes: '{ add?: true (then open Add tab) }', phrases: ['close the pod dialog', 'not now for the pod'], group: 'Pods' },
  // the New pod dialog's own (newpod/screen.ts): plain words, Claude's pick, the cheaper one, saved setups
  ...NEWPOD_MANIFEST,
]);

/** The plain line under every technical word the tab shows. */
export const PODS_PLAIN = Object.freeze({
  pod: 'A pod is one rented RunPod computer. It costs money for every hour it runs.',
  plugin: 'The plugin is the kind of tab the pod belongs to.',
  perHour: 'What RunPod charges for every hour the pod runs.',
  spent: 'What the pod has cost so far, every time it ran added up.',
  disk: 'Its own disk keeps its files while it is stopped. It still costs a little until the pod is deleted.',
  stop: 'Stop turns the computer off. Its disk and files are kept, and the disk still costs a little.',
  remove: 'Delete wipes the pod and its disk on RunPod. The files on it cannot be brought back.',
  restart: 'Restart turns it off and on again. What is on its disk stays.',
  change: 'Change gives the pod a bigger disk. A disk can only grow.',
  idle: 'A pod nobody uses for this long is stopped by itself, so it stops costing.',
  runpodId: 'The pod\'s name on RunPod\'s own site.',
  logs: 'What the pod wrote while it ran, the newest last.',
  closed: 'Its tab was closed. The pod is stopped and its disk is kept until you delete it.',
  waiting: 'Nothing has started. It waits for your yes.',
});

/** What the tab needs of the pod manager (pods/manager.ts): the app's own view and actions. */
export interface PodsTabRow {
  plugin: string; tab: string; pod: string; label: string; state: string; stateLabel: string; pricePerHour: number;
  purpose: string; runpodId: string | null; runningSeconds: number; spent: number; idleMinutes: number; diskGb: number;
  tabOpen: boolean; reason?: string; note?: string; startedAt?: string;
}
export interface PodsTabAsk extends PodAsk { plugin: string; op: string; loses?: string; expiresAt: string }
type RowAnswer = BrokerAnswer<{ pod: any }>;
export interface PodsTabManager {
  overview(): { pods: PodsTabRow[]; running: number; perHourNow: number; spent: number };
  asks(): PodsTabAsk[];
  start(tab: string, pod: string): Promise<RowAnswer>;
  stop(tab: string, pod: string): Promise<RowAnswer>;
  restart(tab: string, pod: string): Promise<RowAnswer>;
  change(tab: string, pod: string, to: { diskGb: number }): Promise<RowAnswer>;
  remove(tab: string, pod: string): Promise<RowAnswer>;
  yes(ask: string): Promise<RowAnswer>;
  no(ask: string): RowAnswer;
  refresh(): Promise<BrokerAnswer<{ changed: unknown[] }>>;
  for(plugin: string): { logs(tab: string, pod: string, o?: { lines?: number }): Promise<BrokerAnswer<{ lines: string[] }>> };
}

export interface PodsTabOptions {
  /** the app's id (its commands are `<id>.<command>`) */
  id?: string;
  pods: PodsTabManager;
  /** how many log lines the details show */
  logLines?: number;
  /** open the app's Add tab (a new pod comes with a new tab) */
  addTab?: () => Promise<unknown>;
  /** the New pod dialog (newpod/screen.ts): a pod from plain words; without it, New pod points to Add tab */
  newPod?: NewPodScreen;
}

export interface PodsTabAnswer { ok: boolean; said: string; code?: string; [k: string]: unknown }

export interface PodsTab {
  /** run one of PODS_TAB_COMMANDS (its local id) */
  run(command: string, args?: Record<string, unknown>): Promise<PodsTabAnswer>;
  /** the tab's blocks and its dialog (what `pods.view` answers) */
  view(args?: { width?: number }): Promise<{ blocks: Block[]; dialog: Rec | null }>;
}

const NARROW = 720; // page@1's PAGE_NARROW: narrower is drawn as a phone draws it
const isNarrow = (w: unknown) => typeof w === 'number' && Number.isFinite(w) && w > 0 && w < NARROW;
const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;
const slug = (s: string) => String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const rowId = (p: { tab: string; pod: string }) => `pod-${slug(p.tab)}-${slug(p.pod)}`;
const live = (p: PodsTabRow) => p.state !== 'stopped' && p.state !== 'failed';
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** "2 h 5 min", "12 min", "40 s"; not running = a dash in words. */
export function runningFor(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!s) return 'Not running';
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** The tone of a state's chip; the state is always its word too. */
const stateTone = (state: string): string => (state === 'running' ? 'success' : state === 'failed' ? 'danger' : state === 'waiting' || state === 'starting' || state === 'stopping' ? 'warning' : 'muted');
const stateAnim = (state: string): string => (state === 'running' ? 'running' : state === 'waiting' ? 'waiting' : state === 'failed' ? 'failed' : '');

/** What works on a pod now: the presses of its menu and its details, nothing else. */
export function podActionsOf(p: Pick<PodsTabRow, 'state' | 'runpodId' | 'tabOpen'>): Array<'start' | 'stop' | 'restart' | 'change' | 'remove'> {
  const out: Array<'start' | 'stop' | 'restart' | 'change' | 'remove'> = [];
  const on = p.state === 'running' || p.state === 'starting';
  if (p.tabOpen && (p.state === 'stopped' || p.state === 'failed')) out.push('start');
  if (on || p.state === 'waiting') out.push('stop');
  if (p.tabOpen && on) out.push('restart');
  if (p.state !== 'waiting') out.push('change');
  if (p.runpodId) out.push('remove');
  return out;
}

type Dialog = null | { kind: 'ask'; ask: string } | { kind: 'change'; tab: string; pod: string; problem?: string } | { kind: 'new' };

export function createPodsTab(o: PodsTabOptions): PodsTab {
  const id = o.id ?? APP;
  const cmd = (local: string) => `${id}.${local}`;
  const base = `view:amberx-desktop/panel:${id}/tab:pods`;
  const addr = (kind: string, x: string) => `${base}/${kind}:${slug(x)}`;
  const a = (aid: string, label: string, local: string, args: Rec = {}, more: Rec = {}): Rec =>
    ({ id: aid, label, command: cmd(local), ...(Object.keys(args).length ? { args } : {}), address: addr('button', aid), ...more });

  /** the pod opened in place (tab, pod), the dialog up, and what went wrong last (RunPod not answering…) */
  let opened: { tab: string; pod: string } | null = null;
  let dialog: Dialog = null;
  let problem: { title: string; text: string } | null = null;

  const rows = () => { try { return o.pods.overview(); } catch { return { pods: [] as PodsTabRow[], running: 0, perHourNow: 0, spent: 0 }; } };
  const asks = () => { try { return o.pods.asks(); } catch { return [] as PodsTabAsk[]; } };
  const rowOf = (tab: string, pod: string) => rows().pods.find((p) => p.tab === tab && p.pod === pod) ?? null;

  /** the pod a press or a spoken name means */
  const find = (args: Rec): PodsTabRow | { no: string } => {
    const all = rows().pods;
    const tab = str(args.tab, 120); const pod = str(args.pod, 120);
    if (tab && pod) return all.find((p) => p.tab === tab && p.pod === pod) ?? { no: 'There is no such pod.' };
    const w = norm(str(args.words ?? args.pod ?? args.tab, 120)).replace(/^(?:the|my)\s+/, '').replace(/\s+pod$/, '');
    if (!w) {
      if (opened) { const r = rowOf(opened.tab, opened.pod); if (r) return r; }
      return { no: 'Say which pod: its name, as the Pods tab shows it.' };
    }
    const hits = all.filter((p) => norm(p.label) === w || norm(`${p.label} pod`) === w || norm(p.pod) === w || norm(`${p.tab} ${p.pod}`) === w);
    const loose = hits.length ? hits : all.filter((p) => norm(p.label).startsWith(w) || norm(p.label).includes(w));
    if (loose.length === 1) return loose[0]!;
    if (loose.length > 1) return { no: `More than one pod is called that: ${loose.map((p) => p.label).join(', ')}. Say the whole name.` };
    return { no: `There is no pod called "${str(args.words ?? args.pod, 80)}".` };
  };

  const fromNo = (r: { code: string; message: string }, what: string): PodsTabAnswer => {
    if (r.code === 'not_available') problem = { title: 'RunPod is not answering', text: `${r.message} ${what} was not done. Nothing else changed; try again in a minute.` };
    else problem = { title: `${what} was not done`, text: r.message };
    return { ok: false, code: r.code === 'not_found' ? 'not_available' : r.code === 'refused' ? 'failed' : r.code, said: r.message };
  };

  /** an answer of the manager: a question waits for a yes (shown in the dialog), done, or a plain "no" */
  const answered = (r: RowAnswer, label: string, what: string, done: string): PodsTabAnswer => {
    if (r.ok) { problem = null; return { ok: true, said: done }; }
    if (r.code === 'needs_yes' && r.ask) {
      problem = null;
      dialog = { kind: 'ask', ask: r.ask.id };
      return { ok: true, waiting: true, ask: r.ask.id, said: `${r.ask.what} It waits for your yes.` };
    }
    return fromNo(r, `${what} ${label}`);
  };

  const act = async (kind: 'start' | 'stop' | 'restart' | 'remove', args: Rec): Promise<PodsTabAnswer> => {
    const p = find(args);
    if ('no' in p) return { ok: false, code: 'invalid', said: p.no };
    if (!podActionsOf(p).includes(kind)) {
      const why = kind === 'start' ? (p.tabOpen ? `${p.label} is ${p.stateLabel.toLowerCase()} already.` : 'Its tab is closed. Open the tab to start it.')
        : kind === 'stop' ? `${p.label} is not running.` : kind === 'restart' ? (p.tabOpen ? `${p.label} is not running. Start it instead.` : 'Its tab is closed. Open the tab to start it.')
          : `${p.label} is not on RunPod, so there is nothing to delete.`;
      return { ok: false, code: 'invalid', said: why };
    }
    opened = { tab: p.tab, pod: p.pod };
    const r = kind === 'start' ? await o.pods.start(p.tab, p.pod) : kind === 'stop' ? await o.pods.stop(p.tab, p.pod)
      : kind === 'restart' ? await o.pods.restart(p.tab, p.pod) : await o.pods.remove(p.tab, p.pod);
    const verb = { start: 'Start', stop: 'Stop', restart: 'Restart', remove: 'Delete' }[kind];
    const done = kind === 'start' ? `${p.label} is running.` : kind === 'stop' ? `${p.label} is stopped. Its disk is kept and still costs a little until it is deleted.`
      : kind === 'restart' ? `${p.label} was started again.` : `${p.label} is deleted, its disk with it.`;
    return answered(r, p.label, verb, done);
  };

  const commands: Record<string, (args: Rec) => Promise<PodsTabAnswer>> = {
    [PODS_TAB_COMMANDS.view]: async (args) => ({ ok: true, said: 'The Pods tab.', ...(await view({ width: Number(args.width) || undefined })) }),
    [PODS_TAB_COMMANDS.details]: async (args) => {
      const p = find(args);
      if ('no' in p) return { ok: false, code: 'invalid', said: p.no };
      opened = opened && opened.tab === p.tab && opened.pod === p.pod && args.toggle === true ? null : { tab: p.tab, pod: p.pod };
      return { ok: true, said: `${p.label}: ${p.stateLabel}. ${money(p.pricePerHour)} an hour, ${money(p.spent)} so far.` };
    },
    [PODS_TAB_COMMANDS.back]: async () => { opened = null; return { ok: true, said: 'Back to every pod.' }; },
    [PODS_TAB_COMMANDS.refresh]: async () => {
      const r = await o.pods.refresh();
      const ov = rows();
      const sum = `${plural(ov.pods.length, 'pod')}, ${ov.running} running, ${money(ov.perHourNow)} an hour now, ${money(ov.spent)} so far.`;
      if (!r.ok) { fromNo(r, 'Reading the pods from RunPod'); return { ok: true, stale: true, said: `RunPod is not answering, so this is what was read last: ${sum}` }; }
      problem = null;
      return { ok: true, said: sum };
    },
    [PODS_TAB_COMMANDS.add]: async () => {
      dialog = { kind: 'new' };
      if (o.newPod) { await o.newPod.open(); return { ok: true, said: 'New pod: say what you want it for. Claude picks it and shows the price; nothing starts until you say yes.' }; }
      return { ok: true, said: 'A new pod comes with a new tab: open one with Add tab. Nothing starts until you say yes.' }; },
    [PODS_TAB_COMMANDS.start]: (args) => act('start', args),
    [PODS_TAB_COMMANDS.stop]: (args) => act('stop', args),
    [PODS_TAB_COMMANDS.restart]: (args) => act('restart', args),
    [PODS_TAB_COMMANDS.remove]: (args) => act('remove', args),
    [PODS_TAB_COMMANDS.change]: async (args) => {
      const p = find(args);
      if ('no' in p) return { ok: false, code: 'invalid', said: p.no };
      if (!podActionsOf(p).includes('change')) return { ok: false, code: 'invalid', said: `${p.label} waits for a yes. Answer that first.` };
      opened = { tab: p.tab, pod: p.pod };
      const raw = args.diskGb ?? args.disk;
      if (raw === undefined || raw === '') { dialog = { kind: 'change', tab: p.tab, pod: p.pod }; return { ok: true, said: `${p.label}'s disk is ${p.diskGb} GB. How big should it be?` }; }
      const disk = Number(String(raw).replace(/[^0-9.]/g, ''));
      const r = await o.pods.change(p.tab, p.pod, { diskGb: disk });
      if (!r.ok && r.code === 'invalid') { dialog = { kind: 'change', tab: p.tab, pod: p.pod, problem: r.message }; return { ok: false, code: 'invalid', said: r.message }; }
      if (r.ok) dialog = null;
      return answered(r, p.label, 'Change', `${p.label}'s disk is now ${disk} GB.`);
    },
    [PODS_TAB_COMMANDS.ask]: async (args) => {
      const q = asks().find((x) => x.id === str(args.ask, 120)) ?? (args.ask ? undefined : asks()[0]);
      if (!q) return { ok: false, code: 'invalid', said: 'Nothing waits for your yes.' };
      dialog = { kind: 'ask', ask: q.id };
      return { ok: true, said: `${q.what} It waits for your yes.` };
    },
    [PODS_TAB_COMMANDS.yes]: async (args) => {
      const askId = str(args.ask, 120) || (dialog?.kind === 'ask' ? dialog.ask : '');
      const q = asks().find((x) => x.id === askId);
      if (!q) { dialog = null; return { ok: false, code: 'invalid', said: 'That was already answered, or never asked.' }; }
      const label = rowOf(q.tab, q.pod)?.label ?? q.pod;
      const r = await o.pods.yes(q.id);
      dialog = null;
      const done = q.op === 'delete' ? `${label} is deleted, its disk with it.` : q.op === 'change' ? `${label}'s disk is bigger now.` : `${label} is running.`;
      if (r.ok) { problem = null; return { ok: true, said: done }; }
      return fromNo(r, `${q.op === 'delete' ? 'Delete' : q.op === 'change' ? 'Change' : 'Start'} ${label}`);
    },
    [PODS_TAB_COMMANDS.no]: async (args) => {
      const askId = str(args.ask, 120) || (dialog?.kind === 'ask' ? dialog.ask : '');
      dialog = null;
      const q = asks().find((x) => x.id === askId);
      if (!q) return { ok: false, code: 'invalid', said: 'That was already answered, or never asked.' };
      const r = o.pods.no(q.id);
      return r.ok ? { ok: true, said: 'Nothing was done.' } : { ok: false, code: 'invalid', said: r.message };
    },
    [PODS_TAB_COMMANDS.close]: async (args) => {
      dialog = null;
      if (args.add === true && o.addTab) { await o.addTab(); return { ok: true, said: 'Add tab: pick what the new tab runs. Nothing starts until you say yes.' }; }
      return { ok: true, said: 'Closed. Anything that waits for your yes is still listed.' };
    },
  };

  /* ---------------------------------------------------------------- drawing */

  const podPresses = (p: PodsTabRow, where: string): Rec[] => {
    const args = { tab: p.tab, pod: p.pod };
    const rid = `${where}-${rowId(p)}`;
    const by: Record<string, Rec> = {
      start: a(`${rid}-start`, 'Start', PODS_TAB_COMMANDS.start, args, { icon: 'play', tone: 'primary', hint: `Start ${p.label}. You are shown the price per hour first; nothing starts until you say yes.` }),
      stop: a(`${rid}-stop`, 'Stop', PODS_TAB_COMMANDS.stop, args, { icon: 'stop', hint: `Stop ${p.label}. ${PODS_PLAIN.stop}` }),
      restart: a(`${rid}-restart`, 'Restart', PODS_TAB_COMMANDS.restart, args, { icon: 'refresh', hint: `Restart ${p.label}. ${PODS_PLAIN.restart}` }),
      change: a(`${rid}-change`, 'Change', PODS_TAB_COMMANDS.change, args, { icon: 'edit', hint: `Give ${p.label} a bigger disk. You are asked first.` }),
      remove: a(`${rid}-delete`, 'Delete', PODS_TAB_COMMANDS.remove, args, { icon: 'trash', tone: 'danger', hint: `Delete ${p.label}. You are told what will be lost and asked first.` }),
    };
    return podActionsOf(p).map((k) => by[k]!);
  };

  const logsOf = async (p: PodsTabRow): Promise<Block> => {
    if (!p.tabOpen) return { kind: 'text', id: `logs-${rowId(p)}`, tone: 'muted', text: 'Its tab is closed, so its log is not read. Open the tab again to read it.' };
    try {
      const r = await o.pods.for(p.plugin).logs(p.tab, p.pod, { lines: o.logLines ?? 20 });
      if (!r.ok) return { kind: 'state', id: `logs-${rowId(p)}`, state: 'away', title: 'The log could not be read', text: `${r.message} Try again in a minute.` };
      if (!r.lines.length) return { kind: 'text', id: `logs-${rowId(p)}`, tone: 'muted', text: 'Nothing written yet.' };
      return { kind: 'text', id: `logs-${rowId(p)}`, mono: true, text: r.lines.join('\n') };
    } catch (e) {
      return { kind: 'state', id: `logs-${rowId(p)}`, state: 'away', title: 'The log could not be read', text: `${str((e as Error)?.message ?? e)} Try again in a minute.` };
    }
  };

  const detailOf = async (p: PodsTabRow): Promise<Block[]> => {
    const rid = rowId(p);
    const blocks: Block[] = [
      { kind: 'facts', id: `facts-${rid}`, items: [
        { label: 'What it is for', value: p.purpose || p.label },
        { label: 'Tab', value: p.tabOpen ? p.tab : `${p.tab} (closed)` },
        { label: 'Plugin', value: p.plugin },
        { label: 'Where it stands', value: p.stateLabel, chip: { label: p.stateLabel, tone: stateTone(p.state) } },
        { label: 'Running for', value: runningFor(p.runningSeconds) },
        { label: 'Price per hour', value: p.pricePerHour > 0 ? money(p.pricePerHour) : 'Not known until it is made' },
        { label: 'Cost so far', value: money(p.spent) },
        { label: 'Its own disk', value: `${p.diskGb} GB` },
        { label: 'Stops by itself after', value: `${plural(p.idleMinutes, 'minute')} unused` },
        { label: 'Name on RunPod', value: p.runpodId ?? 'Not made yet' },
      ] },
      { kind: 'text', id: `plain-${rid}`, tone: 'muted', text: [PODS_PLAIN.plugin, PODS_PLAIN.perHour, PODS_PLAIN.spent, PODS_PLAIN.disk, PODS_PLAIN.idle, PODS_PLAIN.runpodId].join(' ') },
    ];
    if (p.reason) blocks.push({ kind: 'note', id: `why-${rid}`, tone: p.state === 'failed' ? 'danger' : '', title: 'Last thing that happened', text: p.reason });
    if (p.note || !p.tabOpen) blocks.push({ kind: 'note', id: `kept-${rid}`, tone: 'warning', title: 'Still costs a little', text: p.tabOpen ? p.note! : PODS_PLAIN.closed });
    const presses = podPresses(p, 'd');
    if (presses.length) blocks.push({ kind: 'actions', id: `act-${rid}`, items: [...presses, a(`d-${rid}-back`, 'Close details', PODS_TAB_COMMANDS.back, {}, { tone: 'quiet', hint: 'Back to every pod' })] });
    blocks.push({ kind: 'section', id: `log-${rid}`, title: 'Log', text: PODS_PLAIN.logs, blocks: [await logsOf(p)] });
    return blocks;
  };

  const askDialog = (q: PodsTabAsk): Rec => {
    const p = rowOf(q.tab, q.pod);
    const label = p?.label ?? q.pod;
    const del = q.op === 'delete';
    const change = q.op === 'change';
    const heading = del ? `Delete ${label}?` : change ? `Give ${label} a bigger disk?` : q.op === 'restart' ? `Start ${label} again?` : `Start ${label}?`;
    const blocks: Block[] = [];
    const facts: Rec[] = [];
    if (q.pricePerHour > 0) facts.push({ label: 'Price per hour', value: money(q.pricePerHour) });
    if (p) facts.push({ label: 'Cost so far', value: money(p.spent) }, { label: 'Its own disk', value: `${p.diskGb} GB` });
    if (facts.length) blocks.push({ kind: 'facts', id: 'ask-facts', items: facts });
    if (del) {
      blocks.push({ kind: 'note', id: 'ask-loses', tone: 'danger', title: 'What will be lost', text: `${q.loses ? `${q.loses} ` : ''}Its ${p?.diskGb ?? ''}${p ? ' GB ' : ''}disk and every file on it are wiped on RunPod. This cannot be undone.`.replace(/\s+/g, ' ') });
      blocks.push({ kind: 'text', id: 'ask-plain', tone: 'muted', text: `${PODS_PLAIN.remove} To keep the files and only stop paying for the computer, press No and use Stop instead.` });
    } else if (change) {
      blocks.push({ kind: 'text', id: 'ask-plain', tone: 'muted', text: `${PODS_PLAIN.change} ${PODS_PLAIN.disk}${q.loses ? ` ${q.loses}` : ''}` });
    } else {
      blocks.push({ kind: 'text', id: 'ask-plain', tone: 'muted', text: `${PODS_PLAIN.perHour} It keeps costing until it is stopped; ${PODS_PLAIN.idle.toLowerCase()}` });
    }
    const yesLabel = del ? 'Yes, delete it' : change ? 'Yes, make it bigger' : 'Yes, start it';
    return {
      id: 'pods-ask', title: heading, text: q.what, size: 'small', blocks,
      actions: [
        a('ask-no', del ? 'No, keep it' : 'No', PODS_TAB_COMMANDS.no, { ask: q.id }, { hint: 'Nothing is done' }),
        a('ask-yes', yesLabel, PODS_TAB_COMMANDS.yes, { ask: q.id }, { tone: del ? 'danger' : 'primary', hint: del ? 'Deletes the pod and its disk on RunPod' : q.pricePerHour > 0 ? `Starts paying ${money(q.pricePerHour)} an hour` : 'Does what is asked' }),
      ],
      close: a('ask-close', 'Not now', PODS_TAB_COMMANDS.close, {}, { hint: 'The question keeps waiting; nothing is done' }),
    };
  };

  const changeDialog = (d: { tab: string; pod: string; problem?: string }): Rec | null => {
    const p = rowOf(d.tab, d.pod);
    if (!p) return null;
    const blocks: Block[] = [
      { kind: 'text', id: 'change-plain', tone: 'muted', text: `${PODS_PLAIN.change} ${PODS_PLAIN.disk}` },
      { kind: 'form', id: 'change-form', label: 'A bigger disk', fields: [
        { id: 'disk', kind: 'number', label: 'Disk size in GB', arg: 'diskGb', value: p.diskGb + 10, required: true, hint: `It is ${p.diskGb} GB now. A bigger disk costs a little more every hour, even while the pod is stopped.` },
      ] },
    ];
    if (d.problem) blocks.push({ kind: 'note', id: 'change-problem', tone: 'danger', title: 'That size does not work', text: d.problem });
    return {
      id: 'pods-change', title: `Change ${p.label}`, text: 'You are shown what it costs and asked before anything changes.', size: 'small', blocks,
      actions: [
        a('change-cancel', 'Cancel', PODS_TAB_COMMANDS.close, {}, { hint: 'Nothing changes' }),
        a('change-go', 'Change the disk', PODS_TAB_COMMANDS.change, { tab: p.tab, pod: p.pod }, { tone: 'primary', fields: ['disk'], hint: 'Asks you first, with what it costs' }),
      ],
      close: a('change-close', 'Cancel', PODS_TAB_COMMANDS.close),
    };
  };

  const newDialog = (): Rec => ({
    id: 'pods-new', title: 'New pod', size: 'small',
    text: 'Every pod belongs to a tab. Open a new tab and its pod is ready to start; you are shown the price per hour and asked before it starts.',
    blocks: [{ kind: 'text', id: 'new-plain', tone: 'muted', text: PODS_PLAIN.pod }],
    actions: [
      a('new-cancel', 'Cancel', PODS_TAB_COMMANDS.close),
      a('new-add', 'Add tab', PODS_TAB_COMMANDS.close, { add: true }, { tone: 'primary', hint: 'Pick what the new tab runs' }),
    ],
    close: a('new-close', 'Cancel', PODS_TAB_COMMANDS.close),
  });

  async function view(args: { width?: number } = {}): Promise<{ blocks: Block[]; dialog: Rec | null }> {
    const narrow = isNarrow(args.width);
    const ov = rows();
    const waiting = asks();
    if (opened && !rowOf(opened.tab, opened.pod)) opened = null;

    const blocks: Block[] = [
      { kind: 'head', id: 'pods-head', title: 'Pods', text: PODS_PLAIN.pod },
      { kind: 'toolbar', id: 'pods-tools', label: 'Pods', groups: [{ label: 'Pods', items: [
        a('new', 'New pod', PODS_TAB_COMMANDS.add, {}, { icon: 'plus', tone: 'primary', hint: 'Make a new pod: it comes with a new tab' }),
        a('refresh', 'Check again', PODS_TAB_COMMANDS.refresh, {}, { icon: 'refresh', hint: 'Read where every pod stands on RunPod', say: true }),
      ] }] },
      { kind: 'facts', id: 'pods-totals', items: [
        { label: 'Running now', value: `${ov.running} of ${ov.pods.length}` },
        { label: 'Per hour now', value: money(ov.perHourNow) },
        { label: 'Cost so far', value: money(ov.spent) },
      ] },
    ];
    if (problem) blocks.push({ kind: 'note', id: 'pods-problem', tone: 'warning', title: problem.title, text: problem.text, actions: [a('problem-again', 'Check again', PODS_TAB_COMMANDS.refresh, {}, { hint: 'Ask RunPod again' })] });

    if (waiting.length) {
      blocks.push({ kind: 'section', id: 'pods-waiting', title: 'Waiting for your yes', text: PODS_PLAIN.waiting, badge: waiting.length, blocks: waiting.map((q) => ({
        kind: 'note', id: `wait-${slug(q.id)}`, tone: 'warning', title: rowOf(q.tab, q.pod)?.label ?? q.pod,
        text: `${q.what}${q.pricePerHour > 0 ? ` ${money(q.pricePerHour)} an hour.` : ''}`,
        actions: [a(`wait-${slug(q.id)}-look`, 'Look at it', PODS_TAB_COMMANDS.ask, { ask: q.id }, { tone: 'primary', hint: 'Shows what it costs, or what will be lost, with Yes and No' })],
      })) });
    }

    const columns = narrow
      ? [{ id: 'name', label: 'Pod', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'cost', label: 'Cost', size: 'narrow', align: 'end' }]
      : [{ id: 'name', label: 'Pod', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'time', label: 'Running for', size: 'narrow' }, { id: 'hour', label: 'Per hour', size: 'narrow', align: 'end' }, { id: 'spent', label: 'Cost so far', size: 'narrow', align: 'end' }];
    const gridRows: Rec[] = [];
    for (const p of ov.pods) {
      const isOpen = !!opened && opened.tab === p.tab && opened.pod === p.pod;
      const chip = { label: p.stateLabel, tone: stateTone(p.state), ...(stateAnim(p.state) ? { anim: stateAnim(p.state) } : {}) };
      const name = { text: p.label, sub: `${p.purpose || p.plugin}${p.tabOpen ? '' : ' · tab closed'}` };
      const cells = narrow
        ? [name, { chip, sub: runningFor(p.runningSeconds) }, { text: `${money(p.pricePerHour)}/h`, sub: `${money(p.spent)} so far` }]
        : [name, { chip }, { text: runningFor(p.runningSeconds) }, { text: money(p.pricePerHour) }, { text: money(p.spent) }];
      gridRows.push({
        id: rowId(p), cells, open: isOpen, selected: isOpen,
        ...(stateAnim(p.state) ? { anim: stateAnim(p.state) } : {}),
        action: a(`open-${rowId(p)}`, isOpen ? `Close ${p.label}` : `Open ${p.label}`, PODS_TAB_COMMANDS.details, { tab: p.tab, pod: p.pod, toggle: true }, { hint: `${p.label}: details and log` }),
        menu: [
          a(`m-${rowId(p)}-open`, 'Details and log', PODS_TAB_COMMANDS.details, { tab: p.tab, pod: p.pod }),
          ...podPresses(p, 'm'),
        ],
        ...(isOpen ? { detail: await detailOf(p) } : {}),
      });
    }
    blocks.push({
      kind: 'grid', id: 'pods', label: 'Every pod', columns, rows: gridRows, count: plural(ov.pods.length, 'pod'),
      empty: { kind: 'state', id: 'pods-none', state: 'empty', title: 'No pods yet', text: 'A pod comes with a tab. Add a tab and its pod shows here; nothing starts until you say yes.', actions: [a('none-add', 'Add tab', 'tab.adding', {}, { tone: 'primary', hint: 'Pick what the new tab runs' })] },
    });
    if (ov.pods.some((p) => p.note || !p.tabOpen)) blocks.push({ kind: 'text', id: 'pods-kept', tone: 'muted', text: `${PODS_PLAIN.stop} ${PODS_PLAIN.remove}` });

    let d: Rec | null = null;
    if (dialog?.kind === 'ask') { const ask = dialog.ask; const q = waiting.find((x) => x.id === ask); d = q ? askDialog(q) : null; if (!q) dialog = null; }
    else if (dialog?.kind === 'change') { d = changeDialog(dialog); if (!d) dialog = null; }
    else if (dialog?.kind === 'new') { d = o.newPod ? await o.newPod.dialog() : newDialog(); if (!d) dialog = null; }
    return { blocks, dialog: d };
  }

  return {
    view,
    async run(command, args = {}) {
      if (o.newPod && isNewPodCommand(command)) {
        // the New pod dialog's presses: it stays up until it says it is closed
        const r = await o.newPod.run(command, args as Rec);
        dialog = o.newPod.isOpen() ? { kind: 'new' } : (dialog?.kind === 'new' ? null : dialog);
        return r;
      }
      const fn = commands[command];
      if (!fn) return { ok: false, code: 'not_available', said: `The Pods tab has no "${command}".` };
      try { return await fn(args as Rec); } catch (e) {
        problem = { title: 'RunPod is not answering', text: `${str((e as Error)?.message ?? e)} Nothing else changed; try again in a minute.` };
        return { ok: false, code: 'failed', said: problem.text };
      }
    },
  };
}

/**
 * The tab's screen, drawn through the shell: `runpod.pods.view` answers the blocks and the dialog (index.ts runs
 * it on the app's pod manager). The shell not answering is a state on the tab, never a broken app.
 */
export const screen: BuiltinScreen = async ({ run, width }) => {
  const r: Rec = await run(`${APP}.${PODS_TAB_COMMANDS.view}`, width ? { width } : {}).catch((e) => ({ ok: false, message: String((e as Error)?.message ?? e) }));
  if (!r.ok || !Array.isArray(r.blocks)) {
    return [{ kind: 'state', id: 'pods-away', state: 'away', title: 'The pods could not be read', text: `${str(r.message) || 'RunPod did not answer.'} Your pods are not touched. Show the tab again in a moment.`,
      actions: [{ id: 'pods-again', label: 'Try again', command: `${APP}.tab.show`, args: { tab: 'pods' }, address: `view:amberx-desktop/panel:${APP}/tab:pods/button:pods-again`, tone: 'primary' }] }];
  }
  return { blocks: r.blocks as Block[], dialog: (r.dialog as Rec | null) ?? null };
};
