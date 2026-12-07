import { useEffect, useMemo, type ComponentType, type ReactNode } from 'react';
import { Route, Routes, matchRoutes, useLocation, useNavigate, type Params } from 'react-router-dom';
import type { NavItem } from './axf/core/types';
import { AppShell, Button, Container, DialogHost, Note, ToastHost, installLibraries, useAxfState, useRuntime, type ViewMap } from './axf/react';
import { library as settingsLibrary } from './axf/libs/settings';
import { toolbarsLibrary } from './axf/libs/toolbars';
import { dialogs } from './dialogs';
import { Splash, useSession } from './shared/Splash';

/**
 * The app shell. Screens are never named here: every file `src/views/<Name>.tsx` is found on its own and becomes a
 * route, so adding a file adds its screen and deleting it removes it.
 *
 * A view file exports its route and, as the default export, its component:
 *
 *   export const route: ViewRoute = { path: '/threads/:id', title: 'Thread' };
 *   export default function Thread({ params }: ViewProps) { … }
 *
 * The address bar is the source of truth (react-router, real paths, `:name` params). Inside a view, `useParams`,
 * `useNavigate`, `useSearchParams` and `<Link>` from react-router-dom all work; the params also arrive as a prop.
 *
 * Admin screens sit in the framework shell (banner, nav, settings). A route with `public: true` (the shared page
 * `/s/:token`) is drawn alone: no shell, no navigation, nothing that leads into the admin area.
 *
 * The admin area is drawn for a signed-in hub admin only. Everyone else, on every address, gets the splash
 * (shared/Splash): the name, that the viewer is private, and Sign in. The shell, its menus and its screens are not
 * even mounted until the server has said the visitor is an admin, and they are taken away again when it stops saying so.
 */

export interface ViewRoute {
  /** Address of the screen. `:name` takes one segment (`/threads/:id`), a trailing `*` takes the rest. */
  path: string;
  /** Screen title: the browser tab, the nav entry and the search index. */
  title: string;
  /** Open to people who are not signed in: drawn with no admin chrome and no navigation. */
  public?: boolean;
  /** Listed in the nav menu. Only a path with no `:params` can be. */
  nav?: boolean;
  /** Framework icon name for the nav entry (default `file`). */
  icon?: string;
  /** Position in the nav, lowest first (default 100). */
  order?: number;
}

export interface ViewProps {
  /** Values of the `:name` parts of the route's path, decoded: `/threads/:id` at `/threads/42` gives `{ id: '42' }`. */
  params: Readonly<Params<string>>;
}

interface ViewModule {
  route?: ViewRoute;
  default?: ComponentType<ViewProps>;
}

interface RegisteredView {
  /** Shell view id: the file name in lower case (`Threads.tsx` is `threads`). */
  id: string;
  route: ViewRoute;
  Component: ComponentType<ViewProps>;
}

const modules = import.meta.glob<ViewModule>('./views/*.tsx', { eager: true });

