/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

// Brett's console: the plugin's settings tab (install and uninstall). James's app takes every contributed entry off and
// shows Follow Amber's own settings in his Plugins settings instead.
export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-amber.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 58, items: [{
    id: 'hub-amber', label: "Follow Amber (James's hub)", icon: 'mic',
    items: [
      { id: 'hub-amber-settings', label: "Follow Amber (James's hub) settings", icon: 'settings', action: 'settings.open:hub-amber' },
    ],
  }] },
];
