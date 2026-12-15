/** Application-menu entries for Media Drop (pure data: scripts/menu-reach.mts reads this file too). Settings only so far. */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'media-drop.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 58, items: [{ id: 'media-drop-settings', label: 'Media Drop settings', icon: 'upload', action: 'settings.open:media-drop' }] },
];