function register(): RegisteredView[] {
  const out: RegisteredView[] = [];
  for (const [file, mod] of Object.entries(modules)) {
    const id = file.split('/').pop()!.replace(/\.tsx$/, '').toLowerCase();
    const { route, default: Component } = mod;
    if (!route || typeof route.path !== 'string' || !route.path.startsWith('/') || !Component) {
      console.warn(`[text-threads] ${file} skipped: a view exports route = { path, title } and a default component`);
      continue;
    }
    out.push({ id, route, Component });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Every view found in src/views. */
const VIEWS: readonly RegisteredView[] = register();
const ROUTES = VIEWS.map((view) => ({ path: view.route.path, view }));
const NAV_VIEWS = VIEWS.filter((v) => v.route.nav && !v.route.public && !/[:*]/.test(v.route.path))
  .sort((a, b) => (a.route.order ?? 100) - (b.route.order ?? 100) || a.id.localeCompare(b.id));

/** Shell view shown at an address no view takes. */
const NOT_FOUND_VIEW = 'text-threads-not-found';
const NAV_SECTION = 'ai.amberx.text-threads.views';

/** Address to screen; the most specific route wins (`/threads/new` over `/threads/:id`). */
function resolveView(pathname: string): RegisteredView | undefined {
  return matchRoutes(ROUTES, pathname)?.[0]?.route.view;
}

/** The shell view id an address opens. */
export function viewIdAt(pathname: string): string {
  return resolveView(pathname)?.id ?? NOT_FOUND_VIEW;
}

/**
 * Libraries this app ships. The settings interface (lib-settings: Appearance, Account & security, Connections,
 * Plugins, About) is part of every app; plugins add groups or sub-tabs to Settings → Plugins, never their own screen.
 */
const libraries = [settingsLibrary, toolbarsLibrary];

/** Draws a view on its own address, so react-router's `useParams` works inside it. */
function Screen({ view }: { view: RegisteredView }) {
  const { pathname } = useLocation();
  const params = matchRoutes([{ path: view.route.path }], pathname)?.[0]?.params ?? {};
  const { Component } = view;
  return (
    <Routes>
      <Route path={view.route.path} element={<Component params={params} />} />
      {/* the shell view and the address can be one render apart */}
      <Route path="*" element={<div className="fx-empty" role="status" aria-live="polite">Loading…</div>} />
    </Routes>
  );
}

function NotFound() {
  const navigate = useNavigate();
  return (
    <Container title="Page not found" icon="search">
      <div className="fx-stack">
        <Note tone="warning" icon="alert">Nothing lives at this address. The link may be old or mistyped.</Note>
        <div className="fx-row">
          <Button tone="primary" icon="home" onClick={() => navigate('/')}>Back to the threads</Button>
        </div>
      </div>
    </Container>
  );
}

/** A page drawn alone: overlays, but no banner, no navigation and no way into the admin area. */
function BarePage({ children }: { children: ReactNode }) {
  return (
    <div className="fx-frame fx-frame--page">
      <div className="fx-shell fx-shell--page">
        <main className="fx-region fx-main" style={{ gridArea: 'main' }}>
          <div className="fx-main__inner">{children}</div>
        </main>
        <DialogHost dialogs={{}} />
        <ToastHost />
      </div>
    </div>
  );
}

/** The admin area for a signed-in admin; the splash, and nothing behind it, for everyone else. */
function AdminArea({ current }: { current: RegisteredView | undefined }) {
  const session = useSession();
  if (!session) return <BarePage><div className="fx-empty" role="status" aria-live="polite">Loading…</div></BarePage>;
  // a local `vite` run has no server to ask: the screens are drawn so they can be worked on
  const open = session.state === 'admin' || (import.meta.env.DEV && session.state === 'unknown');
  return open ? <AdminShell current={current} /> : <BarePage><Splash session={session} /></BarePage>;
}

/** The admin area: the framework shell with the nav built from the views that ask for an entry. */
function AdminShell({ current }: { current: RegisteredView | undefined }) {
  const rt = useRuntime();
  const state = useAxfState();
  const navigate = useNavigate();
  const contributed = useMemo(() => installLibraries(rt, libraries), [rt]);
  const currentId = current?.id ?? NOT_FOUND_VIEW;

  // address bar → shell (a link, Back / Forward, a typed address)
  useEffect(() => {
    if (rt.getState().view !== currentId) rt.navigate(currentId);
  }, [rt, currentId]);

  // shell → address bar (a nav press, a `navigate:<view>` action); only screens with a fixed path have an address
  useEffect(() => {
    const target = VIEWS.find((v) => v.id === state.view);
    if (target && target.id !== currentId && !target.route.public && !/[:*]/.test(target.route.path)) navigate(target.route.path);
    // only a view change made by the shell moves the address
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.view]);

  // nav entries: the views that ask for one, then Settings
  useEffect(() => {
    const items: NavItem[] = NAV_VIEWS.map((v) => ({ id: v.id, label: v.route.title, icon: v.route.icon ?? 'file', view: v.id }));
    items.push({ id: 'settings', label: 'Settings', icon: 'settings', view: 'settings' });
    rt.setNavSection({ id: NAV_SECTION, items });
    return () => rt.removeNavSection(NAV_SECTION);
  }, [rt]);

  const views = useMemo<ViewMap>(() => ({
    [NOT_FOUND_VIEW]: { title: 'Page not found', icon: 'search', render: () => <NotFound /> },
    ...Object.fromEntries(VIEWS.filter((v) => !v.route.public).map((v) => [v.id, { title: v.route.title, icon: v.route.icon ?? 'file', render: () => <Screen view={v} /> }])),
  }), []);

  return <AppShell views={{ ...contributed.views, ...views }} dialogs={{ ...contributed.dialogs, ...dialogs }} tabs={contributed.tabs} />;
}

export function App() {
  const rt = useRuntime();
  const { pathname } = useLocation();
  const current = useMemo(() => resolveView(pathname), [pathname]);

  // the tab title follows the screen
  useEffect(() => {
    const app = rt.manifest.app.name;
    document.title = current ? `${current.route.title} · ${app}` : app;
  }, [rt, current]);

  return current?.route.public ? <BarePage><Screen view={current} /></BarePage> : <AdminArea current={current} />;
}
