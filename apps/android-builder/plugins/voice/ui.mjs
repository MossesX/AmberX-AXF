// The Voice pane: mic toggle, typed input, live transcript, the pending
// question (answer chips or Yes/No) and the "what can I say" list.
// Framework controls only (fx-toolbar, fx-btn, fx-input, fx-chip, fx-tabgroup,
// fx-note); voice.css lays them out and never restyles them.

import { optionLabel } from './session.mjs';

let cssLinked = false;
function linkCss(doc) {
  if (cssLinked || !doc?.head) return;
  cssLinked = true;
  try {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./voice.css', import.meta.url).href;
    link.dataset.plugin = 'voice';
    doc.head.append(link);
  } catch {
    /* bundled builds inline the stylesheet */
  }
}

function make(doc) {
  return function el(tag, attrs = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
      else if (k === 'text') node.textContent = String(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
  };
}

const timeOf = (t) => {
  try {
    return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
};

/**
 * Fill `root` with the pane. Returns a disposer.
 * deps: { session, handle, toggle, micState, subscribeMic, help, subscribeHelp }
 */
export function renderVoicePane(root, deps) {
  const doc = root.ownerDocument || globalThis.document;
  linkCss(doc);
  const el = make(doc);
  const uid = `vx${Math.random().toString(36).slice(2, 8)}`;
  let tab = 'transcript';
  let filter = '';

  // toolbar: mic, typed command, send
  const micBtn = el('button', { type: 'button', class: 'fx-btn fx-btn--primary ab-voice__mic', 'aria-pressed': 'false', onclick: () => deps.toggle() });
  const input = el('input', { class: 'fx-input ab-voice__input', type: 'text', placeholder: 'Type a command, e.g. add GPS tracker', 'aria-label': 'Type a voice command', autocomplete: 'off', enterkeyhint: 'send' });
  const form = el('form', { class: 'ab-voice__form', onsubmit: (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    deps.handle(text, { typed: true });
  } }, input, el('button', { type: 'submit', class: 'fx-btn', text: 'Send' }));
  const toolbar = el('div', { class: 'fx-toolbar ab-voice__toolbar', role: 'toolbar', 'aria-label': 'Voice' }, micBtn, form);

  // live line and pending question
  const live = el('p', { class: 'ab-voice__live fx-muted', 'aria-live': 'polite' });
  const question = el('div', { class: 'ab-voice__question' });

  // tabs: transcript | what can I say
  const tabBtn = (id, label) => el('button', { type: 'button', class: 'fx-tab', role: 'tab', id: `${uid}-${id}-tab`, 'aria-controls': `${uid}-panel`, 'data-tab': id, onclick: () => { tab = id; draw(); } }, label);
  const tabs = [tabBtn('transcript', 'Transcript'), tabBtn('help', 'What can I say')];
  const clearBtn = el('button', { type: 'button', class: 'fx-btn fx-btn--quiet fx-btn--sm', text: 'Clear', onclick: () => deps.session.clear() });
  const bar = el('div', { class: 'fx-tabgroup__bar', role: 'tablist', 'aria-label': 'Voice views' }, tabs, el('span', { class: 'fx-tabgroup__spacer' }), clearBtn);
  const panel = el('div', { class: 'fx-tabgroup__body ab-voice__panel', role: 'tabpanel', id: `${uid}-panel` });
  const group = el('section', { class: 'fx-tabgroup ab-voice__tabs', 'aria-label': 'Voice' }, bar, panel);

  const pane = el('div', { class: 'ab-voice' }, toolbar, live, question, group);
  root.append(pane);

  // ── drawing ───────────────────────────────────────────────────────────
  function drawMic() {
    const s = deps.micState();
    micBtn.textContent = s.listening ? 'Stop listening' : 'Listen';
    micBtn.setAttribute('aria-pressed', String(s.listening));
    micBtn.classList.toggle('is-on', s.listening);
    micBtn.title = s.available ? (s.listening ? 'Turn the microphone off' : 'Turn the microphone on and speak a command') : 'Speech recognition is not available here; type the command instead';
    micBtn.disabled = !s.available && !s.listening;
    live.textContent = s.listening ? (s.partial ? `“${s.partial}”` : 'Listening… say a command, or “what can I say”.') : s.available ? 'Press Listen and speak, or type a command.' : 'Type a command: speech recognition is not available in this browser.';
  }

  function drawQuestion() {
    question.replaceChildren();
    const p = deps.session.pending();
    if (!p) return;
    const actions = el('div', { class: 'ab-voice__answers', role: 'group', 'aria-label': 'Answers' });
    if (p.kind === 'confirm') {
      actions.append(
        el('button', { type: 'button', class: 'fx-btn fx-btn--danger fx-btn--sm', text: 'Yes, do it', onclick: () => deps.session.confirm(true) }),
        el('button', { type: 'button', class: 'fx-btn fx-btn--sm', text: 'Cancel', onclick: () => deps.session.confirm(false) }),
      );
    } else {
      for (const o of p.options || []) actions.append(el('button', { type: 'button', class: 'fx-chip', text: optionLabel(o), onclick: () => deps.session.answer(o) }));
      actions.append(el('button', { type: 'button', class: 'fx-btn fx-btn--quiet fx-btn--sm', text: 'Cancel', onclick: () => deps.session.cancel() }));
    }
    question.append(el('div', { class: `fx-note${p.kind === 'confirm' ? ' is-warning' : ''}`, role: 'alert' }, el('div', { class: 'fx-note__body' }, el('p', { text: p.prompt }), actions)));
  }

  function drawTranscript() {
    const items = deps.session.transcript();
    if (!items.length) {
      panel.append(el('div', { class: 'fx-empty', text: 'Nothing said yet. Try “make me an Android app”.' }));
      return;
    }
    const log = el('ol', { class: 'ab-voice__log', role: 'log', 'aria-label': 'Transcript', 'aria-live': 'polite' });
    for (const e of items) {
      log.append(el('li', { class: ['ab-voice__entry', `is-${e.who}`, e.kind === 'error' && 'is-error'], 'data-kind': e.kind || '' },
        el('span', { class: 'ab-voice__who fx-muted', text: e.who === 'you' ? (e.typed ? 'You typed' : 'You said') : 'Builder' }),
        el('span', { class: 'ab-voice__text', text: e.text }),
        el('time', { class: 'ab-voice__time fx-muted', text: timeOf(e.time) })));
    }
    panel.append(log);
    log.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
  }

  const search = el('input', { class: 'fx-input ab-voice__filter', type: 'search', placeholder: 'Filter commands', 'aria-label': 'Filter voice commands', oninput: () => { filter = search.value; drawHelpList(); } });
  const helpList = el('div', { class: 'ab-voice__help' });
  // A phrase with every slot fillable runs as its example; a free-text slot
  // goes to the input so the user finishes the sentence.
  function tryPhrase(p) {
    if (!p.example.includes('<')) {
      deps.handle(p.example, { typed: true });
      return;
    }
    input.value = `${p.example.split('<')[0]}`;
    input.focus();
  }
  function drawHelpList() {
    helpList.replaceChildren();
    const groups = deps.help(filter);
    if (!groups.length) {
      helpList.append(el('div', { class: 'fx-empty', text: filter ? `No voice command mentions “${filter}”.` : 'No plugin has registered voice commands yet.' }));
      return;
    }
    for (const g of groups) {
      const list = el('ul', { class: 'ab-voice__cmds' });
      for (const it of g.items) {
        const said = el('div', { class: 'ab-voice__phrases' }, it.phrases.map((p) => el('button', {
          type: 'button', class: 'fx-chip', title: `Run: ${p.example}`, text: p.pattern,
          onclick: () => tryPhrase(p),
        })));
        const opts = it.slots.filter((s) => s.options).map((s) => el('p', { class: 'fx-muted ab-voice__opts', text: `${s.label}: ${s.options.join(', ')}` }));
        list.append(el('li', { class: ['ab-voice__cmd', !it.enabled && 'is-off'], 'aria-disabled': it.enabled ? null : 'true' },
          el('span', { class: 'ab-voice__title', text: it.title }), said, opts));
      }
      helpList.append(el('section', { class: 'ab-voice__group', 'aria-label': g.label }, el('h4', { class: 'ab-voice__group-title fx-muted', text: g.label }), list));
    }
  }

  function draw() {
    for (const t of tabs) {
      const on = t.dataset.tab === tab;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
    }
    panel.setAttribute('aria-labelledby', `${uid}-${tab}-tab`);
    // only the transcript can be cleared; framework buttons ignore [hidden], so detach it
    if (tab === 'transcript') bar.append(clearBtn);
    else clearBtn.remove();
    panel.replaceChildren();
    if (tab === 'transcript') drawTranscript();
    else {
      panel.append(search, helpList);
      drawHelpList();
    }
  }

  drawMic();
  drawQuestion();
  draw();

  const offs = [
    deps.subscribeMic(() => drawMic()),
    deps.session.subscribe(() => {
      drawQuestion();
      if (tab === 'transcript') draw();
    }),
    deps.subscribeHelp((f) => {
      if (f !== null) {
        tab = 'help';
        filter = f;
        search.value = f;
        draw();
      } else if (tab === 'help') drawHelpList();
    }),
  ];
  return () => {
    for (const off of offs) off?.();
    pane.remove();
  };
}
