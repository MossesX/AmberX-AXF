/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

// Brett's console: the plugin's settings tab (install and uninstall). James's app takes every contributed entry off and
// shows the widgets' own settings in his Plugins settings instead.
export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-widgets.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 57, items: [{
    id: 'hub-widgets', label: "Widgets (James's hub)", icon: 'layout',
    items: [
      { id: 'hub-widgets-settings', label: "Widgets (James's hub) settings", icon: 'settings', action: 'settings.open:hub-widgets' },
    ],
  }] },
];
