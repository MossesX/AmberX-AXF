/**
 * Sub builds: a build or plan made from a step of another build that failed (build-studio-subbuild@1). Pure: no
 * screen code, no I/O. `rows.ts`, the screens, the dialogs and the voice commands read these.
 *
 * One field joins the two: `parentId` on the sub build (the id of the build it came from). Everything here reads that
 * field and nothing else to pair them. The two are separate in everything else (status, steps, PR, CI).
 *
 *   on a sub build     origin      the step that failed, why, its branch and each try so far
 *                      subWaiting  true until Brett gives his word to queue it
 *   on a parent step   movedTo     the sub build's id
 *                      movedWhy    why it failed
 *
 * Folded or open is kept per build in a part of the document of its own (`FOLD_PART`), a row on axHub like every
 * other part, so it lasts over a reload. Nothing kept = open while a sub build waits for Brett, else folded.
 */
import { CONTRACT } from './contract';

/* eslint-disable @typescript-eslint/no-explicit-any */

export const SCHEMA = 'build-studio-subbuild@1';
/** The part of the document that keeps which builds have their sub builds folded or open. */
export const FOLD_PART = 'subFold';
/** The chip a sub build's row carries. */
export const SUB_CHIP = 'Sub build';

export interface SubTry { n: number; did: string; stopped: string; next: string }
export interface SubOrigin { failedStep: string; why: string; branch: string; tries: SubTry[] }
export interface SubStep { id: string; title?: string; status?: string; movedTo?: string; movedWhy?: string; [key: string]: any }
/** A plan or build as this file reads it. */
export interface SubItem {
  id: string;
  title?: string;
  status?: string;
  parentId?: string;
  origin?: SubOrigin;
  subWaiting?: boolean;
  steps?: SubStep[];
  [key: string]: any;
}

const STAGE: Record<string, string> = Object.fromEntries(CONTRACT.statuses.map((s) => [s.id, s.stage]));
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const parentOf = (it: SubItem): string => str(it.parentId);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/* ================================================================== pairs */

/** One row of a list: a build or plan, and whether it is drawn set in as a sub build. */
export interface PairRow { item: SubItem; sub: boolean; parentId: string | null; depth: 0 | 1 }

/** Whether a plan or build came from another one. */
export const isSub = (it: SubItem): boolean => !!parentOf(it);

/** The sub builds of one build in a list, in the list's order. Pure. */
export const subsOf = (items: readonly SubItem[], id: string): SubItem[] => items.filter((it) => parentOf(it) === id && it.id !== id);

/**
 * A list with each build's sub builds right under it, reading only `parentId`. A sub build whose parent is not in the
 * list still shows where it stood, marked as a sub build. A build that is its own parent, or a sub build of a sub
 * build, is kept one level in: under its parent when that is there. Pure.
 */
export function pairRows(items: readonly SubItem[]): PairRow[] {
  const ids = new Set(items.map((it) => it.id));
  const under = new Map<string, SubItem[]>();
  for (const it of items) {
    const p = parentOf(it);
    if (p && p !== it.id && ids.has(p)) under.set(p, [...(under.get(p) ?? []), it]);
  }
  const placed = new Set<string>();
  const out: PairRow[] = [];
  const put = (it: SubItem) => {
    if (placed.has(it.id)) return;
    placed.add(it.id);
    const p = parentOf(it);
    out.push({ item: it, sub: !!p, parentId: p || null, depth: p ? 1 : 0 });
    for (const c of under.get(it.id) ?? []) put(c);
  };
  for (const it of items) {
    const p = parentOf(it);
    if (p && p !== it.id && ids.has(p)) continue; // drawn under its parent
    put(it);
  }
  for (const it of items) put(it); // anything left (a loop of parents): still shown
  return out;
}

/* ================================================================== how a sub build stands */

export type SubState = 'waiting' | 'queued' | 'running' | 'failed' | 'landed';
export const SUB_STATE_WORDS: Record<SubState, string> = { waiting: 'waiting for you', queued: 'queued', running: 'running', failed: 'failed', landed: 'landed' };
const STATE_ORDER: SubState[] = ['waiting', 'failed', 'running', 'queued', 'landed'];

/** How a sub build stands, in one word the fold line uses. Pure. */
export function subState(it: SubItem): SubState {
  const st = str(it.status);
  if (st === 'landed') return 'landed';
  if (st === 'failed') return 'failed';
  if (STAGE[st] === 'pipeline') return 'running';
  if (it.subWaiting || st === 'planned' || st === 'pending' || !st) return 'waiting';
  return 'queued';
}

