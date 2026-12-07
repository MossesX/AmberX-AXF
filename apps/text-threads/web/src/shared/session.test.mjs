// Tests for the admin sign-in helpers. Run by apps/text-threads/test.sh (bundled with esbuild, then node --test).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PRIVATE_LINE, REFUSED_EVENT, currentPage, isAdminApi, parseSession, readSession, reportRefused, sessionProblem, signInPath, signInUrl,
  watchAdminApi,
} from './session.ts';

const ORIGIN = 'https://johnny.amberxai.com';
const HUB = 'https://axhub.amberxai.com/auth/login';
const place = (pathname, search = '', hash = '') => ({ origin: ORIGIN, pathname, search, hash });
const answering = (status, body) => async () => new Response(body === undefined ? 'not json' : JSON.stringify(body), { status });

test('the wall answering 401 means signed out', async () => {
  assert.deepEqual(await readSession(answering(401, { error: { code: 'denied' } })), { state: 'signed-out', name: '', hubLogin: '' });
});

test('the server says who is signed in', async () => {
  assert.deepEqual(await readSession(answering(200, { state: 'admin', admin: true, name: 'brett', hubLogin: HUB })), { state: 'admin', name: 'brett', hubLogin: HUB });
  assert.equal((await readSession(answering(200, { state: 'unverified', name: '', hubLogin: HUB }))).state, 'unverified');
  assert.equal((await readSession(answering(200, { state: 'not-admin', name: 'gina', hubLogin: '' }))).name, 'gina');
});

test('no answer, a server error or a strange answer is unknown, never "signed out"', async () => {
  assert.equal((await readSession(async () => { throw new TypeError('offline'); })).state, 'unknown');
  assert.equal((await readSession(answering(500, { detail: 'boom' }))).state, 'unknown');
  assert.equal((await readSession(answering(200))).state, 'unknown');
  assert.equal(parseSession({ state: 'root' }).state, 'unknown');
  assert.equal(parseSession(null).state, 'unknown');
});

test('a hub sign-in address that is not http(s) is dropped', () => {
  assert.equal(parseSession({ state: 'not-admin', hubLogin: 'javascript:alert(1)' }).hubLogin, '');
});

test('the sign-in address carries the page to come back to', () => {
  assert.equal(currentPage(place('/threads/42', '?q=hi', '#m7')), '/threads/42?q=hi#m7');
  assert.equal(signInPath('/threads/42?q=hi'), '/api/session/signin?next=%2Fthreads%2F42%3Fq%3Dhi');
  assert.equal(signInPath('//evil.example'), '/api/session/signin?next=%2F');
  assert.equal(signInPath('https://evil.example'), '/api/session/signin?next=%2F');
});

test('signed out: Sign in goes through this site, so the wall sends the browser to the hub and back', () => {
  assert.equal(signInUrl({ state: 'signed-out', hubLogin: '' }, place('/threads')), '/api/session/signin?next=%2Fthreads');
  assert.equal(signInUrl({ state: 'signed-out', hubLogin: HUB }, place('/upload')), '/api/session/signin?next=%2Fupload');
});

test('signed in at the hub but not accepted here: Sign in opens the hub sign-in, set to come back', () => {
  const url = signInUrl({ state: 'not-admin', hubLogin: HUB }, place('/threads/3'));
  assert.equal(url, `${HUB}?rd=${encodeURIComponent(`${ORIGIN}/api/session/signin?next=%2Fthreads%2F3`)}`);
  assert.equal(new URL(new URL(url).searchParams.get('rd')).searchParams.get('next'), '/threads/3');
  assert.equal(signInUrl({ state: 'unverified', hubLogin: '' }, place('/threads')), '/api/session/signin?next=%2Fthreads');
});

test('the splash says it is private, and says why when signing in did not open the viewer', () => {
  assert.match(PRIVATE_LINE, /private/i);
  assert.equal(sessionProblem({ state: 'signed-out', name: '' }), '');
  assert.equal(sessionProblem({ state: 'admin', name: 'brett' }), '');
  assert.match(sessionProblem({ state: 'not-admin', name: 'gina' }), /as gina.*admin/);
  assert.match(sessionProblem({ state: 'unverified', name: '' }), /install-text-threads\.sh/);
  assert.match(sessionProblem({ state: 'unknown', name: '' }), /could not be reached/);
});

test('the admin API is watched; the share API, the session probe, pages and other sites are not', () => {
  for (const url of ['/api/threads', '/api/threads/3/messages?limit=50', `${ORIGIN}/api/imports`, '/api/uploads/abc/chunks/1']) assert.equal(isAdminApi(url, ORIGIN), true, url);
  for (const url of ['/api/share/tok', '/api/share/tok/unlock', '/api/session', '/api/session/signin?next=/', '/threads', '/s/tok', 'https://axhub.amberxai.com/api/threads']) assert.equal(isAdminApi(url, ORIGIN), false, url);
});

test('a refused admin call is reported; the answer is handed on untouched', async () => {
  const answers = { '/api/threads': 401, '/api/imports': 403, '/api/share/tok': 401, '/api/shares': 200 };
  let events = 0;
  const win = {
    location: { origin: ORIGIN },
    fetch: async (input) => new Response('{}', { status: answers[new URL(typeof input === 'string' || input instanceof URL ? input : input.url, ORIGIN).pathname] ?? 404 }),
    dispatchEvent: (e) => { if (e.type === REFUSED_EVENT) events += 1; return true; },
  };
  const original = win.fetch;
  const unwatch = watchAdminApi(win);
  assert.equal((await win.fetch('/api/threads')).status, 401);
  assert.equal(events, 1);
  assert.equal((await win.fetch(new URL('/api/imports', ORIGIN))).status, 403);
  assert.equal(events, 2);
  assert.equal((await win.fetch(new Request(`${ORIGIN}/api/threads`))).status, 401);
  assert.equal(events, 3);
  await win.fetch('/api/share/tok'); // a locked share link is the share page's own business
  await win.fetch('/api/shares');
  await win.fetch('/api/nothing');
  assert.equal(events, 3);
  unwatch();
  assert.equal(win.fetch, original);
});

test('reporting with no window (a unit test, a server render) does nothing', () => {
  assert.doesNotThrow(() => reportRefused(undefined));
  let seen = '';
  reportRefused({ dispatchEvent: (e) => { seen = e.type; return true; } });
  assert.equal(seen, REFUSED_EVENT);
});
