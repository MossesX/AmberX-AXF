// @ts-nocheck: a Node test, not part of the console's build
/**
 * Self-test for Media Drop's pure parts (web/core.ts): names, kinds, how sizes read, the file list, and the upload
 * queue against a stand-in server that drops connections, refuses pieces at the wrong place and forgets uploads.
 * Run: node --experimental-strip-types apps/console-web/plugins/media-drop/test.mts   (or npx -y tsx …)
 */
import {
  DEFAULTS, KEYS, MAX_ATTEMPTS, canPreview, cleanFolder, cleanName, createUploader, filterFiles, folderChoices, formatBytes, formatDuration, formatWhen,
  isRetryable, kindCounts, kindOf, nextRange, percent, progressLine, readRefusal, readSettings, retryDelayMs, slug, smoothSpeed, sortFiles, splitPath,
  startable, totals, uploadKey,
} from './web/core.ts';

let ok = 0;
const check = (c: unknown, m: string) => { if (!c) { console.error(`FAIL: ${m}`); process.exit(1); } ok++; console.log(`  ✓ ${m}`); };
const eq = (a: unknown, b: unknown, m: string) => check(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)})`}`);

// names
eq(cleanFolder(' clips / 2026//dec '), 'clips/2026/dec', 'a typed folder is tidied');
eq([cleanFolder(''), cleanFolder('.hidden'), cleanFolder('a/b/c/d/e/f/g/h/i')], ['', '', ''], 'empty, hidden and too-deep folders are refused');
eq([cleanName('a/b.mp4'), cleanName('..env'), cleanName('  ')], ['a-b.mp4', 'env', 'file'], 'file names lose slashes and leading dots');
eq(splitPath('clips/dec/a.mp4'), { folder: 'clips/dec', name: 'a.mp4' }, 'a path splits at its last slash');
eq([splitPath('a.mp4'), splitPath('x/')], [null, null], 'a path without a folder or a name is refused');
eq(slug('Clips/Dec 2026 (final).mp4'), 'clips-dec-2026-final-mp4', 'slugs are letters, digits and dashes');

// settings
eq(readSettings(() => undefined), { folder: 'inbox', onExists: 'rename', parallel: 2, thumbnails: true, sort: 'newest' }, 'missing settings are the defaults');
eq(readSettings((k) => ({ [KEYS.folder]: ' phone/clips ', [KEYS.onExists]: 'nope', [KEYS.parallel]: 99, [KEYS.thumbnails]: false, [KEYS.sort]: 'largest' })[k]),
  { folder: 'phone/clips', onExists: DEFAULTS.onExists, parallel: 4, thumbnails: false, sort: 'largest' }, 'saved settings are read, out-of-range ones corrected');

// kinds
eq([kindOf('video/mp4'), kindOf('audio/mpeg'), kindOf('image/png'), kindOf('application/pdf', 'a.pdf')], ['video', 'audio', 'image', 'other'], 'kinds come from the type');
eq([kindOf('application/octet-stream', 'CLIP.MOV'), kindOf('', 'x.opus'), kindOf('', 'x.heic')], ['video', 'audio', 'image'], 'and from the ending when the type says nothing');
eq([canPreview('video/mp4', 'a.mp4'), canPreview('image/heic', 'a.heic'), canPreview('application/zip', 'a.zip'), canPreview('video/x-matroska', 'a.mkv')], [true, false, false, false], 'only what a browser can show is previewed');

// how things read
eq([formatBytes(0), formatBytes(1023), formatBytes(1536), formatBytes(5 * 1024 ** 3), formatBytes(250 * 1024 ** 2)], ['0 B', '1023 B', '1.5 KB', '5.0 GB', '250 MB'], 'sizes');
eq([formatDuration(7), formatDuration(205), formatDuration(3723)], ['0:07', '3:25', '1:02:03'], 'durations');
const now = Date.parse('2026-12-15T12:00:00Z');
eq([formatWhen('2026-12-15T11:59:40Z', now), formatWhen('2026-12-15T11:20:00Z', now), formatWhen('2026-12-15T07:00:00Z', now), formatWhen('2026-12-01T07:00:00Z', now), formatWhen('nope', now)],
  ['just now', '40 min ago', '5 h ago', '2026-12-01', ''], 'times');

