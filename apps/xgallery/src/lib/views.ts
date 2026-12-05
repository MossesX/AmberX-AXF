import type { ComponentType } from 'react';
import { matchPath, specificity, type RouteParams } from './router';

/**
 * The view registry. Every file `src/views/<name>.view.tsx` is a screen: dropping one in adds its route (and its nav
 * entry when it asks for one), deleting it removes both. Nothing here or in App.tsx names a screen.
 *
 * A view file exports (as named exports, or as one `default` / `view` object):
 *
 *   export const path = '/albums/:id';   // `:name` = one segment, a trailing `*` = the rest
 *   export const title = 'Album';
 *   export const nav = true;             // optional: listed in the nav. Or { label, icon, order }
 *   export const ownerOnly = true;       // optional: only the signed-in owner gets in
 *   export function Component({ params }: ViewProps) { … }
 */

export interface ViewProps {
  /** Values of the `:name` parts of the view's path, decoded: `/albums/:id` at `/albums/42` → `{ id: '42' }`. */
  params: RouteParams;
  /** The path this view is showing. */
  pathname: string;
}

export interface ViewNav {
  label?: string;
  /** framework icon name */
  icon?: string;
  /** position in the nav, lowest first (default 100) */
  order?: number;
}

export interface ViewModule {
  path: string;
  title: string;
  nav?: boolean | ViewNav;
  ownerOnly?: boolean;
  /** framework icon name: for the nav entry and the search index */
  icon?: string;
  Component: ComponentType<ViewProps>;
}

export interface RegisteredView {
  /** Shell view id: the file name without `.view.tsx` (`album.view.tsx` → `album`). */
  id: string;
  path: string;
  title: string;
  icon: string;
  ownerOnly: boolean;
  /** Present when the view is listed in the nav. Only views whose path has no `:params` can be. */
  nav?: Required<ViewNav>;
  Component: ComponentType<ViewProps>;
}

type Loaded = Partial<ViewModule> & { default?: unknown; view?: unknown };

const modules = import.meta.glob<Loaded>('../views/*.view.tsx', { eager: true });

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
/** A component: a function, or what `memo` / `lazy` / `forwardRef` return. */
const isComponent = (v: unknown): v is ComponentType<ViewProps> => typeof v === 'function' || (isObject(v) && '$$typeof' in v);

/** The view a file declares: one exported object (`default` or `view`), else its named exports. */
function declared(mod: Loaded): Partial<ViewModule> {
  for (const candidate of [mod.view, mod.default]) {
    if (isObject(candidate) && typeof candidate.path === 'string') return candidate as Partial<ViewModule>;
  }
  return { ...mod, Component: mod.Component ?? (isComponent(mod.default) ? mod.default : undefined) };
}

function build(): RegisteredView[] {
  const out: RegisteredView[] = [];
  for (const [file, mod] of Object.entries(modules)) {
    const id = file.split('/').pop()!.replace(/\.view\.tsx$/, '');
    const v = declared(mod);
    if (typeof v.path !== 'string' || !v.path.startsWith('/') || !isComponent(v.Component)) {
      console.warn(`[xgallery] ${file} skipped: a view exports { path, title, Component }`);
      continue;
    }
    const title = typeof v.title === 'string' && v.title ? v.title : id;
    const navOptions: ViewNav = isObject(v.nav) ? v.nav : {};
    const icon = navOptions.icon ?? v.icon ?? 'file';
    const listed = !!v.nav && !/[:*]/.test(v.path);
    out.push({
      id,
      path: v.path,
      title,
      icon,
      ownerOnly: v.ownerOnly === true,
      nav: listed ? { label: navOptions.label ?? title, icon, order: navOptions.order ?? 100 } : undefined,
      Component: v.Component,
    });
  }
  // most specific path first, so `/albums/new` is tried before `/albums/:id`
  return out.sort((a, b) => specificity(b.path) - specificity(a.path) || a.id.localeCompare(b.id));
}

/** Every view found in src/views, most specific path first. */
export const VIEWS: readonly RegisteredView[] = build();

export const viewById = (id: string): RegisteredView | undefined => VIEWS.find((v) => v.id === id);

/** Views listed in the nav, in nav order. */
export const NAV_VIEWS: readonly RegisteredView[] = VIEWS.filter((v) => v.nav).sort((a, b) => a.nav!.order - b.nav!.order || a.id.localeCompare(b.id));

/** Shell views the shell itself provides: the start screen until a view takes `/`, and the unknown-address screen. */
export const LANDING_VIEW = 'xgallery-landing';
export const NOT_FOUND_VIEW = 'xgallery-not-found';

export interface ViewMatch {
  /** shell view id */
  id: string;
  view?: RegisteredView;
  params: RouteParams;
}

/** Address → screen. `/` with no view on it is the start screen; an address no view takes is the not-found screen. */
export function resolveView(pathname: string): ViewMatch {
  for (const view of VIEWS) {
    const params = matchPath(view.path, pathname);
    if (params) return { id: view.id, view, params };
  }
  return { id: pathname === '/' ? LANDING_VIEW : NOT_FOUND_VIEW, params: {} };
}
