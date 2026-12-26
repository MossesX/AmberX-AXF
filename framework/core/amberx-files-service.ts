/**
 * The file service of amberx-files@1: the small service on the internal network that holds the bytes of every app's
 * and plugin's photos, videos and files, on a storage volume of its own.
 *
 * It keeps no record and knows no name: the records are rows in Postgres (`amberx-files.ts`). Here a file is its
 * owner's area and its id, and nothing else:
 *
 *   areas/<owner>/<id>/part     an upload that is not whole yet (pieces are added at the end; it carries on where it was)
 *   areas/<owner>/<id>/orig     the file as it was sent, never changed afterwards
 *   areas/<owner>/<id>/small    made once from a photo, or a still of a video (`FILES_VERSION_SIDE`), and kept
 *   areas/<owner>/<id>/large
 *   areas/<owner>/u-<user>/<id>/…   the same for a user's file: every user's bytes are in a place of their own under
 *                               the owner. The console's own (and everything from before files had a user) stay
 *                               straight under the owner, so no bytes had to move. An id never holds a "-", so a
 *                               user's place can never be taken for a file.
 *   retired/<owner>@<when>/…    the area of an owner that was uninstalled, set aside for 14 days (it comes back with a restore)
 *   hold                        put there by the backup while it copies: nothing is removed or moved until it is gone
 *
 * The wall: every request carries an access signed for one owner, one user, one file and one use (`readAccess`). The
 * place on the volume is worked out from that access: the path of a request names no user at all, so there is no way
 * to ask for another user's bytes, and an id that was guessed finds nothing in the asker's own place. A request that
 * names another owner or another file than its access is refused here (403), whatever the console's page or host let
 * through. Nothing from outside is ever a path: an owner
 * is checked against the pattern of an owner, an id against the pattern of an id, and a file's name never reaches
 * this service at all except as words in a download's header.
 *
 * What goes out: the type is read from the content every time (`sniffType`). Pictures, video and sound go out as what
 * they are, anything else as a download, always with `nosniff` and a sandbox, so nothing uploaded can run or be shown
 * as a page. A part of a file can be asked for (`Range`), so a video plays without being fetched whole.
 *
 * Room: a piece that would leave the volume less than its floor is refused (507) with the reason.
 *
 * Pure: the volume (`FileVolume`) and the maker of small versions (`FilePreviewer`) are handed in; the Node side of
 * both is `services/amberx-files/`. No DOM, no React, no Node here. Kotlin twin deferred.
 */
import {
  FILES_ADMIN, FILES_FRAME, FILES_VERSIONS, FILES_VERSION_SIDE, isFileId, isFileOwner, isFileUser, readAccess, servedType, sniffType, typeProblem,
  type FileAccess, type FileVersion, type FilesServiceRequest, type FilesServiceResponse,
} from './amberx-files';

export const FILES_SERVICE_PORT = 7311;
/** The volume is never filled past this by an upload, whatever the console asks (its own, higher, reserve is Brett's setting). */
export const FILES_FLOOR_BYTES = 5 * 1024 * 1024 * 1024;
/** How long a backup's hold counts when nobody took it away (a backup that died must not stop removals for ever). */
export const FILES_HOLD_MS = 2 * 60 * 60 * 1000;
export const FILES_HOLD_NAME = 'hold';

/** The storage volume, as the service uses it. A path is a list of names the service made itself. */
export interface FileVolume {
  /** the length of a file, or null when it is not there */
  size(path: string[]): Promise<number | null>;
  /** add bytes at the end of a file that is exactly `offset` long (made when `offset` is 0); never past `max`; answers the new length */
  append(path: string[], offset: number, data: Uint8Array | AsyncIterable<Uint8Array>, max: number): Promise<number>;
  /** bytes `start` (included) to `end` (not included) */
  read(path: string[], start: number, end: number): AsyncIterable<Uint8Array>;
  /** SHA-256 of a file, in hex */
  sha256(path: string[]): Promise<string>;
  /** rename (the folders above `to` are made); never copies */
  move(from: string[], to: string[]): Promise<void>;
  /** a file or a folder with everything in it; one that is not there is fine */
  remove(path: string[]): Promise<void>;
  /** what is in a folder ([] when it is not there); a folder's `bytes` are everything under it */
  list(path: string[]): Promise<Array<{ name: string; dir: boolean; bytes: number; at: number }>>;
  space(): Promise<{ free: number; total: number }>;
}

