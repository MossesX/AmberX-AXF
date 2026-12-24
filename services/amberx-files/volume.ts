/**
 * The storage volume of the file service (amberx-files@1), on Node: `FileVolume` over one folder (`/data` in the
 * container, the volume the installer mounts there and nowhere else).
 *
 * A path is a list of names the service made itself (an owner's area, a file's id, `orig`, `small`…). Each name is
 * checked again here and the result must stay under the root, so nothing can be read or written outside the volume
 * whatever reaches this file.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { FileVolume } from '../../framework/core/amberx-files-service';

const NAME_RE = /^[A-Za-z0-9$@_-][A-Za-z0-9$@_.-]{0,120}$/;

export function nodeVolume(rootIn: string): FileVolume & { root: string; at(path: string[]): string } {
  const root = resolve(rootIn);
  const at = (path: string[]): string => {
    for (const p of path) if (typeof p !== 'string' || !NAME_RE.test(p) || p === '.' || p === '..') throw new Error('not a place on the volume');
    const full = join(root, ...path);
    if (full !== root && !full.startsWith(root + sep)) throw new Error('not a place on the volume');
    return full;
  };
  const missing = (e: unknown) => (e as { code?: string })?.code === 'ENOENT' || (e as { code?: string })?.code === 'ENOTDIR';

  /** everything under a folder, in bytes */
  const du = async (dir: string): Promise<number> => {
    let n = 0;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch (e) { if (missing(e)) return 0; throw e; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) n += await du(p);
      else if (e.isFile()) { try { n += (await stat(p)).size; } catch (x) { if (!missing(x)) throw x; } }
    }
    return n;
  };

  return {
    root,
    at,
    async size(path) {
      try { const s = await stat(at(path)); return s.isFile() ? s.size : null; } catch (e) { if (missing(e)) return null; throw e; }
    },
    async append(path, offset, data, max) {
      const file = at(path);
      await mkdir(dirname(file), { recursive: true });
      let have = 0;
      try { have = (await stat(file)).size; } catch (e) { if (!missing(e)) throw e; }
      if (have !== offset) throw new Error(`the file is ${have} bytes long, not ${offset}`);
      const out = createWriteStream(file, { flags: offset === 0 ? 'w' : 'a' });
      let size = offset;
      let problem: Error | null = null;
      const write = (chunk: Uint8Array) => new Promise<void>((done, fail) => { out.write(chunk, (e) => (e ? fail(e) : done())); });
      try {
        for await (const chunk of data instanceof Uint8Array ? [data] : data) {
          if (size + chunk.length > max) { problem = new Error('more bytes than the file was said to have'); break; }
          await write(chunk);
          size += chunk.length;
        }
      } catch (e) { problem = e instanceof Error ? e : new Error(String(e)); }
      // what arrived is kept (an upload carries on from it), and it is on the disk before this answers
      await new Promise<void>((done) => out.end(() => done()));
      if (problem) throw problem;
      return size;
    },
    read(path, start, end) {
      if (end <= start) return (async function* () { /* nothing */ })();
      return createReadStream(at(path), { start, end: end - 1 }) as AsyncIterable<Uint8Array>;
    },
    async sha256(path) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(at(path))) hash.update(chunk as Buffer);
      return hash.digest('hex');
    },
    async move(from, to) {
      const dest = at(to);
      await mkdir(dirname(dest), { recursive: true });
      await rename(at(from), dest);
    },
    async remove(path) {
      if (!path.length) throw new Error('the volume itself is never removed');
      await rm(at(path), { recursive: true, force: true });
    },
    async list(path) {
      const dir = at(path);
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch (e) { if (missing(e)) return []; throw e; }
      const out = [];
      for (const e of entries) {
        const p = join(dir, e.name);
        try {
          const s = await stat(p);
          out.push({ name: e.name, dir: s.isDirectory(), bytes: s.isDirectory() ? await du(p) : s.size, at: s.mtimeMs });
        } catch (x) { if (!missing(x)) throw x; }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    async space() {
      await mkdir(root, { recursive: true });
      const s = await statfs(root);
      return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
    },
  };
}
