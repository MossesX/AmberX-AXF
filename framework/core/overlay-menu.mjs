/**
 * overlay-menu@1 — the drop-down menu of the phone overlay: mic mute, call record, background video, background audio,
 * and room for later options. Pure: no IO, no clock, no network. Spec framework/spec/OVERLAY-MENU.md.
 *
 * The contract (every name below is fixed; the phone app, the console plugin, the API and voice all read it from here):
 *   ITEMS                         the open item registry (id → label, kind, verbs, foreground service, settings)
 *   STATES                        off | starting | on | error | unavailable, per item, plus since, file, reason
 *   COMMANDS                      overlay.menu.open, overlay.mic.mute|unmute|toggle, overlay.<item>.start|stop
 *   SETTINGS                      phoneConnect.overlayMenu.* keys, their values and defaults
 *   intentAction(item, verb)      ai.amberx.phoneconnect.overlay.<ITEM>_<START|STOP|TOGGLE>
 *
 *   normSettings(raw)             → the full settings object (defaults filled, item order kept, later items appended)
 *   normItemState(raw, id)        → { id, state, since, file, reason }
 *   normState(raw)                → { $axf, at, open, items: [one per registered item, registry order] }
 *   validateState(raw)            → [{ path, message }] (empty = valid)
 *   menuRows(settings, state)     → the rows the menu shows, in the settings' order
 *   resolveCommand(name)          → { command, item, verb, policy, intent, … } | null
 *   argumentErrors(command, args) → [{ path, message }]
 *   plan(command, args, settings, state) → what the phone does: { do, item, … } (see PLAN_ACTIONS)
 *   applyEvent(itemState, event, at)     → the next item state (the one state machine every port follows)
 *   matchVoice(text)              → the command a spoken line means, or ''
 *
 * Three rules that never break (the check enforces them):
 *   - no command carries a mic switch: the mic track of bg-audio comes from the setting bgAudio.micToo only;
 *   - an item that records with the screen off names its foreground service types and always shows a notification;
 *   - bg-audio runs on the existing Audio Output Recorder (`recorder@1`), never on a recorder of its own.
 */

export const TAG = 'overlay-menu@1';
/** The capability word a phone build reports when it has the menu (phone-connect@1 `capabilities`, `capabilityState`). */
export const CAPABILITY = 'overlay-menu@1';

export const STATES = Object.freeze(['off', 'starting', 'on', 'error', 'unavailable']);
export const VERBS = Object.freeze(['start', 'stop', 'toggle']);
export const KINDS = Object.freeze(['switch', 'recorder']);
export const POLICIES = Object.freeze(['allow', 'confirm']);

export const PATTERNS = Object.freeze({
  /** An item id: the four below today, any later option that fits. */
  item: '^[a-z][a-z0-9]*(-[a-z0-9]+)*$',
  /** A reason word (open list, REASONS has the known ones). */
  reason: '^[a-z][a-z0-9]*(-[a-z0-9]+)*$',
  intent: '^ai\\.amberx\\.phoneconnect\\.overlay\\.[A-Z][A-Z0-9]*(_[A-Z0-9]+)*_(START|STOP|TOGGLE)$',
  iso: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,6})?)?(Z|[+-]\\d{2}:\\d{2})$',
});
export const LIMITS = Object.freeze({ item: 40, reason: 40, file: 300, items: 32 });

export const INTENT_PREFIX = 'ai.amberx.phoneconnect.overlay.';
/** The one action that is not an item verb: drop the menu down. */
export const MENU_OPEN_INTENT = `${INTENT_PREFIX}MENU_OPEN`;

export const SETTINGS_PREFIX = 'phoneConnect.overlayMenu';
/**
 * Call-record modes. `both-sides` is ours: our own call-capture helper (a companion accessibility/VoIP capture
 * service in the phone app) records Brett's voice and the far side together into one file — no Cube ACR, no QBaseER,
 * no Samsung in-call recorder, no in-call tone to the other side. `speaker-mic` is the fallback that needs no helper.
 */
export const CALL_RECORD_MODES = Object.freeze(['both-sides', 'speaker-mic']);
export const CAMERAS = Object.freeze(['back', 'front']);
/** Background-video resolution presets (the `quality` setting). */
export const QUALITIES = Object.freeze(['720p', '1080p', '4k']);
export const VIDEO_FPS = Object.freeze(['24', '30', '60']);
export const VIDEO_BITRATES = Object.freeze(['auto', 'low', 'high']);
export const ORIENTATIONS = Object.freeze(['auto', 'portrait', 'landscape']);
export const AUDIO_QUALITIES = Object.freeze(['low', 'high']);
export const AUDIO_FORMATS = Object.freeze(['m4a', 'wav', 'opus']);
/** Where a recording is saved. Everything lands in Media Drop today; the list stays open for later destinations. */
export const SAVE_LOCATIONS = Object.freeze(['media-drop']);
/** Auto-split a long recording into parts of this length (`off` = one file). */
export const VIDEO_SPLITS = Object.freeze(['off', '5m', '15m', '30m', '1h']);
export const AUDIO_SPLITS = Object.freeze(['off', '15m', '30m', '1h']);

