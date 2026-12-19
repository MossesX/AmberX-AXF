/**
 * Media Drop: what the page's buttons do, in one place, so a tap, a menu item, voice and a remote command
 * (console-control@1: REST, MCP, the CLI) run the same code and say the same thing when it worked or didn't.
 *
 *   files     download, copy the path Claude reads, rename, delete (a file is named folder/name)
 *   folders   make, delete with everything in it
 *   uploads   pause, resume (also "try again"), cancel one upload by name
 *   tools     show a tool ready to run on a file (or open its own screen), run it, open its settings in their dialog
 *             (the only place a tool's settings show: Configure voice cut, Configure captions, or the one tool
 *             settings dialog every other tool shares), set one of them by name
 *   presets   Voice Cut's and Captions' settings kept under a name: load, save, rename, delete, make the default,
 *             and run with one
 *   sections  fold a container of the page to its header line or open it again, one or all, remembered
 *
 * The page calls these from its buttons; index.tsx registers each as an action of its own (`function:mediadrop.<x>`).
 * Fields, selects and sliders are addressed too: `fieldTarget` makes the console-control target the page registers for
 * each (`view:media-drop/setting:mediadrop.<x>`: state reads it, set changes it, focus shows it).
 */
import type { AxfRuntime } from '@console/axf/core';
import type { ControlTargetDef } from '@console/axf/react';
import { captionPresets, createFolder, deleteFile, deleteFolder, downloadFile, listFiles, page, renameFile, tools, voiceClean } from './api';
import { OWN_DIALOGS } from './captions';
import { PRESET_KEY, SAVE_KEY, TOOL_ID as VOICE_CLEAN, type PresetSettings, type VoiceClean } from './voiceclean';
import { voiceCutSetup } from './voicecut';
import { TITLE, UPLOAD_VERBS, VIEW_ID, cleanFolder, cleanName, filePath, splitPath, uploadCan, uploadsNamed, type FileRow, type UploadVerb } from './core';
import { TOOL_DIALOG, acceptsLabel, configurable, jobSummary, settingNamed, takes, toolNamed, valueLabel, type MediaTool } from './tools';
import { uploader } from './uploader';

const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);
type FileAt = Pick<FileRow, 'folder' | 'name'>;

/** The file a command names as folder/name, read from the server (so a file that is gone is said, not guessed). */
export async function fileNamed(rt: AxfRuntime, path: string): Promise<FileRow | null> {
  const at = splitPath(path);
  if (!at) { rt.toast('Name the file as folder/name.', 'warning', TITLE); return null; }
  try {
    const file = (await listFiles(at.folder)).find((f) => f.name === at.name) ?? null;
    if (!file) rt.toast(`There is no ${at.name} in ${at.folder}.`, 'warning', TITLE);
    return file;
  } catch (e) { rt.toast(say(e, 'Media Drop\'s server can\'t be reached.'), 'danger', TITLE); return null; }
}

export function copyPath(rt: AxfRuntime, file: Pick<FileRow, 'path'>): void {
  const shown = () => rt.toast(file.path, 'info', 'Path');
  if (!navigator.clipboard) { shown(); return; }
  void navigator.clipboard.writeText(file.path).then(() => rt.toast('The path Claude reads it at is copied.', 'success', TITLE), shown);
}

export function download(rt: AxfRuntime, file: FileAt): Promise<void> {
  return downloadFile(file).then(() => undefined, (e: unknown) => rt.toast(say(e, 'The download failed.'), 'danger', TITLE));
}

/** Rename a file. Answers the new folder/name, or '' when nothing changed or it failed (said in a toast). */
export async function rename(rt: AxfRuntime, file: FileAt, toName: string): Promise<string> {
  const to = cleanName(toName);
  if (!to || to === file.name) return '';
  try {
    await renameFile(file.folder, file.name, to);
    const now = filePath(file.folder, to);
    if (page.get().preview === filePath(file.folder, file.name)) page.setPreview(now);
    page.refresh();
    return now;
  } catch (e) { rt.toast(say(e, 'The rename failed.'), 'danger', TITLE); return ''; }
}

