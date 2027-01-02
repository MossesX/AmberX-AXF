/**
 * X Gallery upload queue and screen (upload.ts), with a fake upload function.
 *
 *   npx -y tsx apps/devconsole/plugins/xgallery/upload.test.ts
 *
 * Fails when:
 *   - many files picked at once are not each a row of their own, or the selection and Take it out do not work
 *   - more than `concurrency` files are sent at a time
 *   - progress is not shown for each file, or a file is 100 % before the gallery has it
 *   - a failed file has no Try again, Try again sends more than that file, or a done file is sent again
 *   - a new album is not made once by name, or nothing says why when no album is chosen
 *   - the screen is not valid page@1 blocks, a press has no address, or the album is not a framework drop-down
 *   - closing stops what is going and keeps what is done
 *   - the screen does not say what the upload is doing: making the album, which file goes to which album and how far,
 *     what it did
 */
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { CONCURRENCY_DEFAULT, NEW_ALBUM, createUploadQueue, doingOf, uploadBlocks, type UploadSource } from './upload';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}` : ''}`);
};
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A fake gallery: each send waits until the test lets it go, reports progress, and can be made to fail. */
function fakeGallery() {
  const sends: Array<{ name: string; album: string }> = [];
  const open = new Map<string, { progress: (s: number, t: number) => void; ok: () => void; no: (e: Error) => void; size: number }>();
  let running = 0;
  let most = 0;
  const failNext = new Set<string>();
  const upload = (file: UploadSource, album: string, progress: (s: number, t: number) => void, signal: AbortSignal) => new Promise<unknown>((ok, no) => {
    sends.push({ name: file.name, album });
    running++; most = Math.max(most, running);
    const end = () => { running--; open.delete(file.name); };
    signal.addEventListener('abort', () => { end(); no(new Error('aborted')); });
    open.set(file.name, {
      progress, size: file.size,
      ok: () => { end(); ok({ id: `m-${file.name}` }); },
      no: (e) => { end(); no(e); },
    });
  });
  /** Lets every open send report half, then finish (or fail when its name is in failNext). */
  const flush = async () => {
    await tick();
    for (const [name, s] of [...open]) {
      s.progress(Math.floor(s.size / 2), s.size);
      if (failNext.has(name)) { failNext.delete(name); s.no(new Error('The gallery did not answer.')); } else s.ok();
    }
    await tick();
  };
  return { upload, sends, open, failNext, flush, most: () => most };
}