/**
 * The item registry. Open: a later option is one more entry here (and in the spec); nothing else lists the ids.
 *   kind         switch (on = the thing is in force) | recorder (on = a recording is running, `file` names it)
 *   command      the word between `overlay.` and the verb in the command names (mic-mute commands say `mic`)
 *   foreground   null, or what Android needs to keep it running with the screen off:
 *                { serviceTypes: foregroundServiceType values, permissions, notification: true }
 *   engine       which recorder does the work ('' for a switch)
 *   excludes     items that cannot be on at the same time (they share one capture)
 */
export const ITEMS = Object.freeze({
  'mic-mute': {
    id: 'mic-mute', label: 'Mute mic', onLabel: 'Mic muted', kind: 'switch', command: 'mic', icon: 'mic-off',
    foreground: null, engine: '', excludes: [], settings: [],
  },
  'call-record': {
    id: 'call-record', label: 'Record call', onLabel: 'Recording call', kind: 'recorder', command: 'call-record', icon: 'phone-recording',
    foreground: { serviceTypes: ['microphone'], permissions: ['RECORD_AUDIO', 'FOREGROUND_SERVICE_MICROPHONE', 'POST_NOTIFICATIONS'], notification: true },
    engine: 'call-record', excludes: ['bg-audio'], settings: ['callRecord.mode'],
  },
  'bg-video': {
    id: 'bg-video', label: 'Background video', onLabel: 'Recording video', kind: 'recorder', command: 'bg-video', icon: 'video',
    foreground: { serviceTypes: ['camera', 'microphone'], permissions: ['CAMERA', 'RECORD_AUDIO', 'FOREGROUND_SERVICE_CAMERA', 'FOREGROUND_SERVICE_MICROPHONE', 'POST_NOTIFICATIONS'], notification: true },
    engine: 'bg-video', excludes: [],
    settings: ['bgVideo.camera', 'bgVideo.quality', 'bgVideo.fps', 'bgVideo.bitrate', 'bgVideo.orientation', 'bgVideo.recordMic', 'bgVideo.saveLocation', 'bgVideo.maxLength'],
  },
  'bg-audio': {
    id: 'bg-audio', label: 'Background audio', onLabel: 'Recording audio', kind: 'recorder', command: 'bg-audio', icon: 'waveform',
    foreground: { serviceTypes: ['mediaProjection', 'microphone'], permissions: ['RECORD_AUDIO', 'FOREGROUND_SERVICE_MEDIA_PROJECTION', 'FOREGROUND_SERVICE_MICROPHONE', 'POST_NOTIFICATIONS'], notification: true },
    engine: 'recorder@1', excludes: ['call-record'],
    settings: ['bgAudio.micToo', 'bgAudio.quality', 'bgAudio.format', 'bgAudio.saveLocation', 'bgAudio.maxLength'],
  },
});
export const ITEM_IDS = Object.freeze(Object.keys(ITEMS));

/**
 * Known reason words (open list). `caution` words can ride on `on`: the recording runs, but not everything is in it.
 */
export const REASONS = Object.freeze({
  'no-permission': { label: 'Android permission not granted', caution: false },
  'needs-phone-tap': { label: 'Android only lets this start from a tap on the phone', caution: false },
  'consent-required': { label: 'Android\'s capture prompt needs a yes on the phone', caution: false },
  'no-call': { label: 'No phone call is in progress', caution: false },
  'helper-off': { label: 'Turn on the AmberX call-capture helper on the phone to record both sides', caution: false },
  busy: { label: 'Another recording holds the microphone', caution: false },
  'camera-busy': { label: 'Another app holds the camera', caution: false },
  'storage-full': { label: 'The phone is out of storage', caution: false },
  'service-killed': { label: 'Android stopped the recording service', caution: false },
  'not-supported': { label: 'This phone build cannot do this', caution: false },
  failed: { label: 'It failed', caution: false },
  'speaker-off': { label: 'Speakerphone is off: only your own voice is being recorded', caution: true },
  'mic-muted': { label: 'The mic is muted: the mic track is silent', caution: true },
  'media-only': { label: 'Mic track is off: only what the phone plays is being recorded', caution: true },
  'far-side-dropped': { label: 'The far side is not being captured: only your own voice is on the recording', caution: true },
});

/**
 * What the call-record button can and cannot record, in the words the phone menu and the console settings both show.
 * Android gives an ordinary app neither side of the call stream, and screen or media capture leaves call audio out.
 */
export const CALL_RECORD = Object.freeze({
  modes: {
    'both-sides': {
      label: 'Both sides (our capture)',
      records: 'Both sides: your voice and the other person, captured by our own AmberX call-capture helper on the phone and merged into one file. No Cube ACR, no Samsung recorder, no in-call tone to the other side; the file is ours and lands in Media Drop.',
      cannot: 'The AmberX call-capture helper must be turned on on the phone (an accessibility/companion capture service); until it is, the item reports `helper-off`. On some firmware the far side can drop out mid-call, shown as the caution `far-side-dropped`.',
      producesFile: true,
    },
    'speaker-mic': {
      label: 'Speaker and mic',
      records: 'Your voice, and the other person only while the call is on speakerphone (the mic hears the speaker). The fallback that needs no helper.',
      cannot: 'With speakerphone off, on the earpiece, a headset or Bluetooth, the other person is not recorded. The caution `speaker-off` is shown and clears when the speaker comes on.',
      producesFile: true,
    },
  },
  never: [
    'Tapping the raw call stream: Android reserves the call-audio sources for system apps. Our helper captures the far side through its own accessibility/VoIP capture route, never the reserved stream.',
    'Recording a call through screen or media capture: Android leaves call audio out of both.',
  ],
});

