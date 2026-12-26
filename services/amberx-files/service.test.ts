/**
 * The file service of amberx-files@1 on a real disk, with real ffmpeg, over real HTTP.
 *
 *   npx -y tsx services/amberx-files/service.test.ts        (needs ffmpeg and ffprobe)
 *
 * The store's rules are tested in `framework/core/amberx-files.test.ts` around a volume in memory. This runs the
 * parts that only exist on a server: the volume on a file system (and that nothing can leave it), pieces that arrive
 * over a socket that is cut, a file read in parts over HTTP, photos and videos made small by ffmpeg with the
 * original left byte for byte, an owner set aside and brought back by renames, a backup's hold as a file, and the
 * backup script itself (`deploy/amberx-files-backup.sh`: the records' dump and the files together).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAmberxDb } from '../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../framework/core/amberx-db-standin';
import { createAmberxFiles, servicePath, signAccess } from '../../framework/core/amberx-files';
import { FILES_HOLD_NAME, areaOf, createFilesService } from '../../framework/core/amberx-files-service';
import { httpTransport } from '../../apps/devconsole/server/files-relay';
import { ffmpegPreviewer } from './previewer';
import { httpHandler } from './server';
import { nodeVolume } from './volume';

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as { code?: string })?.code ?? 'threw'); } };
const sha = (b: Uint8Array | Buffer) => createHash('sha256').update(b).digest('hex');
const read = async (body: AsyncIterable<Uint8Array>) => { const parts: Buffer[] = []; for await (const c of body) parts.push(Buffer.from(c)); return Buffer.concat(parts); };

if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('ffprobe', ['-version']).status !== 0) { console.error('ffmpeg and ffprobe are needed for this test (apt-get install ffmpeg)'); process.exit(1); }

const tmp = mkdtempSync(join(tmpdir(), 'amberx-files-'));
const root = join(tmp, 'data');
const SECRET = 'a-secret-shared-by-the-host-and-the-service-0123456789';
const A = 'apps/notes';
const B = 'plugins/gallery-grid';

// a real photo and a real video
const photoPath = join(tmp, 'photo.jpg');
const videoPath = join(tmp, 'clip.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=2000x1500', '-frames:v', '1', photoPath]);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=640x360:rate=10', '-pix_fmt', 'yuv420p', videoPath]);
const photo = readFileSync(photoPath);
const video = readFileSync(videoPath);

const postgres = () => standInWalls(standInData());

async function main() {
  const volume = nodeVolume(root);
  const service = createFilesService({ volume, secret: SECRET, previewer: ffmpegPreviewer(volume.at), floorBytes: 1024 * 1024 });
  const handler = httpHandler(service);
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const db = createAmberxDb({ sql: postgres() });
  const files = createAmberxFiles({ db, service: httpTransport(base), secret: SECRET });
  const a = files.of(A);
  const now = () => Math.floor(Date.now() / 1000);

  /* ---------------- the volume cannot be left ---------------- */
  check('a place outside the volume is refused', await codeOf(() => volume.size(['..', 'etc', 'passwd'])) === 'threw' && await codeOf(() => volume.size(['areas/../../etc'])) === 'threw' && await codeOf(() => volume.append(['a\u0000b'], 0, Buffer.from('x'), 10)) === 'threw' && await codeOf(() => volume.remove([])) === 'threw' && await codeOf(() => volume.list(['.'])) === 'threw');
  check('health needs no access; everything else does', (await fetch(`${base}/health`)).status === 200 && (await fetch(`${base}/v1/admin/space`)).status === 401);

  /* ---------------- a user's files on the real disk: a place of their own ---------------- */
  {
    const U1 = 'c0ffee00-0000-4000-8000-000000000001';
    const U2 = 'c0ffee00-0000-4000-8000-000000000002';
    const mine = await files.of(B).put({ name: 'console.jpg', bytes: photo });
    const one = await db.for(U1).files.read(B, 'filesAll', []);
    const asU1 = createAmberxFiles({ db: db.for(U1), service: httpTransport(base), secret: SECRET });
    const asU2 = createAmberxFiles({ db: db.for(U2), service: httpTransport(base), secret: SECRET });
    const f1 = await asU1.of(B).put({ name: 'one.jpg', type: 'image/jpeg', bytes: photo });
    const at1 = join(root, 'areas', areaOf(B), `u-${U1}`, f1.id);
    check('a user\'s file is on the disk under the owner, the user and the id, with its small versions; the console\'s is straight under the owner', one.length === 0 && sha(readFileSync(join(at1, 'orig'))) === sha(photo) && readdirSync(at1).sort().join() === 'large,orig,small' && existsSync(join(root, 'areas', areaOf(B), mine.id, 'orig')) && readdirSync(join(root, 'areas', areaOf(B))).sort().join() === [mine.id, `u-${U1}`].sort().join());
    const link = await asU1.of(B).link(f1.id);
    const over = (token: string, id = f1.id, q = '') => fetch(`${base}${servicePath('files', B, id)}${q}`, { headers: { authorization: `Bearer ${token}` } });
    check('over HTTP the user\'s link opens the file and its small version', (await over(link.token)).status === 200 && (await over((await asU1.of(B).preview(f1.id))!.token, f1.id, '?v=small')).headers.get('content-type') === 'image/jpeg');
    const u2 = await signAccess(SECRET, { o: B, u: U2, f: f1.id, a: 'get', x: now() + 60 });
    const con = await signAccess(SECRET, { o: B, u: 'console', f: f1.id, a: 'get', x: now() + 60 });
    const none = await signAccess(SECRET, { o: B, f: f1.id, a: 'get', x: now() + 60 });
    check('another user, the console, or nobody with that id gets nothing', (await over(u2)).status === 404 && (await over(con)).status === 404 && (await over(none)).status === 401 && (await over(u2, f1.id, '?v=small')).status === 404);
    check('the user\'s link opens no other file, and a path cannot name a user\'s place', (await over(link.token, mine.id)).status === 403 && (await fetch(`${base}/v1/files/${encodeURIComponent(B)}/u-${U1}/${f1.id}`, { headers: { authorization: `Bearer ${con}` } })).status >= 400 && (await fetch(`${base}/v1/files/${encodeURIComponent(B)}/${encodeURIComponent(`u-${U1}/${f1.id}`)}`, { headers: { authorization: `Bearer ${con}` } })).status === 400);
    check('another user finds no such file in the store either', await asU2.of(B).get(f1.id) === null && await codeOf(() => asU2.of(B).link(f1.id)) === 'not_found' && (await asU2.of(B).list()).length === 0);
    check('the room is counted by user', (await asU1.mine()).total === photo.length && (await asU2.mine()).total === 0 && (await files.admin.users()).map((u) => `${u.user}:${u.total}`).join() === `${U1}:${photo.length},console:${photo.length}`);
    check('the list of bytes with no record sees each user\'s place', JSON.stringify(await files.admin.orphans()) === '{"orphans":[],"missing":[]}');
    await asU1.of(B).delete(f1.id);
    await asU1.of(B).purge(f1.id);
    await files.of(B).delete(mine.id);
    await files.of(B).purge(mine.id);
    check('removed for good, the user\'s bytes are gone from the disk', !existsSync(at1) && !existsSync(join(root, 'areas', areaOf(B), mine.id)));
    rmSync(join(root, 'areas', areaOf(B)), { recursive: true, force: true });
  }

  /* ---------------- a photo: stored as sent, made small once ---------------- */
  const p = await a.put({ name: '../../IMG 0001.jpg', type: 'image/jpeg', bytes: photo, by: 'brett' });
  const dir = join(root, 'areas', areaOf(A), p.id);
  check('a photo is on the volume under its owner and id, as it was sent', p.name === 'IMG 0001.jpg' && sha(readFileSync(join(dir, 'orig'))) === sha(photo) && p.checksum === sha(photo));
  check('nothing was written outside the volume', readdirSync(tmp).sort().join() === 'clip.mp4,data,photo.jpg' && readdirSync(root).join() === 'areas');
  check('ffmpeg made its small versions and read its size', p.versions.join() === 'small,large' && p.width === 2000 && p.height === 1500, p);
  const probe = (f: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', f]).toString()).streams[0];
  const small = probe(join(dir, 'small'));
  const large = probe(join(dir, 'large'));
  check('the small versions are JPEGs within their sides, in proportion', small.codec_name === 'mjpeg' && small.width === 320 && small.height === 240 && large.width === 1600 && large.height === 1200, { small, large });
  const made = statSync(join(dir, 'small')).mtimeMs;
  const again = await service.handle({ method: 'POST', path: servicePath('files', A, p.id, 'finish'), token: await signAccess(SECRET, { o: A, u: 'console', f: p.id, a: 'put', x: now() + 60, n: photo.length }), json: { name: 'x.jpg' } });
  check('they are made once and kept', again.status === 200 && statSync(join(dir, 'small')).mtimeMs === made && again.json.versions.join() === 'small,large');
  check('the original is never changed', sha(readFileSync(join(dir, 'orig'))) === sha(photo));
  const link = await a.preview(p.id, 'small');
  const got = await fetch(`${base}${servicePath('files', A, p.id)}?v=small`, { headers: { authorization: `Bearer ${link!.token}` } });
  check('a preview comes back over HTTP as a JPEG', got.status === 200 && got.headers.get('content-type') === 'image/jpeg' && (await got.arrayBuffer()).byteLength === statSync(join(dir, 'small')).size);

  /* ---------------- a video: pieces over a socket that is cut, then parts ---------------- */
  const up = await a.begin({ name: 'clip.mp4', size: video.length, type: 'video/mp4' });
  const half = Math.floor(video.length / 2);
  // the connection dies after the first half was written
  await new Promise<void>((done) => {
    const req = request(`${base}${servicePath('files', A, up.id)}?offset=0`, { method: 'PUT', headers: { authorization: `Bearer ${up.token}`, 'content-length': String(video.length) } });
    req.on('error', () => done());
    req.write(video.subarray(0, half), () => setTimeout(() => { req.destroy(); done(); }, 150));
  });
  let received = 0;
  for (let i = 0; i < 50 && received !== half; i++) { await new Promise((r) => setTimeout(r, 50)); received = (await a.resume(up.id)).received; }
  check('an upload cut off by a lost connection keeps what arrived', received === half && statSync(join(root, 'areas', areaOf(A), up.id, 'part')).size === half, received);
  const rest = await fetch(`${base}${servicePath('files', A, up.id)}?offset=${received}`, { method: 'PUT', headers: { authorization: `Bearer ${(await a.resume(up.id)).token}` }, body: video.subarray(received) });
  check('and carries on from there', rest.status === 200 && (await rest.json()).received === video.length);
  const v = await a.finish(up.id, { checksum: sha(video) });
  const vdir = join(root, 'areas', areaOf(A), v.id);
  check('the video that arrived is the one that was sent', v.checksum === sha(video) && v.type === 'video/mp4' && sha(readFileSync(join(vdir, 'orig'))) === sha(video) && !existsSync(join(vdir, 'part')));
  check('a video gets stills and its length', v.versions.join() === 'small,large' && v.duration === 3 && v.width === 640 && probe(join(vdir, 'small')).width === 320, v);
  const vlink = await a.link(v.id);
  const part = await fetch(`${base}${servicePath('files', A, v.id)}`, { headers: { authorization: `Bearer ${vlink.token}`, range: 'bytes=100-1099' } });
  check('a video is played from parts: 206 with the part asked', part.status === 206 && part.headers.get('content-range') === `bytes 100-1099/${video.length}` && part.headers.get('content-type') === 'video/mp4' && Buffer.from(await part.arrayBuffer()).equals(video.subarray(100, 1100)));
  const headOnly = await fetch(`${base}${servicePath('files', A, v.id)}`, { method: 'HEAD', headers: { authorization: `Bearer ${vlink.token}` } });
  check('its length can be asked without its bytes', headOnly.status === 200 && headOnly.headers.get('content-length') === String(video.length) && headOnly.headers.get('accept-ranges') === 'bytes');
  check('the whole file through the store is the file', (await read((await a.bytes(v.id)).body)).equals(video));

  /* ---------------- the wall, over HTTP ---------------- */
  const b = files.of(B);
  const mine = await b.put({ name: 'b.jpg', bytes: photo });
  const cross = await fetch(`${base}${servicePath('files', A, p.id)}`, { headers: { authorization: `Bearer ${(await b.link(mine.id)).token}` } });
  check('a plugin\'s access on an app\'s file is refused by the service (403)', cross.status === 403 && (await cross.json()).code === 'refused');
  check('a page that says it is a photo is not kept on the disk', await codeOf(() => b.put({ name: 'x.jpg', type: 'image/jpeg', bytes: Buffer.from('<!doctype html><script>alert(1)</script>') })) === 'wrong_type' && readdirSync(join(root, 'areas', areaOf(B))).join() === mine.id);

  /* ---------------- a full disk ---------------- */
  const tight = createFilesService({ volume, secret: SECRET, floorBytes: (await volume.space()).total * 2 });
  const fullUp = await a.begin({ name: 'more.bin', size: 1000 });
  const full = await tight.handle({ method: 'PUT', path: servicePath('files', A, fullUp.id), query: { offset: '0' }, token: fullUp.token, body: Buffer.alloc(1000, 1) });
  check('with too little room on the real disk a piece is refused (507) and nothing is written', full.status === 507 && !existsSync(join(root, 'areas', areaOf(A), fullUp.id)));
  await a.purge(fullUp.id);

  /* ---------------- uninstall and restore, a backup's hold ---------------- */
  writeFileSync(join(root, FILES_HOLD_NAME), 'backup\n');
  await a.delete(p.id);
  check('while the hold file is there nothing is removed', await codeOf(() => a.purge(p.id)) === 'busy' && existsSync(join(dir, 'orig')));
  rmSync(join(root, FILES_HOLD_NAME));
  await a.restore(p.id);
  await db.uninstall(A);
  check('an uninstalled owner\'s area is set aside by a rename', !existsSync(join(root, 'areas', areaOf(A))) && readdirSync(join(root, 'retired')).length === 1 && readdirSync(join(root, 'retired'))[0]!.startsWith(`${areaOf(A)}@`));
  await db.restore(A);
  check('and comes back whole with its restore', sha(readFileSync(join(dir, 'orig'))) === sha(photo) && existsSync(join(dir, 'small')) && (await a.get(p.id))?.state === 'ready' && readdirSync(join(root, 'retired')).length === 0);
  const sp = await files.admin.space();
  check('the real disk\'s room is read', sp.total > sp.free && sp.free > 0 && sp.used >= photo.length * 2 + video.length);

  /* ---------------- the backup: files and a marker of the records together ---------------- */
  const script = join(import.meta.dirname ?? '.', '../../deploy/amberx-files-backup.sh');
  const dest = join(tmp, 'backups');
  const fakeDump = join(tmp, 'dump.sh');
  writeFileSync(fakeDump, `#!/bin/sh\n[ -f "${join(root, FILES_HOLD_NAME)}" ] || exit 9\necho "-- records of the file store"\n`, { mode: 0o755 });
  const run = () => spawnSync('bash', [script], { env: { ...process.env, AMBERX_FILES_VOLUME: root, AMBERX_FILES_BACKUPS: dest, AMBERX_FILES_DUMP_CMD: fakeDump, AMBERX_FILES_BACKUP_KEEP: '2', AMBERX_FILES_BACKUP_DRY: '1' }, encoding: 'utf8' });
  const r1 = run();
  const snaps = () => readdirSync(dest).filter((x) => /^\d{8}T\d{6}Z$/.test(x)).sort();
  check('the backup runs', r1.status === 0 && snaps().length === 1, r1.stderr + r1.stdout);
  const snap = join(dest, snaps()[0]!);
  check('it holds the records\' dump and the files, taken while removals were held', existsSync(join(snap, 'records.sql.gz')) && sha(readFileSync(join(snap, 'files', 'areas', areaOf(A), p.id, 'orig'))) === sha(photo) && existsSync(join(snap, 'files', 'areas', areaOf(A), v.id, 'orig')) && existsSync(join(snap, 'done')));
  check('the hold is gone when it is done, and is not in the copy', !existsSync(join(root, FILES_HOLD_NAME)) && !existsSync(join(snap, 'files', FILES_HOLD_NAME)));
  check('a file that did not change takes no room twice (it is the same file on the disk)', statSync(join(snap, 'files', 'areas', areaOf(A), p.id, 'orig')).ino === statSync(join(dir, 'orig')).ino);
  await a.delete(p.id);
  await a.purge(p.id);
  check('a file removed after the backup is still in it', !existsSync(join(dir, 'orig')) && sha(readFileSync(join(snap, 'files', 'areas', areaOf(A), p.id, 'orig'))) === sha(photo));
  await new Promise((r) => setTimeout(r, 1100)); run();
  await new Promise((r) => setTimeout(r, 1100)); run();
  check('only the newest backups are kept', snaps().length === 2 && !existsSync(snap));
  writeFileSync(fakeDump, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  await new Promise((r) => setTimeout(r, 1100));
  const bad = run();
  check('a backup whose records could not be dumped is not kept, and the hold is released', bad.status !== 0 && snaps().length === 2 && !existsSync(join(root, FILES_HOLD_NAME)), bad.stdout + bad.stderr);

  server.close();
  rmSync(tmp, { recursive: true, force: true });
  console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed (amberx-files@1 service on a real disk)`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); try { rmSync(tmp, { recursive: true, force: true }); } catch { /* gone */ } process.exit(1); });
