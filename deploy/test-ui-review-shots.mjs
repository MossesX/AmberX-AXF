// node deploy/test-ui-review-shots.mjs — the one UI Review shots rule (ui-review-shots@1, deploy/ui-review-shots.mjs).
//
// Rules 41 and 67 of the Tighten Up Watchdog review as one job: a build that changed UI and has no shots in the live
// UI Review gets them captured and submitted by the VPS (desktop + phone, through review.mjs), and after the install
// the submitted screens must really be in the live console; a miss is a systems check item. The pure parts first, then
// the job on fake IO, then the real UI Review CLI on a scratch data folder (what submitArgs sends is taken).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from './ui-review-shots.mjs';
import * as B from '../framework/core/build-rules.mjs';

const NOW = new Date('2026-12-08T20:05:00.000Z'); // 3:05 PM ET
const UI_FILES = ['apps/console-web/plugins/watchdog-status/web/index.tsx', 'apps/console-web/plugins/watchdog-status/web/status.css'];
const build = (more = {}) => ({ id: 'watchdog-status-card', title: 'Watchdog status card on the home screen', branch: 'claude/watchdog-status-card', pr: '#1200', steps: [{ id: 's1', text: 'The card', branch: 'claude/watchdog-status-card--s1' }], ...more });
const merged = (more = {}) => build({ landed: { mergedAt: '2026-12-08T19:00:00Z', sha: 'a'.repeat(40), pr: 1200, installOk: true }, ...more });
const item = (id, shots, more = {}) => ({ id, kind: 'screen', title: 'x', build: 'watchdog-status-card', branch: 'claude/watchdog-status-card', pr: null, status: 'waiting', shots: shots.map((n) => ({ src: `items/${id}/${n}`, device: /phone/.test(n) ? 'phone' : 'desktop', name: n })), ...more });

/** Fake IO: a live console (items + pictures + alerts) and a capture that writes nothing but names. */
function fakeIo({ files = UI_FILES, items = [], installed = false, checkout = '/wt', pics = null, lose = false, dead = [], submitFails = '', listFails = '' } = {}) {
  const io = {
    live: [...items], calls: [], alerts: [], resolved: [],
    plugins: () => ({ 'watchdog-status': 'Watchdog status' }),
    changedFiles: () => files,
    listItems: () => { if (listFails) throw new Error(listFails); return io.live; },
    installed: () => installed,
    checkout: () => checkout,
    capture: ({ repo, shots }) => { io.calls.push({ capture: { repo, shots } }); return pics ?? shots.flatMap((s) => s.viewports.map((v) => `/tmp/after/${s.name}-${v}.png`)); },
    submit: (args) => {
      io.calls.push({ submit: args });
      if (submitFails) throw new Error(submitFails);
      const id = `r-20261208-vps${io.calls.length}`;
      const names = args[args.indexOf('--shots') + 1].split(',').map((f) => f.split('/').pop());
      if (!lose) io.live.push(item(id, names, { build: args[args.indexOf('--build') + 1] }));
      return { ok: true, item: { id } };
    },
    opens: (src) => !dead.includes(src),
    alert: (a) => { io.alerts.push(a); return true; },
    resolveAlert: (k) => { io.resolved.push(k); return true; },
  };
  return io;
}
const fresh = () => ({ $axf: S.SCHEMA, builds: {}, findings: {} });
const run = (io, state, more = {}) => S.checkBuild({ build: build(), io, state, now: () => NOW, ...more });

