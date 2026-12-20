#!/usr/bin/env node
/**
 * overlay-menu@1 checks: the engine (framework/core/overlay-menu.mjs) against its fixture, so the phone app, the
 * console plugin and any port answer the same, and the names and rules that must never drift
 * (framework/spec/OVERLAY-MENU.md):
 *   - the fixed names: item ids, states, commands, settings keys, intent actions;
 *   - no command carries a mic switch; a remote recorder start is `confirm`, every stop and the mic switch `allow`;
 *   - every recorder names its foreground service types and shows a notification;
 *   - bg-audio runs on the Audio Output Recorder (`recorder@1`), with "Record my mic too" on by default.
 *   node framework/spec/check-overlay-menu.mjs            check
 *   node framework/spec/check-overlay-menu.mjs --write    regenerate the fixture and framework/schemas/overlay-menu.json
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../core/overlay-menu.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIX = join(ROOT, 'framework/spec/fixtures/overlay-menu.json');
const SNAP = join(ROOT, 'framework/schemas/overlay-menu.json');
const SPEC = join(ROOT, 'framework/spec/OVERLAY-MENU.md');
const WRITE = process.argv.includes('--write');
let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

const T0 = '2026-12-06T15:00:00Z';
const T1 = '2026-12-06T15:00:05Z';
const T2 = '2026-12-06T15:20:00Z';
const item = (id, state, more = {}) => ({ id, state, since: T0, file: '', reason: '', ...more });
const st = (...items) => ({ $axf: M.TAG, at: T1, open: false, items });
const ALL_OFF = st(item('mic-mute', 'off'), item('call-record', 'off'), item('bg-video', 'off'), item('bg-audio', 'off'));
const with_ = (...changed) => st(...ALL_OFF.items.map((r) => changed.find((c) => c.id === r.id) ?? r));

/* ── inputs ─────────────────────────────────────────────────────────────────────────────────────────────── */

const SETTINGS = [
  { name: 'nothing stored: the defaults', input: undefined },
  { name: 'an order with one row hidden; the missing items are appended', input: { items: [{ id: 'bg-audio', shown: true }, { id: 'mic-mute', shown: false }] } },
  { name: 'ids as plain words, a repeat and a bad id', input: { items: ['call-record', 'call-record', 'Not An Id', 'mic-mute'] } },
  { name: 'a later option is kept in place', input: { items: [{ id: 'flashlight', shown: true }, { id: 'mic-mute', shown: true }] } },
  { name: 'every option set', input: { callRecord: { mode: 'speaker-mic' }, bgVideo: { camera: 'front', quality: '4k', fps: '60', bitrate: 'high', orientation: 'landscape', recordMic: false, saveLocation: 'media-drop', maxLength: '15m' }, bgAudio: { micToo: false, quality: 'low', format: 'wav', saveLocation: 'media-drop', maxLength: '30m' } } },
  { name: 'flat full keys', input: { 'phoneConnect.overlayMenu.callRecord.mode': 'speaker-mic', 'phoneConnect.overlayMenu.bgVideo.camera': 'front', 'phoneConnect.overlayMenu.bgVideo.fps': '24', 'phoneConnect.overlayMenu.bgAudio.micToo': false, 'phoneConnect.overlayMenu.bgAudio.format': 'opus', 'phoneConnect.overlayMenu.items': [{ id: 'bg-video', shown: false }] } },
  { name: 'unknown values fall back to the defaults', input: { callRecord: { mode: 'accessibility' }, bgVideo: { camera: 'wide', quality: '8k', fps: '120', orientation: 'tilted' }, bgAudio: { micToo: 'yes', format: 'flac' }, items: 'all' } },
];

const SETTINGS_ERRORS = [
  { name: 'a good object', input: { items: [{ id: 'mic-mute', shown: true }], bgVideo: { camera: 'back' } } },
  { name: 'not an object', input: [] },
  { name: 'bad rows and values', input: { items: [{ id: 'mic-mute' }, { id: 'mic-mute', shown: true }, { id: 'X', shown: true }], callRecord: { mode: 'cube-acr' }, bgAudio: { micToo: 1 } } },
];

