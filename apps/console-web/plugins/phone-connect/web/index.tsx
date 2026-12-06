/**
 * Phone Connect (phone-connect@1), the console side: Settings → Plugins → Phone Connect and the phone.* console actions.
 * The server decides everything (server/service.py); this file shows it and calls the same routes as MCP and the CLI.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { addLoadedSource, type LoadedItem } from '@console/control/search';
import { registerActions } from './actions';
import { appMenu } from './menu';
import { phone, type Device } from './client';
import { panels, showInPanel } from './settings';
import { LOOK_KEY, OVERLAY_VIEW, OverlayMenuView } from './OverlayMenuView';

export const TAB = 'phone-connect';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.phone-connect',
  label: 'Phone Connect',
  version: '0.1.0',
  appMenu,
  register(rt) {
    const open = () => rt.dispatch(`plugin.settings.open:${TAB}`);
    registerActions(rt, open);
    // console_show / console_open row:device/<id> and Ctrl+K: every known phone is a loaded item that opens its row
    let known: Device[] = [];
    const refresh = async () => { const r = await phone<{ devices?: Device[] }>('devices'); if (r.devices) known = r.devices; };
    void refresh().catch(() => undefined);
    setInterval(() => { if (document.visibilityState === 'visible') void refresh().catch(() => undefined); }, 60000);
    addLoadedSource('phone-connect', (): LoadedItem[] => known.map((d) => ({
      address: `row:device/${d.deviceId}`, kind: 'row', label: d.name, detail: `Phone · ${d.presence}`, icon: 'smartphone', keywords: ['phone', d.deviceId],
      open: () => { open(); showInPanel('phones', d.deviceId); },
    })));
  },
  settingsTabs: [{ id: TAB, label: 'Phone Connect', icon: 'smartphone', order: 30, parent: 'plugins', description: 'Pair the Phone Connect app, see and revoke phones, switch phone features on or off, recent commands.' }],
  settingsPanels: panels,
  // Overlay menu (overlay-menu@1): the phone overlay's drop-down, driven from the console
  views: { [OVERLAY_VIEW]: { title: 'Overlay menu', icon: 'smartphone', keywords: ['phone', 'overlay', 'mic', 'mute', 'call record', 'background video', 'background audio', 'recorder'], render: () => <OverlayMenuView /> } },
  nav: { label: 'Docs & media', items: [{ id: OVERLAY_VIEW, label: 'Overlay menu', icon: 'smartphone', view: OVERLAY_VIEW }] },
  settings: [{
    id: 'phone-connect.overlay-menu', label: 'Overlay menu', icon: 'smartphone', tab: TAB, settings: [
      { key: LOOK_KEY, label: 'Look of the Overlay menu screen', kind: 'choice', default: 'rows', options: [{ value: 'rows', label: 'Rows' }, { value: 'cards', label: 'Cards' }, { value: 'remote', label: 'Remote pad' }], description: 'How the console draws the phone overlay\'s menu items.' },
    ],
  }],
};
