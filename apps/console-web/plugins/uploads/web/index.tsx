import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { Button, Note } from '@console/axf/react';
import { appMenu } from './menu';
import { FOLDER } from './api';
import { MediaDrop } from './MediaDrop';
import { MEDIA_DROP_PAGE, MEDIA_DROP_VIEW, openMediaDropTab, registerMediaDropActions } from './actions';

/** Media Drop's own tab: where the standalone page lives and a button to open it. */
function MediaDropSettings() {
  return (
    <div className="fx-stack">
      <Note tone="info">Media Drop also runs on its own in a browser tab (add it to the phone's home screen): <code>{MEDIA_DROP_PAGE}</code>. It uses the console login.</Note>
      <div className="fx-row fx-row--wrap"><Button icon="external" onClick={openMediaDropTab}>Open Media Drop in its own tab</Button></div>
    </div>
  );
}

/** Uploads: the Media Drop page (send any file to the VPS, see what's there) over the uploads server part. */
export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.uploads', // = plugin.json "id"
  label: 'Uploads',
  version: '0.3.0',
  appMenu,
  register(rt) { registerMediaDropActions(rt, 'console'); },
  views: { [MEDIA_DROP_VIEW]: { title: 'Media Drop', icon: 'upload', render: () => <MediaDrop /> } },
  nav: { label: 'Docs & media', items: [{ id: MEDIA_DROP_VIEW, label: 'Media Drop', icon: 'upload', view: MEDIA_DROP_VIEW }] },
  settingsTabs: [{ id: 'uploads', label: 'Media Drop', icon: 'upload', order: 90, parent: 'plugins' }],
  settingsPanels: [
    { id: 'uploads.page', tab: 'uploads', title: 'Its own tab', icon: 'external', order: 10, render: () => <MediaDropSettings /> },
    { id: 'uploads.lifecycle', tab: 'uploads', title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};

export { MediaDrop };
