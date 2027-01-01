/**
 * The file store in the Dev Console (amberx-files@1), end to end: the shell's commands by REST and by voice, the
 * Files section of an app's settings (what a tap presses), and bytes through the host's `/api/files/<access>` to a
 * real file service on a real disk.
 *
 *   npx -y tsx apps/devconsole/server/files-store.test.ts
 *
 * Fails when:
 *   - an upload through the host does not arrive whole, or cannot carry on after it was cut off
 *   - a link gives a file to somebody who is not a signed-in hub admin, after it ran out, or as a page
 *   - a piece is taken from another site, or a link to read is used to upload
 *   - something that can be done with files cannot be done by a command (so not by voice, REST and MCP), or a
 *     button of the Files section runs something that is not a registered command
 *   - a plugin reaches its app's files, or the host's own code can write a file
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAmberxDb } from '../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../framework/core/amberx-db-standin';
import { FILES_CHUNK_BYTES, createAmberxFiles, type OwnerFiles } from '../../../framework/core/amberx-files';
import { FILES_COMMANDS, FILES_SECTION, createFilesCommands, filesFamily, numberIn } from '../../../framework/core/amberx-files-commands';
import { areaOf, createFilesService } from '../../../framework/core/amberx-files-service';
import { createAppSettings, type SettingsAction, type SettingsItem } from '../../../framework/core/amberx-settings';
import { createAmberxShell, type ShellContext } from '../../../framework/core/amberx-shell';
import { httpHandler } from '../../../services/amberx-files/server';
import { nodeVolume } from '../../../services/amberx-files/volume';
import { createFilesRelay, httpTransport } from './files-relay';
import { createHost, wallSign } from './host';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const listen = (handler: (req: IncomingMessage, res: ServerResponse) => void) => new Promise<{ port: number; close(): void }>((done) => { const s = createServer(handler); s.listen(0, '127.0.0.1', () => done({ port: (s.address() as AddressInfo).port, close: () => s.close() })); });

const WALL = 'hubhubhubhubhubhubhubhubhubhubhubhubhubhub';
const SECRET = 'a-secret-shared-by-the-host-and-the-service-0123456789';
const env = (n: string) => ({ AMBERX_WALL_SECRET: WALL, AMBERX_TRUST_WALL: '1' } as Record<string, string>)[n];
/** the host name the requests really carry (fetch sets it itself): the wall's signature is for that name */
let HOSTNAME = '';
const session = (user = 'brett', role = 'admin'): Record<string, string> => {
  const ts = Math.floor(Date.now() / 1000);
  return { 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': '*', 'x-auth-sig': wallSign(WALL, user, role, '*', HOSTNAME, ts) };
};
const jpeg = (n: number, seed = 1) => { const b = Buffer.alloc(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x & 0xff; } Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]).copy(b); return b; };

