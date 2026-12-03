// "What can I say": the list of voice commands, generated from the action
// registry every time it is drawn, so a plugin that adds or removes actions
// changes the list with nothing else to update. Pure.

import { compilePhrase, humanize, paramList } from './matcher.mjs';

/** A phrase with its slots shown as placeholders: "add {feature}" -> "add <feature>". */
export const phrasePattern = (phrase) => String(phrase).replace(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (_, n) => `<${humanize(n)}>`);

/** A phrase with every slot filled by an example value: "add {feature}" -> "add gps tracker". */
export function phraseExample(phrase, params) {
  return String(phrase).replace(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (_, n) => {
    const p = params.find((x) => x.name === n);
    if (p?.enum?.length) return humanize(p.enum[0]);
    if (p?.default !== undefined && typeof p.default !== 'object') return humanize(p.default);
    if (p?.type === 'number' || p?.type === 'integer') return '3';
    if (p?.type === 'boolean') return 'on';
    return `<${humanize(n)}>`;
  });
}

/**
 * Group the voice commands by category.
 * Returns `[{ category, label, items: [{ id, title, description, enabled, phrases: [{ phrase, pattern, example }], slots: [{ name, label, options }] }] }]`.
 * Actions with no voice phrases are left out; phrases that do not compile too.
 */
export function buildHelp(actions, { isEnabled = () => true, filter = '' } = {}) {
  const needle = String(filter || '').toLowerCase().trim();
  const groups = new Map();
  for (const a of actions || []) {
    if (!a || !Array.isArray(a.voice) || !a.voice.length) continue;
    const params = paramList(a.params);
    const phrases = [];
    for (const phrase of a.voice) {
      try {
        compilePhrase(phrase, params.map((p) => p.name));
      } catch {
        continue;
      }
      phrases.push({ phrase, pattern: phrasePattern(phrase), example: phraseExample(phrase, params) });
    }
    if (!phrases.length) continue;
    const slotNames = new Set(phrases.flatMap((p) => [...p.phrase.matchAll(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g)].map((m) => m[1])));
    const slots = params
      .filter((p) => slotNames.has(p.name))
      .map((p) => ({ name: p.name, label: humanize(p.name), options: p.enum ? p.enum.map((o) => humanize(o)) : null, type: p.type }));
    const item = { id: a.id, title: a.title, description: a.description || '', enabled: safe(() => isEnabled(a.id)), phrases, slots };
    if (needle) {
      const hay = [a.title, a.description, a.id, ...phrases.map((p) => p.pattern), ...slots.flatMap((s) => s.options || [])].join(' ').toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    const category = (a.category || a.id.split('.')[0] || 'general').trim();
    if (!groups.has(category)) groups.set(category, { category, label: titleCase(humanize(category)), items: [] });
    groups.get(category).items.push(item);
  }
  return [...groups.values()].sort((x, y) => x.label.localeCompare(y.label));
}

const titleCase = (s) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

function safe(fn) {
  try {
    return fn() !== false;
  } catch {
    return false;
  }
}