/**
 * The fold line of a build: how many sub builds it has and how they stand. "1 sub build, waiting for you",
 * "2 sub builds, running", "3 sub builds: 1 waiting for you, 2 landed". Empty when it has none. Pure.
 */
export function foldLine(items: readonly SubItem[], id: string): string {
  const subs = subsOf(items, id);
  if (!subs.length) return '';
  const counts = new Map<SubState, number>();
  for (const s of subs) counts.set(subState(s), (counts.get(subState(s)) ?? 0) + 1);
  const head = plural(subs.length, 'sub build', 'sub builds');
  if (counts.size === 1) return `${head}, ${SUB_STATE_WORDS[[...counts.keys()][0]]}`;
  return `${head}: ${STATE_ORDER.filter((k) => counts.has(k)).map((k) => `${counts.get(k)} ${SUB_STATE_WORDS[k]}`).join(', ')}`;
}

/* ================================================================== the parent's words */

/** The steps of a build that moved to a sub build. Pure. */
export const movedSteps = (it: SubItem): SubStep[] => (Array.isArray(it.steps) ? it.steps : []).filter((st) => !!str(st?.movedTo));

/**
 * The parent's status words: "Landed, 2 steps moved to a sub build", never just Landed when steps moved. `label` is
 * the status word the screen would show alone ("Landed"). Pure.
 */
export function parentStatusWords(it: SubItem, label: string): string {
  const n = movedSteps(it).length;
  if (!n) return label;
  const to = new Set(movedSteps(it).map((st) => str(st.movedTo)));
  return `${label}, ${plural(n, 'step', 'steps')} moved to ${to.size === 1 ? 'a sub build' : `${to.size} sub builds`}`;
}

/** A moved step's words on the build's page, and the id a tap opens; null for a step that did not move. Pure. */
export function movedStepWords(st: SubStep): { label: string; why: string; opens: string } | null {
  const to = str(st?.movedTo);
  if (!to) return null;
  const why = str(st.movedWhy);
  return { label: 'Moved to the sub build', why: why ? `Failed: ${why}` : 'Failed', opens: to };
}

/* ================================================================== the head of a sub build's page */

export interface SubHead {
  parent: { id: string; title: string; found: boolean };
  failedStep: { id: string; title: string };
  why: string;
  branch: string;
  tries: Array<{ n: number; did: string; stopped: string; next: string; line: string }>;
}

/**
 * The head of a sub build's page: the build it came from, the step that failed and each try so far (what it did, why
 * it stopped, what the next one does differently). Null for a build that is not a sub build. Pure.
 */
export function subHead(items: readonly SubItem[], sub: SubItem): SubHead | null {
  const pid = parentOf(sub);
  if (!pid) return null;
  const parent = items.find((it) => it.id === pid);
  const o: Partial<SubOrigin> = sub.origin && typeof sub.origin === 'object' ? sub.origin : {};
  const stepId = str(o.failedStep);
  const step = parent?.steps?.find((st) => st.id === stepId);
  const tries = (Array.isArray(o.tries) ? o.tries : [])
    .filter((t) => t && typeof t === 'object')
    .map((t, i) => {
      const n = Number.isInteger(t.n) && t.n > 0 ? t.n : i + 1;
      const did = str(t.did); const stopped = str(t.stopped); const next = str(t.next);
      const line = [`Try ${n}: ${did || 'no record of what it did'}`, stopped ? `stopped: ${stopped}` : '', next ? `next: ${next}` : ''].filter(Boolean).join('; ');
      return { n, did, stopped, next, line };
    })
    .sort((a, b) => a.n - b.n);
  return {
    parent: { id: pid, title: str(parent?.title) || pid, found: !!parent },
    failedStep: { id: stepId, title: str(step?.title) || stepId },
    why: str(o.why), branch: str(o.branch), tries,
  };
}

/* ================================================================== search, filters and sorting */

/** The partner ids of a build in a list: its parent and its sub builds (and its parent's other sub builds). */
function pairIds(items: readonly SubItem[], it: SubItem): string[] {
  const root = parentOf(it) && items.some((x) => x.id === parentOf(it)) ? parentOf(it) : it.id;
  return [root, ...subsOf(items, root).map((x) => x.id)];
}

export interface KeptRow extends PairRow { hit: boolean; folded: boolean }

/**
 * A list narrowed by a search or filter, the pair kept together: a hit on one shows the other, folded (the one that
 * was not hit is there only because of its partner). `match` says whether one build is a hit on its own. Pure.
 */
