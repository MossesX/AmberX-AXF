#!/usr/bin/env node
/**
 * What an answer asks the page to do (amberx-answer@1, desk/answer.mjs): listen, speak, openUrl and keyboard.
 *
 *   node apps/devconsole/desk/answer.test.mjs
 *
 * The part is run here for real, together with the page's real `run` (desk/commands.mjs), on a small stand-in for
 * the browser: a press is sent through `run`, the shell's answer is made up, and what the page then does is counted.
 * Everything is done twice, as a phone and as a wide screen.
 *
 * Fails when:
 *   - an answer's listen, speak, openUrl or keyboard is not acted on, or is acted on more than once
 *   - an answer with none of them changes anything
 *   - a value that is not right (a number to speak, a listen without a command or for another app, an address that
 *     is not https, a keyboard that is not true or false) is acted on, or throws
 *   - the page's own housekeeping (a quiet run) acts on an answer
 *   - what was heard is not sent to the named command, in the named argument, exactly once
 *   - a browser that cannot listen or speak is not told so in plain words, or is told with every answer
 *   - the part is not in the page's script, `run` does not call it, or a drawn page does not give the keyboard
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { joinParts, partProblems, partsOf } from '../page-parts.mjs';

const file = (name) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8');

let failed = 0;
let count = 0;
function check(name, ok, detail) {
  count += 1;
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}${detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

/* ------------------------------------------------------------------ a small stand-in for the browser */

/** The names the two parts read from the rest of the page's script, handed in by the stand-in. */
const GIVEN = ['window', 'document', 'navigator', 'root', '$', 'el', 'ask', 'draw', 'paint', 'fills', 'flushEdit', 'loadAfterMs', 'endLoading', 'downloadFile', 'leaveDesktop', 'openTipMenu',
  'openAnswered', 'whenFree', 'typesIn', 'wakeField', 'nativeHost', 'inApp', 'requestAnimationFrame', 'setTimeout', 'clearTimeout', 'CustomEvent'];
/** What the other parts keep, which these two read or set. */
const KEPT = "let nativeInfo; let keysUp = true; let focusNext = 'before'; let openMenu = ''; let armed = ''; let rowMenu = null; let ctxMenu = null; let loadTimer = 0; let loading = null; let focusAfterLoad = ''; let leaveSeen = -1; const EDIT_FLUSH = 'amberx.edit.flush';";
const TOLD = 'return { run, toast, honourAnswer, answerActs, answerDrawn, answerKeysGive, answerKeyboardFor, answerStopListening, ANSWER_FRAME, kept: () => ({ keysUp, focusNext, busy }) };';
const load = new Function('given', `const { ${GIVEN.join(', ')} } = given;\n${KEPT}\n${file('desk/commands.mjs')}\n${file('desk/answer.mjs')}\n${TOLD}`);

const textOf = (n) => (typeof n === 'string' ? n : (n?.kids ?? []).map(textOf).join(''));
function node(tag, cls, attrs, kids) {
  return { tag, cls, attrs: attrs ?? {}, kids: [...kids], on: {}, gone: false, addEventListener(ev, fn) { this.on[ev] = fn; }, append(...more) { this.kids.push(...more); }, remove() { this.gone = true; }, setAttribute() {}, removeAttribute() {} };
}

/** A field of a page: it counts the times it was given the keyboard and the times it lost it. */
function field(o = {}) {
  return { tagName: 'TEXTAREA', disabled: false, isConnected: true, focused: 0, blurred: 0, woken: 0, marked: Boolean(o.marked), focus() { this.focused += 1; }, blur() { this.blurred += 1; } };
}
/** A drawn page of an app with its fields. */
function pageOf(app, fields) {
  return {
    isConnected: true, fields,
    getAttribute: (k) => (k === 'data-axf-page' ? app : k === 'data-axf-target' ? `view:${app}` : null),
    matches: (sel) => sel === '[data-axf-page]',
    querySelector: (sel) => (sel.startsWith('[data-axf-keyboard]') ? fields.find((f) => f.marked && !f.disabled) ?? null : null),
    querySelectorAll: (sel) => (sel === '[data-axf-page]' ? [] : fields),
  };
}

