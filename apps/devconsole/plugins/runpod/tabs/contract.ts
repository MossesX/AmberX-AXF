/**
 * runpod-tab@1: the contract that makes a tab of the RunPod app a plugin.
 *
 * Brett, Dec 31 2026: "I want to be able to open as many tabs as I want. Each tab will have a RunPod that runs a
 * different program, a different function." "The tabs will be plugins."
 *
 * A tab plugin is an AmberX plugin like any other (amberx-plugin@1, framework/core/AMBERX-PLUGIN-CONTRACT.md): one
 * folder, `plugin.json`, `index.ts`. There is no second plugin system. What makes it a tab is four commands of its
 * own (`TAB_COMMANDS`), which the app runs through the shell:
 *
 *   tab          answers `{ manifest }`, its tab manifest (`TabManifest`): what each of its pods needs (GPU or CPU, memory, disk,
 *                template, ports) and how long a pod may sit idle before it stops. One pod, several or none.
 *   tab.screen   answers the page of one open tab (page@1): the plugin brings its own screen
 *   tab.open     a tab of it was opened; it is given the tab's id and its key to the pods (below)
 *   tab.close    that tab was closed
 *
 * The plugin's `plugin.json` cannot hold the tab manifest (the shell's contract refuses a key it does not name), so
 * the manifest is data its `tab` command answers. It is checked here (`tabManifestProblems`) before a plugin is
 * listed under Add tab; a bad one is refused with plain reasons.
 *
 * Pods. No plugin talks to RunPod by itself and none holds the RunPod key. The app does the shared part for all of
 * them (`TabPods`): start, stop, price, time, logs, stopping an idle pod, and asking Brett for the yes. A plugin is
 * handed a `PodBroker`, which reaches ITS OWN pods only: a pod of another plugin answers exactly as a pod that does
 * not exist. Only data crosses between plugins, so the broker is handed over as a key: `tab.open` gives the plugin
 * a key, and every broker call is a command of the app (`APP_COMMANDS`) given that key (`createBrokerDoor` is the
 * app's side, `brokerOverBus` the plugin's). The key opens that plugin's pods and nothing else.
 *
 * The real `TabPods` is a later step's, built on the RunPod service of this app. `createMadeUpPods` here is a
 * made-up one, for tests: it never reaches RunPod.
 *
 * Pure: no DOM, no file system, nothing stored. It imports nothing.
 */

export const TAB_FRAME = 'runpod-tab@1';
/** The app the tabs are in: the owner of the commands a tab plugin runs. */
export const APP_ID = 'runpod';

/** The commands (local ids) every tab plugin has. The app runs them as `<plugin id>.<id>`. */
export const TAB_COMMANDS = Object.freeze({ manifest: 'tab', screen: 'tab.screen', open: 'tab.open', close: 'tab.close' } as const);
/** The commands (local ids) of the app a tab plugin runs, as `runpod.<id>`. */
export const APP_COMMANDS = Object.freeze({
  /** open a new tab of a plugin: `{ plugin }` */
  addTab: 'tab.add',
  /** the broker's calls: each is given `{ key, tab?, pod?, lines? }` and answers `{ answer }` */
  list: 'pod.list', start: 'pod.start', stop: 'pod.stop', price: 'pod.price', time: 'pod.time', logs: 'pod.logs', used: 'pod.used',
} as const);
export type BrokerCall = 'list' | 'start' | 'stop' | 'price' | 'time' | 'logs' | 'used';
export const BROKER_CALLS: readonly BrokerCall[] = Object.freeze(['list', 'start', 'stop', 'price', 'time', 'logs', 'used']);

/** What a pod runs on. */
export const POD_COMPUTE = Object.freeze(['gpu', 'cpu'] as const);
export type PodCompute = (typeof POD_COMPUTE)[number];
/** How a port of a pod is reached. */
export const PORT_KINDS = Object.freeze(['http', 'tcp'] as const);
export type PortKind = (typeof PORT_KINDS)[number];

/** The ranges a manifest has to stay in. There is no limit on how many tabs or plugins there are. */
export const TAB_LIMITS = Object.freeze({
  /** pods one tab may ask for */
  pods: 8,
  gpus: { min: 1, max: 8 },
  gpuMemoryGb: { min: 1, max: 192 },
  cores: { min: 1, max: 256 },
  memoryGb: { min: 1, max: 2048 },
  diskGb: { min: 1, max: 4096 },
  ports: 20,
  /** minutes a pod may sit idle before the app stops it: always a number, a pod is never left running for good */
  idleMinutes: { min: 1, max: 1440 },
  logLines: { default: 200, max: 2000 },
});

