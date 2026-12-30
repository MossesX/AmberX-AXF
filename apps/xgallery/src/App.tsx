import { useEffect, useMemo, useState } from 'react';
import type { NavItem } from './axf/core/types';
import { AppShell, Button, Container, Note, installLibraries, useAxfState, useRuntime, type ViewMap } from './axf/react';
import { library as settingsLibrary } from './axf/libs/settings';
import { toolbarsLibrary } from './axf/libs/toolbars';
import { dialogs } from './dialogs';
import { linkFromPath } from './lib/linkname';
import { matchPath, navigate, useLocation } from './lib/router';
import { refreshOwner, useOwnerState, type OwnerState } from './lib/session';
import { loadAlbums, onAlbums } from './gallery/commands';
import { CTX, type LiveAlbum } from './gallery/live';
import { LANDING_VIEW, NAV_VIEWS, NOT_FOUND_VIEW, VIEWS, resolveView, viewById, type RegisteredView } from './lib/views';

/**
 * The app shell. Screens are never named here: every `src/views/<name>.view.tsx` is found by the view registry
 * (lib/views.ts) and becomes a route, a shell view and, when it asks, a nav entry. The address bar is the source of
 * truth (`/`, `/albums/42`, `/s/<token>`); the page frame, nav and settings come from the framework.
 */

const NAV_SECTION = 'ai.amberx.xgallery.views';
/** Nav ids of the albums listed under Albums: `album:<id>` opens /albums/<id>. */
const ALBUM_NAV = 'album:';
/** At most this many albums under Albums in the nav; All albums follows them. */
const NAV_ALBUMS_MAX = 40;

/**
 * Libraries this app ships. The settings interface (lib-settings: Appearance, Account & security, Connections,
 * Plugins, About) is part of every app; plugins add groups or sub-tabs to Settings → Plugins, never their own screen.
 */
const libraries = [settingsLibrary, toolbarsLibrary];

/** Shown while the first answer is on its way (who is signed in, a lazy screen's code). */
function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="fx-empty" role="status" aria-live="polite">{label}</div>;
}

function Landing() {
  const rt = useRuntime();
  return (
    <Container title={rt.manifest.app.name} icon="grid">
      <Note tone="info" icon="info">The gallery is being set up. Photos and videos will show here soon.</Note>
    </Container>
  );
}

function NotFound() {
  return (
    <Container title="Page not found" icon="search">
      <div className="fx-stack">
        <Note tone="warning" icon="alert">Nothing lives at this address. The link may be old or mistyped.</Note>
        <div className="fx-row">
          <Button tone="primary" icon="home" onClick={() => navigate('/')}>Back to the gallery</Button>
        </div>
      </div>
    </Container>
  );
}

/** An owner-only screen opened by a visitor: on to sign-in when the app has that screen, else a plain note. */
function OwnerGate({ pathname }: { pathname: string }) {
  const login = VIEWS.find((v) => v.path === '/login');
  useEffect(() => {
    if (login) navigate(`/login?next=${encodeURIComponent(pathname)}`, { replace: true });
  }, [login, pathname]);
  if (login) return <Loading label="Opening sign-in…" />;
  return (
    <Container title="Owner only" icon="lock">
      <Note tone="warning" icon="lock">This screen is for the gallery’s owner.</Note>
    </Container>
  );
}

function Screen({ view, owner }: { view: RegisteredView; owner: OwnerState }) {
  const { pathname } = useLocation();
  // The shell view and the address can be one render apart; draw the screen only on its own address.
  const params = matchPath(view.path, pathname);
  if (!params) return <Loading />;
  if (view.ownerOnly && owner === 'checking') return <Loading />;
  if (view.ownerOnly && owner !== 'owner') return <OwnerGate pathname={pathname} />;
  const { Component } = view;
  // the screen's empty space: its own context menu (Upload, New album…; src/gallery/commands.ts → spaceMenu)
  return (
    <div style={{ display: 'contents' }} data-fx-ctx-target={CTX.space} data-fx-ctx-payload={view.id}>
      <Component params={params} pathname={pathname} />
    </div>
  );
}

