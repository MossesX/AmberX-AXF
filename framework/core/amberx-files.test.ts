/**
 * amberx-files@1: one file store for every app and plugin, walled off, with the bytes outside Postgres.
 *
 *   npx -y tsx framework/core/amberx-files.test.ts
 *
 * The store (`amberx-files.ts`) and the service (`amberx-files-service.ts`) run whole here, the way the console's
 * host and the service's container run them, around a volume kept in memory and the stand-in walls of amberx-db@1.
 * The same against a real disk, real ffmpeg and HTTP is `services/amberx-files/service.test.ts`; the records against
 * a real Postgres are in `apps/devconsole/server/db-walls.test.ts`.
 *
 * Fails when:
 *   - another app or plugin gets at a file: through the store, or straight at the service with its own access
 *   - an upload that was cut off cannot carry on, or ends up different from what was sent
 *   - an upload is taken with the disk too full or the owner over its limit, or is refused without saying why
 *   - delete, restore, the trash's 30 days, an uninstall or its restore lose or keep the wrong thing
 *   - a name from outside reaches the volume as a path
 *   - a file that is not what it says is kept, or anything goes out as a page or a script
 *   - bytes with no record are removed without being asked, or a backup's hold is ignored
 *   - a user gets at another user's file: its record, its bytes, a small version, an upload, or through a link
 *   - a file id that was guessed, or another user's that is known, opens anything
 *   - the room each user takes is counted wrong
 */
import { createAmberxDb } from './amberx-db';
import { standInData, standInWalls } from './amberx-db-standin';
import {
  AmberxFilesError, FILES_CHUNK_BYTES, FILES_DEFAULTS, FILES_FRAME, FILES_OWNER, FILES_TRASH_DAYS, FILES_RETIRED_DAYS, cleanFileName, cleanFolder, claimedKind, createAmberxFiles,
  readAccess, servedType, servicePath, signAccess, sniffType, typeProblem, type FilesServiceRequest, type FilesTransport, type FilesWarning,
} from './amberx-files';
import { FILES_HOLD_NAME, areaOf, createFilesService, rangeOf, type FilePreviewer, type FileVolume } from './amberx-files-service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

async function main() {
const { createHash } = await node('crypto');
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as any)?.code ?? 'threw'); } };
const saidOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return ''; } catch (e) { return String((e as any)?.message ?? e); } };
const read = async (body: AsyncIterable<Uint8Array> | undefined): Promise<Uint8Array> => {
  const parts: Uint8Array[] = [];
  if (body) for await (const c of body) parts.push(c);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const utf8 = (s: string) => new TextEncoder().encode(s);
const same2 = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ what is uploaded */

const bytes = (n: number, seed = 1): Uint8Array => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x & 0xff; } return b; };
const withHead = (head: number[] | string, n: number, seed = 1): Uint8Array => { const b = bytes(n, seed); b.set(typeof head === 'string' ? utf8(head) : head, 0); return b; };
const jpeg = (n = 5000, seed = 1) => withHead([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0], n, seed);
const png = (n = 3000) => withHead([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], n);
const mp4 = (n = 9000) => withHead([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], n);
const html = utf8('<!doctype html><html><body><script>fetch("/api/shell/run")</script></body></html>');
const svg = utf8('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>');

/* ------------------------------------------------------------------ a volume kept in memory */

function memoryVolume() {
  const files = new Map<string, Uint8Array>();
  const times = new Map<string, number>();
  const state = { free: 100 * 1024 ** 3, total: 387 * 1024 ** 3, now: () => Date.now() };
  const key = (p: string[]) => p.join('/');
  const v: FileVolume = {
    async size(p) { return files.get(key(p))?.length ?? null; },
    async append(p, offset, data, max) {
      const have = files.get(key(p)) ?? new Uint8Array(0);
      if (have.length !== offset) throw new Error(`the file is ${have.length} bytes long, not ${offset}`);
      let all = have;
      const add = (c: Uint8Array) => { const next = new Uint8Array(all.length + c.length); next.set(all); next.set(c, all.length); all = next; files.set(key(p), all); times.set(key(p), state.now()); };
      if (data instanceof Uint8Array) { if (offset + data.length > max) throw new Error('more bytes than the file was said to have'); add(data); return all.length; }
      for await (const c of data) { if (all.length + c.length > max) throw new Error('more bytes than the file was said to have'); add(c); }
      return all.length;
    },
    async *read(p, start, end) { const f = files.get(key(p)); if (!f) throw new Error('not there'); yield f.subarray(start, end); },
    async sha256(p) { return sha(files.get(key(p))!); },
    async move(from, to) {
      const a = key(from); const b = key(to);
      for (const k of [...files.keys()]) if (k === a || k.startsWith(`${a}/`)) { files.set(b + k.slice(a.length), files.get(k)!); times.set(b + k.slice(a.length), times.get(k) ?? 0); files.delete(k); times.delete(k); }
    },
    async remove(p) { const a = key(p); for (const k of [...files.keys()]) if (k === a || k.startsWith(`${a}/`)) { files.delete(k); times.delete(k); } },
    async list(p) {
      const a = p.length ? `${key(p)}/` : '';
      const out = new Map<string, { name: string; dir: boolean; bytes: number; at: number }>();
      for (const [k, f] of files) {
        if (!k.startsWith(a)) continue;
        const rest = k.slice(a.length).split('/');
        const e = out.get(rest[0]!) ?? { name: rest[0]!, dir: rest.length > 1, bytes: 0, at: 0 };
        e.bytes += f.length; e.at = Math.max(e.at, times.get(k) ?? 0);
        out.set(rest[0]!, e);
      }
      return [...out.values()].sort((x, y) => x.name.localeCompare(y.name));
    },
    async space() { return { free: state.free, total: state.total }; },
  };
  return { v, files, state, paths: () => [...files.keys()].sort() };
}

/* ------------------------------------------------------------------ Postgres: the stand-in walls (settings and rows behind them) */

const postgres = () => standInWalls(standInData());

/* ------------------------------------------------------------------ the store and the service, whole */

const SECRET = 'a-secret-shared-by-the-host-and-the-service-0123456789';
const A = 'apps/notes';
const B = 'apps/gallery';
const P = 'plugins/notes-list';

function world(o: { previewer?: FilePreviewer | null; family?: (owner: string) => string[]; user?: () => string | null } = {}) {
  const vol = memoryVolume();
  const clock = { ms: Date.parse('2026-12-24T12:00:00Z') };
  vol.state.now = () => clock.ms;
  const previews: string[] = [];
  const previewer: FilePreviewer = async ({ kind, out }) => {
    for (const x of out) { previews.push(`${kind}:${x.path.join('/')}`); await vol.v.append(x.path, 0, withHead([0xff, 0xd8, 0xff], 64 + x.side), 1e9); }
    return { made: out.map(() => true), width: 4000, height: 3000, ...(kind === 'video' ? { duration: 12.5 } : {}) };
  };
  const service = createFilesService({ volume: vol.v, secret: SECRET, now: () => clock.ms, floorBytes: 5 * 1024 ** 3, ...(o.previewer === null ? {} : { previewer: o.previewer ?? previewer }) });
  const sent: FilesServiceRequest[] = [];
  const down = { is: false };
  const transport: FilesTransport = async (req) => { if (down.is) throw new Error('connect ECONNREFUSED'); sent.push(req); return service.handle(req); };
  const sql = postgres();
  const db = createAmberxDb({ sql, ...(o.user ? { user: o.user } : {}) });
  const warned: FilesWarning[] = [];
  const files = createAmberxFiles({ db, service: transport, secret: SECRET, now: () => clock.ms, warn: (w) => warned.push(w), ...(o.family ? { family: o.family } : {}) });
  return { vol, clock, service, transport, sent, down, db, sql, files, warned, previews };
}

/* ================================================================== 1. what a file is, by its content */

