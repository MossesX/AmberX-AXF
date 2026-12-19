/**
 * Voice Clean's presets, the pure part (server/voiceclean.py keeps them and runs the tool).
 *
 * Voice Clean is a tool like any other in the Tools tab: its settings form is drawn from what the server declares, so
 * every setting is adjustable before a run with no screen of its own. Two of its settings are about presets:
 *
 *   preset       a choice: Custom, or one of the saved presets. Picking one sets every other setting to it; moving a
 *                setting afterwards makes the choice Custom again, so it always says what the form holds.
 *   savePreset   a name: the run keeps its settings under it. When that run starts the form picks the new preset and
 *                the name field empties.
 *
 * createVoiceClean follows the one tools store and does those two things, and offers load, save, rename, remove and
 * setDefault for the actions of the same names (index.tsx), so a preset can also be kept, renamed, deleted or made the
 * default without a run, by voice, REST and MCP. The default preset is where the tool's settings start (the server
 * declares them that way), so Reset to default goes back to it. Captions keeps its presets the same way: the same
 * store, made for its tool id.
 *
 * Voice Clean's settings open in the Configure voice cut dialog (voicecutDialog.tsx), grouped in the sections below
 * (SECTIONS: which setting is in which group; a setting in none shows under More). The dialog's waveform is the small
 * store createVoiceCutSetup: the clip's loudness over time, the parts a run would keep (found by Voice Cut's listen,
 * planned with every detection setting), each switched off or moved by hand, and 30 seconds of the result to hear.
 * What the waveform shows is written to the tool's `sections` setting, so the run keeps exactly those parts.
 * No React and no console imports: test.mts runs this file as it is.
 */
import { toolBusy, type MediaTool, type ToolValue, type ToolsStore } from './tools.ts';

export const TOOL_ID = 'voice-clean';
export const PRESET_KEY = 'preset';
export const SAVE_KEY = 'savePreset';
/** the setting that holds the kept parts by hand ("12.5-40,55-80"): it belongs to one clip, so no preset keeps it */
export const SECTIONS_KEY = 'sections';
/** The dialog Voice Clean's settings open in: Configure voice cut. */
export const VOICE_CUT_DIALOG = 'media-drop.voice-cut-settings';

export interface SettingSection { id: string; title: string; icon: string; keys: string[] }
/** The groups of the Configure voice cut dialog, each closed until it is tapped. */
export const SECTIONS: SettingSection[] = [
  { id: 'music', title: 'Music removal', icon: 'mic', keys: ['separator', 'musicRemoval', 'passes', 'keepMusic', 'keepMusicAmount'] },
  { id: 'detection', title: 'Voice detection', icon: 'search', keys: ['threshold', 'minSpeech', 'minSilence', 'buffer', 'bufferSplit', 'bufferAfter', 'mergeGap', 'fadeIn', 'fadeOut', 'crossfade', SECTIONS_KEY] },
  { id: 'cleanup', title: 'Cleanup', icon: 'sliders', keys: ['gate', 'gateThreshold', 'gateRelease', 'denoise', 'dereverb', 'deEss', 'hum', 'lowCut', 'highCut'] },
  { id: 'level', title: 'Voice level', icon: 'sliders', keys: ['boost', 'compressor', 'loudness', 'loudnessTarget', 'limiter', 'limiterCeiling'] },
  { id: 'range', title: 'Range', icon: 'cut', keys: ['rangeStart', 'rangeEnd'] },
  { id: 'output', title: 'Output', icon: 'download', keys: ['cutGaps', 'outVoice', 'outVideo', 'keepVideo', 'audioFormat', 'audioQuality', 'videoQuality', 'namePattern', 'transcribe', 'model'] },
];
/** The settings that decide which parts are kept: when one moves, the waveform plans again. */
export const DETECTION_KEYS = ['threshold', 'minSpeech', 'minSilence', 'buffer', 'bufferSplit', 'bufferAfter', 'mergeGap', 'rangeStart', 'rangeEnd'];

