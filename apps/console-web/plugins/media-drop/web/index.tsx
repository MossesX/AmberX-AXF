/**
 * Media Drop console plugin (ai.amberx.axf.console.media-drop): its page (`view:media-drop`, in the console or by itself in its own browser tab), its
 * tab under Settings → Plugins (upload choices, Voice Cut defaults, install and uninstall), its entries in the Plugins
 * menu, a file's right-click menu (menu.ts fileMenu, with Run tool listing the tools that take it), and its actions
 * (the page's, the Tools tab's and the Voice Cut tool's). Everything on the page is a console-control@1 command:
 * every button is a target by itself (framework Button), every select, field and slider is one the page registers
 * (`setting:mediadrop.<x>`), and the actions below are the same things by name (`function:mediadrop.<x>`), for menus,
 * voice, REST and MCP. Their ids start with `mediadrop` in one word: the console asks for a confirm on any id that holds
 * the word "drop" (or delete, reset, clear) by itself, and only the ones that delete something should need one.
 * Nothing outside this folder names the plugin: the console finds it by folder, and what must be known outside is
 * added by install.mjs and removed by uninstall.mjs (outside.mjs).
 */
import type { AxfRuntime } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { listedFiles, openStandalone, page, tools, voiceClean } from './api';
import { captionPreview } from './captions';
import { CaptionsDialog } from './captionsDialog';
import { voiceCut, voiceCutSetup } from './voicecut';
import { VoiceCutDialog } from './voicecutDialog';
import { CAPTIONS_DIALOG, SECTIONS, VOICE_CUT_DIALOG, askRemove, configureCaptions, configureTool, configureVoiceCut, copyPath, download, fileNamed, findParts, foldAll, foldSection, foldedSections, makeFolder, preset, previewVoiceCut, remove, removeFolder, rename, runTool, runWithPreset, sections, setToolSetting, togglePart, upload, useTool } from './commands';
import { DEFAULTS, FOLDER, ID, KEYS, ON_EXISTS, ON_EXISTS_LABELS, PARALLEL_MAX, PARALLEL_MIN, SORTS, SORT_LABELS, TITLE, VIEW_ID, choiceNamed, cleanFolder, kindNamed, sortNamed, splitPath } from './core';
import { FILE_CTX, SECTION_CTX, appMenu, fileMenu, sectionMenu } from './menu';
import { MediaDropPage } from './page';
import { ToolSettingsDialog } from './toolDialog';
import { TOOL_DIALOG } from './tools';
import { TOOL_ID as VOICE_CLEAN } from './voiceclean';
import { uploader } from './uploader';

