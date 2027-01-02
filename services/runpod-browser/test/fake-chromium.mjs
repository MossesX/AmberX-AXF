#!/usr/bin/env node
/**
 * A stand-in for Chromium, for the browser service's tests. It behaves the way the service relies on:
 *   - it starts two "renderer" processes in its own process group (they run until their group is ended);
 *   - it speaks the DevTools protocol on a pipe (reads fd 3, writes fd 4, messages ended by NUL);
 *   - it shuts its whole group down when that pipe closes (as Chromium does with --remote-debugging-pipe),
 *     unless it was started with --axf-fake-hang (a hung browser, for the start sweep);
 *   - Test.crash makes the browser process die at once and leave its renderers running (for the crash handling).
 * It answers the calls the service makes and records them (Test.calls). Runtime.evaluate answers the page's words
 * (an address with "human-check" in it reads as a human check page, for the walls' test).
 */
import { spawn } from 'node:child_process';
import { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);

if (args.includes('--type=renderer')) {
  setInterval(() => {}, 1 << 30);
} else {
  const hang = args.includes('--axf-fake-hang');
  for (let i = 0; i < 2; i++) spawn(process.execPath, [self, '--type=renderer'], { stdio: 'ignore' });
  // the DevTools pipe: fd 3 in, fd 4 out (pipes, not files)
  const input = new Socket({ fd: 3, readable: true, writable: false });
  const output = new Socket({ fd: 4, readable: false, writable: true });
  const calls = [];
  const history = [{ id: 1, url: 'about:blank' }];
  let current = 0;
  let cast = null;
  let fetchOn = false;
  const FRAME = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]).toString('base64');
  const emit = (method, params) => output.write(JSON.stringify({ method, params, sessionId: 'S1' }) + '\0');
  const answer = (id, result) => output.write(JSON.stringify({ id, result }) + '\0');
  const navigated = (url) => {
    emit('Page.frameNavigated', { frame: { id: 'F1', url } });
    if (fetchOn) {
      const u = new URL(url);
      emit('Fetch.requestPaused', { requestId: `r-${calls.length}-a`, request: { url: `${u.origin}/app.js` } });
      emit('Fetch.requestPaused', { requestId: `r-${calls.length}-b`, request: { url: 'http://10.0.0.1/internal' } });
    }
  };
  let buf = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buf += chunk;
    let at;
    while ((at = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, at));
      buf = buf.slice(at + 1);
      if (msg.method !== 'Test.calls') calls.push({ method: msg.method, params: msg.params });
      switch (msg.method) {
        case 'Test.calls': answer(msg.id, { calls }); break;
        case 'Test.crash': process.exit(3); break;
        case 'Target.getTargets': answer(msg.id, { targetInfos: [{ targetId: 'T1', type: 'page', url: history[current].url }] }); break;
        case 'Target.attachToTarget': answer(msg.id, { sessionId: 'S1' }); break;
        case 'Fetch.enable': fetchOn = true; answer(msg.id, {}); break;
        case 'Page.startScreencast':
          clearInterval(cast);
          cast = setInterval(() => emit('Page.screencastFrame', { data: FRAME, sessionId: 7, metadata: { deviceWidth: 1280, deviceHeight: 800 } }), 40);
          answer(msg.id, {});
          break;
        case 'Page.stopScreencast': clearInterval(cast); cast = null; answer(msg.id, {}); break;
        case 'Page.navigate': {
          history.splice(current + 1);
          history.push({ id: history.length + 1, url: msg.params.url });
          current = history.length - 1;
          answer(msg.id, { frameId: 'F1' });
          navigated(msg.params.url);
          break;
        }
        case 'Runtime.evaluate': {
          // the page's words: an address with "human-check" in it is a made-up human check page, one with
          // "browser-refused" a made-up site that refuses this browser
          const url = history[current].url;
          const check = url.includes('human-check');
          const refused = url.includes('browser-refused');
          const words = check ? { url, title: 'Just a moment...', text: 'Verify you are human by completing the action below.' } : refused ? { url, title: 'Oops', text: 'Your browser is not supported.' } : { url, title: 'A page', text: 'Hello.' };
          answer(msg.id, { result: { type: 'string', value: JSON.stringify(words) } });
          break;
        }
        case 'Page.getNavigationHistory': answer(msg.id, { currentIndex: current, entries: history }); break;
        case 'Page.navigateToHistoryEntry': {
          const i = history.findIndex((e) => e.id === msg.params.entryId);
          if (i >= 0) current = i;
          answer(msg.id, {});
          navigated(history[current].url);
          break;
        }
        default: answer(msg.id, {});
      }
    }
  });
  const gone = () => { if (!hang) process.kill(0, 'SIGKILL'); };
  input.on('end', gone);
  input.on('error', gone);
  output.on('error', gone);
  setInterval(() => {}, 1 << 30);
}
