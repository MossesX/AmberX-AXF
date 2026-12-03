// The voice conversation: one sentence in, one reply out. Pure apart from the
// injected `run`, so it is tested without a host, a DOM or a microphone.
//
//   idle     a sentence is matched against the catalogue;
//   slot     a matched action still needs a param: the next sentence is its value;
//   confirm  a destructive action waits for "yes" or "no".
//
// "cancel", "never mind" or "stop" drop whatever is pending. A sentence that
// is clearly a new command (it matches an action completely) while a question
// is pending replaces the question, so nobody gets stuck in a prompt.

import { matchAll, compileCatalog, resolveSlot, humanize, normalize } from './matcher.mjs';

const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'confirm', 'confirmed', 'do it', 'go ahead', 'yes please', 'yes do it', 'please do', 'affirmative', 'correct', 'right']);
const NO = new Set(['no', 'nope', 'nah', 'dont', 'do not', 'no thanks', 'no thank you', 'negative', 'wait']);
const CANCEL = new Set(['cancel', 'never mind', 'nevermind', 'forget it', 'stop', 'abort', 'scratch that', 'cancel that']);
const MAX_OPTIONS_SPOKEN = 6;
const MAX_TRANSCRIPT = 200;

/** Words a param is called in a question: its description, else its name. */
export function paramLabel(spec) {
  const d = typeof spec.description === 'string' ? spec.description.trim() : '';
  if (d && d.length <= 40 && !/[.!?]$/.test(d)) return d.charAt(0).toLowerCase() + d.slice(1);
  return humanize(spec.name);
}

export const optionLabel = (o) => humanize(o);

/** "a, b or c" */
const orList = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`);

/** The question asked for a missing or unclear param. */
export function slotPrompt(spec, { heard } = {}) {
  const label = paramLabel(spec);
  const opts = Array.isArray(spec.enum) ? spec.enum : null;
  const lead = heard ? `I didn't catch "${heard}" as a ${label}.` : '';
  let ask;
  if (opts) {
    const shown = opts.slice(0, MAX_OPTIONS_SPOKEN).map(optionLabel);
    const rest = opts.length - shown.length;
    ask = `Which ${label}? ${rest > 0 ? `${shown.join(', ')}, or one of ${rest} more` : orList(shown)}.`;
  } else if (spec.type === 'boolean') ask = `${cap(label)}: yes or no?`;
  else if (spec.type === 'number' || spec.type === 'integer') ask = `What ${label}? Say a number.`;
  else ask = `What ${label}?`;
  return [lead, ask].filter(Boolean).join(' ');
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Add feature gps tracker" style read-back used in confirmations and replies. */
export function describeCall(action, params) {
  const shown = Object.entries(params || {})
    .filter(([, v]) => v !== undefined && v !== null && typeof v !== 'object')
    .map(([k, v]) => `${humanize(k)} ${typeof v === 'string' ? optionLabel(v) : v}`);
  return shown.length ? `${action.title} (${shown.join(', ')})` : action.title;
}

/**
 * Create a conversation.
 *   catalog()            -> action descriptions (host.actions.describe())
 *   isEnabled(id)        -> whether an action can run now
 *   isDestructive(action, params) -> whether to ask before running
 *   run(id, params, ctx) -> runs the action (host.actions.run)
 *   confirmDestructive() -> setting, default true
 *   now()                -> clock for transcript entries
 */
