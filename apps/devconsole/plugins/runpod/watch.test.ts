/**
 * The RunPod watcher (apps/devconsole/plugins/runpod/watch.ts): the strip's numbers, phone warnings, Stop all.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/watch.test.ts
 *
 * Made-up answers only: a made-up key store, a made-up RunPod (pods, balance, stop), made-up app pods and a made-up
 * phone. Nothing reaches RunPod. Fails when:
 *   - no key: anything is read from RunPod, or the strip is not told "not connected"
 *   - no pods / two pods: the numbers are wrong
 *   - low credits: no warning, or one every look instead of one per drop; a new drop after a top-up does not warn
 *   - a pod over its time: no warning, or more than one per pod and run; a pod under its time warns
 *   - RunPod not answering: the last numbers are dropped, or not marked as not answering
 *   - Stop all without a yes stops anything; with a yes a pod is left running; the question does not name them
 *   - a missing Phone Connect breaks a look
 */
import { createWatch, phoneTell, stopAllPods, STOP_ALL_COMMAND, WATCH_SETTINGS, type PhoneNotice } from './watch';
import { STOP_KEEPS_DISK, stripMoney, setStripMoney } from './strip';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
};

let clock = Date.parse('2027-01-02T12:00:00Z');
const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

function world() {
  const w = {
    hasKey: true, answering: true, credits: 20,
    runpod: [] as any[], calls: [] as string[], stopped: [] as string[],
    appPods: [] as any[], appStopped: [] as string[],
    settings: { podHoursMax: 4, lowCredits: 5 } as Record<string, unknown>,
    told: [] as PhoneNotice[],
  };
  const away = { ok: false as const, code: 'not_answering' as const, message: 'RunPod did not answer in time.' };
  const watch = createWatch({
    key: { has: async () => ({ ok: true, data: { has: w.hasKey } }) },
    guard: {
      listPods: async () => { w.calls.push('listPods'); return w.answering ? { ok: true, data: w.runpod } : away; },
      balance: async () => { w.calls.push('balance'); return w.answering ? { ok: true, data: { balanceAmount: w.credits, billingMode: 'PREPAID' } } : away; },
      stopPod: async (id: string) => { w.stopped.push(id); w.runpod = w.runpod.filter((p) => p.id !== id); return { ok: true, data: { id, name: id, status: 'EXITED' } }; },
    },
    pods: {
      overview: () => ({ pods: w.appPods }),
      stopAll: async () => {
        const live = w.appPods.filter((p) => p.state === 'running');
        for (const p of live) { p.state = 'stopped'; w.appStopped.push(p.label); w.runpod = w.runpod.filter((r) => r.id !== p.runpodId); }
        return { stopped: live, failed: [] };
      },
    },
    settings: { get: async (k: string) => w.settings[k] },
    tell: async (n) => { w.told.push(n); return { queued: true }; },
    now: () => clock,
  });
  return { w, watch };
}
const pod = (id: string, name: string, cost: number, startedAgoH: number) => ({ id, name, status: 'RUNNING', cost, startedAt: iso(clock - startedAgoH * H) });

