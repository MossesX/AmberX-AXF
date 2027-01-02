/**
 * The RunPod Connect screen against a made-up RunPod and a settings store in memory (standing in for axHub's).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/connect.test.ts
 *
 * Fails when: it is not titled RunPod settings, is not the Connect screen while not connected or the connected state
 * (Test, Replace, Remove, the most per hour) once connected, the page is not valid page@1, the key field is not a password field or ever holds a value, the screen
 * says anything but Connected / Not connected yet about the key, Test does not say works / wrong key / RunPod not
 * answering in plain words, Remove does not ask first and say what stops working, a technical word has no plain line,
 * a press has no command or voice cannot reach one, or the key shows in any drawn text, log line or said answer.
 */
import { createConnect, CONNECT_COMMANDS, PLAIN, SECRET_FIELD } from './connect';
import { pageProblems as connectPageProblems } from '../../../../framework/core/engines/page';
import { createRunpodService, KEY_SETTING, LIMIT_SETTING, type SettingsLike } from './service';
import { fakeRunpod, stringsIn, GOOD_KEY, OTHER_GOOD_KEY } from './service/client.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
let passed = 0; let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${JSON.stringify(detail).slice(0, 500)}` : ''}`); }
};

function memorySettings(): SettingsLike & { doc: Record<string, unknown> } {
  const doc: Record<string, unknown> = {};
  return { doc, get: async (k) => doc[k] ?? '', set: async (k, v) => { doc[k] = v; return v; }, reset: async (k) => { if (k) delete doc[k]; else Object.keys(doc).forEach((x) => delete doc[x]); } };
}