/**
 * The commands. `policy` is for a command that arrives from somewhere else (console, API, MCP, CLI, voice):
 * allow = runs; confirm = the phone asks first. A tap on the phone's own menu is Brett and is never asked again.
 * `verb` is the intent verb it maps to; `item` is '' for the menu itself.
 */
const none = Object.freeze({});
export const COMMANDS = Object.freeze({
  'overlay.menu.open': { label: 'Open the overlay menu', item: '', verb: '', policy: 'allow', intent: MENU_OPEN_INTENT, arguments: none },
  'overlay.mic.mute': { label: 'Mute the microphone', item: 'mic-mute', verb: 'start', policy: 'allow', intent: `${INTENT_PREFIX}MIC_MUTE_START`, arguments: none },
  'overlay.mic.unmute': { label: 'Unmute the microphone', item: 'mic-mute', verb: 'stop', policy: 'allow', intent: `${INTENT_PREFIX}MIC_MUTE_STOP`, arguments: none },
  'overlay.mic.toggle': { label: 'Mute or unmute the microphone', item: 'mic-mute', verb: 'toggle', policy: 'allow', intent: `${INTENT_PREFIX}MIC_MUTE_TOGGLE`, arguments: none },
  'overlay.call-record.start': { label: 'Start recording the call', item: 'call-record', verb: 'start', policy: 'confirm', intent: `${INTENT_PREFIX}CALL_RECORD_START`, arguments: { mode: { enum: CALL_RECORD_MODES, setting: 'callRecord.mode' } } },
  'overlay.call-record.stop': { label: 'Stop recording the call', item: 'call-record', verb: 'stop', policy: 'allow', intent: `${INTENT_PREFIX}CALL_RECORD_STOP`, arguments: none },
  'overlay.bg-video.start': { label: 'Start the background video recorder', item: 'bg-video', verb: 'start', policy: 'confirm', intent: `${INTENT_PREFIX}BG_VIDEO_START`, arguments: { camera: { enum: CAMERAS, setting: 'bgVideo.camera' }, quality: { enum: QUALITIES, setting: 'bgVideo.quality' }, fps: { enum: VIDEO_FPS, setting: 'bgVideo.fps' }, bitrate: { enum: VIDEO_BITRATES, setting: 'bgVideo.bitrate' }, orientation: { enum: ORIENTATIONS, setting: 'bgVideo.orientation' } } },
  'overlay.bg-video.stop': { label: 'Stop the background video recorder', item: 'bg-video', verb: 'stop', policy: 'allow', intent: `${INTENT_PREFIX}BG_VIDEO_STOP`, arguments: none },
  'overlay.bg-audio.start': { label: 'Start the background audio recorder', item: 'bg-audio', verb: 'start', policy: 'confirm', intent: `${INTENT_PREFIX}BG_AUDIO_START`, arguments: none },
  'overlay.bg-audio.stop': { label: 'Stop the background audio recorder', item: 'bg-audio', verb: 'stop', policy: 'allow', intent: `${INTENT_PREFIX}BG_AUDIO_STOP`, arguments: none },
});
export const COMMAND_NAMES = Object.freeze(Object.keys(COMMANDS));
/** Keys no command may carry: the mic track is Brett's setting, never a caller's argument (as phone-connect@1 recorder.start). */
export const FORBIDDEN_ARGUMENTS = Object.freeze(['mic', 'micToo']);

/**
 * The settings, keyed by their full name. `items` is the order and which rows show; every other entry is one
 * configurable value of a recorder (its `path` nests it under the recorder, its `type` is `enum` or `boolean`).
 * The engine reads this catalog generically: adding a row here makes the setting storable, validatable, shown in the
 * menu's settings and (when a command declares it) overridable per recording — no other code changes.
 */
