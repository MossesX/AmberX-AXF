/**
 * Application-menu entries of X Gallery (pure data: scripts/menu-reach.mts reads this file too).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'xgallery.menu', menu: 'apps', menuLabel: 'Apps', menuOrder: 50, order: 60, items: [{ id: 'xgallery', label: 'X Gallery', icon: 'grid', action: 'nav:xgallery' }] },
  { id: 'xgallery.plugins', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 50, items: [{ id: 'xgallery.settings', label: 'X Gallery settings', icon: 'settings', action: 'settings.open:xgallery' }] },
];
