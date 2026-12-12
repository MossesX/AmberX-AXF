/**
 * Passes console plugin (ai.amberx.axf.console.passes; Brett, Dec 12 2026: "make a little dialogue for it. Open it by
 * the context menu or something. And maybe a hook somewhere on the screen, with an icon").
 *
 * One dialog (`passes`, PassesDialog.tsx) with two tabs, Approval rules and Passes, and its own toolbar. Ways to open it:
 *   - right-click on the page background or the banner → Passes… (context-menu targets `default` and `banner`, the
 *     console's app-level spots; never added to another plugin's menu)
 *   - the Passes button on the banner (a shield, with the count of passes on now; core.ts placeHook): the console's
 *     app-wide buttons sit on the banner (its toolbar is hidden by default), and the banner's Move moves it
 *   - the app menu: Plugins → Passes…, Console → Passes and approval rules…
 *   - action `passes.open` (console-control@1 `function:passes.open`, voice "open passes"), `passes.show:<tab>`
 * Settings → Plugins → Passes: the button's show / side, and the lifecycle panel.
 */
import { useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button } from '@console/axf/react';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { COUNTER, FOLDER, ID, placeHook, showOf, sideOf } from './core';
import { appMenu } from './menu';
import { PassesDialog } from './PassesDialog';
import { registerPasses, statusLine, usePasses } from './state';
import './passes.css';

const SHOW_KEY = 'passes.hook.show';
const SIDE_KEY = 'passes.hook.side';

let runtime: AxfRuntime | null = null;
let watching = false;
const subs = new Set<() => void>();
let version = 0;
const bump = () => { version++; subs.forEach((f) => f()); };

function place(rt: AxfRuntime) {
  placeHook(rt, showOf(rt.settings.get(SHOW_KEY)), sideOf(rt.settings.get(SIDE_KEY)));
  bump();
}

function StatusPanel() {
  useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => version);
  const s = usePasses();
  const rt = runtime;
  if (!rt) return null;
  const on = rt.hostAttachments('banner').some((a) => a.origin === ID);
  return (
    <div className="fx-stack">
      <p className="axp-passes-dialog__sub">The Passes dialog holds axHub's approval rules and the passes on now. Open it from the shield on the banner, a right-click on the page or the banner, the menu (Plugins → Passes…) or by saying "open passes".</p>
      <p className="axp-passes-dialog__sub">{on ? `The shield is on the banner (${sideOf(rt.settings.get(SIDE_KEY))} side) · ${rt.badge(COUNTER)} on now.` : 'The shield is hidden from the banner.'} {s.at ? statusLine(s) : ''}</p>
      <div className="fx-row fx-row--wrap">
        <Button id="passes-settings-open" icon="shield" onClick={() => rt.dispatch('passes.open')}>Open Passes</Button>
      </div>
    </div>
  );
}

export const plugin: AxfWebLibrary = {
  appMenu,
  id: ID,
  label: 'Passes',
  version: '0.1.0',
  provides: ['dialog.passes', 'banner.passes'],
  register(rt) {
    runtime = rt;
    registerPasses(rt);
    if (!watching) {
      watching = true;
      for (const k of [SHOW_KEY, SIDE_KEY]) rt.settings.onChange(k, () => { if (runtime) place(runtime); });
    }
    place(rt);
  },
  dialogs: {
    passes: { title: 'Passes', icon: 'shield', render: () => <PassesDialog /> },
  },
  // the console's app-level right-click spots only: the page background and the banner
  contextMenu: [
    { id: 'passes.default', target: 'default', order: 92, items: [{ id: 'passes', label: 'Passes…', icon: 'shield', action: 'passes.open' }] },
    { id: 'passes.banner', target: 'banner', order: 92, items: [{ id: 'passes-banner', label: 'Passes…', icon: 'shield', action: 'passes.open' }] },
  ],
  settingsTabs: [{ id: FOLDER, label: 'Passes', icon: 'shield', parent: 'plugins', order: 47, description: 'The Passes dialog: approval rules and passes, and its button on the banner.' }],
  settings: [{
    id: 'passes.hook', label: 'Button on the banner', icon: 'eye', tab: FOLDER, order: 5,
    settings: [
      { key: SHOW_KEY, label: 'Show the Passes button on the banner', kind: 'toggle', default: true, scope: 'device' },
      { key: SIDE_KEY, label: 'Side', kind: 'choice', default: 'right', scope: 'device', options: [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }] },
    ],
  }],
  settingsPanels: [
    { id: 'passes.status', tab: FOLDER, title: 'Passes', icon: 'shield', order: 10, render: () => <StatusPanel /> },
    { id: 'passes.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
