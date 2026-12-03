// Voice driving for the Android Builder.
//
// Every action in the builder can carry voice phrases (`voice: ['add {feature}']`).
// This plugin listens (or reads typed text), matches the sentence against the
// live action registry, asks for missing params, asks "are you sure?" before
// destructive actions, and runs the action with `source: 'voice'`.
//
// Contributes:
//   actions   voice.listen (mic on/off, on the shared toolbar), voice.stop,
//             voice.help ("what can I say"), voice.say (run a sentence: API, CLI, MCP)
//   menus     app: Voice commands, What can I say
//   pane      voice: mic button, typed input, live transcript, pending question
//             with answer chips or Yes/No, and the "what can I say" list
//   service   voice: { handle, listen, stop, toggle, listening, state, subscribe, help }

import { createSession } from './session.mjs';
import { buildHelp } from './help.mjs';
import { pickAdapter } from './speech.mjs';
import { looksDestructive, dangerActionIds, idList } from './destructive.mjs';
import { renderVoicePane } from './ui.mjs';

export function register(host) {
  const setting = (key, fallback) => {
    try {
      const v = host.settings?.get?.(key);
      return v === undefined ? fallback : v;
    } catch {
      return fallback;
    }
  };

  // Our own actions are left out of matching except the ones meant to be said.
  // The catalogue is rebuilt only when an action is added or removed.
  let described = null;
  host.actions.subscribe(() => {
    described = null;
  });
  const catalog = () => (described ??= host.actions.describe().filter((a) => a.id !== 'voice.say'));
  const isEnabled = (id) => host.actions.isEnabled(id, { source: 'voice' });
  const isDestructive = (action) =>
    looksDestructive(action, {
      dangerIds: dangerActionIds(host.menus),
      always: idList(setting('alwaysConfirm', '')),
      never: idList(setting('neverConfirm', '')),
    });

  const session = createSession({
    catalog,
    isEnabled,
    isDestructive,
    confirmDestructive: () => setting('confirmDestructive', true) !== false,
    run: (id, params, ctx) => host.actions.run(id, params, ctx),
  });

  // ── microphone ──────────────────────────────────────────────────────────
  let adapter = null;
  let listening = false;
  let partial = '';
  const stateSubs = new Set();
  const micState = () => ({ listening, partial, available: engine().available, engine: engine().name });
  const emitState = () => {
    const s = micState();
    for (const fn of [...stateSubs]) {
      try {
        fn(s);
      } catch (e) {
        host.log?.warn?.('voice state listener failed', e);
      }
    }
    host.events?.emit?.('voice:state', s);
    try {
      if (listening) host.shell?.statusItem?.('voice.listening', { text: partial ? `Heard: ${partial}` : 'Listening', title: 'Stop listening', icon: 'mic', order: 5, onClick: () => stop() });
      else host.shell?.statusItem?.('voice.listening', null);
    } catch {
      /* the shell's status bar is optional */
    }
  };
  function engine() {
    if (!adapter) adapter = pickAdapter({ services: host.services, lang: setting('lang', ''), continuous: setting('continuous', false) === true });
    return adapter;
  }
  const say = (text) => {
    if (!text || setting('speakReplies', false) !== true) return;
    const synth = globalThis.speechSynthesis;
    const Utter = globalThis.SpeechSynthesisUtterance;
    if (!synth || !Utter) return;
    try {
      synth.cancel();
      synth.speak(new Utter(text));
    } catch {
      /* speaking is a nicety */
    }
  };
  const status = (text, kind = 'info') => host.events?.emit?.('shell:status', { text, kind, timeout: 4000 });

  async function handle(text, meta = {}) {
    const r = await session.handle(text, meta);
    if (r.say) {
      say(r.say);
      status(r.say, r.kind === 'error' ? 'error' : r.kind === 'ran' ? 'success' : 'info');
    }
    return r;
  }

  function listen() {
    const eng = engine();
    if (listening) return true;
    if (!eng.available) {
      session.note('Speech recognition is not available here. Type the command in the Voice pane instead.', 'error');
      emitState();
      return false;
    }
    listening = true;
    partial = '';
    emitState();
    const ok = eng.start({
      partial: (t) => {
        partial = t;
        emitState();
      },
      final: (t) => {
        partial = '';
        emitState();
        handle(t);
      },
      error: (message) => session.note(message, 'error'),
      end: () => {
        listening = false;
        partial = '';
        emitState();
      },
    });
    if (!ok) {
      listening = false;
      emitState();
    }
    return ok;
  }
  function stop() {
    if (!listening) return false;
    engine().stop();
    return true;
  }
  const toggle = () => (listening ? stop() : listen());
  const help = (filter = '') => buildHelp(catalog(), { isEnabled, filter });

  // ── actions ─────────────────────────────────────────────────────────────
  host.actions.add('voice.listen', {
    title: 'Voice commands',
    description: 'Turn the microphone on or off and drive the builder by voice.',
    category: 'voice',
    icon: 'mic',
    shortcut: 'Mod+Shift+V',
    toolbar: { group: 'voice', order: 900 },
    params: { on: { type: 'boolean', description: 'On or off; leave out to toggle' } },
    voice: ['start listening', 'listen'],
    run: ({ on } = {}, ctx = {}) => {
      // Said aloud, "listen" always means on: the mic is already open to hear it.
      if (on === false) stop();
      else if (on === true || ctx.source === 'voice') listen();
      else toggle();
      return { listening, say: listening ? 'Listening.' : 'Microphone off.' };
    },
  });
  host.actions.add('voice.stop', {
    title: 'Stop listening',
    category: 'voice',
    icon: 'mic-off',
    params: {},
    voice: ['stop listening', 'microphone off', 'mic off'],
    run: () => {
      stop();
      return { listening: false, say: 'Microphone off.' };
    },
  });
  host.actions.add('voice.help', {
    title: 'What can I say',
    description: 'List every voice command the builder understands right now.',
    category: 'voice',
    icon: 'help',
    params: { filter: { type: 'string', description: 'Only commands mentioning this' } },
    voice: ['what can i say', 'what can you do', 'show voice commands', 'voice help'],
    run: ({ filter } = {}, ctx = {}) => {
      host.events?.emit?.('voice:help', { filter: filter || '' });
      const groups = help(filter);
      const count = groups.reduce((n, g) => n + g.items.length, 0);
      // From the UI or voice the pane shows the list; API, CLI and MCP get it as data.
      return { groups, count, say: ctx.source === 'voice' ? `There are ${count} voice commands. They are listed in the Voice pane.` : undefined };
    },
  });
  host.actions.add('voice.say', {
    title: 'Run a voice command',
    description: 'Match a sentence as if it was spoken and run it. Answers to a pending question go here too.',
    category: 'voice',
    params: { text: { type: 'string', required: true, description: 'What to say' } },
    run: async ({ text }) => {
      const r = await handle(text, { typed: true });
      return { kind: r.kind, say: r.say, id: r.id, params: r.params, result: r.result, pending: session.pending() };
    },
  });

  // ── menus and toolbar ───────────────────────────────────────────────────
  host.menus.add('app', { id: 'voice.listen', action: 'voice.listen', group: 'voice', order: 900, checked: () => listening, toolbar: { group: 'voice', order: 900 } });
  host.menus.add('app', { id: 'voice.help', action: 'voice.help', group: 'voice', order: 901 });

  // ── pane ────────────────────────────────────────────────────────────────
  host.panes.add('voice', {
    title: 'Voice',
    icon: 'mic',
    defaultDock: 'bottom',
    category: 'tools',
    description: 'Talk to the builder: transcript, questions and the list of voice commands.',
    order: 900,
    render: (el) =>
      renderVoicePane(el, {
        session,
        handle,
        toggle,
        micState,
        subscribeMic: (fn) => {
          stateSubs.add(fn);
          return () => stateSubs.delete(fn);
        },
        help,
        subscribeHelp: (fn) => {
          const offs = [host.events?.on?.('voice:help', (p) => fn(p?.filter || '')), host.actions.subscribe(() => fn(null))].filter((f) => typeof f === 'function');
          return () => offs.forEach((f) => f());
        },
      }),
  });

  // ── service for other plugins (wizard footer mic, AI box dictation) ──────
  const service = {
    handle: (text) => handle(text, { typed: true }),
    listen,
    stop,
    toggle,
    listening: () => listening,
    state: () => ({ ...micState(), ...session.state() }),
    subscribe: (fn) => {
      stateSubs.add(fn);
      const off = session.subscribe(() => fn(micState()));
      return () => {
        stateSubs.delete(fn);
        off();
      };
    },
    help,
  };
  host.services.provide('voice', service);

  return () => {
    stop();
    stateSubs.clear();
    try {
      host.shell?.statusItem?.('voice.listening', null);
    } catch {
      /* gone already */
    }
  };
}
