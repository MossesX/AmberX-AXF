/**
 * Unit tests for the chunk planner and the resume logic, against a fake server.
 *
 * The file has no test-runner dependency, so it type-checks with the app and runs anywhere:
 *
 *   npx esbuild src/upload/chunkUploader.test.ts --bundle --format=esm | node --input-type=module
 *
 * It prints one line per test and throws when any fails.
 */
import {
  ChunkUpload, UploadHttpError, backoffMs, chunkCount, chunkRange, fingerprintOf, formatBytes, isRetryable, loadSavedUpload,
  missingChunks, receivedBytes, type KeyValueStore, type PutOptions, type Transport, type UploadProgress, type UploadSource, type UploadStatus,
} from './chunkUploader';

/* ---------------- a tiny harness ---------------- */

const tests: { name: string; fn: () => void | Promise<void> }[] = [];
const test = (name: string, fn: () => void | Promise<void>) => { tests.push({ name, fn }); };

function equal(actual: unknown, expected: unknown, what = 'value'): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

function throws(fn: () => unknown, what: string): void {
  try { fn(); } catch { return; }
  throw new Error(`${what}: expected a throw`);
}

/* ---------------- fakes ---------------- */

const MB = 1024 * 1024;

/** A file of `size` bytes that records its slices and never holds any bytes. */
function fakeFile(size: number, name = 'sms-backup.xml'): UploadSource & { slices: [number, number][] } {
  const slices: [number, number][] = [];
  return {
    name, size, lastModified: 1_700_000_000_000, slices,
    slice(start: number, end: number) { slices.push([start, end]); return { size: end - start } as Blob; },
  };
}

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
}

interface FakeServer extends Transport {
  calls: string[];
  held: Set<number>;
  puts: number[];
  /** Runs before each chunk is stored; throw to fail that request. */
  beforePut: (n: number, options?: PutOptions) => void | Promise<void>;
  beforeComplete: () => void;
  gone: boolean;
}

function fakeServer(size: number, chunkBytes: number, held: number[] = []): FakeServer {
  const describe = (s: FakeServer): UploadStatus => ({ id: 'up-1', chunkBytes, received: [...s.held].sort((a, b) => a - b) });
  const server: FakeServer = {
    calls: [], held: new Set(held), puts: [], gone: false,
    beforePut: () => {}, beforeComplete: () => {},
    async create() { server.calls.push('create'); server.gone = false; return describe(server); },
    async status(id) {
      server.calls.push(`status ${id}`);
      if (server.gone) throw new UploadHttpError(404, 'upload not found');
      return describe(server);
    },
    async putChunk(_id, n, body, options) {
      server.calls.push(`put ${n}`);
      await server.beforePut(n, options);
      const { start, end } = chunkRange(n, size, chunkBytes);
      if (body.size !== end - start) throw new UploadHttpError(400, `chunk has ${body.size} bytes, ${end - start} expected`);
      options?.onProgress?.(body.size);
      server.held.add(n);
      server.puts.push(n);
    },
    async complete() {
      server.calls.push('complete');
      server.beforeComplete();
      if (server.gone) throw new UploadHttpError(404, 'upload not found');
      if (server.held.size !== chunkCount(size, chunkBytes)) throw new UploadHttpError(409, 'chunk(s) missing');
      server.gone = true;
      return { importId: 42 };
    },
  };
  return server;
}

const noSleep = async () => {};

/* ---------------- planner ---------------- */

test('chunkCount rounds up and handles empty files', () => {
  equal(chunkCount(0, 5 * MB), 0);
  equal(chunkCount(1, 5 * MB), 1);
  equal(chunkCount(5 * MB, 5 * MB), 1);
  equal(chunkCount(5 * MB + 1, 5 * MB), 2);
  equal(chunkCount(2 * 1024 * MB, 5 * MB), 410);
  throws(() => chunkCount(10, 0), 'zero chunk size');
});

