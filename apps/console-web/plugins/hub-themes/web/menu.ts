/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

// Brett's console: the plugin's settings tab (install and uninstall). James's app takes every contributed entry off and
// shows the picker in his own Plugins settings instead.
export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-themes.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 55, items: [{
    id: 'hub-themes', label: "Themes (James's hub)", icon: 'palette',
    items: [
      { id: 'hub-themes-settings', label: "Themes (James's hub) settings", icon: 'settings', action: 'settings.open:hub-themes' },
    ],
  }] },
];
