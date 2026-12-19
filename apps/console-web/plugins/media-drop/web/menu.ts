/**
 * Media Drop's menus (pure data and pure functions: scripts/menu-reach.mts reads this file too).
 *
 *   appMenu    its entries in the Plugins menu: the page, its tools, Voice Cut, the page by itself, its settings
 *   fileMenu   what a right-click (a long-press on a phone) on a file offers: only what works on that file. Run tool
 *              lists the tools that take it, from the server's list, so a tool another plugin added is there while
 *              that plugin is installed and gone when it is not. Every item is an action by name (index.tsx).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import type { MenuEntry } from '@console/axf/core/engines/windows';
import { KIND_ICONS, canPreview, filePath, kindOf, type FileRow } from './core';
import { runToolItems, type MediaTool } from './tools';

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
  return [
    ...(canPreview(file.type, file.name) ? [{ id: 'media-drop-file-preview', label: kind === 'image' ? 'View' : 'Play', icon: KIND_ICONS[kind], action: `mediadrop.preview:${path}` }] : []),
    ...(run.length ? [{ id: 'media-drop-file-run-tool', label: 'Run tool', icon: 'sliders', items: run }] : []),
    { id: 'media-drop-file-sep', separator: true },
    { id: 'media-drop-file-download', label: 'Download', icon: 'download', action: `mediadrop.file-download:${path}` },
    { id: 'media-drop-file-path', label: 'Copy path', icon: 'copy', action: `mediadrop.file-path:${path}` },
    { id: 'media-drop-file-rename', label: 'Rename', icon: 'edit', action: `mediadrop.file-rename:${path}` },
    { id: 'media-drop-file-delete', label: 'Delete', icon: 'trash', action: `mediadrop.file-delete-ask:${path}` },
  ];
}
