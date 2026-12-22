/**
 * Media Drop commands (console-control@1: every menu item and button is reachable by voice, REST and MCP as an action).
 * Each one reaches the mounted Media Drop through MEDIA_DROP_EVENT; in the console it opens the page first.
 */
import { themeSwitchPair, type AxfRuntime } from '@console/axf/core';

export const MEDIA_DROP_EVENT = 'axp-uploads:command';
export const MEDIA_DROP_VIEW = 'media-drop';
/** The standalone page (vite builds plugins/<folder>/web/*.page.html next to the console). */
export const MEDIA_DROP_PAGE = '/plugins/uploads/web/media-drop.page.html';

export type MediaDropCommand = 'pick' | 'camera' | 'roll' | 'new-folder' | 'refresh' | 'pause-all' | 'resume-all' | 'clear-done'
  // the folder bar and the folder list
  | 'folder' | 'make-folder' | 'new-folder-cancel' | 'remove-folder'
  // a file card (args: the file name in the open folder)
  | 'preview' | 'preview-close' | 'download' | 'copy-path' | 'rename' | 'rename-save' | 'rename-cancel' | 'delete'
  // an upload row (args: the upload's name) and an unfinished upload
  | 'upload-pause' | 'upload-resume' | 'upload-keep-both' | 'upload-replace' | 'upload-cancel' | 'discard'
  // Tools → Voice Cut
  | 'voice-cut' | 'voice-cut-preview' | 'voice-cut-run' | 'voice-cut-stop' | 'voice-cut-close'
  | 'voice-cut-clip' | 'voice-cut-set' | 'voice-cut-reset' | 'voice-cut-get-model' | 'voice-cut-play';

/** What MEDIA_DROP_EVENT carries: the command and its arguments (`media-drop.rename:clip.mp4:trip.mp4` → ['clip.mp4', 'trip.mp4']). */
export interface MediaDropEvent { cmd: MediaDropCommand; args: string[] }

/** Voice Cut's settings by their spoken names (`media-drop.voice-cut-set:<name>:<value>`). */
export const VOICE_CUT_SETTINGS = ['buffer', 'merge-gap', 'sensitivity', 'shortest'] as const;

export function sendCommand(cmd: MediaDropCommand, ...args: string[]): void {
  window.dispatchEvent(new CustomEvent<MediaDropEvent>(MEDIA_DROP_EVENT, { detail: { cmd, args } }));
}

/** The command a MEDIA_DROP_EVENT carries. */
export function commandOf(e: Event): MediaDropEvent {
  return (e as CustomEvent<MediaDropEvent>).detail;
}

/** `name:rest:of:it` split by the dispatcher back into the first argument and the rest (file names may hold colons). */
export function splitArgs(args: string[]): [string, string] {
  return [args[0] ?? '', args.slice(1).join(':')];
}

export function openMediaDropTab(): void {
  window.open(MEDIA_DROP_PAGE, 'axf-media-drop', 'noopener');
}

/**
 * Registers `media-drop.<command>` for every button, field and control on the page (literal ids, so
 * check-action-commands and console-control see them), plus `media-drop.open-tab` in the console, or
 * `media-drop.console` and the light / dark / system looks on the standalone page. Returns the ids.
 * Commands that name a file take it as an argument: `media-drop.preview:clip.mp4`.
 */
