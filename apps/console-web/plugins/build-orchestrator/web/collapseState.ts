/**
 * Collapse state of the Build orchestrator's sections (sections.ts). One setting per section,
 * axf.orchestrator.section.<id>.collapsed (true = folded), read and written through the runtime's SettingsRegistry, so it
 * is saved by the settings store like every other setting (per device; no file of its own), shows in Settings →
 * Plugins → Build orchestrator and is a console-control `setting:` target by itself.
 *
 *   createCollapseState(settings)   the store over a settings registry: get / set / toggle / expand / collapse /
 *                                   expandAll / collapseAll / snapshot / subscribe
 *   bindCollapseState(settings)     the plugin binds the runtime's registry once; collapseState() is that store
 *   findSection(said)               a section by what was said: its id, its title or an alias ("queue", "the steps
 *                                   section", "fix PRs"); ALL_SECTIONS for "all" / "everything"
 *   runSectionAction(action, said)  expand / collapse / toggle / expand-all / collapse-all by name: what the voice
 *                                   actions, the console actions and the control targets all call
 *
 * Pure: no React and no DOM, so the test drives it with a plain object for the registry.
 */
import { SECTIONS, sectionKey, type OrchestratorSection, type SectionScope } from './sections';

/** The part of SettingsRegistry the store needs. */
export interface CollapseSettings {
  get(key: string): unknown;
  set(key: string, value: boolean): void;
  subscribe?: (fn: () => void) => () => void;
}

export interface CollapseState {
  /** Is the section folded? Unknown ids and never-set sections are open. */
  get(id: string): boolean;
  /** Fold (true) or open (false) a section. Returns the new state; an unknown id changes nothing and answers false. */
  set(id: string, collapsed: boolean): boolean;
  toggle(id: string): boolean;
  expand(id: string): boolean;
  collapse(id: string): boolean;
  /** Open every section (of one scope when given). Returns the ids that changed. */
  expandAll(scope?: SectionScope): string[];
  /** Fold every section (of one scope when given). Returns the ids that changed. */
  collapseAll(scope?: SectionScope): string[];
  /** { <id>: collapsed } for every section. */
  snapshot(): Record<string, boolean>;
  /** How many sections are folded. */
  collapsedCount(): number;
  subscribe(fn: () => void): () => void;
}

const known = (id: string) => SECTIONS.some((s) => s.id === id);

export function createCollapseState(settings: CollapseSettings): CollapseState {
  const get = (id: string) => known(id) && settings.get(sectionKey(id)) === true;
  const set = (id: string, collapsed: boolean) => {
    if (!known(id)) return false;
    if (get(id) !== collapsed) settings.set(sectionKey(id), collapsed);
    return collapsed;
  };
  const setAll = (collapsed: boolean, scope?: SectionScope) => {
    const changed: string[] = [];
    for (const s of SECTIONS) {
      if (scope && s.scope !== scope) continue;
      if (get(s.id) !== collapsed) { settings.set(sectionKey(s.id), collapsed); changed.push(s.id); }
    }
    return changed;
  };
  return {
    get, set,
    toggle: (id) => set(id, !get(id)),
    expand: (id) => set(id, false),
    collapse: (id) => set(id, true),
    expandAll: (scope) => setAll(false, scope),
    collapseAll: (scope) => setAll(true, scope),
    snapshot: () => Object.fromEntries(SECTIONS.map((s) => [s.id, get(s.id)])),
    collapsedCount: () => SECTIONS.filter((s) => get(s.id)).length,
    subscribe: (fn) => settings.subscribe?.(fn) ?? (() => undefined),
  };
}

/* ---------------- the plugin's own store ---------------- */

const memory = new Map<string, unknown>();
const memoryListeners = new Set<() => void>();
/** Until the runtime's registry is bound (a test, a host without one) the state lives in memory. */
const memorySettings: CollapseSettings = {
  get: (k) => memory.get(k),
  set: (k, v) => { memory.set(k, v); for (const fn of memoryListeners) fn(); },
  subscribe: (fn) => { memoryListeners.add(fn); return () => { memoryListeners.delete(fn); }; },
};
let bound: CollapseState = createCollapseState(memorySettings);

/** Bind the runtime's settings registry (the plugin's register does it once). */
export function bindCollapseState(settings: CollapseSettings): CollapseState {
  bound = createCollapseState(settings);
  return bound;
}
/** The store the screen, the actions and the control targets share. */
export const collapseState = (): CollapseState => bound;

/* ---------------- names ---------------- */

/** What "all" resolves to. */
export const ALL_SECTIONS = '*';
const ALL_WORDS = ['all', 'everything', 'every', 'all sections', 'every section', 'all of them', 'all containers', 'all panels', 'the lot'];
const NOISE = /\b(the|a|an|my|this|that|please|section|sections|panel|panels|container|containers|card|cards|box|area|part|of the build|on the build)\b/g;

/** Lower case, punctuation to spaces, filler words out: "The Fix-PRs section, please" → "fix prs". */
export function normalizeSectionName(said: string): string {
  let text = said;
  try { text = decodeURIComponent(said); } catch { /* said as is */ }
  const flat = text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/^section:/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return flat.replace(NOISE, ' ').replace(/\s+/g, ' ').trim() || flat;
}