/** A tool's settings in their groups, in the tool's own order; what is in no group comes last under More. The two preset settings are the preset bar's. */
export function grouped(tool: Pick<MediaTool, 'settings'>, sections: SettingSection[]): (SettingSection & { settings: MediaTool['settings'] })[] {
  const own = tool.settings.filter((s) => s.key !== PRESET_KEY && s.key !== SAVE_KEY);
  const known = new Set(sections.flatMap((g) => g.keys));
  const rest = own.filter((s) => !known.has(s.key));
  return [
    ...sections.map((g) => ({ ...g, settings: own.filter((s) => g.keys.includes(s.key)) })),
    ...(rest.length ? [{ id: 'more', title: 'More', icon: 'list', keys: rest.map((s) => s.key), settings: rest }] : []),
  ].filter((g) => g.settings.length > 0);
}

/** How many of these settings are off their default. */
export const changed = (settings: MediaTool['settings'], values: Record<string, ToolValue>): number => settings.filter((s) => values[s.key] !== undefined && values[s.key] !== s.default).length;
/** the Preset choice that means: the settings as they stand */
export const CUSTOM = 'custom';

export type PresetSettings = Record<string, ToolValue>;
export interface Preset { name: string; settings: PresetSettings; saved?: number; default?: boolean }
export interface Said { ok: boolean; message: string }

export interface VoiceCleanServer {
  presets(): Promise<Preset[]>;
  save(name: string, settings: PresetSettings): Promise<{ preset: Preset; presets: Preset[] }>;
  remove(name: string): Promise<{ deleted: string; presets: Preset[] }>;
  rename?(name: string, to: string): Promise<{ preset: Preset; presets: Preset[] }>;
  setDefault?(name: string): Promise<{ default: string; presets: Preset[] }>;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The preset a name means, however it is cased. */
export const presetNamed = (presets: Preset[], name: string): Preset | null => presets.find((p) => p.name === name) ?? presets.find((p) => same(p.name, name)) ?? null;

/** The settings a preset holds: every setting of the tool but the two that are about presets and the one that belongs to one clip. */
export const presetKeys = (tool: Pick<MediaTool, 'settings'>): string[] => tool.settings.map((s) => s.key).filter((k) => k !== PRESET_KEY && k !== SAVE_KEY && k !== SECTIONS_KEY);

/** What the form holds, as a preset's settings. */
export function settingsOf(tool: Pick<MediaTool, 'settings'>, values: Record<string, ToolValue>): PresetSettings {
  return Object.fromEntries(tool.settings.filter((s) => presetKeys(tool).includes(s.key)).map((s) => [s.key, values[s.key] ?? s.default]));
}

/** True when the form holds exactly the preset's settings. */
export function matches(tool: Pick<MediaTool, 'settings'>, values: Record<string, ToolValue>, preset: Preset): boolean {
  const now = settingsOf(tool, values);
  return presetKeys(tool).every((k) => !(k in preset.settings) || preset.settings[k] === now[k]);
}

/** A preset's name as the server will keep it, or the sentence saying why it can't be one. */
export function cleanName(raw: string): { name: string } | { error: string } {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name) return { error: 'Give the preset a name.' };
  if (name.length > 40) return { error: 'A preset\'s name is at most 40 letters.' };
  if (same(name, CUSTOM)) return { error: `"${name}" means the settings as they stand: pick another name.` };
  return { name };
}

export interface VoiceClean {
  /** The saved presets, as last read. */
  presets(): Preset[];
  /** Read the presets and the tool's settings again. */
  refresh(): Promise<void>;
  /** Keep what the form holds under a name (Voice Clean must be the picked tool, else its defaults are kept). */
  save(name: string): Promise<Said>;
  /** Delete a preset by its name. */
  remove(name: string): Promise<Said>;
  /** Set the form to a preset by its name (the tool must be the picked one). */
  load(name: string): Said;
  /** Give a preset another name. */
  rename(name: string, to: string): Promise<Said>;
  /** Make a preset the one the tool's settings start from; no name = none. */
  setDefault(name: string): Promise<Said>;
  /** The id of the tool whose presets these are. */
  toolId: string;
  /** Stop following the tools store. */
  stop(): void;
}