test('the build-rules row is a valid build-rule@1, owned by the VPS, and takes in the merged rule', () => {
  assert.deepEqual(B.ruleErrors(B.normRule(S.RULE)), []);
  assert.deepEqual([S.RULE.id, S.RULE.doer, S.RULE.phase, S.RULE.check, S.RULE.autofix, S.RULE.when.ui], ['ui-review-submit', 'vps', 'after', 'gate:ui-review', 'ui-review-submit', true]);
  assert.ok(B.FIXERS.includes(S.RULE.autofix));
  assert.equal(S.MERGED_RULE, 'ui-review-posted'); assert.deepEqual([...S.RULES], [41, 67]);
  for (const w of ['desktop and phone', 'captures the missing ones', 'review.mjs', 'installed', 'live console', 'systems check item']) assert.ok(S.RULE.text.includes(w), w);
  // the header carries the same row
  const head = readFileSync(new URL('./ui-review-shots.mjs', import.meta.url), 'utf8').split('*/')[0].replace(/\n \*\s+/g, ' ').replace(/`/g, '');
  assert.ok(head.includes(S.RULE.title)); assert.ok(head.includes(S.RULE.text.replace(/`/g, '')));
});

test('changed UI: the files decide when there are any, else the flag, else the words', () => {
  assert.equal(S.changedUi(build(), UI_FILES), true);
  assert.equal(S.changedUi(build(), ['deploy/ui-review-shots.mjs', 'deploy/test-ui-review-shots.mjs']), false, 'words say "screen", files are scripts');
  assert.equal(S.changedUi(build(), ['apps/console-web/plugins/x/web/test/a.test.tsx']), false, 'tests are not UI');
  assert.equal(S.changedUi(build({ ui: false })), false);
  assert.equal(S.changedUi({ id: 'x', title: 'Rotate the backup key' }), false);
  assert.equal(S.changedUi(build()), true, 'no files, no flag: the words');
});

test('the live items of a build: by build id, by any of its branches, by its PR; coverage counts real pictures only', () => {
  const items = [item('a', ['real-home-desktop.png']), item('b', ['x-phone.png'], { build: '', branch: 'claude/watchdog-status-card--s1' }), item('c', ['y-phone.png'], { build: '', branch: '', pr: 1200 }),
    item('d', ['z-phone.png'], { build: 'other', branch: 'claude/other' }), { id: 'pack:p1', build: 'watchdog-status-card', shots: [] }];
  assert.deepEqual(S.itemsFor(items, build()).map((i) => i.id), ['a', 'b', 'c']);
  assert.deepEqual(S.coverage([item('a', ['real-home-desktop.png'])]), { items: 1, desktop: 1, phone: 0, missing: ['phone'] });
  assert.deepEqual(S.coverage([item('p', ['predicted-home-phone.png', 'before-home-desktop.png'])]).missing, ['desktop', 'phone'], 'a mockup and a before are not shots of the build');
  assert.deepEqual(S.coverage([item('a', ['a-desktop.png', 'a-phone.png'])]).missing, []);
  assert.deepEqual(S.coverage([]).missing, ['desktop', 'phone']);
});

test('the capture plan covers the missing viewports of the build\'s screens; the group and the submit are the rule\'s', () => {
  const plan = S.capturePlanFor(build(), UI_FILES, ['phone'], { plugins: { 'watchdog-status': 'Watchdog status' } });
  assert.ok(plan.shots.length >= 1);
  for (const s of plan.shots) { assert.match(s.name, /^real-/); assert.deepEqual(s.viewports, ['phone']); assert.ok(s.steps[0].search); }
  assert.ok(plan.screens.some((s) => s.id === 'plugin-watchdog-status'));
  const none = S.capturePlanFor({ id: 'q', title: 'Quiet thing' }, [], ['desktop', 'phone']);
  assert.deepEqual([none.shots.length, none.skipped.length], [0, 1], 'a screen no search reaches has no capture');

  assert.equal(S.groupName('watchdog-status-card', NOW), 'watchdog-status-card - Dec 8 3:05 PM');
  const a = S.submitArgs({ build: build(), files: ['/t/real-home-desktop.png', '/t/real-home-phone.png'], screens: plan.screens, now: NOW });
  const flag = (k) => a[a.indexOf(k) + 1];
  assert.equal(a[0], 'submit');
  assert.deepEqual([flag('--kind'), flag('--build'), flag('--branch'), flag('--pr'), flag('--source'), flag('--by'), flag('--group')], ['screen', 'watchdog-status-card', 'claude/watchdog-status-card', '1200', 'headless', 'build:watchdog-status-card', 'watchdog-status-card - Dec 8 3:05 PM']);
  assert.equal(flag('--shots'), '/t/real-home-desktop.png,/t/real-home-phone.png');
  assert.ok(flag('--single-option') && flag('--name') && flag('--app') && flag('--screen'));
  assert.ok(a.includes('--console'), 'it goes to the live console, never to a worktree');
});

