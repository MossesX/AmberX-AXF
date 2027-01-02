/**
 * The lessons engine (runpod-lessons@1): RunPod from nothing to a running pod, one step at a time.
 *
 *   const lessons = createLessonEngine({ store: createLessonStore(ctx) });
 *   await lessons.here('owner')      // the step he is on: what it is, why, what it costs, where to go
 *   await lessons.next('owner') / back('owner') / repeat('owner') / why('owner') / jump('owner', 4) / restart('owner')
 *   await lessons.edit('api-key', { what: '…' }, 'owner')   // RunPod changed its site: the new words show at once
 *   await lessons.reset('api-key')                          // back to the shipped words
 *
 * The steps are data (`steps.json`, checked against docs.runpod.io when they were written); an edited step is kept
 * in the store and laid over the shipped one at every read, so it shows with no rebuild.
 *
 * What a step says is words to show and to read out, never orders: nothing here runs a command named in a step's
 * text, and a place to go points only at RunPod's own site, the Pods tab or Connect (`goProblems`). Nothing here
 * presses a paid button: a step that costs money only opens the page where Brett pays or says yes himself.
 *
 * Every answer is `{ ok, said, … }` and never throws; `said` is what is read out by voice.
 */
import SHIPPED from './steps.json';
import { EDITABLE_FIELDS, LessonStoreError, passingLessonStore, type EditRecord, type EditableField, type GoEdit, type LessonStore } from './store';

export const LESSONS_SCHEMA = 'runpod-lessons@1';
/** Where the Website may be sent by a lesson: RunPod's own site and docs. */
export const LESSON_SITES = Object.freeze(['runpod.io', '*.runpod.io']);
/** The app's tabs a lesson may send to. */
export const LESSON_TABS = Object.freeze(['pods', 'website']);
/** Said at the end of every step, so he knows what he can say. */
export const LESSON_PROMPT = 'Say next, back, repeat, or why.';

export type GoTarget =
  | { kind: 'website'; label: string; address: string }
  | { kind: 'tab'; label: string; tab: string }
  | { kind: 'connect'; label: string };

export interface LessonStep {
  id: string;
  title: string;
  what: string;
  why: string;
  cost: string;
  /** what only Brett does (he types it, he pays it) */
  yours?: string;
  /** the step is where money is spent: its button only opens the page, he pays or says yes himself */
  paid?: boolean;
  go: GoTarget[];
  doc: string;
  /** set when the step was changed since it shipped */
  edited?: { at: string; by: string };
}

export interface LessonsDoc { $axf: typeof LESSONS_SCHEMA; title: string; checkedAt: string; checkedAgainst: string; steps: LessonStep[] }

export interface LessonView {
  step: LessonStep;
  /** 0-based */
  index: number;
  /** 1-based, as said */
  n: number;
  total: number;
  first: boolean;
  last: boolean;
  /** the place is kept on axHub */
  kept: boolean;
}