export async function remove(rt: AxfRuntime, file: FileAt): Promise<boolean> {
  try {
    await deleteFile(file.folder, file.name);
    if (page.get().preview === filePath(file.folder, file.name)) page.setPreview('');
    rt.toast(`${file.name} is deleted.`, 'success', TITLE);
    page.refresh();
    return true;
  } catch (e) { rt.toast(say(e, 'The delete failed.'), 'danger', TITLE); return false; }
}

/** Make a folder and show it. Answers the folder, or '' when the name can't be one or the server refused. */
export async function makeFolder(rt: AxfRuntime, name: string): Promise<string> {
  const folder = cleanFolder(name);
  if (!folder) { rt.toast('That can\'t be a folder name: no leading dots, at most 8 folders deep.', 'warning', TITLE); return ''; }
  try {
    await createFolder(folder);
    page.setNaming(false);
    page.setFolder(folder);
    page.refresh();
    return folder;
  } catch (e) { rt.toast(say(e, 'The folder couldn\'t be made.'), 'danger', TITLE); return ''; }
}

/** Delete a folder with everything in it. */
export async function removeFolder(rt: AxfRuntime, name: string): Promise<boolean> {
  const folder = cleanFolder(name);
  if (!folder) { rt.toast('Name the folder to delete.', 'warning', TITLE); return false; }
  try {
    const r = await deleteFolder(folder, true);
    rt.toast(`${folder} is deleted${r.files ? ` with ${r.files} file${r.files === 1 ? '' : 's'}` : ''}.`, 'success', TITLE);
    if (page.get().folder === folder) page.setFolder('');
    if (page.get().preview.startsWith(`${folder}/`)) page.setPreview('');
    page.refresh();
    return true;
  } catch (e) { rt.toast(say(e, 'The folder couldn\'t be deleted.'), 'danger', TITLE); return false; }
}

const UPLOAD_SAID: Record<UploadVerb, [string, string]> = { pause: ['Paused', 'is not uploading right now'], resume: ['Carrying on with', 'is not paused or stopped'], cancel: ['Cancelled', 'is already finished or cancelled'] };

/** Pause, resume (or try again) or cancel the upload a command names: its name, or folder/name. Answers how many it reached. */
export function upload(rt: AxfRuntime, verb: UploadVerb, word: string): number {
  if (!UPLOAD_VERBS.includes(verb)) return 0;
  const named = uploadsNamed(uploader.list(), word);
  if (!named.length) { rt.toast(word.trim() ? `No upload is called ${word.trim()}.` : 'Name the upload: its file name, or folder/name.', 'warning', TITLE); return 0; }
  const can = named.filter((u) => uploadCan(u, verb));
  if (!can.length) { rt.toast(`${named[0]!.name} ${UPLOAD_SAID[verb][1]}.`, 'warning', TITLE); return 0; }
  for (const u of can) uploader[verb](u.key);
  rt.toast(`${UPLOAD_SAID[verb][0]} ${can.length === 1 ? can[0]!.name : `${can.length} uploads`}.`, 'info', TITLE);
  return can.length;
}

/** Delete a file after asking, the way its Delete button asks (a right-click item has no confirm of its own). */
export function askRemove(rt: AxfRuntime, file: FileAt): Promise<boolean> {
  if (rt.confirmDelete() && !globalThis.confirm?.(`Delete ${file.name}? It can't be brought back.`)) return Promise.resolve(false);
  return remove(rt, file);
}

/* ---------- tools ---------- */

/** The tool a command names, from the server's list (read first when it was not yet). Says so when there is none. */
async function toolFor(rt: AxfRuntime, named: string): Promise<MediaTool | null> {
  if (!tools.get().loaded) await tools.load();
  const all = tools.get().tools;
  const tool = named.trim() ? toolNamed(all, named) : tools.current();
  if (!tool) rt.toast(named.trim() ? `There is no tool called ${named.trim()}.${all.length ? ` The tools: ${all.map((t) => t.name).join(', ')}.` : ''}` : 'Name the tool.', 'warning', TITLE);
  return tool;
}

