/**
 * Media Drop's menus (pure data and pure functions: scripts/menu-reach.mts reads this file too).
 *
 *   appMenu    its entries in the Plugins menu: the page, its tools, Voice Cut, the page by itself, its settings
 *   fileMenu   what a right-click (a long-press on a phone) on a file offers: only what works on that file. Tool
 *              settings lists Configure voice cut…, Configure captions… and Configure … for each other tool that
 *              takes it and has settings (each opens its dialog with the file picked for the run). Run tool
 *              lists the tools that take it, from the server's list, so a tool another plugin added is there while
 *              that plugin is installed and gone when it is not. Every item is an action by name (index.tsx).
 *   sectionMenu  what a right-click (a long-press) on the page or on one of its containers offers: fold or open the
 *              container that was clicked, and Sections: collapse all, expand all, and each container on screen.
 *              On the Tools container it starts with Configure … for the picked tool, on Voice Cut with Configure
 *              voice cut…: a tool's settings are only in its dialog, never on the screen.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import type { MenuEntry } from '@console/axf/core/engines/windows';
import { KIND_ICONS, canPreview, filePath, kindOf, type FileRow } from './core.ts';
import { configureEntries, configureWord } from './captions.ts';
import { configurable, runToolItems, type MediaTool } from './tools.ts';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'media-drop.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 58, items: [
    { id: 'media-drop', label: 'Media Drop', icon: 'upload', action: 'nav:media-drop' },
    { id: 'media-drop-tools', label: 'Media Drop tools', icon: 'sliders', action: 'mediadrop.tools' },
    { id: 'media-drop-voice-cut', label: 'Voice Cut', icon: 'cut', action: 'mediadrop.voice-cut' },
    { id: 'media-drop-tab', label: 'Media Drop in its own tab', icon: 'external', action: 'mediadrop.open-tab' },
    { id: 'media-drop-settings', label: 'Media Drop settings', icon: 'settings', action: 'settings.open:media-drop' },
  ] },
];

/** The context target every file card carries (`data-fx-ctx-target`); its payload is the file's folder/name. */
export const FILE_CTX = 'media-drop-file';

/** The right-click menu of one file: play or look at it, Run tool (a submenu of the tools that take it), then the file's own actions. */
export function fileMenu(file: FileRow, tools: MediaTool[]): MenuEntry[] {
  const path = filePath(file.folder, file.name);
  const kind = kindOf(file.type, file.name);
  const run = runToolItems(tools, file);
  const configure = configureEntries(tools, file).map(({ id, label, icon, action }) => ({ id, label, icon, action }));
  return [
    ...(canPreview(file.type, file.name) ? [{ id: 'media-drop-file-preview', label: kind === 'image' ? 'View' : 'Play', icon: KIND_ICONS[kind], action: `mediadrop.preview:${path}` }] : []),
    ...(run.length ? [{ id: 'media-drop-file-run-tool', label: 'Run tool', icon: 'sliders', items: run }] : []),
    ...(configure.length ? [{ id: 'media-drop-file-tool-settings', label: 'Tool settings', icon: 'settings', items: configure }] : []),
    { id: 'media-drop-file-sep', separator: true },
    { id: 'media-drop-file-download', label: 'Download', icon: 'download', action: `mediadrop.file-download:${path}` },
    { id: 'media-drop-file-path', label: 'Copy path', icon: 'copy', action: `mediadrop.file-path:${path}` },
    { id: 'media-drop-file-rename', label: 'Rename', icon: 'edit', action: `mediadrop.file-rename:${path}` },
    { id: 'media-drop-file-delete', label: 'Delete', icon: 'trash', action: `mediadrop.file-delete-ask:${path}` },
  ];
}

/** The context target of the page and of each of its containers (`data-fx-ctx-target`); a container's payload is its section id. */
export const SECTION_CTX = 'media-drop-section';

export interface SectionAt { id: string; title: string; icon: string; folded: boolean }

const sectionItem = (s: SectionAt, id: string): MenuEntry => ({ id, label: `${s.folded ? 'Expand' : 'Collapse'} ${s.title}`, icon: s.folded ? 'chevron-down' : 'chevron-up', action: `mediadrop.section:${s.id}:${s.folded ? 'expand' : 'collapse'}` });

/**
 * The right-click menu of the page: the container that was clicked first (none on empty space), then Sections with
 * collapse all (only while one is open), expand all (only while one is folded) and every container on screen.
 */
export function sectionMenu(shown: SectionAt[], at = '', picked: MediaTool | null = null): MenuEntry[] {
  if (!shown.length) return [];
  const here = shown.find((s) => s.id === at);
  return [
    ...(here?.id === 'tools' && !here.folded && picked && configurable(picked) ? [{ id: 'media-drop-section-configure-tool', label: configureWord(picked), icon: 'settings', action: `mediadrop.tool-configure:${picked.id}` }] : []),
    ...(here?.id === 'voice-cut' && !here.folded ? [{ id: 'media-drop-section-configure-voice-cut', label: 'Configure voice cut…', icon: 'settings', action: 'mediadrop.voice-cut-configure' }] : []),
    ...(here ? [sectionItem(here, 'media-drop-section-this')] : []),
    { id: 'media-drop-sections', label: 'Sections', icon: 'list', items: [
      ...(shown.some((s) => !s.folded) ? [{ id: 'media-drop-sections-collapse-all', label: 'Collapse all', icon: 'chevron-up', action: 'mediadrop.collapse-all' }] : []),
      ...(shown.some((s) => s.folded) ? [{ id: 'media-drop-sections-expand-all', label: 'Expand all', icon: 'chevron-down', action: 'mediadrop.expand-all' }] : []),
      { id: 'media-drop-sections-sep', separator: true },
      ...shown.map((s) => sectionItem(s, `media-drop-section-${s.id}`)),
    ] },
  ];
}