const STATES = [
  { name: 'nothing reported: every item off', input: undefined },
  { name: 'a full report', input: with_(item('mic-mute', 'on'), item('bg-audio', 'on', { file: 'recordings/2026-12-06/bg-audio-150000.m4a' })) },
  { name: 'items keyed by id', input: { at: T1, open: true, items: { 'bg-video': { state: 'starting', since: T0 }, 'mic-mute': { state: 'on', since: T0 } } } },
  { name: 'an error without a reason says failed; unavailable says not-supported', input: st(item('bg-video', 'error'), item('call-record', 'unavailable')) },
  { name: 'on keeps only a caution reason', input: st(item('call-record', 'on', { reason: 'speaker-off', file: 'recordings/call.m4a' }), item('bg-video', 'on', { reason: 'no-permission', file: 'v.mp4' })) },
  { name: 'a switch never has a file; off and starting never have a reason', input: st(item('mic-mute', 'on', { file: 'x.m4a' }), item('bg-audio', 'starting', { reason: 'busy', file: 'x.m4a' }), item('bg-video', 'off', { reason: 'failed', file: 'last.mp4' })) },
  { name: 'a later item the phone reported is kept after the four', input: st(item('flashlight', 'on'), item('mic-mute', 'off')) },
  { name: 'unknown state, bad time, repeated id', input: st({ id: 'mic-mute', state: 'muted', since: 'yesterday' }, item('mic-mute', 'on')) },
];

const STATE_ERRORS = [
  { name: 'a valid report', input: ALL_OFF },
  { name: 'valid: recording with a caution', input: with_(item('call-record', 'on', { reason: 'speaker-off', file: 'recordings/call.m4a' })) },
  { name: 'valid: unavailable with its reason', input: with_(item('call-record', 'unavailable', { reason: 'no-call' })) },
  { name: 'not an object', input: null },
  { name: 'the frame fields', input: { items: [] } },
  { name: 'an item is missing', input: st(item('mic-mute', 'off'), item('call-record', 'off'), item('bg-video', 'off')) },
  { name: 'error without a reason', input: with_(item('bg-video', 'error')) },
  { name: 'a reason on off; a hard reason on on', input: with_(item('bg-video', 'off', { reason: 'failed' }), item('bg-audio', 'on', { reason: 'no-permission' })) },
  { name: 'a file on a switch and while starting', input: with_(item('mic-mute', 'on', { file: 'a.m4a' }), item('bg-video', 'starting', { file: 'b.mp4' })) },
  { name: 'call-record and bg-audio both on', input: with_(item('call-record', 'on'), item('bg-audio', 'on')) },
  { name: 'bad id, bad state, bad since, repeated id', input: st(...ALL_OFF.items, { id: 'Bad Id', state: 'off', since: '', file: '', reason: '' }, { id: 'mic-mute', state: 'paused', since: 'soon', file: '', reason: '' }) },
];

