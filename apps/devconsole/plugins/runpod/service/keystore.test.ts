/**
 * The RunPod key store against a made-up RunPod and a settings store in memory (standing in for axHub's).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/service/keystore.test.ts
 *
 * Fails when: a key RunPod refuses is kept, a key is kept twice or replaced without RunPod taking it, put / test /
 * replace / remove / has answer anything but a plain result or a plain error, the key is read back by anything but
 * the key getter, or the key shows in any log line or returned value.
 */
import { createKeyStore, vaultFromSettings, KEY_SETTING, type SettingsLike } from './keystore';
import { fakeRunpod, stringsIn, GOOD_KEY, OTHER_GOOD_KEY } from './client.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
let passed = 0; let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${JSON.stringify(detail).slice(0, 400)}` : ''}`); }
};

function memorySettings(): SettingsLike & { doc: Record<string, unknown> } {
  const doc: Record<string, unknown> = {};
  return { doc, get: async (k) => doc[k] ?? '', set: async (k, v) => { doc[k] = v; return v; }, reset: async (k) => { if (k) delete doc[k]; else Object.keys(doc).forEach((x) => delete doc[x]); } };
}

async function main() {
  const logs: string[] = [];
  const returned: unknown[] = [];
  const keep = <T>(r: T) => { returned.push(r); return r; };
  const rp = fakeRunpod();
  const settings = memorySettings();
  const ks = createKeyStore({ vault: vaultFromSettings(settings), fetch: rp.fetch, log: (l) => logs.push(l) });

  const h0 = keep(await ks.has());
  check('no key at first', h0.ok && h0.data.has === false, h0);
  const t0 = keep(await ks.test());
  check('test with no key: no_key', !t0.ok && t0.code === 'no_key', t0);

  const WRONG = 'WRONGKEY-zyxwvutsrqponm999';
  const pw = keep(await ks.put(WRONG));
  check('a wrong key is refused and not kept', !pw.ok && pw.code === 'wrong_key' && !(KEY_SETTING in settings.doc), pw);
  const pbad = keep(await ks.put('short'));
  check('something that is not a key never reaches RunPod', !pbad.ok && pbad.code === 'invalid' && !rp.calls.some((c) => c.auth === 'Bearer short'), pbad);

  const p1 = keep(await ks.put(`  ${GOOD_KEY}  `));
  check('put: RunPod takes it, it is kept on axHub', p1.ok && p1.data.works && settings.doc[KEY_SETTING] === GOOD_KEY, p1);
  check('put said it will not be shown again', p1.ok && /not be shown again/.test(p1.data.said));
  const h1 = keep(await ks.has());
  check('has: true, and never the key', h1.ok && h1.data.has === true && Object.keys(h1.data).join() === 'has', h1);
  const p2 = keep(await ks.put(OTHER_GOOD_KEY));
  check('put again: refused, replace instead', !p2.ok && p2.code === 'invalid' && settings.doc[KEY_SETTING] === GOOD_KEY, p2);
  const t1 = keep(await ks.test());
  check('test: the kept key works', t1.ok && t1.data.works, t1);

  const rw = keep(await ks.replace(WRONG));
  check('replace with a wrong key: refused, the old key stays', !rw.ok && rw.code === 'wrong_key' && settings.doc[KEY_SETTING] === GOOD_KEY, rw);
  const r1 = keep(await ks.replace(OTHER_GOOD_KEY));
  check('replace: the new key is kept', r1.ok && settings.doc[KEY_SETTING] === OTHER_GOOD_KEY, r1);
  check('the key getter reads the kept key (for the client only)', (await ks.keyGetter()()) === OTHER_GOOD_KEY);

  // a key RunPod stopped taking (removed on RunPod)
  const gone = fakeRunpod({ keys: [GOOD_KEY] });
  const ks2 = createKeyStore({ vault: vaultFromSettings(settings), fetch: gone.fetch, log: (l) => logs.push(l) });
  const t2 = keep(await ks2.test());
  check('test: a key RunPod no longer takes is wrong_key', !t2.ok && t2.code === 'wrong_key', t2);

  // RunPod not answering: nothing is kept
  const down = fakeRunpod({ down: true });
  const s3 = memorySettings();
  const ks3 = createKeyStore({ vault: vaultFromSettings(s3), fetch: down.fetch, log: (l) => logs.push(l) });
  const p3 = keep(await ks3.put(GOOD_KEY));
  check('RunPod not answering: not_answering, and the key is not kept untested', !p3.ok && p3.code === 'not_answering' && !(KEY_SETTING in s3.doc), p3);
  const t3 = keep(await ks3.test());
  check('test with no key while RunPod is down: no_key', !t3.ok && t3.code === 'no_key', t3);

  // a store that refuses: a plain error, the key not in it
  const broken: SettingsLike = { get: async () => '', set: async () => { throw new Error(`disk full while writing ${GOOD_KEY}`); }, reset: async () => { /* */ } };
  const ks4 = createKeyStore({ vault: vaultFromSettings(broken), fetch: rp.fetch, log: (l) => logs.push(l) });
  const p4 = keep(await ks4.put(GOOD_KEY));
  check('the store refusing is a plain error', !p4.ok && p4.code === 'failed', p4);

  const rm = keep(await ks.remove());
  check('remove: gone', rm.ok && rm.data.has === false && !(KEY_SETTING in settings.doc), rm);
  const h2 = keep(await ks.has());
  check('has after remove: false', h2.ok && h2.data.has === false);
  const rm2 = keep(await ks.remove());
  check('remove with nothing kept is fine', rm2.ok);

  const everything = [...logs, ...returned.flatMap((r) => stringsIn(r))];
  check('log lines were written', logs.length >= 8, logs);
  for (const k of [GOOD_KEY, OTHER_GOOD_KEY, WRONG]) check(`the key ${k.slice(0, 8)}… is in no log line or returned value`, !everything.some((s) => s.includes(k)), everything.filter((s) => s.includes(k)));

  console.log(`runpod keystore: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
