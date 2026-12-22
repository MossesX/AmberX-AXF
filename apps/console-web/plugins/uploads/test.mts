// @ts-nocheck: a Node test, not part of the console's build
/**
 * Media Drop self-test (web part): the pure core (kinds, sizes, chunk plan, queue totals, names) and the app-menu asset
 * (only Media Drop's own actions, every one registered). Run: npx -y tsx apps/console-web/plugins/uploads/test.mts
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { CHUNK_MAX, CHUNK_MIN, cameraName, formatClock, sensitivityFromThreshold, thresholdFromSensitivity, voiceCuttable, chunkSize, crumbs, formatBytes, formatEta, mediaKind, newItem, nextChunk, percent, queueTotals, safeName, smoothSpeed } from './web/core.ts';

const here = dirname(fileURLToPath(import.meta.url));
let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log(`ok ${n} ${name}`); };

t('media kinds by type, then by extension', () => {
  assert.equal(mediaKind('image/jpeg'), 'image');
  assert.equal(mediaKind('video/mp4'), 'video');
  assert.equal(mediaKind('audio/mpeg'), 'audio');
  assert.equal(mediaKind('', 'clip.MOV'), 'video');
  assert.equal(mediaKind('application/octet-stream', 'voice.m4a'), 'audio');
  assert.equal(mediaKind('', 'notes.txt'), 'other');
  assert.equal(mediaKind('', 'mp4'), 'other');
});

t('sizes and times read plainly', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 ** 3), '5 GB');
  assert.equal(formatBytes(150 * 1024 ** 2), '150 MB');
  assert.equal(formatBytes(-1), '—');
  assert.equal(formatEta(45), '45 s');
  assert.equal(formatEta(180), '3 min');
  assert.equal(formatEta(3900), '1 h 5 min');
  assert.equal(formatEta(NaN), '');
});

t('chunk size grows with the file and never passes the server limit', () => {
  assert.equal(chunkSize(10 * 1024 ** 2), CHUNK_MIN);
  assert.equal(chunkSize(1024 ** 3), 16 * 1024 ** 2);
  assert.equal(chunkSize(6 * 1024 ** 3), CHUNK_MAX);
  assert.equal(chunkSize(6 * 1024 ** 3, 4 * 1024 ** 2), 4 * 1024 ** 2);
});

t('the chunk plan covers the file exactly once from any resume offset', () => {
  const size = 100, chunk = 30;
  for (const start of [0, 17, 60, 99]) {
    let off = start, sent = 0;
    for (let c = nextChunk(off, size, chunk); c; c = nextChunk(off, size, chunk)) { assert.equal(c[0], off); sent += c[1] - c[0]; off = c[1]; }
    assert.equal(off, size);
    assert.equal(sent, size - start);
  }
  assert.equal(nextChunk(100, 100, 30), null);
});

t('a 2 GB file: 16 MB chunks, every byte past 2^31 covered once, resumed from a dropped chunk at an odd offset', () => {
  const size = 2 * 1024 ** 3 + 12_345;
  const chunk = chunkSize(size, 256 * 1024 ** 2);
  assert.equal(chunk, 16 * 1024 ** 2);
  const plan = (from: number) => { const out: [number, number][] = []; for (let c = nextChunk(from, size, chunk); c; c = nextChunk(c[1], size, chunk)) out.push(c); return out; };
  const full = plan(0);
  assert.equal(full.length, Math.ceil(size / chunk));
  assert.deepEqual(full.at(-1), [128 * chunk, size]);
  assert.ok(full.every(([a, b], i) => Number.isSafeInteger(a) && b - a <= chunk && (i === 0 || a === full[i - 1][1])));
  // the connection dropped 5 MB into the chunk at 1 GiB; the server kept 5_066_374 bytes of it and says so
  const kept = 1024 ** 3 + 5_066_374;
  const rest = plan(kept);
  assert.equal(rest[0][0], kept);
  assert.equal(rest.reduce((n, [a, b]) => n + b - a, 0), size - kept);
  assert.equal(rest.at(-1)![1], size);
  assert.equal(formatBytes(size), '2 GB');
});

t('queue totals and percent', () => {
  const a = { ...newItem('a', { name: 'a.mp4', size: 100, type: 'video/mp4' }, ''), sent: 50, phase: 'sending' as const, speed: 10 };
  const b = { ...newItem('b', { name: 'b.jpg', size: 10, type: 'image/jpeg' }, ''), sent: 10, phase: 'done' as const };
  const c = { ...newItem('c', { name: 'c.txt', size: 40, type: '' }, ''), phase: 'error' as const };
  const q = queueTotals([a, b, c]);
  assert.deepEqual({ sent: q.sent, size: q.size, active: q.active, done: q.done, failed: q.failed, speed: q.speed }, { sent: 50, size: 140, active: 1, done: 1, failed: 1, speed: 10 });
  assert.equal(q.eta, 9);
  assert.equal(percent(a), 50);
  assert.equal(percent({ sent: 0, size: 0 }), 100);
  assert.ok(smoothSpeed(0, 1000, 1000) === 1000 && smoothSpeed(1000, 2000, 1000) === 1300);
});

t('names the server accepts; camera shots get a stamp', () => {
  assert.equal(safeName('a/b\\c.txt'), 'a_b_c.txt');
  assert.equal(safeName('..hidden'), 'hidden');
  assert.equal(safeName('   '), 'file');
  assert.ok(new TextEncoder().encode(safeName('é'.repeat(300))).length <= 255);
  assert.equal(cameraName('image.jpg', new Date(2026, 11, 15, 9, 5, 7)), 'image 2026-12-15 09-05-07.jpg');
  assert.equal(cameraName('IMG_0042.HEIC', new Date()), 'IMG_0042.HEIC');
  assert.deepEqual(crumbs('a/b'), [{ name: 'a', path: 'a' }, { name: 'b', path: 'a/b' }]);
  assert.deepEqual(crumbs(''), []);
});

t('the standalone app menu holds only Media Drop actions, each one registered', () => {
  const menu = JSON.parse(readFileSync(join(here, 'assets/app-menu/default-media-drop-appmenu.json'), 'utf8'));
  assert.equal(menu.type, 'app-menu');
  const actions: string[] = [];
  const walk = (items: { action?: string; items?: unknown[] }[]) => { for (const i of items) { if (i.action) actions.push(i.action); if (i.items) walk(i.items as never); } };
  for (const m of menu.data.menus) walk(m.items);
  assert.ok(actions.length > 0);
  const src = readFileSync(join(here, 'web/actions.ts'), 'utf8');
  for (const a of actions) {
    assert.match(a, /^media-drop\./, `${a} is not a Media Drop action`);
    const id = a.slice('media-drop.'.length);
    assert.ok(src.includes(`'${id}'`), `media-drop.${id} is never registered`);
  }
});

t('the page entry exists and only plugin pages are .page.html', () => {
  const pages = readdirSync(join(here, 'web')).filter((f) => f.endsWith('.page.html'));
  assert.deepEqual(pages, ['media-drop.page.html']);
  assert.match(readFileSync(join(here, 'web/media-drop.page.html'), 'utf8'), /src="\.\/standalone\.tsx"/);
});

t('Voice Cut helpers: clock times, sensitivity ↔ threshold, which files can be cut', () => {
  assert.equal(formatClock(7.9), '0:07');
  assert.equal(formatClock(725), '12:05');
  assert.equal(formatClock(3725), '1:02:05');
  assert.equal(thresholdFromSensitivity(60), 0.4);
  assert.equal(sensitivityFromThreshold(0.4), 60);
  assert.equal(thresholdFromSensitivity(100), 0.05);
  assert.equal(thresholdFromSensitivity(0), 0.95);
  assert.ok(voiceCuttable('video/mp4', 'a.mp4') && voiceCuttable('', 'memo.m4a') && !voiceCuttable('image/png', 'a.png'));
});

t('every Voice Cut button and menu item is a registered command', () => {
  const src = readFileSync(join(here, 'web/actions.ts'), 'utf8');
  for (const id of ['voice-cut', 'voice-cut-preview', 'voice-cut-run', 'voice-cut-stop', 'voice-cut-close']) assert.ok(src.includes(`'media-drop.${id}'`), `media-drop.${id} is not registered`);
  const bar = JSON.parse(readFileSync(join(here, 'assets/toolbar/media-drop.json'), 'utf8'));
  assert.ok(bar.data.groups.some((g) => g.items.some((i) => i.action === 'handler:media-drop.voice-cut')));
});

t('every button, field and control on the page is a command, and the page handles each one', () => {
  const acts = readFileSync(join(here, 'web/actions.ts'), 'utf8');
  const page = readFileSync(join(here, 'web/MediaDrop.tsx'), 'utf8') + readFileSync(join(here, 'web/VoiceCut.tsx'), 'utf8');
  const union = acts.slice(acts.indexOf('export type MediaDropCommand'), acts.indexOf('/** What MEDIA_DROP_EVENT carries'));
  const cmds = [...union.matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
  assert.ok(cmds.length >= 36, `only ${cmds.length} commands`);
  for (const c of cmds) {
    assert.ok(acts.includes(`on('media-drop.${c}', '${c}'`), `media-drop.${c} is not registered`);
    assert.ok(page.includes(`case '${c}'`) || page.includes(`cmd === '${c}'`), `no handler for ${c}`);
  }
  // every file card, upload row, folder and Voice Cut control has its command
  for (const c of ['folder', 'make-folder', 'remove-folder', 'preview', 'preview-close', 'download', 'copy-path', 'rename', 'rename-save', 'delete',
    'upload-pause', 'upload-resume', 'upload-keep-both', 'upload-replace', 'upload-cancel', 'discard',
    'voice-cut-clip', 'voice-cut-set', 'voice-cut-reset', 'voice-cut-get-model', 'voice-cut-play']) assert.ok(cmds.includes(c), `${c} missing`);
  // what changes or removes something on the VPS says so to remote callers
  for (const c of ['delete', 'remove-folder', 'upload-replace', 'discard']) assert.match(acts, new RegExp(`on\\('media-drop\\.${c}'[^\\n]*effect: 'destructive'`));
});

console.log(`uploads web: ${n} passed`);
