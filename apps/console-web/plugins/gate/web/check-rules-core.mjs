/**
 * CI conventions in the Build rules tab: the pure half of CheckRulesSection.tsx. It turns the check-rules@1 answer of
 * GET /api/plugins/build-orchestrator/check-rules (every check: id, command, applies, rules {text, pattern}) or its
 * path-cut form (?paths=<path>: selectFor's `rules` {text, pattern, check, command, direct} and `generators`) into grid
 * rows, groups them by the path or pattern a rule is about, and searches them. Nothing here decides which checks apply to
 * a path: that is the server's (framework/core/check-rules.mjs selectFor), so the screen can never drift from CI.
 */

const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'x';

/** One row per rule: { id, text, pattern, check, command, file, heavy, direct }. Ids are unique and stable per answer. */
export function ruleRows(doc) {
  const out = [];
  const seen = new Map();
  const push = (r) => {
    const base = `${slug(r.check)}.${slug(r.pattern || 'any')}.${slug(r.text).slice(0, 24)}`;
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    out.push({ ...r, id: n === 1 ? base : `${base}-${n}` });
  };
  if (doc && Array.isArray(doc.paths) && doc.paths.length && Array.isArray(doc.rules)) {
    // the path-cut answer: selectFor's rules, the ones about the path itself first
    for (const r of doc.rules) push({ text: String(r.text ?? ''), pattern: String(r.pattern ?? ''), check: String(r.check ?? ''), command: String(r.command ?? ''), file: '', heavy: false, direct: !!r.direct });
    const byId = new Map((doc.checks ?? []).map((c) => [c.id, c]));
    for (const r of out) { const c = byId.get(r.check); if (c) { r.file = String(c.file ?? ''); r.heavy = !!c.heavy; } }
    return out;
  }
  for (const c of doc?.checks ?? []) {
    for (const r of c.rules ?? []) push({ text: String(r.text ?? ''), pattern: String(r.pattern ?? ''), check: String(c.id ?? ''), command: String(c.command ?? ''), file: String(c.file ?? ''), heavy: !!c.heavy, direct: false });
  }
  return out;
}

/** The command a step runs: heavy checks go through the VPS-wide heavy lock, as the pre-flight runs them. */
export const runCommand = (r) => (r.heavy ? `node framework/cli/agent-slots.mjs heavy -- ${r.command}` : r.command);

/** Search: every word must appear in the rule text, its path, its check id, its command or its script. */
export function searchRows(rows, q) {
  const words = String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => { const hay = `${r.text} ${r.pattern} ${r.check} ${r.command} ${r.file}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}

/** Grouped by path or pattern (sorted; rules with none under "Every change"), rows sorted by check then text. */
export function groupRows(rows) {
  const by = new Map();
  for (const r of rows) { const k = r.pattern || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  return [...by.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([pattern, list]) => ({
      id: `path:${slug(pattern || 'any')}`,
      pattern,
      title: pattern || 'Every change',
      rows: list.slice().sort((a, b) => a.check.localeCompare(b.check) || a.text.localeCompare(b.text)),
    }));
}

/** What a step touching the filtered path must pass: each check once and each generator it must commit. */
export function mustPass(doc) {
  const checks = (doc?.checks ?? []).map((c) => ({ id: String(c.id), command: runCommand({ command: String(c.command ?? ''), heavy: !!c.heavy }) }));
  const generators = (doc?.generators ?? []).map((g) => ({ command: String(g.command ?? ''), outputs: (g.outputs ?? []).map(String) }));
  return { checks, generators };
}

/** A path the filter box may send: repo-relative, forward slashes, no option look-alikes (the server refuses those too). */
export function cleanPath(p) {
  const s = String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  if (!s || s.startsWith('-') || s.includes('..') || !/^[A-Za-z0-9._\-/@+*{},!? ]+$/.test(s) || s.length > 300) return '';
  return s;
}
