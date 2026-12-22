/**
 * Phone Connect (phone-connect@1), the console side: Settings → Plugins → Phone Connect and the phone.* console actions.
 * The server decides everything (server/service.py); this file shows it and calls the same routes as MCP and the CLI.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { addLoadedSource, type LoadedItem } from '@console/control/search';
import { registerActions } from './actions';
import { appMenu } from './menu';
import { registerVoice } from './voice';
import { phone, phoneBeacon, type Device } from './client';
import { panels, showInPanel } from './settings';
import { LOOK_KEY, OVERLAY_PANEL_VIEW, OVERLAY_VIEW, OverlayMenuView, OverlayPanel } from './OverlayMenuView';
import { OVERLAY_SETTINGS_DIALOG, OverlayLookDialog } from './OverlayMenuSettings';
import { POPUP_CARD_VIEW, POPUP_DIALOG, PopupCard, PopupDialog } from './Popup';

export const TAB = 'phone-connect';

/** How often an active console window says so (the server forgets a window after 45 s without a word). */
export const PRESENCE_MS = 15000;

/**
 * Console presence: is this window the console Brett is looking at? Visible and focused, and not the phone overlay's
 * pop-up page (`?axf-open=phone.popup:<id>`, which is itself what pops) nor the phone bubble's web panel (the overlay
 * panel in page mode, `axf-embed-page=view:phone-connect-overlay-panel`, or any page the Phone Connect app's link is
 * lent to). While one window is, the server sends no pop-up anywhere: the alert goes to the bell (server/popups.py → to_bell).
 */
export function consoleActive(doc: Pick<Document, 'visibilityState' | 'hasFocus'>, search: string): boolean {
  if (/[?&]axf-open=phone\.popup(%3A|:)/i.test(search)) return false;
  if (new RegExp(`[?&]axf-embed-page=view(%3A|:)${OVERLAY_PANEL_VIEW}(&|$)`, 'i').test(search) || 'AxfPhoneLink' in globalThis) return false;
  if ('AxfPhonePopup' in globalThis) return false; // the phone's floating pop-up card (Popup.tsx PopupCard): itself what pops
  return doc.visibilityState === 'visible' && doc.hasFocus();
}

function reportPresence(): void {
  const client = Math.random().toString(36).slice(2, 12);
  let last: boolean | null = null;
  let at = 0;
  const beat = (force = false) => {
    const active = consoleActive(document, globalThis.location.search);
    // a heartbeat while active; one last word when it stops being so (an inactive window needs no beat)
    if (!force && active === last && (!active || Date.now() - at < PRESENCE_MS - 1000)) return;
    last = active; at = Date.now();
    void phone('settings', { consolePresence: { client, active } }).catch(() => undefined);
  };
  beat(true);
  setInterval(() => beat(), PRESENCE_MS);
  const now = () => beat();
  document.addEventListener('visibilitychange', now);
  globalThis.addEventListener('focus', now);
  globalThis.addEventListener('blur', now);
  globalThis.addEventListener('pagehide', () => phoneBeacon('settings', { consolePresence: { client, active: false } }));
}

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.phone-connect',
  label: 'Phone Connect',
  version: '2.0.0',
  appMenu,
  register(rt) {
    const open = () => rt.dispatch(`plugin.settings.open:${TAB}`);
    registerActions(rt, open);
    registerVoice(rt); // voice control: what can be said on the phone, as loaded items and phone.voice (after registerActions: it takes phone.voice over)
    // phone.popup:<id> — the page the phone's pop-up notification opens (popup@1): the pop-up in a framework dialog
    rt.actions.register('phone.popup', ([id = '']) => { if (id) rt.openDialog(POPUP_DIALOG, { id }); }, { label: 'Show a phone pop-up (phone.popup:<id>)', params: true, searchable: false });
    // console_show / console_open row:device/<id> and Ctrl+K: every known phone is a loaded item that opens its row
    let known: Device[] = [];
    const refresh = async () => { const r = await phone<{ devices?: Device[] }>('devices'); if (r.devices) known = r.devices; };
    void refresh().catch(() => undefined);
    setInterval(() => { if (document.visibilityState === 'visible') void refresh().catch(() => undefined); }, 60000);
    reportPresence();
    addLoadedSource('phone-connect', (): LoadedItem[] => known.map((d) => ({
      address: `row:device/${d.deviceId}`, kind: 'row', label: d.name, detail: `Phone · ${d.presence}`, icon: 'smartphone', keywords: ['phone', d.deviceId],
      open: () => { open(); showInPanel('phones', d.deviceId); },
    })));
  },
  settingsTabs: [{ id: TAB, label: 'Phone Connect', icon: 'smartphone', order: 30, parent: 'plugins', description: 'Pair the Phone Connect app, see and revoke phones, switch phone features on or off, recent commands.' }],
  settingsPanels: panels,
  dialogs: {
    [POPUP_DIALOG]: { title: 'Phone pop-up', icon: 'smartphone', searchable: false, render: (p, close) => <PopupDialog id={typeof p.id === 'string' ? p.id : ''} close={close} /> },
    // Overlay settings: what holding the overlay opens (its look, colors, position, animations, behavior; presets; reset)
    [OVERLAY_SETTINGS_DIALOG]: { title: 'Overlay settings', icon: 'sliders', size: 'wide', render: () => <OverlayLookDialog /> },
  },
  // Overlay menu (overlay-menu@1): the phone overlay's drop-down, driven from the console
  // the overlay panel is the phone bubble's web panel (page mode): a view, never a nav entry
  // the pop-up card is the phone's floating card (page mode): a view, never a nav entry
  views: { [POPUP_CARD_VIEW]: { title: 'Phone pop-up card', icon: 'smartphone', keywords: ['phone', 'pop-up', 'popup', 'card', 'overlay', 'alert', 'approval', 'veto'], render: () => <PopupCard /> }, [OVERLAY_PANEL_VIEW]: { title: 'Overlay panel', icon: 'bell', keywords: ['phone', 'overlay', 'panel', 'notifications', 'approvals', 'veto', 'missed'], render: () => <OverlayPanel /> }, [OVERLAY_VIEW]: { title: 'Overlay menu', icon: 'smartphone', keywords: ['phone', 'overlay', 'mic', 'mute', 'call record', 'background video', 'background audio', 'recorder'], render: () => <OverlayMenuView /> } },
  nav: { label: 'Docs & media', items: [{ id: OVERLAY_VIEW, label: 'Overlay menu', icon: 'smartphone', view: OVERLAY_VIEW }] },
  settings: [{
    id: 'phone-connect.overlay-menu', label: 'Overlay menu', icon: 'smartphone', tab: TAB, settings: [
      { key: LOOK_KEY, label: 'Look of the Overlay menu screen', kind: 'choice', default: 'rows', options: [{ value: 'rows', label: 'Rows' }, { value: 'cards', label: 'Cards' }, { value: 'remote', label: 'Remote pad' }], description: 'How the console draws the phone overlay\'s menu items.' },
    ],
  }],
};