/** The file a tool command names (folder/name), checked against what the tool takes. '' = no file named. */
async function fileFor(rt: AxfRuntime, tool: MediaTool, path: string): Promise<FileRow | null | ''> {
  if (!path.trim()) return '';
  const file = await fileNamed(rt, path);
  if (!file) return null;
  if (!takes(tool, file)) { rt.toast(`${tool.name} doesn't take ${file.name}. It takes ${acceptsLabel(tool)}.`, 'warning', TITLE); return null; }
  // the Tools tab picks from the files the page lists: show the file's folder when another one shows
  if (page.get().folder && page.get().folder !== file.folder) page.setFolder(file.folder);
  return file;
}

/**
 * Show a tool ready to run: the Tools tab with the tool (and the file, folder/name) picked, or the tool's own screen
 * when it has one and a file is named. Answers true when it showed.
 */
export async function useTool(rt: AxfRuntime, named: string, path = ''): Promise<boolean> {
  const tool = await toolFor(rt, named);
  if (!tool) return false;
  const file = await fileFor(rt, tool, path);
  if (file === null) return false;
  if (tool.opens && file) return rt.dispatch(`${tool.opens}:${filePath(file.folder, file.name)}`);
  tools.show(tool.id, file ? filePath(file.folder, file.name) : undefined);
  rt.navigate(VIEW_ID);
  return true;
}

/** Run a tool on a file (none named: the tool and the file picked in the Tools tab) and say what it made. */
export async function runTool(rt: AxfRuntime, named = '', path = ''): Promise<boolean> {
  const tool = await toolFor(rt, named);
  if (!tool) return false;
  const file = await fileFor(rt, tool, path);
  if (file === null) return false;
  const at = file ? filePath(file.folder, file.name) : tools.get().file;
  if (!tool.runs) return at ? rt.dispatch(`${tool.opens}:${at}`) : rt.dispatch(tool.opens);
  if (tools.busy()) { rt.toast(`${tools.get().job?.toolName ?? 'A tool'} is still running. Stop it first, or wait.`, 'warning', TITLE); return false; }
  tools.show(tool.id, file ? at : undefined);
  rt.navigate(VIEW_ID);
  await tools.run();
  const { job, error } = tools.get();
  if (error || !job) { rt.toast(error || 'The tool did not start.', 'danger', TITLE); return false; }
  if (job.phase === 'done') { rt.feedback('success'); rt.toast(jobSummary(job), 'success', tool.name); }
  return job.phase === 'done';
}

export { VOICE_CUT_DIALOG } from './voiceclean';
export { CAPTIONS_DIALOG, configureEntries, configureWord, ownEntries } from './captions';

/**
 * Open a tool's settings in their dialog (none named: the tool picked in the Tools tab), with the file (folder/name)
 * picked for the run when one is given: Configure voice cut for Voice Clean (and for the Voice Cut screen),
 * Configure captions for Captions, the tool settings dialog for every other tool. Answers true when the dialog opened.
 */
export async function configureTool(rt: AxfRuntime, named = '', path = ''): Promise<boolean> {
  const asked = await toolFor(rt, named);
  if (!asked) return false;
  // a tool with a dialog of its own: the dialog sets up the tool it is for (Voice Cut's is Voice Clean's)
  const own = OWN_DIALOGS[asked.id];
  const tool = own ? tools.get().tools.find((t) => t.id === own.tool) ?? asked : asked;
  if (own && tool.id !== own.tool) { rt.toast(`${own.label.replace('…', '')} needs the tool ${own.tool}, which is not here.`, 'warning', TITLE); return false; }
  if (!configurable(tool)) { rt.toast(`${tool.name} has no settings: it runs as it is.`, 'info', TITLE); return false; }
  if (tools.busy() && tools.get().tool !== tool.id) { rt.toast(`${tools.get().job?.toolName ?? 'A tool'} is still running. Stop it first, or wait.`, 'warning', TITLE); return false; }
  const file = await fileFor(rt, tool, path);
  if (file === null) return false;
  tools.pick(tool.id);
  if (file) tools.setFile(filePath(file.folder, file.name));
  rt.openDialog(own ? own.dialog : TOOL_DIALOG, { tool: tool.id });
  return true;
}