/**
 * A page: `phone` = a phone's narrow screen; `app` = inside the AXF Console app (`features`: what it says it can do);
 * `hears` / `speaks` = whether this browser can. `answers` is what the shell answers, by command.
 */
function makePage({ phone = false, app = false, features = [], hears = true, speaks = true, blocked = false, answers = {} } = {}) {
  const seen = { asked: [], draws: 0, toasts: [], opened: [], family: [], native: [], spoken: [], cancelled: 0, recs: [], frames: [], timers: [], hidden: 0, shown: 0 };
  const pages = [];
  class Recognition {
    constructor() { this.started = 0; this.stopped = 0; this.aborted = 0; seen.recs.push(this); }
    start() { this.started += 1; }
    stop() { this.stopped += 1; }
    abort() { this.aborted += 1; }
  }
  class Utterance { constructor(text) { this.text = text; } }
  const window = {
    location: { origin: 'https://devconsole.amberxai.com', hostname: 'devconsole.amberxai.com' },
    open: (href, target, how) => { seen.opened.push({ href, target, how }); return blocked ? null : {}; },
    ...(hears ? { webkitSpeechRecognition: Recognition } : {}),
    ...(speaks ? { speechSynthesis: { cancel: () => { seen.cancelled += 1; }, speak: (u) => { seen.spoken.push({ text: u.text, lang: u.lang }); } }, SpeechSynthesisUtterance: Utterance } : {}),
  };
  const document = {
    activeElement: null,
    dispatchEvent() {},
    querySelectorAll: (sel) => (sel === '[data-axf-page]' ? pages : []),
    matches: () => false,
  };
  const toasts = { append: (n) => { seen.toasts.push(n); } };
  const view = { setAttribute() {}, removeAttribute() {} };
  const given = {
    window, document,
    navigator: { language: 'en-US', userActivation: { isActive: true }, virtualKeyboard: { show: () => { seen.shown += 1; }, hide: () => { seen.hidden += 1; } } },
    root: { lang: 'en', hasAttribute: (k) => k === 'data-fx-narrow' && phone },
    $: (id) => (id === 'amberx-toasts' ? toasts : view),
    el: (tag, cls, attrs, ...kids) => node(tag, cls, attrs, kids),
    ask: async (path, body) => { seen.asked.push(body); const a = answers[body.command]; return typeof a === 'function' ? a(body.args) : a ?? { ok: true }; },
    draw: async () => { seen.draws += 1; },
    paint() {}, fills: () => null, flushEdit: async () => ({ ok: true }), loadAfterMs: () => 150, endLoading: () => false,
    downloadFile() {}, leaveDesktop() {}, openTipMenu() {},
    // (the page's own way for a path of this console and its family of sites: desk/panes.mjs)
    openAnswered: (href) => { seen.family.push(href); return true; },
    whenFree: (fn) => fn(),
    typesIn: (n) => Boolean(n) && n.tagName === 'TEXTAREA',
    wakeField: (n) => { n.woken += 1; },
    nativeHost: app ? { info: () => JSON.stringify({ features }), openUrl: (href) => { seen.native.push(href); return JSON.stringify({ ok: true }); } } : null,
    inApp: app,
    requestAnimationFrame: (fn) => { seen.frames.push(fn); },
    setTimeout: (fn, ms) => { seen.timers.push({ fn, ms }); return seen.timers.length; },
    clearTimeout() {},
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  };
  const page = load(given);
  /** Every frame asked for is run, until none is left (a frame may ask for the next). */
  const frames = () => { for (let i = 0; i < 6 && seen.frames.length; i++) for (const fn of seen.frames.splice(0)) fn(); };
  const said = () => seen.toasts.map(textOf);
  return { ...page, seen, pages, document, frames, said };
}

const MODES = [['phone', { phone: true }], ['wide', { phone: false }]];
const none = (p) => p.seen.opened.length === 0 && p.seen.family.length === 0 && p.seen.native.length === 0 && p.seen.spoken.length === 0 && p.seen.recs.length === 0 && p.seen.frames.length === 0
  && p.seen.toasts.length === 0 && p.seen.hidden === 0 && p.seen.shown === 0;

