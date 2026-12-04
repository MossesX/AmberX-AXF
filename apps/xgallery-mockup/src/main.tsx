import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAxf, type AxfManifest } from './axf/core';
import { AxfProvider } from './axf/react';
import manifest from '../axf.manifest.json';
import { registerActions } from './actions';
import { App } from './App';
import { currentRoute, formatHash } from './shell/router';
import { applyStoredMode } from './shell/theme';
import './axf/ui/axf.css';

// Every JSON file under src/assets is registered as a hot-swappable asset.
const assetModules = import.meta.glob('./assets/**/*.json', { eager: true, import: 'default' });

// A static mockup: no server, no API calls. Everything on screen comes from the bundle.
const axf = createAxf({
  manifest: manifest as AxfManifest,
  assets: Object.values(assetModules),
});
registerActions(axf);

if (axf.loadErrors.length) console.warn('[axf] assets skipped:', axf.loadErrors);

// Before the first paint: the screen in the address bar and the remembered light / dark pick.
// An empty or unknown address becomes the default screen's.
if (window.location.hash !== formatHash(currentRoute())) window.history.replaceState(null, '', formatHash(currentRoute()));
axf.navigate(currentRoute().id);
applyStoredMode(axf);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AxfProvider runtime={axf}>
      <App />
    </AxfProvider>
  </StrictMode>,
);
