/**
 * X Gallery upload: pick many photos and videos, choose the album they go to, see each file's progress, try a failed
 * one again without starting over.
 *
 * It stands on its own. It is given, never fetches:
 *
 *   albums       the albums to choose from
 *   upload       a function that sends ONE file to one album and reports its progress
 *   createAlbum  (optional) makes a new album by name; without it there is no "New album" choice
 *   onDone       called each time the queue goes quiet, with what was sent and what failed
 *   onClose      called when the upload screen is closed
 *
 * Two parts:
 *
 *   createUploadQueue()  the queue: the files picked, which of them are selected, the album, each file's state
 *                        (picked, waiting, uploading, done, failed) and progress. A few files go at a time
 *                        (`concurrency`, 3 by default), never all at once. Try again sends that one file only; a file
 *                        that is done is never sent again.
 *   uploadBlocks()       what the queue looks like as page@1 blocks, drawn by the port with the framework's controls:
 *                        the album as a framework drop-down (a `select` field, dropdown@1, never the browser's), a
 *                        new album's name, one grid row per file with its state as a word and its progress, and
 *                        the presses. Every press is a command of this plugin with its address; a later step
 *                        registers them and wires the port's file picker to `add` (PICKER: many at once, photos and
 *                        videos, the phone's photo library on a phone, drag and drop on a computer).
 *
 * Nothing here is saved: the queue lives as long as the upload screen is open.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

/** What the port's file picker is asked for: many at once, photos and videos only. */
export const PICKER = Object.freeze({ multiple: true, accept: 'image/*,video/*', drop: true });
export const CONCURRENCY_DEFAULT = 3;
export const CONCURRENCY_MAX = 6;

export const UPLOAD_STATES = Object.freeze(['picked', 'waiting', 'uploading', 'done', 'failed'] as const);
export type UploadState = (typeof UPLOAD_STATES)[number];
/** The word each state shows (status is a word, never a colour alone). */
export const STATE_WORD: Readonly<Record<UploadState, string>> = Object.freeze({ picked: 'Not sent', waiting: 'Waiting', uploading: 'Uploading', done: 'Done', failed: 'Failed' });
const STATE_TONE: Readonly<Record<UploadState, string>> = Object.freeze({ picked: 'muted', waiting: 'muted', uploading: 'accent', done: 'success', failed: 'danger' });

/** A picked file: a browser File, or anything with a name, a size and a type. */
export interface UploadSource { name: string; size: number; type?: string }
export interface UploadAlbum { id: string; title: string }
/** Sends one file to one album. Calls `progress(sent, total)` as it goes; rejects when it fails. */
export type UploadOne = (file: UploadSource, albumId: string, progress: (sent: number, total: number) => void, signal: AbortSignal) => Promise<unknown>;

export interface UploadItem {
  id: string;
  file: UploadSource;
  name: string;
  size: number;
  kind: 'image' | 'video' | 'file';
  /** goes with the next Upload */
  selected: boolean;
  state: UploadState;
  sent: number;
  /** 0 … 100 */
  percent: number;
  /** why it failed, in plain words */
  error: string;
  /** the album it was sent to; Try again sends it there again */
  album: string;
  tries: number;
}

export interface UploadSummary { done: UploadItem[]; failed: UploadItem[]; album: string }

export interface UploadOptions {
  albums: UploadAlbum[];
  upload: UploadOne;
  createAlbum?: (title: string) => Promise<UploadAlbum>;
  onDone?: (s: UploadSummary) => void;
  onClose?: () => void;
  /** called after every change, so the screen is drawn again */
  onChange?: (q: UploadQueue) => void;
  /** how many files go at a time; 3 by default */
  concurrency?: number;
  /** the album chosen at the start */
  album?: string;
}

/** The "new album" choice of the album drop-down. */
export const NEW_ALBUM = '__new';

export interface UploadView {
  items: readonly UploadItem[];
  albums: readonly UploadAlbum[];
  album: string;
  newAlbum: string;
  canCreate: boolean;
  /** a line that says what is wrong with the album choice, or what went wrong making the new album */
  problem: string;
  busy: boolean;
  /** the name of the new album being made now, before the files go; '' when none is */
  making: string;
  /** the album the last Upload went to */
  sentTo: string;
  counts: Record<UploadState, number> & { selected: number; total: number };
}

