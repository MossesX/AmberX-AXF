/**
 * X Gallery in the console: one page (`view:xgallery`), one framework TabGroup (settings id `xgallery.console.tabs`).
 *
 * Every tab is a panel file: `../panels/<name>.panel.tsx` exporting `panel: XGalleryPanel` (api.ts). They are found
 * here through `import.meta.glob`, so a step that adds a screen adds one file and edits nothing else. A file that
 * exports no valid panel, or reuses an id, is left out and named in the console log.
 *
 * Above the tabs sits the page toolbar asset `view:xgallery` (../assets/toolbar/xgallery.json; handlers
 * `xgallery.refresh | open-app | restart`), so it can be restyled, reordered and pressed through the API like every
 * page toolbar. The handwritten bar is its fallback while the asset is not loaded.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, PageToolbar, SkinScope, TabGroup, usePublishPageState, useRuntime, useToolbarHandlers, type TabDef } from '@console/axf/react';
import { getConfig, page, PLUGIN_ID, restartApp, TITLE, usePage, useXGallerySettings, VIEW_ID, type XGalleryPanel } from './api';
import './xgallery.css';

const modules = import.meta.glob('../panels/*.panel.tsx', { eager: true }) as Record<string, { panel?: XGalleryPanel }>;

function isPanel(p: unknown): p is XGalleryPanel {
  const x = p as XGalleryPanel | undefined;
  return !!x && typeof x.id === 'string' && /^[a-z][a-z0-9-]*$/.test(x.id) && typeof x.label === 'string' && !!x.label && typeof x.render === 'function';
}

/** The panels in tab order: by `order`, then label. */
export function collectPanels(found: Record<string, { panel?: unknown }> = modules): XGalleryPanel[] {
  const byId = new Map<string, XGalleryPanel>();
  for (const [file, mod] of Object.entries(found).sort(([a], [b]) => a.localeCompare(b))) {
    const p = mod?.panel;
    if (!isPanel(p)) { console.warn(`X Gallery: ${file} exports no valid panel`); continue; }
    if (byId.has(p.id)) { console.warn(`X Gallery: ${file} reuses the panel id "${p.id}"`); continue; }
    byId.set(p.id, p);
  }
  return [...byId.values()].sort((a, b) => (a.order ?? 50) - (b.order ?? 50) || a.label.localeCompare(b.label));
}

export const panels = collectPanels();
export const panelIds = (): string[] => panels.map((p) => p.id);

/** Restart the app through Coolify and say what happened; the open panels read again once it has had time to come back. */
export function useRestart(): { restart: () => Promise<boolean>; restarting: boolean } {
  const rt = useRuntime();
  const [restarting, setRestarting] = useState(false);
  const restart = useCallback(() => {
    setRestarting(true);
    return restartApp().then((r) => { rt.toast(r.message, 'success', TITLE); window.setTimeout(() => page.refresh(), 15_000); return true; },
      (e: unknown) => { rt.toast(e instanceof Error ? e.message : 'The restart failed.', 'danger', TITLE); return false; }).finally(() => setRestarting(false));
  }, [rt]);
  return { restart, restarting };
}

export function XGalleryConsole() {
  const { tab, refresh } = usePage();
  const settings = useXGallerySettings();
  const { restart, restarting } = useRestart();
  const [restartReady, setRestartReady] = useState(false);
  useEffect(() => { getConfig().then((c) => setRestartReady(c.restartReady), () => setRestartReady(false)); }, [refresh]);
  const openApp = useCallback(() => { window.open(settings.appUrl, '_blank', 'noopener'); }, [settings.appUrl]);

  usePublishPageState(VIEW_ID, { restartReady, restarting });
  useToolbarHandlers(VIEW_ID, {
    'xgallery.refresh': () => { page.refresh(); return { ok: true }; },
    'xgallery.open-app': () => { openApp(); return { ok: true }; },
    'xgallery.restart': async () => ({ ok: await restart() }),
  });

  const tabs = useMemo<TabDef[]>(() => panels.map((p) => ({ value: p.id, label: p.label, icon: p.icon })), []);
  const current = panels.find((p) => p.id === tab) ?? panels[0];
  return (
    <SkinScope kind="plugin" id={PLUGIN_ID} className="fx-stack fx-stack--lg axp-xgallery" attrs={{ 'data-axf-target': `view:${VIEW_ID}` }}>
      <header className="fx-pagehead"><div><p className="fx-eyebrow">Apps</p><h1>{TITLE}</h1><p className="fx-muted">The photo and video gallery from the console: its status, media, albums, posts and comments.</p></div></header>
      <PageToolbar view="xgallery" label={TITLE} fallback={(
        <div className="fx-row fx-row--tight fx-row--wrap" role="toolbar" aria-label={TITLE}>
          <Button size="sm" icon="refresh" id="refresh" onClick={() => page.refresh()}>Refresh</Button>
          <Button size="sm" icon="external" id="open-app" onClick={openApp}>Open X Gallery</Button>
          <Button size="sm" icon="zap" tone="danger" id="restart" busy={restarting} disabled={!restartReady} confirm="Restart X Gallery? The gallery is offline for a few seconds." onClick={() => void restart()}>Restart app</Button>
        </div>
      )} />
      {current && (
        <TabGroup id="xgallery.console.tabs" label={TITLE} className="axp-xgallery__tabs" value={current.id} onChange={(v) => page.setTab(v)} tabs={tabs}>
          <div className="axp-xgallery__panel" key={current.id}>{current.render()}</div>
        </TabGroup>
      )}
    </SkinScope>
  );
}
