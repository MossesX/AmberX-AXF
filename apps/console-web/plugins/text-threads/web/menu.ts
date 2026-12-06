/**
 * Application-menu entries (pure data: scripts/menu-reach.mts reads this file): the Text Threads screen under Plugins
 * and Apps, so the console reaches it with the toolbar and side navigation hidden.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'text-threads.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 50, items: [{ id: 'text-threads', label: 'Text Threads', icon: 'list', action: 'nav:text-threads' }] },
  { id: 'text-threads.apps', menu: 'apps', menuLabel: 'Apps', menuOrder: 50, order: 60, items: [{ id: 'text-threads.open', label: 'Text Threads', icon: 'list', action: 'nav:text-threads' }] },
];