export function keepPairs(items: readonly SubItem[], match: (it: SubItem) => boolean): KeptRow[] {
  const hits = new Set(items.filter(match).map((it) => it.id));
  const shown = new Set<string>();
  for (const it of items) if (hits.has(it.id)) for (const id of pairIds(items, it)) shown.add(id);
  return pairRows(items.filter((it) => shown.has(it.id))).map((r) => ({ ...r, hit: hits.has(r.item.id), folded: !hits.has(r.item.id) }));
}

/**
 * A list sorted with each pair moved as one: the builds that are not under a parent in the list are sorted by
 * `compare`, and each one's sub builds follow it in their own sorted order. Pure.
 */
export function sortPairs(items: readonly SubItem[], compare: (a: SubItem, b: SubItem) => number): PairRow[] {
  const ids = new Set(items.map((it) => it.id));
  const top = items.filter((it) => !(parentOf(it) && parentOf(it) !== it.id && ids.has(parentOf(it))));
  const sorted = [...top].sort(compare);
  const out: SubItem[] = [];
  for (const t of sorted) out.push(t, ...subsOf(items, t.id).sort(compare));
  return pairRows(out);
}

/* ================================================================== folded or open, kept */

export interface FoldKept { open: string[]; shut: string[] }
const idList = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && !!x))].slice(-500);

/** What the document keeps about folding (none kept = empty). Pure. */
export function foldKept(doc: Record<string, any>): FoldKept {
  const v = doc && typeof doc[FOLD_PART] === 'object' && doc[FOLD_PART] ? doc[FOLD_PART] : {};
  return { open: idList(v.open), shut: idList(v.shut) };
}

/** Whether a build's sub builds show: as Brett left them, else open while one waits for him, else folded. Pure. */
export function subsOpen(doc: Record<string, any>, items: readonly SubItem[], id: string): boolean {
  const k = foldKept(doc);
  if (k.shut.includes(id)) return false;
  if (k.open.includes(id)) return true;
  return subsOf(items, id).some((s) => subState(s) === 'waiting');
}

/**
 * Folds or opens a build's sub builds (no `on`: the other way round) on the document, in the part kept on axHub.
 * Answers whether they show now. Changes `doc`; for a person's own command only.
 */
export function setSubsOpen(doc: Record<string, any>, items: readonly SubItem[], id: string, on?: boolean): boolean {
  const next = on ?? !subsOpen(doc, items, id);
  const k = foldKept(doc);
  const open = k.open.filter((x) => x !== id);
  const shut = k.shut.filter((x) => x !== id);
  (next ? open : shut).push(id);
  doc[FOLD_PART] = { open, shut };
  return next;
}

/** Drops what is kept about builds that are gone. Changes `doc`. */
export function pruneFold(doc: Record<string, any>, has: (id: string) => boolean): void {
  if (!doc || !doc[FOLD_PART]) return;
  const k = foldKept(doc);
  doc[FOLD_PART] = { open: k.open.filter(has), shut: k.shut.filter(has) };
}

/* ================================================================== voice and axHub, archiving */

/**
 * The sentence in a build's answer (voice, axHub) that names its sub builds; empty when it has none. For a sub build:
 * the build it came from. Pure.
 */
export function subSentence(items: readonly SubItem[], it: SubItem): string {
  const parts: string[] = [];
  const pid = parentOf(it);
  if (pid) {
    const p = items.find((x) => x.id === pid);
    parts.push(`It is a sub build of ${p?.title ? `"${str(p.title)}" (${pid})` : pid}${it.subWaiting ? ', waiting for your word to queue it' : ''}.`);
  }
  const subs = subsOf(items, it.id);
  if (subs.length) {
    const named = subs.map((s) => `"${str(s.title) || s.id}" (${s.id}), ${SUB_STATE_WORDS[subState(s)]}`).join('; ');
    parts.push(`It has ${plural(subs.length, 'sub build', 'sub builds')}: ${named}.`);
  }
  return parts.join(' ');
}

/** The sub build voice means by "the sub build" on a build: the one waiting first, else the first. Null for none. Pure. */
export function theSubBuild(items: readonly SubItem[], id: string): SubItem | null {
  const subs = subsOf(items, id);
  return subs.find((s) => subState(s) === 'waiting') ?? subs.find((s) => subState(s) !== 'landed') ?? subs[0] ?? null;
}

/** For archiving a build: its sub builds that have not landed (archiving asks what to do with each). Pure. */
export const unlandedSubs = (items: readonly SubItem[], id: string): SubItem[] => subsOf(items, id).filter((s) => subState(s) !== 'landed');
