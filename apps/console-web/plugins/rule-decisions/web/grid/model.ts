/**
 * Rule decisions grid: the record shape the grid reads and the pure helpers around it (no React, no fetch).
 *
 * One record per rule from the Tighten Up Watchdog review (GET /api/plugins/rule-decisions/…, the plugin's server):
 * the decision, everything behind it, the rules it conflicted with, the conflict explained, why one was kept, the
 * decision type and who decided. `normalize` accepts the server's list in any of its envelopes ({ decisions }, { items },
 * { rules }, or a bare array) and the field spellings below, so the grid keeps working while the server settles.
 */

export const DECIDERS = ['brett', 'amber'] as const;
export type Decider = (typeof DECIDERS)[number] | 'unknown';

/** Decision types, in the order the grid groups them. Unknown types keep their own label and sort last. */
export const DECISION_TYPES = ['keep', 'rewrite', 'merge', 'new', 'off', 'build', 'open'] as const;
export type DecisionType = (typeof DECISION_TYPES)[number] | string;

export const TYPE_LABEL: Record<string, string> = {
  keep: 'Kept', rewrite: 'Rewritten', merge: 'Merged', new: 'New rule', off: 'Switched off', build: 'Needs a build', open: 'Open',
};
/** Row edge per decision type: DataGrid's tones (status tokens), never a colour here. */
export const TYPE_TONE: Record<string, string> = {
  keep: 'success', rewrite: 'info', merge: 'accent', new: 'warning', off: 'danger', build: 'info', open: 'muted',
};
/** Chip tone per decision type (Chip takes accent / success / warning / danger, or none). */
export const TYPE_CHIP: Record<string, 'accent' | 'success' | 'warning' | 'danger' | undefined> = {
  keep: 'success', rewrite: undefined, merge: 'accent', new: 'warning', off: 'danger', build: undefined, open: undefined,
};
export const DECIDER_LABEL: Record<Decider, string> = { brett: 'Brett', amber: 'Amber', unknown: 'Not recorded' };
export const DECIDER_ICON: Record<Decider, string> = { brett: 'user', amber: 'sparkles', unknown: 'help' };

/** Spellings of decision types the server or the seed may use, folded onto the grid's types. */
const TYPE_ALIAS: Record<string, string> = {
  kept: 'keep', 'keep-as-is': 'keep', unchanged: 'keep', leave: 'keep',
  rewritten: 'rewrite', reword: 'rewrite', 'text-rewrite': 'rewrite', edit: 'rewrite',
  merged: 'merge', 'merge-into': 'merge',
  added: 'new', add: 'new', 'new-rule': 'new', suggestion: 'new',
  'switched-off': 'off', 'switch-off': 'off', drop: 'off', dropped: 'off', removed: 'off', remove: 'off', retire: 'off', retired: 'off',
  'needs-build': 'build', 'support-build': 'build', deferred: 'build', defer: 'build',
  pending: 'open', undecided: 'open', '': 'open',
};

export interface ConflictRef { id: string; title: string; kept: boolean | null }

export interface RuleDecision {
  /** Stable row id (the rule id or slug). */
  id: string;
  /** Rule number in the build rules store (0 when the item is not a numbered rule). */
  number: number;
  slug: string;
  title: string;
  /** The rule's text as decided (or as it stood, when kept). */
  text: string;
  /** True when the rule stays (kept, rewritten, merged into); false when it was switched off or not taken. */
  kept: boolean | null;
  type: DecisionType;
  decision: string;
  /** Everything behind the decision: the reasons, Brett's words, what was checked. */
  background: string[];
  conflicts: ConflictRef[];
  conflictExplained: string;
  whyKept: string;
  decidedBy: Decider;
  decidedAt: string;
  /** Brett's own words, verbatim, when the review has them. */
  quote: string;
  mergedInto: string;
  supportBuild: string;
  source: string;
}

type Raw = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const pick = (r: Raw, ...keys: string[]): unknown => { for (const k of keys) if (r[k] !== undefined && r[k] !== null && r[k] !== '') return r[k]; return undefined; };
const lines = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : str((x as Raw)?.text ?? (x as Raw)?.note ?? ''))).filter(Boolean);
  const s = str(v).trim();
  return s ? s.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean) : [];
};
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : v === 'yes' || v === 'kept' ? true : v === 'no' ? false : null);

export function decisionType(v: unknown): DecisionType {
  const k = str(v).trim().toLowerCase().replace(/[\s_]+/g, '-');
  return TYPE_ALIAS[k] ?? k;
}

export function decider(v: unknown): Decider {
  const k = str(typeof v === 'object' && v ? (v as Raw).name ?? (v as Raw).id : v).trim().toLowerCase();
  if (k.startsWith('brett')) return 'brett';
  if (k.startsWith('amber') || k === 'claude' || k === 'agent' || k === 'session') return 'amber';
  return 'unknown';
}

