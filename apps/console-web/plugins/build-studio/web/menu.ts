/**
 * Application-menu entries (pure data, read by scripts/menu-reach.mts too): Builds ▸ Build Studio, its tabs and
 * New plan, plus its settings under Plugins.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'build-studio.builds', menu: 'builds', menuLabel: 'Builds', menuOrder: 20, order: 13, items: [
    { id: 'build-studio', label: 'Build Studio', icon: 'hammer', action: 'nav:build-studio' },
    { id: 'build-studio-new', label: 'New plan (Build Studio)…', icon: 'plus', action: 'build-studio.new-plan' },
    { id: 'build-studio-orchestrator', label: 'Orchestrator (Build Studio)', icon: 'layers', action: 'build-studio.tab:orchestrator' },
    { id: 'build-studio-tester', label: 'Tester runs (Build Studio)', icon: 'eye', action: 'build-studio.tab:tester' },
    { id: 'build-studio-archive', label: 'Archive (Build Studio)', icon: 'box', action: 'build-studio.tab:archive' },
    { id: 'build-studio-rules', label: 'Rules every build reads (Build Studio)', icon: 'shield', action: 'build-studio.tab:rules' },
  ] },
  { id: 'build-studio.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 50, items: [{ id: 'build-studio-settings', label: 'Build Studio settings', icon: 'hammer', action: 'settings.open:build-studio' }] },
];