const DEFAULTS = undefined;
const SPEAKER = { callRecord: { mode: 'speaker-mic' } };
const PLANS = [
  { name: 'open the menu', command: 'overlay.menu.open', state: ALL_OFF },
  { name: 'mute', command: 'overlay.mic.mute', state: ALL_OFF },
  { name: 'mute while muted: nothing to do', command: 'overlay.mic.mute', state: with_(item('mic-mute', 'on')) },
  { name: 'unmute', command: 'overlay.mic.unmute', state: with_(item('mic-mute', 'on')) },
  { name: 'unmute while not muted: nothing to do', command: 'overlay.mic.unmute', state: ALL_OFF },
  { name: 'toggle from off mutes', command: 'overlay.mic.toggle', state: ALL_OFF },
  { name: 'toggle from on unmutes', command: 'overlay.mic.toggle', state: with_(item('mic-mute', 'on')) },
  { name: 'call record, default mode: both sides via our capture', command: 'overlay.call-record.start', state: ALL_OFF },
  { name: 'call record, speaker-mic setting: a normal start in that mode', command: 'overlay.call-record.start', settings: SPEAKER, state: ALL_OFF },
  { name: 'call record, the command picks the mode over the setting', command: 'overlay.call-record.start', args: { mode: 'both-sides' }, settings: SPEAKER, state: ALL_OFF },
  { name: 'call record while unavailable is refused with its reason', command: 'overlay.call-record.start', state: with_(item('call-record', 'unavailable', { reason: 'no-call' })) },
  { name: 'call record while bg-audio records: busy', command: 'overlay.call-record.start', state: with_(item('bg-audio', 'on', { file: 'a.m4a' })) },
  { name: 'call record stop', command: 'overlay.call-record.stop', state: with_(item('call-record', 'on', { file: 'c.m4a' })) },
  { name: 'bg video, the settings\' camera and quality', command: 'overlay.bg-video.start', settings: { bgVideo: { camera: 'front', quality: '720p' } }, state: ALL_OFF },
  { name: 'bg video, the command overrides one of them', command: 'overlay.bg-video.start', args: { quality: '4k' }, state: ALL_OFF },
  { name: 'bg video while call-record runs: both may run', command: 'overlay.bg-video.start', state: with_(item('call-record', 'on', { file: 'c.m4a' })) },
  { name: 'bg video start while starting: nothing to do', command: 'overlay.bg-video.start', state: with_(item('bg-video', 'starting')) },
  { name: 'bg video start after an error starts again', command: 'overlay.bg-video.start', state: with_(item('bg-video', 'error', { reason: 'service-killed', file: 'v.mp4' })) },
  { name: 'bg video stop while starting', command: 'overlay.bg-video.stop', state: with_(item('bg-video', 'starting')) },
  { name: 'bg audio: the mic track from the setting (on by default), on the Audio Output Recorder', command: 'overlay.bg-audio.start', state: ALL_OFF },
  { name: 'bg audio with the mic setting off: media only', command: 'overlay.bg-audio.start', settings: { bgAudio: { micToo: false } }, state: ALL_OFF },
  { name: 'bg audio while a call is being recorded: busy', command: 'overlay.bg-audio.start', state: with_(item('call-record', 'starting')) },
  { name: 'bg audio stop while off: nothing to do', command: 'overlay.bg-audio.stop', state: ALL_OFF },
  { name: 'a mic argument is refused', command: 'overlay.bg-audio.start', args: { mic: true }, state: ALL_OFF },
  { name: 'micToo as an argument is refused', command: 'overlay.bg-audio.start', args: { micToo: false }, state: ALL_OFF },
  { name: 'an argument the command does not take', command: 'overlay.mic.mute', args: { seconds: 30 }, state: ALL_OFF },
  { name: 'a value outside the list', command: 'overlay.bg-video.start', args: { camera: 'wide' }, state: ALL_OFF },
  { name: 'an unknown command', command: 'overlay.call-record.pause', state: ALL_OFF },
  { name: 'no state yet: treated as all off', command: 'overlay.bg-audio.start', state: undefined },
];