export interface UploadQueue {
  add(files: Iterable<UploadSource> | ArrayLike<UploadSource>): UploadItem[];
  remove(id: string): boolean;
  select(id: string, on?: boolean): boolean;
  selectAll(on: boolean): void;
  chooseAlbum(id: string): void;
  nameNewAlbum(title: string): void;
  /** sends every selected file that is not done yet; resolves when the queue is quiet again */
  start(): Promise<UploadSummary>;
  /** sends that one failed file again, to the album it went to; resolves when the queue is quiet again */
  retry(id: string): Promise<UploadSummary>;
  /** stops what is going (a file being sent goes back to Failed: it can be tried again) and calls onClose */
  close(): void;
  view(): UploadView;
  /** resolves when nothing is waiting or being sent */
  idle(): Promise<UploadSummary>;
}

const clean = (v: unknown, cap = 120) => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const kindOf = (f: UploadSource): UploadItem['kind'] => {
  const t = String(f.type ?? '').toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  // phones sometimes give a video no type: go by its ending
  if (/\.(?:mp4|mov|m4v|webm|3gp|mkv|avi)$/i.test(f.name)) return 'video';
  if (/\.(?:jpe?g|png|gif|webp|heic|heif|avif|bmp)$/i.test(f.name)) return 'image';
  return 'file';
};
const reason = (e: unknown): string => {
  const m = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  return clean(m, 300) || 'The file could not be sent.';
};