async function main() {
  const tmp = mkdtempSync(join(tmpdir(), 'amberx-console-files-'));
  const volume = nodeVolume(join(tmp, 'data'));
  const service = await listen((() => { const h = httpHandler(createFilesService({ volume, secret: SECRET, floorBytes: 0 })); return (req, res) => { void h(req, res); }; })());
  const db = createAmberxDb({ sql: standInWalls(standInData()) });
  let store: ReturnType<typeof createAmberxFiles> | null = null;
  const shell = createAmberxShell({ db, files: () => store });
  const transport = httpTransport(`http://127.0.0.1:${service.port}`);
  store = createAmberxFiles({ db, service: transport, secret: SECRET, family: filesFamily(shell) });
  const ui = createFilesCommands({ shell, files: store });
  check('the file store\'s commands are added to the shell', shell.extend(ui.specs).ok);
  // (the host is the desktop: no app's settings have Appearance, so Files comes first)
  const settings = createAppSettings({ shell, desktop: true, sections: async (app) => [await ui.section(app)] });
  let pluginCtx: ShellContext | null = null;
  shell.install({ id: 'notes', label: 'Notes' });
  shell.install({ id: 'notes-list', label: 'Notes list', kind: 'plugin', app: 'notes', start: (ctx) => { pluginCtx = ctx; } });
  shell.install({ id: 'gallery', label: 'Gallery' });
  const host = createHost({ shell, settings, env });
  const relay = createFilesRelay({ files: store, service: transport, env });
  // the same relay as it is once a signed-in person is a user (the test says which with a header of its own)
  const U1 = 'c0ffee00-0000-4000-8000-000000000001';
  const relayAs: Record<string, ReturnType<typeof createFilesRelay>> = { u1: createFilesRelay({ files: store, service: transport, env, who: () => U1 }), nobody: createFilesRelay({ files: store, service: transport, env, who: () => null }) };
  const web = await listen((req, res) => {
    void (async () => {
      if (await (relayAs[String(req.headers['x-test-who'] ?? '')] ?? relay).handle(req, res)) return;
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(',') : v;
      const r = await host.handle({ method: req.method ?? 'GET', url: req.url ?? '/', headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(r.status, r.headers); res.end(r.body);
    })();
  });
  const base = `http://127.0.0.1:${web.port}`;
  HOSTNAME = `127.0.0.1:${web.port}`;
  /** REST, the way the page and any other client ask: `POST /api/shell/run` */
  const rest = async (command: string, args: Record<string, unknown> = {}) => (await fetch(`${base}/api/shell/run`, { method: 'POST', headers: { ...session(), 'content-type': 'application/json' }, body: JSON.stringify({ command, args }) })).json() as Promise<any>;
  const say = async (text: string) => (await fetch(`${base}/api/shell/voice`, { method: 'POST', headers: { ...session(), 'content-type': 'application/json' }, body: JSON.stringify({ text }) })).json() as Promise<any>;

  try {
    /* ---------------- every action is a command: what a tap, voice, REST and MCP run ---------------- */
    const commands = shell.commands().filter((c) => c.id.startsWith('amberx.files.'));
    check('everything that can be done with files is a registered command with an address and words to say', commands.length === Object.keys(FILES_COMMANDS).length && commands.every((c) => c.address && c.phrases.length > 0 && c.group === 'Files'), commands.length);
    check('numbers are heard as digits or words', numberIn('5 gigabytes') === 5 && numberIn('twenty five percent') === 25 && numberIn('eighty') === 80 && numberIn('2.5') === 2.5 && numberIn('lots') === null);

    /* ---------------- an upload through the host, cut off and carried on ---------------- */
    const photo = jpeg(FILES_CHUNK_BYTES + 200_000, 3);
    const begun = await rest('amberx.files.upload.begin', { app: 'notes', name: '../Holiday photo.jpg', size: photo.length, type: 'image/jpeg', folder: 'Trips' });
    check('REST starts an upload and answers where its pieces go', begun.ok && /^\/api\/files\/v1\./.test(begun.upload.url) && begun.upload.owner === 'apps/notes' && begun.upload.received === 0 && begun.upload.chunk === FILES_CHUNK_BYTES, begun);
    const put = (url: string, offset: number, body: Buffer, headers: Record<string, string> = session()) => fetch(`${base}${url}?offset=${offset}`, { method: 'PUT', headers, body });
    check('a piece from somebody not signed in is refused', (await put(begun.upload.url, 0, photo.subarray(0, 100), {})).status === 401);
    check('a piece from a signed-in person who is not a hub admin is refused', (await put(begun.upload.url, 0, photo.subarray(0, 100), session('conrad', 'user'))).status === 403);
    check('a piece from another site is refused', (await put(begun.upload.url, 0, photo.subarray(0, 100), { ...session(), origin: 'https://evil.example' })).status === 403);
    // the phone loses its connection in the middle of the first piece
    await new Promise<void>((done) => {
      const req = request(`${base}${begun.upload.url}?offset=0`, { method: 'PUT', headers: { ...session(), 'content-length': String(FILES_CHUNK_BYTES) } });
      req.on('error', () => done());
      req.write(photo.subarray(0, 1_000_000), () => setTimeout(() => { req.destroy(); done(); }, 200));
    });
    let resumed: any = null;
    for (let i = 0; i < 40; i++) { resumed = await rest('amberx.files.upload.resume', { owner: 'apps/notes', id: begun.upload.id }); if (resumed.upload?.received === 1_000_000) break; await new Promise((r) => setTimeout(r, 50)); }
    check('an upload cut off through the host keeps what arrived, and REST says how much', resumed.ok && resumed.upload.received === 1_000_000, resumed.upload);
    let at = resumed.upload.received;
    let lastPiece: any = null;
    while (at < photo.length) { lastPiece = await (await put(resumed.upload.url, at, photo.subarray(at, at + FILES_CHUNK_BYTES))).json(); at = lastPiece.received; }
    check('it carries on from there to the end', lastPiece.ok && at === photo.length);
    const done = await rest('amberx.files.upload.finish', { owner: 'apps/notes', id: begun.upload.id, checksum: sha(photo) });
    check('REST finishes it: the file is what was sent, named as words', done.ok && done.file.name === 'Holiday photo.jpg' && done.file.type === 'image/jpeg' && done.file.size === photo.length && done.file.by === '' && done.file.folder === 'Trips', done);
    const id = done.file.id;
    check('the bytes are on the service\'s volume under the owner and the id, and nowhere in the host', sha(readFileSync(join(tmp, 'data', 'areas', areaOf('apps/notes'), id, 'orig'))) === sha(photo) && readdirSync(tmp).join() === 'data');

    /* ---------------- a link that runs out, through the host ---------------- */
    const link = await rest('amberx.files.link', { owner: 'apps/notes', id, seconds: 60 });
    const got = await fetch(`${base}${link.url}`, { headers: session() });
    check('a link gives the file to a signed-in hub admin, as what its content is', link.ok && got.status === 200 && got.headers.get('content-type') === 'image/jpeg' && got.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(got.headers.get('content-security-policy') ?? '') && sha(Buffer.from(await got.arrayBuffer())) === sha(photo));
    const part = await fetch(`${base}${link.url}`, { headers: { ...session(), range: 'bytes=10-109' } });
    check('a part of it can be asked through the host (a video plays this way)', part.status === 206 && part.headers.get('content-range') === `bytes 10-109/${photo.length}` && Buffer.from(await part.arrayBuffer()).equals(photo.subarray(10, 110)));
    check('nobody else gets it: signed out, or signed in and not an admin', (await fetch(`${base}${link.url}`, { headers: {} })).status === 401 && (await fetch(`${base}${link.url}`, { headers: session('conrad', 'user') })).status === 403);
    // a link is for the user it was made for: the host hands it on only to that user
    const theirs = await createAmberxFiles({ db: db.for(U1), service: transport, secret: SECRET }).of('apps/notes').put({ name: 'theirs.jpg', bytes: jpeg(4000, 9) });
    const theirLink = await createAmberxFiles({ db: db.for(U1), service: transport, secret: SECRET }).of('apps/notes').link(theirs.id, { seconds: 60 });
    const asOther = await fetch(`${base}${theirLink.url}`, { headers: session() });
    const ranOut = await fetch(`${base}/api/files/v1.e30.${'A'.repeat(43)}`, { headers: session() });
    check('a link made for another user opens nothing for the owner, and says only what a link that ran out says', asOther.status === 403 && ranOut.status === 403 && JSON.stringify(await asOther.json()) === JSON.stringify(await ranOut.json()));
    check('the same id asked as the owner finds no file', (await rest('amberx.files.get', { owner: 'apps/notes', id: theirs.id })).ok === false && (await rest('amberx.files.link', { owner: 'apps/notes', id: theirs.id })).ok === false && !(await rest('amberx.files.list', { app: 'notes' })).files.some((f: any) => f.id === theirs.id));
    // the relay as it is when the signed-in person is that user: their own link opens, the owner's does not
    const own = await fetch(`${base}${theirLink.url}`, { headers: { ...session(), 'x-test-who': 'u1' } });
    check('the user it was made for gets it, and not the owner\'s link', own.status === 200 && sha(Buffer.from(await own.arrayBuffer())) === sha(jpeg(4000, 9)) && (await fetch(`${base}${link.url}`, { headers: { ...session(), 'x-test-who': 'u1' } })).status === 403);
    check('somebody with no user id gets no file at all', (await fetch(`${base}${link.url}`, { headers: { ...session(), 'x-test-who': 'nobody' } })).status === 403);
    const byUser = await rest('amberx.files.usage', {});
    check('the room is counted by user, for the limits', byUser.ok && byUser.users.some((u: any) => u.user === U1 && u.total === 4000 && u.owners[0].owner === 'apps/notes') && byUser.users.some((u: any) => u.user === 'console' && u.total >= photo.length));
    check('a link that is not one opens nothing', (await fetch(`${base}/api/files/v1.e30.${'A'.repeat(43)}`, { headers: session() })).status === 403 && (await fetch(`${base}/api/files/nope`, { headers: session() })).status === 403);
    check('a link to read cannot upload, and an upload\'s access cannot read', (await put(link.url, 0, photo.subarray(0, 10))).status === 403 && (await fetch(`${base}${resumed.upload.url}`, { headers: session() })).status === 403);
    const page = await store.of('apps/notes').put({ name: 'page.html', bytes: Buffer.from('<!doctype html><script>alert(1)</script>') });
    const pageOut = await fetch(`${base}${(await store.of('apps/notes').link(page.id)).url}`, { headers: session() });
    check('a page that was uploaded comes back through the host as a download, never as a page', pageOut.headers.get('content-type') === 'application/octet-stream' && (pageOut.headers.get('content-disposition') ?? '').startsWith('attachment'));
    const short = await store.of('apps/notes').link(id, { seconds: 10 });
    const shortToken = short.token;
    const real = Date.now;
    Date.now = () => real() + 11_000;
    const late = await fetch(`${base}/api/files/${shortToken}`, { headers: session() });
    Date.now = real;
    check('a link that ran out opens nothing', late.status === 401 || late.status === 403, late.status);

    /* ---------------- a plugin has its own files, and not its app's ---------------- */
    const pf = (pluginCtx as unknown as ShellContext).files as OwnerFiles;
    const mine = await pf.put({ name: 'thumb.jpg', bytes: jpeg(4000, 9) });
    check('a plugin is handed its own files', pf.owner === 'plugins/notes-list' && mine.owner === 'plugins/notes-list' && (await pf.list()).length === 1);
    check('it cannot reach its app\'s file, by id or by any call it has', (await pf.get(id)) === null && await pf.link(id).then(() => false, (e: any) => e.code === 'not_found') && !('of' in (pf as any)) && (pf as any).admin === undefined);

    /* ---------------- voice ---------------- */
    await shell.run('amberx.open', { app: 'notes' });
    const usage = await say('how much space do files use');
    check('"how much space do files use" says it', usage.ok && usage.command === 'amberx.files.usage' && /Files take .* across 2 apps\. The server has .* free; 20\.0 GB of that is kept free\./.test(usage.said), usage.said ?? usage);
    const del = await say('delete the file holiday photo');
    check('"delete the file <name>" moves it to the trash', del.ok && del.file.state === 'trashed' && /in the trash for 30 days/.test(del.said), del);
    const trash = await say('show the trash');
    check('"show the trash" lists it', trash.ok && trash.files.length === 1 && trash.files[0].id === id, trash);
    const back = await say('restore the file holiday photo');
    check('"restore the file <name>" brings it back', back.ok && back.file.state === 'ready', back);
    await say('delete the file holiday photo');
    const ask = await say('empty the trash');
    check('"empty the trash" asks first, saying how much would go', ask.ok && ask.needsConfirm === true && /removes .* for good/.test(ask.message) && (await store.of('apps/notes').list({ trash: true })).length === 1, ask);
    const emptied = await say('confirm empty the trash');
    check('"confirm empty the trash" does it', emptied.ok && emptied.removed === 1 && (await store.of('apps/notes').get(id)) === null, emptied);
    const lim = await say('set the file limit to 5 gigabytes for notes');
    check('"set the file limit to 5 gigabytes for notes" sets the limit of the app and its plugins', lim.ok && lim.limit === 5 * 1024 ** 3 && (await pf.usage()).limit === 5 * 1024 ** 3 && (await store.of('apps/gallery').usage()).limit === 10 * 1024 ** 3, lim);
    const warn = await say('warn me about files at 90 percent');
    check('"warn me about files at 90 percent" sets the level', warn.ok && warn.settings.warnAtPercent === 90, warn);
    const keep = await say('keep 30 gigabytes free');
    check('"keep 30 gigabytes free" sets the room kept free', keep.ok && keep.settings.reserveBytes === 30 * 1024 ** 3, keep);
    check('"which files does nobody refer to" lists and removes nothing', (await say('which files does nobody refer to')).ok);
    const over = await rest('amberx.files.upload.begin', { app: 'notes', name: 'big.mp4', size: 6 * 1024 ** 3 });
    check('an upload over the limit is refused through REST with the reason', !over.ok && /does not fit: apps\/notes uses .* of its 5\.00 GB limit/.test(over.message), over.message);

    /* ---------------- the Files section: what a tap presses ---------------- */
    const keeper = await store.of('apps/notes').put({ name: 'keeper.jpg', bytes: jpeg(9000, 4) });
    const binned = await store.of('apps/notes').put({ name: 'binned.jpg', bytes: jpeg(3000, 5) });
    await store.of('apps/notes').delete(binned.id);
    check('a closed settings screen asks the file store nothing', !(await settings.screen('notes'))!.sections.some((s) => s.id === FILES_SECTION));
    await rest('amberx.settings.open', { app: 'notes' });
    const view = await (await fetch(`${base}/api/shell`, { headers: session() })).json() as any;
    const section = view.appSettings.notes.sections.find((s: any) => s.id === FILES_SECTION);
    const items: Record<string, SettingsItem> = Object.fromEntries((section?.settings ?? []).map((s: SettingsItem) => [s.key, s]));
    check('every app\'s settings have a Files section, first: on the desktop there is no Appearance before it', view.appSettings.notes.sections.map((s: any) => s.id).join() === 'files,notifications,about,reset' && section.label === 'Files' && !JSON.stringify(view.appSettings.notes.sections).includes('appearance.'));
    check('it says how much the app uses against its limit', /of 5\.00 GB \(0 %\)$/.test(String(items['files.use']?.value)) && /3 files: Notes .*, plugin notes-list .*\. .* of it is in the trash\./.test(items['files.use']!.hint), items['files.use']);
    check('the limit, the warning level and the room kept free are picked by a tap', items['files.limit']!.options!.find((x) => x.on)?.label === '5.00 GB' && items['files.warn']!.options!.find((x) => x.on)?.label === '90 %' && items['files.reserve']!.options!.find((x) => x.on)?.label === '30.0 GB');
    check('the biggest files are listed, each with Delete', items['files.biggest']!.rows![0]!.label === 'keeper.jpg' && items['files.biggest']!.rows![0]!.actions[0]!.label === 'Delete' && items['files.biggest']!.rows!.length === 3);
    check('the trash is listed, each file with Restore and Delete for good, and Empty the trash asks first', items['files.trash']!.rows![0]!.label === 'binned.jpg' && items['files.trash']!.rows![0]!.actions.map((a) => a.label).join() === 'Restore,Delete for good' && Boolean(items['files.trash']!.rows![0]!.actions[1]!.confirm) && Boolean(items['files.trash']!.actions![0]!.confirm));
    check('the server\'s room and the files nobody refers to are there', /free of/.test(String(items['files.server']?.value)) && items['files.orphans']?.kind === 'list' && items['files.warnings']?.kind === 'list');
    const actions: SettingsAction[] = Object.values(items).flatMap((i) => [...(i.actions ?? []), ...(i.options ?? []), ...(i.rows ?? []).flatMap((r) => r.actions)]);
    const known = new Set(shell.commands().map((c) => c.id));
    check('every button of the section runs a registered command and has an address of its own', actions.length > 15 && actions.every((a) => known.has(a.command) && a.address.includes('/button:files-')) && new Set(actions.map((a) => a.address)).size === actions.length, actions.filter((a) => !known.has(a.command)).map((a) => a.command));
    check('Upload is a button that picks a file and starts an upload for this app', items['files.use']!.actions![0]!.file === true && items['files.use']!.actions![0]!.command === 'amberx.files.upload.begin' && items['files.use']!.actions![0]!.args.owner === 'apps/notes');
    const tapped = await rest(items['files.trash']!.rows![0]!.actions[0]!.command, items['files.trash']!.rows![0]!.actions[0]!.args);
    check('a tap on Restore restores', tapped.ok && (await store.of('apps/notes').get(binned.id))?.state === 'ready');
    const purge = items['files.trash']!.rows![0]!.actions[1]!;
    await store.of('apps/notes').delete(binned.id);
    const first = await rest(purge.command, purge.args);
    const second = await rest(purge.command, { ...purge.args, confirm: true });
    check('Delete for good does nothing on the first press and removes on the second', first.needsConfirm === true && second.ok && second.removed === binned.id && (await store.of('apps/notes').get(binned.id)) === null && (await store.of('apps/notes').get(keeper.id))?.state === 'ready');
    const whole = (await settings.screen('notes'))!.sections.find((s) => s.id === FILES_SECTION)!;
    check('there are no levels: every row of the section shows, the ones that were Developer and Administrator too, and none says a level', whole.settings.length > 5 && ['files.server', 'files.reserve', 'files.warnings', 'files.orphans'].every((k) => whole.settings.some((s) => s.key === k)) && whole.settings.every((s) => !('level' in s) && !('shown' in s)) && (await rest('amberx.settings.level', { app: 'notes', level: 'simple' })).ok === false);

    /* ---------------- the file service away: the screen still draws ---------------- */
    service.close();
    await new Promise((r) => setTimeout(r, 100));
    const away = (await settings.screen('notes'))!.sections.find((s) => s.id === FILES_SECTION)!;
    check('with the file service away the section says so and the settings screen still draws', away.settings.length === 1 && away.settings[0]!.value === 'Not available now' && (await settings.screen('notes'))!.sections.length === 4);
    check('and a command says the store is not available', (await rest('amberx.files.usage')).code === 'not_available');

    /* ---------------- the host's own code keeps nothing ---------------- */
    const here = dirname(fileURLToPath(import.meta.url));
    const WRITERS = new RegExp(`\\b(${['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]).concat([`create${'WriteStream'}`, `mkdir${'Sync'}`, 'mkdir', `open${'Sync'}`]).join('|')})\\b|node:fs`);
    for (const f of ['files-relay.ts', 'main.ts', 'host.ts']) {
      const bare = readFileSync(join(here, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      check(`${f} cannot write a file: bytes only pass through`, !WRITERS.test(bare), bare.match(WRITERS)?.[0] ?? '');
    }
  } finally {
    web.close(); service.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed (amberx-files@1 in the Dev Console)`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
