/**
 * Media Drop's tools, the pure part: what a tool is (media-tool@1, as the server lists them: server/tools.py), which
 * files it takes, how its settings read and are checked, and the small store behind the Tools tab and the Run tool
 * menu (which tab shows, the tool and the file picked, the settings of this run, the job being followed).
 *
 * The list comes from the server every time, so a tool another plugin added shows here while that plugin is installed
 * and switched on, and is gone from the tab, the menu and the commands as soon as it is not. Nothing here knows any
 * tool by name. No React and no console imports: test.mts runs this file as it is.
 *
 * Settings: a tool's settings are only the ones it declares (media-tool@1 `settings`: number, choice, toggle, text).
 * They are never drawn on the Media Drop screen: the screen says how the tool is set up in one line (settingsLine) and
 * its Configure button or menu item (configureItems) opens them in the one settings dialog (TOOL_DIALOG,
 * toolDialog.tsx). That holds for a tool another plugin added too: what it declares is what the dialog shows, a
 * setting it does not declare in that form is not shown anywhere (declared), and there is no other place on this
 * screen a tool can put a control.
 */
import type { FileRow } from './core';

export type ToolValue = number | string | boolean;
export interface ToolSetting {
  key: string;
  label: string;
  kind: 'number' | 'choice' | 'toggle' | 'text';
  default: ToolValue;
  description?: string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: { value: string; label: string }[];
}
export interface MediaTool {
  id: string;
  name: string;
  description: string;
  icon: string;
  /** MIME patterns (video/*), endings (.mkv) or * for any file */
  accepts: string[];
  settings: ToolSetting[];
  outputs: { kind: 'file' | 'files' | 'text' | 'data' | 'none'; description: string; type?: string };
  /** an action that opens the tool's own screen with the file (folder/name) as its argument; '' = none */
  opens: string;
  /** the folder of the plugin that added it */
  owner: string;
  /** true when the server can run it as a job */
  runs: boolean;
}
export type ToolPhase = 'queued' | 'running' | 'done' | 'error' | 'cancelled';
export interface ToolJob {
  id: string; tool: string; toolName: string; folder: string; name: string; phase: ToolPhase; progress: number; message: string;
  error?: string; files?: FileRow[]; text?: string; data?: unknown;
}
export type Tab = 'files' | 'tools';
export const TABS: Tab[] = ['files', 'tools'];

export const toolBusy = (job: Pick<ToolJob, 'phase'> | null | undefined): boolean => !!job && (job.phase === 'queued' || job.phase === 'running');
const word = (s: unknown): string => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** True when the tool takes this file: one of its patterns fits the file's type or its ending (the server checks the same). */
export function takes(tool: Pick<MediaTool, 'accepts'>, file: Pick<FileRow, 'type' | 'name'>): boolean {
  const type = (file.type ?? '').toLowerCase();
  const name = (file.name ?? '').toLowerCase();
  return tool.accepts.some((a) => a === '*' || a === '*/*' || (a.startsWith('.') ? name.endsWith(a) : a.endsWith('/*') ? type.startsWith(a.slice(0, -1)) : a === type));
}

/** The dialog every tool's settings open in (props: { tool: its id }). */
export const TOOL_DIALOG = 'media-drop.tool-settings';

const KINDS: ToolSetting['kind'][] = ['number', 'choice', 'toggle', 'text'];
/** True when a setting is declared the way the dialog draws it: a key, a known kind, and options when it is a choice. */
export const drawable = (s: ToolSetting | null | undefined): s is ToolSetting => !!s && typeof s.key === 'string' && s.key !== '' && KINDS.includes(s.kind) && (s.kind !== 'choice' || (s.options?.length ?? 0) > 0);

/**
 * A tool as the page takes it from the contribution point: its settings are the declared ones the dialog can draw.
 * One that declares none (or none in that form) has no settings here. Answers the same object when nothing was dropped.
 */
export function declared(tool: MediaTool): MediaTool {
  const given = Array.isArray(tool.settings) ? tool.settings : [];
  const settings = given.filter(drawable);
  return given === tool.settings && settings.length === given.length ? tool : { ...tool, settings };
}

