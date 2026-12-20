/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-gallery.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 53, items: [{
    id: 'gallery', label: 'Gallery', icon: 'grid',
    items: [
      { id: 'gallery-open', label: 'Gallery', icon: 'grid', action: 'nav:mcp-gallery' },
      { id: 'gallery-photos', label: 'Photos', icon: 'eye', action: 'mcpgallery.photos' },
      { id: 'gallery-videos', label: 'Videos', icon: 'play', action: 'mcpgallery.videos' },
      { id: 'gallery-new-album', label: 'New album', icon: 'plus', action: 'mcpgallery.new-album' },
      { id: 'gallery-links', label: 'Share links', icon: 'external', action: 'nav:mcp-shares' },
      { id: 'gallery-settings', label: 'Gallery settings', icon: 'settings', action: 'settings.open:hub-gallery' },
    ],
  }] },
];
