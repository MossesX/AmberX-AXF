/**
 * The Fix Library: failures that were seen before, each with what fixes it.
 *
 * It lives in Testing. A fix run of the pipeline reads it first (`pipeline.fixes`, PIPELINE.md §7): a failure that is
 * already here has its fix, and nobody works it out twice. An entry is a name, what fails (the words a log shows) and
 * what fixes it, and the app it belongs to when it is one app's.
 *
 * Kept as a part of Build Studio's document (`fixes`, one row of the state table on axHub), like the app list. It is
 * this Build Studio's own: the old one holds no such list, so it can be changed whoever drives the builds.
 *
 * Pure: every function works on the document it is given.
 */
import { Refused, appSlug, fold, newId, now, text, type Doc, type Rec } from './model';

export const FIXES_PART = 'fixes';
/** The last entry that was removed, so one press brings it back. */
export const FIXES_UNDO_PART = 'fixesUndo';
export const FIXES_MAX = 500;
const TITLE_MAX = 200;
const BODY_MAX = 8000;

export interface Fix { id: string; title: string; fails: string; fix: string; app: string; addedAt: string; addedBy: string; updatedAt: string; updatedBy: string }

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const one = (v: unknown, cap: number): string => text(v, cap).replace(/\s+/g, ' ').trim();
const body = (v: unknown): string => text(v, BODY_MAX).replace(/\r\n?/g, '\n').trim();

function norm(f: Rec): Fix | null {
  const title = one(f.title, TITLE_MAX);
  if (!title || typeof f.id !== 'string' || !f.id) return null;
  const at = text(f.addedAt, 40) || now();
  return { id: f.id, title, fails: body(f.fails), fix: body(f.fix), app: appSlug(f.app), addedAt: at, addedBy: one(f.addedBy, 120), updatedAt: text(f.updatedAt, 40) || at, updatedBy: one(f.updatedBy, 120) };
}

/** Every entry, the newest change first. */
export function fixes(doc: Doc): Fix[] {
  const seen = new Set<string>();
  const out: Fix[] = [];
  for (const raw of Array.isArray(doc[FIXES_PART]) ? doc[FIXES_PART] : []) {
    const f = isObj(raw) ? norm(raw) : null;
    if (!f || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push(f);
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** The entries whose name, failure or fix hold every word asked for (and are of that app, when one is named). */
export function searchFixes(doc: Doc, q: unknown, app: unknown = ''): Fix[] {
  const wanted = fold(q).split(' ').filter(Boolean);
  const of = appSlug(app);
  return fixes(doc).filter((f) => (!of || f.app === of) && wanted.every((w) => fold(`${f.title} ${f.fails} ${f.fix} ${f.app}`).includes(w)));
}

/** An entry by its id, else by the words of its name. */
export function findFix(doc: Doc, ref: unknown): Fix {
  const said = one(ref, TITLE_MAX);
  if (!said) throw new Refused('say which fix', 'invalid');
  const all = fixes(doc);
  const hit = all.find((f) => f.id === said) ?? all.find((f) => fold(f.title) === fold(said)) ?? all.find((f) => fold(f.title).includes(fold(said)));
  if (!hit) throw new Refused(`the Fix Library has no entry named '${said}'`, 'not_found');
  return hit;
}

const put = (doc: Doc, list: Fix[]): void => { if (list.length) doc[FIXES_PART] = list; else delete doc[FIXES_PART]; };

export function addFix(doc: Doc, o: { title?: unknown; fails?: unknown; fix?: unknown; app?: unknown; by?: string }): Fix {
  const title = one(o.title, TITLE_MAX);
  if (!title) throw new Refused('a fix needs a name: what goes wrong, in a few words', 'invalid');
  const all = fixes(doc);
  if (all.length >= FIXES_MAX) throw new Refused(`the Fix Library is full (${FIXES_MAX} entries): remove one that is no longer true first`, 'conflict');
  if (all.some((f) => fold(f.title) === fold(title))) throw new Refused(`the Fix Library already has '${title}': change that entry instead`, 'conflict');
  const at = now();
  const f: Fix = { id: newId('f'), title, fails: body(o.fails), fix: body(o.fix), app: appSlug(o.app), addedAt: at, addedBy: one(o.by, 120) || 'console', updatedAt: at, updatedBy: one(o.by, 120) || 'console' };
  put(doc, [f, ...all]);
  return f;
}

export function editFix(doc: Doc, ref: unknown, patch: Rec, by = ''): Fix {
  const f = findFix(doc, ref);
  const next: Fix = { ...f };
  if ('title' in patch) {
    const title = one(patch.title, TITLE_MAX);
    if (!title) throw new Refused('a fix needs a name', 'invalid');
    if (fixes(doc).some((x) => x.id !== f.id && fold(x.title) === fold(title))) throw new Refused(`the Fix Library already has '${title}'`, 'conflict');
    next.title = title;
  }
  if ('fails' in patch) next.fails = body(patch.fails);
  if ('fix' in patch) next.fix = body(patch.fix);
  if ('app' in patch) next.app = appSlug(patch.app);
  next.updatedAt = now();
  next.updatedBy = one(by, 120) || 'console';
  put(doc, fixes(doc).map((x) => (x.id === f.id ? next : x)));
  return next;
}

export function removeFix(doc: Doc, ref: unknown): Fix {
  const f = findFix(doc, ref);
  put(doc, fixes(doc).filter((x) => x.id !== f.id));
  doc[FIXES_UNDO_PART] = f;
  return f;
}

/** Bring the entry removed last back, as it was. */
export function undoFix(doc: Doc): Fix {
  const f = isObj(doc[FIXES_UNDO_PART]) ? norm(doc[FIXES_UNDO_PART]) : null;
  if (!f) throw new Refused('no fix was removed that could be brought back', 'not_found');
  delete doc[FIXES_UNDO_PART];
  put(doc, [f, ...fixes(doc).filter((x) => x.id !== f.id)]);
  return f;
}

/** The library as a fix run reads it: one block of text per entry, the ones of the build's app first. */
export function fixesBrief(doc: Doc, app: unknown = ''): string {
  const of = appSlug(app);
  const all = fixes(doc).filter((f) => f.fails || f.fix);
  const mine = [...all.filter((f) => of && f.app === of), ...all.filter((f) => !of || f.app !== of)];
  return mine.map((f) => [`## ${f.title}${f.app ? ` (${f.app})` : ''}`, f.fails ? `What fails:\n${f.fails}` : '', f.fix ? `What fixes it:\n${f.fix}` : ''].filter(Boolean).join('\n')).join('\n\n');
}