export function createVoiceClean(opts: { tools: ToolsStore; server: VoiceCleanServer; toolId?: string; toolName?: string }): VoiceClean {
  const { tools, server } = opts;
  const TOOL_ID = opts.toolId ?? 'voice-clean';
  const NAME = opts.toolName ?? 'Voice Clean';
  let presets: Preset[] = [];
  let read = false;
  /** the Preset choice as it was last seen while Voice Clean was the picked tool */
  let last: string | undefined;
  /** true while this file moves the form itself */
  let moving = false;
  /** the job whose savePreset was already picked up */
  let seen = '';
  const say = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Media Drop\'s server can\'t be reached.');
  const tool = (): MediaTool | null => tools.get().tools.find((t) => t.id === TOOL_ID) ?? null;
  const picked = (): boolean => tools.get().tool === TOOL_ID;
  const move = (fn: () => void): void => { moving = true; try { fn(); } finally { moving = false; } };

  async function refresh(): Promise<void> {
    await tools.load();
    try { presets = await server.presets(); read = true; } catch { /* the list stays as it was; the tools store says what is wrong */ }
    watch();
  }

  /** Set the form to a preset and show it as the picked one. */
  function apply(p: Preset): void {
    const t = tool();
    if (!t || !picked()) return;
    move(() => {
      for (const k of presetKeys(t)) if (k in p.settings) tools.set(k, p.settings[k]);
      tools.set(PRESET_KEY, p.name);
    });
    last = String(tools.get().values[PRESET_KEY] ?? CUSTOM);
  }

  function watch(): void {
    if (moving) return;
    const s = tools.get();
    const t = tool();
    if (!t || s.tool !== TOOL_ID) { last = undefined; return; }
    // a run that keeps its settings under a name: once it is under way (the server saved the preset as it started),
    // the form picks that preset and the name empties; a name the server refused stays in its field
    const job = s.job;
    const name = String(s.values[SAVE_KEY] ?? '').trim();
    if (job && job.tool === TOOL_ID && job.id !== seen && (job.progress > 0 || !toolBusy(job))) {
      seen = job.id;
      if (name) {
        void refresh().then(() => { const p = presetNamed(presets, name); if (p) { move(() => tools.set(SAVE_KEY, '')); apply(p); } });
        return;
      }
    }
    const now = String(s.values[PRESET_KEY] ?? CUSTOM);
    if (now === CUSTOM) { last = now; return; }
    const p = presetNamed(presets, now);
    if (!p) {
      if (!read) { void refresh(); return; }
      move(() => tools.set(PRESET_KEY, CUSTOM)); // the preset is gone
      last = CUSTOM;
      return;
    }
    if (now !== last) { apply(p); return; }                                   // just picked: the form takes it
    if (!matches(t, s.values, p)) { move(() => tools.set(PRESET_KEY, CUSTOM)); last = CUSTOM; } // a setting moved: no longer that preset
  }

  const stop = tools.subscribe(watch);

  return {
    presets: () => presets,
    refresh,
    async save(raw) {
      const n = cleanName(raw);
      if ('error' in n) return { ok: false, message: n.error };
      const t = tool();
      if (!t) return { ok: false, message: `${NAME} is not among the tools here.` };
      try {
        const out = await server.save(n.name, settingsOf(t, picked() ? tools.get().values : {}));
        presets = out.presets; read = true;
        await tools.load();
        apply(out.preset);
        return { ok: true, message: `Preset ${out.preset.name} is saved.` };
      } catch (e) { return { ok: false, message: say(e) }; }
    },
    async remove(raw) {
      if (!raw.trim()) return { ok: false, message: 'Name the preset to delete.' };
      const p = presetNamed(read ? presets : await server.presets().catch(() => presets), raw);
      if (!p) return { ok: false, message: `There is no preset ${raw.trim()}.` };
      try {
        const out = await server.remove(p.name);
        presets = out.presets; read = true;
        if (picked() && same(String(tools.get().values[PRESET_KEY] ?? ''), p.name)) { move(() => tools.set(PRESET_KEY, CUSTOM)); last = CUSTOM; }
        await tools.load();
        return { ok: true, message: `Preset ${out.deleted} is deleted.` };
      } catch (e) { return { ok: false, message: say(e) }; }
    },
    load(raw) {
      if (!picked()) return { ok: false, message: `Open ${NAME}'s settings first.` };
      if (same(raw, CUSTOM) || !raw.trim()) { move(() => tools.set(PRESET_KEY, CUSTOM)); last = CUSTOM; return { ok: true, message: 'The settings as they stand.' }; }
      const p = presetNamed(presets, raw);
      if (!p) return { ok: false, message: `There is no preset ${raw.trim()}.${presets.length ? ` The presets: ${presets.map((x) => x.name).join(', ')}.` : ''}` };
      apply(p);
      return { ok: true, message: `Preset ${p.name} is loaded.` };
    },
    async rename(raw, to) {
      const n = cleanName(to);
      if ('error' in n) return { ok: false, message: n.error };
      const p = presetNamed(read ? presets : await server.presets().catch(() => presets), raw);
      if (!p) return { ok: false, message: raw.trim() ? `There is no preset ${raw.trim()}.` : 'Name the preset to rename.' };
      if (!server.rename) return { ok: false, message: 'Presets can\'t be renamed here.' };
      try {
        const old = p.name;
        const was = picked() && same(String(tools.get().values[PRESET_KEY] ?? ''), old);
        const out = await server.rename(old, n.name);
        presets = out.presets; read = true;
        await tools.load();
        if (was) apply(out.preset);
        return { ok: true, message: `Preset ${old} is now ${out.preset.name}.` };
      } catch (e) { return { ok: false, message: say(e) }; }
    },
    async setDefault(raw) {
      const p = raw.trim() ? presetNamed(read ? presets : await server.presets().catch(() => presets), raw) : null;
      if (raw.trim() && !p) return { ok: false, message: `There is no preset ${raw.trim()}.` };
      if (!server.setDefault) return { ok: false, message: 'A default preset can\'t be set here.' };
      try {
        const out = await server.setDefault(p ? p.name : '');
        presets = out.presets; read = true;
        await tools.load();
        return { ok: true, message: out.default ? `${NAME} starts from the preset ${out.default} from now on.` : `${NAME} starts from its own settings again.` };
      } catch (e) { return { ok: false, message: say(e) }; }
    },
    toolId: TOOL_ID,
    stop,
  };
}