test('chunkRange covers the file exactly, the last chunk taking what is left', () => {
  const size = 12 * MB + 345;
  const total = chunkCount(size, 5 * MB);
  equal(total, 3);
  equal(chunkRange(0, size, 5 * MB), { start: 0, end: 5 * MB });
  equal(chunkRange(2, size, 5 * MB), { start: 10 * MB, end: size });
  let covered = 0;
  for (let n = 0; n < total; n += 1) { const r = chunkRange(n, size, 5 * MB); equal(r.start, covered, 'contiguous'); covered = r.end; }
  equal(covered, size);
  throws(() => chunkRange(3, size, 5 * MB), 'past the end');
  throws(() => chunkRange(-1, size, 5 * MB), 'negative');
});

test('missingChunks lists what is left, ignoring junk and repeats', () => {
  equal(missingChunks(5, []), [0, 1, 2, 3, 4]);
  equal(missingChunks(5, [0, 1, 3]), [2, 4]);
  equal(missingChunks(5, [4, 4, 9, -1, 1.5, 0]), [1, 2, 3]);
  equal(missingChunks(3, [2, 1, 0]), []);
});

test('receivedBytes counts the short last chunk at its real size', () => {
  const size = 12 * MB + 345;
  equal(receivedBytes(size, 5 * MB, []), 0);
  equal(receivedBytes(size, 5 * MB, [0]), 5 * MB);
  equal(receivedBytes(size, 5 * MB, [2]), 2 * MB + 345);
  equal(receivedBytes(size, 5 * MB, [0, 1, 2, 2]), size);
});

