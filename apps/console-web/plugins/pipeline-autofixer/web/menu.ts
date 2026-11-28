/**
 * Application-menu entries of the Pipeline Autofixer (pure data: scripts/menu-reach.mts reads this file too).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'pipeline-autofixer.menu', menu: 'builds', menuLabel: 'Builds', menuOrder: 20, order: 70, items: [{ id: 'pipeline-autofixer', label: 'Pipeline Autofixer', icon: 'hammer', action: 'nav:pipeline-autofixer' }] },
];