function conflict(v: unknown): ConflictRef | null {
  if (typeof v === 'number' || typeof v === 'string') return { id: String(v), title: '', kept: null };
  if (!v || typeof v !== 'object') return null;
  const r = v as Raw;
  const id = str(pick(r, 'id', 'rule', 'ruleId', 'number', 'slug'));
  return id ? { id, title: str(pick(r, 'title', 'name')), kept: bool(pick(r, 'kept', 'won')) } : null;
}

export function normalizeOne(raw: unknown, index = 0): RuleDecision {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw;
  const number = Number(pick(r, 'number', 'ruleNumber', 'rule', 'n')) || 0;
  const slug = str(pick(r, 'slug', 'ruleSlug', 'key'));
  const id = str(pick(r, 'id', 'ruleId')) || (number ? String(number) : slug) || `item-${index + 1}`;
  const conflictsRaw = pick(r, 'conflicts', 'conflictsWith', 'conflictingRules', 'conflicting');
  const type = decisionType(pick(r, 'type', 'decisionType', 'kind', 'action'));
  const keptRaw = bool(pick(r, 'kept', 'keep'));
  return {
    id, number, slug,
    title: str(pick(r, 'title', 'name')) || slug || `Rule ${id}`,
    text: str(pick(r, 'text', 'ruleText', 'newText')),
    kept: keptRaw ?? (type === 'off' ? false : type === 'open' ? null : true),
    type,
    decision: str(pick(r, 'decision', 'summary', 'outcome')),
    background: lines(pick(r, 'background', 'behind', 'reasons', 'reasoning', 'context', 'why')),
    conflicts: (Array.isArray(conflictsRaw) ? conflictsRaw : conflictsRaw ? [conflictsRaw] : []).map(conflict).filter((c): c is ConflictRef => !!c),
    conflictExplained: str(pick(r, 'conflictExplained', 'conflictExplanation', 'conflictNote', 'explanation')),
    whyKept: str(pick(r, 'whyKept', 'keptBecause', 'whyThisOne', 'resolution')),
    decidedBy: decider(pick(r, 'decidedBy', 'by', 'who', 'decider')),
    decidedAt: str(pick(r, 'decidedAt', 'at', 'date')),
    quote: str(pick(r, 'quote', 'verbatim', 'said', 'brettSaid')),
    mergedInto: str(pick(r, 'mergedInto', 'into')),
    supportBuild: str(pick(r, 'supportBuild', 'build', 'step')),
    source: str(pick(r, 'source', 'planItem', 'from')),
  };
}

/** The server's list answer → rows, in rule order (numbered rules first, then the review's new items). */
export function normalize(body: unknown): RuleDecision[] {
  const b = body as Raw | unknown[];
  const list = Array.isArray(b) ? b : (b && (pick(b as Raw, 'decisions', 'items', 'rules', 'rows') as unknown[])) || [];
  const rows = (Array.isArray(list) ? list : []).map(normalizeOne);
  return rows.sort((a, z) => (a.number || 1e6) - (z.number || 1e6) || a.title.localeCompare(z.title));
}

export const typeLabel = (t: DecisionType): string => TYPE_LABEL[t] ?? (t ? t.replace(/-/g, ' ') : 'Open');
export const typeRank = (t: DecisionType): number => { const i = (DECISION_TYPES as readonly string[]).indexOf(t); return i < 0 ? DECISION_TYPES.length : i; };
export const ruleLabel = (d: RuleDecision): string => (d.number ? `${d.number} · ${d.title}` : d.title);

/** One search string per row: every word the grid shows or the detail holds. */
export function haystack(d: RuleDecision): string {
  return [d.id, d.number || '', d.slug, d.title, d.text, d.decision, typeLabel(d.type), DECIDER_LABEL[d.decidedBy], d.conflictExplained, d.whyKept, d.quote,
    d.mergedInto, d.supportBuild, ...d.background, ...d.conflicts.map((c) => `${c.id} ${c.title}`)].join(' ').toLowerCase();
}

export function matches(d: RuleDecision, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const h = haystack(d);
  return words.every((w) => h.includes(w.replace(/^#/, '')));
}

export type GroupBy = 'none' | 'type' | 'who';
export interface RowGroup { id: string; title: string; icon: string; rows: RuleDecision[] }

export function groupRows(rows: RuleDecision[], by: GroupBy): RowGroup[] {
  if (by === 'type') {
    const types = [...new Set(rows.map((r) => r.type))].sort((a, z) => typeRank(a) - typeRank(z) || a.localeCompare(z));
    return types.map((t) => { const rs = rows.filter((r) => r.type === t); return { id: `type-${t || 'open'}`, title: `${typeLabel(t)} (${rs.length})`, icon: 'layers', rows: rs }; });
  }
  if (by === 'who') {
    const whos: Decider[] = ['brett', 'amber', 'unknown'];
    return whos.map((w) => { const rs = rows.filter((r) => r.decidedBy === w); return { id: `who-${w}`, title: `Decided by ${DECIDER_LABEL[w]} (${rs.length})`, icon: DECIDER_ICON[w], rows: rs }; })
      .filter((g) => g.rows.length);
  }
  return [{ id: 'all', title: `Rules (${rows.length})`, icon: 'list', rows }];
}
