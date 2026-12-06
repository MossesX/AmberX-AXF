/**
 * Unit tests for the media helpers. No test-runner dependency, so it type-checks with the app and runs anywhere:
 *
 *   npx esbuild src/thread/media/format.test.ts --bundle --format=esm | node --input-type=module
 *
 * It prints one line per test and throws when any fails.
 */
import { displayName, formatSize, gridColumns, mediaKind, mediaUrl, stepIndex } from './format';

let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
function eq<T>(actual: T, expected: T) {
  if (actual !== expected) throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

test('mediaKind sorts by content type', () => {
  eq(mediaKind('image/jpeg'), 'image');
  eq(mediaKind('IMAGE/PNG; name=a.png'), 'image');
  eq(mediaKind('video/mp4'), 'video');
  eq(mediaKind('audio/amr'), 'audio');
  eq(mediaKind('text/x-vcard'), 'file');
  eq(mediaKind(''), 'file');
  eq(mediaKind(undefined), 'file');
});

test('mediaUrl stays under the page base', () => {
  eq(mediaUrl('/api/threads/12', 34), '/api/threads/12/media/34');
  eq(mediaUrl('/api/share/abc_DEF-123/', 'x y'), '/api/share/abc_DEF-123/media/x%20y');
  eq(mediaUrl('/api/share/tok', '../../threads/1'), '/api/share/tok/media/..%2F..%2Fthreads%2F1');
});

test('formatSize is readable', () => {
  eq(formatSize(0), '0 B');
  eq(formatSize(512), '512 B');
  eq(formatSize(1024), '1 KB');
  eq(formatSize(1536), '1.5 KB');
  eq(formatSize(14 * 1024), '14 KB');
  eq(formatSize(3.4 * 1024 * 1024), '3.4 MB');
  eq(formatSize(1.2 * 1024 ** 3), '1.2 GB');
  eq(formatSize(-1), '');
  eq(formatSize(Number.NaN), '');
});

test('displayName falls back to the kind', () => {
  eq(displayName({ filename: 'IMG_1.jpg', contentType: 'image/jpeg' }), 'IMG_1.jpg');
  eq(displayName({ filename: '  ', contentType: 'image/jpeg' }), 'Photo');
  eq(displayName({ filename: '', contentType: 'video/3gpp' }), 'Video');
  eq(displayName({ filename: '', contentType: 'application/pdf' }), 'Attachment');
});

test('gridColumns', () => {
  eq(gridColumns(1), 1);
  eq(gridColumns(2), 2);
  eq(gridColumns(3), 3);
  eq(gridColumns(4), 2);
  eq(gridColumns(7), 3);
});

test('stepIndex wraps both ways', () => {
  eq(stepIndex(0, -1, 3), 2);
  eq(stepIndex(2, 1, 3), 0);
  eq(stepIndex(1, 1, 3), 2);
  eq(stepIndex(5, 0, 3), 2);
  eq(stepIndex(0, 1, 0), 0);
});

if (failed) throw new Error(`${failed} test(s) failed`);
