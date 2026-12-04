import type { ComponentType } from 'react';

/** What every screen module exports beside its default component. */
export interface ScreenMeta {
  /** route id: the screen lives at `#/<id>` (and `#/<id>/<param>`) */
  id: string;
  title: string;
  /** framework icon name */
  icon: string;
  /** true = listed in the nav (side nav on desktop, bottom nav on a phone) */
  nav: boolean;
  /** position in the nav, lowest first */
  order: number;
}

export interface ScreenProps {
  /** the rest of the route after the screen id, e.g. the item id in `#/item/<id>` */
  param?: string;
}

export interface Screen {
  meta: ScreenMeta;
  /** absent = the route is planned but its screen isn't built yet (the shell shows a placeholder) */
  Component?: ComponentType<ScreenProps>;
}

interface ScreenModule {
  default?: ComponentType<ScreenProps>;
  meta?: Partial<ScreenMeta>;
}

/** The mockup's routes. A screen folder replaces its entry; a folder with a new id adds a route. */
export const ROUTES: readonly ScreenMeta[] = [
  { id: 'feed', title: 'Feed', icon: 'home', nav: true, order: 10 },
  { id: 'library', title: 'Library', icon: 'grid', nav: true, order: 20 },
  { id: 'live', title: 'Live', icon: 'play', nav: true, order: 30 },
  { id: 'shows', title: 'Shows', icon: 'layers', nav: true, order: 40 },
  { id: 'profile', title: 'Profile', icon: 'user', nav: true, order: 50 },
  { id: 'item', title: 'Item', icon: 'file', nav: false, order: 60 },
  { id: 'login', title: 'Sign in', icon: 'lock', nav: false, order: 70 },
];

export const DEFAULT_ROUTE = 'feed';

/**
 * Screens are found by folder (src/screens/<name>/index.tsx), never named here: the shell builds with none present,
 * and adding or deleting a folder adds or removes the screen.
 */
const modules = import.meta.glob<ScreenModule>('../screens/*/index.tsx', { eager: true });

function discover(): Screen[] {
  const found = new Map<string, Screen>();
  for (const [path, mod] of Object.entries(modules)) {
    if (!mod.default) continue;
    const id = mod.meta?.id ?? path.split('/').slice(-2, -1)[0] ?? '';
    if (!id) continue;
    const planned = ROUTES.find((r) => r.id === id);
    const meta: ScreenMeta = {
      id,
      title: mod.meta?.title ?? planned?.title ?? id,
      icon: mod.meta?.icon ?? planned?.icon ?? 'file',
      nav: mod.meta?.nav ?? planned?.nav ?? false,
      order: mod.meta?.order ?? planned?.order ?? 100,
    };
    found.set(id, { meta, Component: mod.default });
  }
  for (const meta of ROUTES) if (!found.has(meta.id)) found.set(meta.id, { meta });
  return [...found.values()].sort((a, b) => a.meta.order - b.meta.order || a.meta.id.localeCompare(b.meta.id));
}

export const SCREENS: readonly Screen[] = discover();

export const screenOf = (id: string): Screen | undefined => SCREENS.find((s) => s.meta.id === id);