// pieces and retries
eq([nextRange(0, 20, 8), nextRange(16, 20, 8), nextRange(20, 20, 8)], [{ start: 0, end: 8 }, { start: 16, end: 20 }, null], 'the next piece starts at the offset and never passes the end');
eq([1, 2, 3, 6, 20].map(retryDelayMs), [1000, 2000, 4000, 30000, 30000], 'tries wait longer each time, at most 30 s');
eq([0, 500, 502, 429, 507, 400, 409, 413].map(isRetryable), [true, true, true, true, false, false, false, false], 'only the connection and a busy server are tried again');
eq(readRefusal(409, { detail: { message: 'This upload stands at byte 8.', offset: 8 } }), { message: 'This upload stands at byte 8.', offset: 8 }, 'a refusal carries the offset the server wants');
eq([readRefusal(400, { detail: 'Name the folder.' }).message, readRefusal(0, null).message, readRefusal(502, null).message], ['Name the folder.', 'The connection dropped.', 'The server answered 502.'], 'and a plain sentence otherwise');
eq([smoothSpeed(0, 1000, 500), smoothSpeed(2000, 1000, 1000), smoothSpeed(500, 10, 0)], [2000, 1700, 500], 'speed is smoothed');

// the queue in numbers
const v = (key: string, state: string, sent = 0, size = 100, extra = {}) => ({ key, folder: 'f', name: key, size, sent, state, speed: 0, attempt: 0, ...extra });
const q = [v('a', 'sending', 50), v('b', 'waiting'), v('c', 'waiting'), v('d', 'done', 100), v('e', 'cancelled', 30), v('f', 'paused', 10), v('g', 'orphan', 40)];
eq(totals(q), { active: 1, waiting: 2, paused: 1, failed: 0, done: 1, unfinished: 1, sent: 160, size: 500, percent: 32 }, 'totals leave out cancelled and unfinished ones');
eq([startable(q, 2), startable(q, 3), startable(q, 1)], [['b'], ['b', 'c'], []], 'as many start as the limit leaves room for, oldest first');
eq([percent(v('a', 'sending', 25)), percent(v('a', 'done', 0)), percent(v('a', 'waiting', 0, 0))], [25, 100, 0], 'percent');
check(progressLine(v('a', 'sending', 50 * 1024 ** 2, 100 * 1024 ** 2, { speed: 1024 ** 2 })) === '50.0 MB of 100 MB · 1.0 MB/s · 0:50 left', 'an upload line says how far, how fast and how long');
check(progressLine(v('a', 'orphan', 10, 100)).includes('choose the same file again'), 'an unfinished upload says how to carry on');
check(progressLine(v('a.mp4', 'done', 100, 100, { savedAs: 'a (2).mp4' })).endsWith('saved as a (2).mp4'), 'a renamed upload says its new name');
check(progressLine(v('a', 'retrying', 10, 100, { attempt: 3, error: 'The connection dropped.' })).includes(`(3 of ${MAX_ATTEMPTS})`), 'a retry says which try it is');

// the file list
const f = (folder: string, name: string, size: number, modified: string, type = 'application/octet-stream') => ({ folder, name, size, modified, type, path: `/data/${folder}/${name}` });
const files = [f('inbox', 'beach 10.mp4', 500, '2026-12-10T10:00:00Z', 'video/mp4'), f('inbox', 'beach 2.mp4', 900, '2026-12-12T10:00:00Z', 'video/mp4'), f('voice', 'memo.m4a', 50, '2026-12-11T10:00:00Z', 'audio/mp4'), f('inbox', 'notes.txt', 5, '2026-12-01T10:00:00Z', 'text/plain')];
eq(filterFiles(files, 'BEACH', '').length, 2, 'search finds by name, whatever the case');
eq(filterFiles(files, 'voice memo', '').map((x) => x.name), ['memo.m4a'], 'and by folder, every word');
eq(filterFiles(files, '', 'video').length, 2, 'the kind filter keeps one kind');
eq(sortFiles(files, 'newest').map((x) => x.name)[0], 'beach 2.mp4', 'newest first');
eq(sortFiles(files, 'name').map((x) => x.name), ['beach 2.mp4', 'beach 10.mp4', 'memo.m4a', 'notes.txt'], 'names sort with their numbers in order');
eq(sortFiles(files, 'largest').map((x) => x.size), [900, 500, 50, 5], 'largest first');
eq(kindCounts(files), { video: 2, audio: 1, image: 0, other: 1 }, 'kind counts');
eq(folderChoices([{ folder: 'voice' }, { folder: 'clips/dec' }] as never, 'inbox'), ['clips/dec', 'inbox', 'voice'], 'the default folder is always offered');

