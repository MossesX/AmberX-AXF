/**
 * Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts).
 * Plugins → Passes, and Console → Passes… next to the console's app-wide items.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'passes.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 50, items: [{ id: 'passes', label: 'Passes…', icon: 'shield', action: 'passes.open' }] },
  { id: 'passes.console', menu: 'console', menuLabel: 'Console', menuOrder: 10, order: 60, items: [{ id: 'passes.console', label: 'Passes and approval rules…', icon: 'shield', action: 'passes.open' }] },
];
