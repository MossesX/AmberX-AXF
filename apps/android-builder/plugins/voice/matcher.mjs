// Phrase matcher for voice driving. Pure, no DOM, no host: it takes the action
// catalogue (`host.actions.describe()`) and a spoken or typed sentence and says
// which action it means, with which params, and which params are still missing.
//
// A phrase is literal words plus `{param}` slots: "add {feature}",
// "roll the {part}", "make me an android app". Matching is word based:
//   - case, punctuation and filler ("please", "can you", "hey builder") are ignored;
//   - articles in a phrase ("the", "a", "an") are optional, so "roll colors"
//     still matches "roll the {part}";
//   - a slot takes one or more words; with every literal word present but a
//     slot empty the match is partial and the session asks for the value
//     (slot filling: "add" -> "Which feature?");
//   - slot values are resolved against the param: enum values match loosely
//     ("GPS tracker" -> "gps-tracker", "colors" -> "colours"), numbers may be
//     words ("five"), booleans may be "on"/"off".
// Ranking: complete before partial, then the most literal words, then fewer
// skipped articles, then catalogue order.

export const ARTICLES = new Set(['the', 'a', 'an', 'my', 'this', 'that', 'some']);

const LEADING_FILLER = [
  'please', 'hey builder', 'ok builder', 'okay builder', 'hey', 'ok', 'okay', 'so', 'now', 'just', 'and',
  'can you', 'could you', 'would you', 'will you', 'i want to', 'i would like to', 'id like to', 'i wanna',
  'lets', 'let us', 'go ahead and', 'i need to',
];
const TRAILING_FILLER = ['please', 'thanks', 'thank you', 'now', 'for me', 'for me please'];

const NUMBER_WORDS = new Map(Object.entries({
  zero: 0, none: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}));
const TRUE_WORDS = new Set(['true', 'yes', 'on', '1', 'enable', 'enabled', 'yeah', 'yep', 'sure']);
const FALSE_WORDS = new Set(['false', 'no', 'off', '0', 'disable', 'disabled', 'nope']);

