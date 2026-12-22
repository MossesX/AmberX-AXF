import { defineConfig } from 'vite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { axfProjectGuard } from './src/axf/core/project';
import { alertsServiceWorker } from './src/axf/libs/alerts/vite-plugin.mjs';
import { pluginChunks } from './scripts/plugin-chunks.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));

/** Every plugins/<folder>/web/*.page.html (folders starting with _ are templates): rollup input name → file. */
function pluginPages(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const folder of readdirSync(dir)) {
    const web = join(dir, folder, 'web');
    if (folder.startsWith('_') || !existsSync(web)) continue;
    for (const f of readdirSync(web)) if (f.endsWith('.page.html')) out[`${folder}-${f.slice(0, -'.page.html'.length)}`] = join(web, f);
  }
  return out;
}

// `npm run dev` proxies /api to the Python backend (server/, port 7090); `npm run build:single` inlines everything.
export default defineConfig(({ mode }) => ({
  // AmberX build rule: no project is loaded or compiled without a validated manifest (project.manifest.json).
  plugins: [
    axfProjectGuard({ root, read: (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : undefined), exists: (p) => existsSync(join(root, p)) }),
    react(),
    // the alerts library's web push service worker, served and built as /alerts-sw.js
    alertsServiceWorker(),
    // plugin lazy loader: content hashes, one chunk per plugin (axf-plugin-chunks.json), per-plugin HMR (src/pluginLoader.tsx)
    pluginChunks({ pluginsDir: join(root, 'plugins') }),
    ...(mode === 'single' ? [viteSingleFile()] : []),
  ],
  // Console plugins (./plugins) import the console's framework and helpers as `@console/...`.
  resolve: { alias: { '@console': fileURLToPath(new URL('./src', import.meta.url)) } },
  // Plugin pages: a plugin may ship a page of its own (plugins/<folder>/web/<name>.page.html) that opens in its own browser
  // tab, built next to the console and served from the same origin (so the console login is its login). Not in single mode.
  build: { outDir: mode === 'single' ? 'dist-single' : 'dist', ...(mode === 'single' ? {} : { rollupOptions: { input: { main: join(root, 'index.html'), ...pluginPages(join(root, 'plugins')) } } }) },
  server: { proxy: { '/api': { target: process.env.AXF_API ?? 'http://127.0.0.1:7090', changeOrigin: true } } },
}));
