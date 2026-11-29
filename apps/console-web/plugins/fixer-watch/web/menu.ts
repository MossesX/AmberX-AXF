/**
 * Application-menu entries of Fixer Watch (pure data: scripts/menu-reach.mts reads this file too).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'fixer-watch.menu', menu: 'builds', menuLabel: 'Builds', menuOrder: 20, order: 72, items: [{ id: 'fixer-watch', label: 'Fixer Watch', icon: 'monitor', action: 'nav:fixer-watch' }] },
  { id: 'fixer-watch.plugins', menu: 'plugins', menuLabel: 'Plugins', order: 50, items: [{ id: 'fixer-watch.settings', label: 'Fixer Watch settings', icon: 'settings', action: 'settings.open:fixer-watch' }] },
];