/** True when the tool has settings to open in the dialog. */
export const configurable = (tool: Pick<MediaTool, 'settings'>): boolean => tool.settings.length > 0;

/** What the button and the menu item that open a tool's settings say. */
export const configureLabel = (tool: Pick<MediaTool, 'name'>): string => `Configure ${tool.name}…`;

/** The Configure items of a menu: one per tool that has settings (for a file: only the tools that take it, with the file picked for the run). */
export function configureItems(tools: MediaTool[], file?: Pick<FileRow, 'type' | 'name' | 'folder'>): { id: string; label: string; icon: string; action: string }[] {
  return (file ? toolsFor(tools, file) : tools).filter(configurable).map((t) => ({ id: `media-drop-tool-configure-${t.id}`, label: configureLabel(t), icon: 'settings', action: `mediadrop.tool-configure:${t.id}${file ? `:${file.folder}/${file.name}` : ''}` }));
}

/** How a tool is set up, in one line for the screen: its defaults, or what was moved off them. */
export function settingsLine(tool: Pick<MediaTool, 'settings'>, values: Record<string, ToolValue>): string {
  const n = tool.settings.length;
  if (!n) return 'No settings: it runs as it is.';
  const moved = tool.settings.filter((s) => values[s.key] !== undefined && values[s.key] !== s.default);
  if (!moved.length) return n === 1 ? 'Its one setting is at its default.' : `All ${n} settings are at their defaults.`;
  const said = moved.slice(0, 4).map((s) => `${s.label} ${valueLabel(s, values[s.key]!)}`.trim());
  return `${moved.length} of ${n} changed: ${said.join(', ')}${moved.length > said.length ? ` and ${moved.length - said.length} more` : ''}.`;
}

/** The tools that take a file, in the server's order. */
export const toolsFor = (tools: MediaTool[], file: Pick<FileRow, 'type' | 'name'>): MediaTool[] => tools.filter((t) => takes(t, file));

/**
 * The Run tool items of one file's menu: the tools that take it. One with settings or a screen of its own opens ready
 * to run (its label ends in …), one with neither runs at once. A tool whose plugin is gone is not in `tools`, so not here.
 */
export function runToolItems(tools: MediaTool[], file: Pick<FileRow, 'type' | 'name' | 'folder'>): { id: string; label: string; icon: string; action: string }[] {
  return toolsFor(tools, file).map((t) => {
    const asks = !!t.opens || t.settings.length > 0;
    return { id: `media-drop-file-tool-${t.id}`, label: asks ? `${t.name}…` : t.name, icon: t.icon, action: `mediadrop.${asks ? 'tool' : 'tool-run'}:${t.id}:${file.folder}/${file.name}` };
  });
}

const GROUPS: Record<string, string> = { 'video/*': 'videos', 'audio/*': 'recordings', 'image/*': 'pictures', 'text/*': 'text files' };
/** What a tool takes, in words: "videos, recordings, .mkv", or "any file". */
export function acceptsLabel(tool: Pick<MediaTool, 'accepts'>): string {
  if (tool.accepts.some((a) => a === '*' || a === '*/*')) return 'any file';
  return tool.accepts.map((a) => GROUPS[a] ?? a).join(', ');
}

const OUTPUTS: Record<MediaTool['outputs']['kind'], string> = { file: 'One new file', files: 'New files', text: 'Text', data: 'Facts about the file', none: 'Nothing new' };
/** What a tool outputs: its own sentence, else the kind in words. */
export const outputLabel = (tool: Pick<MediaTool, 'outputs'>): string => tool.outputs.description || `${OUTPUTS[tool.outputs.kind] ?? OUTPUTS.file}.`;

/** The tool a command names: its id, or its name however it is typed (with or without spaces, dashes and capitals). */
export function toolNamed(tools: MediaTool[], named: string): MediaTool | null {
  const w = word(named);
  return w ? tools.find((t) => t.id === named) ?? tools.find((t) => word(t.id) === w || word(t.name) === w) ?? null : null;
}

/** One of a tool's settings as a command names it: its key or its label. */
export function settingNamed(tool: Pick<MediaTool, 'settings'>, named: string): ToolSetting | null {
  const w = word(named);
  return w ? tool.settings.find((s) => s.key === named) ?? tool.settings.find((s) => word(s.key) === w || word(s.label) === w) ?? null : null;
}

