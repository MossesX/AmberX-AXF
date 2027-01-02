/* ------------------------------------------------------------------ what an answer asks the page to do */

/**
 * A command's answer can ask the page for four things, whichever app answered (amberx-answer@1). Each is acted on
 * once, when the answer comes back from a press or a command run on this page, on a phone and on a wide screen:
 *
 *   listen   { command, arg?, args? }   listen once, then run `command` with what was heard in `arg` (`words` when
 *                                       none is named). The command is one of the app that answered, never another's.
 *   speak    'text'                     read the text aloud (what was being read stops first).
 *   openUrl  'address'                  open the address in a new tab: on a phone that is the phone's own browser,
 *                                       and inside the AXF Console app the app is asked to hand it to the phone's
 *                                       browser when it can. Only https, or a path of this console.
 *   keyboard true | false               true: the keyboard goes to the app's place to type (its keyboard field, else
 *                                       its first field), which brings up a phone's keyboard; false: it is closed.
 *
 * An answer with none of them does nothing here. A value that is not what is listed above is left alone, with no
 * error: a number for `speak`, a `listen` without a command, an address that is not https. What cannot be done in
 * this browser (no microphone, no voice) is said in plain words, once, and nothing else changes.
 *
 * `honourAnswer(r, command)` is called by `run` (desk/commands.mjs) for every answer that is not the page's own
 * housekeeping; the keyboard is given after the answer is drawn (`answerDrawn`, called by desk/page.mjs), because
 * the field it goes to is drawn again with every answer.
 */
const ANSWER_FRAME = 'amberx-answer@1';
/** The longest text read aloud in one go, and the longest an address may be. */
const ANSWER_SPEAK_MAX = 4000;
const ANSWER_URL_MAX = 2000;
/** How long a keyboard that was asked for waits for its field to be drawn. */
const ANSWER_KEYS_WAIT_MS = 3000;
const ANSWER_COMMAND = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9_-]*)+$/i;

/** The answers already acted on: the same answer is never acted on twice. */
const answersDone = new WeakSet();
/** The listening going on now (one at a time), and the keyboard an answer asked for that is not given yet. */
let answerListening = null;
let answerKeys = null;
/** What this browser cannot do is said once a page, not with every answer. */
const answerSaid = new Set();
/** A place to type an app handed over itself (a live picture's keyboard field), by app: `{ open(), close() }`. */
const answerKeyboards = new Map();

const answerPhone = () => root.hasAttribute('data-fx-narrow');
const answerAppOf = (command) => String(command ?? '').split('.')[0];
function answerSayOnce(key, message) {
  if (answerSaid.has(key)) return;
  answerSaid.add(key);
  toast(message, 'warning');
}

/**
 * What an answer asks for, checked: `[{ kind, … }]` in the order they are acted on; nothing for an answer without
 * them, and nothing for a value that is not right. `command` is the command that answered.
 */
function answerActs(r, command = '') {
  const out = [];
  if (!r || typeof r !== 'object') return out;
  const app = answerAppOf(command);
  // (an address is handed over also by an answer that says it could not do it here: "open it in the phone's browser")
  if (typeof r.openUrl === 'string' && r.openUrl.trim() && r.openUrl.length <= ANSWER_URL_MAX) {
    let u = null;
    try { u = new URL(r.openUrl.trim(), window.location.origin); } catch { u = null; }
    if (u && (u.protocol === 'https:' || u.origin === window.location.origin)) out.push({ kind: 'openUrl', href: u.href, here: u.origin === window.location.origin, host: u.hostname });
  }
  if (r.ok !== true) return out;
  if (typeof r.speak === 'string' && r.speak.trim()) out.push({ kind: 'speak', text: r.speak.trim().slice(0, ANSWER_SPEAK_MAX) });
  const l = r.listen;
  if (l && typeof l === 'object' && !Array.isArray(l) && typeof l.command === 'string' && ANSWER_COMMAND.test(l.command) && (!app || answerAppOf(l.command) === app)
    && (l.arg === undefined || (typeof l.arg === 'string' && /^[A-Za-z][\w-]*$/.test(l.arg)))) {
    out.push({ kind: 'listen', command: l.command, arg: l.arg ?? 'words', args: l.args && typeof l.args === 'object' && !Array.isArray(l.args) ? l.args : {} });
  }
  if (r.keyboard === true || r.keyboard === false) out.push({ kind: 'keyboard', open: r.keyboard, app: typeof r.screen === 'string' && r.screen ? r.screen : app });
  return out;
}

