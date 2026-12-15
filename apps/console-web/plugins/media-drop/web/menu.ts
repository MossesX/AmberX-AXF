/** Application-menu entries for Media Drop (pure data: scripts/menu-reach.mts reads this file too): the page and its settings. */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'media-drop.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 58, items: [
    { id: 'media-drop', label: 'Media Drop', icon: 'upload', action: 'nav:media-drop' },
    { id: 'media-drop-voice-cut', label: 'Voice Cut', icon: 'cut', action: 'media-drop.voice-cut' },
    { id: 'media-drop-tab', label: 'Media Drop in its own tab', icon: 'external', action: 'media-drop.open-tab' },
    { id: 'media-drop-settings', label: 'Media Drop settings', icon: 'settings', action: 'settings.open:media-drop' },
  ] },
];