async function main() {
  check('the settings he sets have a plain name, a default and a level', WATCH_SETTINGS.length === 2 && WATCH_SETTINGS.every((s) => s.label && typeof s.default === 'number' && s.level));
  check('the stop-all command id is exported for the voice command', STOP_ALL_COMMAND === 'pods.stop-all');

  /* no key */
  let { w, watch } = world();
  w.hasKey = false;
  let m = await watch.look();
  check('no key: nothing is read from RunPod', !w.calls.length, w.calls);
  check('no key: the strip is told not connected', m.key === 'none' && stripMoney()?.key === 'none');
  check('no key: nothing is told to the phone', !w.told.length);

  /* no pods */
  ({ w, watch } = world());
  m = await watch.look();
  check('no pods: read, none running, the credits', m.answering && m.last?.running.length === 0 && m.last?.credits === 20, m);
  let a = await stopAllPods(watch, {});
  check('no pods: Stop all says nothing runs', a.ok && !a.stopped.length && /No pod is running/.test(a.said));

  /* two pods */
  ({ w, watch } = world());
  w.runpod = [pod('rp1', 'Chat pod', 0.44, 1), pod('rp2', 'Image pod', 0.69, 2), { id: 'rp3', name: 'Old', status: 'EXITED', cost: 0.2 }];
  m = await watch.look();
  check('two pods: two running with their prices', m.last?.running.map((p) => `${p.name}:${p.perHour}`).join() === 'Chat pod:0.44,Image pod:0.69', m.last);
  check('two pods under their time: no warning', !w.told.length, w.told);

  /* Stop all without a yes stops nothing */
  w.appPods = [{ plugin: 'chat', tab: 't1', pod: 'main', label: 'Chat pod', state: 'running', runpodId: 'rp1', pricePerHour: 0.44 }];
  a = await stopAllPods(watch, {});
  check('Stop all without a yes: asks', !a.ok && a.code === 'ask', a);
  check('Stop all without a yes: stops nothing', !w.stopped.length && !w.appStopped.length && w.appPods[0].state === 'running');
  check('Stop all asks naming the pods and saying the disk is kept', !a.ok && a.pods.join() === 'Chat pod,Image pod' && a.said.includes(STOP_KEEPS_DISK), a);
  check('the strip shows the question', stripMoney()?.asking?.pods.length === 2);
  a = await stopAllPods(watch, { yes: 'yes' });
  check('a yes that is not true stops nothing', !a.ok && !w.stopped.length && !w.appStopped.length);
  const k = watch.keep();
  check('keep them running: the question closes, nothing stops', k.ok && !watch.money().asking && !w.stopped.length && !w.appStopped.length);

  /* Stop all with a yes */
  a = await stopAllPods(watch, { yes: true });
  check('Stop all with a yes: the app\'s pod through the manager, the other through RunPod', a.ok && w.appStopped.join() === 'Chat pod' && w.stopped.join() === 'rp2', { a, w: { app: w.appStopped, rp: w.stopped } });
  check('Stop all with a yes: none left running', watch.money().last?.running.length === 0 && /Stopped Chat pod and Image pod/.test(a.said), watch.money());

  /* a pod over its time */
  ({ w, watch } = world());
  w.runpod = [pod('rp1', 'Chat pod', 0.44, 5), pod('rp2', 'Image pod', 0.69, 1)];
  await watch.look();
  check('a pod over its time: one warning, naming it', w.told.length === 1 && /Chat pod has run over 4 hours/.test(w.told[0].title) && w.told[0].kind === 'note', w.told);
  clock += 60_000; await watch.look(); clock += 60_000; await watch.look();
  check('a pod over its time: not one every minute', w.told.length === 1, w.told);
  w.runpod[0].startedAt = iso(clock - 6 * H); // stopped and started again, over again
  await watch.look();
  check('a new run over its time warns once more', w.told.length === 2 && w.told[0].key !== w.told[1].key);
  w.settings.podHoursMax = 0; w.runpod.push(pod('rp9', 'Third', 0.1, 50));
  await watch.look();
  check('the time set to 0: no warning', w.told.length === 2);

  /* low credits */
  ({ w, watch } = world());
  w.credits = 3;
  await watch.look();
  check('low credits: one warning', w.told.length === 1 && /credits are low: \$3\.00 left/.test(w.told[0].title), w.told);
  w.credits = 2.5; clock += 60_000; await watch.look(); w.credits = 2; clock += 60_000; await watch.look();
  check('low credits: one per drop, not one every minute', w.told.length === 1, w.told);
  w.credits = 50; await watch.look(); w.credits = 4; clock += 60_000; await watch.look();
  check('a new drop after a top-up warns again', w.told.length === 2 && w.told[0].key !== w.told[1].key);
  w.settings.lowCredits = '10'; w.credits = 60; await watch.look(); w.credits = 8; clock += 60_000; await watch.look();
  check('the mark is his setting', w.told.length === 3 && /under your mark of \$10\.00/.test(w.told[2].body), w.told[2]);

  /* RunPod not answering */
  ({ w, watch } = world());
  w.runpod = [pod('rp1', 'Chat pod', 0.44, 1)];
  await watch.look();
  const before = watch.money().last;
  w.answering = false; clock += 5 * 60_000;
  m = await watch.look();
  check('not answering: said, the last numbers kept', !m.answering && /did not answer/.test(m.problem ?? '') && m.last === before && m.last?.running.length === 1, m);
  check('not answering: nothing told to the phone', !w.told.length);
  w.answering = true; m = await watch.look();
  check('answering again: fresh numbers', m.answering && m.last!.readAt === clock);

  /* a missing Phone Connect */
  const lines: string[] = [];
  const tell = phoneTell(async () => { throw Object.assign(new Error('not available'), { code: 'not_available' }); }, (l) => lines.push(l));
  const r = await tell({ kind: 'note', key: 'k', title: 't', body: 'b' });
  check('a missing Phone Connect answers and logs a line', r === null && lines.length === 1);
  const sent: any[] = [];
  await phoneTell(async (c, args) => { sent.push([c, args]); return {}; })({ kind: 'note', key: 'k1', title: 't', body: 'b' });
  check('the phone is told through phone-connect.tell with a key', sent[0][0] === 'phone-connect.tell' && sent[0][1].key === 'k1' && sent[0][1].kind === 'note');

  setStripMoney(null);
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod watcher: ${passed} checks`);
  if (failed) proc.exit(1);
}

void main().catch((e) => { console.error(e); proc.exit(1); });