export function App() {
  const rt = useRuntime();
  const state = useAxfState();
  const location = useLocation();
  const owner = useOwnerState();
  const contributed = useMemo(() => installLibraries(rt, libraries), [rt]);
  const match = useMemo(() => resolveView(location.pathname), [location.pathname]);
  const [albums, setAlbums] = useState<LiveAlbum[]>([]);

  // the albums under Albums in the nav (and the Move to / Copy to submenus): read again when who is looking changes
  useEffect(() => onAlbums(setAlbums), []);
  useEffect(() => { if (owner !== 'checking') void loadAlbums(true); }, [owner]);

  // who is looking: asked on start and after every screen change (sign-in and sign-out land on another screen)
  useEffect(() => { void refreshOwner(); }, [location.pathname]);

  // An album link (`/<link name>`) reached inside the gallery (Back / Forward, a typed or followed link) is the public
  // album page, a page of its own (main.tsx): load it fresh so none of the gallery stays on screen under it.
  useEffect(() => {
    if (linkFromPath(location.pathname) !== null) window.location.replace(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search]);

  // address bar → shell (a link, Back / Forward, a typed address)
  useEffect(() => {
    if (rt.getState().view !== match.id) rt.navigate(match.id);
  }, [rt, match]);

  // shell → address bar (a nav press, a `navigate:<view>` action); only screens with a fixed path have an address to go to
  useEffect(() => {
    if (state.view.startsWith(ALBUM_NAV)) { navigate(`/albums/${encodeURIComponent(state.view.slice(ALBUM_NAV.length))}`); return; }
    const target = viewById(state.view);
    if (target && target.id !== match.id && !/[:*]/.test(target.path)) navigate(target.path);
    // only a view change made by the shell moves the address
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.view]);

  // nav entries: the views that ask for one, then Settings. Owner-only entries, Settings among them, show for the owner alone.
  useEffect(() => {
    const isOwner = owner === 'owner';
    const items: NavItem[] = NAV_VIEWS.filter((v) => !v.ownerOnly || isOwner).map((v) => ({ id: v.id, label: v.nav!.label, icon: v.nav!.icon, view: v.id }));
    // Albums opens a submenu of the albums themselves (nav-style@1: the nav-menu asset sets navStyle)
    const group = items.find((i) => i.id === 'albums');
    if (group && albums.length) {
      group.items = [
        ...albums.slice(0, NAV_ALBUMS_MAX).map((a) => ({ id: `${ALBUM_NAV}${a.id}`, label: a.title, icon: a.private ? 'lock' : 'folder', view: `${ALBUM_NAV}${a.id}` })),
        { id: 'albums.all', label: 'All albums', icon: 'grid', view: 'albums' },
      ];
    }
    if (isOwner) items.push({ id: 'settings', label: 'Settings', icon: 'settings', view: 'settings' });
    if (items.length) rt.setNavSection({ id: NAV_SECTION, items });
    else rt.removeNavSection(NAV_SECTION);
  }, [rt, owner, albums]);

  // the tab title follows the screen
  useEffect(() => {
    const app = rt.manifest.app.name;
    document.title = match.view ? `${match.view.title} · ${app}` : app;
  }, [rt, match]);

  const views = useMemo<ViewMap>(() => ({
    [LANDING_VIEW]: { title: rt.manifest.app.name, icon: 'grid', render: () => <Landing /> },
    [NOT_FOUND_VIEW]: { title: 'Page not found', icon: 'search', render: () => <NotFound /> },
    ...Object.fromEntries(VIEWS.map((v) => [v.id, { title: v.title, icon: v.icon, render: () => <Screen view={v} owner={owner} /> }])),
    // an album picked in the nav: on its way to /albums/<id>
    ...Object.fromEntries(albums.map((a) => [`${ALBUM_NAV}${a.id}`, { title: a.title, icon: 'folder', render: () => <Loading /> }])),
  }), [rt, owner, albums]);

  return <AppShell views={{ ...contributed.views, ...views }} dialogs={{ ...contributed.dialogs, ...dialogs }} tabs={contributed.tabs} />;
}
