/**
 * Apps (console plugin): the console's own Apps page. Every app the framework's CI has built, from the console's copy
 * of the app catalog (apps.json + the APKs), the app built last first, with name, version, build number and build
 * time, and a Download button that hands the phone the APK from the console itself (server/__init__.py: a short-lived
 * ticket address), so opening the finished download installs it. Nothing here needs the hub's web UI.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { Apps } from './Apps';
import { findApp, refresh, startDownload } from './catalog';
import { appMenu } from './menu';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.axhub-apps',
  label: 'Apps',
  version: '0.2.0',
  appMenu,
  register(rt) {
    rt.actions.register('axhub-apps.open', () => rt.navigate('axhub-apps'), { label: 'Open the Apps page', effect: 'navigate' });
    rt.actions.register('axhub-apps.refresh', () => { void refresh(); }, { label: 'Refresh the app catalog' });
    // "download phone connect": the latest build of the named app (project or name), started in this browser
    rt.actions.register('axhub-apps.download', ([name]) => {
      void (async () => {
        const app = name ? await findApp(name) : null;
        if (!app) { rt.toast(name ? `No app called "${name}" is in the catalog.` : 'Say which app to download.', 'warning', 'Apps'); return; }
        const why = await startDownload(app.project);
        if (why) rt.toast(`${app.name} didn't download: ${why}`, 'danger', 'Apps');
        else rt.toast(`${app.name} ${app.latest.version} is downloading. Open it when it finishes to install it.`, 'success', 'Apps');
      })();
    }, { label: "Download an app's latest build", params: true });
  },
  views: {
    'axhub-apps': { title: 'Apps', icon: 'download', keywords: ["apk", "download", "catalog"], render: () => <Apps /> },
  },
  // Its own section right under Home (the nav-menu asset's "Apps" anchor), so the downloads are one tap away on a
  // phone too (Brett, Nov 23 2026: "we need an app catalog, a link in the console, so I can download all the Android apps").
  nav: { label: 'Apps', items: [{ id: 'axhub-apps', label: 'Android apps', icon: 'download', view: 'axhub-apps' }] },
};