/** A setting's value from what was typed, picked or said: the value, or a sentence saying why it can't be taken. */
export function cleanValue(s: ToolSetting, raw: unknown): { value: ToolValue } | { error: string } {
  if (s.kind === 'number') {
    const n = typeof raw === 'number' ? raw : String(raw ?? '').trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(n)) return { error: `${s.label} takes a number.` };
    if ((s.min !== undefined && n < s.min) || (s.max !== undefined && n > s.max)) return { error: `${s.label} goes from ${s.min ?? 'any'} to ${s.max ?? 'any'}.` };
    return { value: n };
  }
  if (s.kind === 'choice') {
    const w = word(raw);
    const hit = (s.options ?? []).find((o) => o.value === raw) ?? (s.options ?? []).find((o) => word(o.value) === w || word(o.label) === w);
    return hit ? { value: hit.value } : { error: `${s.label} is one of: ${(s.options ?? []).map((o) => o.label).join(', ')}.` };
  }
  if (s.kind === 'toggle') {
    if (typeof raw === 'boolean') return { value: raw };
    const w = word(raw);
    if (['true', 'on', 'yes', '1'].includes(w)) return { value: true };
    if (['false', 'off', 'no', '0'].includes(w)) return { value: false };
    return { error: `${s.label} is on or off.` };
  }
  return { value: String(raw ?? '') };
}

/** A tool's settings as it ships them. */
export const defaultsOf = (tool: Pick<MediaTool, 'settings'>): Record<string, ToolValue> => Object.fromEntries(tool.settings.map((s) => [s.key, s.default]));

/** How a setting's value reads: "10 s", "On", the option's label. */
export function valueLabel(s: ToolSetting, v: ToolValue): string {
  if (s.kind === 'toggle') return v ? 'On' : 'Off';
  if (s.kind === 'choice') return (s.options ?? []).find((o) => o.value === v)?.label ?? String(v);
  return `${v}${s.kind === 'number' ? s.unit ?? '' : ''}`;
}

/** What a finished job says it made. */
export function jobSummary(job: ToolJob): string {
  const n = job.files?.length ?? 0;
  if (job.phase === 'error') return job.error ?? job.message;
  if (job.phase === 'cancelled') return `${job.toolName} was stopped. Nothing was saved.`;
  if (n) return `${job.toolName} saved ${n === 1 ? job.files![0]!.name : `${n} files`} in ${job.files![0]!.folder}.`;
  return job.message || `${job.toolName} is done.`;
}

/* ---------- the store ---------- */

export interface ToolsServer {
  list(): Promise<MediaTool[]>;
  run(tool: string, folder: string, name: string, settings: Record<string, ToolValue>): Promise<ToolJob>;
  job(id: string): Promise<ToolJob>;
  stop(id: string): Promise<unknown>;
}

export interface ToolsState {
  /** which tab of the page shows */
  tab: Tab;
  tools: MediaTool[];
  /** false until the list was read once */
  loaded: boolean;
  /** the id of the tool picked in the Tools tab, or '' */
  tool: string;
  /** "folder/name" of the file picked for it, or '' */
  file: string;
  /** the settings of this run for the picked tool: its defaults with what was moved on top */
  values: Record<string, ToolValue>;
  /** true once a setting was moved off its default */
  moved: boolean;
  job: ToolJob | null;
  error: string;
}

export interface ToolsStore {
  get(): ToolsState;
  subscribe(l: () => void): () => void;
  setTab(tab: Tab): void;
  /** Read the list again. A picked tool that is no longer there (its plugin went) is let go of. */
  load(): Promise<void>;
  /** Show the Tools tab, with this tool and this file picked when given. */
  show(tool?: string, file?: string): void;
  pick(tool: string): void;
  setFile(file: string): void;
  current(): MediaTool | null;
  /** Change one setting of this run. Answers '' or the sentence saying why not. */
  set(key: string, raw: unknown): string;
  reset(): void;
  /** Run the picked tool on the picked file. Resolves when the job ends. */
  run(): Promise<void>;
  stop(): Promise<void>;
  busy(): boolean;
}

