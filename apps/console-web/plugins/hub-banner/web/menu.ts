/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

// Brett's console: the plugin's settings tab (install and uninstall). James's app takes every contributed entry off and
// shows the banner's own settings in his Plugins settings instead.
export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-banner.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 56, items: [{
    id: 'hub-banner', label: "Banner (James's hub)", icon: 'bell',
    items: [
      { id: 'hub-banner-settings', label: "Banner (James's hub) settings", icon: 'settings', action: 'settings.open:hub-banner' },
    ],
  }] },
];