export function registerMediaDropActions(rt: AxfRuntime, where: 'console' | 'standalone'): string[] {
  const go = (cmd: MediaDropCommand) => (args: string[] = []) => {
    // in the console the page may not be open yet: open it, then let it mount before the command arrives
    if (where === 'console' && rt.getState().view !== MEDIA_DROP_VIEW) { rt.navigate(MEDIA_DROP_VIEW); setTimeout(() => sendCommand(cmd, ...args), 50); return; }
    sendCommand(cmd, ...args);
  };
  const ids: string[] = [];
  const on = (id: string, cmd: MediaDropCommand, meta: { label: string; params?: boolean; effect?: 'navigate' | 'read' | 'write' | 'destructive' }) => {
    rt.actions.register(id, go(cmd), meta);
    ids.push(id);
  };
  // the page toolbar and the app menu
  on('media-drop.pick', 'pick', { label: 'Media Drop: upload files', effect: 'write' });
  on('media-drop.camera', 'camera', { label: 'Media Drop: take a photo or video', effect: 'write' });
  on('media-drop.roll', 'roll', { label: 'Media Drop: pick from the camera roll', effect: 'write' });
  on('media-drop.new-folder', 'new-folder', { label: 'Media Drop: new folder', effect: 'write' });
  on('media-drop.refresh', 'refresh', { label: 'Media Drop: refresh the file list', effect: 'read' });
  on('media-drop.pause-all', 'pause-all', { label: 'Media Drop: pause every upload', effect: 'write' });
  on('media-drop.resume-all', 'resume-all', { label: 'Media Drop: resume every paused upload', effect: 'write' });
  on('media-drop.clear-done', 'clear-done', { label: 'Media Drop: clear finished uploads', effect: 'write' });
  // the folder picker, the path buttons (Top and each crumb), the new-folder field and Remove folder
  on('media-drop.folder', 'folder', { label: 'Media Drop: open a folder (none = the top folder)', params: true, effect: 'navigate' });
  on('media-drop.make-folder', 'make-folder', { label: 'Media Drop: make the new folder (optionally named)', params: true, effect: 'write' });
  on('media-drop.new-folder-cancel', 'new-folder-cancel', { label: 'Media Drop: cancel the new folder', effect: 'write' });
  on('media-drop.remove-folder', 'remove-folder', { label: 'Media Drop: remove the open folder (only when empty)', effect: 'destructive' });
  // a file card: Preview (and its thumbnail), Download, Voice Cut, Copy path, Rename, Delete; Close preview
  on('media-drop.preview', 'preview', { label: 'Media Drop: preview a file', params: true, effect: 'navigate' });
  on('media-drop.preview-close', 'preview-close', { label: 'Media Drop: close the preview', effect: 'navigate' });
  on('media-drop.download', 'download', { label: 'Media Drop: download a file', params: true, effect: 'read' });
  on('media-drop.copy-path', 'copy-path', { label: 'Media Drop: copy a file\'s path on the VPS', params: true, effect: 'read' });
  on('media-drop.rename', 'rename', { label: 'Media Drop: rename a file (name, or name:new name)', params: true, effect: 'write' });
  on('media-drop.rename-save', 'rename-save', { label: 'Media Drop: save the new name', effect: 'write' });
  on('media-drop.rename-cancel', 'rename-cancel', { label: 'Media Drop: cancel the rename', effect: 'write' });
  on('media-drop.delete', 'delete', { label: 'Media Drop: delete a file from the VPS', params: true, effect: 'destructive' });
  // an upload row: Pause, Resume / Retry, Keep both, Replace, Cancel; an unfinished upload's Discard
  on('media-drop.upload-pause', 'upload-pause', { label: 'Media Drop: pause an upload', params: true, effect: 'write' });
  on('media-drop.upload-resume', 'upload-resume', { label: 'Media Drop: resume or retry an upload', params: true, effect: 'write' });
  on('media-drop.upload-keep-both', 'upload-keep-both', { label: 'Media Drop: keep both (send the upload under a new name)', params: true, effect: 'write' });
  on('media-drop.upload-replace', 'upload-replace', { label: 'Media Drop: replace the file on the VPS with the upload', params: true, effect: 'destructive' });
  on('media-drop.upload-cancel', 'upload-cancel', { label: 'Media Drop: cancel an upload', params: true, effect: 'write' });
  on('media-drop.discard', 'discard', { label: 'Media Drop: throw away an upload that stopped part way', params: true, effect: 'destructive' });
  // Tools → Voice Cut: keep only the parts of a clip where someone speaks (server/voicecut.py)
  on('media-drop.voice-cut', 'voice-cut', { label: 'Media Drop: Voice Cut (keep only where someone speaks)', effect: 'navigate' });
  on('media-drop.voice-cut-clip', 'voice-cut-clip', { label: 'Voice Cut: pick the clip (opens Voice Cut on it)', params: true, effect: 'navigate' });
  on('media-drop.voice-cut-set', 'voice-cut-set', { label: 'Voice Cut: set buffer, merge-gap (seconds), sensitivity (%) or shortest (seconds)', params: true, effect: 'write' });
  on('media-drop.voice-cut-reset', 'voice-cut-reset', { label: 'Voice Cut: reset the settings', effect: 'write' });
  on('media-drop.voice-cut-get-model', 'voice-cut-get-model', { label: 'Voice Cut: get the Silero VAD model', effect: 'write' });
  on('media-drop.voice-cut-preview', 'voice-cut-preview', { label: 'Voice Cut: find the voice sections', effect: 'write' });
  on('media-drop.voice-cut-play', 'voice-cut-play', { label: 'Voice Cut: play a section found (its number)', params: true, effect: 'navigate' });
  on('media-drop.voice-cut-run', 'voice-cut-run', { label: 'Voice Cut: cut and join into a new file', effect: 'write' });
  on('media-drop.voice-cut-stop', 'voice-cut-stop', { label: 'Voice Cut: stop', effect: 'write' });
  on('media-drop.voice-cut-close', 'voice-cut-close', { label: 'Voice Cut: close', effect: 'navigate' });
  if (where === 'console') {
    rt.actions.register('media-drop.open-tab', () => openMediaDropTab(), { label: 'Media Drop: open in its own tab', effect: 'navigate' });
    return [...ids, 'media-drop.open-tab'];
  }
  rt.actions.register('media-drop.console', () => { window.open('/', 'axf-console'); }, { label: 'Media Drop: open the Dev Console', effect: 'navigate' });
  rt.actions.register('media-drop.light', () => setLookMode(rt, 'light'), { label: 'Media Drop: light look', effect: 'write' });
  rt.actions.register('media-drop.dark', () => setLookMode(rt, 'dark'), { label: 'Media Drop: dark look', effect: 'write' });
  rt.actions.register('media-drop.system', () => setLookMode(rt, 'system'), { label: 'Media Drop: match the device', effect: 'write' });
  return [...ids, 'media-drop.console', 'media-drop.light', 'media-drop.dark', 'media-drop.system'];
}

/** Light / dark on the standalone page: the theme-switch asset's pair (no colour theme named in code). */
export const LOOK_MODES = ['light', 'dark', 'system'] as const;
export type LookMode = (typeof LOOK_MODES)[number];
const MODE_KEY = 'axp-uploads:look';
let followSystem: (() => void) | null = null;

export function savedLookMode(): LookMode {
  try { const m = localStorage.getItem(MODE_KEY); return (LOOK_MODES as readonly string[]).includes(m ?? '') ? (m as LookMode) : 'system'; } catch { return 'system'; }
}

export function setLookMode(rt: AxfRuntime, mode: LookMode): void {
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  const pair = themeSwitchPair(rt.getState().active['color-theme'], rt.asset('theme-switch').data, rt.registry.list('theme-switch').map((a) => a.data as { light?: unknown; dark?: unknown }));
  const dark = mode === 'dark' || (mode === 'system' && !!mq?.matches);
  rt.swap('color-theme', dark ? pair.dark : pair.light);
  followSystem?.();
  followSystem = null;
  if (mode === 'system' && mq) {
    const on = () => setLookMode(rt, 'system');
    mq.addEventListener('change', on);
    followSystem = () => mq.removeEventListener('change', on);
  }
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* storage off: this page only */ }
}
