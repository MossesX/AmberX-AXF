/**
 * Host worker: build throttle (host-service build-throttle). The load governor for build slots lives in
 * deploy/build-throttle.mjs; this worker is its host-service@1 front. `apply` runs the one root task that writes the
 * limits (axf-task throttle-apply), `status` reads cgroupfs directly (no root needed). Each pass in host mode applies
 * again, so a lost slice heals; every launch applies too (deploy/claude-headless.sh), so container mode is enough.
 */
import { status } from '../../build-throttle.mjs';

const task = (ctx) => ctx.sudo([`${ctx.root}/deploy/host-services/bin/axf-task`, 'throttle-apply'], { timeoutMs: 60000 });
const parse = (r) => {
  let body = null;
  try { body = JSON.parse(`${r.stdout}`.trim().split('\n').filter(Boolean).slice(-1)[0] || 'null'); } catch { /* text answer */ }
  return { ok: r.ok && (!body || body.ok !== false), code: r.code, ...(body && typeof body === 'object' ? { answer: body } : {}), output: `${r.stdout}${r.stderr}`.trim().split('\n').slice(-10).join('\n') };
};

export const intervalSec = 120;

export async function tick(ctx) {
  if (ctx.dryRun) return { result: 'ok', message: 'would apply the build slot limits', effects: ['apply'] };
  const r = parse(await task(ctx));
  return { result: r.ok ? 'ok' : 'error', message: r.ok ? 'limits applied' : `apply: ${r.output.slice(-200)}`, effects: ['apply'] };
}

export const actions = {
  apply: async (_a, ctx) => (ctx.dryRun ? { dryRun: true } : parse(await task(ctx))),
  status: async (a) => status({ ms: Number.isInteger(a.sampleMs) ? a.sampleMs : 800, data: process.env.AXF_HOST_DATA }),
};
