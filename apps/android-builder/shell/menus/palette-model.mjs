/**
 * Command palette model (pure, no DOM): every host action becomes a searchable entry, ranked by a fuzzy match on
 * its title, category, id and voice phrases, with recently used actions first when the query is empty.
 */
import { actionIndex } from './build.mjs';

/** Entries for the palette. opts: { shortcutLabel(actionId) → string, includeHidden }. */
export function paletteEntries(actions, opts = {}) {
  const out = [];
  for (const a of actionIndex(actions).values()) {
    if (a.hidden && !opts.includeHidden) continue;
    out.push({
      id: a.id, title: a.title, category: a.category, description: a.description, icon: a.icon, danger: a.danger,
      params: a.params, needsInput: a.params.some((p) => p.required && p.default === undefined),
      shortcutLabel: opts.shortcutLabel ? opts.shortcutLabel(a.id) : '',
      haystack: [a.title, a.category, a.id, ...a.voice].join('\n').toLowerCase(), voice: a.voice,
    });
  }
  return out.sort((x, y) => x.category.localeCompare(y.category) || x.title.localeCompare(y.title));
}

/**
 * Fuzzy score of `query` against `text` (both any case): -1 for no match, higher is better. Every query character
 * must appear in order; runs, word starts and an early first hit score more.
 */
export function fuzzyScore(query, text) {
  const q = String(query ?? '').toLowerCase().replace(/\s+/g, '');
  const t = String(text ?? '').toLowerCase();
  if (!q) return 0;
  let score = 0, ti = 0, run = 0, first = -1;
  for (const ch of q) {
    const at = t.indexOf(ch, ti);
    if (at < 0) return -1;
    if (first < 0) first = at;
    run = at === ti && ti > 0 ? run + 1 : 0;
    const wordStart = at === 0 || /[\s.:/_\-\n]/.test(t[at - 1]);
    score += 1 + run * 2 + (wordStart ? 3 : 0);
    ti = at + 1;
  }
  if (t.includes(q)) score += q.length * 2;
  return score - Math.min(first, 20) * 0.1;
}

/** Entries matching `query`, best first. `recent` (action ids, newest first) leads when the query is empty. */
export function rankPalette(entries, query = '', recent = []) {
  const q = String(query ?? '').trim();
  const recency = new Map((recent ?? []).map((id, i) => [id, i]));
  if (!q) {
    return [...entries].sort((a, b) => {
      const ra = recency.has(a.id) ? recency.get(a.id) : Infinity, rb = recency.has(b.id) ? recency.get(b.id) : Infinity;
      return ra - rb;
    });
  }
  // when the words typed appear as written somewhere, loose letter-by-letter matches are noise: leave them out
  const needle = q.toLowerCase();
  const exact = entries.filter((e) => e.haystack.includes(needle));
  const scored = [];
  for (const e of exact.length ? exact : entries) {
    const title = fuzzyScore(q, e.title);
    const rest = fuzzyScore(q, e.haystack);
    const score = Math.max(title >= 0 ? title + 4 : -1, rest);
    if (score < 0) continue;
    scored.push({ e, score: score + (recency.has(e.id) ? 1 : 0) });
  }
  return scored.sort((a, b) => b.score - a.score || a.e.title.localeCompare(b.e.title)).map((s) => s.e);
}

/** Records a run action at the head of the recent list (no duplicates, capped). */
export function pushRecent(recent, id, cap = 8) {
  return [id, ...(recent ?? []).filter((r) => r !== id)].slice(0, cap);
}

/** Turns palette form text into the params object for an action: numbers, booleans and JSON are parsed by type. */
export function coerceParams(params, values) {
  const out = {};
  const errors = {};
  for (const p of params ?? []) {
    const raw = values?.[p.name];
    const empty = raw === undefined || raw === null || raw === '';
    if (empty) {
      if (p.default !== undefined) out[p.name] = p.default;
      else if (p.required) errors[p.name] = 'Required';
      continue;
    }
    if (p.type === 'number' || p.type === 'integer') {
      const n = Number(raw);
      if (!Number.isFinite(n) || (p.type === 'integer' && !Number.isInteger(n))) errors[p.name] = 'Enter a number';
      else out[p.name] = n;
    } else if (p.type === 'boolean') out[p.name] = raw === true || raw === 'true' || raw === 'on' || raw === 'yes';
    else if (p.type === 'object' || p.type === 'array' || p.type === 'json') {
      try { out[p.name] = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { errors[p.name] = 'Enter valid JSON'; }
    } else if (p.type === 'choice' && p.options) {
      const hit = p.options.find((o) => String(o.value) === String(raw));
      if (hit) out[p.name] = hit.value; else errors[p.name] = 'Pick one of the choices';
    } else out[p.name] = raw;
  }
  return { params: out, errors, ok: Object.keys(errors).length === 0 };
}
