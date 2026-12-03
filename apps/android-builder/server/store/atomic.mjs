// Crash-safe file writes and per-key serialisation for the project store.

import { randomBytes } from 'node:crypto';
import { link, mkdir, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

async function syncDir(dir) {
  // Best effort: makes the rename itself durable. Not supported on every platform.
  let handle;
  try {
    handle = await open(dir, 'r');
    await handle.sync();
  } catch {
    /* ignore */
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Write `data` to `file` so readers only ever see the old file or the complete
 * new one: write a temp file in the same folder, fsync, then rename over the
 * target. With `exclusive`, fails with EEXIST instead of replacing a file.
 */
export async function writeFileAtomic(file, data, { exclusive = false, mode = 0o600 } = {}) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let handle;
  try {
    handle = await open(tmp, 'wx', mode);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (exclusive) {
      // link() refuses to replace an existing file, which rename() would do silently.
      await link(tmp, file);
      await unlink(tmp);
    } else {
      await rename(tmp, file);
    }
    await syncDir(dir);
  } catch (e) {
    await handle?.close().catch(() => {});
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

/** Run async tasks one at a time per key (read-modify-write on one project). */
export function createKeyedMutex() {
  const tails = new Map();
  return function withLock(key, task) {
    const previous = tails.get(key) || Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(() => {}, () => {});
    tails.set(key, tail);
    tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}
