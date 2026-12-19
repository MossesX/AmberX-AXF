/**
 * Media Drop: what the page's buttons do, in one place, so a tap, a menu item, voice and a remote command
 * (console-control@1: REST, MCP, the CLI) run the same code and say the same thing when it worked or didn't.
 *
 *   files     download, copy the path Claude reads, rename, delete (a file is named folder/name)
 *   folders   make, delete with everything in it
 *   uploads   pause, resume (also "try again"), cancel one upload by name
 *   tools     show a tool ready to run on a file (or open its own screen), run it, set one of its settings
 *
 * The page calls these from its buttons; index.tsx registers each as an action of its own (`function:mediadrop.<x>`).
 * Fields, selects and sliders are addressed too: `fieldTarget` makes the console-control target the page registers for
 * each (`view:media-drop/setting:mediadrop.<x>`: state reads it, set changes it, focus shows it).
 */
import type { AxfRuntime } from '@console/axf/core';
import type { ControlTargetDef } from '@console/axf/react';
import { createFolder, deleteFile, deleteFolder, downloadFile, listFiles, page, renameFile, tools } from './api';
import { TITLE, UPLOAD_VERBS, VIEW_ID, cleanFolder, cleanName, filePath, splitPath, uploadCan, uploadsNamed, type FileRow, type UploadVerb } from './core';
import { acceptsLabel, jobSummary, settingNamed, takes, toolNamed, valueLabel, type MediaTool } from './tools';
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