const namesOf = (s: OrchestratorSection) => [s.id, s.id.replace(/-/g, ' '), s.title.toLowerCase(), ...s.aliases].map((n) => normalizeSectionName(n));

/**
 * Every section a name could mean, best first: an exact id / title / alias wins alone; otherwise the sections with a
 * name that starts with it, then those with a name containing it as a whole word.
 */
export function matchSections(said: string): OrchestratorSection[] {
  const want = normalizeSectionName(said);
  if (!want) return [];
  const exact = SECTIONS.filter((s) => namesOf(s).includes(want));
  if (exact.length) return [exact.find((s) => s.id === want || s.id.replace(/-/g, ' ') === want) ?? exact[0]!];
  const starts = SECTIONS.filter((s) => namesOf(s).some((n) => n.startsWith(want)));
  if (starts.length) return starts;
  return SECTIONS.filter((s) => namesOf(s).some((n) => ` ${n} `.includes(` ${want} `) || ` ${want} `.includes(` ${n} `)));
}

/** The one section a name means, ALL_SECTIONS for "all", or null when nothing (or more than one thing) matches. */
export function findSection(said: string): OrchestratorSection | typeof ALL_SECTIONS | null {
  const want = normalizeSectionName(said);
  if (ALL_WORDS.includes(want) || ALL_WORDS.includes(said.trim().toLowerCase())) return ALL_SECTIONS;
  const hits = matchSections(said);
  return hits.length === 1 ? hits[0]! : null;
}

/* ---------------- actions by name ---------------- */

export const SECTION_ACTIONS = ['expand', 'collapse', 'toggle', 'expand-all', 'collapse-all'] as const;
export type SectionAction = (typeof SECTION_ACTIONS)[number];

/** "expandAll", "Expand all", "expand_all" and "open" / "close" / "fold" / "show" / "hide" as the action they mean. */
export function parseSectionAction(said: unknown): SectionAction | null {
  const a = String(said ?? '').trim().replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().replace(/[\s_]+/g, '-');
  if ((SECTION_ACTIONS as readonly string[]).includes(a)) return a as SectionAction;
  const also: Record<string, SectionAction> = { open: 'expand', show: 'expand', unfold: 'expand', close: 'collapse', hide: 'collapse', fold: 'collapse', flip: 'toggle', 'open-all': 'expand-all', 'show-all': 'expand-all', 'close-all': 'collapse-all', 'hide-all': 'collapse-all', 'fold-all': 'collapse-all' };
  return also[a] ?? null;
}

export interface SectionActionResult {
  ok: boolean;
  action: SectionAction;
  /** the sections acted on (one, or every one for the -all actions) */
  sections: string[];
  /** the ids whose state changed */
  changed: string[];
  /** { <id>: collapsed } for the sections acted on, after the action */
  collapsed: Record<string, boolean>;
  /** one plain line: what happened, or why nothing did */
  say: string;
  /** the names that could have been meant, when the name matched more than one section */
  candidates?: string[];
}

/**
 * Run an action on a section named by id, title or alias (or on every section). A name that means "all" turns expand /
 * collapse into expand-all / collapse-all. Nothing is thrown: an unknown or ambiguous name answers ok: false with the
 * line to say.
 */
export function runSectionAction(action: SectionAction, said = '', store: CollapseState = collapseState()): SectionActionResult {
  const titles = (ids: string[]) => ids.map((id) => SECTIONS.find((s) => s.id === id)?.title ?? id);
  const pick = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, store.get(id)]));
  const named = said.trim() ? findSection(said) : null;
  let act = action;
  if (named === ALL_SECTIONS && act === 'expand') act = 'expand-all';
  if (named === ALL_SECTIONS && act === 'collapse') act = 'collapse-all';
  if (act === 'expand-all' || act === 'collapse-all') {
    const all = SECTIONS.map((s) => s.id);
    const changed = act === 'expand-all' ? store.expandAll() : store.collapseAll();
    const word = act === 'expand-all' ? 'expanded' : 'collapsed';
    return { ok: true, action: act, sections: all, changed, collapsed: pick(all), say: changed.length ? `Every section is ${word}.` : `Every section was already ${word}.` };
  }
  if (!said.trim()) return { ok: false, action: act, sections: [], changed: [], collapsed: {}, say: `Name a section: ${SECTIONS.map((s) => s.title).join(', ')}.` };
  if (named === ALL_SECTIONS) return { ok: false, action: act, sections: [], changed: [], collapsed: {}, say: 'Toggle takes one section. Say expand all or collapse all.' };
  if (!named) {
    const hits = matchSections(said).map((s) => s.id);
    return { ok: false, action: act, sections: [], changed: [], collapsed: {}, candidates: hits,
      say: hits.length ? `"${said.trim()}" could be ${titles(hits).join(' or ')}. Say which.` : `No section is called "${said.trim()}". The sections are ${SECTIONS.map((s) => s.title).join(', ')}.` };
  }
  const was = store.get(named.id);
  const now = act === 'toggle' ? store.toggle(named.id) : act === 'expand' ? store.expand(named.id) : store.collapse(named.id);
  return { ok: true, action: act, sections: [named.id], changed: was === now ? [] : [named.id], collapsed: pick([named.id]),
    say: was === now ? `${named.title} was already ${now ? 'collapsed' : 'expanded'}.` : `${named.title} ${now ? 'collapsed' : 'expanded'}.` };
}
