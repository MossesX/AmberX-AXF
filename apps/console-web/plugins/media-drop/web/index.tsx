/**
 * Media Drop console plugin (ai.amberx.axf.console.media-drop): its page (`view:media-drop`, in the console or by itself in its own browser tab), its
 * tab under Settings → Plugins (upload choices, Voice Cut defaults, install and uninstall), its entries in the Plugins
 * menu, and its actions (the page's and the Voice Cut tool's). Every button of the page is a console-control target by itself (framework Button); the
 * actions below are the same things by name, for menus, voice and remote callers.
 * Nothing outside this folder names the plugin: the console finds it by folder, and what must be known outside is
 * added by install.mjs and removed by uninstall.mjs (outside.mjs).
 */
import type { AxfRuntime } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { openStandalone, page } from './api';
import { voiceCut } from './voicecut';
import { DEFAULTS, FOLDER, ID, KEYS, ON_EXISTS, ON_EXISTS_LABELS, PARALLEL_MAX, PARALLEL_MIN, SORTS, SORT_LABELS, TITLE, VIEW_ID, choiceNamed, cleanFolder, splitPath } from './core';
import { appMenu } from './menu';
import { MediaDropPage } from './page';
import { uploader } from './uploader';

function registerActions(rt: AxfRuntime): void {
  const open = () => rt.navigate(VIEW_ID);
  rt.actions.register('media-drop.open', open, { label: 'Open Media Drop', effect: 'navigate' });
  rt.actions.register('media-drop.open-tab', () => openStandalone(), { label: 'Open Media Drop by itself in a new browser tab', effect: 'navigate' });
  rt.actions.register('media-drop.choose', () => { open(); page.pick('files'); }, { label: 'Media Drop: choose files to upload', effect: 'navigate' });
  rt.actions.register('media-drop.photos', () => { open(); page.pick('photos'); }, { label: 'Media Drop: choose photos and videos to upload', effect: 'navigate' });
  rt.actions.register('media-drop.camera', () => { open(); page.pick('camera'); }, { label: 'Media Drop: record with the camera and upload', effect: 'navigate' });
  rt.actions.register('media-drop.refresh', () => page.refresh(), { label: 'Media Drop: read the files again', effect: 'read' });
  rt.actions.register('media-drop.folder', ([folder = '']) => {
    const f = cleanFolder(folder);
    if (folder && !f) { rt.toast(`"${folder}" can't be a folder.`, 'warning', TITLE); return; }
    page.setFolder(f); page.setPreview(''); open();
  }, { label: 'Media Drop: show a folder (none = every folder)', params: true, effect: 'navigate' });
  rt.actions.register('media-drop.new-folder', () => { open(); page.setNaming(true); }, { label: 'Media Drop: new folder', effect: 'navigate' });
  rt.actions.register('media-drop.preview', ([...parts]) => {
    const path = parts.join(':'); // a file name may hold a colon
    if (path && !splitPath(path)) { rt.toast('Name the file as folder/name.', 'warning', TITLE); return; }
    const at = splitPath(path);
    if (at) page.setFolder(at.folder);
    page.setPreview(path); open();
  }, { label: 'Media Drop: play or look at a file (folder/name; none closes the preview)', params: true, effect: 'navigate' });
  // Voice Cut: every control of the tool, by name
  rt.actions.register('media-drop.voice-cut', ([...parts]) => {
    const path = parts.join(':'); // a file name may hold a colon
    const at = splitPath(path);
    if (path && !at) { rt.toast('Name the clip as folder/name.', 'warning', TITLE); return; }
    if (at) page.setFolder(at.folder);
    voiceCut.show(at ? path : undefined); open();
  }, { label: 'Media Drop: open Voice Cut (folder/name picks the clip)', params: true, effect: 'navigate' });
  rt.actions.register('media-drop.voice-cut-close', () => voiceCut.close(), { label: 'Media Drop: close Voice Cut', effect: 'navigate' });
  rt.actions.register('media-drop.voice-cut-set', ([name = '', value = '']) => {
    const key = choiceNamed(name);
    if (!key) { rt.toast(`Voice Cut has no setting "${name}": buffer, merge-gap or sensitivity.`, 'warning', TITLE); return; }
    if (!value.trim() || !Number.isFinite(Number(value))) { rt.toast(`Give a number for ${name}.`, 'warning', TITLE); return; }
    voiceCut.set(key, Number(value));
  }, { label: 'Media Drop: set a Voice Cut number for this run (buffer, merge-gap or sensitivity, then the value)', params: true, effect: 'write' });
  rt.actions.register('media-drop.voice-cut-reset', () => voiceCut.reset(), { label: 'Media Drop: put the Voice Cut numbers back to the defaults', effect: 'write' });
  rt.actions.register('media-drop.voice-cut-find', () => { voiceCut.show(); open(); void voiceCut.preview(); }, { label: 'Media Drop: Voice Cut, find the voice sections of the clip', effect: 'write' });
  rt.actions.register('media-drop.voice-cut-run', () => { voiceCut.show(); open(); void voiceCut.run(); }, { label: 'Media Drop: Voice Cut, cut the clip to its voice sections and join them', effect: 'write' });
  rt.actions.register('media-drop.voice-cut-stop', () => void voiceCut.stop(), { label: 'Media Drop: stop the Voice Cut job', effect: 'write' });
  rt.actions.register('media-drop.voice-cut-play', ([n = '']) => {
    if (voiceCut.playSection(Number(n))) open();
    else rt.toast(voiceCut.get().plan ? `There is no section ${n || '(none given)'}.` : 'Find voice first.', 'warning', TITLE);
  }, { label: 'Media Drop: Voice Cut, play a found section (its number)', params: true, effect: 'navigate' });
  rt.actions.register('media-drop.voice-cut-get', () => void voiceCut.setup(), { label: 'Media Drop: get what Voice Cut is missing (the voice model, ffmpeg)', effect: 'write' });
  rt.actions.register('media-drop.pause-all', () => uploader.pauseAll(), { label: 'Media Drop: pause every upload', effect: 'write' });
  rt.actions.register('media-drop.resume-all', () => uploader.resumeAll(), { label: 'Media Drop: resume every upload', effect: 'write' });
  rt.actions.register('media-drop.clear-finished', () => uploader.clearFinished(), { label: 'Media Drop: clear finished uploads', effect: 'write' });
}