const off = (id) => item(id, 'off', { since: '' });
const EVENTS = [
  { name: 'a switch goes straight on', from: off('mic-mute'), events: [{ type: 'start' }] },
  { name: 'a switch goes off on stop', from: item('mic-mute', 'on'), events: [{ type: 'stop' }] },
  { name: 'a recorder: start, started, stopped keeps the file', from: off('bg-video'), events: [{ type: 'start' }, { type: 'started', file: 'recordings/bg-video-150005.mp4' }, { type: 'stop' }, { type: 'stopped', file: 'recordings/bg-video-150005.mp4' }] },
  { name: 'call record starts with speakerphone off, then the speaker comes on', from: off('call-record'), events: [{ type: 'start' }, { type: 'started', file: 'recordings/call-150005.m4a', reason: 'speaker-off' }, { type: 'caution', reason: '' }] },
  { name: 'the mic is muted while bg-audio records', from: item('bg-audio', 'on', { file: 'a.m4a' }), events: [{ type: 'caution', reason: 'mic-muted' }] },
  { name: 'a start that fails', from: off('bg-audio'), events: [{ type: 'start' }, { type: 'fail', reason: 'consent-required' }] },
  { name: 'a recording Android killed keeps what was written', from: item('bg-video', 'on', { file: 'v.mp4' }), events: [{ type: 'fail', reason: 'service-killed' }] },
  { name: 'a failure without a reason', from: item('bg-video', 'starting'), events: [{ type: 'fail' }] },
  { name: 'start again after an error', from: item('bg-video', 'error', { reason: 'camera-busy' }), events: [{ type: 'start' }] },
  { name: 'unavailable and back', from: off('call-record'), events: [{ type: 'unavailable', reason: 'no-call' }, { type: 'start' }, { type: 'available' }] },
  { name: 'events that do not apply change nothing', from: item('bg-audio', 'on', { file: 'a.m4a' }), events: [{ type: 'start' }, { type: 'started', file: 'b.m4a' }, { type: 'available' }, { type: 'nonsense' }, null] },
];

const ROWS = [
  { name: 'the default menu, all off', settings: undefined, state: ALL_OFF },
  { name: 'reordered, one hidden, one recording with a caution, one unavailable', settings: { items: [{ id: 'bg-audio', shown: true }, { id: 'call-record', shown: true }, { id: 'mic-mute', shown: false }, { id: 'flashlight', shown: true }] }, state: with_(item('call-record', 'on', { reason: 'speaker-off', file: 'c.m4a' }), item('bg-video', 'unavailable', { reason: 'no-permission' })) },
];

const VOICE = ['Mute my mic.', 'Amber, unmute my microphone', 'please record this call', 'Stop recording the call', 'start background video', 'stop background audio please', 'Open the overlay menu', 'toggle mute', 'record', 'stop', 'mute the tv', ''];
const INTENTS = [...M.intentActions(), 'ai.amberx.phoneconnect.overlay.FLASHLIGHT_TOGGLE', 'ai.amberx.phoneconnect.overlay.MIC_MUTE_PAUSE', 'ai.amberx.axf.phoneconnect.recorder.START', '', null];

function build() {
  return {
    $axf: 'fixture', schema: M.TAG,
    note: 'Generated by framework/spec/check-overlay-menu.mjs --write from the inputs there and the engine (framework/core/overlay-menu.mjs); every port answers the same.',
    names: { items: M.ITEM_IDS, states: M.STATES, commands: M.COMMAND_NAMES, settings: M.SETTING_KEYS, intents: M.intentActions(), capability: M.CAPABILITY },
    defaults: { settings: M.normSettings(undefined), flat: M.flatSettings(undefined), state: M.normState(undefined) },
    settings: SETTINGS.map((c) => ({ ...c, result: M.normSettings(c.input), flat: M.flatSettings(c.input) })),
    settingsErrors: SETTINGS_ERRORS.map((c) => ({ ...c, errors: M.validateSettings(c.input) })),
    states: STATES.map((c) => ({ ...c, result: M.normState(c.input) })),
    stateErrors: STATE_ERRORS.map((c) => ({ ...c, errors: M.validateState(c.input) })),
    plans: PLANS.map((c) => ({ ...c, result: M.plan(c.command, c.args, c.settings ?? DEFAULTS, c.state) })),
    events: EVENTS.map((c) => { let s = c.from; const steps = c.events.map((e, i) => { s = M.applyEvent(s, e, i % 2 ? T2 : T1); return s; }); return { ...c, at: [T1, T2], steps }; }),
    rows: ROWS.map((c) => ({ ...c, result: M.menuRows(c.settings, c.state) })),
    voice: VOICE.map((text) => ({ text, command: M.matchVoice(text) })),
    intents: INTENTS.map((action) => ({ action, parsed: M.parseIntentAction(action) })),
  };
}

