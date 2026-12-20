/** Application-menu entries for the Apps page (pure data: scripts/menu-reach.mts reads this file too). The page is the
 *  first entry of the Apps menu itself (Brett, Nov 23 2026: one tap away). It is the console's own page now, so it no
 *  longer has a second entry in Apps → axHub. */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'axhub-apps.menu.top', menu: 'apps', order: 1, items: [
    { id: 'android-apps', label: 'Android apps (downloads)', icon: 'download', action: 'nav:axhub-apps' },
  ] },
];
