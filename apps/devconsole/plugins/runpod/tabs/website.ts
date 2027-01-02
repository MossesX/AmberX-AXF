/**
 * The built-in Website tab of the RunPod app: RunPod's real site, live, from the browser service. It is one piece of
 * the app: for signing in, paying, and anything RunPod's API cannot do. The section itself is `website/viewer.ts`.
 *
 * Its screen answers page@1 blocks, drawn inside the app's tab; the app keeps the tab open while another is in view.
 * The app hands it the Website over the host's route to the browser service (`useWebsite`); until then, or when the
 * service is off, the tab says the website cannot be reached and offers the phone's own browser, and the rest of the
 * app works as before.
 */
import type { BuiltinScreen } from './builtin';
import { createWebsite, currentWebsite, type BrowserClient, type Website } from '../website/viewer';

export const title = 'Website';
export const ready = true;

/** No browser service here: every call answers that it cannot be reached. */
const away = { ok: false as const, code: 'unreachable', message: 'the browser service is not connected to this app' };
export const offlineClient: BrowserClient = {
  session: async () => away, start: async () => away, input: async () => away,
  handBack: async () => away, forget: async () => away, stream: async () => away,
};
let offline: Website | null = null;

export const screen: BuiltinScreen = async ({ narrow }) => {
  const web = currentWebsite() ?? (offline ??= createWebsite({ client: offlineClient }));
  if (web.state().state === 'off') await web.refresh();
  return web.blocks({ narrow });
};