const plain = (v) => JSON.parse(JSON.stringify(v));
const want = plain(build());
if (WRITE) {
  writeFileSync(FIX, `${JSON.stringify(want, null, 2)}\n`); console.log(`wrote ${FIX}`);
  writeFileSync(SNAP, `${JSON.stringify(M.registry(), null, 2)}\n`); console.log(`wrote ${SNAP}`);
}
ok(existsSync(FIX), 'fixtures/overlay-menu.json exists (run --write)');
ok(existsSync(SNAP), 'schemas/overlay-menu.json exists (run --write)');
const fx = existsSync(FIX) ? JSON.parse(readFileSync(FIX, 'utf8')) : {};
const snap = existsSync(SNAP) ? JSON.parse(readFileSync(SNAP, 'utf8')) : {};

/* ── the engine replays the fixture ─────────────────────────────────────────────────────────────────────── */
for (const key of Object.keys(want)) eq(fx[key], want[key], `fixture.${key} matches the engine (review, then --write)`);
eq(snap, M.registry(), 'schemas/overlay-menu.json matches core/overlay-menu.mjs (run --write)');

/* ── the fixed names (a change here is a new contract version, not an edit) ─────────────────────────────── */
eq(M.TAG, 'overlay-menu@1', 'the tag');
eq(M.ITEM_IDS, ['mic-mute', 'call-record', 'bg-video', 'bg-audio'], 'the four item ids, in the default order');
eq(M.STATES, ['off', 'starting', 'on', 'error', 'unavailable'], 'the item states');
eq(Object.keys(M.normItemState(null, 'mic-mute')), ['id', 'state', 'since', 'file', 'reason'], 'the item state fields');
eq(M.COMMAND_NAMES, [
  'overlay.menu.open', 'overlay.mic.mute', 'overlay.mic.unmute', 'overlay.mic.toggle',
  'overlay.call-record.start', 'overlay.call-record.stop', 'overlay.bg-video.start', 'overlay.bg-video.stop',
  'overlay.bg-audio.start', 'overlay.bg-audio.stop',
], 'the commands');
eq(M.SETTING_KEYS, [
  'phoneConnect.overlayMenu.items', 'phoneConnect.overlayMenu.callRecord.mode',
  'phoneConnect.overlayMenu.bgVideo.camera', 'phoneConnect.overlayMenu.bgVideo.quality', 'phoneConnect.overlayMenu.bgVideo.fps',
  'phoneConnect.overlayMenu.bgVideo.bitrate', 'phoneConnect.overlayMenu.bgVideo.orientation', 'phoneConnect.overlayMenu.bgVideo.recordMic',
  'phoneConnect.overlayMenu.bgVideo.saveLocation', 'phoneConnect.overlayMenu.bgVideo.maxLength',
  'phoneConnect.overlayMenu.bgAudio.micToo', 'phoneConnect.overlayMenu.bgAudio.quality', 'phoneConnect.overlayMenu.bgAudio.format',
  'phoneConnect.overlayMenu.bgAudio.saveLocation', 'phoneConnect.overlayMenu.bgAudio.maxLength',
], 'the settings keys');
eq(M.CALL_RECORD_MODES, ['both-sides', 'speaker-mic'], 'the call-record modes');
eq(M.CAMERAS, ['back', 'front'], 'the cameras');
eq(M.SETTINGS['phoneConnect.overlayMenu.bgAudio.micToo'].default, true, 'bgAudio.micToo is on by default');
eq(M.intentActions(), [
  'ai.amberx.phoneconnect.overlay.MENU_OPEN',
  'ai.amberx.phoneconnect.overlay.MIC_MUTE_START', 'ai.amberx.phoneconnect.overlay.MIC_MUTE_STOP', 'ai.amberx.phoneconnect.overlay.MIC_MUTE_TOGGLE',
  'ai.amberx.phoneconnect.overlay.CALL_RECORD_START', 'ai.amberx.phoneconnect.overlay.CALL_RECORD_STOP', 'ai.amberx.phoneconnect.overlay.CALL_RECORD_TOGGLE',
  'ai.amberx.phoneconnect.overlay.BG_VIDEO_START', 'ai.amberx.phoneconnect.overlay.BG_VIDEO_STOP', 'ai.amberx.phoneconnect.overlay.BG_VIDEO_TOGGLE',
  'ai.amberx.phoneconnect.overlay.BG_AUDIO_START', 'ai.amberx.phoneconnect.overlay.BG_AUDIO_STOP', 'ai.amberx.phoneconnect.overlay.BG_AUDIO_TOGGLE',
], 'the intent actions');

