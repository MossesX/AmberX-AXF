/**
 * Lifecycle hooks (plugin-lifecycle@1). Build Studio keeps everything through data-store@1 under its own namespace
 * (plugins/build-studio: store.json + archive/<id>.json; on axf-data the build_studio_* tables). Install makes the data
 * folder; the store starts empty. Uninstall removes the data folder.
 */
import { existsSync, mkdirSync } from 'node:fs';

export async function onInstall(ctx) {
  mkdirSync(ctx.dataDir, { recursive: true });
  ctx.log('Build Studio: the store starts empty; the one-time archive import is POST /api/plugins/build-studio/import (README.md)');
}
export async function onUninstall(ctx) { ctx.log('removing the Build Studio data folder'); }
export async function checks(ctx) {
  return [{ id: 'data-folder', ok: existsSync(ctx.dataDir), detail: ctx.dataDir }];
}
