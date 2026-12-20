// @ts-nocheck: a Node test, not part of the console's build
/** Approvals (veto) banner self-test: the alarm model. node --experimental-strip-types apps/console-web/plugins/approvals-banner/test.mts */
import assert from 'node:assert/strict';
import { feedTee, FEED_MAX_BYTES, HEARD_MAX, relayAction, relayDecide, relayHosts, relayVoiceDecide, viaLabel } from './web/relay.ts';
import { nextPopup, vetoGone } from './web/popup.ts';
import { migrateOverlay, OVERLAY_DEFAULTS, OVERLAY_KEYS as O, overlayBridge, overlayConfig, overlayItems, overlayUrlAllowed, overlayVerbUrl, parseOverlayChange, parseOverlayVerb, readsFeed, RETIRED_KEYS as R, viewTarget } from './web/overlay.ts';
import { ALARM_DEFAULTS, ALARM_KEYS as K, NOTICE_DEFAULTS, noticeConfig, alarmConfig, alarmDue, alarmLength, nativeAlarmConfig, ringingAt, soundAllowed, startSeconds, START_AT, TONES, tonesOf, VIBRATIONS, volumeAt } from './web/alarm.ts';

let n = 0;
const t = (name: string, f: () => void) => { try { f(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const cfgOf = (o: Record<string, unknown>) => alarmConfig((k) => o[k]);

// The overlay's settings: the same defaults and clamps as Java ApprovalOverlayRules.
t('overlay defaults', () => assert.deepEqual(overlayConfig(() => undefined), OVERLAY_DEFAULTS));
t('overlay clamps and fallbacks', () => {
  const c = overlayConfig((k) => ({ [O.top]: 400, [O.size]: 'huge', [O.edge]: 'start', [O.idleOpacity]: '5', [O.shrinkAfterSec]: -2, [O.expand]: 'held' } as Record<string, unknown>)[k]);
  assert.deepEqual([c.top, c.size, c.edge, c.idleOpacity, c.shrinkAfterSec, c.expand], [90, 'small', 'start', 40, 0, 'held']);
});
t('one on/off setting: the retired float / pages settings are gone from the config', () => {
  const c = overlayConfig(() => undefined) as Record<string, unknown>;
  assert.equal('idleVisible' in c, false);
  assert.equal('pages' in c, false);
});
t('overlay changes by name (voice and actions)', () => {
  assert.deepEqual(parseOverlayChange('off', ''), { key: O.on, value: false });
  assert.deepEqual(parseOverlayChange('size', 'big'), { key: O.size, value: 'large' });
  assert.deepEqual(parseOverlayChange('position', 'left'), { key: O.edge, value: 'start' });
  assert.deepEqual(parseOverlayChange('top', '40%'), { key: O.top, value: 40 });
  assert.deepEqual(parseOverlayChange('opens', 'always'), { key: O.expand, value: 'every' });
  assert.ok('error' in parseOverlayChange('colour', 'red'));
  assert.ok('error' in parseOverlayChange('size', 'tiny'));
  assert.ok('error' in parseOverlayChange('pages', 'chrome'), 'pages is retired');
  assert.ok('error' in parseOverlayChange('idle', 'off'), 'idleVisible is retired');
});
t('settings from the float and pages builds move over once, nothing lost', () => {
  const runtimeGet = (o: Record<string, unknown>) => (k: string) => (k in o ? o[k] : null); // the runtime answers null for unsaved keys
  assert.equal(migrateOverlay(runtimeGet({})), null, 'nothing saved: nothing to move');
  assert.deepEqual(migrateOverlay(runtimeGet({ [R.idleVisible]: false })), { [R.idleVisible]: null, [O.idleOpacity]: 40 }, 'hidden when idle → faintest toolbar');
  assert.deepEqual(migrateOverlay(runtimeGet({ [R.idleVisible]: true, [R.pages]: 'browser' })), { [R.idleVisible]: null, [R.pages]: null });
  assert.equal(migrateOverlay(runtimeGet({ [R.idleVisible]: null, [R.pages]: null })), null, 'already moved: runs once');
});
t('overlay verbs: overlay.expand, overlay.collapse, overlay.open {url}', () => {
  assert.deepEqual(parseOverlayVerb('expand'), { verb: 'expand' });
  assert.deepEqual(parseOverlayVerb('full screen'), { verb: 'expand' });
  assert.deepEqual(parseOverlayVerb('collapse'), { verb: 'collapse' });
  assert.deepEqual(parseOverlayVerb('open', 'https://console.amberxai.com/?axf-view=builds'), { verb: 'open', url: 'https://console.amberxai.com/?axf-view=builds' });
  assert.deepEqual(parseOverlayVerb('open', ''), { verb: 'expand' }, 'open with no page expands on the last one');
  assert.ok('error' in (parseOverlayVerb('open', 'https://evil.example/') as object), 'only Brett\'s own pages');
  // the older approvals.overlay words keep working
  assert.deepEqual(parseOverlayVerb('page', 'https://axhub.amberxai.com/x'), { verb: 'open', url: 'https://axhub.amberxai.com/x' });
  assert.deepEqual(parseOverlayVerb('page', ''), { verb: 'expand' });
  assert.deepEqual(parseOverlayVerb('close-page', ''), { verb: 'collapse' });
  assert.deepEqual(parseOverlayVerb('bar'), { verb: 'bar-open' });
  assert.deepEqual(parseOverlayVerb('bar', 'off'), { verb: 'bar-close' });
  assert.equal(parseOverlayVerb('size', 'large'), null, 'a setting, not a verb');
});
t('overlay pages: https on amberxai.com only', () => {
  assert.ok(overlayUrlAllowed('https://console.amberxai.com/'));
  assert.ok(overlayUrlAllowed('https://amberxai.com/'));
  assert.ok(!overlayUrlAllowed('http://console.amberxai.com/'));
  assert.ok(!overlayUrlAllowed('https://amberxai.com.evil.example/'));
  assert.ok(!overlayUrlAllowed('https://user:pw@console.amberxai.com/'));
  assert.ok(!overlayUrlAllowed('javascript:alert(1)'));
});
t('verbs ride amberx.open_url as a console URL (Java OverlayPageRules.verb reads it)', () => {
  assert.equal(overlayVerbUrl('expand'), 'https://console.amberxai.com/?axf-overlay=expand');
  assert.equal(overlayVerbUrl('collapse', '', 'https://c.amberxai.com/'), 'https://c.amberxai.com/?axf-overlay=collapse');
  assert.equal(overlayVerbUrl('open', 'https://console.amberxai.com/x'), 'https://console.amberxai.com/x');
});
t('the overlay browser bridge is found only when it is really there', () => {
  assert.equal(overlayBridge({}), null);
  assert.equal(overlayBridge({ AmberxOverlay: { collapse: 1 } }), null);
  const b = { collapse() {}, open() {}, state: () => '{}' };
  assert.equal(overlayBridge({ AmberxOverlay: b }), b);
});

t('defaults', () => assert.deepEqual(cfgOf({}), ALARM_DEFAULTS));
t('values clamped', () => {
  const c = cfgOf({ [K.volume]: -5, [K.repeat]: 99, [K.ringSeconds]: '12', [K.louderSeconds]: 'x', [K.repeatGapSeconds]: 1000 });
  assert.deepEqual([c.volume, c.repeat, c.ringSeconds, c.louderSeconds, c.repeatGapSeconds], [0, 10, 12, ALARM_DEFAULTS.louderSeconds, 300]);
});
t('unknown choices fall back', () => {
  const c = cfgOf({ [K.tone]: 'bogus', [K.vibration]: 'bogus', [K.startAt]: 'bogus' });
  assert.deepEqual([c.tone, c.vibration, c.startAt], [ALARM_DEFAULTS.tone, ALARM_DEFAULTS.vibration, ALARM_DEFAULTS.startAt]);
});
t('own sound needs an audio data URL', () => {
  assert.equal(cfgOf({ [K.tone]: 'custom' }).tone, ALARM_DEFAULTS.tone);
  assert.equal(cfgOf({ [K.tone]: 'custom', [K.customSound]: 'data:text/html;base64,PGI+' }).tone, ALARM_DEFAULTS.tone);
  assert.equal(cfgOf({ [K.tone]: 'custom', [K.customSound]: 'data:audio/ogg;base64,T2dnUw==' }).tone, 'custom');
  assert.equal(cfgOf({ [K.tone]: 'custom', [K.customSound]: `data:audio/ogg;base64,${'A'.repeat(1_600_000)}` }).tone, ALARM_DEFAULTS.tone);
});
t('start points', () => {
  assert.deepEqual(START_AT.map((s) => startSeconds({ startAt: s.value })), [Infinity, 60, 30, 10, 0]);
  const c = cfgOf({ [K.enabled]: true, [K.startAt]: 'run' });
  assert.equal(alarmDue(c, { secondsLeft: 1 }), false);
  assert.equal(alarmDue(c, { secondsLeft: 0 }), true);
  assert.equal(alarmDue(cfgOf({ [K.enabled]: true, [K.startAt]: '60' }), { secondsLeft: 60 }), true);
});
t('no alarm by default (Brett, Nov 8 2026: one normal notice per hold, no alarm, no repeat at 30 s)', () => {
  assert.equal(ALARM_DEFAULTS.enabled, false);
  assert.equal(K.enabled, 'approvals-banner.alarm.on', 'a new key, so an old saved "on" never rings again');
  assert.equal(alarmDue(cfgOf({}), { secondsLeft: 30 }), false);
  assert.equal(alarmDue(cfgOf({ 'approvals-banner.alarm.enabled': true }), { secondsLeft: 0 }), false);
  assert.deepEqual([ALARM_DEFAULTS.throughSilent, ALARM_DEFAULTS.repeat, ALARM_DEFAULTS.vibration, ALARM_DEFAULTS.tone], [false, 1, 'none', 'notification']);
  assert.deepEqual(noticeConfig(() => undefined), NOTICE_DEFAULTS);
  assert.deepEqual(NOTICE_DEFAULTS, { sound: true, vibrate: false, repeat: false });
  const nat = nativeAlarmConfig(cfgOf({}), noticeConfig(() => undefined));
  assert.deepEqual([nat.enabled, nat.noticeSound, nat.noticeVibrate, nat.noticeRepeat], [false, true, false, false]);
  const loud = noticeConfig((k) => ({ [K.noticeSound]: false, [K.noticeVibrate]: true, [K.noticeRepeat]: true } as Record<string, unknown>)[k]);
  assert.deepEqual(loud, { sound: false, vibrate: true, repeat: true });
});
t('quiet when shelved, approved or off', () => {
  const c = cfgOf({ [K.enabled]: true, [K.startAt]: 'start' });
  assert.equal(alarmDue(c, { secondsLeft: 80, shelved: true }), false);
  assert.equal(alarmDue(c, { secondsLeft: 80, approvedNow: true }), false);
  assert.equal(alarmDue(cfgOf({ [K.enabled]: false, [K.startAt]: 'start' }), { secondsLeft: 0 }), false);
});
t('rings, gaps, repeats, end', () => {
  const r = { ringSeconds: 4, repeat: 3, repeatGapSeconds: 2 };
  assert.equal(alarmLength(r), 16);
  assert.deepEqual([0, 3.9, 4, 5.9, 6, 10, 12, 15.9, 16].map((s) => ringingAt(r, s)), [true, true, false, false, true, false, true, true, false]);
  assert.equal(ringingAt(r, -1), false);
});
t('gets louder over time, per ring', () => {
  const v = { volume: 100, louder: true, louderSeconds: 4, ringSeconds: 4, repeatGapSeconds: 2 };
  assert.ok(Math.abs(volumeAt(v, 0) - 0.2) < 1e-9);
  assert.ok(Math.abs(volumeAt(v, 2) - 0.6) < 1e-9);
  assert.ok(Math.abs(volumeAt(v, 4) - 1) < 1e-9);
  assert.ok(Math.abs(volumeAt(v, 6) - 0.2) < 1e-9, 'the next ring starts quiet again');
  assert.equal(volumeAt({ ...v, louder: false, volume: 40 }, 0), 0.4);
});
t('phone config', () => {
  const nat = nativeAlarmConfig(cfgOf({ [K.startAt]: 'start', [K.vibration]: 'none', [K.throughSilent]: false }));
  assert.deepEqual([nat.startSeconds, nat.vibration, nat.throughSilent, nat.customSound], [-1, [], false, '']);
  const own = nativeAlarmConfig(cfgOf({ [K.tone]: 'custom', [K.customSound]: 'data:audio/ogg;base64,T2dnUw==' }));
  assert.equal(own.customSound, 'data:audio/ogg;base64,T2dnUw==');
});
t('every built-in tone plays something; every vibration is a list', () => {
  for (const tone of TONES) if (tone.value !== 'custom') assert.ok(tonesOf(tone.value).some(([hz]) => hz > 0), tone.value);
  for (const v of VIBRATIONS) assert.ok(Array.isArray(v.pattern));
});
t('sound owner (sound-owner@1): only the owner page rings', () => {
  assert.equal(soundAllowed({}), true); // the console: no owner object, rings as before
  assert.equal(soundAllowed({ __axfSoundOwner: { $axf: 'sound-owner@1', allowed: () => false } }), false); // another AmberX tab owns, or Quiet
  assert.equal(soundAllowed({ __axfSoundOwner: { $axf: 'sound-owner@1', allowed: () => true } }), true);
  assert.equal(soundAllowed({ __axfSoundOwner: { $axf: 'other@1', allowed: () => false } }), true); // not the contract: ignored
});
/* ---- the relay: a tap stays in the console */
const ID = '0123abcd-0123-4abc-8def-0123456789ab';
const posted: unknown[] = [];
const post = (status: number, json: unknown) => async (b: unknown) => { posted.push(b); return { status, json }; };
const at = async (name: string, f: () => Promise<void>) => { try { await f(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; } };
await at('a tap reaches the relay and the hub\'s answer comes back', async () => {
  const r = await relayDecide(post(200, { ok: true, state: 'approved-now', message: 'Done.' }), ID, 'approve-now', 4, true);
  assert.deepEqual(r, { ok: true, state: 'approved-now', message: 'Done.' });
  assert.deepEqual(posted.at(-1), { id: ID, action: 'approve-now', rev: 4 });
});
await at('no tap, no call: a remote dispatch never reaches the relay', async () => {
  const before = posted.length;
  const r = await relayDecide(post(200, { ok: true }), ID, 'approve', null, false);
  assert.equal(r.ok, false); assert.equal(r.code, 'no_tap'); assert.equal(posted.length, before);
});
await at('never ok unless the hub said so', async () => {
  assert.equal((await relayDecide(post(200, {}), ID, 'approve', null, true)).ok, false);
  assert.equal((await relayDecide(post(200, null), ID, 'approve', null, true)).ok, false);
  const refused = await relayDecide(post(200, { ok: false, code: 'too_late', message: 'Too late.' }), ID, 'deny', null, true);
  assert.deepEqual([refused.ok, refused.code, refused.message], [false, 'too_late', 'Too late.']);
  assert.match((await relayDecide(post(403, { detail: 'Only your own signed-in browser can decide' }), ID, 'deny', null, true)).message!, /signed-in browser/);
  const down = await relayDecide(async () => { throw new Error('offline'); }, ID, 'deny', null, true);
  assert.equal(down.code, 'unreachable'); assert.match(down.message!, /Nothing was decided/);
});
t('decisions map to the hub\'s actions', () => {
  assert.equal(relayAction({ kind: 'held' }, 'approve'), 'approve-now');
  assert.equal(relayAction({ kind: 'held' }, 'deny'), 'deny');
  assert.equal(relayAction({ kind: 'approval' }, 'approve'), 'approve');
  assert.equal(relayAction({ kind: 'approval' }, 'decline'), 'decline');
  assert.equal(relayAction({ kind: 'approval' }, 'deny'), 'decline');
});
await at('the seams report in place: no frame, no opened page', async () => {
  const h = relayHosts(post(200, { ok: false, code: 'too_late', message: 'Too late.' }));
  assert.equal(h.approvals.frame, false);
  assert.equal(h.veto.open, undefined);
  assert.equal((globalThis as { navigator?: { userActivation?: unknown } }).navigator?.userActivation, undefined, 'Node has no activation API: the relay falls to the server');
  const v = await h.veto.act!(ID, 'deny');
  assert.deepEqual(v, { ok: false, error: 'Too late.' });
  const a = await h.approvals.decide!({ id: ID, kind: 'approval', title: 'T', revision: 2 } as never, 'approve');
  assert.equal(a.opened, undefined);
});

/* ---- Nov 7 2026: every outcome of a tap comes back with its exact words (never a silent fall-back) */
await at('owner sign-in, expired, already decided, no credential, relay down: the reason in place', async () => {
  const ok = await relayDecide(post(200, { ok: true, via: 'owner', state: 'approved-now', message: 'Approved.' }), ID, 'approve', null, true);
  assert.equal(ok.ok, true);
  const expired = await relayDecide(post(200, { ok: false, code: 'expired', message: 'That request expired.' }), ID, 'approve', null, true);
  assert.deepEqual([expired.ok, expired.code, expired.message], [false, 'expired', 'That request expired.']);
  const decided = await relayDecide(post(200, { ok: false, code: 'decided', message: 'That request was already decided.' }), ID, 'decline', null, true);
  assert.deepEqual([decided.ok, decided.code], [false, 'decided']);
  const none = await relayDecide(post(200, { ok: false, code: 'no_credential', message: 'Nothing was decided: … AXF_HUB_RELAY_USER …' }), ID, 'approve', null, true);
  assert.match(none.message!, /AXF_HUB_RELAY_USER/);
  const hubDown = await relayDecide(post(200, { ok: false, code: 'unreachable', message: "Couldn't reach axHub (ConnectError). Nothing was decided." }), ID, 'approve', null, true);
  assert.match(hubDown.message!, /Nothing was decided/);
  const consoleDown = await relayDecide(post(502, null), ID, 'approve', null, true);
  assert.equal(consoleDown.ok, false);
  assert.ok(consoleDown.message, 'a 502 with no body still says something');
  const h = relayHosts(post(200, { ok: false, code: 'expired', message: 'That request expired.' }));
  const v = await h.veto.act(ID, 'approve-now');
  assert.deepEqual([v.ok, v.error], [false, 'That request expired.']);
  const d = await h.approvals.decide!({ id: ID, kind: 'held', title: 'T', revision: 2 } as never, 'approve');
  assert.deepEqual([d.ok, d.message], [false, 'That request expired.']);
});

/* ---- rule 27: Approve and Deny by Brett's own voice, marked via: voice with the words heard */
await at('a voice decision carries via: voice and the heard words, and the result says so', async () => {
  const r = await relayVoiceDecide(post(200, { ok: true, via: 'voice', heard: 'approve the merge', state: 'approved', message: 'Approved.' }), ID, 'approve', 'approve the merge\u0007', 3);
  assert.deepEqual(posted.at(-1), { id: ID, action: 'approve', rev: 3, via: 'voice', heard: 'approve the merge' });
  assert.deepEqual([r.ok, r.via, r.heard, r.state], [true, 'voice', 'approve the merge', 'approved']);
  assert.equal(viaLabel(r), 'by voice');
  assert.equal(viaLabel({ via: 'browser' }), '');
});
await at('no words, no call; long words are capped', async () => {
  const before = posted.length;
  const r = await relayVoiceDecide(post(200, { ok: true }), ID, 'deny', '  \n ');
  assert.deepEqual([r.ok, r.code, r.via, posted.length], [false, 'no_words', 'voice', before]);
  await relayVoiceDecide(post(200, { ok: true, via: 'voice' }), ID, 'deny', 'x'.repeat(900));
  assert.equal((posted.at(-1) as { heard: string }).heard.length, HEARD_MAX);
});
await at('voice without his hub session, a refused caller, a dead relay: never ok, still via voice', async () => {
  const none = await relayVoiceDecide(post(200, { ok: false, code: 'voice_needs_session', via: 'voice', message: 'Nothing was decided: … your own signed-in axHub session …' }), ID, 'approve', 'approve');
  assert.deepEqual([none.ok, none.code, none.via], [false, 'voice_needs_session', 'voice']);
  const token = await relayVoiceDecide(post(403, { detail: 'Only your own signed-in browser can decide' }), ID, 'approve', 'approve');
  assert.deepEqual([token.ok, token.via], [false, 'voice']);
  assert.match(token.message!, /signed-in browser/);
  const down = await relayVoiceDecide(async () => { throw new Error('offline'); }, ID, 'deny', 'deny');
  assert.deepEqual([down.ok, down.code, down.via], [false, 'unreachable', 'voice']);
  const fake = await relayDecide(post(200, { ok: true, via: 'agent' }), ID, 'approve', null, true);
  assert.equal(fake.via, undefined, 'only known via values come through');
});

t('every held call pops up: a call decided on the phone no longer blocks the next one', () => {
  const opened = new Set<string>();
  assert.equal(nextPopup(opened, null, ['a']), 'a');
  opened.add('a');
  // a on screen and still held: b waits its turn
  assert.equal(nextPopup(opened, 'a', ['a', 'b']), null);
  // a denied from the Android notification (gone from the feed), its screen still open: b pops up anyway
  assert.equal(nextPopup(opened, 'a', ['b']), 'b');
  opened.add('b');
  assert.equal(nextPopup(opened, 'b', ['b', 'c'], ['b', 'c']), null);
  // a shelved call on screen still blocks (it is still held), though it never pops up itself
  assert.equal(nextPopup(opened, 'b', ['c'], ['b', 'c']), null);
  // each call pops up once
  assert.equal(nextPopup(opened, null, ['a', 'b']), null);
  assert.equal(nextPopup(new Set(), null, []), null);
});
t('the veto screen closes itself only on a read made after it opened', () => {
  const openedAt = Date.parse('2026-11-13T10:00:00Z');
  const g = (o: Partial<Parameters<typeof vetoGone>[0]>) => vetoGone({ held: false, status: 'ok', checkedAt: '2026-11-13T10:00:05Z', openedAt, ...o });
  assert.equal(g({}), true);
  assert.equal(g({ held: true }), false);
  assert.equal(g({ status: 'unreachable' }), false);
  assert.equal(g({ checkedAt: null }), false);
  // a notification tap opened it before the page read the new call: stays open
  assert.equal(g({ checkedAt: '2026-11-13T09:59:58Z' }), false);
  assert.equal(g({ checkedAt: 'bogus' }), false);
});

console.log(`✓ approvals-banner: ${n} checks passed`);

// the console app's floating toolbar (overlay@1 overlayItems): held calls carry the epoch ms they run at
{
  const items = overlayItems(
    [
      { id: 'h1', title: 'Deploy', command: 'deploy.sh', secondsLeft: 30, readAt: 1000, shelved: false, approvedNow: false },
      { id: 'h2', title: '', command: 'rm -rf x', secondsLeft: 50, readAt: 1000, shelved: true, approvedNow: false },
      { id: 'h3', title: 'Gone', command: '', secondsLeft: 9, readAt: 1000, shelved: false, approvedNow: true },
    ],
    [{ id: 'a1', tool: 'vps.run', summary: '', title: 'Restart nginx' }, { id: 'a2', tool: 'files.delete', summary: '' }],
  );
  assert.deepEqual(items, [
    { id: 'held:h1', kind: 'held', title: 'Deploy', runsAt: 31000, shelved: false },
    { id: 'held:h2', kind: 'held', title: 'rm -rf x', runsAt: 0, shelved: true },
    { id: 'approval:a1', kind: 'approval', title: 'Restart nginx', runsAt: 0, shelved: false },
    { id: 'approval:a2', kind: 'approval', title: 'files.delete', runsAt: 0, shelved: false },
  ]);
  console.log('ok overlayItems');
}

// in the console app the page keeps reading the hub while another app is in front (a hidden page): a held call must
// reach the overlay then; a browser tab reads only while visible
{
  assert.equal(readsFeed(true, false), true);
  assert.equal(readsFeed(false, false), false);
  assert.equal(readsFeed(false, true), true);
  // approvals.view: the call asked for while it waits, the first one waiting when none is named
  assert.equal(viewTarget('b', ['a', 'b']), 'b');
  assert.equal(viewTarget('gone', ['a', 'b']), null);
  assert.equal(viewTarget(undefined, ['a', 'b']), 'a');
  assert.equal(viewTarget(undefined, []), null);
  console.log('ok readsFeed, viewTarget');
}

/* ---- the browser's feed read is handed on for the phone's overlay (feedTee) */
{
  const handed: unknown[] = [];
  const seen = async (b: unknown) => { handed.push(b); };
  const reply = (status: number, body: string) => async () => new Response(status === 200 ? body : null, { status });
  const feed = { signedIn: true, admin: true, pending: [{ id: ID }] };
  const r = await feedTee(seen, reply(200, JSON.stringify(feed)))('https://hub/x', {});
  assert.deepEqual(await r.json(), feed); // the banner still reads the reply itself
  await new Promise((f) => setTimeout(f, 10));
  assert.deepEqual(handed, [{ feed }]);
  await feedTee(seen, reply(401, ''))('https://hub/x', {});
  await feedTee(seen, reply(200, 'not json'))('https://hub/x', {});
  await feedTee(seen, reply(200, JSON.stringify({ x: 'y'.repeat(FEED_MAX_BYTES) })))('https://hub/x', {});
  const failing = feedTee(async () => { throw new Error('down'); }, reply(200, JSON.stringify(feed)));
  assert.equal((await failing('https://hub/x', {})).status, 200); // a copy that fails never touches the read
  await new Promise((f) => setTimeout(f, 10));
  assert.equal(handed.length, 1);
  console.log('ok feedTee');
}
