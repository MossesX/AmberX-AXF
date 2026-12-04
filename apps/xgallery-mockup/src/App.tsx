import { useEffect, useMemo } from 'react';
import { AppShell, installLibraries, SlotsProvider, useAxfState, useRuntime } from './axf/react';
import { dialogs } from './dialogs';
import { screenViews, shellLibrary } from './shell/library';
import { go, useRoute } from './shell/router';
import { screenOf } from './shell/screens';
import './shell/shell.css';

/**
 * The mockup's shell. The address bar is the source of truth: `#/feed` (default), `#/library`, `#/item/<id>`, `#/live`,
 * `#/shows`, `#/profile`, `#/login`. Screens are found by folder (shell/screens.ts); the page frame, the side nav
 * (desktop) and the bottom nav (phone) come from the `xg-gallery` layout and nav-menu assets.
 */
export function App() {
  const rt = useRuntime();
  const state = useAxfState();
  const route = useRoute();
  const contributed = useMemo(() => installLibraries(rt, [shellLibrary]), [rt]);

  // address bar → shell (a link, Back / Forward, a typed address)
  useEffect(() => {
    if (rt.getState().view !== route.id) rt.navigate(route.id);
  }, [rt, route]);

  // shell → address bar (a nav press)
  useEffect(() => {
    if (state.view !== route.id && screenOf(state.view)) go(state.view);
    // only a view change made by the shell moves the address
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.view]);

  return (
    <SlotsProvider slots={contributed.slots}>
      <AppShell views={{ ...contributed.views, ...screenViews }} dialogs={{ ...contributed.dialogs, ...dialogs }} />
    </SlotsProvider>
  );
}