for (const [mode, how] of MODES) {
  const on = (name) => `${mode}: ${name}`;

  /* ---- an answer with none of them behaves as today ---- */
  {
    const p = makePage({ ...how, answers: { 'runpod.pods.refresh': { ok: true, said: 'Pods read again.', screen: 'runpod', tab: 'pods' } } });
    const f = field();
    p.pages.push(pageOf('runpod', [f]));
    const r = await p.run('runpod.pods.refresh', {});
    check(on('an answer with none of them changes nothing: the command is asked once, the page drawn once, nothing opened, said, heard or focused'),
      r.ok && p.seen.asked.length === 1 && p.seen.draws === 1 && none(p) && f.focused === 0 && f.blurred === 0 && p.kept().keysUp === true && p.kept().focusNext === 'before' && p.kept().busy === false, p.seen);
    check(on('nothing is asked of an answer without them'), p.answerActs(r, 'runpod.pods.refresh').length === 0 && p.honourAnswer({ ok: true }, 'runpod.pods.refresh').length === 0);
  }

  /* ---- listen ---- */
  {
    const p = makePage({ ...how, answers: { 'runpod.chat.talk': { ok: true, screen: 'runpod', tab: 'claude', listen: { command: 'runpod.chat.say', arg: 'words' }, said: 'Listening. Say what you want.' }, 'runpod.chat.say': (args) => ({ ok: true, said: `Sent: ${args.words}` }) } });
    await p.run('runpod.chat.talk', {});
    const rec = p.seen.recs[0];
    check(on('listen: the page starts listening, once, and says so with a Stop'), p.seen.recs.length === 1 && rec.started === 1 && rec.continuous === false && rec.lang === 'en' && p.said().length === 1 && /^Listening\. Say it now\.Stop$/.test(p.said()[0]), p.said());
    check(on('listen: nothing else is done with it'), p.seen.opened.length === 0 && p.seen.spoken.length === 0 && p.seen.asked.length === 1);
    rec.onresult({ results: [Object.assign([{ transcript: ' a pod for   video ' }], { isFinal: true })] });
    await new Promise((r) => setImmediate(r));
    const sent = p.seen.asked.filter((a) => a.command === 'runpod.chat.say');
    check(on('listen: what was heard goes to the named command, in the named argument, once'), sent.length === 1 && JSON.stringify(sent[0].args) === JSON.stringify({ words: 'a pod for video' }) && rec.stopped === 1, p.seen.asked);
    rec.onresult({ results: [Object.assign([{ transcript: 'again' }], { isFinal: true })] });
    rec.onend();
    await new Promise((r) => setImmediate(r));
    check(on('listen: it is sent once however often the browser repeats it, and the end after it says nothing'), p.seen.asked.filter((a) => a.command === 'runpod.chat.say').length === 1 && p.said().length === 1, p.said());
  }
  {
    // another app's answer, with its own argument and arguments kept
    const p = makePage({ ...how, answers: { 'notes.dictate': { ok: true, listen: { command: 'notes.add', arg: 'text', args: { book: 'b1' } } } } });
    await p.run('notes.dictate', {});
    p.seen.recs[0].onresult({ results: [Object.assign([{ transcript: 'buy milk' }], { isFinal: true })] });
    await new Promise((r) => setImmediate(r));
    check(on('listen: works for any app, with the arguments the answer gave'), JSON.stringify(p.seen.asked.at(-1)) === JSON.stringify({ command: 'notes.add', args: { book: 'b1', text: 'buy milk' } }), p.seen.asked);
  }
  {
    const p = makePage({ ...how, answers: { 'runpod.chat.talk': () => ({ ok: true, listen: { command: 'runpod.chat.say' } }) } });
    await p.run('runpod.chat.talk', {});
    p.seen.recs[0].onend();
    check(on('listen: nothing heard is said in plain words and nothing is run'), p.said().at(-1) === 'Nothing was heard. Press it again to talk.' && p.seen.asked.length === 1, p.said());
    await p.run('runpod.chat.talk', {});
    p.seen.recs[1].onerror({ error: 'not-allowed' });
    p.seen.recs[1].onend();
    check(on('listen: a microphone the browser does not give is said, once'), p.said().filter((s) => /^The microphone is not allowed for this page\./.test(s)).length === 1 && p.said().filter((s) => /^Nothing was heard/.test(s)).length === 1, p.said());
    await p.run('runpod.chat.talk', {});
    await p.run('runpod.chat.talk', {});
    check(on('listen: asking again starts over, one listening at a time'), p.seen.recs.length === 4 && p.seen.recs[2].aborted === 1 && p.seen.recs[3].started === 1 && p.seen.recs[3].aborted === 0);
    const stop = p.seen.toasts.at(-1).kids.find((k) => k.tag === 'button');
    stop.on.click({ stopPropagation() {} });
    p.seen.recs[3].onerror({ error: 'aborted' });
    check(on('listen: Stop stops it and nothing more is said or run'), p.seen.recs[3].aborted === 1 && p.answerStopListening() === false && !/heard|did not work/.test(p.said().at(-1)) && p.seen.asked.every((a) => a.command === 'runpod.chat.talk'), p.said());
  }
  {
    const p = makePage({ ...how, hears: false, answers: { 'runpod.chat.talk': () => ({ ok: true, listen: { command: 'runpod.chat.say', arg: 'words' } }) } });
    await p.run('runpod.chat.talk', {});
    await p.run('runpod.chat.talk', {});
    check(on('listen: a browser that cannot listen is told so once, and nothing is run'), p.said().length === 1 && p.said()[0] === 'This browser cannot listen. Type it instead.' && p.seen.asked.length === 2, p.said());
  }

  /* ---- speak ---- */
  {
    const p = makePage({ ...how, answers: { 'runpod.chat.say': { ok: true, said: 'A pod with one A40 is 40 cents an hour.', speak: 'A pod with one A40 is 40 cents an hour.' } } });
    await p.run('runpod.chat.say', { words: 'how much' });
    check(on('speak: the text is read aloud once, after what was being read stops'), p.seen.spoken.length === 1 && p.seen.spoken[0].text === 'A pod with one A40 is 40 cents an hour.' && p.seen.spoken[0].lang === 'en' && p.seen.cancelled === 1 && p.seen.recs.length === 0 && p.seen.opened.length === 0 && p.seen.toasts.length === 0, p.seen);
    const q = makePage({ ...how, speaks: false, answers: { 'runpod.chat.say': () => ({ ok: true, speak: 'Hello.' }) } });
    await q.run('runpod.chat.say', {});
    await q.run('runpod.chat.say', {});
    check(on('speak: a browser that cannot read aloud is told so once'), q.said().length === 1 && q.said()[0] === 'This browser cannot read aloud. The answer is on the screen.', q.said());
  }

  /* ---- openUrl ---- */
  {
    const p = makePage({ ...how, answers: { 'runpod.website.outside': { ok: true, openUrl: 'https://console.runpod.io/user/billing', said: 'Opening it in the phone\'s own browser.' } } });
    await p.run('runpod.website.outside', {});
    check(on('openUrl: the address opens once, in a new tab that knows nothing of this one (the phone\'s own browser on a phone)'),
      p.seen.opened.length === 1 && p.seen.opened[0].href === 'https://console.runpod.io/user/billing' && p.seen.opened[0].target === '_blank' && /noopener/.test(p.seen.opened[0].how) && p.seen.family.length === 0 && p.seen.toasts.length === 0, p.seen.opened);
    const fam = makePage({ ...how, answers: { 'sandbox.visit': { ok: true, openUrl: 'https://sandbox.amberxai.com' }, 'users.view': { ok: true, openUrl: '/?as=abc' } } });
    await fam.run('sandbox.visit', {});
    await fam.run('users.view', {});
    check(on('openUrl: a site of this console\'s own family and a path of this console open as they always did'), JSON.stringify(fam.seen.family) === JSON.stringify(['https://sandbox.amberxai.com/', 'https://devconsole.amberxai.com/?as=abc']) && fam.seen.opened.length === 0, fam.seen.family);
    const away = makePage({ ...how, answers: { 'runpod.website.open': { ok: false, code: 'not_available', openUrl: 'https://console.runpod.io/', said: 'The website is not connected here.', speak: 'no', listen: { command: 'runpod.chat.say' }, keyboard: true } } });
    await away.run('runpod.website.open', {});
    check(on('openUrl: an answer that could not do it here still hands its address over; the rest of a failed answer is left alone'), away.seen.opened.length === 1 && away.seen.spoken.length === 0 && away.seen.recs.length === 0 && away.seen.frames.length === 0, away.seen);
    const held = makePage({ ...how, blocked: true, answers: { 'runpod.website.outside': { ok: true, openUrl: 'https://console.runpod.io/' } } });
    await held.run('runpod.website.outside', {});
    const openIt = held.seen.toasts[0]?.kids.find((k) => k.tag === 'button');
    openIt?.on.click({ stopPropagation() {} });
    check(on('openUrl: a browser that holds the new tab back says so, with a press that opens it'), held.said()[0] === 'This browser held console.runpod.io back.Open it' && held.seen.opened.length === 2, held.said());
    const inApp = makePage({ ...how, app: true, features: ['leave', 'openUrl'], answers: { 'runpod.website.outside': { ok: true, openUrl: 'https://console.runpod.io/' } } });
    await inApp.run('runpod.website.outside', {});
    check(on('openUrl: inside the AXF Console app that can, the app hands it to the phone\'s own browser, once'), JSON.stringify(inApp.seen.native) === JSON.stringify(['https://console.runpod.io/']) && inApp.seen.opened.length === 0);
    const oldApp = makePage({ ...how, app: true, features: ['leave'], answers: { 'runpod.website.outside': { ok: true, openUrl: 'https://console.runpod.io/' } } });
    await oldApp.run('runpod.website.outside', {});
    check(on('openUrl: an app that does not say it can is not asked: the address opens the ordinary way'), oldApp.seen.native.length === 0 && oldApp.seen.opened.length === 1);
  }

  /* ---- keyboard ---- */
  {
    const p = makePage({ ...how, answers: { 'runpod.website.keyboard': { ok: true, keyboard: true, said: 'The keyboard is open.' }, 'runpod.website.keys-off': { ok: true, keyboard: false } } });
    const plain = field();
    const keys = field({ marked: true });
    const drawn = pageOf('runpod', [plain, keys]);
    const other = pageOf('notes', [field()]);
    p.pages.push(other, drawn);
    await p.run('runpod.website.keyboard', {});
    check(on('keyboard: it waits for the page to be drawn again'), keys.focused === 0 && plain.focused === 0);
    p.answerDrawn(other, 'notes');
    p.frames();
    check(on('keyboard: another app\'s page does not get it'), other.fields[0].focused === 0 && keys.focused === 0);
    p.answerDrawn(drawn, 'runpod');
    p.frames();
    check(on('keyboard true: the app\'s place to type gets the keyboard, once, as if it was pressed'), keys.focused === 1 && keys.woken === 1 && plain.focused === 0 && p.seen.shown === 1 && p.kept().focusNext === '' && p.seen.toasts.length === 0, { keys, plain });
    p.answerDrawn(drawn, 'runpod');
    p.frames();
    for (const t of p.seen.timers.filter((x) => x.ms === 400)) t.fn();
    check(on('keyboard true: a later draw does not give it again'), keys.focused === 1 && p.answerKeysGive() === false);
    p.document.activeElement = keys;
    await p.run('runpod.website.keys-off', {});
    check(on('keyboard false: the keyboard is closed, once'), keys.blurred === 1 && p.seen.hidden === 1 && p.kept().keysUp === false && keys.focused === 1, keys);

    const first = makePage({ ...how, answers: { 'notes.type': { ok: true, keyboard: true } } });
    const only = field();
    const off = Object.assign(field(), { disabled: true });
    first.pages.push(pageOf('notes', [off, only]));
    await first.run('notes.type', {});
    for (const t of first.seen.timers.filter((x) => x.ms === 400)) t.fn();
    check(on('keyboard true: an app with no marked place gets it in its first field that can be typed in, drawn again or not'), only.focused === 1 && off.focused === 0);

    const own = makePage({ ...how, answers: { 'runpod.website.keyboard': { ok: true, keyboard: true, screen: 'runpod' }, 'runpod.website.keys-off': { ok: true, keyboard: false } } });
    const handle = { opened: 0, closed: 0, open() { this.opened += 1; }, close() { this.closed += 1; } };
    own.answerKeyboardFor('runpod', handle);
    await own.run('runpod.website.keyboard', {});
    own.answerDrawn(pageOf('runpod', []), 'runpod');
    own.frames();
    await own.run('runpod.website.keys-off', {});
    check(on('keyboard: a place to type the app handed over itself is opened once and closed once'), handle.opened === 1 && handle.closed === 1);

    const nowhere = makePage({ ...how, answers: { 'runpod.website.keyboard': { ok: true, keyboard: true } } });
    await nowhere.run('runpod.website.keyboard', {});
    for (const t of nowhere.seen.timers.filter((x) => x.ms === 400)) t.fn();
    check(on('keyboard true: with nowhere to type nothing happens and nothing breaks'), nowhere.seen.toasts.length === 0 && nowhere.seen.shown === 0);
  }

  /* ---- all four in one answer, once each; the same answer twice; housekeeping ---- */
  {
    const all = { ok: true, listen: { command: 'runpod.chat.say', arg: 'words' }, speak: 'Go on.', openUrl: 'https://docs.runpod.io/', keyboard: true };
    const p = makePage({ ...how, answers: { 'runpod.all': all } });
    const f = field();
    const drawn = pageOf('runpod', [f]);
    p.pages.push(drawn);
    const r = await p.run('runpod.all', {});
    p.answerDrawn(drawn, 'runpod');
    p.frames();
    check(on('all four in one answer: each is acted on once'), p.seen.opened.length === 1 && p.seen.spoken.length === 1 && p.seen.recs.length === 1 && p.seen.recs[0].started === 1 && f.focused === 1, p.seen);
    check(on('the same answer is never acted on twice'), p.honourAnswer(r, 'runpod.all').length === 0 && p.seen.opened.length === 1 && p.seen.spoken.length === 1 && p.seen.recs.length === 1);
    const quiet = makePage({ ...how, answers: { 'runpod.all': { ...all } } });
    await quiet.run('runpod.all', {}, true);
    check(on('the page\'s own housekeeping never acts on an answer'), none(quiet) && quiet.seen.asked.length === 1);
  }

  /* ---- a bad value is ignored without an error ---- */
  {
    const bad = [
      ['speak is a number', { ok: true, speak: 5 }], ['speak is empty', { ok: true, speak: '   ' }], ['speak is a list', { ok: true, speak: ['a'] }],
      ['listen is a word', { ok: true, listen: 'runpod.chat.say' }], ['listen has no command', { ok: true, listen: { arg: 'words' } }], ['listen\'s command is a number', { ok: true, listen: { command: 7 } }],
      ['listen names another app\'s command', { ok: true, listen: { command: 'users.remove', arg: 'id' } }], ['listen\'s command is not a command', { ok: true, listen: { command: 'runpod say; rm' } }],
      ['listen\'s argument is not a name', { ok: true, listen: { command: 'runpod.chat.say', arg: '__proto__.x y' } }], ['listen is a list', { ok: true, listen: [{ command: 'runpod.chat.say' }] }], ['listen is true', { ok: true, listen: true }],
      ['openUrl is a script', { ok: true, openUrl: 'javascript:alert(1)' }], ['openUrl is not https', { ok: true, openUrl: 'http://console.runpod.io/' }], ['openUrl is a file', { ok: true, openUrl: 'file:///etc/passwd' }],
      ['openUrl is an object', { ok: true, openUrl: { href: 'https://x.io' } }], ['openUrl is empty', { ok: true, openUrl: '' }], ['openUrl is not an address', { ok: true, openUrl: 'https://' }], ['openUrl is far too long', { ok: true, openUrl: `https://x.io/${'a'.repeat(3000)}` }],
      ['keyboard is a word', { ok: true, keyboard: 'yes' }], ['keyboard is a number', { ok: true, keyboard: 1 }], ['keyboard is nothing', { ok: true, keyboard: null }],
      ['every one of them wrong', { ok: true, listen: 3, speak: {}, openUrl: 9, keyboard: 'open' }],
    ];
    for (const [what, answer] of bad) {
      const p = makePage({ ...how, answers: { 'runpod.bad': answer } });
      const f = field();
      p.pages.push(pageOf('runpod', [f]));
      let threw = '';
      let r = null;
      try { r = await p.run('runpod.bad', {}); p.answerDrawn(p.pages[0], 'runpod'); p.frames(); } catch (e) { threw = String(e); }
      check(on(`a bad value is ignored without an error: ${what}`), !threw && r?.ok === true && none(p) && f.focused === 0 && p.seen.draws === 1 && p.kept().busy === false, threw || p.seen);
    }
    const p = makePage(how);
    let threw = '';
    try { for (const r of [null, undefined, 'words', 7, [], () => {}]) if (p.honourAnswer(r, 'runpod.x').length) threw = 'acted'; p.honourAnswer({ ok: true, speak: 'x' }); p.honourAnswer({ ok: true, keyboard: true }, 5); } catch (e) { threw = String(e); }
    check(on('an answer that is not an answer, or a command that is not one, is ignored without an error'), !threw && p.seen.recs.length === 0 && p.seen.opened.length === 0, threw);
    // a browser that throws as it starts to listen: said in plain words, the rest of the answer is still done, the press ends
    const w = makePage({ ...how, answers: { 'a.b': { ok: true, listen: { command: 'a.c' }, speak: 'Go on.' } } });
    w.seen.recs.push = (rec) => { rec.start = () => { throw new Error('no microphone'); }; return 1; };
    let broke = '';
    let got = null;
    try { got = await w.run('a.b', {}); } catch (e) { broke = String(e); }
    check(on('a browser that throws while one of them is done does not stop the press or the others'), !broke && got?.ok === true && w.kept().busy === false && w.seen.spoken.length === 1 && w.said().at(-1) === 'Listening did not work. Type it instead.' && w.seen.draws === 1, broke || w.said());
  }
}

