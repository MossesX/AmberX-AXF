// Speech input adapters. The framework has no web voice input to reuse (its
// voice library, framework/android/lib-voice, is Android only), so the browser
// path is the Web Speech API behind this small interface:
//
//   adapter.available            boolean
//   adapter.name                 'web-speech' | a provider's name | 'none'
//   adapter.start(handlers)      handlers: { partial(text), final(text), end(reason), error(message) }
//   adapter.stop()
//   adapter.listening            boolean
//
// Another builder plugin can supply a different engine (a server-side
// recogniser, a native bridge in the Android wrapper) by providing the
// `speech-input` service with the same shape; it wins over the browser's.

/** Wrap the browser's SpeechRecognition (or the webkit-prefixed one). */
export function createWebSpeechAdapter({ scope = globalThis, lang = '', continuous = false } = {}) {
  const Ctor = scope?.SpeechRecognition || scope?.webkitSpeechRecognition;
  let rec = null;
  let handlers = null;
  let stopping = false;

  const adapter = {
    name: Ctor ? 'web-speech' : 'none',
    available: !!Ctor,
    get listening() {
      return rec !== null;
    },
    start(h = {}) {
      if (!Ctor) {
        h.error?.('Speech recognition is not available in this browser. Type the command instead.');
        h.end?.('unavailable');
        return false;
      }
      if (rec) adapter.stop();
      handlers = h;
      stopping = false;
      const r = new Ctor();
      r.lang = lang || scope?.navigator?.language || 'en-US';
      r.interimResults = true;
      r.continuous = !!continuous;
      r.maxAlternatives = 1;
      r.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          const text = String(res[0]?.transcript ?? '').trim();
          if (!text) continue;
          if (res.isFinal) handlers?.final?.(text);
          else interim += `${text} `;
        }
        if (interim) handlers?.partial?.(interim.trim());
      };
      r.onerror = (e) => {
        const code = e?.error || 'error';
        if (code === 'aborted' && stopping) return;
        if (code === 'no-speech') return; // silence: onend follows
        handlers?.error?.(errorText(code));
      };
      r.onend = () => {
        const h2 = handlers;
        rec = null;
        handlers = null;
        h2?.end?.(stopping ? 'stopped' : 'done');
      };
      rec = r;
      try {
        r.start();
      } catch (e) {
        rec = null;
        handlers = null;
        h.error?.(errorText(e?.name === 'NotAllowedError' ? 'not-allowed' : 'error'));
        h.end?.('error');
        return false;
      }
      return true;
    },
    stop() {
      if (!rec) return;
      stopping = true;
      try {
        rec.stop();
      } catch {
        /* already stopped */
      }
    },
  };
  return adapter;
}

/** Wrap a `speech-input` service another plugin provides. */
export function serviceAdapter(service) {
  return {
    name: service.name || 'speech-input',
    get available() {
      return service.available !== false;
    },
    get listening() {
      return !!service.listening;
    },
    start: (h) => service.start(h),
    stop: () => service.stop(),
  };
}

/** Pick the engine: a provided `speech-input` service first, then the browser. */
export function pickAdapter({ services, scope = globalThis, lang, continuous } = {}) {
  const provided = services?.has?.('speech-input') ? services.get('speech-input') : null;
  if (provided && typeof provided.start === 'function' && typeof provided.stop === 'function') return serviceAdapter(provided);
  return createWebSpeechAdapter({ scope, lang, continuous });
}

function errorText(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access is blocked. Allow it in the browser, or type the command.';
    case 'audio-capture':
      return 'No microphone was found.';
    case 'network':
      return 'Speech recognition needs a network connection.';
    case 'language-not-supported':
      return 'This language is not supported for speech recognition.';
    default:
      return 'Speech recognition stopped unexpectedly.';
  }
}