export function createSession({ catalog, isEnabled = () => true, isDestructive = () => false, run, confirmDestructive = () => true, now = () => Date.now() } = {}) {
  let pending = null; // { kind: 'slot'|'confirm', match, param?, prompt }
  let compiledFrom = null;
  let compiled = null;
  const transcript = [];
  const subs = new Set();
  let seq = 0;

  const getCatalog = () => {
    const list = catalog() || [];
    if (list !== compiledFrom) {
      compiledFrom = list;
      compiled = compileCatalog(list);
    }
    return compiled;
  };

  const notify = () => {
    for (const fn of [...subs]) {
      try {
        fn(api.state());
      } catch { /* a broken listener never breaks the conversation */ }
    }
  };
  const log = (who, text, extra = {}) => {
    transcript.push({ id: ++seq, who, text, time: now(), ...extra });
    if (transcript.length > MAX_TRANSCRIPT) transcript.splice(0, transcript.length - MAX_TRANSCRIPT);
  };
  const reply = (r) => {
    log('builder', r.say, { kind: r.kind, action: r.id });
    notify();
    return r;
  };

  async function proceed(m, utterance) {
    if (m.invalid.length) {
      const bad = m.invalid[0];
      pending = { kind: 'slot', match: m, param: bad.param, prompt: slotPrompt(bad.param, bad) };
      return reply({ kind: 'ask', id: m.id, param: bad.param.name, options: bad.param.enum || null, say: pending.prompt });
    }
    if (m.missing.length) {
      const spec = m.missing[0];
      pending = { kind: 'slot', match: m, param: spec, prompt: slotPrompt(spec) };
      return reply({ kind: 'ask', id: m.id, param: spec.name, options: spec.enum || null, say: pending.prompt });
    }
    if (confirmDestructive() && guard(() => isDestructive(m.action, m.params), false)) {
      const prompt = `${describeCall(m.action, m.params)}: are you sure? Say yes or no.`;
      pending = { kind: 'confirm', match: m, prompt };
      return reply({ kind: 'confirm', id: m.id, params: m.params, say: prompt });
    }
    return execute(m, utterance);
  }

  async function execute(m, utterance) {
    pending = null;
    try {
      const result = await run(m.id, m.params, { source: 'voice', utterance });
      const said = result && typeof result === 'object' && typeof result.say === 'string' ? result.say : `${describeCall(m.action, m.params)}.`;
      return reply({ kind: 'ran', id: m.id, params: m.params, result, say: said });
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      return reply({ kind: 'error', id: m.id, params: m.params, error: message, say: `That didn't work: ${message}` });
    }
  }

  function fillSlot(text) {
    const { match: m, param } = pending;
    const got = resolveSlot(param, text);
    if (!got.ok) return { ok: false, got };
    const params = { ...m.params, [param.name]: got.value };
    const invalid = m.invalid.filter((i) => i.param.name !== param.name);
    const missing = m.missing.filter((p) => p.name !== param.name);
    return { ok: true, match: { ...m, params, invalid, missing, complete: !invalid.length && !missing.length } };
  }

  const api = {
    /** Handle one spoken or typed sentence. Resolves a reply `{ kind, say, ... }`. */
    async handle(utterance, meta = {}) {
      const text = String(utterance ?? '').trim();
      if (!text) return { kind: 'empty', say: '' };
      log('you', text, { typed: meta.typed === true });
      const said = normalize(text).replace(/^(please|ok|okay)\s+/, '').replace(/\s+please$/, '');

      if (pending && CANCEL.has(said)) {
        pending = null;
        return reply({ kind: 'cancelled', say: 'Cancelled.' });
      }

      const cat = getCatalog();
      const opts = { isEnabled: (id) => guard(() => isEnabled(id), false) };

      if (pending?.kind === 'confirm') {
        if (YES.has(said)) return execute(pending.match, text);
        if (NO.has(said)) {
          pending = null;
          return reply({ kind: 'cancelled', say: 'Okay, I left it as it is.' });
        }
        const other = matchAll(text, cat, opts)[0];
        if (other?.complete) {
          pending = null;
          return proceed(other, text);
        }
        return reply({ kind: 'confirm', id: pending.match.id, params: pending.match.params, say: pending.prompt, repeat: true });
      }

      if (pending?.kind === 'slot') {
        const filled = fillSlot(text);
        if (filled.ok) return proceed(filled.match, text);
        // Not a value for the slot: maybe a fresh command instead.
        const other = matchAll(text, cat, opts)[0];
        if (other?.complete && other.score > 0) {
          pending = null;
          return proceed(other, text);
        }
        const prompt = slotPrompt(pending.param, filled.got);
        pending = { ...pending, prompt };
        return reply({ kind: 'ask', id: pending.match.id, param: pending.param.name, options: pending.param.enum || null, say: prompt, repeat: true });
      }

      if (CANCEL.has(said)) return reply({ kind: 'cancelled', say: 'Nothing to cancel.' });
      const best = matchAll(text, cat, opts)[0];
      if (!best) return reply({ kind: 'nomatch', say: `Sorry, I don't know "${text}". Say "what can I say" for the list.` });
      return proceed(best, text);
    },
    /** Answer the pending confirmation from a button: true runs it, false drops it. */
    async confirm(yes) {
      if (pending?.kind !== 'confirm') return { kind: 'empty', say: '' };
      return api.handle(yes ? 'yes' : 'no', { typed: true });
    },
    /** Answer the pending slot question with a value (a chip click). */
    async answer(value) {
      if (pending?.kind !== 'slot') return { kind: 'empty', say: '' };
      return api.handle(humanize(value), { typed: true });
    },
    cancel() {
      if (!pending) return;
      pending = null;
      reply({ kind: 'cancelled', say: 'Cancelled.' });
    },
    /** Record something the builder says that did not come from a sentence (errors, mic state). */
    note(text, kind = 'info') {
      log('builder', text, { kind });
      notify();
    },
    pending: () => (pending ? { kind: pending.kind, id: pending.match.id, param: pending.param ? { ...pending.param } : null, params: { ...pending.match.params }, prompt: pending.prompt, options: pending.param?.enum ? [...pending.param.enum] : null } : null),
    transcript: () => transcript.slice(),
    clear() {
      transcript.length = 0;
      notify();
    },
    state: () => ({ pending: api.pending(), transcript: api.transcript() }),
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
  return api;
}

function guard(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