/* ================================================================== the tab manifest */

export interface TabPodPort {
  port: number;
  kind: PortKind;
  /** what is behind it, in plain words */
  label?: string;
}

/** What one pod of a tab needs. */
export interface TabPodNeeds {
  /** its id inside the plugin (lower case letters, digits and dashes) */
  id: string;
  /** its plain name */
  label: string;
  compute: PodCompute;
  /** GPU pods: how many GPUs (1 when not said) */
  gpus?: number;
  /** GPU pods: the least graphics memory each GPU has, in GB */
  gpuMemoryGb?: number;
  /** the least CPU cores */
  cores?: number;
  /** the least memory, in GB */
  memoryGb: number;
  /** the disk, in GB */
  diskGb: number;
  /** the RunPod template (or image) it starts from */
  template: string;
  ports?: TabPodPort[];
  /** minutes it may sit idle before it stops; none = the manifest's `idleMinutes` */
  idleMinutes?: number;
}

/** What a tab plugin's `tab` command answers, as `{ manifest }`. */
export interface TabManifest {
  $axf: typeof TAB_FRAME;
  /** the plugin's id: the one that was asked */
  plugin: string;
  /** its name under Add tab, and on the tab */
  label: string;
  description?: string;
  icon?: string;
  /** its pods: one, several or none */
  pods: TabPodNeeds[];
  /** minutes a pod of it may sit idle before it stops, for the pods that do not say their own */
  idleMinutes?: number;
  /** the command (local id) that answers a tab's page */
  screen: string;
}

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const COMMAND_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const MANIFEST_KEYS = ['$axf', 'plugin', 'label', 'description', 'icon', 'pods', 'idleMinutes', 'screen'];
const POD_KEYS = ['id', 'label', 'compute', 'gpus', 'gpuMemoryGb', 'cores', 'memoryGb', 'diskGb', 'template', 'ports', 'idleMinutes'];
const PORT_KEYS = ['port', 'kind', 'label'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isWords = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const inRange = (v: unknown, r: { min: number; max: number }): v is number => isWhole(v) && v >= r.min && v <= r.max;

/**
 * What is wrong with a tab manifest, in plain words (empty = nothing). `plugin` is the id of the plugin that
 * answered it: a manifest may not say it is another's. Pure.
 */
export function tabManifestProblems(raw: unknown, o: { plugin?: string } = {}): string[] {
  if (!isObj(raw)) return ['It did not answer a tab manifest: the answer is an object that says what its pods need.'];
  const out: string[] = [];
  if (raw.$axf !== TAB_FRAME) out.push(`It does not say it is a tab manifest: "$axf" is "${TAB_FRAME}".`);
  for (const k of Object.keys(raw)) if (!MANIFEST_KEYS.includes(k)) out.push(`"${k}" is not part of a tab manifest; it holds only: ${MANIFEST_KEYS.join(', ')}.`);
  if (typeof raw.plugin !== 'string' || !ID_RE.test(raw.plugin) || raw.plugin === APP_ID) out.push('"plugin" is the id of the plugin: lower case letters, digits and dashes.');
  else if (o.plugin !== undefined && raw.plugin !== o.plugin) out.push(`It says it is "${raw.plugin}", but "${o.plugin}" answered: a plugin names itself only.`);
  if (!isWords(raw.label)) out.push('It has no name: "label" is what Add tab shows.');
  for (const k of ['description', 'icon'] as const) if (raw[k] !== undefined && !isWords(raw[k])) out.push(`"${k}" is words.`);
  if (typeof raw.screen !== 'string' || !COMMAND_RE.test(raw.screen)) out.push(`It brings no screen: "screen" names its command that answers a tab's page ("${TAB_COMMANDS.screen}").`);
  const idle = TAB_LIMITS.idleMinutes;
  const idleSaid = raw.idleMinutes !== undefined;
  if (idleSaid && !inRange(raw.idleMinutes, idle)) out.push(`"idleMinutes" is a whole number of minutes from ${idle.min} to ${idle.max}.`);
  if (!Array.isArray(raw.pods)) { out.push('"pods" is the list of its pods (an empty list when it needs none).'); return out; }
  if (raw.pods.length > TAB_LIMITS.pods) out.push(`A tab asks for ${TAB_LIMITS.pods} pods at most (${raw.pods.length} here).`);
  const ids = new Set<string>();
  raw.pods.forEach((p, i) => {
    const at = `Pod ${i + 1}`;
    if (!isObj(p)) { out.push(`${at} is not written out: a pod says what it needs ({ id, label, compute, memoryGb, diskGb, template }).`); return; }
    const name = typeof p.id === 'string' && ID_RE.test(p.id) ? `Pod "${p.id}"` : at;
    for (const k of Object.keys(p)) if (!POD_KEYS.includes(k)) out.push(`${name}: "${k}" is not something a pod can ask for; a pod holds only: ${POD_KEYS.join(', ')}.`);
    if (typeof p.id !== 'string' || !ID_RE.test(p.id)) out.push(`${at} has no id: lower case letters, digits and dashes.`);
    else if (ids.has(p.id)) out.push(`${name} is there twice.`);
    else ids.add(p.id);
    if (!isWords(p.label)) out.push(`${name} has no plain name ("label").`);
    const gpu = p.compute === 'gpu';
    if (!(POD_COMPUTE as readonly unknown[]).includes(p.compute)) out.push(`${name} does not say what it runs on: "compute" is gpu or cpu.`);
    if (p.gpus !== undefined && (!gpu || !inRange(p.gpus, TAB_LIMITS.gpus))) out.push(gpu ? `${name}: "gpus" is a whole number from ${TAB_LIMITS.gpus.min} to ${TAB_LIMITS.gpus.max}.` : `${name} runs on CPU and asks for GPUs: take "gpus" out, or say "compute" is gpu.`);
    if (p.gpuMemoryGb !== undefined && (!gpu || !inRange(p.gpuMemoryGb, TAB_LIMITS.gpuMemoryGb))) out.push(gpu ? `${name}: "gpuMemoryGb" is a whole number of GB from ${TAB_LIMITS.gpuMemoryGb.min} to ${TAB_LIMITS.gpuMemoryGb.max}.` : `${name} runs on CPU and asks for graphics memory: take "gpuMemoryGb" out, or say "compute" is gpu.`);
    if (p.cores !== undefined && !inRange(p.cores, TAB_LIMITS.cores)) out.push(`${name}: "cores" is a whole number from ${TAB_LIMITS.cores.min} to ${TAB_LIMITS.cores.max}.`);
    if (!inRange(p.memoryGb, TAB_LIMITS.memoryGb)) out.push(`${name} does not say how much memory it needs: "memoryGb" is a whole number of GB from ${TAB_LIMITS.memoryGb.min} to ${TAB_LIMITS.memoryGb.max}.`);
    if (!inRange(p.diskGb, TAB_LIMITS.diskGb)) out.push(`${name} does not say how much disk it needs: "diskGb" is a whole number of GB from ${TAB_LIMITS.diskGb.min} to ${TAB_LIMITS.diskGb.max}.`);
    if (!isWords(p.template)) out.push(`${name} does not say what it starts from: "template" names its RunPod template.`);
    if (p.idleMinutes !== undefined && !inRange(p.idleMinutes, idle)) out.push(`${name}: "idleMinutes" is a whole number of minutes from ${idle.min} to ${idle.max}.`);
    else if (p.idleMinutes === undefined && !idleSaid) out.push(`${name} does not say how long it may sit idle before it stops: give it "idleMinutes", or give the manifest one for all its pods.`);
    if (p.ports !== undefined) {
      if (!Array.isArray(p.ports)) out.push(`${name}: "ports" is a list of ports ({ port, kind }).`);
      else {
        if (p.ports.length > TAB_LIMITS.ports) out.push(`${name} opens ${TAB_LIMITS.ports} ports at most (${p.ports.length} here).`);
        const seen = new Set<number>();
        p.ports.forEach((port, n) => {
          if (!isObj(port)) { out.push(`${name}, port ${n + 1}: a port is written out ({ port, kind }).`); return; }
          for (const k of Object.keys(port)) if (!PORT_KEYS.includes(k)) out.push(`${name}, port ${n + 1}: "${k}" is not part of a port; it holds only: ${PORT_KEYS.join(', ')}.`);
          if (!isWhole(port.port) || port.port < 1 || port.port > 65535) out.push(`${name}, port ${n + 1}: "port" is a whole number from 1 to 65535.`);
          else if (seen.has(port.port)) out.push(`${name} names port ${port.port} twice.`);
          else seen.add(port.port);
          if (!(PORT_KINDS as readonly unknown[]).includes(port.kind)) out.push(`${name}, port ${n + 1}: "kind" is http or tcp.`);
          if (port.label !== undefined && !isWords(port.label)) out.push(`${name}, port ${n + 1}: "label" is words.`);
        });
      }
    }
  });
  return out;
}

/** A checked manifest as the app keeps it: trimmed, every pod with its own idle time, its GPU count and its ports. Pure. */
export function normalizeTabManifest(raw: TabManifest): TabManifest {
  return {
    $axf: TAB_FRAME, plugin: raw.plugin, label: raw.label.trim(),
    ...(raw.description ? { description: raw.description.trim() } : {}), ...(raw.icon ? { icon: raw.icon.trim() } : {}),
    pods: raw.pods.map((p) => ({
      id: p.id, label: p.label.trim(), compute: p.compute,
      ...(p.compute === 'gpu' ? { gpus: p.gpus ?? 1, ...(p.gpuMemoryGb !== undefined ? { gpuMemoryGb: p.gpuMemoryGb } : {}) } : {}),
      ...(p.cores !== undefined ? { cores: p.cores } : {}),
      memoryGb: p.memoryGb, diskGb: p.diskGb, template: p.template.trim(),
      ports: (p.ports ?? []).map((x) => ({ port: x.port, kind: x.kind, ...(x.label ? { label: x.label.trim() } : {}) })),
      idleMinutes: p.idleMinutes ?? raw.idleMinutes!,
    })),
    ...(raw.idleMinutes !== undefined ? { idleMinutes: raw.idleMinutes } : {}),
    screen: raw.screen,
  };
}

/** What a pod needs, in one plain line: "GPU, 24 GB graphics memory, 32 GB memory, 40 GB disk". Pure. */
export function podNeedsLine(p: TabPodNeeds): string {
  const parts = [p.compute === 'gpu' ? ((p.gpus ?? 1) > 1 ? `${p.gpus} GPUs` : 'GPU') : 'CPU'];
  if (p.compute === 'gpu' && p.gpuMemoryGb !== undefined) parts.push(`${p.gpuMemoryGb} GB graphics memory`);
  if (p.cores !== undefined) parts.push(`${p.cores} core${p.cores === 1 ? '' : 's'}`);
  parts.push(`${p.memoryGb} GB memory`, `${p.diskGb} GB disk`);
  return parts.join(', ');
}

/** What a tab of this plugin needs, in one plain line, for Add tab. Pure. */
export function tabNeedsLine(m: Pick<TabManifest, 'pods'>): string {
  if (!m.pods.length) return 'No pod';
  if (m.pods.length === 1) return `1 pod: ${podNeedsLine(m.pods[0]!)}`;
  return `${m.pods.length} pods: ${m.pods.map((p) => `${p.label} (${podNeedsLine(p)})`).join('; ')}`;
}

/**
 * What is wrong with a plugin's `plugin.json` as a tab plugin (empty = nothing): it has to name the four tab
 * commands. The shell's own contract checks the rest of it. Pure.
 */
export function tabPluginProblems(pluginManifest: unknown): string[] {
  if (!isObj(pluginManifest)) return ['plugin.json is not a manifest.'];
  const ids = new Set((Array.isArray(pluginManifest.commands) ? pluginManifest.commands : []).map((c) => (isObj(c) && typeof c.id === 'string' ? c.id : '')));
  const what: Record<string, string> = { [TAB_COMMANDS.manifest]: 'answers what its pods need', [TAB_COMMANDS.screen]: 'answers the page of a tab', [TAB_COMMANDS.open]: 'is told a tab of it was opened', [TAB_COMMANDS.close]: 'is told a tab of it was closed' };
  return Object.values(TAB_COMMANDS).filter((id) => !ids.has(id)).map((id) => `plugin.json has no "${id}" command: a tab plugin ${what[id]} with it.`);
}

/* ================================================================== the pods a plugin is handed */

/** Where a pod stands. `waiting` = Brett has not said yes yet. */
export const POD_STATES = Object.freeze(['stopped', 'waiting', 'starting', 'running', 'stopping', 'failed'] as const);
export type PodState = (typeof POD_STATES)[number];
/** The word for each state: a status is a word, never a color alone. */
export const POD_STATE_WORDS: Readonly<Record<PodState, string>> = Object.freeze({ stopped: 'Stopped', waiting: 'Waiting for a yes', starting: 'Starting', running: 'Running', stopping: 'Stopping', failed: 'Failed' });

/** One pod, as its own plugin sees it. Data only. */
export interface PodView {
  /** the tab it belongs to */
  tab: string;
  /** its id in the plugin's manifest */
  pod: string;
  label: string;
  state: PodState;
  /** the state as a word */
  stateLabel: string;
  /** US dollars an hour while it runs */
  pricePerHour: number;
  /** when it started (ISO), while it runs */
  startedAt?: string;
  /** why it stopped or failed, in plain words */
  reason?: string;
}

/** What Brett is asked before a pod starts. Only he answers it: a plugin cannot. */
export interface PodAsk { id: string; tab: string; pod: string; what: string; pricePerHour: number }

export const BROKER_CODES = Object.freeze(['not_found', 'needs_yes', 'refused', 'not_available', 'invalid'] as const);
export type BrokerCode = (typeof BROKER_CODES)[number];
export interface BrokerNo { ok: false; code: BrokerCode; message: string; ask?: PodAsk }
export type BrokerAnswer<T> = ({ ok: true } & T) | BrokerNo;

export interface PodPrice { pricePerHour: number; /** US dollars spent since it started */ spent: number; currency: 'USD' }
export interface PodTime {
  startedAt: string | null;
  runningSeconds: number;
  /** seconds since it was last used */
  idleSeconds: number;
  /** minutes it may sit idle before it stops */
  idleMinutes: number;
  /** seconds until the app stops it if nobody uses it; null while it is not running */
  stopsInSeconds: number | null;
}

/**
 * What a tab plugin is handed: its own pods, and nothing else. Every call is about a pod of one of ITS tabs; a tab
 * or pod of another plugin answers `not_found`, exactly as one that does not exist. It holds no RunPod key and
 * cannot say yes for Brett.
 */
export interface PodBroker {
  /** every pod of its own tabs */
  list(): Promise<PodView[]>;
  /** ask for a pod to start. Until Brett says yes it answers `needs_yes` with what he is asked. */
  start(tab: string, pod: string): Promise<BrokerAnswer<{ pod: PodView }>>;
  stop(tab: string, pod: string): Promise<BrokerAnswer<{ pod: PodView }>>;
  price(tab: string, pod: string): Promise<BrokerAnswer<PodPrice>>;
  time(tab: string, pod: string): Promise<BrokerAnswer<PodTime>>;
  logs(tab: string, pod: string, o?: { lines?: number }): Promise<BrokerAnswer<{ lines: string[] }>>;
  /** say the pod was just used, so its idle time starts again */
  used(tab: string, pod: string): Promise<BrokerAnswer<{ pod: PodView }>>;
}

/** A pod as the app sees it: with the plugin it belongs to. */
export type AppPodView = PodView & { plugin: string };

/**
 * The app's side: the shared part it does for every tab plugin. The real one is a later step's, on the RunPod
 * service; `createMadeUpPods` is the made-up one.
 */
export interface TabPods {
  /** a tab was opened: its pods are known from now on, and none is started */
  open(plugin: string, tab: string, manifest: TabManifest): BrokerAnswer<{ pods: AppPodView[] }>;
  /** a tab is closed. While a pod of it still runs it is refused, naming the pods, unless `stop` says to stop them. */
  close(tab: string, o?: { stop?: boolean }): Promise<BrokerAnswer<{ stopped: AppPodView[] }>>;
  /** the broker one plugin is handed: its own pods only */
  for(plugin: string): PodBroker;
  /** every pod of every tab: the app's own view, never a plugin's */
  all(): AppPodView[];
  /** what waits for Brett's yes */
  asks(): PodAsk[];
  /** Brett said yes to one ask: the pod starts. A yes is used once. */
  yes(ask: string): Promise<BrokerAnswer<{ pod: AppPodView }>>;
  /** Brett said no: nothing starts */
  no(ask: string): BrokerAnswer<{ pod: AppPodView }>;
  /** stop every pod that sat idle longer than it may; answers the ones it stopped */
  sweep(): Promise<AppPodView[]>;
}

const no = (code: BrokerCode, message: string, ask?: PodAsk): BrokerNo => ({ ok: false, code, message, ...(ask ? { ask } : {}) });
const NOT_FOUND = 'There is no such pod in your tabs.';
const money = (n: number) => `$${n.toFixed(2)}`;

/* ================================================================== the key: how a broker crosses between plugins */

/** The app's side of the key. It names no plugin to a caller: a key that opens nothing answers `refused`. */
export interface BrokerDoor {
  /** the key of one plugin, made once; the app gives it to that plugin in `tab.open` and to nobody else */
  keyFor(plugin: string): string;
  /** take a plugin's key away (it was uninstalled): the old key opens nothing */
  forget(plugin: string): void;
  /** answer one broker call (`BrokerCall`) given what the command was given: `{ key, tab?, pod?, lines? }` */
  run(call: string, args: Record<string, unknown>): Promise<BrokerAnswer<Record<string, unknown>>>;
}

/** The app's door to the pods: it turns a key into the broker of the one plugin the key was made for. */
export function createBrokerDoor(pods: Pick<TabPods, 'for'>, o: { makeKey?: () => string } = {}): BrokerDoor {
  const makeKey = o.makeKey ?? (() => (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.() ?? '');
  const byPlugin = new Map<string, string>();
  const byKey = new Map<string, string>();
  return {
    keyFor(plugin) {
      if (!ID_RE.test(plugin)) throw new Error(`"${plugin}" is not a plugin id`);
      let key = byPlugin.get(plugin);
      if (!key) {
        key = makeKey();
        if (!key || byKey.has(key)) throw new Error('a key could not be made');
        byPlugin.set(plugin, key);
        byKey.set(key, plugin);
      }
      return key;
    },
    forget(plugin) {
      const key = byPlugin.get(plugin);
      if (key) byKey.delete(key);
      byPlugin.delete(plugin);
    },
    async run(call, args) {
      const plugin = typeof args.key === 'string' ? byKey.get(args.key) : undefined;
      if (!plugin) return no('refused', 'That key opens no pods.');
      if (!(BROKER_CALLS as readonly string[]).includes(call)) return no('invalid', `"${call}" is not something a pod can be asked.`);
      const b = pods.for(plugin);
      if (call === 'list') return { ok: true, pods: await b.list() };
      const tab = typeof args.tab === 'string' ? args.tab : '';
      const pod = typeof args.pod === 'string' ? args.pod : '';
      if (!tab || !pod) return no('invalid', 'Say which tab and which pod.');
      if (call === 'logs') return b.logs(tab, pod, typeof args.lines === 'number' ? { lines: args.lines } : {});
      return b[call as Exclude<BrokerCall, 'list' | 'logs'>](tab, pod);
    },
  };
}

/** What runs a command through the shell (`ctx.run`). */
export type BusRun = (command: string, args?: Record<string, unknown>) => Promise<{ ok: boolean; [k: string]: unknown }>;

/**
 * The plugin's side of the key: a `PodBroker` that asks the app through the shell. A tab plugin cannot import this
 * file (a plugin imports nothing from outside its folder), so the template carries the same few lines.
 */
export function brokerOverBus(run: BusRun, key: string): PodBroker {
  const ask = async (call: BrokerCall, more: Record<string, unknown> = {}): Promise<BrokerAnswer<Record<string, unknown>>> => {
    const r = await run(`${APP_ID}.${APP_COMMANDS[call]}`, { key, ...more });
    if (!r.ok) return no('not_available', typeof r.message === 'string' ? r.message : 'RunPod is not available.');
    return isObj(r.answer) ? (r.answer as BrokerAnswer<Record<string, unknown>>) : no('not_available', 'RunPod did not answer.');
  };
  const one = <T>(call: BrokerCall) => (tab: string, pod: string, o: { lines?: number } = {}) => ask(call, { tab, pod, ...(o.lines !== undefined ? { lines: o.lines } : {}) }) as Promise<BrokerAnswer<T>>;
  return {
    list: async () => { const r = await ask('list'); return r.ok && Array.isArray(r.pods) ? (r.pods as PodView[]) : []; },
    start: one('start'), stop: one('stop'), price: one('price'), time: one('time'), logs: one('logs'), used: one('used'),
  };
}

/* ================================================================== a made-up TabPods, for tests */

export interface MadeUpPods extends TabPods {
  /** how many times a pod was really started and stopped (made up: nothing reaches RunPod) */
  calls(): { started: string[]; stopped: string[] };
}

/**
 * A made-up `TabPods`: every rule of the real one (own pods only, a yes before a start, idle stop, price and time),
 * and no RunPod behind it. `now` is the clock in milliseconds; `price` the made-up price of a pod an hour.
 */
export function createMadeUpPods(o: { now?: () => number; price?: (needs: TabPodNeeds) => number } = {}): MadeUpPods {
  const now = o.now ?? (() => Date.now());
  const priceOf = o.price ?? ((n: TabPodNeeds) => (n.compute === 'gpu' ? 0.5 * (n.gpus ?? 1) : 0.1));
  interface Rec { plugin: string; tab: string; needs: TabPodNeeds; state: PodState; startedAt: number | null; usedAt: number | null; reason?: string; log: string[] }
  const tabs = new Map<string, { plugin: string; pods: Map<string, Rec> }>();
  const asked = new Map<string, Rec>();
  const started: string[] = [];
  const stopped: string[] = [];
  let n = 0;

  const view = (r: Rec): AppPodView => ({
    plugin: r.plugin, tab: r.tab, pod: r.needs.id, label: r.needs.label, state: r.state, stateLabel: POD_STATE_WORDS[r.state], pricePerHour: priceOf(r.needs),
    ...(r.startedAt !== null ? { startedAt: new Date(r.startedAt).toISOString() } : {}), ...(r.reason ? { reason: r.reason } : {}),
  });
  /** what a plugin is shown: the pod without the app's own fields */
  const own = (r: Rec): PodView => { const { plugin: _p, ...rest } = view(r); return rest; };
  const said = (r: Rec, line: string) => { r.log.push(`${new Date(now()).toISOString()} ${line}`); };
  const askOf = (r: Rec): PodAsk | undefined => { for (const [id, x] of asked) if (x === r) return { id, tab: r.tab, pod: r.needs.id, what: `Start ${r.needs.label} (${podNeedsLine(r.needs)})`, pricePerHour: priceOf(r.needs) }; return undefined; };
  const halt = (r: Rec, reason: string) => {
    for (const [id, x] of asked) if (x === r) asked.delete(id);
    if (r.state === 'running' || r.state === 'starting') stopped.push(`${r.tab}/${r.needs.id}`);
    r.state = 'stopped'; r.startedAt = null; r.usedAt = null; r.reason = reason;
    said(r, reason);
  };
  /** a pod of one plugin's own tab; anything else is not there, whoever it belongs to */
  const find = (plugin: string, tab: string, pod: string): Rec | null => {
    const t = tabs.get(tab);
    return t && t.plugin === plugin ? t.pods.get(pod) ?? null : null;
  };

  const brokerFor = (plugin: string): PodBroker => ({
    list: async () => [...tabs.values()].filter((t) => t.plugin === plugin).flatMap((t) => [...t.pods.values()].map(own)),
    start: async (tab, pod) => {
      const r = find(plugin, tab, pod);
      if (!r) return no('not_found', NOT_FOUND);
      if (r.state === 'running' || r.state === 'starting') return { ok: true, pod: own(r) };
      let ask = askOf(r);
      if (!ask) {
        asked.set(`ask-${++n}`, r);
        r.state = 'waiting';
        delete r.reason;
        ask = askOf(r)!;
        said(r, `Asked to start, ${money(ask.pricePerHour)} an hour: waiting for a yes`);
      }
      return no('needs_yes', `${ask.what} costs ${money(ask.pricePerHour)} an hour. It starts when Brett says yes.`, ask);
    },
    stop: async (tab, pod) => {
      const r = find(plugin, tab, pod);
      if (!r) return no('not_found', NOT_FOUND);
      if (r.state !== 'stopped') halt(r, 'Stopped by its tab');
      return { ok: true, pod: own(r) };
    },
    price: async (tab, pod) => {
      const r = find(plugin, tab, pod);
      if (!r) return no('not_found', NOT_FOUND);
      const perHour = priceOf(r.needs);
      return { ok: true, pricePerHour: perHour, spent: r.startedAt === null ? 0 : Math.round(((now() - r.startedAt) / 3_600_000) * perHour * 100) / 100, currency: 'USD' };
    },
    time: async (tab, pod) => {
      const r = find(plugin, tab, pod);
      if (!r) return no('not_found', NOT_FOUND);
      const idleMinutes = r.needs.idleMinutes!;
      const running = r.state === 'running' && r.startedAt !== null;
      const idle = running ? Math.floor((now() - (r.usedAt ?? r.startedAt!)) / 1000) : 0;
      return { ok: true, startedAt: running ? new Date(r.startedAt!).toISOString() : null, runningSeconds: running ? Math.floor((now() - r.startedAt!) / 1000) : 0, idleSeconds: idle, idleMinutes, stopsInSeconds: running ? Math.max(0, idleMinutes * 60 - idle) : null };
    },
    logs: async (tab, pod, lo = {}) => {
      const r = find(plugin, tab, pod);
      if (!r) return no('not_found', NOT_FOUND);
      const lines = Math.min(TAB_LIMITS.logLines.max, Math.max(1, Math.floor(lo.lines ?? TAB_LIMITS.logLines.default)));
      return { ok: true, lines: r.log.slice(-lines) };
    },
    used: async (tab, pod) => {
      const r = find(plugin, tab, pod);
      if (!r) return no('not_found', NOT_FOUND);
      if (r.state === 'running') r.usedAt = now();
      return { ok: true, pod: own(r) };
    },
  });

  return {
    open(plugin, tab, manifest) {
      if (!ID_RE.test(plugin) || manifest.plugin !== plugin) return no('invalid', 'A tab is opened for the plugin its manifest names.');
      if (!isWords(tab)) return no('invalid', 'A tab has an id.');
      if (tabs.has(tab)) return no('invalid', `Tab "${tab}" is already open.`);
      const m = normalizeTabManifest(manifest);
      const pods = new Map<string, Rec>();
      for (const needs of m.pods) pods.set(needs.id, { plugin, tab, needs, state: 'stopped', startedAt: null, usedAt: null, log: [] });
      tabs.set(tab, { plugin, pods });
      return { ok: true, pods: [...pods.values()].map(view) };
    },
    async close(tab, co = {}) {
      const t = tabs.get(tab);
      if (!t) return no('not_found', `Tab "${tab}" is not open.`);
      const live = [...t.pods.values()].filter((r) => r.state !== 'stopped' && r.state !== 'failed');
      if (live.length && !co.stop) return no('refused', `${live.map((r) => r.needs.label).join(' and ')} ${live.length === 1 ? 'is' : 'are'} still on. Stop ${live.length === 1 ? 'it' : 'them'} to close the tab.`);
      for (const r of live) halt(r, 'Stopped: its tab was closed');
      tabs.delete(tab);
      return { ok: true, stopped: live.map(view) };
    },
    for: brokerFor,
    all: () => [...tabs.values()].flatMap((t) => [...t.pods.values()].map(view)),
    asks: () => [...asked.values()].map((r) => askOf(r)!),
    async yes(ask) {
      const r = asked.get(ask);
      if (!r) return no('not_found', 'That was already answered, or never asked.');
      asked.delete(ask);
      r.state = 'running'; r.startedAt = now(); r.usedAt = now();
      delete r.reason;
      started.push(`${r.tab}/${r.needs.id}`);
      said(r, 'Started');
      return { ok: true, pod: view(r) };
    },
    no(ask) {
      const r = asked.get(ask);
      if (!r) return no('not_found', 'That was already answered, or never asked.');
      asked.delete(ask);
      r.state = 'stopped'; r.reason = 'Not started: the answer was no';
      said(r, r.reason);
      return { ok: true, pod: view(r) };
    },
    async sweep() {
      const out: AppPodView[] = [];
      for (const t of tabs.values()) for (const r of t.pods.values()) {
        if (r.state !== 'running' || r.startedAt === null) continue;
        if (now() - (r.usedAt ?? r.startedAt) < r.needs.idleMinutes! * 60_000) continue;
        halt(r, `Stopped: idle for ${r.needs.idleMinutes} minute${r.needs.idleMinutes === 1 ? '' : 's'}`);
        out.push(view(r));
      }
      return out;
    },
    calls: () => ({ started: [...started], stopped: [...stopped] }),
  };
}
