/**
 * The file service's process (amberx-files@1): `framework/core/amberx-files-service.ts` behind HTTP on one port, on
 * the internal network only. It holds the bytes of every app's and plugin's photos, videos and files on its volume.
 *
 *   AMBERX_FILES_SECRET   shared with the console's host (the installer's env file); without it nothing is answered
 *   AMBERX_FILES_ROOT     the volume (/data)
 *   AMBERX_FILES_FLOOR_GB room an upload never takes (5)
 *   PORT                  7311
 *
 * No published port, no route from outside: the console's host is the only caller, and every request it sends
 * carries an access for one owner, one file and one use, which this service checks itself.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { FILES_MIN_SECRET, type FilesServiceRequest } from '../../framework/core/amberx-files';
import { FILES_FLOOR_BYTES, FILES_SERVICE_PORT, createFilesService, type FilesService } from '../../framework/core/amberx-files-service';
import { ffmpegPreviewer } from './previewer';
import { nodeVolume } from './volume';

const log = (line: string) => console.log(`[amberx-files] ${new Date().toISOString()} ${line}`);
const MAX_JSON = 64 * 1024;

async function jsonOf(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > MAX_JSON) throw new Error('too big'); parts.push(c as Buffer); }
  const text = Buffer.concat(parts).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

/** One HTTP request through the service. Exported so the test serves the same thing on a port of its own. */
export function httpHandler(service: FilesService) {
  return async (req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://files');
    const method = String(req.method ?? 'GET').toUpperCase();
    const auth = String(req.headers.authorization ?? '');
    const request: FilesServiceRequest = {
      method: (method === 'HEAD' ? 'GET' : method) as FilesServiceRequest['method'],
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      ...(auth.startsWith('Bearer ') ? { token: auth.slice(7).trim() } : {}),
      ...(typeof req.headers.range === 'string' ? { range: req.headers.range } : {}),
    };
    try {
      if (method === 'PUT') request.body = req as AsyncIterable<Uint8Array>;
      else if (method === 'POST') request.json = await jsonOf(req);
    } catch { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"ok":false,"code":"invalid","message":"The body must be JSON (64 KB at most)."}\n'); return; }
    const r = await service.handle(request);
    if (r.body && method !== 'HEAD') {
      res.writeHead(r.status, r.headers);
      const stream = Readable.from(r.body);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }
    const text = r.json !== undefined ? `${JSON.stringify(r.json)}\n` : '';
    res.writeHead(r.status, { ...r.headers, ...(r.json !== undefined ? { 'content-length': String(Buffer.byteLength(text)) } : {}) });
    res.end(method === 'HEAD' ? undefined : text);
  };
}

function main() {
  const secret = (process.env.AMBERX_FILES_SECRET ?? '').trim();
  if (secret.length < FILES_MIN_SECRET) { log('no secret (AMBERX_FILES_SECRET, 32 characters or more): not starting'); process.exit(1); }
  const volume = nodeVolume(process.env.AMBERX_FILES_ROOT || '/data');
  const floorGb = Number(process.env.AMBERX_FILES_FLOOR_GB);
  const service = createFilesService({ volume, secret, previewer: ffmpegPreviewer(volume.at), floorBytes: Number.isFinite(floorGb) && floorGb >= 0 && process.env.AMBERX_FILES_FLOOR_GB ? floorGb * 1024 ** 3 : FILES_FLOOR_BYTES });
  const handler = httpHandler(service);
  const server = createServer((req, res) => { void handler(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); });
  server.keepAliveTimeout = 120_000;
  server.requestTimeout = 0;
  const port = Number(process.env.PORT) || FILES_SERVICE_PORT;
  server.listen(port, '0.0.0.0', () => log(`amberx-files@1 on :${port}, volume ${volume.root}`));
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { log(`${sig}: stopping`); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 10_000).unref(); });
}

if (process.argv[1] && /server\.(?:ts|mjs)$/.test(process.argv[1])) main();
