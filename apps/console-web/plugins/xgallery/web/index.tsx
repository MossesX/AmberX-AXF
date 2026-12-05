/**
 * X Gallery console plugin (web part): the page Apps → X Gallery (`view:xgallery`), its settings tab under
 * Settings → Plugins, its menu entries and its actions. The page itself, and the panel loader, is ../index.tsx.
 */
import type { AxfRuntime, SettingsGroup } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { panelIds, XGalleryConsole } from '../index';
import { APP_URL_DEFAULT, FOLDER, KEYS, page, PLUGIN_ID, readSettings, restartApp, TITLE, UPLOAD_CAP_DEFAULT, UPLOAD_CAP_MAX, UPLOAD_CAP_MIN, VIEW_ID } from './api';
import { appMenu } from './menu';

/** Settings → Plugins → X Gallery: a settings group, so it sits under the settings page's level toolbar and search. */
const settingsGroup: SettingsGroup = {
  id: 'xgallery.app',
  label: 'App',
  icon: 'grid',
  tab: 'xgallery',
  order: 10,
  description: 'How the console reaches X Gallery and how much it uploads.',
  settings: [
    { key: KEYS.appUrl, label: 'App URL', kind: 'text', default: APP_URL_DEFAULT,
      description: 'The gallery\'s public address: where Open X Gallery goes. The console\'s server reads the app from XGALLERY_URL in its own environment.' },
    { key: KEYS.uploadCapMb, label: 'Upload size cap (MB)', kind: 'number', default: UPLOAD_CAP_DEFAULT, min: UPLOAD_CAP_MIN, max: UPLOAD_CAP_MAX, step: 1,
      description: 'The largest photo or video the console uploads. The app itself takes photos up to 50 MB and videos up to 256 MB.' },
  ],
};

function registerActions(rt: AxfRuntime): void {
  const appUrl = () => readSettings((k) => { try { return rt.settings.get(k); } catch { return undefined; } }).appUrl;
  rt.actions.register('xgallery.open', () => rt.navigate(VIEW_ID), { label: 'Open X Gallery in the console' });
  rt.actions.register('xgallery.tab', ([tab]) => {
    if (tab && panelIds().includes(tab)) { page.setTab(tab); rt.navigate(VIEW_ID); } else rt.toast(`Tabs: ${panelIds().join(', ')}.`, 'warning', TITLE);
  }, { label: 'X Gallery: show a tab', params: true });
  rt.actions.register('xgallery.refresh', () => page.refresh(), { label: 'X Gallery: refresh' });
  rt.actions.register('xgallery.open-app', () => { window.open(appUrl(), '_blank', 'noopener'); }, { label: 'X Gallery: open the app' });
  rt.actions.register('xgallery.restart', () => {
    void restartApp().then((r) => rt.toast(r.message, 'success', TITLE), (e: unknown) => rt.toast(e instanceof Error ? e.message : 'The restart failed.', 'danger', TITLE));
  }, { label: 'X Gallery: restart the app' });
}

export const plugin: AxfWebLibrary = {
  id: PLUGIN_ID, // must equal plugin.json "id"
  label: TITLE,
  version: '0.1.0',
  register: registerActions,
  appMenu,
  // literal ids, titles and icons: scripts/control-inventory.mjs reads them (console_show / voice resolve the screen by name)
  views: { xgallery: { title: 'X Gallery', icon: 'grid', keywords: ['gallery', 'photos', 'videos', 'albums', 'posts', 'comments', 'feed'], render: () => <XGalleryConsole /> } },
  nav: { label: 'System', items: [{ id: 'xgallery', label: 'X Gallery', icon: 'grid', view: 'xgallery' }] },
  settings: [settingsGroup],
  settingsTabs: [{ id: 'xgallery', label: 'X Gallery', icon: 'grid', order: 90, parent: 'plugins' }],
  settingsPanels: [{ id: 'xgallery.lifecycle', tab: 'xgallery', title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