test('a build that changed no UI is left alone', async () => {
  const io = fakeIo({ files: ['deploy/x.mjs'] }); const state = fresh();
  const r = await run(io, state);
  assert.deepEqual([r.ui, r.ok, r.action, io.calls.length, io.alerts.length], [false, true, 'none', 0, 0]);
  assert.equal(state.builds['watchdog-status-card'].ui, false);
});

test('a UI build with its shots already in UI Review: nothing is captured', async () => {
  const io = fakeIo({ items: [item('mine', ['a-desktop.png', 'a-phone.png'])] }); const state = fresh();
  const r = await run(io, state);
  assert.deepEqual([r.ui, r.ok, r.action, r.missing, io.calls.length], [true, true, 'none', [], 0]);
  assert.equal(r.verified, false, 'not installed yet: the check waits');
});

test('a UI build with no shots: the VPS captures desktop + phone and submits them through review.mjs', async () => {
  const io = fakeIo(); const state = fresh();
  const r = await run(io, state);
  assert.deepEqual([r.ok, r.action, r.missing], [true, 'submitted', ['desktop', 'phone']]);
  const cap = io.calls[0].capture; const sub = io.calls[1].submit;
  assert.equal(cap.repo, '/wt'); assert.deepEqual(cap.shots[0].viewports, ['desktop', 'phone']);
  assert.ok(sub.includes('--console')); assert.match(sub[sub.indexOf('--shots') + 1], /-desktop\.png.*-phone\.png/);
  assert.equal(r.submitted.length, 1); assert.deepEqual(r.submitted[0].viewports.sort(), ['desktop', 'phone']);
  assert.deepEqual(state.builds['watchdog-status-card'].submitted.map((s) => s.id), [r.submitted[0].id], 'what was sent is remembered for the check after the install');
  assert.deepEqual(S.coverage(S.itemsFor(io.live, build())).missing, []);
  // the next pass sends nothing twice
  const again = await run(io, state);
  assert.deepEqual([again.action, io.calls.length], ['none', 2]);
});

test('only the missing viewport is captured', async () => {
  const io = fakeIo({ items: [item('mine', ['a-desktop.png'])] });
  const r = await run(io, fresh());
  assert.deepEqual(r.missing, ['phone']); assert.deepEqual(io.calls[0].capture.shots[0].viewports, ['phone']);
  assert.match(io.calls[1].submit[io.calls[1].submit.indexOf('--name') + 1], /phone shots$/);
});

test('--dry-run and --no-capture capture nothing', async () => {
  const io = fakeIo(); const state = fresh();
  assert.equal((await run(io, state, { dry: true })).action, 'would-capture');
  assert.deepEqual([io.calls.length, Object.keys(state.findings).length], [0, 0]);
  const r = await run(fakeIo({ installed: true }), fresh(), { capture: false, build: merged() });
  assert.deepEqual([r.ok, r.misses.map((m) => m.code)], [false, ['shots-missing']], 'installed with no shots and no capture is a miss');
});

test('after the install the submitted screens are checked in the live console; all there = verified', async () => {
  const io = fakeIo({ installed: true }); const state = fresh();
  const r = await run(io, state, { build: merged() });
  assert.deepEqual([r.action, r.installed, r.verified, r.ok, io.alerts.length], ['submitted', true, true, true, 0]);
  assert.equal(state.builds['watchdog-status-card'].verifiedAt, NOW.toISOString());
  assert.deepEqual(S.sweepList([merged()], state, { now: NOW.getTime() }), [], 'a verified build is done');
});

