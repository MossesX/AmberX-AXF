/**
 * The small versions of a photo and the stills of a video (amberx-files@1), made by ffmpeg in the file service's
 * container. The original is only read. ffmpeg is told to read plain files and nothing else, is given no input on
 * stdin, and is stopped when it takes too long; a version that could not be made is simply not there.
 */
import { spawn } from 'node:child_process';
import { rm, stat } from 'node:fs/promises';
import type { FilePreviewer } from '../../framework/core/amberx-files-service';

const run = (cmd: string, args: string[], ms: number): Promise<{ code: number; out: string }> => new Promise((done) => {
  let out = '';
  let child;
  try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { done({ code: -1, out: '' }); return; }
  const timer = setTimeout(() => child.kill('SIGKILL'), ms);
  child.stdout.on('data', (d: Buffer) => { if (out.length < 65536) out += d.toString('utf8'); });
  child.on('error', () => { clearTimeout(timer); done({ code: -1, out }); });
  child.on('close', (code: number | null) => { clearTimeout(timer); done({ code: code ?? -1, out }); });
});

export function ffmpegPreviewer(at: (path: string[]) => string, o: { ffmpeg?: string; ffprobe?: string; timeoutMs?: number } = {}): FilePreviewer {
  const ffmpeg = o.ffmpeg ?? 'ffmpeg';
  const ffprobe = o.ffprobe ?? 'ffprobe';
  const ms = o.timeoutMs ?? 60_000;
  const only = ['-protocol_whitelist', 'file'];
  return async ({ src, kind, out }) => {
    const input = at(src);
    const made: boolean[] = [];
    for (const v of out) {
      const dest = at(v.path);
      const scale = `scale='min(${v.side},iw)':'min(${v.side},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
      const tail = ['-frames:v', '1', '-vf', scale, '-q:v', '4', '-f', 'mjpeg', dest];
      // a video's still is taken a second in (the first frame is often black); a short one gives its first frame
      const tries = kind === 'video' ? [['-ss', '1'], []] : [[]];
      let ok = false;
      for (const seek of tries) {
        const r = await run(ffmpeg, ['-nostdin', '-v', 'error', '-y', ...only, ...seek, '-i', input, ...tail], ms);
        try { ok = r.code === 0 && (await stat(dest)).size > 0; } catch { ok = false; }
        if (ok) break;
      }
      if (!ok) await rm(dest, { force: true });
      made.push(ok);
    }
    let dims: { width?: number; height?: number; duration?: number } = {};
    const probe = await run(ffprobe, ['-v', 'error', ...only, '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', input], 20_000);
    try {
      const j = JSON.parse(probe.out) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
      const s = j.streams?.[0];
      const d = Number(j.format?.duration);
      dims = { ...(Number(s?.width) > 0 ? { width: Number(s!.width) } : {}), ...(Number(s?.height) > 0 ? { height: Number(s!.height) } : {}), ...(kind === 'video' && d > 0 ? { duration: Math.round(d * 10) / 10 } : {}) };
    } catch { /* no sizes: the file is kept all the same */ }
    return { made, ...dims };
  };
}