export function createUploadQueue(o: UploadOptions): UploadQueue {
  const limit = Math.max(1, Math.min(CONCURRENCY_MAX, Math.floor(Number(o.concurrency) || CONCURRENCY_DEFAULT)));
  const albums = (o.albums ?? []).filter((a) => a && typeof a.id === 'string' && a.id && a.id !== NEW_ALBUM).map((a) => ({ id: a.id, title: clean(a.title) || 'Untitled album' }));
  const items: UploadItem[] = [];
  const controllers = new Map<string, AbortController>();
  let seq = 0;
  let album = albums.some((a) => a.id === o.album) ? String(o.album) : albums[0]?.id ?? (o.createAlbum ? NEW_ALBUM : '');
  let newAlbum = '';
  let problem = '';
  let running = 0;
  let closed = false;
  let quiet: Array<(s: UploadSummary) => void> = [];
  let lastAlbum = '';
  let making = '';

  const changed = () => { try { o.onChange?.(queue); } catch { /* the screen's own trouble: the queue goes on */ } };
  const summary = (): UploadSummary => ({ done: items.filter((i) => i.state === 'done'), failed: items.filter((i) => i.state === 'failed'), album: lastAlbum });
  const settle = () => {
    if (running > 0 || items.some((i) => i.state === 'waiting')) return;
    const s = summary();
    const waiters = quiet;
    quiet = [];
    for (const w of waiters) w(s);
    if (!closed && waiters.length) { try { o.onDone?.(s); } catch { /* ignored */ } }
  };
  const idle = (): Promise<UploadSummary> => new Promise((res) => { quiet.push(res); settle(); });

  const send = (it: UploadItem) => {
    running++;
    it.state = 'uploading';
    it.tries++;
    it.sent = 0;
    it.percent = 0;
    it.error = '';
    const ctl = new AbortController();
    controllers.set(it.id, ctl);
    changed();
    const progress = (sent: number, total: number) => {
      if (it.state !== 'uploading') return;
      const t = Number(total) > 0 ? Number(total) : it.size;
      it.sent = Math.max(0, Math.min(Number(sent) || 0, t || Number(sent) || 0));
      // 100 only once the gallery said it has it
      it.percent = t > 0 ? Math.min(99, Math.floor((it.sent / t) * 100)) : 0;
      changed();
    };
    let p: Promise<unknown>;
    try { p = Promise.resolve(o.upload(it.file, it.album, progress, ctl.signal)); } catch (e) { p = Promise.reject(e); }
    p.then(
      () => { if (it.state === 'uploading') { it.state = 'done'; it.sent = it.size; it.percent = 100; } },
      (e) => { if (it.state === 'uploading') { it.state = 'failed'; it.error = ctl.signal.aborted ? 'Stopped when the upload was closed.' : reason(e); } },
    ).finally(() => {
      controllers.delete(it.id);
      running--;
      changed();
      pump();
    });
  };
  const pump = () => {
    if (!closed) {
      for (const it of items) {
        if (running >= limit) break;
        if (it.state === 'waiting') send(it);
      }
    }
    settle();
  };

  /** The album to send to: the chosen one, or the new one made once. */
  async function target(): Promise<string> {
    if (album !== NEW_ALBUM) {
      if (!albums.some((a) => a.id === album)) throw new Error('Choose the album the files go to.');
      return album;
    }
    const title = clean(newAlbum);
    if (!o.createAlbum) throw new Error('Choose the album the files go to.');
    if (!title) throw new Error('Give the new album a name.');
    making = title;
    changed();
    let made: UploadAlbum;
    try { made = await o.createAlbum(title); } finally { making = ''; }
    if (!made || typeof made.id !== 'string' || !made.id) throw new Error(`The album "${title}" could not be made.`);
    const a = { id: made.id, title: clean(made.title) || title };
    if (!albums.some((x) => x.id === a.id)) albums.push(a);
    album = a.id;
    newAlbum = '';
    return a.id;
  }

  const queue: UploadQueue = {
    add(files) {
      const added: UploadItem[] = [];
      for (const f of Array.from(files as ArrayLike<UploadSource>)) {
        if (!f || typeof f.name !== 'string') continue;
        const it: UploadItem = { id: `f${++seq}`, file: f, name: clean(f.name, 240) || 'Unnamed file', size: Math.max(0, Number(f.size) || 0), kind: kindOf(f), selected: true, state: 'picked', sent: 0, percent: 0, error: '', album: '', tries: 0 };
        // only photos and videos go to the gallery: anything else is listed, not selected, and says why
        if (it.kind === 'file') { it.selected = false; it.error = 'Not a photo or a video, so it is not sent.'; }
        items.push(it);
        added.push(it);
      }
      if (added.length) { closed = false; changed(); }
      return added;
    },
    remove(id) {
      const i = items.findIndex((x) => x.id === id);
      if (i < 0 || items[i].state === 'uploading' || items[i].state === 'waiting') return false;
      items.splice(i, 1);
      changed();
      settle();
      return true;
    },
    select(id, on) {
      const it = items.find((x) => x.id === id);
      if (!it || it.state !== 'picked' || it.kind === 'file') return false;
      it.selected = on === undefined ? !it.selected : !!on;
      changed();
      return true;
    },
    selectAll(on) {
      for (const it of items) if (it.state === 'picked' && it.kind !== 'file') it.selected = !!on;
      changed();
    },
    chooseAlbum(id) {
      if (id === NEW_ALBUM ? !o.createAlbum : !albums.some((a) => a.id === id)) return;
      album = id;
      problem = '';
      changed();
    },
    nameNewAlbum(title) { newAlbum = clean(title); problem = ''; changed(); },
    async start() {
      const go = items.filter((i) => i.state === 'picked' && i.selected);
      if (!go.length) { problem = items.length ? 'Select the files to upload.' : 'Pick the photos and videos to upload.'; changed(); return summary(); }
      let to: string;
      try { to = await target(); } catch (e) { problem = reason(e); changed(); return summary(); }
      problem = '';
      closed = false;
      lastAlbum = to;
      for (const it of go) { it.state = 'waiting'; it.album = to; }
      changed();
      const done = idle();
      pump();
      return done;
    },
    async retry(id) {
      const it = items.find((x) => x.id === id);
      if (!it || it.state !== 'failed') return summary();
      closed = false;
      it.state = 'waiting';
      if (!it.album) it.album = lastAlbum;
      changed();
      const done = idle();
      pump();
      return done;
    },
    close() {
      closed = true;
      for (const it of items) if (it.state === 'waiting') { it.state = 'failed'; it.error = 'Stopped when the upload was closed.'; }
      for (const c of controllers.values()) c.abort();
      changed();
      settle();
      try { o.onClose?.(); } catch { /* ignored */ }
    },
    view() {
      const counts = { picked: 0, waiting: 0, uploading: 0, done: 0, failed: 0, selected: 0, total: items.length } as UploadView['counts'];
      for (const it of items) { counts[it.state]++; if (it.state === 'picked' && it.selected) counts.selected++; }
      return { items: items.slice(), albums: albums.slice(), album, newAlbum, canCreate: !!o.createAlbum, problem, busy: running > 0 || counts.waiting > 0 || !!making, making, sentTo: lastAlbum, counts };
    },
    idle,
  };
  return queue;
}

/* ── the screen, as page@1 blocks ─────────────────────────────────────────────────────────────────────────────── */

