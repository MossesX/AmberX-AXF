import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAxf, type AxfManifest } from './axf/core';
import { AxfProvider } from './axf/react';
import manifest from '../axf.manifest.json';
import { registerActions } from './actions';
import { App } from './App';
import { currentLocation } from './lib/router';
import { resolveView } from './lib/views';
import './axf/ui/axf.css';

// Hot-swappable assets, in order (framework/cli/shared-assets.mjs): every shareable asset baked at src/axf/assets, then
// X Gallery's own (src/assets), then the shared ids it tunes (src/assets-overrides).
const sharedAssets = import.meta.glob('./axf/assets/**/*.json', { eager: true, import: 'default' });
const ownAssets = import.meta.glob('./assets/**/*.json', { eager: true, import: 'default' });
const overrideAssets = import.meta.glob('./assets-overrides/**/*.json', { eager: true, import: 'default' });

const axf = createAxf({
  manifest: manifest as AxfManifest,
  assets: Object.values({ ...sharedAssets, ...ownAssets, ...overrideAssets }),
});
registerActions(axf);

// Before the first paint: the screen the address bar names.
axf.navigate(resolveView(currentLocation().pathname).id);

if (axf.loadErrors.length) console.warn('[axf] assets skipped:', axf.loadErrors);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AxfProvider runtime={axf}>
      <App />
    </AxfProvider>
  </StrictMode>,
);
