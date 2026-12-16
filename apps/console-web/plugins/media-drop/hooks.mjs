/** Lifecycle hooks (plugin-lifecycle@1). Install and uninstall walk the same list (outside.mjs), in opposite order. */
import { existsSync } from 'node:fs';
import { OUTSIDE, addAll, removeAll, report } from './outside.mjs';

export async function onInstall(ctx) {
  await addAll(ctx);
  ctx.log(`ready: ${ctx.dataDir} (${OUTSIDE.length} thing(s) added outside the folder)`);
}

export async function onUninstall(ctx) {
  await removeAll(ctx);
  ctx.log(`removed ${OUTSIDE.length} thing(s) outside the folder`);
}

export async function checks(ctx) {
  const rows = await report(ctx);
  return [
    { id: 'data-folder', ok: existsSync(ctx.dataDir), detail: ctx.dataDir },
    ...rows.map((r) => ({ id: `outside:${r.id}`, ok: r.present, detail: r.what })),
  ];
}