test('a submitted item that is not in the live console after the install is a systems check item, raised once', async () => {
  const io = fakeIo({ installed: true, lose: true }); const state = fresh();
  const r = await run(io, state, { build: merged() });
  assert.equal(r.ok, false); assert.deepEqual(r.misses.map((m) => m.code), ['item-missing', 'shots-missing']);
  const f = state.findings['watchdog-status-card'];
  assert.deepEqual([f.state, f.build, f.since, f.alertedAt], ['open', 'watchdog-status-card', NOW.toISOString(), NOW.toISOString()]);
  assert.equal(io.alerts.length, 1);
  const a = io.alerts[0];
  assert.deepEqual([a.source, a.key, a.severity], ['system', 'system:ui-review-shots:watchdog-status-card', 'error']);
  assert.match(a.body, /node deploy\/ui-review-shots\.mjs run watchdog-status-card/); assert.match(a.body, /review\.mjs submit/);
  assert.match(a.link, /^(view:|settings:|https?:\/\/)/, 'a link the alert hub takes');
  // the same miss on the next pass: kept, not alerted again (capture off so the pass only checks)
  const later = new Date(NOW.getTime() + 600_000);
  const again = await S.checkBuild({ build: merged(), io, state, now: () => later, capture: false });
  assert.equal(again.alerted, false); assert.equal(io.alerts.length, 1);
  assert.equal(state.findings['watchdog-status-card'].since, NOW.toISOString(), 'since stays the first time');
  assert.equal(S.sweepList([merged()], state, { now: later.getTime() + 30 * 86_400_000 }).length, 1, 'an open miss stays on the sweep however old');
});

test('a picture that does not open from the live console is a miss; when it opens again the item closes', async () => {
  const live = [item('mine', ['a-desktop.png', 'a-phone.png'])];
  const io = fakeIo({ installed: true, items: live, dead: ['items/mine/a-phone.png'] }); const state = fresh();
  const r = await run(io, state, { build: merged() });
  assert.deepEqual(r.misses.map((m) => m.code), ['picture-missing']); assert.match(r.misses[0].why, /items\/mine\/a-phone\.png/);
  assert.equal(io.calls.length, 0, 'the shots are there: nothing is captured');
  const ok = fakeIo({ installed: true, items: live });
  const r2 = await run(ok, state, { build: merged() });
  assert.deepEqual([r2.ok, r2.action, r2.verified], [true, 'cleared', true]);
  assert.deepEqual(ok.resolved, ['system:ui-review-shots:watchdog-status-card']); assert.equal(state.findings['watchdog-status-card'], undefined);
});

test('shots that cannot be captured or sent are a miss with the reason', async () => {
  const cases = [
    [fakeIo({ checkout: '' }), 'cannot-capture', /no checkout/],
    [fakeIo({ pics: [] }), 'capture-failed', /gave no/],
    [fakeIo({ pics: ['/t/real-x-desktop.png'] }), 'capture-failed', /no phone/],
    [fakeIo({ submitFails: 'console 502: Bad Gateway' }), 'send-failed', /502/],
  ];
  for (const [io, code, why] of cases) {
    const state = fresh(); const r = await run(io, state);
    assert.deepEqual([r.ok, r.misses[0].code], [false, code]); assert.match(r.misses[0].why, why);
    assert.equal(io.alerts.length, 1, code); assert.ok(state.findings['watchdog-status-card']);
  }
  // half a capture is still sent: the desktop shot goes in, the phone one is the miss
  const half = fakeIo({ pics: ['/t/real-x-desktop.png'] }); const r = await run(half, fresh());
  assert.equal(r.submitted.length, 1); assert.deepEqual(r.submitted[0].viewports, ['desktop']);
  const quiet = await S.checkBuild({ build: { id: 'q', title: 'Quiet thing', ui: true, pr: '#9' }, io: fakeIo({ files: [] }), state: fresh(), now: () => NOW });
  assert.equal(quiet.misses[0].code, 'cannot-capture'); assert.match(quiet.misses[0].why, /by hand/);
});

