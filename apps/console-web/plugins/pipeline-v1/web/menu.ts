/** Application-menu entries for Pipeline v1 (pure data: scripts/menu-reach.mts reads this file too). Settings only. */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'pipeline-v1.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 57, items: [{ id: 'pipeline-v1', label: 'Pipeline v1', icon: 'shuffle', action: 'settings.open:pipeline-v1' }] },
];