function registerActions(rt: AxfRuntime): void {
  const open = () => rt.navigate(VIEW_ID);
  rt.actions.register('mediadrop.open', open, { label: 'Open Media Drop', effect: 'navigate' });
  rt.actions.register('mediadrop.open-tab', () => openStandalone(), { label: 'Open Media Drop by itself in a new browser tab', effect: 'navigate' });
  rt.actions.register('mediadrop.choose', () => { open(); page.pick('files'); }, { label: 'Media Drop: choose files to upload', effect: 'navigate' });
  rt.actions.register('mediadrop.photos', () => { open(); page.pick('photos'); }, { label: 'Media Drop: choose photos and videos to upload', effect: 'navigate' });
  rt.actions.register('mediadrop.camera', () => { open(); page.pick('camera'); }, { label: 'Media Drop: record with the camera and upload', effect: 'navigate' });
  rt.actions.register('mediadrop.refresh', () => page.refresh(), { label: 'Media Drop: read the files again', effect: 'read' });
  rt.actions.register('mediadrop.folder', ([folder = '']) => {
    const f = cleanFolder(folder);
    if (folder && !f) { rt.toast(`"${folder}" can't be a folder.`, 'warning', TITLE); return; }
    page.setFolder(f); page.setPreview(''); open();
  }, { label: 'Media Drop: show a folder (none = every folder)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.new-folder', () => { open(); page.setNaming(true); }, { label: 'Media Drop: new folder', effect: 'navigate' });
  rt.actions.register('mediadrop.preview', ([...parts]) => {
    const path = parts.join(':'); // a file name may hold a colon
    if (path && !splitPath(path)) { rt.toast('Name the file as folder/name.', 'warning', TITLE); return; }
    const at = splitPath(path);
    if (at) page.setFolder(at.folder);
    page.setPreview(path); open();
  }, { label: 'Media Drop: play or look at a file (folder/name; none closes the preview)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.preview-close', () => page.setPreview(''), { label: 'Media Drop: close the preview', effect: 'navigate' });
  // the new-folder field and its two buttons
  rt.actions.register('mediadrop.make-folder', ([...parts]) => {
    const name = parts.join(':') || page.get().newFolder; // no name given: what the field holds
    if (!name.trim()) { rt.toast('Give the folder a name.', 'warning', TITLE); return; }
    open(); void makeFolder(rt, name);
  }, { label: 'Media Drop: make a folder (its name; none = what the Folder name field holds)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.new-folder-cancel', () => page.setNaming(false), { label: 'Media Drop: close the new folder field', effect: 'navigate' });
  rt.actions.register('mediadrop.folder-delete', ([...parts]) => void removeFolder(rt, parts.join(':') || page.get().folder), { label: 'Media Drop: delete a folder with everything in it (its name; none = the folder shown)', params: true, effect: 'destructive' });
  // the filters above the file list
  rt.actions.register('mediadrop.find', ([...parts]) => { page.setQuery(parts.join(':')); open(); }, { label: 'Media Drop: find files by name or folder (the words; none clears it)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.show', ([word = '']) => {
    const k = kindNamed(word);
    if (k === null) { rt.toast(`Show takes videos, audio, pictures, other or everything, not "${word}".`, 'warning', TITLE); return; }
    page.setKind(k); open();
  }, { label: 'Media Drop: show one kind of file (videos, audio, pictures, other; none = everything)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.order', ([word = '']) => {
    const o = sortNamed(word);
    if (!o) { rt.toast(`Order takes newest, oldest, name or largest, not "${word}".`, 'warning', TITLE); return; }
    rt.settings.set(KEYS.sort, o);
  }, { label: 'Media Drop: order the files (newest, oldest, name or largest)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.show-everything', () => page.showEverything(), { label: 'Media Drop: show everything (empty Find and Show)', effect: 'navigate' });
  // one file, named folder/name (a file name may hold a colon, so the parts are put back together)
  rt.actions.register('mediadrop.file-download', ([...parts]) => void fileNamed(rt, parts.join(':')).then((f) => f && download(rt, f)), { label: 'Media Drop: download a file (folder/name)', params: true, effect: 'read' });
  rt.actions.register('mediadrop.file-path', ([...parts]) => void fileNamed(rt, parts.join(':')).then((f) => f && copyPath(rt, f)), { label: 'Media Drop: copy the path Claude reads a file at (folder/name)', params: true, effect: 'read' });
  rt.actions.register('mediadrop.file-rename', ([path = '', ...to]) => {
    if (!path.trim()) { rt.toast('Give the file and its new name: folder/name, then the new name.', 'warning', TITLE); return; }
    // no new name: the file's own New name field opens on its card, ready to type in
    if (!to.join(':').trim()) { void fileNamed(rt, path).then((f) => { if (!f) return; tools.setTab('files'); if (page.get().folder && page.get().folder !== f.folder) page.setFolder(f.folder); page.setRenaming(path); open(); }); return; }
    void fileNamed(rt, path).then(async (f) => { if (f && await rename(rt, f, to.join(':'))) rt.toast(`${f.name} is now ${to.join(':')}.`, 'success', TITLE); });
  }, { label: 'Media Drop: rename a file (folder/name, then the new name; no new name opens its New name field)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.file-delete', ([...parts]) => void fileNamed(rt, parts.join(':')).then((f) => f && remove(rt, f)), { label: 'Media Drop: delete a file (folder/name)', params: true, effect: 'destructive' });
  rt.actions.register('mediadrop.file-delete-ask', ([...parts]) => void fileNamed(rt, parts.join(':')).then((f) => f && askRemove(rt, f)), { label: 'Media Drop: delete a file after asking, as its right-click menu does (folder/name)', params: true, effect: 'destructive' });
  // the tabs of the page, and the Tools tab: every control of it, by name
  rt.actions.register('mediadrop.files', () => { tools.setTab('files'); open(); }, { label: 'Media Drop: show the Files tab', effect: 'navigate' });
  rt.actions.register('mediadrop.tools', () => { tools.show(); open(); }, { label: 'Media Drop: show the Tools tab', effect: 'navigate' });
  rt.actions.register('mediadrop.tool', ([name = '', ...parts]) => {
    if (!name.trim()) { tools.show(); open(); return; }
    void useTool(rt, name, parts.join(':')); // a file name may hold a colon
  }, { label: 'Media Drop: show a tool ready to run (its name, then folder/name of the file; a tool with a screen of its own opens there)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.tool-file', ([...parts]) => {
    const path = parts.join(':');
    if (path && !splitPath(path)) { rt.toast('Name the file as folder/name.', 'warning', TITLE); return; }
    if (!path) { tools.setFile(''); return; }
    void fileNamed(rt, path).then((f) => { if (f) { tools.show(undefined, path); open(); } });
  }, { label: 'Media Drop: pick the file a tool runs on (folder/name; none = no file)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.tool-set', ([name = '', ...value]) => {
    if (!name.trim() || !value.join(':').trim()) { rt.toast('Give the setting and its value.', 'warning', TITLE); return; }
    setToolSetting(rt, name, value.join(':'));
  }, { label: 'Media Drop: change a setting of the picked tool for this run (the setting, then the value)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.tool-configure', ([name = '', ...parts]) => void configureTool(rt, name, parts.join(':')), { label: 'Media Drop: open a tool\'s settings in their dialog (its name, then folder/name of the file to run it on; none = the tool picked in the Tools tab)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.tool-settings-close', () => rt.closeDialog(), { label: 'Media Drop: close the settings dialog that shows (a tool\'s, Configure voice cut or Configure captions); the settings are kept', effect: 'navigate' });
  rt.actions.register('mediadrop.tool-defaults', () => tools.reset(), { label: 'Media Drop: put the picked tool\'s settings back to its defaults', effect: 'write' });
  rt.actions.register('mediadrop.tool-run', ([name = '', ...parts]) => void runTool(rt, name, parts.join(':')), { label: 'Media Drop: run a tool on a file (its name, then folder/name; none = the tool and the file picked in the Tools tab)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.tool-stop', () => void tools.stop(), { label: 'Media Drop: stop the tool that is running', effect: 'write' });
  rt.actions.register('mediadrop.tools-refresh', () => void tools.load(), { label: 'Media Drop: read the list of tools again', effect: 'read' });
  // Voice Clean's presets: its settings kept under a name (picking one is its Preset setting: mediadrop.tool-set:preset:<name>)
  rt.actions.register('mediadrop.voice-clean-preset-save', ([...parts]) => void voiceClean.save(parts.join(':')).then((said) => rt.toast(said.message, said.ok ? 'success' : 'warning', TITLE)), { label: 'Media Drop: keep Voice Clean\'s settings as they stand in the Tools tab under a name, as a preset (the name)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.voice-clean-preset-delete', ([...parts]) => void voiceClean.remove(parts.join(':')).then((said) => rt.toast(said.message, said.ok ? 'success' : 'warning', TITLE)), { label: 'Media Drop: delete one of Voice Clean\'s presets (its name)', params: true, effect: 'destructive' });
  // presets of the two dialogs (voice cut, captions): load one into the settings, keep the settings under a name, rename, delete, make one the default, run with one
  rt.actions.register('mediadrop.preset-load', ([whose = '', ...name]) => void preset(rt, 'load', whose, name.join(':')), { label: 'Media Drop: load a preset into the settings (voice cut or captions, then the preset\'s name; custom = the settings as they stand)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.preset-save', ([whose = '', ...name]) => void preset(rt, 'save', whose, name.join(':')), { label: 'Media Drop: keep the settings as they stand under a name, as a preset (voice cut or captions, then the name)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.preset-rename', ([whose = '', name = '', ...to]) => void preset(rt, 'rename', whose, name, to.join(':')), { label: 'Media Drop: give a preset another name (voice cut or captions, the preset, then the new name)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.preset-delete', ([whose = '', ...name]) => void preset(rt, 'delete', whose, name.join(':')), { label: 'Media Drop: delete a preset (voice cut or captions, then the preset\'s name)', params: true, effect: 'destructive' });
  rt.actions.register('mediadrop.preset-default', ([whose = '', ...name]) => void preset(rt, 'default', whose, name.join(':')), { label: 'Media Drop: make a preset the one the settings start from (voice cut or captions, then the preset\'s name; no name = no default)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.preset-run', ([whose = '', name = '', ...parts]) => void runWithPreset(rt, whose, name, parts.join(':')), { label: 'Media Drop: run voice cut or captions with a preset (voice cut or captions, the preset, then folder/name of the file; no file = the one picked)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.captions-configure', ([...parts]) => void configureCaptions(rt, parts.join(':')), { label: 'Media Drop: open Configure captions, the dialog with every caption setting (folder/name picks the file to run on)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.captions-preview', () => captionPreview.again(), { label: 'Media Drop: draw the picture of the Configure captions dialog again (a frame of the video with a caption on it)', effect: 'read' });
  // the waveform of Configure voice cut: the parts a run keeps, and 30 seconds of the result
  rt.actions.register('mediadrop.voice-cut-find-parts', () => void findParts(rt), { label: 'Media Drop: Configure voice cut, find the parts of the clip where someone speaks and show them on the waveform', effect: 'read' });
  rt.actions.register('mediadrop.voice-cut-part', ([n = '']) => { togglePart(rt, Number(n)); }, { label: 'Media Drop: Configure voice cut, leave a found part out of the cut or keep it again (its number)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.voice-cut-preview', () => void previewVoiceCut(rt), { label: 'Media Drop: Configure voice cut, make 30 seconds of the result to hear before anything is saved', effect: 'read' });
  rt.actions.register('mediadrop.voice-cut-preview-stop', () => void voiceCutSetup.stopPreview(), { label: 'Media Drop: Configure voice cut, stop making the 30 seconds', effect: 'write' });
  // a right-click (long-press) on a file card: only what works on that file, with the tools that take it under Run tool
  rt.contextExtras.set(FILE_CTX, (_target, payload) => {
    const file = listedFiles().find((f) => `${f.folder}/${f.name}` === payload);
    return file ? fileMenu(file, tools.get().tools) : [];
  });
  // the containers of the page: each folds to its header line and opens again, one or all, and it is remembered
  rt.actions.register('mediadrop.section', ([name = '', how = '']) => { foldSection(rt, name, how); }, { label: 'Media Drop: collapse or expand a container of the page (drop files, uploads, folders, files, voice cut, tools or preview; then collapse or expand, none flips it)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.collapse-all', () => { foldAll(rt, true); }, { label: 'Media Drop: collapse every container to its header line', effect: 'write' });
  rt.actions.register('mediadrop.expand-all', () => { foldAll(rt, false); }, { label: 'Media Drop: expand every container', effect: 'write' });
  // a right-click (long-press) on the page or on a container: fold that one, or all of them
  rt.contextExtras.set(SECTION_CTX, (_target, payload) => {
    const folded = foldedSections(rt);
    return sectionMenu(SECTIONS.filter((s) => sections.shown.includes(s.id)).map((s) => ({ ...s, folded: folded.includes(s.id) })), payload, tools.current());
  });
  // one upload, named by its file name or folder/name
  rt.actions.register('mediadrop.upload-pause', ([...parts]) => { upload(rt, 'pause', parts.join(':')); }, { label: 'Media Drop: pause one upload (its file name)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.upload-resume', ([...parts]) => { upload(rt, 'resume', parts.join(':')); }, { label: 'Media Drop: carry on with one upload, or try it again (its file name)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.upload-cancel', ([...parts]) => { upload(rt, 'cancel', parts.join(':')); }, { label: 'Media Drop: cancel one upload and drop what arrived (its file name)', params: true, effect: 'destructive' });
  rt.actions.register('mediadrop.settings', () => rt.dispatch(`settings.open:${FOLDER}`), { label: 'Open Media Drop settings', effect: 'navigate' });
  // Voice Cut: every control of the tool, by name
  rt.actions.register('mediadrop.voice-cut', ([...parts]) => {
    const path = parts.join(':'); // a file name may hold a colon
    const at = splitPath(path);
    if (path && !at) { rt.toast('Name the clip as folder/name.', 'warning', TITLE); return; }
    if (at) page.setFolder(at.folder);
    voiceCut.show(at ? path : undefined); open();
  }, { label: 'Media Drop: open Voice Cut (folder/name picks the clip)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.voice-cut-close', () => voiceCut.close(), { label: 'Media Drop: close Voice Cut', effect: 'navigate' });
  rt.actions.register('mediadrop.voice-cut-set', ([name = '', value = '']) => {
    const key = choiceNamed(name);
    if (!key) { rt.toast(`Voice Cut has no setting "${name}": buffer, merge-gap or sensitivity.`, 'warning', TITLE); return; }
    if (!value.trim() || !Number.isFinite(Number(value))) { rt.toast(`Give a number for ${name}.`, 'warning', TITLE); return; }
    voiceCut.set(key, Number(value));
  }, { label: 'Media Drop: set a Voice Cut number for this run (buffer, merge-gap or sensitivity, then the value)', params: true, effect: 'write' });
  rt.actions.register('mediadrop.voice-cut-configure', ([...parts]) => void configureVoiceCut(rt, parts.join(':')), { label: 'Media Drop: open Configure voice cut, the dialog with every voice cut setting (folder/name picks the clip to run on)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.voice-cut-defaults', () => { voiceCut.reset(); if (tools.get().tool === VOICE_CLEAN) tools.reset(); }, { label: 'Media Drop: put the voice cut settings back to the defaults (the Voice Cut screen\'s numbers, and the Configure voice cut dialog\'s settings while it is the tool set up)', effect: 'write' });
  rt.actions.register('mediadrop.voice-cut-find', () => { voiceCut.show(); open(); void voiceCut.preview(); }, { label: 'Media Drop: Voice Cut, find the voice sections of the clip', effect: 'write' });
  rt.actions.register('mediadrop.voice-cut-run', () => { voiceCut.show(); open(); void voiceCut.run(); }, { label: 'Media Drop: Voice Cut, cut the clip to its voice sections and join them', effect: 'write' });
  rt.actions.register('mediadrop.voice-cut-stop', () => void voiceCut.stop(), { label: 'Media Drop: stop the Voice Cut job', effect: 'write' });
  rt.actions.register('mediadrop.voice-cut-play', ([n = '']) => {
    if (voiceCut.playSection(Number(n))) open();
    else rt.toast(voiceCut.get().plan ? `There is no section ${n || '(none given)'}.` : 'Find voice first.', 'warning', TITLE);
  }, { label: 'Media Drop: Voice Cut, play a found section (its number)', params: true, effect: 'navigate' });
  rt.actions.register('mediadrop.voice-cut-get', () => void voiceCut.setup(), { label: 'Media Drop: get what Voice Cut is missing (the voice model, ffmpeg)', effect: 'write' });
  rt.actions.register('mediadrop.pause-all', () => uploader.pauseAll(), { label: 'Media Drop: pause every upload', effect: 'write' });
  rt.actions.register('mediadrop.resume-all', () => uploader.resumeAll(), { label: 'Media Drop: resume every upload', effect: 'write' });
  rt.actions.register('mediadrop.tidy-finished', () => uploader.clearFinished(), { label: 'Media Drop: clear finished uploads', effect: 'write' });
}

export const plugin: AxfWebLibrary = {
  id: ID,
  label: TITLE,
  version: '0.5.0',
  register: registerActions,
  appMenu,
  // literal id, title and icon: scripts/control-inventory.mjs and menu-reach read them
  views: { 'media-drop': { title: 'Media Drop', icon: 'upload', keywords: ['upload', 'files', 'clips', 'videos', 'photos', 'camera roll', 'audio', 'drop', 'media', 'tools', 'run tool', 'voice cut', 'cut silence'], render: () => <MediaDropPage /> } },
  nav: { label: 'Docs & media', items: [{ id: 'media-drop', label: 'Media Drop', icon: 'upload', view: 'media-drop' }] },
  opens: 'main',
  // a tool's settings show only here, never on the page: Configure voice cut, Configure captions, and one dialog for every other tool of the Tools tab
  dialogs: {
    [TOOL_DIALOG]: { title: 'Tool settings', icon: 'settings', searchable: false, render: (props, close) => <ToolSettingsDialog tool={String(props.tool ?? props.arg ?? '')} close={close} /> },
    [VOICE_CUT_DIALOG]: { title: 'Configure voice cut', icon: 'cut', render: (_props, close) => <VoiceCutDialog close={close} /> },
    [CAPTIONS_DIALOG]: { title: 'Configure captions', icon: 'type', render: (_props, close) => <CaptionsDialog close={close} /> },
  },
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
