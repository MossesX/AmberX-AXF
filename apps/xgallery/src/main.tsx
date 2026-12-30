import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAxf, type AxfManifest } from './axf/core';
import { AxfProvider } from './axf/react';
import manifest from '../axf.manifest.json';
import { currentLocation } from './lib/router';
import { linkFromPath } from './lib/linkname';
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
if (axf.loadErrors.length) console.warn('[axf] assets skipped:', axf.loadErrors);

const root = createRoot(document.getElementById('root')!);
const render = (node: ReactNode) => root.render(<StrictMode><AxfProvider runtime={axf}>{node}</AxfProvider></StrictMode>);

/**
 * Two pages share this address space, and only one is ever loaded:
 *   - `/<link name>` (one path part that is not one of the app's own words): the public album page (public.tsx), for
 *     anyone, signed in or not. Only that module is fetched: the gallery's screens, its nav, menus and actions are
 *     never loaded, so nothing of the owner's can be reached from it.
 *   - every other address: the gallery (App.tsx), its screens found by the view registry.
 */
async function start(): Promise<void> {
  const link = linkFromPath(currentLocation().pathname);
  if (link !== null) {
    const { PublicAlbumPage } = await import('./public');
    render(<PublicAlbumPage link={link} />);
    return;
  }
  const [{ App }, { registerActions }, { installGallery }, { resolveView }] = await Promise.all([
    import('./App'), import('./actions'), import('./gallery/commands'), import('./lib/views'),
  ]);
  registerActions(axf);
  installGallery(axf);
  // Before the first paint: the screen the address bar names.
  axf.navigate(resolveView(currentLocation().pathname).id);
  render(<App />);
}

void start();