/**
 * Act on what an answer asks for, once. Answers what was acted on (`[kind…]`); never throws: whatever goes wrong
 * with one of them is skipped, and the press that got the answer goes on as it would have.
 */
function honourAnswer(r, command = '') {
  const did = [];
  let acts = [];
  try {
    if (!r || typeof r !== 'object' || answersDone.has(r)) return did;
    answersDone.add(r);
    acts = answerActs(r, command);
  } catch { return did; }
  for (const a of acts) {
    try {
      const ok = a.kind === 'openUrl' ? answerOpen(a) : a.kind === 'speak' ? answerSpeak(a.text) : a.kind === 'listen' ? answerListen(a) : answerKeyboard(a);
      if (ok) did.push(a.kind);
    } catch { /* one that cannot be done here never stops the others */ }
  }
  return did;
}

/* ---- openUrl ---- */

/**
 * Open an address. A path of this console and a site of its own family open as they always did (`openAnswered`);
 * any other https page opens in a new tab that knows nothing of this one. Inside the AXF Console app the app hands
 * it to the phone's own browser when it says it can (`openUrl` among its features).
 */
function answerOpen(a) {
  const family = (h) => h.split('.').slice(-2).join('.');
  if (inApp) {
    if (nativeInfo === undefined) { try { nativeInfo = JSON.parse(nativeHost.info?.() ?? 'null'); } catch { nativeInfo = null; } }
    if (!a.here && typeof nativeHost.openUrl === 'function' && Array.isArray(nativeInfo?.features) && nativeInfo.features.includes('openUrl')) {
      let raw = null;
      try { raw = nativeHost.openUrl(a.href); } catch { raw = null; }
      let got = null;
      try { got = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { got = null; }
      if (got === true || got?.ok === true) return true;
    }
  }
  if (a.here || family(a.host) === family(window.location.hostname)) return openAnswered(a.href);
  const open = () => window.open(a.href, '_blank', 'noopener,noreferrer');
  // a browser that holds a new tab back still gets there: the way is said, with a press of the person's own
  if (!open()) toast(`This browser held ${a.host} back.`, 'warning', { label: 'Open it', title: a.href, command: '', address: 'view:amberx-desktop/link:open-answered', press: () => { open(); } });
  return true;
}

/* ---- speak ---- */

/** Read a text aloud, in the page's language. What was being read stops first. */
function answerSpeak(text) {
  const synth = window.speechSynthesis;
  const Utterance = window.SpeechSynthesisUtterance;
  if (!synth || typeof synth.speak !== 'function' || typeof Utterance !== 'function') {
    answerSayOnce('speak', 'This browser cannot read aloud. The answer is on the screen.');
    return false;
  }
  try { synth.cancel?.(); } catch { /* nothing was being read */ }
  const u = new Utterance(text);
  u.lang = root.lang || navigator.language || 'en';
  synth.speak(u);
  return true;
}

/* ---- listen ---- */

/** Stop listening, if the page is. What was heard so far is not sent. */
function answerStopListening() {
  const was = answerListening;
  answerListening = null;
  if (!was) return false;
  try { was.rec.abort(); } catch { /* it had ended by itself */ }
  return true;
}

/**
 * Listen once and run the named command with what was heard. One listening at a time: asking again starts over.
 * Nothing heard, or a microphone the browser does not give, is said in plain words and nothing is run.
 */
function answerListen(a) {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (typeof Recognition !== 'function') {
    answerSayOnce('listen', 'This browser cannot listen. Type it instead.');
    return false;
  }
  answerStopListening();
  const rec = new Recognition();
  const mine = { rec, heard: false };
  rec.lang = root.lang || navigator.language || 'en';
  rec.continuous = false;
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  const over = () => { if (answerListening === mine) answerListening = null; };
  rec.onresult = (e) => {
    if (answerListening !== mine || mine.heard) return;
    let text = '';
    try { for (const res of Array.from(e.results ?? [])) if (res?.isFinal !== false) text += ` ${res?.[0]?.transcript ?? ''}`; } catch { text = ''; }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) return;
    mine.heard = true;
    over();
    try { rec.stop(); } catch { /* it had ended by itself */ }
    // (a press on its way is let through first: what was heard is never dropped)
    whenFree(() => { void run(a.command, { ...a.args, [a.arg]: text }); });
  };
  rec.onerror = (e) => {
    if (answerListening !== mine) return;
    over();
    const why = String(e?.error ?? '');
    if (why === 'aborted') return;
    toast(why === 'not-allowed' || why === 'service-not-allowed' ? 'The microphone is not allowed for this page. Allow it in the browser, or type it instead.'
      : why === 'no-speech' ? 'Nothing was heard. Press it again to talk.'
        : 'Listening did not work. Type it instead.', 'warning');
  };
  rec.onend = () => {
    if (answerListening !== mine) return;
    over();
    if (!mine.heard) toast('Nothing was heard. Press it again to talk.', 'warning');
  };
  answerListening = mine;
  try { rec.start(); } catch { over(); toast('Listening did not work. Type it instead.', 'warning'); return false; }
  toast('Listening. Say it now.', 'success', { label: 'Stop', title: 'Stop listening', command: '', address: 'view:amberx-desktop/button:stop-listening', press: () => { answerStopListening(); } });
  return true;
}