export const SETTINGS = Object.freeze({
  [`${SETTINGS_PREFIX}.items`]: { path: 'items', type: 'items', label: 'Menu items', default: ITEM_IDS.map((id) => ({ id, shown: true })) },
  // Record call
  [`${SETTINGS_PREFIX}.callRecord.mode`]: { path: 'callRecord.mode', type: 'enum', values: CALL_RECORD_MODES, label: 'How Record call records', default: 'both-sides' },
  // Background video
  [`${SETTINGS_PREFIX}.bgVideo.camera`]: { path: 'bgVideo.camera', type: 'enum', values: CAMERAS, label: 'Background video camera', default: 'back' },
  [`${SETTINGS_PREFIX}.bgVideo.quality`]: { path: 'bgVideo.quality', type: 'enum', values: QUALITIES, label: 'Background video resolution', default: '1080p' },
  [`${SETTINGS_PREFIX}.bgVideo.fps`]: { path: 'bgVideo.fps', type: 'enum', values: VIDEO_FPS, label: 'Background video frame rate', default: '30' },
  [`${SETTINGS_PREFIX}.bgVideo.bitrate`]: { path: 'bgVideo.bitrate', type: 'enum', values: VIDEO_BITRATES, label: 'Background video quality (bitrate)', default: 'auto' },
  [`${SETTINGS_PREFIX}.bgVideo.orientation`]: { path: 'bgVideo.orientation', type: 'enum', values: ORIENTATIONS, label: 'Background video orientation', default: 'auto' },
  [`${SETTINGS_PREFIX}.bgVideo.recordMic`]: { path: 'bgVideo.recordMic', type: 'boolean', label: 'Record the mic with the video', default: true },
  [`${SETTINGS_PREFIX}.bgVideo.saveLocation`]: { path: 'bgVideo.saveLocation', type: 'enum', values: SAVE_LOCATIONS, label: 'Background video saves to', default: 'media-drop' },
  [`${SETTINGS_PREFIX}.bgVideo.maxLength`]: { path: 'bgVideo.maxLength', type: 'enum', values: VIDEO_SPLITS, label: 'Background video max length / split', default: 'off' },
  // Background audio
  [`${SETTINGS_PREFIX}.bgAudio.micToo`]: { path: 'bgAudio.micToo', type: 'boolean', label: 'Record my mic too', default: true },
  [`${SETTINGS_PREFIX}.bgAudio.quality`]: { path: 'bgAudio.quality', type: 'enum', values: AUDIO_QUALITIES, label: 'Background audio quality (bitrate)', default: 'high' },
  [`${SETTINGS_PREFIX}.bgAudio.format`]: { path: 'bgAudio.format', type: 'enum', values: AUDIO_FORMATS, label: 'Background audio format', default: 'm4a' },
  [`${SETTINGS_PREFIX}.bgAudio.saveLocation`]: { path: 'bgAudio.saveLocation', type: 'enum', values: SAVE_LOCATIONS, label: 'Background audio saves to', default: 'media-drop' },
  [`${SETTINGS_PREFIX}.bgAudio.maxLength`]: { path: 'bgAudio.maxLength', type: 'enum', values: AUDIO_SPLITS, label: 'Background audio max length / split', default: 'off' },
});
export const SETTING_KEYS = Object.freeze(Object.keys(SETTINGS));

/** What `plan` can answer. */
export const PLAN_ACTIONS = Object.freeze(['open-menu', 'start', 'stop', 'none', 'refuse']);
/** The events of the item state machine (`applyEvent`). */
export const EVENTS = Object.freeze(['start', 'started', 'stop', 'stopped', 'fail', 'unavailable', 'available', 'caution']);

/** Spoken lines per command (lower case, the matcher ignores punctuation and a leading "amber" / "please"). */
export const VOICE = Object.freeze({
  'overlay.menu.open': ['open the overlay menu', 'open overlay menu', 'overlay menu', 'drop down the overlay'],
  'overlay.mic.mute': ['mute my mic', 'mute the mic', 'mute my microphone', 'mute the microphone', 'mic off'],
  'overlay.mic.unmute': ['unmute my mic', 'unmute the mic', 'unmute my microphone', 'unmute the microphone', 'mic on'],
  'overlay.mic.toggle': ['toggle my mic', 'toggle the mic', 'toggle mute'],
  'overlay.call-record.start': ['record this call', 'record the call', 'start call recording', 'start recording the call'],
  'overlay.call-record.stop': ['stop recording the call', 'stop call recording', 'stop the call recording'],
  'overlay.bg-video.start': ['start background video', 'start the background video recorder', 'record video in the background', 'start recording video'],
  'overlay.bg-video.stop': ['stop background video', 'stop the background video recorder', 'stop recording video'],
  'overlay.bg-audio.start': ['start background audio', 'start the background audio recorder', 'record audio in the background', 'start recording audio'],
  'overlay.bg-audio.stop': ['stop background audio', 'stop the background audio recorder', 'stop recording audio'],
});

/* ------------------------------------------------------------------ */
/* helpers                                                              */
/* ------------------------------------------------------------------ */

const RE = Object.fromEntries(Object.entries(PATTERNS).map(([k, v]) => [k, new RegExp(v)]));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v) => (Array.isArray(v) ? v : []);
const err = (path, message) => ({ path, message });
export const isItemId = (v) => typeof v === 'string' && v.length <= LIMITS.item && RE.item.test(v);
export const isTimestamp = (v) => typeof v === 'string' && RE.iso.test(v) && !Number.isNaN(Date.parse(v));
const reasonWord = (v) => { const s = str(v, LIMITS.reason); return RE.reason.test(s) ? s : ''; };
const stamp = (v) => (isTimestamp(v) ? v : '');
const isCaution = (reason) => REASONS[reason]?.caution === true;

/** `mic-mute` + `toggle` → ai.amberx.phoneconnect.overlay.MIC_MUTE_TOGGLE. '' for a bad id or verb. Works for later items too. */
export function intentAction(item, verb) {
  if (!isItemId(item) || !VERBS.includes(verb)) return '';
  return `${INTENT_PREFIX}${item.replace(/-/g, '_').toUpperCase()}_${verb.toUpperCase()}`;
}