/** Open the Configure voice cut dialog, with the clip (folder/name) picked for the run when one is given. */
export const configureVoiceCut = (rt: AxfRuntime, path = ''): Promise<boolean> => configureTool(rt, 'voice-clean', path);

/** Open the Configure captions dialog, with the file (folder/name) picked for the run when one is given. */
export const configureCaptions = (rt: AxfRuntime, path = ''): Promise<boolean> => configureTool(rt, 'captions', path);

/* ---------- the waveform of Configure voice cut: the parts a run keeps, and 30 seconds of the result ---------- */

/** Voice Clean's settings as they stand, for the waveform (null, said in a toast, while another tool is the one set up). */
function voiceCutSettings(rt: AxfRuntime): PresetSettings | null {
  const s = tools.get();
  if (s.tool !== VOICE_CLEAN || !splitPath(s.file)) { rt.toast('Open Configure voice cut on a file first.', 'warning', TITLE); return null; }
  return Object.fromEntries(Object.entries(s.values).filter(([k]) => k !== PRESET_KEY && k !== SAVE_KEY));
}

/** Find voice: listen to the clip of the Configure voice cut dialog and show the parts a run would keep. */
export async function findParts(rt: AxfRuntime): Promise<boolean> {
  const settings = voiceCutSettings(rt);
  if (!settings) return false;
  await voiceCutSetup.open(tools.get().file);
  await voiceCutSetup.find(settings);
  return !voiceCutSetup.get().error;
}

/** Leave a found part out of the cut, or keep it again (its number from 1). */
export function togglePart(rt: AxfRuntime, n: number): boolean {
  const no = voiceCutSetup.get().parts.length ? voiceCutSetup.toggle(n) : 'Find voice first.';
  if (no) rt.toast(no, 'warning', TITLE);
  return !no;
}

/** Make 30 seconds of the result with the settings as they stand, to hear before anything is saved. */
export async function previewVoiceCut(rt: AxfRuntime): Promise<boolean> {
  const settings = voiceCutSettings(rt);
  if (!settings) return false;
  await voiceCutSetup.open(tools.get().file);
  await voiceCutSetup.preview(settings);
  const { preview: job, error } = voiceCutSetup.get();
  if (error) rt.toast(error, 'danger', TITLE);
  return job?.phase === 'done';
}

/* ---------- presets: Voice Cut's and Captions' settings under a name ---------- */

/** The presets a command means: "voice cut" (also voice clean) or "captions". Says so when it is neither. */
export function presetsNamed(rt: AxfRuntime, word: string): VoiceClean | null {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  const hit = /^voice(cut|clean)?$/.test(w) ? voiceClean : /^captions?$/.test(w) ? captionPresets : null;
  if (!hit) rt.toast(word.trim() ? `Presets are kept for voice cut and for captions, not for "${word.trim()}".` : 'Say whose preset: voice cut or captions.', 'warning', TITLE);
  return hit;
}

export type PresetVerb = 'load' | 'save' | 'rename' | 'delete' | 'default';

/**
 * One preset command: load a preset into the settings, save the settings as they stand under a name, rename one,
 * delete one, or make one the default (no name: no default). The tool is made the picked one first, so the settings
 * a preset is loaded into or saved from are its own. Answers true when it worked; says what happened either way.
 */