/* ---- keyboard ---- */

/**
 * An app's own place to type (a live picture's keyboard field) is handed over by what draws it: `open()` gives it
 * the keyboard, `close()` takes it away. Handing over nothing takes the app's place away again.
 */
function answerKeyboardFor(app, handle) {
  if (handle && typeof handle.open === 'function') answerKeyboards.set(app, handle); else answerKeyboards.delete(app);
}

/** Where the keyboard goes in an app's page: the field marked for it, else its first field that can be typed in. */
function answerField(app, scope = document) {
  const pages = [...(scope.matches?.('[data-axf-page]') ? [scope] : []), ...scope.querySelectorAll('[data-axf-page]')]
    .filter((p) => { const at = p.getAttribute('data-axf-target') ?? ''; return p.getAttribute('data-axf-page') === app || at === `view:${app}` || at.startsWith(`view:${app}/`); });
  for (const p of pages) {
    const marked = p.querySelector('[data-axf-keyboard]:not(:disabled)');
    if (marked) return marked;
    const first = [...p.querySelectorAll('textarea, input, [contenteditable="true"]')].find((n) => !n.disabled && typesIn(n));
    if (first) return first;
  }
  return null;
}

/** The keyboard an answer asked for is closed at once; one to open waits for its field to be drawn (`answerDrawn`). */
function answerKeyboard(a) {
  if (!a.open) {
    answerKeys = null;
    try { answerKeyboards.get(a.app)?.close?.(); } catch { /* the app's own trouble */ }
    const had = document.activeElement;
    if (typesIn(had)) had.blur();
    keysUp = false;
    try { navigator.virtualKeyboard?.hide?.(); } catch { /* this browser has no say over its keyboard */ }
    return true;
  }
  answerKeys = { app: a.app, at: Date.now() };
  // an app whose screen is not a page (or is not drawn again) still gets it
  setTimeout(() => answerKeysGive(), 400);
  return true;
}

/** Give the keyboard that was asked for, if its place is there now. Answers whether it was given. */
function answerKeysGive(scope = document) {
  const want = answerKeys;
  if (!want) return false;
  if (Date.now() - want.at > ANSWER_KEYS_WAIT_MS) { answerKeys = null; return false; }
  const own = answerKeyboards.get(want.app);
  if (own) {
    answerKeys = null;
    focusNext = '';
    try { own.open(); } catch { return false; }
    return true;
  }
  const field = answerField(want.app, scope);
  if (!field || !field.isConnected) return false;
  answerKeys = null;
  // (the draw's own focus does not take it back, and on a touch screen the field is pressed as if by the person)
  focusNext = '';
  wakeField(field);
  field.focus({ preventScroll: true });
  try { navigator.virtualKeyboard?.show?.(); } catch { /* the focus brings it up where the browser allows */ }
  return true;
}

/**
 * A page was drawn (desk/page.mjs calls this with the page's node and its app): a keyboard an answer asked for goes
 * to it once the draw is done with the focus (two frames on, after the draw's own place for the keyboard).
 */
function answerDrawn(node, app) {
  if (!answerKeys || answerKeys.app !== app) return;
  requestAnimationFrame(() => requestAnimationFrame(() => { try { answerKeysGive(node.isConnected ? node : document); } catch { /* never the reason a draw fails */ } }));
}
