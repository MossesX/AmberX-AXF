/**
 * Media Drop as its own web app in its own browser tab (media-drop.page.html, built next to the console by vite's
 * plugin-page inputs). Same origin as the console, so the console login (axHub's wall session, or this browser's console
 * token) is its login. Its own runtime: every shared framework asset, and an app menu that holds only what Media Drop
 * needs (assets/app-menu/default-media-drop-appmenu.json). It saves its look under its own app id, never the console's.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAxf, type AxfManifest } from '@console/axf/core';
import { AxfProvider, MenuBar, ToastHost } from '@console/axf/react';
import consoleManifest from '../../../axf.manifest.json';
import { MediaDrop } from './MediaDrop';
import { registerMediaDropActions, savedLookMode, setLookMode } from './actions';
import '@console/axf/ui/axf.css';

const sharedAssets = import.meta.glob('/src/axf/assets/**/*.json', { eager: true, import: 'default' });
const ownAssets = import.meta.glob('../assets/**/*.json', { eager: true, import: 'default' });

const base = consoleManifest as unknown as AxfManifest;
const manifest = {
  ...base,
  app: { ...base.app, id: 'axf-media-drop', name: 'Media Drop' },
  startView: 'media-drop',
  defaults: { ...base.defaults, 'app-menu': 'default-media-drop-appmenu', 'nav-menu': 'default-media-drop-nav' },
  // the page is the app: no toolbar, side navigation or banner to show
  hidden: ['toolbar', 'nav-menu', 'banner'],
} as AxfManifest;

const axf = createAxf({ manifest, assets: [...Object.values(sharedAssets), ...Object.values(ownAssets)] });
registerMediaDropActions(axf, 'standalone');
setLookMode(axf, savedLookMode());
if (axf.loadErrors.length) console.warn('[media-drop] assets skipped:', axf.loadErrors);
document.title = 'Media Drop';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AxfProvider runtime={axf}>
      <div className="axp-uploads-app">
        <MenuBar />
        <main className="axp-uploads-app__main"><MediaDrop standalone /></main>
        <ToastHost />
      </div>
    </AxfProvider>
  </StrictMode>,
);