export const plugin: AxfWebLibrary = {
  id: ID,
  label: TITLE,
  version: '0.3.0',
  register: registerActions,
  appMenu,
  // literal id, title and icon: scripts/control-inventory.mjs and menu-reach read them
  views: { 'media-drop': { title: 'Media Drop', icon: 'upload', keywords: ['upload', 'files', 'clips', 'videos', 'photos', 'camera roll', 'audio', 'drop', 'media', 'voice cut', 'cut silence'], render: () => <MediaDropPage /> } },
  nav: { label: 'Docs & media', items: [{ id: 'media-drop', label: 'Media Drop', icon: 'upload', view: 'media-drop' }] },
  opens: 'main',
  settingsTabs: [{ id: FOLDER, label: 'Media Drop', icon: 'upload', parent: 'plugins', order: 58, description: 'Uploads for Claude and the tools that work on them: where uploads go, Voice Cut defaults, install and uninstall.' }],
  settings: [{
    id: 'media-drop.uploads', label: 'Uploads', icon: 'upload', tab: FOLDER, order: 5,
    description: 'Where files go and how they are sent.',
    settings: [
      { key: KEYS.folder, label: 'Default folder', kind: 'text', default: DEFAULTS.folder, description: 'Where uploads go while the page shows every folder. Made on the first upload.' },
      { key: KEYS.onExists, label: 'When the name is taken', kind: 'choice', default: DEFAULTS.onExists, options: ON_EXISTS.map((v) => ({ value: v, label: ON_EXISTS_LABELS[v] })), description: 'What happens to an upload whose name is already in the folder.' },
      { key: KEYS.parallel, label: 'Uploads at a time', kind: 'number', default: DEFAULTS.parallel, min: PARALLEL_MIN, max: PARALLEL_MAX, step: 1, description: 'How many files are sent at once. One is the gentlest on a phone connection.' },
      { key: KEYS.thumbnails, label: 'Show thumbnails', kind: 'toggle', default: DEFAULTS.thumbnails, description: 'Pictures and the first frame of videos in the file list. Off saves data on a phone.' },
      { key: KEYS.sort, label: 'File order', kind: 'choice', default: DEFAULTS.sort, options: SORTS.map((v) => ({ value: v, label: SORT_LABELS[v] })), description: 'How the file list is ordered.' },
    ],
  }, {
    id: 'media-drop.voicecut', label: 'Voice Cut defaults', icon: 'cut', tab: FOLDER, order: 10,
    settings: [
      { key: KEYS.buffer, label: 'Buffer around each voice part (seconds)', kind: 'number', default: DEFAULTS.buffer, min: 0, max: 60, step: 1, description: 'Kept before and after every part where a voice is heard.' },
      { key: KEYS.mergeGap, label: 'Join parts closer than (seconds)', kind: 'number', default: DEFAULTS.mergeGap, min: 0, max: 120, step: 1, description: 'Voice parts nearer to each other than this count as one.' },
      { key: KEYS.sensitivity, label: 'Sensitivity', kind: 'slider', default: DEFAULTS.sensitivity, min: 0, max: 100, step: 5, description: 'Higher finds quieter voices and may let more music through.' },
    ],
  }],
  settingsPanels: [{ id: 'media-drop.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
