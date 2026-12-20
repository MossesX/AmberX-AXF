/**
 * View as James (Brett, Dec 20 2026, voice: "I need to be able to access everything he sees. Like, I need to press a
 * button and open his app as he will see it."). One button in the admin panel opens James's app exactly as James sees
 * it: his landing page, desktop, shell, files, gallery, ChatGPT setup and settings, with his data and his look.
 *
 * Read-only, and the server is what makes it so (server/admin_auth.py, view_wall): while this browser is viewing, the
 * wall lets it read what James reads and refuses every request that would change something, in this plugin and every
 * other one. James's own sign-in is never used, made or ended, so nothing here signs him out. The pages are his own,
 * unchanged; a change tried on them answers "Viewing as James is read-only".
 *
 * While viewing, a bar sits above every page (the page frame's top slot, index.tsx) with Back to admin. Starting,
 * leaving and every refused change is a line in the admin access log.
 *
 * Framework controls and engine classes only (Button, Container, Note; fx-row, fx-stack).
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Note, useRuntime } from '@console/axf/react';
import { pluginApi } from '@console/plugins';

const FOLDER = 'hub-landing';
const TITLE = 'View as James';
/** The page frame's slot the bar is drawn in: above every page, under the banners (index.tsx). */
export const VIEW_AS_SLOT = 'app.frame.top';
const api = pluginApi(FOLDER, 'The landing page', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

interface ViewStatus { signedIn: boolean; viewing?: boolean }

export const viewAsApi = {
  status: () => api.call<ViewStatus>('landing/admin'),
  start: () => api.post<{ viewing: boolean; readOnly: boolean }>('landing/admin/view-as', {}),
  stop: () => api.post<{ viewing: boolean }>('landing/admin/view-as/stop', {}),
};

/** Is this browser viewing as James right now (asked once at start; the page is loaded again when it changes). */
let viewingNow = false;
let asked: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
export const viewingAs = {
  get: (): boolean => viewingNow,
  set: (v: boolean): void => { if (v === viewingNow) return; viewingNow = v; for (const l of listeners) l(); },
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  load: (): Promise<boolean> => (asked ??= viewAsApi.status().then((s) => { viewingAs.set(s.signedIn && s.viewing === true); return viewingNow; }, () => false)),
};
export const useViewingAs = (): boolean => useSyncExternalStore(viewingAs.subscribe, viewingAs.get, () => false);

/** The page is read again from the start, so the wall and every page see the browser as it is now. */
const reopen = (): void => { if (typeof window !== 'undefined') window.location.assign('/'); };

/** Open James's app as James sees it. Refused by the server unless this browser is signed in as admin. */
export async function startViewAs(rt: AxfRuntime): Promise<boolean> {
  try {
    await viewAsApi.start();
    reopen();
    return true;
  } catch (e) { rt.toast(say(e, "James's app couldn't be opened. Sign in as admin first."), 'danger', TITLE); return false; }
}

/** Leave the view: back to the admin panel. */
export async function backToAdmin(rt: AxfRuntime): Promise<boolean> {
  try {
    await viewAsApi.stop();
    reopen();
    return true;
  } catch (e) { rt.toast(say(e, 'Going back to admin did not work. Try again.'), 'danger', TITLE); return false; }
}

/** Both as commands (console-control@1): by voice, REST and MCP, not only by tapping. */
export function registerViewAsActions(rt: AxfRuntime): void {
  rt.actions.register('mcplanding.view-as-james', () => void startViewAs(rt), { label: "Admin: view James's app as James sees it (read-only)", effect: 'navigate' });
  rt.actions.register('mcplanding.back-to-admin', () => void backToAdmin(rt), { label: 'Admin: stop viewing as James and go back to the admin panel', effect: 'navigate' });
}

/** In the admin panel: what it does, and the button. */
export function ViewAsJamesPanel() {
  const rt = useRuntime();
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); if (!(await startViewAs(rt))) setBusy(false); };
  return (
    <Container title={TITLE} icon="eye">
      <div className="fx-stack" data-axf-target="panel:mcplanding.view-as">
        <Note>
          Opens James's app exactly as he sees it: his landing page, desktop, shell, files, gallery, ChatGPT setup and settings, with his data and his look.
          Read-only: nothing you do there changes anything of his or signs him out. Back to admin is at the top of every page, and each view is written to the access log.
        </Note>
        <div className="fx-row fx-row--wrap">
          <Button tone="primary" icon="eye" id="mcplanding-view-as-james" busy={busy} onClick={() => void go()}>View as James</Button>
        </div>
      </div>
    </Container>
  );
}

/** Above every page while viewing as James: what this is, and Back to admin. Draws nothing otherwise. */
export function ViewAsJamesBar() {
  const rt = useRuntime();
  const on = useViewingAs();
  const [busy, setBusy] = useState(false);
  useEffect(() => { void viewingAs.load(); }, []);
  if (!on) return null;
  const back = async () => { setBusy(true); if (!(await backToAdmin(rt))) setBusy(false); };
  return (
    <div role="region" aria-label="Viewing as James" data-axf-target="panel:mcplanding.view-as-bar">
      <Note tone="warning" icon="eye">
        <div className="fx-row fx-row--between fx-row--wrap">
          <span>Viewing as James, read-only: this is his app as he sees it. Nothing here changes his things or signs him out.</span>
          <Button tone="primary" size="sm" icon="shield" id="mcplanding-back-to-admin" busy={busy} onClick={() => void back()}>Back to admin</Button>
        </div>
      </Note>
    </div>
  );
}