check('a JPEG, a PNG, an MP4, a PDF are known by their first bytes', sniffType(jpeg()).type === 'image/jpeg' && sniffType(png()).type === 'image/png' && sniffType(mp4()).type === 'video/mp4' && sniffType(utf8('%PDF-1.7 …')).type === 'application/pdf');
check('a page and a drawing with script in it are known as content that would run', sniffType(html).active && sniffType(html).type === 'text/html' && sniffType(svg).active && sniffType(svg).type === 'image/svg+xml');
check('words are words, also when the head ends inside a character', sniffType(utf8('just some notes, née')).type === 'text/plain' && sniffType(utf8('née').subarray(0, 2)).type === 'text/plain');
check('bytes that are nothing known are a plain download', sniffType(bytes(200, 7)).type === 'application/octet-stream');
check('what a file says it is comes from its type, then its name', claimedKind('a.JPG') === 'image' && claimedKind('a.bin', 'video/mp4') === 'video' && claimedKind('notes.txt') === null && claimedKind('a.svg', 'image/svg+xml') === null);
check('a page called a photo is a problem; a photo called a photo is not; a PNG called .jpg is still a photo', typeProblem('me.jpg', 'image/jpeg', sniffType(html)) !== '' && typeProblem('me.jpg', 'image/jpeg', sniffType(jpeg())) === '' && typeProblem('me.jpg', undefined, sniffType(png())) === '');
check('only pictures, video and sound go out as what they are', servedType(sniffType(jpeg())).inline && servedType(sniffType(mp4())).inline && !servedType(sniffType(html)).inline && servedType(sniffType(html)).type === 'application/octet-stream' && servedType(sniffType(svg)).type === 'application/octet-stream' && !servedType(sniffType(utf8('%PDF-1.7'))).inline);

/* ================================================================== 2. names from outside are words, never paths */

check('a path as a name keeps its last part', cleanFileName('../../etc/passwd') === 'passwd' && cleanFileName('C:\\Users\\b\\photo.jpg') === 'photo.jpg');
check('a name that cannot be shown is refused', await codeOf(() => cleanFileName('')) === 'invalid' && await codeOf(() => cleanFileName('..')) === 'invalid' && await codeOf(() => cleanFileName('a/')) === 'invalid' && await codeOf(() => cleanFileName('x'.repeat(256))) === 'invalid' && await codeOf(() => cleanFileName(7)) === 'invalid');
check('control characters and direction overrides leave a name', cleanFileName('pho\u0000to\u202egpj.exe') === 'photogpj.exe');
check('a folder that climbs is refused, not cleaned', await codeOf(() => cleanFolder('../x')) === 'invalid' && await codeOf(() => cleanFolder('a//b')) === 'invalid' && await codeOf(() => cleanFolder('/etc')) === 'invalid' && cleanFolder('Trips/2026 Lisbon') === 'Trips/2026 Lisbon' && cleanFolder(undefined) === '');

{
  const w = world();
  const f = await w.files.of(A).put({ name: '../../../etc/cron.d/evil', bytes: utf8('* * * * * root id'), folder: 'Trips/2026' });
  check('a bad name is kept as words and the bytes sit under the owner and the id only', f.name === 'evil' && f.folder === 'Trips/2026' && w.vol.paths().every((p) => p.startsWith(`areas/${areaOf(A)}/${f.id}/`)), w.vol.paths());
  check('no name, folder or tag ever reached the service', w.sent.every((r) => !/evil|cron|Trips/.test(`${r.path} ${JSON.stringify(r.query ?? {})}`)));
  check('a bad owner or id is refused before anything is asked', await codeOf(() => w.files.of('../etc')) === 'invalid' && await codeOf(() => w.files.of('Apps/Notes')) === 'invalid' && await codeOf(() => w.files.of(A).get('../../x')) === 'invalid' && await codeOf(() => w.files.of(FILES_OWNER)) === 'invalid');
  const admin = await signAccess(SECRET, { o: '*', f: '*', a: 'adm', x: Math.floor(w.clock.ms / 1000) + 60 });
  const tok = await signAccess(SECRET, { o: A, u: 'console', f: f.id, a: 'get', x: Math.floor(w.clock.ms / 1000) + 60 });
  const climb = await w.service.handle({ method: 'GET', path: `/v1/files/${encodeURIComponent('../..')}/${f.id}`, token: tok });
  const climb2 = await w.service.handle({ method: 'GET', path: `/v1/admin/area/${encodeURIComponent('../../etc')}`, token: admin });
  check('the service refuses a path that is not an owner and an id', climb.status === 400 && climb2.status === 404, [climb.status, climb2.status]);
}

/* ================================================================== 3. the wall */

{
  const w = world();
  const a = w.files.of(A);
  const b = w.files.of(B);
  const p = w.files.of(P);
  const mine = await a.put({ name: 'diary.jpg', bytes: jpeg(6000, 3), by: 'brett' });
  const theirs = await b.put({ name: 'holiday.jpg', bytes: jpeg(7000, 4) });
  check('a file is a record: name, type, size, checksum, who, when, folder, tags', mine.name === 'diary.jpg' && mine.type === 'image/jpeg' && mine.kind === 'image' && mine.size === 6000 && mine.checksum === sha(jpeg(6000, 3)) && mine.by === 'brett' && mine.at === '2026-12-24T12:00:00.000Z' && mine.state === 'ready');
  check('an owner sees its own files and no other', (await a.list()).map((f) => f.id).join() === mine.id && (await b.list()).map((f) => f.id).join() === theirs.id && (await p.list()).length === 0);
  check('another app asking for the file by its id finds nothing', await b.get(mine.id) === null && await codeOf(() => b.link(mine.id)) === 'not_found' && await codeOf(() => b.bytes(mine.id)) === 'not_found' && await codeOf(() => b.delete(mine.id)) === 'not_found' && await codeOf(() => b.update(mine.id, { name: 'x' })) === 'not_found');
  check('the app\'s own plugin is another owner: refused the same way', await p.get(mine.id) === null && await codeOf(() => p.link(mine.id)) === 'not_found');
  check('nothing is shared until it is granted', await codeOf(() => b.shared(A).get(mine.id)) === 'refused' && await codeOf(() => b.shared(A).link(mine.id)) === 'refused' && await codeOf(() => b.shared(A).bytes(mine.id)) === 'refused');

  // straight at the service, with accesses the store really signed
  const now = Math.floor(w.clock.ms / 1000);
  const bGet = (await b.link(theirs.id)).token;
  const ask = (req: FilesServiceRequest) => w.service.handle(req);
  const r1 = await ask({ method: 'GET', path: servicePath('files', A, mine.id), token: bGet });
  check('the service refuses an app\'s access on another app\'s file (403), whatever the page let through', r1.status === 403 && r1.json?.code === 'refused' && !r1.body, r1.json);
  const r2 = await ask({ method: 'GET', path: servicePath('files', B, mine.id), token: bGet });
  check('and on another file of its own than the one the access names', r2.status === 403);
  const forged = `${bGet.split('.')[0]}.${btoa(JSON.stringify({ o: A, u: 'console', f: mine.id, a: 'get', x: now + 600 })).replace(/=+$/, '')}.${bGet.split('.')[2]}`;
  check('an access changed to name another owner is not an access', (await ask({ method: 'GET', path: servicePath('files', A, mine.id), token: forged })).status === 401);
  const bKeyForA = await signAccess('another-secret-that-is-long-enough-000000', { o: A, u: 'console', f: mine.id, a: 'get', x: now + 600 });
  check('an access signed with another secret is not an access', (await ask({ method: 'GET', path: servicePath('files', A, mine.id), token: bKeyForA })).status === 401);
  check('no access at all is refused', (await ask({ method: 'GET', path: servicePath('files', A, mine.id) })).status === 401);
  check('an access to read cannot upload or remove', (await ask({ method: 'PUT', path: servicePath('files', B, theirs.id), query: { offset: '0' }, token: bGet, body: jpeg() })).status === 403 && (await ask({ method: 'DELETE', path: servicePath('files', B, theirs.id), token: bGet })).status === 403);
  check('an app\'s access is not the store\'s: space, areas, set aside are refused', (await ask({ method: 'GET', path: servicePath('admin', 'space'), token: bGet })).status === 403 && (await ask({ method: 'POST', path: servicePath('admin', 'retire', A), token: bGet })).status === 403);
  const admin = await signAccess(SECRET, { o: '*', f: '*', a: 'adm', x: now + 60 });
  check('the store\'s own access reads no file', (await ask({ method: 'GET', path: servicePath('files', A, mine.id), token: admin })).status === 403);
  check('the bytes are still the owner\'s own to read', same(await read((await a.bytes(mine.id)).body), jpeg(6000, 3)));

  // a link runs out
  const link = await a.link(mine.id, { seconds: 60 });
  check('a link is the host\'s path and an access, good for the time asked', link.url === `/api/files/${link.token}` && link.expires === now + 60 && (await w.files.access(link.token))?.o === A);
  w.clock.ms += 61_000;
  check('a link that ran out opens nothing', (await ask({ method: 'GET', path: servicePath('files', A, mine.id), token: link.token })).status === 401 && await w.files.access(link.token) === null);
  check('a link is 7 days at most', (await a.link(mine.id, { seconds: 10 ** 9 })).expires - Math.floor(w.clock.ms / 1000) === 7 * 86400);

  // sharing is a grant, and it can be taken back
  await a.grant(mine.id, B, 'brett');
  const shared = await b.shared(A).get(mine.id);
  check('a granted file can be read by the one it was granted to', shared.id === mine.id && same(await read((await b.shared(A).bytes(mine.id)).body), jpeg(6000, 3)));
  const sharedLink = await b.shared(A).link(mine.id);
  check('its link says who it was made for', (await readAccess(SECRET, sharedLink.token, Math.floor(w.clock.ms / 1000)))?.g === B);
  const other = await a.put({ name: 'other.jpg', bytes: jpeg(100, 9) });
  check('the grant is for that file and that owner only', await codeOf(() => p.shared(A).get(mine.id)) === 'refused' && await codeOf(() => b.shared(A).get(other.id)) === 'refused');
  check('the one it was granted to can read, not change or delete', await codeOf(() => b.delete(mine.id)) === 'not_found' && (await a.grants()).length === 1 && (await a.grants())[0]!.to === B && (await a.grants())[0]!.by === 'brett');
  check('a file cannot be shared with its own owner, or one that is not there', await codeOf(() => a.grant(mine.id, A)) === 'invalid' && await codeOf(() => a.grant('abcdefghijklmnopqrstuvwxyz', B)) === 'not_found');
  await a.revoke(mine.id, B);
  check('taken back, it is refused again', await codeOf(() => b.shared(A).get(mine.id)) === 'refused' && (await a.grants()).length === 0);
  await a.grant(mine.id, B);
  await a.delete(mine.id);
  check('a shared file in the trash is not there for the other either', await codeOf(() => b.shared(A).get(mine.id)) === 'not_found');
}

