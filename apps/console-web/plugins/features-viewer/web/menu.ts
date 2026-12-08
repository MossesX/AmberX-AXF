/**
 * Application-menu entries of the Features viewer (pure data: scripts/menu-reach.mts reads this file too).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'features-viewer.menu', menu: 'framework', menuLabel: 'Framework', menuOrder: 30, order: 60, items: [{ id: 'features-viewer', label: 'Features', icon: 'list', action: 'nav:features-viewer' }] },
];