/* ── the registry is consistent with itself ─────────────────────────────────────────────────────────────── */
const itemRe = new RegExp(M.PATTERNS.item); const intentRe = new RegExp(M.PATTERNS.intent);
for (const [id, def] of Object.entries(M.ITEMS)) {
  eq(def.id, id, `${id}: the entry carries its id`);
  ok(itemRe.test(id), `${id}: fits the id pattern`);
  ok(M.KINDS.includes(def.kind), `${id}: kind ${def.kind}`);
  ok(def.label && def.onLabel && def.icon, `${id}: label, onLabel and icon`);
  for (const v of M.VERBS) { const a = M.intentAction(id, v); ok(intentRe.test(a), `${id}: ${a} fits the intent pattern`); eq(M.parseIntentAction(a), { item: id, verb: v }, `${id}: ${a} parses back`); }
  for (const other of def.excludes) ok(M.ITEMS[other]?.excludes.includes(id), `${id}: excludes ${other} both ways`);
  for (const s of def.settings) ok(M.SETTINGS[`${M.SETTINGS_PREFIX}.${s}`], `${id}: its setting ${s} exists`);
  // RULE: a recorder names its foreground service and always shows a notification; a switch needs none
  if (def.kind === 'recorder') {
    ok(def.foreground && def.foreground.notification === true && def.foreground.serviceTypes.length > 0, `${id}: FOREGROUND RULE: a recorder names its foreground service types and shows a notification`);
    ok(def.foreground?.serviceTypes.includes('microphone') && def.foreground?.permissions.includes('FOREGROUND_SERVICE_MICROPHONE') && def.foreground?.permissions.includes('POST_NOTIFICATIONS'), `${id}: the microphone type, its permission and the notification permission`);
    ok(def.engine, `${id}: names its recorder`);
  } else ok(def.foreground === null && def.engine === '', `${id}: a switch has no foreground service and no recorder`);
  for (const verb of M.VERBS.filter((v) => v !== 'toggle' || def.kind === 'switch')) ok(Object.values(M.COMMANDS).some((c) => c.item === id && c.verb === verb), `${id}: a command for ${verb}`);
}
eq(M.ITEMS['bg-video'].foreground.serviceTypes, ['camera', 'microphone'], 'bg-video: camera and microphone service types');
ok(M.ITEMS['bg-video'].foreground.permissions.includes('FOREGROUND_SERVICE_CAMERA'), 'bg-video: the camera service permission');
// RULE: bg-audio is the Audio Output Recorder, never a second recorder
eq(M.ITEMS['bg-audio'].engine, 'recorder@1', 'REUSE RULE: bg-audio runs on the Audio Output Recorder (recorder@1)');
eq(M.SETTINGS['phoneConnect.overlayMenu.bgAudio.micToo'].label, 'Record my mic too', 'bgAudio.micToo is the recorder\'s "Record my mic too"');

