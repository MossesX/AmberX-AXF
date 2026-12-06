/**
 * Application-menu entries of the Watchdog plugin (pure data: scripts/menu-reach.mts reads this file too).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'watchdog.menu', menu: 'builds', menuLabel: 'Builds', menuOrder: 20, order: 74, items: [{ id: 'watchdog', label: 'Watchdog', icon: 'shield', action: 'nav:watchdog' }] },
  { id: 'watchdog.plugins', menu: 'plugins', menuLabel: 'Plugins', order: 50, items: [{ id: 'watchdog.settings', label: 'Watchdog settings', icon: 'settings', action: 'settings.open:watchdog' }] },
];