export async function preset(rt: AxfRuntime, verb: PresetVerb, whose: string, name: string, to = ''): Promise<boolean> {
  const book = presetsNamed(rt, whose);
  if (!book) return false;
  if (!tools.get().loaded) await tools.load();
  if (verb === 'load' || verb === 'save') {
    if (tools.busy() && tools.get().tool !== book.toolId) { rt.toast(`${tools.get().job?.toolName ?? 'A tool'} is still running. Stop it first, or wait.`, 'warning', TITLE); return false; }
    tools.pick(book.toolId);
    await book.refresh();
  }
  const said = verb === 'load' ? book.load(name) : verb === 'save' ? await book.save(name) : verb === 'rename' ? await book.rename(name, to) : verb === 'delete' ? await book.remove(name) : await book.setDefault(name);
  rt.toast(said.message, said.ok ? 'success' : 'warning', TITLE);
  return said.ok;
}

/** Run Voice Cut or Captions on a file (folder/name; none: the file picked) with a preset: load it, then run. */
export async function runWithPreset(rt: AxfRuntime, whose: string, name: string, path = ''): Promise<boolean> {
  const book = presetsNamed(rt, whose);
  if (!book) return false;
  if (!name.trim()) { rt.toast('Name the preset to run with.', 'warning', TITLE); return false; }
  if (!(await preset(rt, 'load', whose, name))) return false;
  return runTool(rt, book.toolId, path);
}

/** Change one setting of the picked tool for this run, by its key or its label. */
export function setToolSetting(rt: AxfRuntime, name: string, value: string): boolean {
  const tool = tools.current();
  if (!tool) { rt.toast('Pick a tool first.', 'warning', TITLE); return false; }
  const s = settingNamed(tool, name);
  if (!s) { rt.toast(tool.settings.length ? `${tool.name} has no setting "${name}". It has: ${tool.settings.map((x) => x.label).join(', ')}.` : `${tool.name} has no settings.`, 'warning', TITLE); return false; }
  const no = tools.set(s.key, value);
  if (no) { rt.toast(no, 'warning', TITLE); return false; }
  rt.toast(`${s.label}: ${valueLabel(s, tools.get().values[s.key]!)}.`, 'info', tool.name);
  return true;
}

/* ---------- fields, selects and sliders as targets ---------- */

export interface FieldSpec {
  /** the address id after `mediadrop.`: find, show, folder, voice-cut-buffer … */
  id: string;
  label: string;
  type: 'text' | 'choice' | 'number' | 'toggle';
  get: () => string | number | boolean;
  /** change it the way typing or picking does; answer a sentence when the value can't be taken */
  set: (value: string) => string | void;
  options?: () => string[];
  min?: number;
  max?: number;
  step?: number;
  disabled?: () => boolean;
  keywords?: string[];
}

/** One field's spec (positional, so help coverage doesn't read an id + label pair as a grid column). */
export const field = (id: string, label: string, type: FieldSpec['type'], rest: Omit<FieldSpec, 'id' | 'label' | 'type'>): FieldSpec => ({ id, label, type, ...rest });

/** The element a field's label names (framework fields carry no id of their own), inside the page. */
function fieldElement(label: string): Element | null {
  if (typeof document === 'undefined') return null;
  for (const l of document.querySelectorAll<HTMLLabelElement>('.axp-media-drop label[for]')) {
    if ((l.textContent ?? '').replace(/\s*\*$/, '').trim() === label) return document.getElementById(l.htmlFor);
  }
  return null;
}

/** One field of the page as a console-control target (relative: the view's scope puts `view:media-drop/` in front). */
export function fieldTarget(f: FieldSpec): ControlTargetDef {
  return {
    address: `setting:mediadrop.${f.id}`, kind: 'setting', label: f.label, detail: `${TITLE} · ${f.type === 'choice' ? 'Choice' : f.type === 'number' ? 'Slider' : f.type === 'toggle' ? 'Switch' : 'Field'}`,
    icon: f.type === 'choice' ? 'list' : f.type === 'number' ? 'sliders' : f.type === 'toggle' ? 'check' : 'edit', keywords: ['media drop', f.id, ...(f.keywords ?? [])],
    can: ['state', 'set', 'focus', 'open'],
    element: () => fieldElement(f.label),
    get: f.get,
    set: (value) => {
      if (f.disabled?.()) return `${f.label} can't be changed right now`;
      const raw = String(value ?? '').trim();
      if (f.type === 'number') {
        const n = Number(raw);
        if (!raw || !Number.isFinite(n)) return `${f.label} takes a number`;
        if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) return `${f.label} goes from ${f.min} to ${f.max}`;
      }
      return f.set(raw) || undefined;
    },
    isDisabled: () => !!f.disabled?.(),
    state: () => ({ type: f.type, ...(f.options ? { options: f.options() } : {}), ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}), ...(f.step !== undefined ? { step: f.step } : {}) }),
  };
}