/* ================================================================== 4. big files: pieces, a cut-off upload, parts of a file */

{
  const w = world();
  const a = w.files.of(A);
  const whole = withHead([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 3 * 1024 * 1024 + 123, 11);
  const up = await a.begin({ name: 'clip.mp4', size: whole.length, type: 'video/mp4', tags: ['trip', 'trip', 'beach'] });
  check('an upload starts with nothing received and an access for its pieces', up.received === 0 && up.size === whole.length && up.chunk === FILES_CHUNK_BYTES && (await readAccess(SECRET, up.token, Math.floor(w.clock.ms / 1000)))?.a === 'put');
  check('until it is whole it is not a file anybody can list or link', (await a.list()).length === 0 && await codeOf(() => a.link(up.id)) === 'not_found' && (await a.usage()).uploadingBytes === whole.length);
  const piece = 1024 * 1024;
  const put = (offset: number, body: Uint8Array | AsyncIterable<Uint8Array>, token = up.token) => w.service.handle({ method: 'PUT', path: servicePath('files', A, up.id), query: { offset: String(offset) }, token, body });
  check('the first piece arrives', (await put(0, whole.subarray(0, piece))).json?.received === piece);
  // the connection is lost in the middle of the second piece
  const cut = await put(piece, (async function* () { yield whole.subarray(piece, piece + 300_000); throw new Error('socket hang up'); })());
  check('a piece that was cut off says so and says how much arrived', cut.status === 400 && cut.json?.received === piece + 300_000, cut.json);
  check('finishing an upload that is not whole is refused, and nothing is lost', await codeOf(() => a.finish(up.id)) === 'invalid' && (await a.resume(up.id)).received === piece + 300_000);
  const again = await a.resume(up.id);
  check('carrying on: the service says what it has, and gives a fresh access', again.received === piece + 300_000 && again.id === up.id);
  const wrong = await put(piece, whole.subarray(piece, 2 * piece), again.token);
  check('a piece sent from the wrong place is refused and told where to carry on', wrong.status === 409 && wrong.json?.received === piece + 300_000);
  check('more than the file was said to have is refused', (await put(again.received, bytes(whole.length), again.token)).status === 400 && (await a.resume(up.id)).received === piece + 300_000);
  for (let at = again.received; at < whole.length; at += piece) await put(at, whole.subarray(at, at + piece), again.token);
  check('a wrong checksum drops what arrived', await codeOf(() => a.finish(up.id, { checksum: 'f'.repeat(64) })) === 'corrupt' && await a.get(up.id) === null && w.vol.paths().length === 0);

  // once more, whole this time, through the store's own send (a plugin's code)
  const up2 = await a.begin({ name: 'clip.mp4', size: whole.length, type: 'video/mp4', tags: ['trip', 'trip', 'beach'] });
  check('a plugin sends pieces through the store', await a.send(up2.id, 0, whole.subarray(0, piece)) === piece && await codeOf(() => a.send(up2.id, 5, whole.subarray(0, 10))) === 'invalid');
  for (let at = piece; at < whole.length; at += piece) await a.send(up2.id, at, whole.subarray(at, at + piece));
  const f = await a.finish(up2.id, { checksum: sha(whole) });
  check('the file that arrives is the file that was sent', f.state === 'ready' && f.checksum === sha(whole) && f.size === whole.length && f.type === 'video/mp4' && f.kind === 'video' && f.tags.join() === 'trip,beach');
  check('finishing twice answers the same file (the answer may have been lost)', (await a.finish(up2.id)).checksum === f.checksum);
  check('a video gets its stills and its length, made once', f.versions.join() === 'small,large' && f.duration === 12.5 && f.width === 4000 && w.previews.length === 2 && w.previews.every((p) => p.startsWith('video:')));
  const orig = w.vol.files.get(`areas/${areaOf(A)}/${f.id}/orig`)!;
  check('the original is exactly what was sent, beside its small versions', same(orig, whole) && w.vol.paths().join() === ['large', 'orig', 'small'].map((n) => `areas/${areaOf(A)}/${f.id}/${n}`).join());

  // a video plays from parts
  const part = await a.bytes(f.id, { range: 'bytes=1000-1999' });
  check('a part of a file can be asked for (a video is not fetched whole)', part.status === 206 && part.headers['content-range'] === `bytes 1000-1999/${whole.length}` && part.headers['accept-ranges'] === 'bytes' && same(await read(part.body), whole.subarray(1000, 2000)));
  const tail = await a.bytes(f.id, { range: 'bytes=-500' });
  check('the end of a file, and from a place to the end', same(await read(tail.body), whole.subarray(whole.length - 500)) && same(await read((await a.bytes(f.id, { range: `bytes=${whole.length - 10}-` })).body), whole.subarray(whole.length - 10)));
  check('a part that is not in the file is refused (416)', (await w.service.handle({ method: 'GET', path: servicePath('files', A, f.id), token: (await a.link(f.id)).token, range: `bytes=${whole.length}-` })).status === 416 && rangeOf('bytes=5-2', 100) === 'bad' && rangeOf(undefined, 100) === null);
  const small = await a.preview(f.id, 'small');
  const smallBytes = await a.bytes(f.id, { version: 'small' });
  check('a preview is a link to the small version, a JPEG', small !== null && small.url.endsWith('?v=small') && smallBytes.type === 'image/jpeg' && (await read(smallBytes.body)).length === 64 + 320);
  check('a file with no small version has no preview', await a.preview((await a.put({ name: 'notes.txt', bytes: utf8('hello') })).id) === null);
  check('renaming, moving and tagging change the record only', (await a.update(f.id, { name: 'beach.mp4', folder: 'Trips', tags: ['x'] })).name === 'beach.mp4' && same(w.vol.files.get(`areas/${areaOf(A)}/${f.id}/orig`)!, whole) && (await a.list({ folder: 'Trips' })).length === 1 && (await a.list({ tag: 'x', kind: 'video' })).length === 1 && (await a.list({ kind: 'image' })).length === 0);
}

/* ================================================================== 5. content that is not its type; nothing runs */

{
  const w = world();
  const a = w.files.of(A);
  const said = await saidOf(() => a.put({ name: 'holiday.jpg', type: 'image/jpeg', bytes: html }));
  check('a page that says it is a photo is refused, with the reason', await codeOf(() => a.put({ name: 'holiday.jpg', type: 'image/jpeg', bytes: html })) === 'wrong_type' && /says it is a photo and its content is text\/html/.test(said), said);
  check('and nothing of it is kept: no record, no bytes', (await a.list()).length === 0 && (await a.usage()).total === 0 && w.vol.paths().length === 0, w.vol.paths());
  check('the same by its name alone, for a video and a PDF', await codeOf(() => a.put({ name: 'clip.mp4', bytes: html })) === 'wrong_type' && await codeOf(() => a.put({ name: 'bill.pdf', bytes: jpeg() })) === 'wrong_type' && w.vol.paths().length === 0);
  const page = await a.put({ name: 'page.html', type: 'text/html', bytes: html });
  const out = await a.bytes(page.id);
  check('a page uploaded as a page is kept as a file and only ever a download', page.type === 'text/html' && out.type === 'application/octet-stream' && out.headers['content-disposition']!.startsWith('attachment') && out.headers['x-content-type-options'] === 'nosniff' && /sandbox/.test(out.headers['content-security-policy']!));
  const drawing = await a.put({ name: 'logo.svg', type: 'image/svg+xml', bytes: svg });
  const dOut = await a.bytes(drawing.id);
  check('a drawing with script in it is a download too, and gets no small version', dOut.type === 'application/octet-stream' && drawing.versions.length === 0 && w.previews.length === 0);
  const photo = await a.put({ name: 'notes.txt', type: 'text/plain', bytes: jpeg() });
  check('the record says what the content is, whatever the name says', photo.type === 'image/jpeg' && photo.kind === 'image' && (await a.bytes(photo.id)).type === 'image/jpeg' && (await a.bytes(photo.id)).headers['content-disposition'] === 'inline');
  const dl = await a.link(photo.id, { download: true });
  const dlOut = await w.service.handle({ method: 'GET', path: servicePath('files', A, photo.id), token: dl.token });
  check('a download carries the file\'s name as words in a header', dlOut.headers['content-disposition'] === "attachment; filename*=UTF-8''notes.txt");
  const odd = await a.put({ name: 'né "x"\r\n.jpg', bytes: jpeg() });
  const oddOut = await w.service.handle({ method: 'GET', path: servicePath('files', A, odd.id), token: (await a.link(odd.id, { download: true })).token });
  check('a name cannot break out of that header', !/[\r\n"]/.test(oddOut.headers['content-disposition']!), oddOut.headers['content-disposition']);
  check('every answer with bytes says nosniff', [out, dOut, dlOut, oddOut].every((r) => r.headers['x-content-type-options'] === 'nosniff'));
}

/* ================================================================== 6. room: the disk, the limit, the warning */

{
  const w = world({ family: (owner) => (owner === A || owner === P ? [A, P] : [owner]) });
  const a = w.files.of(A);
  const GB = 1024 ** 3;
  check('the defaults: 10 GB an app, 20 GB kept free, a warning at 80 %', (await w.files.admin.settings()).limitBytes === 10 * GB && FILES_DEFAULTS.reserveBytes === 20 * GB && (await w.files.admin.settings()).warnAtPercent === 80);
  // a full disk
  w.vol.state.free = 20 * GB + 1000;
  const said = await saidOf(() => a.begin({ name: 'big.mp4', size: 5000 }));
  check('an upload that would leave the server too little room is refused, saying why', await codeOf(() => a.begin({ name: 'big.mp4', size: 5000 })) === 'no_room' && /20\.0 GB of that is kept free/.test(said) && /"big.mp4"/.test(said), said);
  check('and it left nothing behind', (await a.usage()).total === 0 && w.vol.paths().length === 0);
  check('one that fits beside the room kept free is taken', (await a.put({ name: 'ok.jpg', bytes: jpeg(900) })).state === 'ready');
  await w.files.admin.set({ reserveBytes: 1 * GB });
  const big = await a.begin({ name: 'big.mp4', size: 5000 });
  check('the room kept free is his to set', (await w.files.admin.space()).reserve === GB && big.received === 0);
  // the service holds its own floor whatever the console says
  w.vol.state.free = 5 * GB + 10;
  await w.files.admin.set({ reserveBytes: 0 });
  const up = await a.begin({ name: 'x.bin', size: 4000 });
  const full = await w.service.handle({ method: 'PUT', path: servicePath('files', A, up.id), query: { offset: '0' }, token: up.token, body: bytes(4000) });
  check('the service refuses a piece that would fill its volume (507), saying why', full.status === 507 && full.json?.code === 'no_room' && /keeps 5120 MB free/.test(full.json?.message), full.json);
  check('through the store that is `no_room` too', await codeOf(() => a.send(up.id, 0, bytes(4000))) === 'no_room');
  w.vol.state.free = 100 * GB;
  await w.files.admin.set({ reserveBytes: 20 * GB });
  await a.purge(big.id);
  await a.purge(up.id);
  check('an upload that is given up can be removed', (await a.usage()).uploadingBytes === 0 && await a.get(up.id) === null);

  // the limit of an app covers the app and its plugins together
  await w.files.admin.limit(A, 10_000);
  const before = (await a.usage()).total;
  check('an app\'s limit is his to set', (await a.usage()).limit === 10_000 && (await w.files.of(P).usage()).limit === 10_000 && (await w.files.of(B).usage()).limit === 10 * GB);
  await w.files.of(P).put({ name: 'p.jpg', bytes: jpeg(3000) });
  const over = await saidOf(() => a.begin({ name: 'more.jpg', size: 10_000 - before - 3000 + 1 }));
  check('an upload over the limit is refused, saying why; the plugin\'s files count toward its app\'s limit', /does not fit: apps\/notes uses .* of its 9\.77 KB limit/.test(over) && await codeOf(() => a.begin({ name: 'more.jpg', size: 10_000 - before - 3000 + 1 })) === 'over_limit', over);
  check('exactly up to the limit is taken', (await a.put({ name: 'fits.jpg', bytes: jpeg(10_000 - before - 3000 - 4000) })).state === 'ready');
  check('one file is 20 GB at most, and an empty one is not kept', await codeOf(() => a.begin({ name: 'huge.mp4', size: 21 * GB })) === 'over_limit' && await codeOf(() => a.begin({ name: 'none.txt', size: 0 })) === 'invalid');

  // the warning
  check('under the level nothing is told', w.warned.length === 0);
  const last = await a.put({ name: 'last.jpg', bytes: jpeg(3000) });
  check('passing the level tells once, with the numbers', w.warned.length === 1 && w.warned[0]!.owner === A && /of its 9\.77 KB for files \(9\d %; the warning is at 80 %\)/.test(w.warned[0]!.message), w.warned);
  await w.files.admin.sweep();
  check('it is not told again while it stays over, and it is kept to read', w.warned.length === 1 && (await w.files.admin.warnings()).length === 1);
  await a.delete(last.id);
  await a.purge(last.id);
  await w.files.admin.sweep();
  await a.put({ name: 'last.jpg', bytes: jpeg(3000) });
  check('back under and over again tells again', w.warned.length === 2);
  await w.files.admin.set({ warnAtPercent: 99 });
  check('the level is his to set (1 to 100)', (await w.files.admin.settings()).warnAtPercent === 99 && await codeOf(() => w.files.admin.set({ warnAtPercent: 0 })) === 'invalid' && await codeOf(() => w.files.admin.set({ warnAtPercent: 101 })) === 'invalid');
  w.vol.state.free = 20 * GB + 100;
  await w.files.admin.sweep();
  check('the whole store passing the level is told too', w.warned.length === 3 && w.warned[2]!.owner === FILES_OWNER && /kept free/.test(w.warned[2]!.message), w.warned[2]);
  await w.files.admin.clearWarnings();
  check('warnings can be cleared', (await w.files.admin.warnings()).length === 0);
  w.vol.state.free = 100 * GB;

  const use = await w.files.admin.usage();
  check('use is shown per owner, the biggest first', use.length === 2 && use[0]!.owner === A && use[1]!.owner === P && use[1]!.bytes === 3000 && use[0]!.files === 3, use);
  await w.files.admin.limit(A, null);
  check('a limit taken away is the default again', (await a.usage()).limit === 10 * GB);
  const sp = await w.files.admin.space();
  check('the server\'s room is shown: free, total, kept free, used by files', sp.free === 100 * GB && sp.total === 387 * GB && sp.reserve === 20 * GB && sp.used === w.vol.paths().reduce((n, p) => n + w.vol.files.get(p)!.length, 0));
}

/* ================================================================== 7. delete, the trash, restore */

{
  const w = world();
  const a = w.files.of(A);
  const f = await a.put({ name: 'keep.jpg', bytes: jpeg(4000, 5) });
  const g = await a.put({ name: 'bin.jpg', bytes: jpeg(2000, 6) });
  const gone = await a.delete(g.id);
  check('a deleted file goes to the trash for 30 days', gone.state === 'trashed' && gone.trashedAt === '2026-12-24T12:00:00.000Z' && gone.goesAt === '2027-01-23T12:00:00.000Z' && FILES_TRASH_DAYS === 30);
  check('it is out of the list and in the trash, its bytes still there', (await a.list()).map((x) => x.id).join() === f.id && (await a.list({ trash: true })).map((x) => x.id).join() === g.id && w.vol.files.has(`areas/${areaOf(A)}/${g.id}/orig`));
  check('a file in the trash cannot be linked or read', await codeOf(() => a.link(g.id)) === 'not_found' && await codeOf(() => a.bytes(g.id)) === 'not_found');
  check('the trash counts toward what the owner uses', (await a.usage()).trashBytes === 2000 && (await a.usage()).bytes === 4000 && (await a.usage()).total === 6000);
  const back = await a.restore(g.id);
  check('restored, it is a file again, the same bytes', back.state === 'ready' && back.trashedAt === undefined && same(await read((await a.bytes(g.id)).body), jpeg(2000, 6)) && await codeOf(() => a.restore(g.id)) === 'invalid');
  check('a file is not removed for good without going through the trash', await codeOf(() => a.purge(f.id)) === 'invalid' && (await a.get(f.id))?.state === 'ready');

  await a.delete(g.id);
  w.clock.ms += 29 * 86_400_000;
  check('29 days later the sweep leaves it', (await w.files.admin.sweep()).purged === 0 && (await a.list({ trash: true })).length === 1);
  w.clock.ms += 2 * 86_400_000;
  const swept = await w.files.admin.sweep();
  check('past 30 days the sweep removes it: record and bytes', swept.purged === 1 && await a.get(g.id) === null && !w.vol.paths().some((p) => p.includes(g.id)) && (await a.list()).length === 1);

  // a backup's hold
  await a.delete(f.id);
  await w.vol.v.append([FILES_HOLD_NAME], 0, utf8('backup'), 100);
  check('while a backup is being taken nothing is removed: the file stays in the trash, whole', await codeOf(() => a.purge(f.id)) === 'busy' && (await a.get(f.id))?.state === 'trashed' && w.vol.files.has(`areas/${areaOf(A)}/${f.id}/orig`));
  w.clock.ms += 40 * 86_400_000;
  await w.vol.v.remove([FILES_HOLD_NAME]);
  await w.vol.v.append([FILES_HOLD_NAME], 0, utf8('backup'), 100);
  check('the sweep waits for the backup too', (await w.files.admin.sweep()).purged === 0 && (await a.get(f.id))?.state === 'trashed');
  await w.vol.v.remove([FILES_HOLD_NAME]);
  check('the backup done, it goes', await a.emptyTrash() === 1 && await a.get(f.id) === null && w.vol.paths().length === 0);

  // an upload never finished
  const up = await a.begin({ name: 'never.mp4', size: 5000 });
  await a.send(up.id, 0, bytes(1000));
  w.clock.ms += 23 * 3_600_000;
  check('an upload not finished is left alone for a day', (await w.files.admin.sweep()).stale === 0 && (await a.resume(up.id)).received === 1000);
  w.clock.ms += 2 * 3_600_000;
  check('then it is removed, pieces and all', (await w.files.admin.sweep()).stale === 1 && await a.get(up.id) === null && w.vol.paths().length === 0);
}

/* ================================================================== 8. uninstall takes the files with it, after its backup */

{
  const w = world();
  const a = w.files.of(A);
  const p = w.files.of(P);
  const f = await a.put({ name: 'a.jpg', bytes: jpeg(4000, 5), folder: 'Trips', tags: ['x'] });
  const t = await a.put({ name: 'trashed.jpg', bytes: jpeg(1000, 6) });
  await a.delete(t.id);
  const q = await p.put({ name: 'p.jpg', bytes: jpeg(3000, 7) });
  await w.db.uninstall(A);
  check('uninstalling an owner removes its file records and sets its bytes aside', (await w.db.owners()).includes(A) === false && w.vol.paths().filter((x) => x.startsWith(`areas/${areaOf(A)}/`)).length === 0 && w.vol.paths().filter((x) => x.startsWith(`retired/${areaOf(A)}@`)).length === 6, w.vol.paths());
  check('another owner\'s files are untouched', (await p.get(q.id))?.state === 'ready' && same(await read((await p.bytes(q.id)).body), jpeg(3000, 7)));
  check('the owner starts empty if it comes back new', (await a.list()).length === 0 && (await a.usage()).total === 0);
  check('what is set aside is not an orphan and is counted', (await w.files.admin.orphans()).orphans.length === 0 && (await w.files.admin.space()).retired > 5000);
  await w.db.restore(A);
  const back = await a.get(f.id);
  check('a restore brings the records and the bytes back together', back?.name === 'a.jpg' && back.folder === 'Trips' && back.tags.join() === 'x' && back.checksum === f.checksum && same(await read((await a.bytes(f.id)).body), jpeg(4000, 5)) && (await a.list({ trash: true }))[0]?.id === t.id && w.vol.paths().filter((x) => x.startsWith('retired/')).length === 0);
  check('nothing is missing and nothing is left over after it', JSON.stringify(await w.files.admin.orphans()) === '{"orphans":[],"missing":[]}');

  await w.db.uninstall(A);
  w.clock.ms += (FILES_RETIRED_DAYS - 1) * 86_400_000;
  check('what was set aside is kept 14 days', (await w.files.admin.sweep()).expired === 0 && w.vol.paths().some((x) => x.startsWith('retired/')));
  w.clock.ms += 2 * 86_400_000;
  check('then it goes for good', (await w.files.admin.sweep()).expired === 1 && !w.vol.paths().some((x) => x.startsWith('retired/')) && (await p.get(q.id))?.state === 'ready');

  // the service was away during an uninstall
  const b = w.files.of(B);
  await b.put({ name: 'b.jpg', bytes: jpeg(2000, 8) });
  w.down.is = true;
  check('an uninstall still goes through with the file service away', await codeOf(() => w.db.uninstall(B)) === 'ok' && !(await w.db.owners()).includes(B) && w.vol.paths().some((x) => x.startsWith(`areas/${areaOf(B)}/`)));
  check('with the service away the store says so', await codeOf(() => p.bytes(q.id)) === 'not_available' && await codeOf(() => p.begin({ name: 'x.jpg', size: 10 })) === 'not_available');
  w.down.is = false;
  const o = await w.files.admin.orphans();
  check('until the sweep, its bytes are listed as an owner that is gone', o.orphans.length === 1 && o.orphans[0]!.why === 'the owner is gone' && o.orphans[0]!.owner === B);
  check('the sweep sets them aside like the uninstall would have', (await w.files.admin.sweep()).retired === 1 && !w.vol.paths().some((x) => x.startsWith(`areas/${areaOf(B)}/`)) && w.vol.paths().some((x) => x.startsWith(`retired/${areaOf(B)}@`)));
  w.files.dispose();
  await w.files.of(P).put({ name: 'again.jpg', bytes: jpeg(100) });
  await w.db.uninstall(P);
  check('a store that was disposed of no longer takes part in uninstalls', w.vol.paths().some((x) => x.startsWith(`areas/${areaOf(P)}/`)));
}

/* ================================================================== 9. files nobody refers to are listed, not deleted */

{
  const w = world();
  const a = w.files.of(A);
  const f = await a.put({ name: 'a.jpg', bytes: jpeg(4000, 5) });
  const stray = 'zzzzzzzzzzzzzzzzzzzzzzzzzz';
  await w.vol.v.append(['areas', areaOf(A), stray, 'orig'], 0, bytes(777), 1e9);
  const o = await w.files.admin.orphans();
  check('bytes with no record are listed with their size', o.orphans.length === 1 && o.orphans[0]!.id === stray && o.orphans[0]!.bytes === 777 && o.orphans[0]!.why === 'no record' && o.missing.length === 0, o);
  w.clock.ms += 400 * 86_400_000;
  await w.files.admin.sweep();
  check('no sweep ever removes them', w.vol.files.has(`areas/${areaOf(A)}/${stray}/orig`));
  check('a file with a record is not an orphan and cannot be removed as one', await codeOf(() => w.files.admin.removeOrphan(A, f.id)) === 'refused' && w.vol.files.has(`areas/${areaOf(A)}/${f.id}/orig`));
  await w.files.admin.removeOrphan(A, stray);
  check('an orphan goes only when it is named', !w.vol.files.has(`areas/${areaOf(A)}/${stray}/orig`) && (await w.files.admin.orphans()).orphans.length === 0);
  await w.vol.v.remove(['areas', areaOf(A), f.id]);
  const m = await w.files.admin.orphans();
  check('a record whose bytes are not there is listed as missing', m.missing.length === 1 && m.missing[0]!.id === f.id && m.missing[0]!.name === 'a.jpg');
}

/* ================================================================== 10. no previewer, no database, no secret */

{
  const w = world({ previewer: null });
  const f = await w.files.of(A).put({ name: 'a.jpg', bytes: jpeg() });
  check('with nothing to make small versions a photo is kept all the same', f.state === 'ready' && f.versions.length === 0 && await w.files.of(A).preview(f.id) === null);
  const w2 = world({ previewer: async () => { throw new Error('ffmpeg died'); } });
  check('and when making them fails', (await w2.files.of(A).put({ name: 'a.jpg', bytes: jpeg() })).state === 'ready');
  check('the store needs its database, its service and a real secret', await codeOf(() => createAmberxFiles({ db: null as any, service: w.transport, secret: SECRET })) === 'not_available' && await codeOf(() => createAmberxFiles({ db: w.db, service: null as any, secret: SECRET })) === 'not_available' && await codeOf(() => createAmberxFiles({ db: w.db, service: w.transport, secret: 'short' })) === 'not_available');
  check('a short secret signs and reads nothing', await codeOf(() => signAccess('short', { o: A, u: 'console', f: f.id, a: 'get', x: 9e9 })) === 'not_available' && await readAccess('short', 'v1.x.y', 0) === null);
  check('errors are the store\'s own, with a code', (await (async () => { try { await w.files.of(A).link('abcdefghijklmnopqrstuvwxyz'); } catch (e) { return e; } return null; })()) instanceof AmberxFilesError && w.files.frame === FILES_FRAME);
}

/* ================================================================== whose a file is (amberx-db@1: a user id on every record) */
{
  let who: string | null = 'console';
  const w = world({ user: () => who });
  const as = async <T>(user: string | null, fn: () => Promise<T>): Promise<T> => { const was = who; who = user; try { return await fn(); } finally { who = was; } };
  const U1 = 'c0ffee00-0000-4000-8000-000000000001';
  const U2 = 'c0ffee00-0000-4000-8000-000000000002';
  const f1 = await as(U1, () => w.files.of(A).put({ name: 'one.jpg', bytes: jpeg(3000, 1) }));
  const f2 = await as(U2, () => w.files.of(A).put({ name: 'two.jpg', bytes: jpeg(3000, 2) }));
  const fc = await w.files.of(A).put({ name: 'console.jpg', bytes: jpeg(3000, 3) });
  const names = async (user: string, opts?: { trash?: boolean }) => (await as(user, () => w.files.of(A).list(opts))).map((f) => f.name);
  check('each user lists only their own files of the same app', same2(await names(U1), ['one.jpg']) && same2(await names(U2), ['two.jpg']) && same2(await names('console'), ['console.jpg']));
  check('another user\'s file is not there to get, link, read or delete', await as(U2, () => w.files.of(A).get(f1.id)) === null && await codeOf(() => as(U2, () => w.files.of(A).link(f1.id))) === 'not_found' && await codeOf(() => as(U2, () => w.files.of(A).bytes(f1.id))) === 'not_found' && await codeOf(() => as(U2, () => w.files.of(A).delete(f1.id))) === 'not_found' && (await as(U1, () => w.files.of(A).get(f1.id)))?.state === 'ready');
  check('nobody asking gets no file', await codeOf(() => as(null, () => w.files.of(A).list())) !== 'ok');
  check('to the housekeeping no user\'s bytes are an orphan: every user\'s records count', JSON.stringify(await w.files.admin.orphans()) === '{"orphans":[],"missing":[]}');
  check('a file with a record under its user cannot be removed as an orphan, and naming it under another user removes nothing', await codeOf(() => w.files.admin.removeOrphan(A, f1.id, U1)) === 'refused' && await codeOf(() => w.files.admin.removeOrphan(A, f1.id)) === 'ok' && await codeOf(() => w.files.admin.removeOrphan(A, f1.id, U2)) === 'ok' && same(await read((await as(U1, () => w.files.of(A).bytes(f1.id))).body), jpeg(3000, 1)));
  await as(U1, () => w.files.of(A).delete(f1.id));
  w.clock.ms += 31 * 86_400_000;
  const swept = await w.files.admin.sweep();
  check('the sweep empties every user\'s trash, each under its own user: that record and its bytes go, nobody else\'s file is touched', swept.purged === 1 && await as(U1, () => w.files.of(A).get(f1.id)) === null && !w.vol.paths().some((p) => p.includes(f1.id)) && (await as(U2, () => w.files.of(A).get(f2.id)))?.state === 'ready' && w.vol.paths().some((p) => p.includes(f2.id)) && w.vol.paths().some((p) => p.includes(fc.id)));
  await as(U2, () => w.db.uninstall(A));
  check('uninstalling for one user puts that user\'s files in their own trash; nobody\'s bytes are set aside and the others keep their files', same2(await names(U2), []) && same2(await names(U2, { trash: true }), ['two.jpg']) && same2(await names('console'), ['console.jpg']) && w.vol.paths().some((p) => p.includes(f2.id)) && w.vol.paths().some((p) => p.includes(fc.id)) && !w.vol.paths().some((p) => p.startsWith('retired/')));
  await as(U2, () => w.db.restore(A));
  check('a restore brings that user\'s files back out of the trash', same2(await names(U2), ['two.jpg']) && same2(await names(U2, { trash: true }), []) && same(await read((await as(U2, () => w.files.of(A).bytes(f2.id))).body), jpeg(3000, 2)));
  check('the store\'s own settings are the console\'s, whoever asks', (await as(U1, () => w.files.admin.settings())).limitBytes === (await w.files.admin.settings()).limitBytes && (await w.db.for(U1).keys('shared/files')).length === 0);
}

/* ================================================================== every user's bytes walled off: accesses, links, places, room */
{
  let who: string | null = 'console';
  const w = world({ user: () => who });
  const as = async <T>(user: string | null, fn: () => Promise<T>): Promise<T> => { const was = who; who = user; try { return await fn(); } finally { who = was; } };
  const U1 = 'c0ffee00-0000-4000-8000-000000000001';
  const U2 = 'c0ffee00-0000-4000-8000-000000000002';
  const now = Math.floor(w.clock.ms / 1000);
  const ask = (req: FilesServiceRequest) => w.service.handle(req);
  const f1 = await as(U1, () => w.files.of(A).put({ name: 'one.jpg', bytes: jpeg(3000, 1) }));
  const f2 = await as(U2, () => w.files.of(A).put({ name: 'two.jpg', bytes: jpeg(4000, 2) }));
  const fc = await w.files.of(A).put({ name: 'console.jpg', bytes: jpeg(5000, 3) });
  const g2 = await as(U2, () => w.files.of(B).put({ name: 'pic.jpg', bytes: jpeg(7000, 4) }));
  const place = (user: string, id: string) => `areas/${areaOf(A)}/${user === 'console' ? '' : `u-${user}/`}${id}/`;
  check('each user\'s bytes are in a place of their own under the app; the console\'s are where they always were',
    w.vol.paths().some((p) => p === `${place(U1, f1.id)}orig`) && w.vol.paths().some((p) => p === `${place(U2, f2.id)}orig`) && w.vol.paths().some((p) => p === `${place('console', fc.id)}orig`)
    && !w.vol.paths().some((p) => p.startsWith(place('console', f1.id)) || p.startsWith(place(U2, f1.id))), w.vol.paths());
  check('no user id is ever in what is asked of the service: the place comes from the access', w.sent.every((r) => !r.path.includes(U1) && !r.path.includes(U2) && !JSON.stringify(r.query ?? {}).includes('c0ffee')));

  // a link is one user's
  const link1 = await as(U1, () => w.files.of(A).link(f1.id, { seconds: 600 }));
  const acc1 = await w.files.access(link1.token);
  check('a link names the user it was made for, signed', acc1?.u === U1 && acc1.o === A && acc1.f === f1.id && acc1.a === 'get');
  check('and opens that user\'s file', same(await read((await ask({ method: 'GET', path: servicePath('files', A, f1.id), token: link1.token })).body), jpeg(3000, 1)));
  check('it opens nothing else: not another file of the same user\'s app, not another user\'s, not the console\'s', (await ask({ method: 'GET', path: servicePath('files', A, f2.id), token: link1.token })).status === 403 && (await ask({ method: 'GET', path: servicePath('files', A, fc.id), token: link1.token })).status === 403 && (await ask({ method: 'GET', path: servicePath('files', B, g2.id), token: link1.token })).status === 403);
  const [v, body, sig] = link1.token.split('.') as [string, string, string];
  const reuse = (change: Record<string, unknown>) => `${v}.${btoa(JSON.stringify({ ...acc1, ...change })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.${sig}`;
  check('a link changed to name another user, another file or no user is not a link', (await ask({ method: 'GET', path: servicePath('files', A, f1.id), token: reuse({ u: U2 }) })).status === 401 && (await ask({ method: 'GET', path: servicePath('files', A, f2.id), token: reuse({ f: f2.id }) })).status === 401 && (await ask({ method: 'GET', path: servicePath('files', A, f1.id), token: reuse({ u: undefined }) })).status === 401 && body.length > 0);
  check('an access that names nobody, or somebody that is not a user id, is not an access', await readAccess(SECRET, await signAccess(SECRET, { o: A, f: f1.id, a: 'get', x: now + 600 }), now) === null && await readAccess(SECRET, await signAccess(SECRET, { o: A, u: '../console', f: f1.id, a: 'get', x: now + 600 }), now) === null && await readAccess(SECRET, await signAccess(SECRET, { o: '*', u: U1, f: '*', a: 'adm', x: now + 600 }), now) === null);
  // even with a real access of their own, another user's id finds nothing: there are no such bytes in their place
  const u2OnF1 = await signAccess(SECRET, { o: A, u: U2, f: f1.id, a: 'get', x: now + 600 });
  const conOnF1 = await signAccess(SECRET, { o: A, u: 'console', f: f1.id, a: 'get', x: now + 600 });
  check('another user\'s file id that is known gets nothing, whoever asks with it', (await ask({ method: 'GET', path: servicePath('files', A, f1.id), token: u2OnF1 })).status === 404 && (await ask({ method: 'GET', path: servicePath('files', A, f1.id), token: conOnF1 })).status === 404);
  check('a path that tries to name a user\'s place is not a file', (await ask({ method: 'GET', path: `/v1/files/${encodeURIComponent(A)}/${encodeURIComponent(`u-${U1}`)}/${f1.id}`, token: u2OnF1 })).status >= 400 && (await ask({ method: 'GET', path: servicePath('files', A, `u-${U1}`), token: u2OnF1 })).status === 400 && (await ask({ method: 'GET', path: servicePath('files', `${A}/u-${U1}`, f1.id), token: u2OnF1 })).status === 403);
  const guess = 'abcdefghijklmnopqrstuvwxyz';
  check('a guessed id gets nothing through the store', await as(U2, () => w.files.of(A).get(guess)) === null && await codeOf(() => as(U2, () => w.files.of(A).link(guess))) === 'not_found' && await codeOf(() => as(U2, () => w.files.of(A).preview(guess))) === 'not_found' && await codeOf(() => as(U2, () => w.files.of(A).bytes(guess))) === 'not_found' && await codeOf(() => as(U2, () => w.files.of(A).purge(guess))) === 'not_found');

  // every way in, as another user
  const other = (fn: (o: ReturnType<typeof w.files.of>) => unknown) => codeOf(() => as(U2, async () => fn(w.files.of(A))));
  check('another user cannot get, list, link, preview, read, rename, delete, restore, purge or share it',
    await as(U2, () => w.files.of(A).get(f1.id)) === null && !(await as(U2, () => w.files.of(A).list())).some((f) => f.id === f1.id)
    && await other((o) => o.link(f1.id)) === 'not_found' && await other((o) => o.preview(f1.id)) === 'not_found' && await other((o) => o.preview(f1.id, 'large')) === 'not_found' && await other((o) => o.bytes(f1.id)) === 'not_found' && await other((o) => o.bytes(f1.id, { version: 'small' })) === 'not_found'
    && await other((o) => o.update(f1.id, { name: 'mine.jpg' })) === 'not_found' && await other((o) => o.delete(f1.id)) === 'not_found' && await other((o) => o.restore(f1.id)) === 'not_found' && await other((o) => o.purge(f1.id)) === 'not_found' && await other((o) => o.grant(f1.id, B)) === 'not_found');
  check('nor does the console get a user\'s file by its id', await w.files.of(A).get(f1.id) === null && await codeOf(() => w.files.of(A).link(f1.id)) === 'not_found');
  const pre1 = await as(U1, () => w.files.of(A).preview(f1.id));
  check('a small version is the user\'s too: its link names them and opens only theirs', pre1 !== null && (await w.files.access(pre1!.token))?.u === U1 && (await ask({ method: 'GET', path: servicePath('files', A, f1.id), query: { v: 'small' }, token: pre1!.token })).status === 200 && (await ask({ method: 'GET', path: servicePath('files', A, f1.id), query: { v: 'small' }, token: u2OnF1 })).status === 404);
  check('a file shared with another app is still read only by the user who shared it', await (async () => {
    await as(U1, () => w.files.of(A).grant(f1.id, B));
    const mine = await as(U1, () => w.files.of(B).shared(A).link(f1.id));
    return (await w.files.access(mine.token))?.u === U1 && await codeOf(() => as(U2, () => w.files.of(B).shared(A).get(f1.id))) === 'refused' && await codeOf(() => w.files.of(B).shared(A).get(f1.id)) === 'refused';
  })());

  // an upload under way is its user's
  const up = await as(U1, () => w.files.of(A).begin({ name: 'big.jpg', size: 9000 }));
  await as(U1, () => w.files.of(A).send(up.id, 0, jpeg(9000, 5).subarray(0, 4000)));
  check('another user cannot carry on, add to or finish an upload', await other((o) => o.resume(up.id)) === 'not_found' && await other((o) => o.send(up.id, 4000, jpeg(9000, 5).subarray(4000))) === 'not_found' && await other((o) => o.finish(up.id)) === 'not_found');
  const u2Put = await signAccess(SECRET, { o: A, u: U2, f: up.id, a: 'put', x: now + 600, n: 9000 });
  const wrote = await ask({ method: 'PUT', path: servicePath('files', A, up.id), query: { offset: '0' }, token: u2Put, body: jpeg(9000, 6) });
  check('the same id under two users is two files: what one sends never lands in the other\'s', wrote.status === 200 && (await as(U1, () => w.files.of(A).resume(up.id))).received === 4000 && w.vol.paths().includes(`${place(U2, up.id)}part`) && w.vol.paths().includes(`${place(U1, up.id)}part`));
  await as(U1, () => w.files.of(A).send(up.id, 4000, jpeg(9000, 5).subarray(4000)));
  const big = await as(U1, () => w.files.of(A).finish(up.id));
  check('and the upload ends up exactly what its user sent', big.state === 'ready' && same(await read((await as(U1, () => w.files.of(A).bytes(up.id))).body), jpeg(9000, 5)));

  // bytes with no record are listed under the user whose place they are in
  const lost = await w.files.admin.orphans();
  check('bytes in a user\'s place with no record of that user are listed with the user, even when another user has that id', lost.orphans.length === 1 && lost.orphans[0]!.user === U2 && lost.orphans[0]!.id === up.id && lost.orphans[0]!.owner === A && lost.missing.length === 0, lost);
  await w.files.admin.removeOrphan(A, up.id, U2);
  check('removing them takes those bytes and not the other user\'s file of the same id', !w.vol.paths().some((p) => p.startsWith(place(U2, up.id))) && w.vol.paths().includes(`${place(U1, up.id)}orig`) && (await w.files.admin.orphans()).orphans.length === 0);
  check('an orphan is named with a real user id', await codeOf(() => w.files.admin.removeOrphan(A, guess, '../x')) === 'invalid');

  // the room each user takes
  await as(U2, () => w.files.of(A).delete(f2.id));
  const half = await as(U2, () => w.files.of(B).begin({ name: 'later.jpg', size: 1234 }));
  const m1 = await as(U1, () => w.files.mine());
  const m2 = await as(U2, () => w.files.mine());
  const mc = await w.files.mine();
  check('each user\'s room is their own files, over every app', m1.user === U1 && m1.files === 2 && m1.bytes === 12000 && m1.total === 12000 && same2(m1.owners, [{ owner: A, total: 12000 }]), m1);
  check('the trash and uploads under way count, each said apart', m2.user === U2 && m2.files === 1 && m2.bytes === 7000 && m2.trashFiles === 1 && m2.trashBytes === 4000 && m2.uploadingBytes === 1234 && m2.total === 12234 && same2(m2.owners, [{ owner: B, total: 8234 }, { owner: A, total: 4000 }]), m2);
  check('the console\'s room is the console\'s files', mc.user === 'console' && mc.total === 5000 && mc.files === 1, mc);
  const every = await w.files.admin.users();
  check('every user\'s room is listed, the biggest first, and adds up to what the records hold', every.map((u) => `${u.user}:${u.total}`).join() === `${U2}:12234,${U1}:12000,console:5000`, every);
  const perApp = await w.files.admin.usage();
  check('an app\'s room is all its users\' together, and says how many', same2(perApp.map((u) => ({ owner: u.owner, total: u.total, users: u.users })), [{ owner: A, total: 21000, users: 3 }, { owner: B, total: 8234, users: 1 }]), perApp);
  check('what an app answers a user is that user\'s room only', (await as(U1, () => w.files.of(A).usage())).total === 12000 && (await as(U2, () => w.files.of(A).usage())).total === 4000 && (await w.files.of(A).usage()).total === 5000);
  check('a user with no files takes no room', same2(await as('c0ffee00-0000-4000-8000-000000000003', () => w.files.mine()), { user: 'c0ffee00-0000-4000-8000-000000000003', files: 0, bytes: 0, trashFiles: 0, trashBytes: 0, uploadingBytes: 0, total: 0, owners: [] }));
  check('nobody asking has no room and no link', await codeOf(() => as(null, () => w.files.mine())) === 'refused' && await codeOf(() => as(null, () => w.files.of(A).link(fc.id))) !== 'ok');
  // a user's own limit, over every app and plugin (amberx-people@1 sets it; the console's own files have none)
  const taken1 = (await as(U1, () => w.files.mine())).total;
  const defaults = await w.files.admin.settings();
  await w.files.admin.userLimit(U1, taken1 + 500);
  const overMine = await as(U1, async () => { try { await w.files.of(A).begin({ name: 'big.jpg', size: 600 }); return ''; } catch (e) { return String((e as Error).message); } });
  check('a user is held to the room Brett gave them, over every app and plugin, and told so in plain words', /does not fit: your files use .* your account has/.test(overMine) && await codeOf(() => as(U1, () => w.files.of(B).begin({ name: 'big.jpg', size: 600 }))) === 'over_limit');
  check('every account starts with the usual room, and a limit is one user\'s only', defaults.userLimitBytes === 2 * 1024 ** 3 && Object.keys(defaults.userLimits).length === 0 && (await w.files.admin.settings()).userLimits[U1] === taken1 + 500 && (await w.files.admin.settings()).userLimits[U2] === undefined);
  check('the console itself has no such limit, and a limit that is not a size is refused', await codeOf(() => w.files.admin.userLimit('console', 5)) === 'invalid' && await codeOf(() => w.files.admin.userLimit(U1, -1)) === 'invalid');
  await w.files.admin.userLimit(U1, null);
  check('taking the limit away gives the usual room back', (await w.files.admin.settings()).userLimits[U1] === undefined);
  await as(U2, () => w.files.of(B).purge(half.id));

  // time takes each user's own
  w.clock.ms += 31 * 86_400_000;
  const swept = await w.files.admin.sweep();
  check('the sweep removes a user\'s trash from that user\'s place and leaves every other file', swept.purged === 1 && !w.vol.paths().some((p) => p.startsWith(place(U2, f2.id))) && w.vol.paths().includes(`${place(U1, f1.id)}orig`) && w.vol.paths().includes(`${place('console', fc.id)}orig`) && (await w.files.admin.users()).map((u) => `${u.user}:${u.total}`).join() === `${U1}:12000,${U2}:7000,console:5000`);
}

console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed (amberx-files@1)`);
if (failed) throw new Error(`${failed} check(s) failed`);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