for (const [name, c] of Object.entries(M.COMMANDS)) {
  ok(/^overlay\.[a-z-]+\.[a-z]+$/.test(name), `${name}: the name shape`);
  ok(M.POLICIES.includes(c.policy), `${name}: policy ${c.policy}`);
  if (c.item) {
    ok(M.ITEMS[c.item], `${name}: its item exists`);
    eq(name, `overlay.${M.ITEMS[c.item].command}.${name.split('.')[2]}`, `${name}: named after its item's command word`);
    eq(c.intent, M.intentAction(c.item, c.verb), `${name}: its intent action`);
    // RULE: a recorder start from elsewhere is confirmed on the phone; a stop and the mic switch never are
    eq(c.policy, M.ITEMS[c.item].kind === 'recorder' && c.verb === 'start' ? 'confirm' : 'allow', `${name}: POLICY RULE`);
  } else eq([c.intent, c.policy], [M.MENU_OPEN_INTENT, 'allow'], `${name}: the menu`);
  for (const [k, a] of Object.entries(c.arguments)) {
    // RULE: no command carries a mic switch
    ok(!M.FORBIDDEN_ARGUMENTS.includes(k), `${name}: MIC RULE: no ${k} argument`);
    eq(a.enum, M.SETTINGS[`${M.SETTINGS_PREFIX}.${a.setting}`]?.values, `${name}: ${k} takes its setting's values`);
  }
  ok(Array.isArray(M.VOICE[name]) && M.VOICE[name].length > 0, `${name}: can be said`);
  for (const p of M.VOICE[name] ?? []) eq(M.matchVoice(p), name, `"${p}" means ${name}`);
  for (const k of M.FORBIDDEN_ARGUMENTS) ok(M.argumentErrors(name, { [k]: true }).length === 1, `${name}: MIC RULE: ${k} is refused`);
  eq(M.resolveCommand(name)?.command, name, `${name}: resolves`);
}
const phrases = Object.values(M.VOICE).flat();
eq(phrases.length, new Set(phrases).size, 'no spoken line means two commands');
eq(M.resolveCommand('overlay.nope'), null, 'an unknown command does not resolve');

for (const [key, s] of Object.entries(M.SETTINGS)) {
  ok(key.startsWith(`${M.SETTINGS_PREFIX}.`) && key === `${M.SETTINGS_PREFIX}.${s.path}`, `${key}: the key is the prefix plus its path`);
  ok(s.type === 'items' || s.type === 'boolean' || s.values.includes(s.default), `${key}: the default is one of its values`);
  ok(s.label, `${key}: has a label`);
}
for (const [mode, m] of Object.entries(M.CALL_RECORD.modes)) ok(M.CALL_RECORD_MODES.includes(mode) && m.label && m.records && m.cannot, `call-record ${mode}: says what it records and what it cannot`);
eq(Object.keys(M.CALL_RECORD.modes), M.CALL_RECORD_MODES, 'every call-record mode is explained');
ok(M.CALL_RECORD.never.some((l) => /accessibility/i.test(l)), 'call-record: no accessibility route is promised');
for (const [word, r] of Object.entries(M.REASONS)) ok(new RegExp(M.PATTERNS.reason).test(word) && r.label && typeof r.caution === 'boolean', `reason ${word}`);
ok(Object.isFrozen(M.ITEMS) && Object.isFrozen(M.COMMANDS) && Object.isFrozen(M.SETTINGS) && Object.isFrozen(M.REASONS), 'registry objects are frozen');