/** Makes the small versions of a photo, or stills of a video. `made[i]` says whether `out[i]` was written. */
export type FilePreviewer = (o: { src: string[]; kind: 'image' | 'video'; out: Array<{ path: string[]; side: number }> }) => Promise<{ made: boolean[]; width?: number; height?: number; duration?: number }>;

export interface FilesServiceOptions {
  volume: FileVolume;
  /** shared with the console's host; from the installer's env file */
  secret: string;
  previewer?: FilePreviewer;
  /** milliseconds since 1970 */
  now?: () => number;
  floorBytes?: number;
}

export interface FilesService { handle(req: FilesServiceRequest): Promise<FilesServiceResponse> }

const JSON_HEADERS = Object.freeze({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
const json = (status: number, data: Record<string, unknown>): FilesServiceResponse => ({ status, headers: { ...JSON_HEADERS }, json: { $axf: FILES_FRAME, ...data } });
const refuse = (status: number, code: string, message: string, more: Record<string, unknown> = {}) => json(status, { ok: false, code, message, ...more });

/** An owner's folder on the volume: the owner itself with "/" written as "$" (an owner holds only a-z, 0-9, "-" and "/"). */
export const areaOf = (owner: string): string => owner.replace(/\//g, '$');
const ownerOfArea = (area: string): string => area.replace(/\$/g, '/');
/** The user whose files are straight under the owner's area: the console's own id (amberx-db@1 `DB_CONSOLE_USER`). */
export const FILES_AREA_USER = 'console';
const USER_DIR = 'u-';
/** A user's place under an owner's area: none for the console, `u-<user id>` for anybody else. */
export const userDirOf = (user: string): string[] => (user === FILES_AREA_USER ? [] : [`${USER_DIR}${user}`]);
const RETIRED_RE = /^([a-z0-9$-]+)@([0-9]{10,16})$/;

async function collect(data: Uint8Array | AsyncIterable<Uint8Array>, max: number): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data.subarray(0, max);
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const c of data) { parts.push(c); n += c.length; if (n >= max) break; }
  const out = new Uint8Array(Math.min(n, max));
  let at = 0;
  for (const p of parts) { const take = p.subarray(0, out.length - at); out.set(take, at); at += take.length; if (at >= out.length) break; }
  return out;
}

/** `bytes=a-b`, `bytes=a-` or `bytes=-n` against a file of `size`: the part asked, null when there is no range, 'bad' when it cannot be met. Pure. */
export function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | 'bad' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'bad';
  if (m[1] === '') { const n = Number(m[2]); return n > 0 ? { start: Math.max(0, size - n), end: size } : 'bad'; }
  const start = Number(m[1]);
  const end = m[2] === '' ? size : Math.min(size, Number(m[2]) + 1);
  return start < size && start < end ? { start, end } : 'bad';
}