/* ------------------------------------------------------------------ it is part of the page, and called */
{
  const main = file('main.mjs');
  const parts = partsOf(main);
  const at = parts.indexOf('desk/answer.mjs');
  check('the page\'s script names desk/answer.mjs once, before the part that draws pages', at >= 0 && parts.lastIndexOf('desk/answer.mjs') === at && at < parts.indexOf('desk/page.mjs'), parts);
  const problems = partProblems(main, (p) => file(p), readdirSync(fileURLToPath(new URL('.', import.meta.url))).filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs')).map((n) => `desk/${n}`));
  check('it is a part like the others: no import, no export, every part named', problems.length === 0, problems);
  const whole = joinParts(main, (p) => file(p));
  check('the served script holds it', whole.includes(file('desk/answer.mjs')) && whole.includes("const ANSWER_FRAME = 'amberx-answer@1';"));
  const run = file('desk/commands.mjs');
  check('run hands every answer that is not housekeeping to it, once', (run.match(/honourAnswer\(/g) ?? []).length === 1 && run.includes('if (!quiet) honourAnswer(r, command);') && !/openAnswered\(r\.openUrl\)/.test(run));
  const page = file('desk/page.mjs');
  check('a drawn page gives the keyboard an answer asked for', (page.match(/answerDrawn\(/g) ?? []).length === 1 && /answerDrawn\(page, w\?\.app \?\? screen\.screen\);\n  return page;/.test(page));
  const answer = file('desk/answer.mjs');
  check('it keeps nothing in the browser and sets no look', !/localStorage|sessionStorage|document\.cookie|indexedDB|\.style\b|#[0-9a-f]{3,8}\b|\d(?:px|rem|em)\b/i.test(answer));
  check('it asks the browser no question of its own', !/\b(?:alert|confirm|prompt)\(/.test(answer));
}

if (failed) { console.error(`\namberx-answer@1: ${failed} of ${count} checks failed`); process.exit(1); }
console.log(`amberx-answer@1: ${count} checks passed (listen, speak, openUrl and keyboard, on a phone and wide)`);