/* ── invariants over the fixture's results ──────────────────────────────────────────────────────────────── */
for (const c of want.settings) {
  eq(c.result.items.filter((r) => M.ITEMS[r.id]).map((r) => r.id).sort(), [...M.ITEM_IDS].sort(), `${c.name}: every registered item has a row`);
  eq(c.result.items.length, new Set(c.result.items.map((r) => r.id)).size, `${c.name}: no id twice`);
  eq(M.normSettings(c.result), c.result, `${c.name}: normalising twice changes nothing`);
  eq(M.normSettings(c.flat), c.result, `${c.name}: flat keys read back the same`);
  eq(M.validateSettings(c.result), [], `${c.name}: the normalised settings are valid`);
}
for (const c of want.states) {
  eq(c.result.items.slice(0, M.ITEM_IDS.length).map((r) => r.id), M.ITEM_IDS, `${c.name}: the four items first, in registry order`);
  eq(M.normState(c.result), c.result, `${c.name}: normalising twice changes nothing`);
  for (const r of c.result.items) {
    ok((r.state === 'error' || r.state === 'unavailable') === (r.reason !== '' && !M.REASONS[r.reason]?.caution), `${c.name}: ${r.id}: a hard reason exactly on error and unavailable`);
    ok(!(M.ITEMS[r.id]?.kind === 'switch' && r.file), `${c.name}: ${r.id}: a switch has no file`);
  }
}
for (const c of want.stateErrors) ok(/^valid/.test(c.name) || c.name === 'a valid report' ? c.errors.length === 0 : c.errors.length > 0, `${c.name}: ${c.errors.length} errors`);
eq(M.validateState({ ...M.normState(ALL_OFF) }), [], 'a normalised full report is valid');
for (const c of want.plans) {
  const r = c.result;
  ok(M.PLAN_ACTIONS.includes(r.do), `${c.name}: do ${r.do}`);
  if (r.do === 'start') {
    eq(r.foreground, plain(M.ITEMS[r.item].foreground), `${c.name}: a start carries the item's foreground service`);
    ok(!('mic' in r.options), `${c.name}: MIC RULE: no mic option from a command`);
  }
  if (r.item === 'bg-audio' && r.do === 'start') eq([r.options.engine, r.options.micToo], ['recorder@1', M.normSettings(c.settings).bgAudio.micToo], `${c.name}: REUSE RULE: recorder@1, mic from the setting only`);
  if (c.args && M.FORBIDDEN_ARGUMENTS.some((k) => k in c.args)) eq(r.do, 'refuse', `${c.name}: MIC RULE: refused`);
}
for (const d of M.PLAN_ACTIONS) ok(want.plans.some((c) => c.result.do === d), `the fixture covers plan ${d}`);
for (const e of M.EVENTS) ok(EVENTS.some((c) => c.events.some((x) => x?.type === e)), `the fixture covers event ${e}`);
for (const s of M.STATES) ok(want.events.some((c) => c.steps.some((x) => x.state === s)), `the fixture reaches state ${s}`);
for (const c of want.events) for (const s of c.steps) eq(M.normItemState(s), s, `${c.name}: every step is a normal item state`);
for (const c of want.rows) {
  ok(c.result.every((r) => M.ITEMS[r.id]), `${c.name}: only registered items are drawn`);
  ok(c.result.every((r) => r.intent === M.intentAction(r.id, 'toggle')), `${c.name}: a tap sends the item's TOGGLE`);
}
eq(M.menuRows(undefined, undefined).map((r) => r.id), M.ITEM_IDS, 'the default menu shows the four items in order');

/* ── the snapshot's JSON Schemas describe what the engine writes ────────────────────────────────────────── */
const sch = M.jsonSchemas();
eq(sch.state.properties.items.items.properties.state.enum, M.STATES, 'the state schema lists the engine\'s states');
for (const k of Object.keys(M.normState(undefined))) ok(sch.state.required.includes(k), `the state schema requires ${k}`);
for (const k of Object.keys(M.normItemState(null, 'mic-mute'))) ok(sch.state.properties.items.items.required.includes(k), `the item schema requires ${k}`);
for (const k of Object.keys(M.normSettings(undefined))) ok(k in sch.settings.properties, `the settings schema describes ${k}`);

/* ── the spec names everything the engine fixes ─────────────────────────────────────────────────────────── */
ok(existsSync(SPEC), 'spec/OVERLAY-MENU.md exists');
const spec = existsSync(SPEC) ? readFileSync(SPEC, 'utf8') : '';
for (const word of [...M.ITEM_IDS, ...M.STATES, ...M.COMMAND_NAMES, ...M.SETTING_KEYS, ...M.intentActions(), ...M.CALL_RECORD_MODES, ...Object.keys(M.REASONS), ...M.QUALITIES]) ok(spec.includes(`\`${word}\``), `the spec names \`${word}\``);
for (const phrase of ['speakerphone', 'foreground service', 'Record my mic too', 'accessibility', 'PORTING.md']) ok(spec.includes(phrase), `the spec covers "${phrase}"`);

if (failed) { console.error(`overlay-menu@1: ${failed} of ${n} checks failed`); process.exit(1); }
console.log(`overlay-menu@1: ${n} checks ok`);