/** Every block of a page (sections and the dialog opened up). */
function blocksOf(p: any): any[] {
  const out: any[] = [];
  const walk = (bs: any[]) => { for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') walk(b.blocks); } };
  walk(p.blocks); if (p.dialog) walk(p.dialog.blocks);
  return out;
}
const fieldsOf = (p: any) => blocksOf(p).filter((b) => b.kind === 'form').flatMap((b) => b.fields);
const keyFields = (p: any) => fieldsOf(p).filter((f: any) => f.id === 'key');
const pressesOf = (p: any): any[] => [
  ...blocksOf(p).flatMap((b) => [...(b.actions ?? []), ...(b.kind === 'actions' ? b.items : []), ...(b.kind === 'form' ? b.fields.filter((f: any) => f.save).map((f: any) => f.save) : [])]),
  ...(p.dialog ? [...(p.dialog.actions ?? []), p.dialog.close] : []),
];
const press = (p: any, id: string) => pressesOf(p).find((a) => a.id === id);
const allText = (p: any) => stringsIn(p).join('\n');
const statusOf = (p: any) => blocksOf(p).find((b) => b.id === 'status')?.items[0]?.value;

async function main() {
  const logs: string[] = [];
  const said: string[] = [];
  const pages: any[] = [];
  const rp = fakeRunpod();
  const settings = memorySettings();
  const service = createRunpodService({ settings, fetch: rp.fetch, log: (l) => logs.push(l) });
  const c = createConnect({ service, log: (l) => logs.push(l) });
  const page = async (width = 390) => { const p = await c.screen({ width }); pages.push(p); return p; };
  const run = async (cmd: string, args: any = {}) => { const r = await c.run(cmd, args); said.push(r.said); return r; };
  const tap = async (a: any, typed: any = {}) => run(a.command, { ...(a.args ?? {}), ...typed });

  /* ------------------------------------------------------------ no key */
  let p = await page();
  check('the page is valid page@1', connectPageProblems(p).length === 0, connectPageProblems(p));
  check('a phone width is drawn as a phone', p.narrow === true && (await c.screen({ width: 1400 })).narrow === undefined);
  check('no key: it says Not connected yet', statusOf(p) === 'Not connected yet', statusOf(p));
  check('it is RunPod\'s settings: titled so, and while not connected it is the Connect screen', p.title === 'RunPod settings' && blocksOf(p).some((b) => b.kind === 'head' && b.title === 'Connect RunPod') && keyFields(p).length === 1);
  check('the way in is named Open RunPod settings, and "connect runpod" said is it', CONNECT_COMMANDS.find((x) => x.name === 'connect.show')!.label === 'Open RunPod settings' && c.heard('connect runpod')?.command === 'runpod.connect.show');
  const kf = keyFields(p);
  check('no key: one key field, a password field, empty', kf.length === 1 && kf[0][SECRET_FIELD] === true && kf[0].value === '' && kf[0].multiline === false && kf[0].required === true, kf);
  check('the key field has a plain line under it', typeof kf[0]?.hint === 'string' && kf[0].hint.length > 20);
  for (const [k, text] of Object.entries(PLAIN)) check(`the plain line about ${k} is on the page`, allText(p).includes(text));
  check('every press has a command of the plugin', pressesOf(p).every((a) => typeof a.command === 'string' && a.command.startsWith('runpod.connect.')), pressesOf(p).map((a) => a.command));
  check('no Test or Remove before there is a key', !press(p, 'test') && !press(p, 'remove'));
  const t0 = await run('runpod.connect.test');
  check('test with no key: says there is none, plainly', !t0.ok && t0.code === 'no_key' && /Not connected yet/.test(t0.said), t0);

  /* ------------------------------------------------------------ a wrong key */
  const WRONG = 'WRONGKEY-zyxwvutsrqponm999';
  let r = await tap(press(p, 'save'), { key: WRONG });
  p = await page();
  check('a wrong key: "Wrong key", not kept', !r.ok && r.code === 'wrong_key' && /^Wrong key\./.test(r.said) && !(KEY_SETTING in settings.doc), r);
  check('a wrong key: still Not connected yet, and the answer shows', statusOf(p) === 'Not connected yet' && blocksOf(p).some((b) => b.kind === 'note' && b.title === 'Wrong key'));
  check('nothing typed: asked for it, nothing sent', !(await run('runpod.connect.save', { key: '  ' })).ok && rp.calls.every((x: any) => x.auth !== 'Bearer '));
  const shape = await run('runpod.connect.save', { key: 'short' });
  check('something that is not a key: said plainly', !shape.ok && shape.code === 'invalid' && /does not look like a RunPod key/.test(shape.said), shape);

  /* ------------------------------------------------------------ RunPod not answering while connecting */
  rp.state.down = true;
  r = await run('runpod.connect.save', { key: GOOD_KEY });
  check('RunPod not answering: said so, nothing kept', !r.ok && r.code === 'not_answering' && /RunPod is not answering/.test(r.said) && !(KEY_SETTING in settings.doc), r);
  rp.state.down = false;

  /* ------------------------------------------------------------ a good key */
  p = await page();
  r = await tap(press(p, 'save'), { key: GOOD_KEY });
  p = await page();
  check('a good key: Connected, kept on axHub', r.ok && r.connected === true && /^Connected\./.test(r.said) && settings.doc[KEY_SETTING] === GOOD_KEY, r);
  check('after saving the screen only says Connected', statusOf(p) === 'Connected' && keyFields(p).length === 0, statusOf(p));
  check('connected: settings show that it is connected, not the Connect screen', blocksOf(p).some((b) => b.kind === 'head' && b.title === 'RunPod is connected') && !blocksOf(p).some((b) => b.kind === 'head' && b.title === 'Connect RunPod') && !blocksOf(p).some((b) => b.kind === 'form' && b.id === 'connect'));
  check('connected: the most per hour is there too', fieldsOf(p).some((f: any) => f.id === 'limit'));
  check('connected: Test, Replace and Remove are there', !!press(p, 'test') && !!press(p, 'replace') && !!press(p, 'remove') && press(p, 'remove').tone === 'danger');
  check('the connected page is valid page@1', connectPageProblems(p).length === 0, connectPageProblems(p));
  let t = await tap(press(p, 'test'));
  check('test: "It works"', t.ok && /^It works\./.test(t.said), t);

  /* ------------------------------------------------------------ test: wrong key, RunPod not answering */
  rp.state.down = true;
  t = await run('runpod.connect.test');
  check('test while RunPod is down: "RunPod is not answering", key kept', !t.ok && t.code === 'not_answering' && /RunPod is not answering/.test(t.said) && settings.doc[KEY_SETTING] === GOOD_KEY, t);
  rp.state.down = '500';
  t = await run('runpod.connect.test');
  check('test while RunPod fails (5xx): not answering too', !t.ok && t.code === 'not_answering', t);
  rp.state.down = false;
  const gone = fakeRunpod({ keys: [OTHER_GOOD_KEY] });
  const c2 = createConnect({ service: createRunpodService({ settings, fetch: gone.fetch, log: (l) => logs.push(l) }), log: (l) => logs.push(l) });
  const t2 = await c2.run('runpod.connect.test'); said.push(t2.said);
  check('test with a key RunPod no longer takes: "Wrong key", says to replace it', !t2.ok && t2.code === 'wrong_key' && /^Wrong key\./.test(t2.said) && /Replace it/.test(t2.said), t2);
  pages.push(await c2.screen({ width: 390 }));

  /* ------------------------------------------------------------ replace */
  r = await tap(press(p, 'replace'));
  p = await page();
  check('Replace opens a small dialog with an empty password field', r.ok && p.dialog?.id === 'replace' && p.dialog.size === 'small' && keyFields(p).length === 1 && keyFields(p)[0][SECRET_FIELD] === true && keyFields(p)[0].value === '', p.dialog);
  check('the replace dialog is valid page@1', connectPageProblems(p).length === 0, connectPageProblems(p));
  r = await tap(press(p, 'replace-save'), { key: WRONG });
  check('replace with a wrong key: refused, the old key stays', !r.ok && r.code === 'wrong_key' && settings.doc[KEY_SETTING] === GOOD_KEY, r);
  p = await page();
  check('after a refused replace the dialog stays open to try again', p.dialog?.id === 'replace');
  r = await tap(press(p, 'replace-save'), { key: OTHER_GOOD_KEY });
  p = await page();
  check('replace: the new key is kept, the dialog closes, Connected', r.ok && /^Key replaced\./.test(r.said) && settings.doc[KEY_SETTING] === OTHER_GOOD_KEY && !p.dialog && statusOf(p) === 'Connected', r);
  r = await run('runpod.connect.save', { key: GOOD_KEY });
  check('Connect again while connected replaces (never two keys)', r.ok && settings.doc[KEY_SETTING] === GOOD_KEY, r);

  /* ------------------------------------------------------------ the most per hour */
  p = await page();
  const lf = fieldsOf(p).find((f: any) => f.id === 'limit');
  check('the limit field is a number with a plain line', lf?.kind === 'number' && /refused/.test(lf.hint) && !!lf.save, lf);
  r = await tap(lf.save, { value: 0 });
  check('a limit of 0 is refused plainly', !r.ok && /Limit not set/.test(r.said), r);
  r = await tap(lf.save, { value: 1.5 });
  p = await page();
  check('the limit is kept on axHub and shown', r.ok && settings.doc[LIMIT_SETTING] === 1.5 && /\$1\.50 an hour/.test(fieldsOf(p).find((f: any) => f.id === 'limit').hint), r);

  /* ------------------------------------------------------------ voice */
  const v1 = c.heard('Test the RunPod key');
  check('by voice: "test the runpod key"', v1?.command === 'runpod.connect.test' && (await run(v1.command, v1.args)).ok, v1);
  const v2 = c.heard('set the most per hour to 2.25 dollars');
  check('by voice: "set the most per hour to 2.25 dollars"', v2?.command === 'runpod.connect.limit' && v2.args.value === 2.25 && (await run(v2.command, v2.args)).ok && settings.doc[LIMIT_SETTING] === 2.25, v2);
  check('every command has a plain name and a hint, and the screen ones can be said', CONNECT_COMMANDS.every((x) => x.label && x.hint) && ['connect.show', 'connect.test', 'connect.replace', 'connect.remove'].every((n) => CONNECT_COMMANDS.find((x) => x.name === n)!.voice.length > 0));
  check('something else said is not a press', c.heard('order a pizza') === null);

  /* ------------------------------------------------------------ remove */
  p = await page();
  r = await tap(press(p, 'remove'));
  p = await page();
  check('Remove asks first: nothing removed yet', r.ok && settings.doc[KEY_SETTING] === GOOD_KEY && p.dialog?.id === 'remove', r);
  check('the question says what stops working', /What stops working/.test(p.dialog.text) && /start or stop your pods/.test(p.dialog.text) && /keep costing money/.test(allText(p.dialog)), p.dialog);
  check('the remove dialog is valid page@1, with Remove and Cancel', connectPageProblems(p).length === 0 && press(p, 'remove-yes')?.tone === 'danger' && !!press(p, 'close'));
  await tap(press(p, 'close'));
  p = await page();
  check('Cancel keeps the key', !p.dialog && settings.doc[KEY_SETTING] === GOOD_KEY && statusOf(p) === 'Connected');
  const v3 = c.heard('remove the runpod key');
  await run(v3!.command, v3!.args);
  p = await page();
  const v4 = c.heard('yes');
  check('by voice: "remove the runpod key" asks, then "yes" is the Remove press', p.dialog?.id === 'remove' && v4?.command === 'runpod.connect.remove' && v4.args.yes === true, v4);
  r = await tap(press(p, 'remove-yes'));
  p = await page();
  check('remove: gone from axHub, Not connected yet, the key field is back empty', r.ok && r.connected === false && /^Key removed\./.test(r.said) && !(KEY_SETTING in settings.doc) && statusOf(p) === 'Not connected yet' && keyFields(p)[0]?.value === '', r);
  check('after remove, Test says not connected', (await run('runpod.connect.test')).code === 'no_key');

  /* ------------------------------------------------------------ axHub not answering */
  const down: SettingsLike = { get: async () => { throw new Error('axHub down'); }, set: async () => { throw new Error('axHub down'); }, reset: async () => { throw new Error('axHub down'); } };
  const c3 = createConnect({ service: createRunpodService({ settings: down, fetch: rp.fetch }), log: (l) => logs.push(l) });
  const p3 = await c3.screen({ width: 390 }); pages.push(p3);
  check('axHub not answering: the page says so with Try again, still valid', connectPageProblems(p3).length === 0 && (p3.blocks[0].state === 'error' || statusOf(p3) === 'Not connected yet'), p3.blocks[0]);
  const s3 = await c3.run('runpod.connect.save', { key: GOOD_KEY }); said.push(s3.said);
  check('axHub refusing to keep the key: a plain "Not done", not connected', !s3.ok && /^Not done\./.test(s3.said), s3);
  check('an unknown press answers not available', (await c.run('runpod.connect.explode')).code === 'not_available');

  /* ------------------------------------------------------------ the key is nowhere */
  const drawn = pages.flatMap((x) => stringsIn(x));
  check('log lines were written', logs.length >= 8, logs);
  for (const k of [GOOD_KEY, OTHER_GOOD_KEY, WRONG]) {
    const tag = k.slice(0, 8);
    check(`the key ${tag}… is in no drawn text`, !drawn.some((s) => s.includes(k)), drawn.filter((s) => s.includes(k)));
    check(`the key ${tag}… is in no log line`, !logs.some((s) => s.includes(k)), logs.filter((s) => s.includes(k)));
    check(`the key ${tag}… is in no said answer (the chat)`, !said.some((s) => s.includes(k)), said.filter((s) => s.includes(k)));
    check(`no part of the key ${tag}… is drawn`, !drawn.some((s) => s.includes(k.slice(-8))));
  }
  check('no key field ever carried a value', pages.every((x) => keyFields(x).every((f: any) => f.value === '')));

  console.log(`runpod connect: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