/* ---------- the waveform of the Configure voice cut dialog: the parts a run keeps, and 30 seconds of the result ---------- */

export interface Part { start: number; end: number; on: boolean }
/** the shortest a kept part can be dragged to, in seconds */
export const PART_MIN = 0.2;

/** The kept parts as the `sections` setting holds them: "12.5-40,55-80". */
export const formatParts = (parts: Part[]): string => parts.filter((p) => p.on && p.end > p.start).map((p) => `${Number(p.start.toFixed(2))}-${Number(p.end.toFixed(2))}`).join(',');

/** The `sections` setting read back: the kept parts, in order. Anything that is not start-end is left out. */
export function parseParts(text: string): Part[] {
  const out: Part[] = [];
  for (const piece of String(text ?? '').split(/[,;\s]+/)) {
    const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(piece);
    if (m && Number(m[2]) > Number(m[1])) out.push({ start: Number(m[1]), end: Number(m[2]), on: true });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** One edge of a part moved to a time: held inside the clip, clear of its neighbours, and never shorter than PART_MIN. */
export function movePart(parts: Part[], i: number, edge: 'start' | 'end', to: number, duration: number): Part[] {
  const p = parts[i];
  if (!p || !Number.isFinite(to)) return parts;
  const lo = edge === 'start' ? (parts[i - 1]?.end ?? 0) : p.start + PART_MIN;
  const hi = edge === 'start' ? p.end - PART_MIN : (parts[i + 1]?.start ?? duration);
  const at = Math.round(Math.min(Math.max(to, lo), Math.max(lo, hi)) * 100) / 100;
  return parts.map((x, n) => (n === i ? { ...x, [edge]: at } : x));
}

/** A time as m:ss (or m:ss.s under ten seconds of length). */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export interface SetupPlan { duration: number; segments: [number, number][]; kept: number; cut: number }
export interface SetupJob { id: string; phase: string; progress: number; message: string; error?: string; duration?: number; kind?: string }
export interface VoiceCutSetupServer {
  wave(folder: string, name: string): Promise<{ peaks: number[]; duration: number }>;
  /** Voice Cut's listen (a job): what it hears is kept on the server, so plan answers at once afterwards. */
  scan(folder: string, name: string): Promise<SetupJob>;
  scanJob(id: string): Promise<SetupJob>;
  plan(folder: string, name: string, settings: PresetSettings): Promise<SetupPlan>;
  preview(folder: string, name: string, settings: PresetSettings, start: number): Promise<SetupJob>;
  previewJob(id: string): Promise<SetupJob>;
  stopPreview(id: string): Promise<unknown>;
  /** where the finished preview's sound plays from (an object URL), and how to let go of it */
  previewSound(id: string): Promise<{ src: string; release: () => void }>;
}
export interface VoiceCutSetupState {
  /** "folder/name" of the clip the waveform is of, or '' */
  file: string;
  peaks: number[];
  duration: number;
  /** the parts found (and edited); empty until Find voice ran */
  parts: Part[];
  /** true once a part was switched off or moved by hand: detection settings no longer change them */
  edited: boolean;
  /** true once the clip was listened to */
  heard: boolean;
  finding: boolean;
  progress: number;
  message: string;
  error: string;
  preview: SetupJob | null;
  /** where the finished preview plays from, or '' */
  sound: string;
}
export interface VoiceCutSetup {
  get(): VoiceCutSetupState;
  subscribe(l: () => void): () => void;
  /** Show a clip (folder/name; '' = none). Another clip than before starts clean: no parts, no preview. */
  open(file: string): Promise<void>;
  /** Let go of the clip and everything found for it (the settings are left as they are). */
  forget(): void;
  /** Listen to the clip and plan the parts with these settings. */
  find(settings: PresetSettings): Promise<void>;
  /** Plan again with these settings (the clip was listened to, and nothing was edited by hand). */
  replan(settings: PresetSettings): Promise<void>;
  /** Switch a part off or on (its number from 1). The last part on stays on. Answers '' or why not. */
  toggle(n: number): string;
  /** Move one edge of a part; `done` writes it to the settings (a drag calls with false until it ends). */
  move(n: number, edge: 'start' | 'end', to: number, done?: boolean): void;
  /** Make 30 seconds of the result with these settings, from where the first kept part starts. */
  preview(settings: PresetSettings): Promise<void>;
  stopPreview(): Promise<void>;
}

const liveJob = (j: SetupJob | null): boolean => !!j && !['done', 'error', 'cancelled'].includes(j.phase);

export function createVoiceCutSetup(opts: { server: VoiceCutSetupServer; write: (sections: string) => void; sleep?: (ms: number) => Promise<void>; pollMs?: number }): VoiceCutSetup {
  const { server, write } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? 700;
  const blank: VoiceCutSetupState = { file: '', peaks: [], duration: 0, parts: [], edited: false, heard: false, finding: false, progress: 0, message: '', error: '', preview: null, sound: '' };
  let state = blank;
  let release = () => {};
  let turn = 0;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<VoiceCutSetupState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };
  const say = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Media Drop\'s server can\'t be reached.');
  const at = (): { folder: string; name: string } | null => { const i = state.file.lastIndexOf('/'); return i > 0 && i < state.file.length - 1 ? { folder: state.file.slice(0, i), name: state.file.slice(i + 1) } : null; };
  const keep = (parts: Part[], edited: boolean) => { set({ parts, edited }); write(formatParts(parts)); };
  const drop = () => { release(); release = () => {}; };

  async function plan(settings: PresetSettings, mine: number): Promise<void> {
    const f = at();
    if (!f) return;
    // the plan is of what the settings say, never of parts given by hand
    const pl = await server.plan(f.folder, f.name, { ...settings, [SECTIONS_KEY]: '' });
    if (mine !== turn) return;
    keep(pl.segments.map(([start, end]) => ({ start, end, on: true })), false);
    set({ duration: pl.duration || state.duration, heard: true, error: '', message: pl.segments.length ? '' : 'No voice was found with these settings.' });
  }

  return {
    get: () => state,
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    async open(file) {
      if (file === state.file) return;
      const mine = ++turn;
      drop();
      state = { ...blank, file };
      write('');
      set({});
      const f = at();
      if (!f) return;
      try {
        const w = await server.wave(f.folder, f.name);
        if (mine === turn) set({ peaks: w.peaks, duration: w.duration });
      } catch (e) { if (mine === turn) set({ error: say(e) }); }
    },
    forget() {
      ++turn;
      drop();
      state = blank;
      set({});
    },
    async find(settings) {
      const f = at();
      if (!f || state.finding) return;
      const mine = ++turn;
      set({ finding: true, progress: 0, message: 'Listening for voice', error: '' });
      try {
        let j = await server.scan(f.folder, f.name);
        while (liveJob(j)) {
          if (mine !== turn) return;
          set({ progress: j.progress, message: j.message });
          await sleep(pollMs);
          j = await server.scanJob(j.id);
        }
        if (mine !== turn) return;
        if (j.phase !== 'done') { set({ finding: false, error: j.phase === 'cancelled' ? '' : j.error ?? j.message, message: '' }); return; }
        await plan(settings, mine);
        if (mine === turn) set({ finding: false, progress: 1 });
      } catch (e) { if (mine === turn) set({ finding: false, error: say(e), message: '' }); }
    },
    async replan(settings) {
      if (!state.heard || state.edited || state.finding) return;
      const mine = ++turn;
      try { await plan(settings, mine); } catch (e) { if (mine === turn) set({ error: say(e) }); }
    },
    toggle(n) {
      const p = state.parts[n - 1];
      if (!p) return `There is no part ${n}.`;
      if (p.on && state.parts.filter((x) => x.on).length === 1) return 'One part has to stay: a cut with nothing kept is no cut.';
      keep(state.parts.map((x, i) => (i === n - 1 ? { ...x, on: !x.on } : x)), true);
      return '';
    },
    move(n, edge, to, done = true) {
      const parts = movePart(state.parts, n - 1, edge, to, state.duration);
      if (done) keep(parts, true); else set({ parts, edited: true });
    },
    async preview(settings) {
      const f = at();
      if (!f || liveJob(state.preview)) return;
      const mine = turn;
      drop();
      set({ preview: null, sound: '', error: '' });
      const first = state.parts.find((p) => p.on);
      try {
        let j = await server.preview(f.folder, f.name, settings, first ? first.start : Number(settings.rangeStart ?? 0) || 0);
        for (;;) {
          if (mine !== turn) { void server.stopPreview(j.id).catch(() => {}); return; }
          set({ preview: j });
          if (!liveJob(j)) break;
          await sleep(pollMs);
          j = await server.previewJob(j.id);
        }
        if (j.phase === 'error') set({ error: j.error ?? j.message });
        if (j.phase !== 'done') return;
        const s = await server.previewSound(j.id);
        if (mine !== turn) { s.release(); return; }
        release = s.release;
        set({ sound: s.src });
      } catch (e) { if (mine === turn) set({ preview: null, error: say(e) }); }
    },
    async stopPreview() {
      const j = state.preview;
      if (!j || !liveJob(j)) return;
      try { await server.stopPreview(j.id); } catch (e) { set({ error: say(e) }); }
    },
  };
}
