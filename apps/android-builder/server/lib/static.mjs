// Static file serving for the IDE shell, the plugins' browser modules and the
// shared core. Read-only, confined to its mount folders.

import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
});

// Server-side code and working folders never leave the machine.
const PRIVATE_SEGMENTS = new Set(['server', 'node_modules', 'test', 'tests', '__tests__']);
const PRIVATE_FILE = /^(?:server\.m?js|install\.m?js|uninstall\.m?js|package(?:-lock)?\.json)$|\.test\.m?js$/;

/**
 * Split a URL path into safe segments, or null when it must not be served:
 * bad escapes, NUL, backslashes, empty/dot segments, dotfiles, private names.
 */
export function safeSegments(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const segments = decoded.split('/').filter((s, i, all) => !(s === '' && (i === 0 || i === all.length - 1)));
  for (const [i, seg] of segments.entries()) {
    if (seg === '' || seg.startsWith('.') || seg.includes(':')) return null;
    if (PRIVATE_SEGMENTS.has(seg.toLowerCase())) return null;
    if (i === segments.length - 1 && PRIVATE_FILE.test(seg.toLowerCase())) return null;
  }
  return segments;
}

const inside = (root, file) => file === root || file.startsWith(root + sep);

/**
 * @param {{ prefix: string, dir: string }[]} mounts URL prefix → folder, e.g. { prefix: '/shell', dir }
 * @param {{ cacheControl?: string }} [opts]
 * @returns {(req, res, pathname: string) => Promise<boolean>} true when it answered
 */
export function createStatic(mounts, { cacheControl = 'no-cache' } = {}) {
  const table = mounts
    .map((m) => ({ prefix: `/${m.prefix.replace(/^\/+|\/+$/g, '')}`, dir: resolve(m.dir) }))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  const roots = new Map();
  const realRoot = async (dir) => {
    if (!roots.has(dir)) roots.set(dir, await realpath(dir).catch(() => null));
    return roots.get(dir);
  };

  const answer = (res, status, headers = {}) => {
    res.statusCode = status;
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.end();
    return true;
  };

  return async function serveStatic(req, res, pathname) {
    const mount = table.find((m) => pathname === m.prefix || pathname.startsWith(`${m.prefix}/`));
    if (!mount) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') return answer(res, 405, { allow: 'GET, HEAD' });
    if (pathname === mount.prefix) return answer(res, 308, { location: `${mount.prefix}/` });

    const segments = safeSegments(pathname.slice(mount.prefix.length));
    if (!segments) return answer(res, 404);
    const root = await realRoot(mount.dir);
    if (!root) return answer(res, 404);

    let file = resolve(root, ...segments);
    if (!inside(root, file)) return answer(res, 404);
    try {
      let info = await stat(file);
      if (info.isDirectory()) {
        if (!pathname.endsWith('/')) return answer(res, 308, { location: `${pathname}/` });
        file = resolve(file, 'index.html');
        info = await stat(file);
      }
      // A symlink may point anywhere: serve only what really lives under the mount.
      const real = await realpath(file);
      if (!info.isFile() || !inside(root, real)) return answer(res, 404);

      const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
      const headers = {
        'content-type': MIME[extname(real).toLowerCase()] || 'application/octet-stream',
        'cache-control': cacheControl,
        etag,
        'last-modified': info.mtime.toUTCString(),
      };
      if (req.headers['if-none-match'] === etag) return answer(res, 304, headers);
      headers['content-length'] = info.size;
      if (req.method === 'HEAD') return answer(res, 200, headers);

      res.statusCode = 200;
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      await new Promise((done) => {
        const stream = createReadStream(real);
        stream.on('error', () => {
          res.destroy();
          done();
        });
        res.on('close', () => {
          stream.destroy();
          done();
        });
        stream.pipe(res);
      });
      return true;
    } catch (e) {
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR' || e?.code === 'ENAMETOOLONG' || e?.code === 'EACCES') return answer(res, 404);
      throw e;
    }
  };
}
