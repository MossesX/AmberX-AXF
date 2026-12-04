import type { NavItem } from '../axf/core/types';
import type { AxfWebLibrary, ViewMap } from '../axf/react';
import { Header } from './Header';
import { ScreenView } from '../views/ScreenView';
import { SCREENS } from './screens';

/** One shell view per screen; the view id is the route id. */
export const screenViews: ViewMap = Object.fromEntries(
  SCREENS.map((s) => [s.meta.id, { title: s.meta.title, icon: s.meta.icon, render: () => <ScreenView screen={s} /> }]),
);

const navItems: NavItem[] = SCREENS.filter((s) => s.meta.nav).map((s) => ({ id: s.meta.id, label: s.meta.title, icon: s.meta.icon, view: s.meta.id }));

/** The shell as a library: the screens' nav entries and the header above the page. */
export const shellLibrary: AxfWebLibrary = {
  id: 'ai.amberx.xgallery.mockup.shell',
  label: 'X Gallery shell',
  version: '0.1.0',
  nav: { items: navItems },
  slots: { 'app.frame.top': [{ id: 'xg-header', render: () => <Header /> }] },
};