async function main() {
  const g = fakeGallery();
  const albums = [{ id: 'a1', title: 'Summer' }, { id: 'a2', title: 'Dogs' }];
  const made: string[] = [];
  const done: any[] = [];
  let closed = 0;
  let draws = 0;
  const q = createUploadQueue({
    albums, upload: g.upload,
    createAlbum: async (title) => { made.push(title); return { id: `new-${made.length}`, title }; },
    onDone: (s) => done.push(s), onClose: () => { closed++; }, onChange: () => { draws++; },
  });

  /* ── nothing picked yet ── */
  let blocks = uploadBlocks(q.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery' });
  const doc = (b: any[]) => ({ kind: 'page', screen: 'xgallery', title: 'X Gallery', address: 'view:amberx-desktop/panel:xgallery', blocks: b });
  check('the empty screen is valid page@1', pageProblems(doc(blocks)).length === 0, pageProblems(doc(blocks)));
  const emptyGrid = JSON.stringify(blocks);
  check('the empty screen says what to do and offers the picker', /No files picked yet/.test(emptyGrid) && /Pick photos and videos/.test(emptyGrid));
  check('Upload says why it cannot be pressed yet', /Pick the photos and videos first/.test(emptyGrid));
  check('nothing sent yet: no doing line (the empty state says how to pick)', doingOf(q.view()) === null && !blocks[0].blocks.some((b: any) => b.id === 'upload-doing'));

  /* ── many picked at once, from a phone (a video with no type) ── */
  const picked: UploadSource[] = [
    { name: 'IMG_0001.jpg', size: 2_000_000, type: 'image/jpeg' },
    { name: 'IMG_0002.heic', size: 3_000_000, type: '' },
    { name: 'VID_0003.mp4', size: 40_000_000, type: 'video/mp4' },
    { name: 'VID_0004.mov', size: 60_000_000, type: '' },
    { name: 'IMG_0005.png', size: 1_000_000, type: 'image/png' },
    { name: 'IMG_0006.jpg', size: 1_500_000, type: 'image/jpeg' },
    { name: 'notes.pdf', size: 10_000, type: 'application/pdf' },
  ];
  const added = q.add(picked);
  check('seven files picked at once are seven rows', added.length === 7 && q.view().items.length === 7);
  check('photos and videos are told apart, a typeless phone video included', added[1].kind === 'image' && added[3].kind === 'video' && added[2].kind === 'video');
  check('a file that is not a photo or video is not selected and says why', !added[6].selected && /Not a photo or a video/.test(added[6].error));
  check('the photos and videos are selected to start with', q.view().counts.selected === 6);

  /* ── select which go, take one out ── */
  check('one can be left out', q.select(added[5].id, false) && !q.view().items[5].selected && q.view().counts.selected === 5);
  check('one can be taken out', q.remove(added[6].id) && q.view().items.length === 6);
  q.selectAll(false);
  check('Select none leaves nothing selected', q.view().counts.selected === 0);
  q.selectAll(true);
  q.select(added[5].id, false);
  check('Select all, then one left out again', q.view().counts.selected === 5);

  /* ── the album: a framework drop-down, a new one by name ── */
  blocks = uploadBlocks(q.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery' });
  const form = blocks[0].blocks.find((b: any) => b.kind === 'form');
  const albumField = form?.fields?.find((f: any) => f.id === 'album');
  check('the album is a framework drop-down (a page select field), with the albums and New album', albumField?.kind === 'select' && albumField.options.map((o: any) => o.id).join() === `a1,a2,${NEW_ALBUM}`);
  q.chooseAlbum(NEW_ALBUM);
  let s = await q.start();
  check('a new album with no name: nothing is sent and it says why', g.sends.length === 0 && /Give the new album a name/.test(q.view().problem) && s.done.length === 0);
  q.nameNewAlbum('  Christmas   2026 ');
  blocks = uploadBlocks(q.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery' });
  check('the new album name field shows under the drop-down', blocks[0].blocks.find((b: any) => b.kind === 'form').fields.some((f: any) => f.id === 'new-album' && f.value === 'Christmas 2026'));

  /* ── send: a few at a time, progress per file, one fails ── */
  g.failNext.add('VID_0003.mp4');
  const started = q.start();
  await tick(); await tick();
  check('the new album is made once, by its name', made.length === 1 && made[0] === 'Christmas 2026' && q.view().album === 'new-1');
  check(`only ${CONCURRENCY_DEFAULT} files go at a time`, g.open.size === CONCURRENCY_DEFAULT && q.view().counts.uploading === CONCURRENCY_DEFAULT && q.view().counts.waiting === 2, q.view().counts);
  // half of each open send
  for (const [, o] of g.open) o.progress(Math.floor(o.size / 4), o.size);
  const mid = q.view().items.filter((i) => i.state === 'uploading');
  check('each file being sent has its own progress', mid.length === 3 && mid.every((i) => i.percent === 25));
  blocks = uploadBlocks(q.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery' });
  const midText = JSON.stringify(blocks);
  check('the screen shows each file\'s progress and its state as a word', (midText.match(/"25 %"/g) ?? []).length === 3 && /"Uploading"/.test(midText) && /"Waiting"/.test(midText));
  check('the screen while sending is valid page@1', pageProblems(doc(blocks)).length === 0, pageProblems(doc(blocks)));
  check('closing while files go asks first', /Files are still being sent/.test(midText));
  const doingMid = blocks[0].blocks.find((b: any) => b.id === 'upload-doing');
  check('the upload says what it is doing: which of how many, to which album, the file and how far', doingMid?.kind === 'note' && doingMid.text === 'Uploading 1 of 5 to Christmas 2026: IMG_0001.jpg 25 % and 2 others' && doingMid.live === true, doingMid);
  check('the doing line comes first in the upload, above the files', blocks[0].blocks.findIndex((b: any) => b.id === 'upload-doing') < blocks[0].blocks.findIndex((b: any) => b.kind === 'grid'));
  while (g.open.size) await g.flush();
  s = await started;
  check('the unselected file was not sent', !g.sends.some((x) => x.name === 'IMG_0006.jpg'));
  check('never more than 3 at once', g.most() === 3, g.most());
  check('every selected file went to the new album', g.sends.length === 5 && g.sends.every((x) => x.album === 'new-1'));
  check('four done, one failed with its reason', s.done.length === 4 && s.failed.length === 1 && s.failed[0].name === 'VID_0003.mp4' && /did not answer/.test(s.failed[0].error));
  check('a done file shows 100 %, a failed one where it stopped', q.view().items.every((i) => i.state !== 'done' || i.percent === 100) && s.failed[0].percent === 50);
  check('onDone was told', done.length === 1 && done[0].failed.length === 1);

  blocks = uploadBlocks(q.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery' });
  const grid = blocks[0].blocks.find((b: any) => b.kind === 'grid');
  const failedRow = grid.rows.find((r: any) => r.id === `u-${s.failed[0].id}`);
  check('the failed row has Try again, on the row and in its menu', failedRow.action?.label === 'Try again' && failedRow.menu.some((m: any) => m.label === 'Try again'));
  const doneRow = grid.rows.find((r: any) => r.id === `u-${s.done[0].id}`);
  check('a done row has no Try again', !doneRow.action && !doneRow.menu.some((m: any) => m.label === 'Try again'));
  check('after sending it says what it did, and that one did not go', doingOf(q.view())?.text === '4 files sent to Christmas 2026; 1 did not go.' && doingOf(q.view())?.tone === 'warning', doingOf(q.view()));
  check('a note says how many did not go and that Try again sends only those', blocks[0].blocks.some((b: any) => b.id === 'upload-failed' && /1 file did not go/.test(b.title)));
  const acts = pageActions(doc(blocks) as any);
  check('every press has its own address under the page, and a plugin command', acts.length > 5 && acts.every((a: any) => a.address?.startsWith('view:amberx-desktop/panel:xgallery/') && a.command.startsWith('xgallery.upload-')) && new Set(acts.map((a: any) => a.address)).size === acts.length);
  check('the screen after sending is valid page@1', pageProblems(doc(blocks)).length === 0, pageProblems(doc(blocks)));

  /* ── try again: only that file ── */
  const before = g.sends.length;
  const again = q.retry(s.failed[0].id);
  await tick();
  check('Try again sends that one file only, to the same album', g.sends.length === before + 1 && g.sends[before].name === 'VID_0003.mp4' && g.sends[before].album === 'new-1' && g.open.size === 1);
  await g.flush();
  s = await again;
  check('it is done now, and nothing failed', s.done.length === 5 && s.failed.length === 0);
  check('and it says so: Done, how many, to which album', doingOf(q.view())?.text === 'Done: 5 files sent to Christmas 2026.' && doingOf(q.view())?.tone === 'success', doingOf(q.view()));
  check('the finished ones were not sent again', g.sends.filter((x) => x.name !== 'VID_0003.mp4').every((x, _i, all) => all.filter((y) => y.name === x.name).length === 1) && g.sends.filter((x) => x.name === 'VID_0003.mp4').length === 2);
  check('Try again on a done file sends nothing', (await q.retry(s.done[0].id), g.sends.length === before + 1));
  check('Upload again with nothing new selected sends nothing', (q.select(added[5].id, false), await q.start(), g.sends.length === before + 1) && /Select the files/.test(q.view().problem));
  check('a done file cannot be unselected or sent again by a select', !q.select(s.done[0].id, true));

  /* ── add more, then close while one is going ── */
  q.add([{ name: 'IMG_0100.jpg', size: 500_000, type: 'image/jpeg' }]);
  q.select(added[5].id, false);
  q.chooseAlbum('a2');
  const late = q.start();
  await tick(); await tick();
  check('added later, sent to the album chosen now', g.sends.at(-1)?.name === 'IMG_0100.jpg' && g.sends.at(-1)?.album === 'a2');
  q.close();
  const after = await late;
  check('closing stops the one going (it can be tried again), keeps the done ones, and calls onClose', closed === 1 && after.failed.some((i) => i.name === 'IMG_0100.jpg' && /closed/.test(i.error)) && after.done.length === 5);

  /* ── a phone-wide window ── */
  const phone = uploadBlocks(q.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery', narrow: true });
  const pg = phone[0].blocks.find((b: any) => b.kind === 'grid');
  check('on a phone: two columns, size and progress under the name', pg.columns.length === 2 && pg.rows.every((r: any) => r.cells.length === 2 && !!r.cells[0].sub) && pg.rows.some((r: any) => / B|KB|MB/.test(r.cells[0].sub) && /100 %/.test(r.cells[0].sub)));
  check('the phone screen is valid page@1', pageProblems(doc(phone)).length === 0, pageProblems(doc(phone)));
  check('the screen was drawn again on every change', draws > 20, draws);

  /* ── a new album that takes a moment to make: it says so before any file goes ── */
  let letAlbum: (a: { id: string; title: string }) => void = () => {};
  const slow = createUploadQueue({ albums: [], upload: g.upload, createAlbum: (title) => new Promise((res) => { letAlbum = () => res({ id: 'slow-1', title }); }) });
  slow.add([{ name: 'b.jpg', size: 10, type: 'image/jpeg' }]);
  slow.nameNewAlbum('Beach');
  const slowGo = slow.start();
  await tick();
  const making = uploadBlocks(slow.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery' });
  check('while the new album is made it says so, and Close asks first', slow.view().busy && making[0].blocks.find((b: any) => b.id === 'upload-doing')?.text === 'Making the album "Beach"…' && /Files are still being sent/.test(JSON.stringify(making)));
  letAlbum({ id: 'slow-1', title: 'Beach' });
  await tick(); await tick();
  check('then it says which file goes to the new album', /^Uploading 1 of 1 to Beach: b\.jpg 0 %$/.test(doingOf(slow.view())?.text ?? ''), doingOf(slow.view()));
  await g.flush();
  await slowGo;
  check('and that it is done', doingOf(slow.view())?.text === 'Done: 1 file sent to Beach.');

  /* ── no album to choose from and none can be made ── */
  const lone = createUploadQueue({ albums: [], upload: g.upload });
  lone.add([{ name: 'a.jpg', size: 1, type: 'image/jpeg' }]);
  const r = await lone.start();
  check('no album: nothing is sent and it says why', r.done.length === 0 && /Choose the album/.test(lone.view().problem));
  check('and Upload says why it cannot be pressed', /no album to upload to/.test(JSON.stringify(uploadBlocks(lone.view(), { plugin: 'xgallery', address: 'view:amberx-desktop/panel:xgallery' }))));

  console.log(`${failed ? 'FAIL' : 'ok'} xgallery upload: ${passed} passed, ${failed} failed`);
  if (failed) proc.exitCode = 1;
}

main().catch((e) => { console.error(e); proc.exitCode = 1; });
