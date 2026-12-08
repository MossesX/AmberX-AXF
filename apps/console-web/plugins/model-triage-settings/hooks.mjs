/** Lifecycle hooks (plugin-lifecycle@1). Everything the plugin writes stays in ctx.dataDir (settings.json, history.jsonl). */
import { existsSync } from 'node:fs';

export async function onInstall(ctx) { ctx.log(`ready: ${ctx.dataDir} (mode: automatic until Brett changes it)`); }
export async function onUninstall(ctx) {
  // manual-mode pins live on build steps (the builds store): take them back so no pick outlives the plugin
  try {
    const { setMode, loadSettings } = await import('./triage.mjs');
    if (loadSettings(ctx.dataDir).mode === 'manual') { process.env.AXF_MODEL_TRIAGE_SETTINGS_DIR = ctx.dataDir; const r = await setMode('automatic', 'uninstall'); ctx.log(`pins taken back: ${r.applied.length}`); }
  } catch (e) { ctx.log(`pins not taken back: ${e.message}`); }
}
export async function checks(ctx) { return [{ id: 'data-folder', ok: existsSync(ctx.dataDir), detail: ctx.dataDir }]; }
