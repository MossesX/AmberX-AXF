/**
 * Media Drop's one upload queue (core.ts createUploader) on this plugin's server routes. It lives outside the page, so
 * uploads carry on while Brett looks at another screen of the console and are still there when he comes back.
 */
import { DEFAULTS, createUploader, type Transport } from './core';
import { PieceError, cancelUpload, page, sendPiece, startUpload, uploadStatus } from './api';

/** What the queue reads when an upload could start; the page keeps it in step with the settings. */
export const uploadConfig: { parallel: number; onExists: string } = { parallel: DEFAULTS.parallel, onExists: DEFAULTS.onExists };

/** The api client throws ApiError (status) on a refusal and a TypeError when the connection is down (status 0 here). */
const withStatus = async <T,>(call: () => Promise<T>): Promise<T> => {
  try { return await call(); } catch (e) {
    const status = typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : 0;
    throw new PieceError(status ? (e as Error).message : 'The connection dropped.', status);
  }
};

const transport: Transport = {
  start: (folder, name, size, onExists) => withStatus(() => startUpload(folder, name, size, onExists)),
  status: (uid) => withStatus(() => uploadStatus(uid)),
  send: (uid, offset, piece, onProgress, signal) => sendPiece(uid, offset, piece as Blob, onProgress, signal),
  cancel: (uid) => cancelUpload(uid),
};

export const uploader = createUploader({
  transport,
  parallel: () => uploadConfig.parallel,
  onExists: () => uploadConfig.onExists,
  onDone: () => page.refresh(),
});

if (typeof window !== 'undefined') window.addEventListener('online', () => uploader.wake());