export function createFilesService(o: FilesServiceOptions): FilesService {
  const { volume, secret } = o;
  const nowMs = o.now ?? (() => Date.now());
  const floor = o.floorBytes ?? FILES_FLOOR_BYTES;
  const dir = (owner: string, user: string, id: string) => ['areas', areaOf(owner), ...userDirOf(user), id];

  const held = async (): Promise<boolean> => (await volume.list([])).some((e) => e.name === FILES_HOLD_NAME && nowMs() - e.at < FILES_HOLD_MS);
  const busy = () => refuse(423, 'busy', 'A backup is being taken: nothing is removed or moved until it is done. Ask again in a little while.');

  const head = async (path: string[], size: number) => collect(volume.read(path, 0, Math.min(size, 4096)), 4096);

  /* ---------------- one file ---------------- */

  async function put(a: FileAccess, owner: string, id: string, req: FilesServiceRequest): Promise<FilesServiceResponse> {
    const total = Number(a.n);
    if (!Number.isInteger(total) || total < 1) return refuse(403, 'refused', 'This access names no size to upload.');
    const part = [...dir(owner, a.u!, id), 'part'];
    if ((await volume.size([...dir(owner, a.u!, id), 'orig'])) !== null) return refuse(409, 'invalid', 'That file is already whole.', { received: total });
    const have = (await volume.size(part)) ?? 0;
    const offset = Number(req.query?.offset ?? '');
    // a piece goes exactly where the last one ended; anything else is told how much is there, so the sender carries on from it
    if (!Number.isInteger(offset) || offset !== have) return refuse(409, 'invalid', `This upload has ${have} bytes; the next piece starts there.`, { received: have });
    if (!req.body) return refuse(400, 'invalid', 'A piece has bytes.');
    const sp = await volume.space();
    if (sp.free - (total - have) < floor) return refuse(507, 'no_room', `The file store has ${Math.floor(sp.free / 1048576)} MB free and keeps ${Math.floor(floor / 1048576)} MB free: there is no room for the ${Math.ceil((total - have) / 1048576)} MB this upload still needs.`, { received: have });
    let received: number;
    try { received = await volume.append(part, offset, req.body, total); } catch (e) {
      // cut off half way: what arrived stays, and the sender is told how much
      return refuse(400, 'failed', `The piece did not arrive whole: ${e instanceof Error ? e.message : String(e)}`, { received: (await volume.size(part)) ?? 0 });
    }
    return json(200, { ok: true, received, size: total });
  }

  async function finish(a: FileAccess, owner: string, id: string, req: FilesServiceRequest): Promise<FilesServiceResponse> {
    const at = dir(owner, a.u!, id);
    const part = [...at, 'part'];
    const orig = [...at, 'orig'];
    const body = (req.json && typeof req.json === 'object' ? req.json : {}) as { size?: unknown; name?: unknown; type?: unknown; sha256?: unknown };
    const total = Number(a.n);
    let src = orig;
    let size = await volume.size(orig);
    if (size === null) {
      // not finished before: the upload must be whole
      src = part;
      size = await volume.size(part);
      if (size === null) return refuse(404, 'not_found', 'Nothing was uploaded for that file.');
      if (size !== total || (body.size !== undefined && Number(body.size) !== size)) return refuse(409, 'invalid', `This upload has ${size} of ${total} bytes.`, { received: size });
    }
    const sha256 = await volume.sha256(src);
    if (typeof body.sha256 === 'string' && body.sha256 && body.sha256.toLowerCase() !== sha256) {
      await volume.remove(at);
      return refuse(422, 'corrupt', 'What arrived is not what was sent (the checksum differs). It was dropped; send it again.');
    }
    const is = sniffType(await head(src, size));
    const problem = typeProblem(typeof body.name === 'string' ? body.name : '', typeof body.type === 'string' ? body.type : undefined, is);
    if (problem) {
      await volume.remove(at);
      return refuse(422, 'wrong_type', `${problem}. It was not kept.`);
    }
    if (src === part) await volume.move(part, orig);
    // the small versions: made once, kept; one that cannot be made is simply not there (the original is what matters)
    const versions: FileVersion[] = [];
    let dims: { width?: number; height?: number; duration?: number } = {};
    if (o.previewer && !is.active && (is.kind === 'image' || is.kind === 'video')) {
      const present = new Set((await volume.list(at)).map((e) => e.name));
      const want = FILES_VERSIONS.filter((v) => !present.has(v));
      for (const v of FILES_VERSIONS) if (present.has(v)) versions.push(v);
      if (want.length) {
        try {
          const made = await o.previewer({ src: orig, kind: is.kind, out: want.map((v) => ({ path: [...at, v], side: FILES_VERSION_SIDE[v] })) });
          want.forEach((v, i) => { if (made.made[i]) versions.push(v); });
          dims = { ...(made.width ? { width: made.width } : {}), ...(made.height ? { height: made.height } : {}), ...(made.duration ? { duration: made.duration } : {}) };
        } catch { /* no small version: the file is kept all the same */ }
      }
    }
    return json(200, { ok: true, size, sha256, type: is.type, kind: is.kind, versions: FILES_VERSIONS.filter((v) => versions.includes(v)), ...dims });
  }

  async function get(a: FileAccess, owner: string, id: string, req: FilesServiceRequest): Promise<FilesServiceResponse> {
    const v = req.query?.v;
    if (v !== undefined && !(FILES_VERSIONS as readonly string[]).includes(v)) return refuse(400, 'invalid', 'A version is small or large.');
    const path = [...dir(owner, a.u!, id), v ?? 'orig'];
    const size = await volume.size(path);
    if (size === null) return refuse(404, 'not_found', 'That file is not here.');
    // what it is sent as comes from its content, every time; a small version is always a JPEG this service made
    const served = v ? { type: 'image/jpeg', inline: true } : servedType(sniffType(await head(path, size)));
    const range = rangeOf(req.range, size);
    const common: Record<string, string> = {
      'content-type': served.type,
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'private, max-age=60',
      'content-disposition': served.inline && !a.d ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(typeof a.d === 'string' && a.d ? a.d : 'file')}`,
    };
    if (range === 'bad') return { status: 416, headers: { ...common, 'content-range': `bytes */${size}`, 'content-length': '0' } };
    const start = range ? range.start : 0;
    const end = range ? range.end : size;
    return {
      status: range ? 206 : 200,
      headers: { ...common, 'content-length': String(end - start), ...(range ? { 'content-range': `bytes ${start}-${end - 1}/${size}` } : {}) },
      body: volume.read(path, start, end),
    };
  }

  /* ---------------- the store's own access ---------------- */

  async function adminCall(method: string, parts: string[], req: FilesServiceRequest): Promise<FilesServiceResponse> {
    const [what, owner] = parts;
    if (what === 'space' && method === 'GET' && parts.length === 1) {
      const sp = await volume.space();
      const areas = (await volume.list(['areas'])).filter((e) => e.dir).map((e) => ({ owner: ownerOfArea(e.name), bytes: e.bytes }));
      const retired = (await volume.list(['retired'])).flatMap((e) => { const m = RETIRED_RE.exec(e.name); return m && e.dir ? [{ owner: ownerOfArea(m[1]!), at: Number(m[2]), bytes: e.bytes }] : []; });
      return json(200, { ok: true, free: sp.free, total: sp.total, floor, hold: await held(), areas, retired });
    }
    if (what === 'expire' && method === 'POST' && parts.length === 1) {
      const before = Number((req.json as { before?: unknown } | undefined)?.before);
      if (!Number.isFinite(before)) return refuse(400, 'invalid', 'Say before when: { "before": <milliseconds> }.');
      if (await held()) return busy();
      let removed = 0;
      for (const e of await volume.list(['retired'])) {
        const m = RETIRED_RE.exec(e.name);
        if (m && Number(m[2]) < before) { await volume.remove(['retired', e.name]); removed++; }
      }
      return json(200, { ok: true, removed });
    }
    if (parts.length !== 2 || !isFileOwner(owner)) return refuse(404, 'not_found', 'Nothing here.');
    const area = areaOf(owner);
    if (what === 'area' && method === 'GET') {
      // every file of every user, each named with the user whose place it is in
      const files: Array<{ id: string; user: string; bytes: number; part: boolean }> = [];
      const under = async (at: string[], user: string) => {
        for (const e of await volume.list(at)) {
          if (!e.dir || !isFileId(e.name)) continue;
          const inside = await volume.list([...at, e.name]);
          files.push({ id: e.name, user, bytes: e.bytes, part: !inside.some((x) => x.name === 'orig') });
        }
      };
      await under(['areas', area], FILES_AREA_USER);
      for (const e of await volume.list(['areas', area])) {
        const user = e.dir && e.name.startsWith(USER_DIR) ? e.name.slice(USER_DIR.length) : '';
        if (isFileUser(user) && user !== FILES_AREA_USER) await under(['areas', area, e.name], user);
      }
      return json(200, { ok: true, owner, files });
    }
    if (what === 'retire' && method === 'POST') {
      if (await held()) return busy();
      if (!(await volume.list(['areas'])).some((e) => e.name === area)) return json(200, { ok: true, retired: false });
      await volume.move(['areas', area], ['retired', `${area}@${nowMs()}`]);
      return json(200, { ok: true, retired: true });
    }
    if (what === 'revive' && method === 'POST') {
      if (await held()) return busy();
      const mine = (await volume.list(['retired'])).flatMap((e) => { const m = RETIRED_RE.exec(e.name); return m && m[1] === area ? [{ name: e.name, at: Number(m[2]) }] : []; }).sort((x, y) => y.at - x.at);
      if (!mine.length) return json(200, { ok: true, revived: false });
      if ((await volume.list(['areas', area])).length) return refuse(409, 'invalid', `"${owner}" has files again: what was set aside comes back only into an empty area.`);
      await volume.remove(['areas', area]);
      await volume.move(['retired', mine[0]!.name], ['areas', area]);
      return json(200, { ok: true, revived: true });
    }
    return refuse(404, 'not_found', 'Nothing here.');
  }

  /* ---------------- requests ---------------- */

  async function handle(req: FilesServiceRequest): Promise<FilesServiceResponse> {
    const method = String(req.method || 'GET').toUpperCase();
    let parts: string[];
    try { parts = String(req.path || '/').split('/').filter(Boolean).map((p) => decodeURIComponent(p)); } catch { return refuse(400, 'invalid', 'That is not a path.'); }
    if (parts.length === 1 && parts[0] === 'health') return json(200, { ok: true });
    if (parts[0] !== 'v1') return refuse(404, 'not_found', 'Nothing here.');
    const a = await readAccess(secret, req.token, Math.floor(nowMs() / 1000));
    if (!a) return refuse(401, 'refused', 'This needs an access of the file store that has not run out.');

    if (parts[1] === 'admin') {
      if (a.a !== 'adm' || a.o !== FILES_ADMIN) return refuse(403, 'refused', 'Only the file store itself may ask this.');
      return adminCall(method, parts.slice(2), req);
    }
    if (parts[1] !== 'files' || parts.length < 4 || parts.length > 5) return refuse(404, 'not_found', 'Nothing here.');
    const [, , owner, id, verb] = parts;
    if (!isFileOwner(owner) || !isFileId(id)) return refuse(400, 'invalid', 'That is not a file.');
    // the wall: an access opens its own owner's own file and nothing else
    if (a.a === 'adm' || a.o !== owner) return refuse(403, 'refused', `This access is ${a.a === 'adm' ? "the store's own" : `"${a.o}"'s`}; the files of "${owner}" are not its to ask for.`);
    if (a.f !== id) return refuse(403, 'refused', 'This access is for another file.');
    // whose file it is comes from the access and nowhere else (`readAccess` lets no file's access through without one)
    if (!isFileUser(a.u)) return refuse(403, 'refused', 'This access names nobody the file is for.');

    if (verb === 'state' && method === 'GET') {
      if (a.a !== 'put') return refuse(403, 'refused', 'This access cannot upload.');
      const whole = await volume.size([...dir(owner, a.u!, id), 'orig']);
      return json(200, { ok: true, received: whole ?? (await volume.size([...dir(owner, a.u!, id), 'part'])) ?? 0, done: whole !== null });
    }
    if (verb === 'finish' && method === 'POST') return a.a === 'put' ? finish(a, owner, id, req) : refuse(403, 'refused', 'This access cannot upload.');
    if (verb !== undefined) return refuse(404, 'not_found', 'Nothing here.');
    if (method === 'PUT') return a.a === 'put' ? put(a, owner, id, req) : refuse(403, 'refused', 'This access cannot upload.');
    if (method === 'GET') return a.a === 'get' ? get(a, owner, id, req) : refuse(403, 'refused', 'This access cannot read.');
    if (method === 'DELETE') {
      if (a.a !== 'del') return refuse(403, 'refused', 'This access cannot remove.');
      if (await held()) return busy();
      const there = (await volume.list(dir(owner, a.u!, id))).length > 0;
      await volume.remove(dir(owner, a.u!, id));
      return there ? json(200, { ok: true }) : refuse(404, 'not_found', 'That file is not here.');
    }
    return refuse(405, 'invalid', 'Not a way to ask for a file.');
  }

  return {
    async handle(req) {
      try { return await handle(req); } catch (e) { return refuse(500, 'failed', `The file service could not do that: ${e instanceof Error ? e.message : String(e)}`); }
    },
  };
}
