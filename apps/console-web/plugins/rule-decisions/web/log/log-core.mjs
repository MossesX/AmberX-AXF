/**
 * Rule decision log, pure half (no React, no fetch): turns whatever the server's log route answers into log lines,
 * and filters them. Runs in the browser and under node (log-core.check.mjs).
 *
 * `LogLine` is the shape this plugin guesses the framework's log library will take over later (see the plugin
 * README, "Rule decision log"): one flat line per event with a time, a level, who did it, what it is about and a
 * sentence, plus optional detail rows. `fromRuleDecisionLog` is the only part that knows this plugin's own entries;
 * when the library lands, the panel is swapped for it and this adapter stays.
 */

export const LEVELS = ['info', 'ok', 'warn', 'error'];

/** What a decision-log `action` reads as, and the level it is drawn at. Unknown actions read as their own word. */
export const ACTIONS = {
  decided: { label: 'Decided', level: 'ok' },
  changed: { label: 'Changed', level: 'warn' },
  reopened: { label: 'Reopened', level: 'warn' },
  dropped: { label: 'Dropped', level: 'error' },
  merged: { label: 'Merged', level: 'info' },
  kept: { label: 'Kept', level: 'ok' },
  setting: { label: 'Setting', level: 'info' },
  note: { label: 'Note', level: 'info' },
};

const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

/** A time in ms from an ISO string or a number (s or ms); 0 when there is none. */
export function timeOf(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(str(v));
  return Number.isFinite(t) ? t : 0;
}

/** Who did it, as the log shows it: Brett or Amber by name, anything else as given, `system` when nobody is named. */
export function whoOf(v) {
  const o = obj(v);
  const s = str(o ? o.name ?? o.kind : v);
  if (!s) return 'system';
  if (/^brett\b|^owner$/i.test(s)) return 'Brett';
  if (/^amber\b/i.test(s)) return 'Amber';
  return s;
}

const shown = (v) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));

/** The entries of a log answer: `{ items }`, `{ entries }`, `{ log }` or a bare array. */
export function entriesOf(answer) {
  if (Array.isArray(answer)) return answer;
  const o = obj(answer);
  if (!o) return [];
  for (const k of ['items', 'entries', 'log']) if (Array.isArray(o[k])) return o[k];
  return [];
}

/** One rule-decision log entry → one LogLine (or null when it carries nothing to show). */
export function fromRuleDecisionLog(raw, i = 0) {
  const e = obj(raw);
  if (!e) return null;
  const action = str(e.action ?? e.kind ?? e.type).toLowerCase() || 'note';
  const known = ACTIONS[action];
  const rule = str(e.rule ?? e.ruleId ?? e.subject);
  const text = str(e.summary ?? e.text ?? e.message ?? e.note ?? e.why) || (str(e.decision) ? `Decision: ${str(e.decision)}` : '');
  if (!text && !rule) return null;
  const at = timeOf(e.at ?? e.time ?? e.ts);
  const detail = [];
  if (str(e.decision)) detail.push(['Decision', str(e.decision)]);
  if (e.from !== undefined || e.to !== undefined) detail.push(['Change', `${shown(e.from) || '—'} → ${shown(e.to) || '—'}`]);
  if (str(e.why) && str(e.why) !== text) detail.push(['Why', str(e.why)]);
  if (str(e.said)) detail.push(['Said', str(e.said)]);
  if (str(e.via)) detail.push(['Via', str(e.via)]);
  const level = LEVELS.includes(str(e.level)) ? str(e.level) : known ? known.level : 'info';
  return {
    id: str(e.id) || `${at}-${rule}-${i}`,
    at,
    level,
    tag: known ? known.label : action.charAt(0).toUpperCase() + action.slice(1),
    who: whoOf(e.by ?? e.actor ?? e.who),
    subject: rule,
    text: text || '—',
    detail,
  };
}

/** A whole log answer → LogLines, newest first. */
export function normaliseLog(answer) {
  return entriesOf(answer).map(fromRuleDecisionLog).filter(Boolean).sort((a, b) => b.at - a.at);
}

/** The lines a filter leaves: `q` matches text, subject, tag, who and detail; `who` and `subject` match exactly. */
export function filterLog(lines, { q = '', who = '', subject = '' } = {}) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return lines.filter((l) => {
    if (who && l.who !== who) return false;
    if (subject && l.subject !== subject) return false;
    if (!words.length) return true;
    const hay = [l.text, l.subject, l.tag, l.who, ...l.detail.flat()].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Every distinct `who` in the lines, Brett and Amber first. */
export function whoList(lines) {
  const all = [...new Set(lines.map((l) => l.who))];
  const rank = (w) => (w === 'Brett' ? 0 : w === 'Amber' ? 1 : 2);
  return all.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