test('a console that cannot be read is no verdict: nothing captured, no item raised', async () => {
  const io = fakeIo({ listFails: 'console 503' }); const state = fresh();
  const r = await run(io, state);
  assert.deepEqual([r.ok, r.action, r.misses.length, io.calls.length, io.alerts.length], [false, 'skipped', 0, 0, 0]);
  assert.match(r.why, /not read: console 503/);
});

test('the sweep looks at recent builds with a PR or a merge, and skips what is settled', () => {
  const now = NOW.getTime();
  const old = merged({ id: 'old', landed: { mergedAt: '2026-11-01T00:00:00Z', sha: 'b'.repeat(40) } });
  const noPr = { id: 'idea', title: 'x', updatedAt: NOW.toISOString() };
  const open = build({ id: 'open', updatedAt: NOW.toISOString() });
  const state = fresh(); state.builds.done = { ui: false };
  const list = S.sweepList([merged(), old, noPr, open, merged({ id: 'done' })], state, { now });
  assert.deepEqual(list.map((b) => b.id), ['watchdog-status-card', 'open']);
});

test('state round trip, and the merge is read off the record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-review-shots-'));
  assert.deepEqual(S.readState(dir), fresh());
  const state = fresh(); state.builds.b = { submitted: [{ id: 'r-1' }] };
  S.writeState(state, dir); assert.deepEqual(S.readState(dir), state);
  assert.deepEqual(S.mergeOf(build({ landing: { lastMerge: { at: '2026-12-08T19:00:00Z', sha: 'c'.repeat(40), pr: 7 } } })), { merged: true, mergedAt: '2026-12-08T19:00:00Z', sha: 'c'.repeat(40), pr: 7 });
  assert.deepEqual(S.mergeOf(build()), { merged: false, mergedAt: '', sha: '', pr: 1200 });
  assert.deepEqual(S.consoleEnv({ AXF_CONSOLE_URL: 'http://c/', AXF_TOKEN: 't', AXF_CONSOLE_ENV: '/nonexistent' }), { url: 'http://c', tok: 't' });
});

test('the real UI Review CLI takes what the job submits, and the job reads it back', () => {
  const cli = S.reviewCli();
  assert.match(cli, /review\.mjs$/, 'found by the ui-review@1 service it provides');
  const dir = mkdtempSync(join(tmpdir(), 'ui-review-shots-cli-'));
  const pics = ['real-home-desktop.png', 'real-home-phone.png'].map((n) => { const f = join(dir, n); writeFileSync(f, 'png'); return f; });
  const env = { ...process.env, AXF_UI_REVIEW_DIR: join(dir, 'data'), CLAUDECODE: '', CLAUDE_CODE_SESSION_ID: '' };
  const args = S.submitArgs({ build: build(), files: pics, screens: [{ id: 'home', app: 'console-web', title: 'Home' }], now: NOW }).filter((a) => a !== '--console'); // the scratch data folder stands in for the console
  const sub = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
  assert.equal(sub.status, 0, sub.stderr);
  const sent = JSON.parse(sub.stdout).item;
  assert.deepEqual([sent.build.id, sent.source, sent.submittedBy, sent.group.name], ['watchdog-status-card', 'headless', { type: 'build', id: 'watchdog-status-card' }, 'watchdog-status-card - Dec 8 3:05 PM']);
  const list = spawnSync(process.execPath, [cli, 'list', '--json'], { env, encoding: 'utf8' });
  const mine = S.itemsFor(JSON.parse(list.stdout).items, build());
  assert.deepEqual(mine.map((i) => i.id), [sent.id]);
  assert.deepEqual(S.coverage(mine), { items: 1, desktop: 1, phone: 1, missing: [] });
  assert.deepEqual(S.verifyMisses({ submitted: [{ id: sent.id }], items: mine, opens: {} }), []);
});
