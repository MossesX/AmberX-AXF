/**
 * Application-menu entries (pure data: scripts/menu-reach.mts reads this file): Media Drop under Plugins and Apps, and
 * "open in its own tab" next to it, so the console reaches it with the toolbar and side navigation hidden.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  {
    id: 'uploads.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 52,
    items: [
      { id: 'media-drop', label: 'Media Drop', icon: 'upload', action: 'nav:media-drop' },
      { id: 'media-drop.tab', label: 'Media Drop in its own tab', icon: 'external', action: 'media-drop.open-tab' },
      { id: 'media-drop.voice-cut', label: 'Voice Cut (keep only where someone speaks)', icon: 'cut', action: 'media-drop.voice-cut' },
    ],
  },
  {
    id: 'uploads.apps', menu: 'apps', menuLabel: 'Apps', menuOrder: 50, order: 62,
    items: [{ id: 'media-drop.open', label: 'Media Drop', icon: 'upload', action: 'media-drop.open-tab' }],
  },
];