/** The reverse: { item, verb } | { menu: true } | null. */
export function parseIntentAction(action) {
  if (action === MENU_OPEN_INTENT) return { menu: true };
  if (typeof action !== 'string' || !RE.intent.test(action)) return null;
  const m = /^(.+)_(START|STOP|TOGGLE)$/.exec(action.slice(INTENT_PREFIX.length));
  return { item: m[1].toLowerCase().replace(/_/g, '-'), verb: m[2].toLowerCase() };
}

/** Every intent action the phone app registers: three per item, plus the menu. */
export function intentActions() {
  return [MENU_OPEN_INTENT, ...ITEM_IDS.flatMap((id) => VERBS.map((v) => intentAction(id, v)))];
}

/* ------------------------------------------------------------------ */
/* settings                                                             */
/* ------------------------------------------------------------------ */

const dig = (o, path) => path.split('.').reduce((a, k) => (isObj(a) ? a[k] : undefined), o);
/** Set `path` (dotted) on `o`, making the intermediate objects. Returns `o`. */
const setPath = (o, path, value) => {
  const keys = path.split('.'); let cur = o;
  for (let i = 0; i < keys.length - 1; i++) { if (!isObj(cur[keys[i]])) cur[keys[i]] = {}; cur = cur[keys[i]]; }
  cur[keys[keys.length - 1]] = value; return o;
};

/**
 * The full settings object from whatever is stored, built generically from the SETTINGS catalog:
 * `{ items, callRecord: { mode }, bgVideo: { camera, quality, fps, bitrate, orientation, recordMic, saveLocation,
 * maxLength }, bgAudio: { micToo, quality, format, saveLocation, maxLength } }`. Accepts the nested object (under
 * phoneConnect.overlayMenu) or flat full keys. Item rows keep their order; a row for an unregistered id is kept when
 * it fits the pattern (a later option written by a newer build); a repeated id counts once; registered items missing
 * from the list are appended, shown. Adding a SETTINGS row extends this object with no edit here.
 */
export function normSettings(raw) {
  const src = isObj(raw) ? raw : {};
  const read = (key) => { const s = SETTINGS[key]; const flat = src[key]; return flat !== undefined ? flat : dig(src, s.path); };
  const pick = (key) => { const s = SETTINGS[key]; const v = read(key); return s.type === 'boolean' ? (typeof v === 'boolean' ? v : s.default) : (s.values.includes(v) ? v : s.default); };
  const seen = new Set(); const items = [];
  for (const row of list(read(`${SETTINGS_PREFIX}.items`)).slice(0, LIMITS.items)) {
    const id = typeof row === 'string' ? row : isObj(row) ? row.id : '';
    if (!isItemId(id) || seen.has(id)) continue;
    seen.add(id); items.push({ id, shown: !(isObj(row) && row.shown === false) });
  }
  for (const id of ITEM_IDS) if (!seen.has(id)) items.push({ id, shown: true });
  const out = { items };
  for (const key of SETTING_KEYS) { const s = SETTINGS[key]; if (s.type === 'items') continue; setPath(out, s.path, pick(key)); }
  return out;
}

/** The same settings as flat full keys (what a settings store that keys by name holds). */
export function flatSettings(raw) {
  const s = normSettings(raw);
  return Object.fromEntries(SETTING_KEYS.map((key) => [key, dig(s, SETTINGS[key].path)]));
}

