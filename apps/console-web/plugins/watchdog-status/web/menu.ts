/**
 * Application-menu entries of Watchdog status (pure data: scripts/menu-reach.mts reads this file too).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'watchdog-status.menu', menu: 'builds', menuLabel: 'Builds', menuOrder: 20, order: 65, items: [{ id: 'watchdog-status', label: 'Watchdog status', icon: 'shield', action: 'nav:watchdog-status' }] },
];