test('backoff doubles up to the cap', () => {
  equal([1, 2, 3, 4, 5, 6, 7].map((n) => backoffMs(n)), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

test('fingerprint is name, size and lastModified', () => {
  equal(fingerprintOf({ name: 'a.xml', size: 7, lastModified: 99 }), 'a.xml:7:99');
});

test('only connection and server trouble is retried', () => {
  equal(isRetryable(new UploadHttpError(0, 'offline')), true);
  equal(isRetryable(new UploadHttpError(503, 'busy')), true);
  equal(isRetryable(new UploadHttpError(429, 'slow down')), true);
  equal(isRetryable(new UploadHttpError(400, 'bad chunk')), false);
  equal(isRetryable(new UploadHttpError(413, 'too large')), false);
  equal(isRetryable(new UploadHttpError(401, 'signed out')), false);
});

test('formatBytes', () => {
  equal(formatBytes(0), '0 B');
  equal(formatBytes(1536), '1.50 KB');
  equal(formatBytes(412 * MB), '412 MB');
  equal(formatBytes(1.5 * 1024 * MB), '1.50 GB');
});

/* ---------------- the upload ---------------- */

test('a fresh upload sends every chunk as a slice, then completes', async () => {
  const size = 12 * MB + 345;
  const file = fakeFile(size);
  const server = fakeServer(size, 5 * MB);
  const store = memoryStore();
  const seen: UploadProgress[] = [];
  const up = new ChunkUpload(file, { transport: server, store, sleep: noSleep, concurrency: 1, onProgress: (p) => seen.push(p) });
  const end = await up.start();
  equal(end.state, 'done');
  equal(end.importId, '42');
  equal(end.sentBytes, size);
  equal(server.calls, ['create', 'put 0', 'put 1', 'put 2', 'complete']);
  equal(file.slices, [[0, 5 * MB], [5 * MB, 10 * MB], [10 * MB, size]]);
  equal(loadSavedUpload(store), null, 'nothing left to resume');
  const sent = seen.map((p) => p.sentBytes);
  equal(sent.every((b, i) => i === 0 || b >= sent[i - 1]!), true, 'progress never goes backwards');
});

test('the unfinished upload is remembered while it runs', async () => {
  const size = 3 * MB;
  const server = fakeServer(size, MB);
  const store = memoryStore();
  let remembered: unknown = null;
  server.beforePut = (n) => { if (n === 1) remembered = loadSavedUpload(store); };
  const file = fakeFile(size);
  await new ChunkUpload(file, { transport: server, store, sleep: noSleep }).start();
  equal(remembered, { id: 'up-1', fingerprint: fingerprintOf(file), filename: file.name, size });
});

test('after a page reload the same file asks GET for the chunks and sends only the rest', async () => {
  const size = 5 * MB;
  const file = fakeFile(size);
  const server = fakeServer(size, MB, [0, 1, 3]);
  const store = memoryStore();
  store.setItem('text-threads.upload', JSON.stringify({ id: 'up-1', fingerprint: fingerprintOf(file), filename: file.name, size }));
  const up = new ChunkUpload(file, { transport: server, store, sleep: noSleep, concurrency: 1 });
  const end = await up.start();
  equal(end.state, 'done');
  equal(server.calls, ['status up-1', 'put 2', 'put 4', 'complete']);
  equal(file.slices, [[2 * MB, 3 * MB], [4 * MB, 5 * MB]]);
});

test('a remembered upload of another file is not reused', async () => {
  const size = 2 * MB;
  const server = fakeServer(size, MB);
  const store = memoryStore();
  store.setItem('text-threads.upload', JSON.stringify({ id: 'old', fingerprint: 'other.xml:9:1', filename: 'other.xml', size: 9 }));
  await new ChunkUpload(fakeFile(size), { transport: server, store, sleep: noSleep, concurrency: 1 }).start();
  equal(server.calls[0], 'create');
});

test('a remembered upload the server no longer has starts again by fingerprint', async () => {
  const size = 2 * MB;
  const file = fakeFile(size);
  const server = fakeServer(size, MB);
  server.gone = true;
  const store = memoryStore();
  store.setItem('text-threads.upload', JSON.stringify({ id: 'up-1', fingerprint: fingerprintOf(file), filename: file.name, size }));
  const end = await new ChunkUpload(file, { transport: server, store, sleep: noSleep, concurrency: 1 }).start();
  equal(end.state, 'done');
  equal(server.calls, ['status up-1', 'create', 'put 0', 'put 1', 'complete']);
});

test('a dropped connection is retried with backoff and resumes from what the server holds', async () => {
  const size = 4 * MB;
  const server = fakeServer(size, MB);
  let drops = 2;
  server.beforePut = (n) => {
    if (n === 2 && drops > 0) {
      drops -= 1;
      // the chunk arrived, but the answer never did
      if (drops === 0) server.held.add(2);
      throw new UploadHttpError(0, 'No connection to the server');
    }
  };
  const waits: number[] = [];
  const states = new Set<string>();
  const up = new ChunkUpload(fakeFile(size), {
    transport: server, store: null, concurrency: 1,
    sleep: async (ms) => { waits.push(ms); },
    onProgress: (p) => states.add(p.state),
  });
  const end = await up.start();
  equal(end.state, 'done');
  equal(waits, [1000, 2000], 'backoff grows');
  equal(states.has('retrying'), true);
  equal(server.calls, ['create', 'put 0', 'put 1', 'put 2', 'status up-1', 'put 2', 'status up-1', 'put 3', 'complete']);
  equal(server.puts, [0, 1, 3], 'chunk 2 was not stored twice');
});

test('a chunk getting through resets the retry count', async () => {
  const size = 6 * MB;
  const server = fakeServer(size, MB);
  const failed = new Set<number>();
  server.beforePut = (n) => { if (!failed.has(n)) { failed.add(n); throw new UploadHttpError(503, 'busy'); } };
  const waits: number[] = [];
  const end = await new ChunkUpload(fakeFile(size), { transport: server, store: null, concurrency: 1, maxAttempts: 3, sleep: async (ms) => { waits.push(ms); } }).start();
  equal(end.state, 'done');
  equal(waits, [1000, 1000, 1000, 1000, 1000, 1000]);
});

test('it stops on an error after too many tries, and resume() carries on', async () => {
  const size = 2 * MB;
  const server = fakeServer(size, MB);
  let offline = true;
  server.beforePut = () => { if (offline) throw new UploadHttpError(0, 'No connection to the server'); };
  const up = new ChunkUpload(fakeFile(size), { transport: server, store: null, sleep: noSleep, maxAttempts: 3, concurrency: 1 });
  const stopped = await up.start();
  equal(stopped.state, 'error');
  equal(stopped.error, 'No connection to the server');
  offline = false;
  const end = await up.resume();
  equal(end.state, 'done');
  equal(end.error, null);
});

test('a refused request is not retried', async () => {
  const size = 2 * MB;
  const server = fakeServer(size, MB);
  server.beforePut = () => { throw new UploadHttpError(413, 'chunk is larger than expected'); };
  let slept = 0;
  const end = await new ChunkUpload(fakeFile(size), { transport: server, store: null, sleep: async () => { slept += 1; }, concurrency: 1 }).start();
  equal(end.state, 'error');
  equal(slept, 0);
  equal(server.calls, ['create', 'put 0']);
});

test('pause stops at once and resume sends only what is missing', async () => {
  const size = 4 * MB;
  const server = fakeServer(size, MB);
  let up: ChunkUpload | null = null;
  let paused = false;
  server.beforePut = (n, options) => {
    if (n === 2 && !paused) {
      paused = true;
      up!.pause();
      if (options?.signal?.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
    }
  };
  up = new ChunkUpload(fakeFile(size), { transport: server, store: null, sleep: noSleep, concurrency: 1 });
  const first = await up.start();
  equal(first.state, 'paused');
  equal(first.sentBytes, 2 * MB);
  equal(first.bytesPerSecond, 0);
  const end = await up.resume();
  equal(end.state, 'done');
  equal(server.puts, [0, 1, 2, 3]);
  equal(server.calls.filter((c) => c.startsWith('status')), ['status up-1'], 'resume asks the server what it holds');
});

test('chunks go up in parallel without sending any twice', async () => {
  const size = 9 * MB;
  const server = fakeServer(size, MB);
  let open = 0;
  let peak = 0;
  server.beforePut = async () => { open += 1; peak = Math.max(peak, open); await Promise.resolve(); await Promise.resolve(); open -= 1; };
  const end = await new ChunkUpload(fakeFile(size), { transport: server, store: null, sleep: noSleep, concurrency: 3 }).start();
  equal(end.state, 'done');
  equal(peak, 3);
  equal([...server.puts].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('a lost answer to complete still ends as done', async () => {
  const size = 2 * MB;
  const server = fakeServer(size, MB);
  let first = true;
  server.beforeComplete = () => {
    if (first) { first = false; server.gone = true; throw new UploadHttpError(0, 'No connection to the server'); }
  };
  const end = await new ChunkUpload(fakeFile(size), { transport: server, store: null, sleep: noSleep, concurrency: 1 }).start();
  equal(end.state, 'done');
  equal(end.importId, null, 'the import id was in the lost answer');
  equal(server.puts, [0, 1], 'nothing is uploaded again');
});

test('speed comes from the bytes sent over time', async () => {
  const size = 4 * MB;
  const server = fakeServer(size, MB);
  let clock = 0;
  let speed = 0;
  server.beforePut = () => { clock += 1000; };
  await new ChunkUpload(fakeFile(size), {
    transport: server, store: null, sleep: noSleep, concurrency: 1, now: () => clock,
    onProgress: (p) => { if (p.state === 'uploading' && p.bytesPerSecond > 0) speed = p.bytesPerSecond; },
  }).start();
  equal(speed, MB, 'one chunk a second');
});

/* ---------------- run ---------------- */

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`ok   ${t.name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${t.name}\n     ${err instanceof Error ? err.message : String(err)}`);
  }
}
console.log(`${tests.length - failed} of ${tests.length} passed`);
if (failed) throw new Error(`${failed} test(s) failed`);
