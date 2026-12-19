// @ts-nocheck: a Node test, not part of the console's build
/**
 * Self-test for Media Drop's pure parts (web/core.ts): names, kinds, how sizes read, the file list, and the upload
 * queue against a stand-in server that drops connections, refuses pieces at the wrong place and forgets uploads, and
 * the Voice Cut tool against a stand-in server (listen once, re-plan on a moved choice, cut, stop, fail, forget), and
 * the tools (web/tools.ts): which files a tool takes, its settings, the Run tool menu items and the Tools tab's store,
 * including that a tool whose plugin was uninstalled is gone from the menu and the tab.
 * Run: node --experimental-strip-types apps/console-web/plugins/media-drop/test.mts   (or npx -y tsx …)
 */
import {
  DEFAULTS, KEYS, MAX_ATTEMPTS, canPreview, cleanFolder, cleanName, createUploader, filterFiles, folderChoices, formatBytes, formatDuration, formatWhen,
  isRetryable, kindCounts, kindOf, nextRange, percent, progressLine, readRefusal, readSettings, retryDelayMs, slug, smoothSpeed, sortFiles, splitPath,
  startable, totals, uploadKey,
  choiceNamed, clampChoice, createVoiceCut, planSummary, readVoiceCutDefaults, sectionLabel, sectionSpan, thresholdFromSensitivity, toOptions, voiceCutBusy, voiceCuttable,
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
{ // a 2 GB file (past 2^31 bytes) in the 8 MB pieces the real server asks for, with a drop past the first gigabyte
  const MB = 1024 * 1024; const BIG = 2 * 1024 * MB + 4321; const PIECE = 8 * MB;
  const s = server(PIECE); const { u, finished } = make(s);
  const ranges: [number, number][] = [];
  // a stand-in file: nothing is held in memory, a slice only knows its length (what the queue and the server count)
  const file = { size: BIG, slice: (a: number, z: number) => { ranges.push([a, z]); return { length: z - a }; } };
  const dropAt = 130 * PIECE;
  s.faults.push((op, _uid, offset) => (op === 'send' && offset === dropAt ? Object.assign(err(0, 'The connection dropped.'), { half: true }) : null));
  u.add([{ file: file as never, folder: 'inbox', name: 'two gigabytes.mkv' }]);
  for (let i = 0; i < 20000 && u.busy(); i++) await new Promise((r) => setTimeout(r, 1));
  const row = u.list()[0];
  eq([row.state, row.sent, row.size, finished], ['done', BIG, BIG, ['two gigabytes.mkv']], 'a 2 GB file ends done with every byte counted');
  const sends = s.log.filter((l) => l.startsWith('send'));
  eq([sends.length, sends[0], sends.at(-1)], [Math.ceil(BIG / PIECE), `send 0+${PIECE}`, `send ${BIG - PIECE / 2 - 4321}+${PIECE / 2 + 4321}`], 'in 8 MB pieces, the last one ending past 2^31 bytes');
  const resumed = ranges.findIndex(([a]) => a === dropAt + PIECE / 2);
  check(resumed > 0 && ranges[resumed - 1][0] === dropAt && dropAt > 2 ** 30 && s.log.includes(`status inbox/two gigabytes.mkv:${BIG}`), 'a drop past the first gigabyte carries on from the byte the server has, not from the start');
  let at = 0; let whole = true;
  for (const [a, z] of ranges) { if (a !== at || z <= a || z > BIG) whole = false; at = a === dropAt ? dropAt + PIECE / 2 : z; }
  check(whole && at === BIG, 'every byte is sent once and in order (but the half piece the drop lost on the way)');
  eq([percent(row), percent({ sent: 2 ** 31, size: BIG, state: 'sending' }) < 100, nextRange(2 ** 31, BIG, PIECE)], [100, true, { start: 2 ** 31, end: BIG }], 'progress and ranges read right past 2^31');
  check(/^2(\.0+)? GB$/.test(formatBytes(BIG)), `and its size reads as 2 GB (${formatBytes(BIG)})`);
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

// ---------- Voice Cut ----------
eq(readVoiceCutDefaults(() => undefined), { buffer: 10, mergeGap: 10, sensitivity: 50 }, 'Voice Cut starts from buffer 10 s, merge gap 10 s, sensitivity 50%');
eq(readVoiceCutDefaults((k) => ({ [KEYS.buffer]: 500, [KEYS.mergeGap]: '4', [KEYS.sensitivity]: 'loud' })[k]), { buffer: 60, mergeGap: 4, sensitivity: 50 }, 'saved Voice Cut defaults are read and held to their ranges');
eq([clampChoice('buffer', -3, 10), clampChoice('mergeGap', 12.4, 10), clampChoice('sensitivity', 62, 50), clampChoice('sensitivity', 100, 50), clampChoice('buffer', '', 7)], [0, 12, 60, 95, 7], 'a choice is held to its range and step');
eq([thresholdFromSensitivity(50), thresholdFromSensitivity(60), thresholdFromSensitivity(95), thresholdFromSensitivity(5)], [0.5, 0.4, 0.05, 0.95], 'higher sensitivity is a lower threshold');
eq(toOptions({ buffer: 10, mergeGap: 10, sensitivity: 60 }), { buffer: 10, mergeGap: 10, threshold: 0.4 }, 'the choices as the server takes them');
eq([choiceNamed('buffer'), choiceNamed('merge-gap'), choiceNamed('Merge Gap'), choiceNamed('gap'), choiceNamed('sensitivity'), choiceNamed('volume')], ['buffer', 'mergeGap', 'mergeGap', 'mergeGap', 'sensitivity', null], 'a choice by the name a command gives it');
eq([voiceCuttable('video/mp4', 'a.mp4'), voiceCuttable('', 'memo.opus'), voiceCuttable('image/png', 'a.png'), voiceCuttable('application/pdf', 'a.pdf')], [true, true, false, false], 'only clips with sound can be voice-cut');
eq([sectionLabel(0, [3, 9]), sectionLabel(11, [3600, 3725])], ['1. 0:03 – 0:09', '12. 1:00:00 – 1:02:05'], 'a section reads as its number and its times');
eq(planSummary({ duration: 60, hits: [], segments: [[3, 9], [18, 23]], kept: 11, cut: 49 }), { title: '2 sections found', detail: 'Keeps 0:11 of 1:00, cuts 0:49.' }, 'what was found, kept and cut');
eq(planSummary({ duration: 60, hits: [], segments: [], kept: 0, cut: 60 }).title, 'No voice found', 'nothing found says so');
eq([sectionSpan([15, 30], 60), sectionSpan([50, 70], 60), sectionSpan([1, 2], 0)], [{ left: 25, width: 25 }, { left: 83.33333333333334, width: 16.666666666666657 }, { left: 0, width: 0 }], 'a section sits on the clip\'s bar by its share, never past the end');
eq([voiceCutBusy(null), voiceCutBusy({ phase: 'queued' }), voiceCutBusy({ phase: 'cutting' }), voiceCutBusy({ phase: 'done' })], [false, true, true, false], 'a job is busy until it is done, stopped or failed');

/** A stand-in Voice Cut server: a scan takes two polls, a cut three; it keeps what it heard per clip. */
function vcServer() {
  const s = {
    log: [] as string[], heard: new Set<string>(), jobs: new Map<string, any>(), ready: true, stopOn: '', fail: '',
    plan(o: any) { const end = 20 + o.buffer; return { duration: 60, hits: [[10, 20]], segments: o.threshold > 0.9 ? [] : [[Math.max(0, 10 - o.buffer), end]], kept: end - Math.max(0, 10 - o.buffer), cut: 0 }; },
    server: {
      status: async () => ({ ready: s.ready, need: s.ready ? [] : ['ffmpeg'], canGet: !s.ready }),
      setup: async () => { s.log.push('setup'); s.ready = true; return { ready: true, need: [], canGet: false }; },
      scan: async (folder: string, name: string, o: any) => s.begin('scan', folder, name, o, 2),
      cut: async (folder: string, name: string, o: any) => s.begin('cut', folder, name, o, 3),
      plan: async (folder: string, name: string, o: any) => { s.log.push(`plan ${name} ${o.buffer}/${o.mergeGap}/${o.threshold}`); if (!s.heard.has(`${folder}/${name}`)) throw new Error('Listen to the clip first.'); return s.plan(o); },
      job: async (id: string) => {
        const j = s.jobs.get(id);
        if (!j) throw new Error('No such Voice Cut job.');
        if (j.stopped) return { ...j.view, phase: 'cancelled', message: 'Stopped' };
        if (--j.left > 0) return { ...j.view, phase: j.view.kind === 'cut' && j.left === 1 ? 'cutting' : 'scanning', progress: 0.5 };
        if (s.fail) return { ...j.view, phase: 'error', message: s.fail, error: s.fail };
        s.heard.add(`${j.view.folder}/${j.view.name}`);
        const plan = s.plan(j.o);
        return { ...j.view, phase: 'done', progress: 1, plan, ...(j.view.kind === 'cut' ? { file: { folder: j.view.folder, name: j.view.name.replace(/\.\w+$/, '_cut.mp4'), size: 9, modified: '', type: 'video/mp4', path: `/data/${j.view.folder}/x_cut.mp4` } } : {}) };
      },
      stop: async (id: string) => { s.log.push(`stop ${id}`); s.jobs.get(id).stopped = true; },
    },
    begin(kind: string, folder: string, name: string, o: any, left: number) {
      if (!s.ready) throw new Error('Voice Cut needs ffmpeg.');
      const id = `j${s.jobs.size + 1}`;
      s.log.push(`${kind} ${folder}/${name} ${o.buffer}/${o.mergeGap}/${o.threshold}`);
      const view = { id, kind, folder, name, phase: 'queued', progress: 0, message: 'Waiting its turn' };
      s.jobs.set(id, { view, o, left, stopped: false });
      return view;
    },
  };
  return s;
}
const tick = () => new Promise<void>((r) => setImmediate(r));
const makeVc = (s: ReturnType<typeof vcServer>) => { const saved: any[] = []; return { saved, t: createVoiceCut({ server: s.server as any, onSaved: (f) => saved.push(f), sleep: tick, pollMs: 0, replanMs: 0 }) }; };
const idle = async (n = 12) => { for (let i = 0; i < n; i++) await tick(); };

{ // open, pick, preview, move a choice, cut
  const s = vcServer(); const { t, saved } = makeVc(s);
  eq([t.get().open, t.get().choices], [false, { buffer: 10, mergeGap: 10, sensitivity: 50 }], 'the tool starts closed, on the defaults');
  t.show('clips/talk.mp4');
  eq([t.get().open, t.get().clip], [true, 'clips/talk.mp4'], 'opening with a clip picks it');
  await t.check();
  eq(t.get().status?.ready, true, 'it asks the server what it has');
  await t.preview();
  eq([s.log, t.get().job?.phase, t.get().plan?.segments, t.busy()], [['scan clips/talk.mp4 10/10/0.5'], 'done', [[0, 30]], false], 'Find voice listens once and lists the sections');
  t.set('buffer', 2); t.set('buffer', 3); await idle();
  eq([s.log.slice(1), t.get().plan?.segments, t.get().moved], [['plan talk.mp4 3/10/0.5'], [[7, 23]], true], 'moving a choice asks only for the plan again, once for the last value');
  t.set('sensitivity', 60); await idle();
  eq(t.get().choices, { buffer: 3, mergeGap: 10, sensitivity: 60 }, 'each choice is kept for this run');
  check(t.playSection(1) && t.get().play?.section === 1 && !t.playSection(2), 'a found section can be played; one that is not there can\'t');
  await t.run();
  eq([s.log.at(-1), t.get().job?.phase, t.get().saved?.name, saved.map((f) => f.name)], ['cut clips/talk.mp4 3/10/0.4', 'done', 'talk_cut.mp4', ['talk_cut.mp4']], 'Cut and join runs with the choices and the joined file comes back');
  t.reset(); await idle();
  eq([t.get().choices, t.get().moved], [{ buffer: 10, mergeGap: 10, sensitivity: 50 }, false], 'reset puts the defaults back');
  t.setDefaults({ buffer: 5, mergeGap: 8, sensitivity: 70 }); await idle();
  eq([t.get().choices, s.log.at(-1)], [{ buffer: 5, mergeGap: 8, sensitivity: 70 }, 'plan talk.mp4 5/8/0.3'], 'new defaults from Settings are followed by choices nobody moved');
  t.setClip('clips/other.mov');
  eq([t.get().plan, t.get().saved, t.get().play], [null, null, null], 'another clip forgets the old sections');
  t.close();
  eq([t.get().open, t.get().clip], [false, 'clips/other.mov'], 'closing keeps the clip for next time');
}
{ // nothing picked, missing tools, a stop, a failure, a server that forgot
  const s = vcServer(); s.ready = false; const { t } = makeVc(s);
  await t.preview();
  eq([t.get().error, s.log], ['Pick a clip first.', []], 'without a clip nothing is sent');
  t.show('clips/a.mp4'); await t.check(); await t.preview();
  eq([t.get().status?.canGet, t.get().error], [true, 'Voice Cut needs ffmpeg.'], 'a server without its tools says what it needs');
  await t.setup();
  eq([t.get().status?.ready, t.get().getting, t.get().error, s.log], [true, false, '', ['setup']], 'Get what\'s missing fetches it');
  const run = t.run(); await tick(); await tick();
  check(t.busy(), 'a cut is busy while it runs');
  await t.run();
  eq(s.log.filter((l) => l.startsWith('cut')).length, 1, 'a second start while busy does nothing');
  await t.stop(); await run;
  eq([t.get().job?.phase, t.get().saved], ['cancelled', null], 'Stop ends the job, nothing is saved');
  s.fail = 'No voice found: raise the sensitivity and try again.';
  await t.run();
  eq([t.get().job?.phase, t.get().error], ['error', s.fail], 'a failed job says why in plain words');
  s.fail = ''; await t.preview(); s.heard.clear();
  t.set('mergeGap', 30); await idle();
  eq(t.get().plan, null, 'when the server no longer has what it heard, the sections are dropped until Find voice runs again');
}

// what a command names (voice, REST, MCP)
{
  const { kindNamed, sortNamed, uploadsNamed, uploadCan } = await import('./web/core.ts');
  eq([kindNamed('Videos'), kindNamed('pictures'), kindNamed('recordings'), kindNamed('other files'), kindNamed(''), kindNamed('everything'), kindNamed('cats')], ['video', 'image', 'audio', 'other', '', '', null], 'Show by the words someone says');
  eq([sortNamed('Newest first'), sortNamed('largest'), sortNamed('biggest'), sortNamed('name'), sortNamed('colour')], ['newest', 'largest', 'largest', 'name', null], 'Order by its value or its label');
  const ups = [{ key: 'inbox/a.mp4:10', folder: 'inbox', name: 'a.mp4', state: 'sending' }, { key: 'clips/a.mp4:20', folder: 'clips', name: 'a.mp4', state: 'paused' }, { key: 'inbox/b.mov:5', folder: 'inbox', name: 'b.mov', state: 'done' }] as never[];
  eq([uploadsNamed(ups, 'A.MP4').length, uploadsNamed(ups, 'clips/a.mp4').length, uploadsNamed(ups, 'inbox-b-mov-5').length, uploadsNamed(ups, '').length, uploadsNamed(ups, 'c.mp4').length], [2, 1, 1, 0, 0], 'an upload by name, by folder/name or by the id in its buttons');
  eq(['pause', 'resume', 'cancel'].map((v) => ups.map((u) => uploadCan(u, v as never))), [[true, false, false], [false, true, false], [true, true, false]], 'a command can do to an upload what its row offers');
}

// tools (web/tools.ts): which files a tool takes, its settings, the Run tool menu, and the store behind the Tools tab
{
  const { acceptsLabel, cleanValue, createTools, defaultsOf, jobSummary, outputLabel, runToolItems, settingNamed, takes, toolNamed, toolsFor, valueLabel } = await import('./web/tools.ts');
  const tool = (id: string, name: string, accepts: string[], extra = {}) => ({ id, name, description: `${name} does it.`, icon: 'cut', accepts, settings: [], outputs: { kind: 'file', description: '' }, opens: '', owner: 'media-drop', runs: true, ...extra });
  const cut = tool('voice-cut', 'Voice Cut', ['video/*', 'audio/*', '.mkv'], { opens: 'mediadrop.voice-cut', settings: [
    { key: 'buffer', label: 'Buffer before and after', kind: 'number', default: 10, min: 0, max: 300, step: 1, unit: ' s' },
    { key: 'mode', label: 'Mode', kind: 'choice', default: 'fast', options: [{ value: 'fast', label: 'Fast' }, { value: 'best', label: 'Best quality' }] },
    { key: 'keep', label: 'Keep the sound', kind: 'toggle', default: true },
    { key: 'note', label: 'Note', kind: 'text', default: '' }] });
  const hash = tool('hash', 'Checksum', ['*'], { owner: 'other-plugin', outputs: { kind: 'text', description: '' } });
  const shout = tool('shout', 'Shout', ['text/plain'], { owner: 'other-plugin' });
  const all = [cut, hash, shout];
  const f = (name: string, type: string, folder = 'clips') => ({ folder, name, type, size: 1, modified: '', path: `/x/${folder}/${name}` });
  eq([takes(cut, f('a.mp4', 'video/mp4')), takes(cut, f('A.MKV', 'application/octet-stream')), takes(cut, f('a.pdf', 'application/pdf')), takes(shout, f('a.txt', 'text/plain')), takes(shout, f('a.md', 'text/markdown')), takes(hash, f('x', ''))],
    [true, true, false, true, false, true], 'a tool takes a file by its type, by its ending, or any file');
  eq([toolsFor(all, f('a.mp4', 'video/mp4')).map((t) => t.id), toolsFor(all, f('a.txt', 'text/plain')).map((t) => t.id)], [['voice-cut', 'hash'], ['hash', 'shout']], 'the tools that take a file, in the list\'s order');
  eq(runToolItems(all, f('a.mp4', 'video/mp4')), [
    { id: 'media-drop-file-tool-voice-cut', label: 'Voice Cut…', icon: 'cut', action: 'mediadrop.tool:voice-cut:clips/a.mp4' },
    { id: 'media-drop-file-tool-hash', label: 'Checksum', icon: 'cut', action: 'mediadrop.tool-run:hash:clips/a.mp4' }], 'Run tool lists them: one with settings or its own screen opens ready (…), one with neither runs at once');
  eq([runToolItems(all.filter((t) => t.owner !== 'other-plugin'), f('a.txt', 'text/plain')), runToolItems([], f('a.mp4', 'video/mp4'))], [[], []], 'a tool whose plugin is gone is not in the menu; no tool for a file = no items');
  eq([acceptsLabel(cut), acceptsLabel(hash), outputLabel(hash), outputLabel({ outputs: { kind: 'file', description: 'A cut clip.' } })], ['videos, recordings, .mkv', 'any file', 'Text.', 'A cut clip.'], 'what a tool takes and makes, in words');
  eq([toolNamed(all, 'voice-cut')?.id, toolNamed(all, 'Voice Cut')?.id, toolNamed(all, 'voicecut')?.id, toolNamed(all, 'checksum')?.id, toolNamed(all, 'nope'), toolNamed(all, '')], ['voice-cut', 'voice-cut', 'voice-cut', 'hash', null, null], 'a tool by its id or its name, however it is typed');
  eq([settingNamed(cut, 'buffer')?.key, settingNamed(cut, 'Keep the sound')?.key, settingNamed(cut, 'nope')], ['buffer', 'keep', null], 'a setting by its key or its label');
  const [buffer, mode, keep, note] = cut.settings;
  eq([cleanValue(buffer, '25'), cleanValue(buffer, 301), cleanValue(buffer, 'lots'), cleanValue(buffer, '')], [{ value: 25 }, { error: 'Buffer before and after goes from 0 to 300.' }, { error: 'Buffer before and after takes a number.' }, { error: 'Buffer before and after takes a number.' }], 'a number setting is read and kept in range');
  eq([cleanValue(mode, 'best'), cleanValue(mode, 'Best quality'), cleanValue(mode, 'slow')], [{ value: 'best' }, { value: 'best' }, { error: 'Mode is one of: Fast, Best quality.' }], 'a choice by its value or its label');
  eq([cleanValue(keep, 'off'), cleanValue(keep, true), cleanValue(keep, 'maybe'), cleanValue(note, 7)], [{ value: false }, { value: true }, { error: 'Keep the sound is on or off.' }, { value: '7' }], 'a toggle is on or off; text is taken as it is');
  eq([defaultsOf(cut), valueLabel(buffer, 10), valueLabel(mode, 'best'), valueLabel(keep, false)], [{ buffer: 10, mode: 'fast', keep: true, note: '' }, '10 s', 'Best quality', 'Off'], 'defaults, and how values read');

  // the store against a stand-in server
  const server = { tools: all, log: [] as string[], jobs: new Map(), fail: '',
    list: async () => server.tools,
    run: async (id: string, folder: string, name: string, settings: unknown) => { server.log.push(`run ${id} ${folder}/${name} ${JSON.stringify(settings)}`); const j = { id: 'j1', tool: id, toolName: all.find((t) => t.id === id)!.name, folder, name, phase: 'running', progress: 0.2, message: 'Working' }; server.jobs.set('j1', j); return j; },
    job: async (id: string) => { const j = server.jobs.get(id); return server.fail ? { ...j, phase: 'error', error: server.fail, message: server.fail } : { ...j, phase: 'done', progress: 1, message: 'Saved a_cut.mp4', files: [f('a_cut.mp4', 'video/mp4')] }; },
    stop: async (id: string) => { server.log.push(`stop ${id}`); return { stopping: true }; } };
  const saved: string[] = [];
  const t = createTools({ server, onSaved: (files) => saved.push(...files.map((x) => x.name)), sleep: async () => {}, pollMs: 0 });
  eq([t.get().tab, t.get().loaded, t.get().tool], ['files', false, ''], 'the store starts on the Files tab with nothing read');
  await t.load();
  eq([t.get().loaded, t.get().tools.length, t.get().tool, t.get().values.buffer, t.get().moved], [true, 3, 'voice-cut', 10, false], 'the list is read; the first tool is picked with its defaults');
  await t.run();
  eq([t.get().error, server.log], ['Pick a file first.', []], 'without a file nothing is sent');
  t.show('voice-cut', 'clips/a.mp4');
  eq([t.get().tab, t.get().file], ['tools', 'clips/a.mp4'], 'showing a tool with a file opens the Tools tab with both picked');
  eq([t.set('buffer', '25'), t.set('buffer', 999), t.set('nope', 1), t.get().values.buffer, t.get().moved], ['', 'Buffer before and after goes from 0 to 300.', 'Pick a tool first.', 25, true], 'a setting moves when its value can be taken, and says why when not');
  t.pick('hash'); t.pick('voice-cut');
  eq([t.get().values.buffer, t.get().moved], [25, true], 'another tool and back keeps what was moved');
  t.reset();
  eq([t.get().values.buffer, t.get().moved], [10, false], 'defaults puts it back');
  t.set('buffer', 5);
  await t.run();
  eq([server.log.at(-1), t.get().job?.phase, t.get().job?.files?.[0]?.name, saved, jobSummary(t.get().job!)], ['run voice-cut clips/a.mp4 {"buffer":5,"mode":"fast","keep":true,"note":""}', 'done', 'a_cut.mp4', ['a_cut.mp4'], 'Voice Cut saved a_cut.mp4 in clips.'], 'a run sends the tool, the file and this run\'s settings, follows the job and says what it made');
  server.fail = 'No voice found.';
  await t.run();
  eq([t.get().job?.phase, t.get().error], ['error', 'No voice found.'], 'a failed job says why in plain words');
  server.fail = '';
  // the plugin that added two of the tools is uninstalled: the next read drops them, and the picked one with them
  t.pick('shout'); t.set('nope', 1);
  server.tools = all.filter((x) => x.owner !== 'other-plugin');
  await t.load();
  eq([t.get().tools.map((x) => x.id), t.get().tool], [['voice-cut'], 'voice-cut'], 'when a plugin is uninstalled its tools are gone on the next read, and a picked one is let go of');
  server.tools = [];
  await t.load();
  eq([t.get().tools, t.get().tool, t.get().values], [[], '', {}], 'no tools at all leaves nothing picked');
  t.setTab('files'); t.setTab('nope' as never);
  eq(t.get().tab, 'files', 'only the page\'s own tabs can show');
}

console.log(`media-drop core: ${ok} checks passed`);