/** Split text into lower-case word tokens, keeping the original spelling alongside. */
export function tokenize(text) {
  const raw = String(text ?? '')
    .replace(/[‘’']/g, '')
    .replace(/\{[^}]*\}|[_-]+/g, (m) => (m[0] === '{' ? m : ' '))
    .replace(/[^\p{L}\p{N}\s{}_.]/gu, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return { words: raw.map((w) => w.toLowerCase()), orig: raw };
}

export const normalize = (text) => tokenize(text).words.join(' ');

/** Loose key for comparing enum values and spoken words: "Shared Axis" == "shared-axis" == "shared_axis". */
export const looseKey = (s) => normalize(String(s).replace(/[_-]+/g, ' ')).replace(/\s+/g, '');

/** "gps-tracker" -> "gps tracker", "fontColors" -> "font colors". */
export const humanize = (s) =>
  String(s)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .toLowerCase()
    .trim();

const singular = (w) => (w.length > 3 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('es') && /(s|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.length > 2 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
// British and American spellings both arrive from speech engines.
const spelling = (w) => w.replace(/our$/, 'or').replace(/ise$/, 'ize').replace(/yse$/, 'yze');
const canon = (w) => spelling(singular(w));

/** Compile one voice phrase into parts. Throws on a phrase with no literal word. */
export function compilePhrase(phrase, paramNames = null) {
  const { words } = tokenize(String(phrase).replace(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, ' {$1} '));
  const parts = [];
  let literal = 0;
  for (const w of words) {
    const m = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/i.exec(w);
    if (m) {
      // tokenize lower-cases; recover the param's real spelling from the phrase
      const name = (String(phrase).match(new RegExp(`\\{\\s*(${m[1]})\\s*\\}`, 'i')) || [])[1] || m[1];
      if (paramNames && !paramNames.includes(name)) throw new Error(`Voice phrase "${phrase}" uses unknown param "${name}"`);
      parts.push({ slot: name });
    } else {
      if (/[{}]/.test(w)) throw new Error(`Voice phrase "${phrase}" has a malformed slot "${w}"`);
      parts.push({ word: w, optional: ARTICLES.has(w) });
      if (!ARTICLES.has(w)) literal++;
    }
  }
  if (!parts.some((p) => p.word)) throw new Error(`Voice phrase "${phrase}" needs at least one word`);
  // A phrase made only of articles ("that") still needs its words said.
  if (literal === 0) for (const p of parts) if (p.word) p.optional = false;
  return { phrase, parts, literal, slots: parts.filter((p) => p.slot).map((p) => p.slot) };
}

/**
 * Every way `parts` can line up with `words`. A slot takes one or more words
 * (or none, when `allowEmpty`), an optional article may be skipped.
 * Returns [{ slots: { name: [start, end] }, skipped, empty: [names] }].
 */
function align(parts, words, allowEmpty) {
  const out = [];
  const walk = (pi, wi, slots, skipped, empty) => {
    if (out.length > 64) return; // pathological sentences: a handful of alignments is plenty
    if (pi === parts.length) {
      if (wi === words.length) out.push({ slots: { ...slots }, skipped, empty: [...empty] });
      return;
    }
    const p = parts[pi];
    if (p.word) {
      if (wi < words.length && (words[wi] === p.word || canon(words[wi]) === canon(p.word))) walk(pi + 1, wi + 1, slots, skipped, empty);
      if (p.optional) walk(pi + 1, wi, slots, skipped + 1, empty);
      return;
    }
    if (allowEmpty) walk(pi + 1, wi, slots, skipped, [...empty, p.slot]);
    for (let end = wi + 1; end <= words.length; end++) {
      slots[p.slot] = [wi, end];
      walk(pi + 1, end, slots, skipped, empty);
      delete slots[p.slot];
    }
  };
  walk(0, 0, {}, 0, []);
  return out;
}

/** Candidate readings of a sentence: as said, then with filler peeled off either end. */
function readings(text) {
  const base = tokenize(text);
  const seen = new Set();
  const list = [];
  const push = (r, cost) => {
    const key = r.words.join(' ');
    if (!key || seen.has(key)) return;
    seen.add(key);
    list.push({ ...r, cost });
  };
  push(base, 0);
  let cur = base;
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const f of LEADING_FILLER) {
      const fw = f.split(' ');
      if (fw.every((w, i) => cur.words[i] === w) && cur.words.length > fw.length) {
        cur = { words: cur.words.slice(fw.length), orig: cur.orig.slice(fw.length) };
        changed = true;
        break;
      }
    }
    for (const f of TRAILING_FILLER) {
      const fw = f.split(' ');
      const n = cur.words.length - fw.length;
      if (n > 0 && fw.every((w, i) => cur.words[n + i] === w)) {
        cur = { words: cur.words.slice(0, n), orig: cur.orig.slice(0, n) };
        changed = true;
        break;
      }
    }
    if (!changed) break;
    push(cur, round + 1);
  }
  return list;
}

const stripArticles = (words, orig) => {
  let i = 0;
  while (i < words.length - 1 && ARTICLES.has(words[i])) i++;
  return { words: words.slice(i), orig: orig.slice(i) };
};

function parseNumber(words) {
  const text = words.join(' ');
  if (/^-?\d+(\.\d+)?%?$/.test(text)) return Number(text.replace('%', ''));
  let total = 0;
  let seen = false;
  for (const w of words) {
    if (w === 'and' || w === 'percent') continue;
    if (w === 'hundred' && seen) { total *= 100; continue; }
    if (NUMBER_WORDS.has(w)) { total += NUMBER_WORDS.get(w); seen = true; continue; }
    if (/^\d+$/.test(w)) { total += Number(w); seen = true; continue; }
    return undefined;
  }
  return seen ? total : undefined;
}

/**
 * Resolve one spoken slot value against a param spec
 * (`{ name, type, enum, required, default, description }`).
 * Returns `{ ok: true, value }` or `{ ok: false, reason, heard }`.
 */
export function resolveSlot(spec, text) {
  const t = typeof text === 'string' ? tokenize(text) : text;
  const { words, orig } = stripArticles(t.words, t.orig);
  const heard = orig.join(' ');
  if (!words.length) return { ok: false, reason: 'empty', heard };
  if (Array.isArray(spec.enum) && spec.enum.length) {
    const hit = matchEnum(spec.enum, words);
    return hit === undefined ? { ok: false, reason: 'not_an_option', heard } : { ok: true, value: hit };
  }
  switch (spec.type) {
    case 'number':
    case 'integer': {
      const n = parseNumber(words);
      if (n === undefined || (spec.type === 'integer' && !Number.isInteger(n))) return { ok: false, reason: 'not_a_number', heard };
      return { ok: true, value: n };
    }
    case 'boolean': {
      const w = words.join(' ');
      if (TRUE_WORDS.has(w)) return { ok: true, value: true };
      if (FALSE_WORDS.has(w)) return { ok: true, value: false };
      return { ok: false, reason: 'not_yes_no', heard };
    }
    case 'object':
    case 'array':
      try {
        const v = JSON.parse(typeof text === 'string' ? text.trim() : heard);
        if (spec.type === 'array' ? Array.isArray(v) : v && typeof v === 'object' && !Array.isArray(v)) return { ok: true, value: v };
      } catch { /* fall through */ }
      return { ok: false, reason: 'not_structured', heard };
    default:
      return { ok: true, value: heard };
  }
}

/** Best enum option for spoken words, or undefined when none (or several equally) fit. */
export function matchEnum(options, words) {
  const said = words.map(canon);
  const saidKey = said.join('');
  const scored = [];
  for (const o of options) {
    if (typeof o !== 'string' && typeof o !== 'number') continue;
    const ow = tokenize(humanize(o)).words.map(canon);
    const key = ow.join('');
    let score = 0;
    if (looseKey(o) === words.join('') || key === saidKey) score = 100;
    else if (ow.length && said.every((w) => ow.includes(w))) score = 60 + said.length - ow.length; // "gps" -> "gps tracker"
    else if (ow.length && ow.every((w) => said.includes(w))) score = 40 - (said.length - ow.length); // "the gps tracker feature" -> "gps tracker"
    if (score > 0) scored.push({ o, score });
  }
  if (!scored.length) return undefined;
  scored.sort((a, b) => b.score - a.score);
  if (scored.length > 1 && scored[0].score === scored[1].score && scored[0].score < 100) return undefined; // ambiguous
  return scored[0].o;
}

/** Normalise an action's params (array or `{ name: spec }` map) to a list. */
export function paramList(params) {
  if (!params) return [];
  if (Array.isArray(params)) return params.map((p) => ({ type: 'string', ...p }));
  return Object.entries(params).map(([name, spec]) => (typeof spec === 'string' ? { name, type: spec } : { type: 'string', ...spec, name }));
}

/**
 * Build the matcher catalogue from `host.actions.describe()` (or any list of
 * `{ id, title, params, voice }`). Phrases that do not compile are reported in
 * `errors` and skipped, never thrown.
 */
export function compileCatalog(actions) {
  const entries = [];
  const errors = [];
  (actions || []).forEach((a, index) => {
    if (!a || typeof a.id !== 'string') return;
    const params = paramList(a.params);
    const names = params.map((p) => p.name);
    const phrases = [];
    for (const phrase of a.voice || []) {
      try {
        phrases.push(compilePhrase(phrase, names));
      } catch (e) {
        errors.push({ id: a.id, phrase, message: e.message });
      }
    }
    entries.push({ id: a.id, action: a, params, phrases, index });
  });
  return { entries, errors };
}

/**
 * Every reading of `text` against the catalogue, best first.
 * Result entries: `{ id, action, phrase, params, missing, invalid, complete, score }`
 *   params   resolved values (defaults filled in)
 *   missing  [param spec] required, not said, no default -> ask for it
 *   invalid  [{ param, heard, reason }] said but not acceptable -> ask again
 * Options: `isEnabled(id)` filters out unavailable actions; `partial: false`
 * turns slot filling off.
 */
export function matchAll(text, catalog, { isEnabled, partial = true, limit = 5 } = {}) {
  const cat = Array.isArray(catalog) ? compileCatalog(catalog) : catalog;
  const results = [];
  for (const r of readings(text)) {
    for (const entry of cat.entries) {
      if (isEnabled && !safe(() => isEnabled(entry.id), false)) continue;
      for (const c of entry.phrases) {
        for (const a of align(c.parts, r.words, partial)) {
          const params = {};
          const invalid = [];
          for (const [name, [s, e]] of Object.entries(a.slots)) {
            const spec = entry.params.find((p) => p.name === name) || { name, type: 'string' };
            const got = resolveSlot(spec, { words: r.words.slice(s, e), orig: r.orig.slice(s, e) });
            if (got.ok) params[name] = got.value;
            else invalid.push({ param: spec, heard: got.heard, reason: got.reason });
          }
          const missing = [];
          for (const spec of entry.params) {
            if (params[spec.name] !== undefined || invalid.some((i) => i.param.name === spec.name)) continue;
            if (spec.default !== undefined) params[spec.name] = spec.default;
            else if (spec.required || a.empty.includes(spec.name)) missing.push(spec);
          }
          const said = a.empty.length === 0;
          results.push({
            id: entry.id,
            action: entry.action,
            phrase: c.phrase,
            params,
            missing,
            invalid,
            complete: missing.length === 0 && invalid.length === 0,
            exact: said,
            score: c.literal,
            skipped: a.skipped,
            cost: r.cost,
            order: entry.index,
          });
        }
      }
    }
  }
  results.sort(
    (x, y) =>
      Number(y.complete) - Number(x.complete) ||
      Number(y.exact) - Number(x.exact) ||
      y.score - x.score ||
      x.invalid.length - y.invalid.length ||
      x.skipped - y.skipped ||
      x.cost - y.cost ||
      x.order - y.order,
  );
  const seen = new Set();
  const unique = [];
  for (const r of results) {
    const key = `${r.id}:${JSON.stringify(r.params)}:${r.missing.map((m) => m.name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
    if (unique.length >= limit) break;
  }
  return unique;
}

/** The single best reading, or null. */
export function match(text, catalog, options) {
  return matchAll(text, catalog, { ...options, limit: 1 })[0] || null;
}

function safe(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