/** 1234567 → "1.2 MB". */
export function sizeWord(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cut = (v: unknown, n: number) => { const t = String(v ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The commands the upload screen's presses run (`<plugin>.<id>`); a later step registers them. */
export const UPLOAD_COMMANDS = Object.freeze({
  pick: 'upload-pick', start: 'upload-start', retry: 'upload-retry', remove: 'upload-remove', select: 'upload-select',
  selectAll: 'upload-select-all', album: 'upload-album', close: 'upload-close',
});

export interface BlocksOptions {
  plugin: string;
  /** the page's console-control@1 address */
  address: string;
  /** a phone-wide window: fewer columns */
  narrow?: boolean;
}

/** The upload screen as page@1 blocks: a section holding the album, the file rows and the presses. */
export function uploadBlocks(v: UploadView, o: BlocksOptions): Rec[] {
  const at = (kind: string, id: string) => `${o.address}/${kind}:upload-${id}`;
  const act = (id: string, label: string, command: string, args: Rec = {}, more: Rec = {}) => ({ id, label, command: `${o.plugin}.${command}`, args, address: at('button', id), ...more });
  const c = v.counts;
  const pick = act('pick', c.total ? 'Add more' : 'Pick photos and videos', UPLOAD_COMMANDS.pick, {}, { icon: 'upload', tone: c.total ? undefined : 'primary', hint: 'Pick many at once: on a phone your photo library opens; on a computer you can also drop them here' });
  const close = act('close', 'Close', UPLOAD_COMMANDS.close, {}, { tone: 'quiet', hint: 'Close the upload', ...(v.busy ? { confirm: 'Files are still being sent. Close and stop them? Those already done stay done.' } : {}) });

  const albumOptions = [...v.albums.map((a) => ({ id: a.id, label: cut(a.title, 80) })), ...(v.canCreate ? [{ id: NEW_ALBUM, label: 'New album…' }] : [])];
  const fields: Rec[] = albumOptions.length
    ? [{ id: 'album', kind: 'select', label: 'Album', arg: 'album', value: v.album, options: albumOptions, hint: 'Where the files go' }]
    : [];
  if (v.album === NEW_ALBUM) fields.push({ id: 'new-album', kind: 'text', label: 'New album name', arg: 'title', value: v.newAlbum, placeholder: 'Summer 2026', max: 120, required: true });
  const send = act('start', c.selected ? `Upload ${plural(c.selected, 'file')}` : 'Upload', UPLOAD_COMMANDS.start, {}, {
    tone: 'primary', icon: 'upload', fields: fields.map((f) => f.id), hint: 'Send the selected files to the album, a few at a time',
    ...(c.selected ? {} : { disabled: c.total ? 'Select the files to upload first.' : 'Pick the photos and videos first.' }),
    ...(albumOptions.length ? {} : { disabled: 'There is no album to upload to.' }),
  });
  const form = { kind: 'form', id: 'upload-album', label: 'Where they go', fields, actions: [send] };

  const columns = o.narrow
    ? [{ id: 'name', label: 'File', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }]
    : [{ id: 'name', label: 'File', size: 'main' }, { id: 'size', label: 'Size', size: 'narrow', align: 'end' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'progress', label: 'Progress', size: 'narrow', align: 'end' }];
  const rows = v.items.map((it) => {
    const word = it.state === 'picked' ? (it.kind === 'file' ? 'Not sent' : it.selected ? 'Selected' : 'Not selected') : STATE_WORD[it.state];
    const chip = { label: word, tone: it.state === 'picked' ? (it.selected ? 'accent' : 'muted') : STATE_TONE[it.state], ...(it.state === 'uploading' ? { anim: 'running' } : it.state === 'waiting' ? { anim: 'waiting' } : it.state === 'failed' ? { anim: 'failed' } : {}) };
    const progress = it.state === 'uploading' ? `${it.percent} %` : it.state === 'done' ? '100 %' : it.state === 'failed' ? `${it.percent} %` : '';
    const sub = it.error || (o.narrow ? `${sizeWord(it.size)}${progress ? ` · ${progress}` : ''}` : it.kind === 'video' ? 'Video' : it.kind === 'image' ? 'Photo' : '');
    const name = { text: cut(it.name, 120), ...(sub ? { sub: cut(sub, 200) } : {}) };
    const retry = act(`retry-${it.id}`, 'Try again', UPLOAD_COMMANDS.retry, { id: it.id }, { tone: 'primary', icon: 'refresh', hint: `Send ${cut(it.name, 60)} again; the others are not sent again` });
    const remove = act(`remove-${it.id}`, 'Take it out', UPLOAD_COMMANDS.remove, { id: it.id }, { icon: 'close', hint: 'Take this file off the list; nothing is deleted' });
    const toggle = act(`select-${it.id}`, it.selected ? 'Do not upload it' : 'Upload it', UPLOAD_COMMANDS.select, { id: it.id, on: !it.selected }, { on: it.selected, hint: 'Choose whether this file goes with the next Upload' });
    const inMenu = (a: Rec) => ({ ...a, id: `m-${a.id}`, address: at('button', `m-${a.id}`) });
    const menu = it.state === 'failed' ? [inMenu(retry), remove]
      : it.state === 'picked' ? [...(it.kind === 'file' ? [] : [inMenu(toggle)]), remove]
      : it.state === 'done' ? [remove] : [];
    return {
      id: `u-${it.id}`,
      cells: o.narrow ? [name, { chip }] : [name, { text: sizeWord(it.size) }, { chip }, { text: progress }],
      ...(it.state === 'failed' ? { action: retry } : it.state === 'picked' && it.kind !== 'file' ? { action: toggle } : {}),
      ...(menu.length ? { menu } : {}),
    };
  });
  const empty = { kind: 'state', state: 'empty', title: 'No files picked yet', text: 'Pick photos and videos, many at once. On a phone your photo library opens; on a computer you can also drop them here.', actions: [{ ...pick, id: 'pick-empty', address: at('button', 'pick-empty') }] };
  const grid = { kind: 'grid', id: 'upload-files', label: 'Files to upload', columns, rows, empty, ...(c.total ? { count: countLine(v) } : {}) };

  const tools: PageToolbarLike = { kind: 'toolbar', id: 'upload-tools', label: 'Upload tools', groups: [{ label: 'Files', items: [pick] }] };
  const pickable = v.items.some((i) => i.state === 'picked' && i.kind !== 'file');
  if (pickable) tools.groups.push({ label: 'Select', items: [act('select-all', 'Select all', UPLOAD_COMMANDS.selectAll, { on: true }), act('select-none', 'Select none', UPLOAD_COMMANDS.selectAll, { on: false })] });

  const notes: Rec[] = [];
  const doing = doingOf(v);
  if (doing) notes.push({ kind: 'note', id: 'upload-doing', tone: doing.tone, text: doing.text, live: true });
  if (v.problem) notes.push({ kind: 'note', id: 'upload-problem', tone: 'warning', text: v.problem });
  if (c.failed && !v.busy) notes.push({ kind: 'note', id: 'upload-failed', tone: 'danger', title: `${plural(c.failed, 'file')} did not go`, text: 'Try again sends only those; the ones that are done stay done.' });

  return [{
    kind: 'section', id: 'upload', title: 'Upload photos and videos', text: 'Pick many at once, choose the album, and follow each file.', actions: [close],
    blocks: [tools, form, ...notes, grid],
  }];
}
type PageToolbarLike = { kind: 'toolbar'; id: string; label: string; groups: Array<{ label: string; items: Rec[] }> };

/** "3 done · 1 uploading · 2 waiting · 1 failed". */
export function countLine(v: UploadView): string {
  const c = v.counts;
  const parts = [
    c.done && `${c.done} done`, c.uploading && `${c.uploading} uploading`, c.waiting && `${c.waiting} waiting`, c.failed && `${c.failed} failed`,
    c.picked && `${c.selected} of ${c.picked} not sent yet selected`,
  ].filter(Boolean);
  return parts.join(' · ') || plural(c.total, 'file');
}

/**
 * What the upload is doing now, in one line the screen shows above the files (a screen reader hears it as it changes):
 * making the new album, sending which file to which album and how far it is, or what it did. Null when nothing was
 * sent yet (the screen then says how to pick the files).
 */
export function doingOf(v: UploadView): { text: string; tone: '' | 'accent' | 'success' | 'warning' } | null {
  const c = v.counts;
  if (v.making) return { text: `Making the album "${cut(v.making, 80)}"…`, tone: 'accent' };
  const albumName = (id: string) => cut(v.albums.find((a) => a.id === id)?.title ?? 'the album', 80);
  const going = v.items.filter((i) => i.state === 'uploading');
  if (going.length || c.waiting) {
    const sent = c.done;
    const all = sent + c.uploading + c.waiting + c.failed;
    const now = going[0];
    const at = now ? `: ${cut(now.name, 60)} ${now.percent} %${going.length > 1 ? ` and ${plural(going.length - 1, 'other')}` : ''}` : '';
    return { text: `Uploading ${Math.min(all, sent + 1)} of ${all} to ${albumName(now?.album ?? v.sentTo)}${at}`, tone: 'accent' };
  }
  if (c.done && v.sentTo) return c.failed ? { text: `${plural(c.done, 'file')} sent to ${albumName(v.sentTo)}; ${c.failed} did not go.`, tone: 'warning' } : { text: `Done: ${plural(c.done, 'file')} sent to ${albumName(v.sentTo)}.`, tone: 'success' };
  return null;
}