/** Errors in a stored settings object (unknown keys are fine: the registry is open). */
export function validateSettings(raw) {
  const out = [];
  if (!isObj(raw)) return [err('', 'settings must be an object')];
  const items = raw.items ?? raw[`${SETTINGS_PREFIX}.items`];
  if (items !== undefined) {
    if (!Array.isArray(items)) out.push(err('items', 'items must be a list'));
    else {
      const seen = new Set();
      items.forEach((row, i) => {
        if (!isObj(row) || !isItemId(row.id)) out.push(err(`items[${i}].id`, 'an item row needs an id'));
        else if (seen.has(row.id)) out.push(err(`items[${i}].id`, `item ${row.id} is listed twice`));
        else seen.add(row.id);
        if (isObj(row) && typeof row.shown !== 'boolean') out.push(err(`items[${i}].shown`, 'shown must be true or false'));
      });
    }
  }
  for (const key of SETTING_KEYS) {
    const s = SETTINGS[key]; if (s.type === 'items') continue;
    const v = raw[key] !== undefined ? raw[key] : dig(raw, s.path);
    if (v === undefined) continue;
    if (s.type === 'boolean' ? typeof v !== 'boolean' : !s.values.includes(v)) out.push(err(s.path, s.type === 'boolean' ? `${s.path} must be true or false` : `${s.path} must be one of ${s.values.join(', ')}`));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* state                                                                */
/* ------------------------------------------------------------------ */

/**
 * One item's state: { id, state, since, file, reason }.
 *   since   when it entered this state (ISO, '' unknown)
 *   file    a recorder's file: the one being written while on, the last finished one while off; '' otherwise
 *   reason  why, as a word: always set on error and unavailable ('failed' / 'not-supported' when none was given);
 *           on `on` only a caution word; empty on off and starting
 */
export function normItemState(raw, id) {
  const src = isObj(raw) ? raw : {};
  const itemId = isItemId(id) ? id : isItemId(src.id) ? src.id : '';
  const state = STATES.includes(src.state) ? src.state : 'off';
  let reason = reasonWord(src.reason);
  if (state === 'error') reason = reason || 'failed';
  else if (state === 'unavailable') reason = reason || 'not-supported';
  else if (state === 'on') reason = isCaution(reason) ? reason : '';
  else reason = '';
  const recorder = (ITEMS[itemId]?.kind ?? 'recorder') === 'recorder';
  const file = recorder && (state === 'on' || state === 'off' || state === 'error') ? str(src.file, LIMITS.file) : '';
  return { id: itemId, state, since: stamp(src.since), file, reason };
}

/**
 * The whole menu state: { $axf, at, open, items }. One row per registered item in registry order (a missing one is
 * `off`), then any later item the phone reported, in the order given. `items` may arrive as a list or keyed by id.
 */
export function normState(raw) {
  const src = isObj(raw) ? raw : {};
  const given = new Map();
  const rows = Array.isArray(src.items) ? src.items : isObj(src.items) ? Object.entries(src.items).map(([id, v]) => ({ ...(isObj(v) ? v : {}), id })) : [];
  for (const row of rows.slice(0, LIMITS.items)) if (isObj(row) && isItemId(row.id) && !given.has(row.id)) given.set(row.id, row);
  const items = ITEM_IDS.map((id) => normItemState(given.get(id), id));
  for (const [id, row] of given) if (!ITEMS[id]) items.push(normItemState(row, id));
  return { $axf: TAG, at: stamp(src.at), open: src.open === true, items };
}

/** Strict errors in a reported state (what the console answers `validation` with). */
export function validateState(raw) {
  if (!isObj(raw)) return [err('', 'state must be an object')];
  const out = [];
  if (raw.$axf !== TAG) out.push(err('$axf', `$axf must be ${TAG}`));
  if (!isTimestamp(raw.at)) out.push(err('at', 'at must be an ISO time'));
  if (typeof raw.open !== 'boolean') out.push(err('open', 'open must be true or false'));
  if (!Array.isArray(raw.items)) return [...out, err('items', 'items must be a list')];
  if (raw.items.length > LIMITS.items) out.push(err('items', `at most ${LIMITS.items} items`));
  const seen = new Set();
  raw.items.forEach((row, i) => {
    const p = `items[${i}]`;
    if (!isObj(row)) { out.push(err(p, 'an item must be an object')); return; }
    if (!isItemId(row.id)) out.push(err(`${p}.id`, 'bad item id'));
    else if (seen.has(row.id)) out.push(err(`${p}.id`, `item ${row.id} is listed twice`));
    else seen.add(row.id);
    if (!STATES.includes(row.state)) out.push(err(`${p}.state`, `state must be one of ${STATES.join(', ')}`));
    if (row.since !== '' && !isTimestamp(row.since)) out.push(err(`${p}.since`, 'since must be an ISO time or empty'));
    if (typeof row.file !== 'string' || row.file.length > LIMITS.file) out.push(err(`${p}.file`, `file must be a string of at most ${LIMITS.file}`));
    else if (row.file && (ITEMS[row.id]?.kind === 'switch' || row.state === 'starting' || row.state === 'unavailable')) out.push(err(`${p}.file`, 'no file on a switch, or while starting or unavailable'));
    if (typeof row.reason !== 'string' || (row.reason !== '' && (row.reason.length > LIMITS.reason || !RE.reason.test(row.reason)))) out.push(err(`${p}.reason`, 'reason must be a word or empty'));
    else if ((row.state === 'error' || row.state === 'unavailable') && !row.reason) out.push(err(`${p}.reason`, `${row.state} needs a reason`));
    else if ((row.state === 'off' || row.state === 'starting') && row.reason) out.push(err(`${p}.reason`, `no reason on ${row.state}`));
    else if (row.state === 'on' && row.reason && !isCaution(row.reason)) out.push(err(`${p}.reason`, 'on carries only a caution reason'));
  });
  for (const id of ITEM_IDS) if (!seen.has(id)) out.push(err('items', `item ${id} is missing`));
  for (const id of seen) for (const other of ITEMS[id]?.excludes ?? []) {
    const a = raw.items.find((r) => r?.id === id); const b = raw.items.find((r) => r?.id === other);
    if (id < other && a?.state === 'on' && b?.state === 'on') out.push(err('items', `${id} and ${other} cannot both be on`));
  }
  return out;
}

const itemOf = (state, id) => normState(state).items.find((r) => r.id === id) ?? normItemState(null, id);

/** The rows the menu shows, in the settings' order: registered items that are shown, each with its live state. */
export function menuRows(settings, state) {
  const s = normSettings(settings);
  return s.items.filter((row) => row.shown && ITEMS[row.id]).map((row) => {
    const def = ITEMS[row.id]; const st = itemOf(state, row.id);
    return {
      id: def.id, kind: def.kind, icon: def.icon, label: st.state === 'on' ? def.onLabel : def.label,
      state: st.state, since: st.since, file: st.file, reason: st.reason, reasonLabel: st.reason ? REASONS[st.reason]?.label ?? st.reason : '',
      enabled: st.state !== 'unavailable' && st.state !== 'starting', intent: intentAction(def.id, 'toggle'),
    };
  });
}

/* ------------------------------------------------------------------ */
/* commands                                                             */
/* ------------------------------------------------------------------ */

export function resolveCommand(name) {
  const c = typeof name === 'string' ? COMMANDS[name] : null;
  return c ? { command: name, ...c } : null;
}

export function argumentErrors(command, args) {
  const c = COMMANDS[command];
  if (!c) return [err('command', `unknown command ${String(command)}`)];
  if (args == null) return [];
  if (!isObj(args)) return [err('arguments', 'arguments must be an object')];
  const out = [];
  for (const [k, v] of Object.entries(args)) {
    if (FORBIDDEN_ARGUMENTS.includes(k)) out.push(err(`arguments.${k}`, 'the mic track is set on the phone and in Phone Connect settings, never by a command'));
    else if (!c.arguments[k]) out.push(err(`arguments.${k}`, `${command} takes no ${k}`));
    else if (!c.arguments[k].enum.includes(v)) out.push(err(`arguments.${k}`, `${k} must be one of ${c.arguments[k].enum.join(', ')}`));
  }
  return out;
}

/**
 * What the phone does for a command, given the settings and the current state. Never throws.
 *   { do: 'open-menu' }
 *   { do: 'start', item, intent, options, foreground }   options: the item's settings with the command's overrides
 *   { do: 'stop', item, intent }
 *   { do: 'none', item, why }                             already there (start while on or starting, stop while off)
 *   { do: 'refuse', item, reason, errors? }               unknown command, bad arguments, unavailable, or busy
 * A toggle becomes start or stop from the item's state. A start clears an earlier error.
 */
export function plan(command, args, settings, state) {
  const c = resolveCommand(command);
  if (!c) return { do: 'refuse', item: '', reason: 'not-supported', errors: [err('command', `unknown command ${String(command)}`)] };
  const errors = argumentErrors(command, args);
  if (errors.length) return { do: 'refuse', item: c.item, reason: 'failed', errors };
  if (!c.item) return { do: 'open-menu' };
  const def = ITEMS[c.item]; const s = normSettings(settings); const all = normState(state);
  const cur = all.items.find((r) => r.id === c.item);
  const running = cur.state === 'on' || cur.state === 'starting';
  const verb = c.verb === 'toggle' ? (running ? 'stop' : 'start') : c.verb;
  if (verb === 'stop') return running ? { do: 'stop', item: c.item, intent: intentAction(c.item, 'stop') } : { do: 'none', item: c.item, why: 'already-off' };
  if (cur.state === 'unavailable') return { do: 'refuse', item: c.item, reason: cur.reason };
  if (running) return { do: 'none', item: c.item, why: 'already-on' };
  const a = isObj(args) ? args : {};
  // Options = the item's settings resolved, with any command argument overriding the one it names. The mic track is
  // never an option a command sets (MIC RULE): a recorder's mic setting still rides as an option, sourced from the
  // setting only, under a name that is not `mic`.
  const options = {};
  const argFor = (settingPath) => Object.entries(c.arguments).find(([, ad]) => ad.setting === settingPath)?.[0];
  for (const settingPath of def.settings) {
    const seg = settingPath.split('.').pop();
    const argName = argFor(settingPath);
    options[seg] = argName && a[argName] !== undefined ? a[argName] : dig(s, settingPath);
  }
  if (c.item === 'bg-audio') options.engine = def.engine;
  const clash = def.excludes.find((id) => { const o = all.items.find((r) => r.id === id); return o && (o.state === 'on' || o.state === 'starting'); });
  if (clash) return { do: 'refuse', item: c.item, reason: 'busy', errors: [err('item', `${clash} is recording: stop it first`)] };
  return { do: 'start', item: c.item, intent: intentAction(c.item, 'start'), options, foreground: def.foreground };
}

/**
 * The item state machine. `event` is { type, file?, reason? }; `at` stamps `since` when the state changes.
 *   start        off | error → starting (a switch goes straight to on)
 *   started      starting → on (file = the file being written; reason = a caution word, if any)
 *   caution      on → on with the caution reason set or cleared (speaker went off, mic was muted)
 *   stop         starting | on → off for a switch; a recorder stays as it is until `stopped`
 *   stopped      → off (file = the finished file)
 *   fail         → error (reason; the file written so far is kept)
 *   unavailable  → unavailable (reason)
 *   available    unavailable → off
 * An event that does not apply returns the state unchanged.
 */
export function applyEvent(itemState, event, at) {
  const cur = normItemState(itemState);
  const ev = isObj(event) ? event : {};
  const isSwitch = ITEMS[cur.id]?.kind === 'switch';
  const to = (state, more = {}) => normItemState({ id: cur.id, state, since: state === cur.state ? cur.since : stamp(at), file: '', reason: '', ...more }, cur.id);
  switch (ev.type) {
    case 'start': return cur.state === 'off' || cur.state === 'error' ? to(isSwitch ? 'on' : 'starting') : cur;
    case 'started': return cur.state === 'starting' ? to('on', { file: ev.file, reason: ev.reason }) : cur;
    case 'caution': return cur.state === 'on' ? to('on', { file: cur.file, reason: ev.reason }) : cur;
    case 'stop': return isSwitch && (cur.state === 'on' || cur.state === 'starting') ? to('off') : cur;
    case 'stopped': return cur.state === 'unavailable' ? cur : to('off', { file: ev.file ?? cur.file });
    case 'fail': return cur.state === 'unavailable' ? cur : to('error', { file: ev.file ?? cur.file, reason: ev.reason });
    case 'unavailable': return to('unavailable', { reason: ev.reason });
    case 'available': return cur.state === 'unavailable' ? to('off') : cur;
    default: return cur;
  }
}

/** The command a spoken line means ('' when none). Exact phrase match after tidying: no guessing on a recorder. */
export function matchVoice(text) {
  const said = str(text, 200).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(hey )?amber /, '').replace(/^please /, '').replace(/ please$/, '');
  for (const [command, phrases] of Object.entries(VOICE)) if (phrases.includes(said)) return command;
  return '';
}

/* ------------------------------------------------------------------ */
/* registry snapshot and JSON Schemas                                   */
/* ------------------------------------------------------------------ */

/** JSON Schemas of the state record and the settings object. */
export function jsonSchemas() {
  const itemState = {
    type: 'object', required: ['id', 'state', 'since', 'file', 'reason'], additionalProperties: true,
    properties: {
      id: { type: 'string', pattern: PATTERNS.item, maxLength: LIMITS.item, examples: [...ITEM_IDS] },
      state: { enum: [...STATES] },
      since: { anyOf: [{ const: '' }, { type: 'string', pattern: PATTERNS.iso }], description: 'When the item entered this state.' },
      file: { type: 'string', maxLength: LIMITS.file, description: 'A recorder\'s file: being written while on, the last finished one while off.' },
      reason: { anyOf: [{ const: '' }, { type: 'string', pattern: PATTERNS.reason, maxLength: LIMITS.reason }], examples: Object.keys(REASONS), description: 'Required on error and unavailable; on `on` only a caution word.' },
    },
  };
  const leaf = (s) => (s.type === 'boolean' ? { type: 'boolean', default: s.default } : { enum: [...s.values], default: s.default });
  // Group every non-items setting under the first segment of its path (callRecord, bgVideo, bgAudio …).
  const settingsProps = {
    items: { type: 'array', maxItems: LIMITS.items, default: SETTINGS[`${SETTINGS_PREFIX}.items`].default, items: { type: 'object', required: ['id', 'shown'], properties: { id: { type: 'string', pattern: PATTERNS.item, maxLength: LIMITS.item }, shown: { type: 'boolean' } } } },
  };
  for (const key of SETTING_KEYS) {
    const s = SETTINGS[key]; if (s.type === 'items') continue;
    const [group, name] = s.path.split('.');
    (settingsProps[group] ??= { type: 'object', properties: {} }).properties[name] = leaf(s);
  }
  return {
    state: {
      $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://amberx.ai/axf/schemas/overlay-menu-state.json',
      title: 'overlay-menu@1: the state of the phone overlay\'s drop-down menu',
      type: 'object', required: ['$axf', 'at', 'open', 'items'], additionalProperties: true,
      properties: { $axf: { const: TAG }, at: { type: 'string', pattern: PATTERNS.iso }, open: { type: 'boolean' }, items: { type: 'array', maxItems: LIMITS.items, items: itemState } },
    },
    settings: {
      $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://amberx.ai/axf/schemas/overlay-menu-settings.json',
      title: `overlay-menu@1: the settings under ${SETTINGS_PREFIX}`,
      type: 'object', additionalProperties: true,
      properties: settingsProps,
    },
  };
}

/** The snapshot in framework/schemas/overlay-menu.json (`check-overlay-menu.mjs --write`); what a port reads. */
export function registry() {
  return JSON.parse(JSON.stringify({
    $id: 'axf/overlay-menu', tag: TAG, capability: CAPABILITY, states: STATES, verbs: VERBS, kinds: KINDS, policies: POLICIES,
    patterns: PATTERNS, limits: LIMITS, items: ITEMS, reasons: REASONS, commands: COMMANDS, forbiddenArguments: FORBIDDEN_ARGUMENTS,
    intentPrefix: INTENT_PREFIX, menuOpenIntent: MENU_OPEN_INTENT, intents: intentActions(),
    settingsPrefix: SETTINGS_PREFIX, settings: SETTINGS, callRecordModes: CALL_RECORD_MODES, cameras: CAMERAS, qualities: QUALITIES,
    videoFps: VIDEO_FPS, videoBitrates: VIDEO_BITRATES, orientations: ORIENTATIONS, audioQualities: AUDIO_QUALITIES,
    audioFormats: AUDIO_FORMATS, saveLocations: SAVE_LOCATIONS, videoSplits: VIDEO_SPLITS, audioSplits: AUDIO_SPLITS,
    callRecord: CALL_RECORD, planActions: PLAN_ACTIONS, events: EVENTS, voice: VOICE, schemas: jsonSchemas(),
  }));
}
