/**
 * Application-menu entries of Model triage (pure data: scripts/menu-reach.mts reads this file too).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'model-triage-settings.menu', menu: 'builds', menuLabel: 'Builds', menuOrder: 20, order: 66, items: [{ id: 'model-triage-settings', label: 'Model triage', icon: 'sliders', action: 'nav:model-triage-settings' }] },
];