export type LessonAnswer =
  | ({ ok: true; said: string } & LessonView)
  | { ok: false; code: 'not_found' | 'invalid' | 'secret' | 'failed'; said: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Is this an address a lesson may open: https, on RunPod's own site. Pure. */
export function lessonAddressOk(addr: string): boolean {
  let u: URL;
  try { u = new URL(addr); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const h = u.hostname.toLowerCase();
  return h === 'runpod.io' || h.endsWith('.runpod.io');
}

/** What is wrong with the places a step sends to (empty = nothing). Pure. */
export function goProblems(go: unknown): string[] {
  if (!Array.isArray(go) || !go.length || go.length > 3) return ['a step has one to three places to go'];
  const out: string[] = [];
  for (const g of go) {
    if (!isObj(g) || !isText(g.label) || String(g.label).length > 80) { out.push('a place to go needs a label of at most 80 characters'); continue; }
    if (g.kind === 'website') { if (typeof g.address !== 'string' || !lessonAddressOk(g.address)) out.push(`"${g.label}" opens only an https page of RunPod's own site`); }
    else if (g.kind === 'tab') { if (!(LESSON_TABS as readonly unknown[]).includes(g.tab)) out.push(`"${g.label}" opens one of the app's tabs: ${LESSON_TABS.join(', ')}`); }
    else if (g.kind !== 'connect') out.push(`"${g.label}" goes to the Website, a tab or Connect`);
  }
  return out;
}

/** What is wrong with a value as the lessons (empty = nothing). Pure. */
export function lessonsProblems(v: unknown): string[] {
  if (!isObj(v)) return ['the lessons are an object'];
  const out: string[] = [];
  if (v.$axf !== LESSONS_SCHEMA) out.push(`the lessons say "$axf": "${LESSONS_SCHEMA}"`);
  if (!Array.isArray(v.steps) || !v.steps.length) return [...out, 'the lessons have steps'];
  const ids = new Set<string>();
  v.steps.forEach((s, i) => {
    const at = `step ${i + 1}`;
    if (!isObj(s)) { out.push(`${at} is not a step`); return; }
    if (typeof s.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(s.id)) out.push(`${at} has no id`);
    else if (ids.has(s.id)) out.push(`${at}: "${s.id}" is there twice`); else ids.add(s.id);
    for (const k of ['title', 'what', 'why', 'cost'] as const) if (!isText(s[k]) || String(s[k]).length > EDITABLE_FIELDS[k]) out.push(`${at} needs its "${k}" (at most ${EDITABLE_FIELDS[k]} characters)`);
    if (s.yours !== undefined && !isText(s.yours)) out.push(`${at}: "yours" is words`);
    if (typeof s.doc !== 'string' || !lessonAddressOk(s.doc)) out.push(`${at} names the RunPod docs page it was checked against`);
    for (const p of goProblems(s.go)) out.push(`${at}: ${p}`);
  });
  return out;
}

/** The shipped lessons (steps.json). */
export const SHIPPED_LESSONS: LessonsDoc = Object.freeze(clone(SHIPPED)) as LessonsDoc;

/** A step with its edit laid over it. Pure. */
export function withEdit(step: LessonStep, e: EditRecord | undefined): LessonStep {
  if (!e) return clone(step);
  const out: LessonStep = { ...clone(step), ...clone(e.fields), edited: { at: e.editedAt, by: e.by } };
  if (e.go && !goProblems(e.go).length) out.go = clone(e.go) as GoTarget[];
  return out;
}

/** What a step says, read out. Pure. */
export function stepSaid(v: Pick<LessonView, 'step' | 'n' | 'total'>): string {
  const s = v.step;
  return `Step ${v.n} of ${v.total}: ${s.title}. ${s.what} Cost: ${s.cost}${s.yours ? ` ${s.yours}` : ''} ${LESSON_PROMPT}`;
}

export interface LessonEngine {
  /** the steps as they are now: shipped, with every edit laid over */
  steps(): Promise<LessonStep[]>;
  here(person: string): Promise<LessonAnswer>;
  next(person: string): Promise<LessonAnswer>;
  back(person: string): Promise<LessonAnswer>;
  repeat(person: string): Promise<LessonAnswer>;
  why(person: string): Promise<LessonAnswer>;
  /** go to step n (1-based) or a step id */
  jump(person: string, to: number | string): Promise<LessonAnswer>;
  restart(person: string): Promise<LessonAnswer>;
  /** change a step's words or where it sends; shows at once */
  edit(step: string, patch: Partial<Record<EditableField, string>> & { go?: GoEdit[] }, by: string): Promise<LessonAnswer & { step?: LessonStep }>;
  /** back to the shipped words */
  reset(step: string): Promise<LessonAnswer>;
  readonly kept: boolean;
  readonly store: LessonStore;
}

export function createLessonEngine(o: { store?: LessonStore | null; lessons?: LessonsDoc } = {}): LessonEngine {
  const store = o.store ?? passingLessonStore();
  const base = o.lessons ?? SHIPPED_LESSONS;
  const bad = lessonsProblems(base);
  if (bad.length) throw new Error(`The lessons are not valid: ${bad.join('; ')}`);

  const steps = async (): Promise<LessonStep[]> => {
    let edits: Record<string, EditRecord> = {};
    try { edits = await store.edits(); } catch { /* the shipped words, when the store cannot be read */ }
    return base.steps.map((s) => withEdit(s, edits[s.id]));
  };
  const view = (list: LessonStep[], index: number): LessonView => ({
    step: list[index]!, index, n: index + 1, total: list.length, first: index === 0, last: index === list.length - 1, kept: store.kept,
  });
  /** where a person is, and whether that place is the one kept */
  const placeOf = async (person: string, list: LessonStep[]): Promise<{ at: number; kept: boolean }> => {
    let id: string | null = null;
    try { id = await store.place(person); } catch { /* start at the beginning */ }
    const i = id ? list.findIndex((s) => s.id === id) : -1;
    return i < 0 ? { at: 0, kept: false } : { at: i, kept: true };
  };
  const move = async (person: string, to: (i: number, list: LessonStep[]) => number, say: (v: LessonView, from: number) => string): Promise<LessonAnswer> => {
    try {
      const list = await steps();
      const { at: from, kept } = await placeOf(person, list);
      const i = Math.max(0, Math.min(list.length - 1, to(from, list)));
      if (i !== from || !kept) await store.setPlace(person, list[i]!.id);
      const v = view(list, i);
      return { ok: true, said: say(v, from), ...v };
    } catch (e) {
      return { ok: false, code: 'failed', said: `Your place could not be kept: ${String((e as Error)?.message ?? e).slice(0, 200)} Try again in a moment.` };
    }
  };

  const eng: LessonEngine = {
    kept: store.kept,
    store,
    steps,
    here: (p) => move(p, (i) => i, (v) => stepSaid(v)),
    repeat: (p) => move(p, (i) => i, (v) => stepSaid(v)),
    next: (p) => move(p, (i) => i + 1, (v, from) => (v.index === from ? `That was the last step: you have a running pod, and axHub has its key. ${v.step.title} is still here if you need it. Say back or repeat.` : stepSaid(v))),
    back: (p) => move(p, (i) => i - 1, (v, from) => (v.index === from ? `This is the first step. ${stepSaid(v)}` : stepSaid(v))),
    why: (p) => move(p, (i) => i, (v) => `Why ${v.step.title.toLowerCase()}: ${v.step.why} ${LESSON_PROMPT}`),
    restart: (p) => move(p, () => 0, (v) => stepSaid(v)),
    async jump(p, to) {
      const list = await steps();
      const i = typeof to === 'number' ? Math.trunc(to) - 1 : list.findIndex((s) => s.id === to || s.title.toLowerCase() === String(to).toLowerCase());
      if (!(i >= 0 && i < list.length)) return { ok: false, code: 'not_found', said: `There is no step ${String(to).slice(0, 40)}. The steps go from 1 to ${list.length}.` };
      return move(p, () => i, (v) => stepSaid(v));
    },
    async edit(id, patch, by) {
      const shipped = base.steps.find((s) => s.id === id);
      if (!shipped) return { ok: false, code: 'not_found', said: `There is no step "${String(id).slice(0, 40)}".` };
      const fields: Partial<Record<EditableField, string>> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'go') continue;
        if (!(k in EDITABLE_FIELDS)) return { ok: false, code: 'invalid', said: `"${k.slice(0, 40)}" is not a part of a step that can be changed. These can: ${Object.keys(EDITABLE_FIELDS).join(', ')}, and where it sends you.` };
        if (typeof v !== 'string' || !v.trim()) continue;
        fields[k as EditableField] = v.replace(/\s+/g, ' ').trim();
      }
      if (patch.go !== undefined) { const p = goProblems(patch.go); if (p.length) return { ok: false, code: 'invalid', said: `That place to go is not taken: ${p.join('; ')}.` }; }
      let before: Record<string, EditRecord> = {};
      try { before = await store.edits(); } catch { /* none */ }
      const had = before[id];
      const rec: EditRecord = {
        $axf: 'runpod-lesson-step@1', step: id, fields: { ...(had?.fields ?? {}), ...fields },
        ...(patch.go ? { go: clone(patch.go) } : had?.go ? { go: had.go } : {}), by: String(by || 'owner').slice(0, 120), editedAt: new Date().toISOString(),
      };
      if (!Object.keys(rec.fields).length && !rec.go) return { ok: false, code: 'invalid', said: 'Say what to change: the title, what it is, why, the cost, or where it sends you.' };
      try { await store.putEdit(rec); } catch (e) {
        const code = e instanceof LessonStoreError ? e.code : 'failed';
        return { ok: false, code, said: (e as Error).message };
      }
      const list = await steps();
      const i = list.findIndex((s) => s.id === id);
      const v = view(list, i);
      return { ok: true, said: `Step ${v.n} is changed: ${v.step.title}. It shows like this from now on.`, ...v };
    },
    async reset(id) {
      if (!base.steps.some((s) => s.id === id)) return { ok: false, code: 'not_found', said: `There is no step "${String(id).slice(0, 40)}".` };
      try { await store.removeEdit(id); } catch (e) { return { ok: false, code: 'failed', said: `It could not be put back: ${String((e as Error)?.message ?? e).slice(0, 200)}` }; }
      const list = await steps();
      const v = view(list, list.findIndex((s) => s.id === id));
      return { ok: true, said: `Step ${v.n} has its shipped words again: ${v.step.title}.`, ...v };
    },
  };
  return eng;
}

let shared: LessonEngine | null = null;
/** The app's lessons engine (set by the commands when they have the plugin's table). */
export const useLessons = (e: LessonEngine | null): void => { shared = e; };
export const currentLessons = (): LessonEngine | null => shared;