export interface ToolsOptions {
  server: ToolsServer;
  /** called for every file a finished job made */
  onSaved?: (files: FileRow[]) => void;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
}

export function createTools(opts: ToolsOptions): ToolsStore {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? 700;
  let state: ToolsState = { tab: 'files', tools: [], loaded: false, tool: '', file: '', values: {}, moved: false, job: null, error: '' };
  /** what was moved, per tool, so going to another tool and back keeps it */
  const moved: Record<string, Record<string, ToolValue>> = {};
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ToolsState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };
  const say = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Media Drop\'s server can\'t be reached.');
  const current = (): MediaTool | null => state.tools.find((t) => t.id === state.tool) ?? null;
  const busy = () => toolBusy(state.job);
  let watching = 0;

  const values = (tool: MediaTool | null) => {
    const m = tool ? moved[tool.id] ?? {} : {};
    return { values: tool ? { ...defaultsOf(tool), ...m } : {}, moved: Object.keys(m).length > 0 };
  };
  const pick = (id: string) => {
    const tool = state.tools.find((t) => t.id === id) ?? null;
    if ((tool?.id ?? '') === state.tool) return;
    set({ tool: tool?.id ?? '', error: '', ...values(tool) });
  };

  async function follow(job: ToolJob): Promise<void> {
    const mine = ++watching;
    let j = job;
    for (;;) {
      if (mine !== watching) return;
      set({ job: j });
      if (j.phase === 'error') set({ error: j.error ?? j.message });
      if (j.phase === 'done' && j.files?.length) opts.onSaved?.(j.files);
      if (!toolBusy(j)) return;
      await sleep(pollMs);
      if (mine !== watching) return;
      try { j = await opts.server.job(j.id); } catch (e) { set({ job: null, error: say(e) }); return; }
    }
  }

  return {
    get: () => state,
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    setTab(tab) { if (TABS.includes(tab) && tab !== state.tab) set({ tab }); },
    async load() {
      try {
        const tools = (await opts.server.list()).map(declared);
        const ids = new Set(tools.map((t) => t.id));
        for (const id of Object.keys(moved)) if (!ids.has(id)) delete moved[id];
        const tool = tools.find((t) => t.id === state.tool) ?? tools[0] ?? null;
        set({ tools, loaded: true, tool: tool?.id ?? '', ...values(tool), ...(state.error && !busy() ? { error: '' } : {}) });
      } catch (e) { set({ loaded: true, error: say(e) }); }
    },
    show(tool, file) {
      set({ tab: 'tools' });
      if (tool !== undefined) pick(tool);
      if (file !== undefined && file !== state.file) set({ file, error: '' });
    },
    pick,
    setFile(file) { if (file !== state.file) set({ file, error: '' }); },
    current,
    set(key, raw) {
      const tool = current();
      const s = tool?.settings.find((x) => x.key === key);
      if (!tool || !s) return 'Pick a tool first.';
      const r = cleanValue(s, raw);
      if ('error' in r) return r.error;
      if (r.value === state.values[key]) return '';
      const m = { ...(moved[tool.id] ?? {}), [key]: r.value };
      if (r.value === s.default) delete m[key];
      moved[tool.id] = m;
      set(values(tool));
      return '';
    },
    reset() {
      const tool = current();
      if (!tool || !Object.keys(moved[tool.id] ?? {}).length) return;
      delete moved[tool.id];
      set(values(tool));
    },
    async run() {
      const tool = current();
      if (!tool) { set({ error: 'Pick a tool first.' }); return; }
      const at = state.file.lastIndexOf('/');
      if (at <= 0 || at === state.file.length - 1) { set({ error: 'Pick a file first.' }); return; }
      if (!tool.runs) { set({ error: `${tool.name} runs on its own screen.` }); return; }
      if (busy()) return;
      set({ error: '', job: null });
      try {
        await follow(await opts.server.run(tool.id, state.file.slice(0, at), state.file.slice(at + 1), state.values));
      } catch (e) { set({ error: say(e) }); }
    },
    async stop() {
      const j = state.job;
      if (!j || !toolBusy(j)) return;
      try { await opts.server.stop(j.id); } catch (e) { set({ error: say(e) }); }
    },
    busy,
  };
}
