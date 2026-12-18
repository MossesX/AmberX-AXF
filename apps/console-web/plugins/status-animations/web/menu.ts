/**
 * Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts), removed
 * with the plugin. Plugins → Status animations….
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'status-animations.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 52, items: [{ id: 'status-animations', label: 'Status animations…', icon: 'sparkles', action: 'status-animations.open' }] },
];