/* ---------- sections: every container of the page folds to its header line ---------- */

/** The containers of the page, in the order they show. A folded one is only its header line. */
export const SECTIONS = [
  { id: 'drop', title: 'Drop files', icon: 'upload' },
  { id: 'uploads', title: 'Uploads', icon: 'upload' },
  { id: 'tools', title: 'Tools', icon: 'sliders' },
  { id: 'voice-cut', title: 'Voice Cut', icon: 'cut' },
  { id: 'preview', title: 'Preview', icon: 'eye' },
  { id: 'folders', title: 'Folders', icon: 'folder' },
  { id: 'files', title: 'Files', icon: 'folder' },
] as const;
export type SectionId = (typeof SECTIONS)[number]['id'];

/** Where the folded sections are remembered (their ids, comma separated), so the page comes back the way it was left. */
export const SECTIONS_KEY = 'media-drop.sections.folded';

/** The sections on screen right now (the page keeps it), so "all" and the menu reach only what shows. */
export const sections: { shown: SectionId[] } = { shown: [] };

export function foldedSections(rt: AxfRuntime): SectionId[] {
  let saved: unknown;
  try { saved = rt.settings.get(SECTIONS_KEY); } catch { saved = ''; }
  const ids = String(saved ?? '').split(',');
  return SECTIONS.map((s) => s.id).filter((id) => ids.includes(id));
}

/** Fold (or open) these sections and remember it. */
export function setFolded(rt: AxfRuntime, ids: readonly SectionId[], folded: boolean): void {
  const now = new Set(foldedSections(rt));
  for (const id of ids) { if (folded) now.add(id); else now.delete(id); }
  rt.settings.set(SECTIONS_KEY, SECTIONS.map((s) => s.id).filter((id) => now.has(id)).join(','));
}

/** The section a command names: its id or its title ("files", "drop files", "voice cut"). */
export function sectionNamed(word: string): SectionId | null {
  const w = word.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const hit = SECTIONS.find((s) => s.id === w || s.title.toLowerCase().replace(/\s+/g, '-') === w) ?? (w === 'drop-zone' || w === 'upload' ? SECTIONS[0] : undefined);
  return hit ? hit.id : null;
}

/** Fold one section by name: how = collapse, expand, or nothing to flip it. Answers true when it did. */
export function foldSection(rt: AxfRuntime, word: string, how = ''): boolean {
  const id = sectionNamed(word);
  if (!id) { rt.toast(word.trim() ? `There is no section called ${word.trim()}. The sections: ${SECTIONS.map((s) => s.title).join(', ')}.` : 'Name the section.', 'warning', TITLE); return false; }
  const h = how.trim().toLowerCase();
  const to = /^(collapse|close|fold|hide|shut)$/.test(h) ? true : /^(expand|open|unfold|show)$/.test(h) ? false : h ? null : !foldedSections(rt).includes(id);
  if (to === null) { rt.toast(`A section takes collapse or expand, not "${how.trim()}".`, 'warning', TITLE); return false; }
  setFolded(rt, [id], to);
  return true;
}

/** Fold (or open) every section on screen; none on screen (the page is closed) = all of them. Answers how many. */
export function foldAll(rt: AxfRuntime, folded: boolean): number {
  const ids = sections.shown.length ? sections.shown : SECTIONS.map((s) => s.id);
  setFolded(rt, ids, folded);
  return ids.length;
}