/* ---------- the upload queue against a stand-in server ---------- */

const err = (status: number, message: string, offset?: number) => Object.assign(new Error(message), { status, offset });
function server(chunkSize = 4) {
  const parts = new Map<string, { folder: string; name: string; size: number; have: number }>();
  const log: string[] = [];
  const faults: ((op: string, uid: string, offset: number) => Error | null)[] = [];
  const fault = (op: string, uid = '', offset = 0) => { for (const [i, fn] of faults.entries()) { const e = fn(op, uid, offset); if (e) { faults.splice(i, 1); return e; } } return null; };
  const done = (uid: string, p: { folder: string; name: string; size: number }) => { parts.delete(uid); return { id: uid, offset: p.size, done: true, file: { folder: p.folder, name: p.name, size: p.size, modified: '', type: '', path: '' } }; };
  const transport = {
    async start(folder: string, name: string, size: number, onExists: string) {
      log.push(`start ${name} ${onExists}`);
      const e = fault('start'); if (e) throw e;
      const uid = `${folder}/${name}:${size}`;
      if (!parts.has(uid)) parts.set(uid, { folder, name, size, have: 0 });
      const p = parts.get(uid)!;
      if (size === 0) return done(uid, p);
      return { id: uid, offset: p.have, chunkSize, resumed: p.have > 0 };
    },
    async status(uid: string) {
      log.push(`status ${uid}`);
      const p = parts.get(uid); if (!p) throw err(404, 'No such upload.');
      return { id: uid, offset: p.have };
    },
    async send(uid: string, offset: number, piece: Uint8Array, onProgress: (n: number) => void, signal: AbortSignal) {
      log.push(`send ${offset}+${piece.length}`);
      const p = parts.get(uid); if (!p) throw err(404, 'No such upload.');
      if (offset !== p.have) throw err(409, `This upload stands at byte ${p.have}.`, p.have);
      const e = fault('send', uid, offset);
      if (e) { if ((e as never as { half?: boolean }).half) p.have += Math.floor(piece.length / 2); throw e; }
      await new Promise((r) => setTimeout(r, 1));
      if (signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
      onProgress(piece.length);
      p.have += piece.length;
      return p.have === p.size ? done(uid, p) : { id: uid, offset: p.have };
    },
    async cancel(uid: string) { log.push(`cancel ${uid}`); parts.delete(uid); return { cancelled: true }; },
  };
  return { transport, parts, log, faults };
}
const bytes = (n: number) => { const b = new Uint8Array(n).map((_, i) => i % 251); return { size: n, slice: (a: number, z: number) => b.slice(a, z) }; };
const settle = async (u: { busy(): boolean }) => { for (let i = 0; i < 2000 && u.busy(); i++) await new Promise((r) => setTimeout(r, 1)); };
const make = (s: ReturnType<typeof server>, extra = {}) => {
  const finished: string[] = [];
  const u = createUploader({ transport: s.transport as never, parallel: () => 2, onExists: () => 'rename', sleep: async () => {}, onDone: (file) => finished.push(file?.name ?? '?'), ...extra });
  return { u, finished };
};
const state = (u: { list(): { name: string; state: string }[] }, name: string) => u.list().find((x) => x.name === name)?.state;

{ // a plain upload, in pieces
  const s = server(4); const { u, finished } = make(s);
  eq(u.add([{ file: bytes(10), folder: 'inbox', name: 'a.mp4' }]), 1, 'a file is queued');
  await settle(u);
  eq(s.log, ['start a.mp4 rename', 'send 0+4', 'send 4+4', 'send 8+2'], 'it is sent in pieces from the offset the server names');
  eq([state(u, 'a.mp4'), u.list()[0].sent, finished], ['done', 10, ['a.mp4']], 'and ends done, with the page told');
}
{ // an empty file needs no piece
  const s = server(); const { u } = make(s);
  u.add([{ file: bytes(0), folder: 'inbox', name: 'empty.txt' }]); await settle(u);
  eq([state(u, 'empty.txt'), s.log.length], ['done', 1], 'an empty file is done at the start');
}
{ // a dropped connection midway: asks where it stands, carries on, sends nothing twice
  const s = server(4); const { u } = make(s);
  s.faults.push((op, _uid, offset) => (op === 'send' && offset === 4 ? Object.assign(err(0, 'The connection dropped.'), { half: true }) : null));
  u.add([{ file: bytes(12), folder: 'inbox', name: 'b.mp4' }]); await settle(u);
  eq(s.log, ['start b.mp4 rename', 'send 0+4', 'send 4+4', 'status inbox/b.mp4:12', 'send 6+4', 'send 10+2'], 'after a drop it asks where the upload stands and goes on from there');
  eq(state(u, 'b.mp4'), 'done', 'and finishes');
}
{ // the last piece arrived but its answer was lost: an empty piece finishes it
  const s = server(4); const { u } = make(s);
  s.faults.push((op, uid, offset) => { if (op === 'send' && offset === 4) { s.parts.get(uid)!.have = 8; return err(0, 'The connection dropped.'); } return null; });
  u.add([{ file: bytes(8), folder: 'inbox', name: 'c.mp4' }]); await settle(u);
  eq([state(u, 'c.mp4'), s.log.at(-1)], ['done', 'send 8+0'], 'a file whose last answer was lost is finished without sending bytes again');
}
{ // a piece at the wrong place: the server's offset is taken
  const s = server(4); const { u } = make(s);
  s.faults.push((op, uid, offset) => { if (op === 'send' && offset === 0) { s.parts.get(uid)!.have = 4; return err(409, 'This upload stands at byte 4.', 4); } return null; });
  u.add([{ file: bytes(8), folder: 'inbox', name: 'd.mp4' }]); await settle(u);
  eq([state(u, 'd.mp4'), s.log], ['done', ['start d.mp4 rename', 'send 0+4', 'send 4+4']], 'a refusal with an offset moves the upload there');
}
{ // the server forgot the upload: it starts again
  const s = server(4); const { u } = make(s);
  s.faults.push((op, uid, offset) => { if (op === 'send' && offset === 4) { s.parts.delete(uid); return err(404, 'No such upload.'); } return null; });
  u.add([{ file: bytes(8), folder: 'inbox', name: 'e.mp4' }]); await settle(u);
  eq([state(u, 'e.mp4'), s.log.filter((l) => l.startsWith('start')).length], ['done', 2], 'an upload the server no longer has is started again');
}
{ // a refusal that another try can't fix stops at once; a dead connection stops after the tries run out
  const s = server(4); const { u } = make(s);
  s.faults.push((op) => (op === 'start' ? err(507, 'Not enough disk space.') : null));
  u.add([{ file: bytes(8), folder: 'inbox', name: 'full.mp4' }]); await settle(u);
  eq([state(u, 'full.mp4'), u.list()[0].error, s.log.length], ['failed', 'Not enough disk space.', 1], 'a full disk stops the upload with the server\'s sentence');
  const s2 = server(4); const { u: u2 } = make(s2);
  for (let i = 0; i < 50; i++) s2.faults.push((op) => (op === 'send' ? err(0, 'The connection dropped.') : null));
  u2.add([{ file: bytes(8), folder: 'inbox', name: 'dead.mp4' }]); await settle(u2);
  eq([state(u2, 'dead.mp4'), s2.log.filter((l) => l.startsWith('send')).length], ['failed', MAX_ATTEMPTS + 1], `a dead connection is tried ${MAX_ATTEMPTS} more times, then stops`);
  s2.faults.length = 0;
  u2.resume(uploadKey('inbox', 'dead.mp4', 8)); await settle(u2);
  eq(state(u2, 'dead.mp4'), 'done', 'Retry carries a stopped upload on');
}
{ // pause keeps what arrived, resume goes on; cancel drops it on the server
  const s = server(2); const { u } = make(s);
  u.add([{ file: bytes(40), folder: 'inbox', name: 'p.mp4' }]);
  const key = uploadKey('inbox', 'p.mp4', 40);
  while ((s.parts.get(key)?.have ?? 0) < 6) await new Promise((r) => setTimeout(r, 1));
  u.pause(key);
  await new Promise((r) => setTimeout(r, 10));
  const kept = s.parts.get(key)!.have;
  check(state(u, 'p.mp4') === 'paused' && kept >= 6 && kept < 40 && !u.busy(), 'pause stops sending and keeps what arrived');
  u.resume(key); await settle(u);
  check(state(u, 'p.mp4') === 'done' && u.list()[0].resumed === true, 'resume picks up where it stopped');
  u.add([{ file: bytes(40), folder: 'inbox', name: 'x.mp4' }]);
  const kx = uploadKey('inbox', 'x.mp4', 40);
  while ((s.parts.get(kx)?.have ?? 0) < 4) await new Promise((r) => setTimeout(r, 1));
  u.cancel(kx); await new Promise((r) => setTimeout(r, 10));
  check(state(u, 'x.mp4') === 'cancelled' && !s.parts.has(kx) && s.log.includes(`cancel ${kx}`), 'cancel drops the upload on the server too');
  u.clearFinished();
  eq(u.list().length, 0, 'finished and cancelled uploads can be cleared');
}
{ // the limit, pause all / resume all, and the same file twice
  const s = server(2); const { u } = make(s, { parallel: () => 1 });
  u.add(['1', '2', '3'].map((n) => ({ file: bytes(20), folder: 'inbox', name: `${n}.mp4` })));
  eq(u.list().map((x) => x.state), ['sending', 'waiting', 'waiting'], 'one at a time when the limit is one');
  eq(u.add([{ file: bytes(20), folder: 'inbox', name: '2.mp4' }]), 0, 'a file already in the queue is not queued twice');
  u.pauseAll();
  eq(u.list().map((x) => x.state), ['paused', 'paused', 'paused'], 'pause all');
  u.resumeAll(); await settle(u);
  eq(u.list().map((x) => x.state), ['done', 'done', 'done'], 'resume all finishes them');
}
{ // an upload left unfinished before (a closed tab): shown, then carried on when its file is picked again
  const s = server(4); const { u } = make(s);
  const key = uploadKey('inbox', 'old.mp4', 12);
  s.parts.set(key, { folder: 'inbox', name: 'old.mp4', size: 12, have: 8 });
  u.setUnfinished([{ id: key, folder: 'inbox', name: 'old.mp4', size: 12, offset: 8 }]);
  eq([state(u, 'old.mp4'), u.list()[0].sent, u.busy()], ['orphan', 8, false], 'an unfinished upload from before is listed with how far it got');
  u.add([{ file: bytes(12), folder: 'inbox', name: 'old.mp4' }]); await settle(u);
  eq([state(u, 'old.mp4'), s.log], ['done', ['start old.mp4 rename', 'send 8+4']], 'picking its file again sends only the rest');
  s.parts.set('k', { folder: 'inbox', name: 'gone.mp4', size: 5, have: 1 });
  u.setUnfinished([{ id: 'k', folder: 'inbox', name: 'gone.mp4', size: 5, offset: 1 }]);
  u.cancel(uploadKey('inbox', 'gone.mp4', 5));
  check(!s.parts.has('k') && !u.list().some((x) => x.name === 'gone.mp4'), 'an unfinished upload can be dropped without its file');
}

console.log(`media-drop core: ${ok} checks passed`);
