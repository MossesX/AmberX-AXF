/**
 * Lifecycle hooks (plugin-lifecycle@1). The only data is Brett's changes over the shipped defaults (defaults.json), kept
 * through data-store@1 in the plugin's namespace (plugins/status-animations/config.json). Install makes the data folder;
 * uninstall removes it. Other plugins hold nothing of it: they ask the axf.status-animations@1 capability each time.
 */
import { existsSync, mkdirSync } from 'node:fs';

export async function onInstall(ctx) {
  mkdirSync(ctx.dataDir, { recursive: true });
  ctx.log('Status animations: every status starts on its shipped animation (defaults.json); Settings → Plugins → Status animations');
}
export async function onUninstall(ctx) { ctx.log('removing the saved animation changes; badges and rows go back to still, their menu items go with the plugin'); }
export async function checks(ctx) {
  return [{ id: 'data-folder', ok: existsSync(ctx.dataDir), detail: ctx.dataDir }];
}
