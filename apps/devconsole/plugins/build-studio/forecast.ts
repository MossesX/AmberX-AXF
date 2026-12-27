/**
 * What steps changed beyond their forecast, kept so the next split of a similar step knows better.
 *
 * The splitter's file list for a step is a forecast: the files it expects the step to change. A step will sometimes
 * change a file it did not name. The pipeline reports those files with the step when it is done (`beyond` on a step of
 * `pipeline.report`, PIPELINE.md §8), and they are kept here: the step's name, its app, what was forecast and what it
 * changed beyond it. Before a build is split the pipeline asks `pipeline.forecasts` `{ id }`: for every step of the
 * build that is like a step seen before (the same words in its name, the same app), the files that step changed
 * beyond its forecast. The splitter adds them to its own forecast, so two steps that would meet in such a file are
 * not put side by side again.
 *
 * Kept as a part of Build Studio's document (`forecasts`, one row of the state table on axHub), like the Fix Library.
 * Nothing here is a file in a checkout. Pure: every function works on the document it is given.
 */
import { appSlug, fold, newId, now, text, type Doc, type Rec } from './model';

export const FORECASTS_PART = 'forecasts';
/** The newest entries are kept; past this the oldest go. */
export const FORECASTS_MAX = 300;
/** Files kept per entry, and handed back per step. */
export const FILES_MAX = 40;
/** How alike two step names must be (shared words over all words) to count as the same kind of step. */
export const LIKE_MIN = 0.5;

export interface Miss { id: string; title: string; app: string; listed: string[]; beyond: string[]; build: string; step: string; at: string }
export interface Learned { files: string[]; like: { title: string; build: string; at: string; files: string[] }[] }

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const paths = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter((f) => typeof f === 'string' && f.trim()).map((f: string) => f.trim().slice(0, 300)))].slice(0, FILES_MAX);
/** Words too common to tell one step from another. */
const COMMON = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'it', 'its', 'is', 'be', 'by', 'at', 'as', 'that', 'this', 'from', 'so', 'if', 'not', 'no', 'all', 'every', 'each', 'step']);
const wordsOf = (title: unknown): Set<string> => new Set(fold(title).split(' ').filter((w) => w.length > 1 && !COMMON.has(w)));

function norm(m: Rec): Miss | null {
  const title = text(m.title, 200).trim();
  const beyond = paths(m.beyond);
  if (!title || !beyond.length || typeof m.id !== 'string' || !m.id) return null;
  return { id: m.id, title, app: appSlug(m.app), listed: paths(m.listed), beyond, build: text(m.build, 80), step: text(m.step, 80), at: text(m.at, 40) || now() };
}

/** Every entry, the newest first. */
export function misses(doc: Doc): Miss[] {
  const out: Miss[] = [];
  for (const raw of Array.isArray(doc[FORECASTS_PART]) ? doc[FORECASTS_PART] : []) {
    const m = isObj(raw) ? norm(raw) : null;
    if (m) out.push(m);
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/**
 * Keep what one step changed beyond its forecast. The same step of the same build told again (a re-run, a report sent
 * twice) replaces its entry; nothing beyond the forecast keeps nothing. → the entry, or null.
 */
export function addMiss(doc: Doc, o: { title?: unknown; app?: unknown; listed?: unknown; beyond?: unknown; build?: unknown; step?: unknown }): Miss | null {
  const m = norm({ id: newId('fc'), title: o.title, app: o.app, listed: o.listed, beyond: o.beyond, build: o.build, step: o.step, at: now() });
  if (!m) return null;
  const rest = misses(doc).filter((x) => !(x.build === m.build && x.step === m.step));
  doc[FORECASTS_PART] = [m, ...rest].slice(0, FORECASTS_MAX);
  return m;
}

/** How alike two step names are: the words they share over all their words (0 to 1). */
export function alike(a: unknown, b: unknown): number {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both / (x.size + y.size - both);
}

/**
 * For the steps of one build: what steps like them changed beyond their forecast before. Only steps whose list is the
 * splitter's to make (no list of the plan's own), never the build's own entries, and never a file the step already
 * lists. → { stepId: { files, like: [{ title, build, at, files }] } }, only the steps something is known for.
 */
export function learned(doc: Doc, it: Rec): Record<string, Learned> {
  const all = misses(doc).filter((m) => m.build !== it.id);
  const out: Record<string, Learned> = {};
  if (!all.length) return out;
  const app = appSlug(it.app);
  for (const st of (Array.isArray(it.steps) ? it.steps : []) as Rec[]) {
    const own: string[] = Array.isArray(st.files) ? st.files : [];
    if (st.filesFrom === 'plan' && own.some((f) => !String(f).endsWith('/'))) continue; // a person named its files: a fence, not a forecast
    const like = all.filter((m) => (!app || !m.app || m.app === app) && alike(st.title, m.title) >= LIKE_MIN);
    const files = [...new Set(like.flatMap((m) => m.beyond))].filter((f) => !own.includes(f)).slice(0, FILES_MAX);
    if (files.length) out[st.id] = { files, like: like.slice(0, 5).map((m) => ({ title: m.title, build: m.build, at: m.at, files: m.beyond })) };
  }
  return out;
}

/** In plain words, for the answer of `pipeline.forecasts`. */
export function learnedSaid(title: string, got: Record<string, Learned>, total: number): string {
  const n = Object.keys(got).length;
  if (!total) return 'No step has changed files beyond its forecast yet.';
  if (!n) return `Nothing is known about steps like those of ${title}.`;
  return `${n} step${n === 1 ? '' : 's'} of ${title} ${n === 1 ? 'is' : 'are'} like steps that changed more files than forecast before; those files are added to the forecast.`;
}
