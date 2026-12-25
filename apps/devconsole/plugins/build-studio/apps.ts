/**
 * Build Studio's app list: the apps a plan can be built in, as a managed list (id, name, description). Pure functions
 * over the store document; nothing here reads or writes anything.
 *
 * Brought over from the old console's Build Studio (`server/apps.py`).
 *
 *   apps: [ { id, name, description, source, createdAt, createdBy, updatedAt, updatedBy } ]
 *
 * `id` is the slug a plan's `app` field holds ("Media Drop" → media-drop). `source` says where the row came from:
 * `seed`, `plan:<plan id>` (a 'new app' plan made it) or "" (added by hand).
 *
 * Seed (the contract's `apps.seed`): put in when the store loads, once each. A seeded id is remembered in
 * `appsSeeded`, so an app that was removed stays removed.
 *
 * New apps: a plan whose type is `new-app` adds its app to the list, named from the plan's title ("New app: Media
 * Drop" → Media Drop) with the first line of its notes as the description. Each plan adds its app once.
 *
 * A plan's `app` stays an open field (any slug): the list is what is offered and described, not a lock.
 */
import { CONTRACT } from './contract';
import { APP_RE, Refused, appSlug, fold, now, text, type Doc, type Item, type Rec } from './model';

/* eslint-disable @typescript-eslint/no-explicit-any */
const SEED = CONTRACT.apps.seed;
const SEEDED_AT = '2026-12-25T00:00:00.000Z';
const NAME_MAX = 80;
const DESC_MAX = 600;
const APP_FIELDS = ['name', 'description'];
const NEW_APP_HEAD = /^\s*(?:brand\s+)?new\s+(?:[a-z]+\s+)?app\s*[:\-–—]\s*(.+)$/i;
const squash = (v: unknown, cap: number) => text(v, cap * 2).split(/\s+/).filter(Boolean).join(' ').slice(0, cap);

function nameOfApp(v: unknown): string {
  const n = squash(v, NAME_MAX);
  if (!n) throw new Refused('an app needs a name', 'invalid');
  return n;
}

export function normApp(a: Rec): Rec {
  const at = a.createdAt || now();
  return {
    ...a, id: a.id, name: squash(a.name, NAME_MAX) || a.id, description: text(a.description, DESC_MAX), source: text(a.source, 80),
    createdAt: at, createdBy: text(a.createdBy, 120), updatedAt: a.updatedAt || at, updatedBy: text(a.updatedBy, 120),
  };
}

/** The app list part of a store document, cleaned and brought up to date. */
export function normalizeApps(doc: Doc): Doc {
  const seen = new Set<string>();
  const apps: Rec[] = [];
  for (const a of Array.isArray(doc.apps) ? doc.apps : []) {
    if (a && typeof a === 'object' && typeof a.id === 'string' && APP_RE.test(a.id) && !seen.has(a.id)) { seen.add(a.id); apps.push(normApp(a)); }
  }
  doc.apps = apps;
  doc.appsSeeded = (Array.isArray(doc.appsSeeded) ? doc.appsSeeded : []).filter((x: unknown) => typeof x === 'string');
  return sync(doc);
}

/** The list brought up to date with the store: the seed, then the app of every 'new app' plan not counted yet. */
export function sync(doc: Doc): Doc {
  for (const s of SEED) {
    if (doc.appsSeeded.includes(s.id)) continue;
    if (!doc.apps.some((x: Rec) => x.id === s.id)) {
      doc.apps.push(normApp({ id: s.id, name: s.name, description: s.description, source: 'seed', createdAt: SEEDED_AT, createdBy: 'build-studio seed', updatedAt: SEEDED_AT, updatedBy: 'build-studio seed' }));
    }
    doc.appsSeeded.push(s.id);
  }
  for (const it of doc.items as Item[]) fromPlan(doc, it);
  return doc;
}

export const getApp = (doc: Doc, id: string): Rec | null => doc.apps.find((a: Rec) => a.id === id) ?? null;

/** An app by id, by its name, or by the words of its name. */
export function findApp(doc: Doc, ref: unknown): Rec {
  const r = text(ref, 200).trim();
  if (!r) throw new Refused('say which app', 'invalid');
  const a = getApp(doc, r) ?? getApp(doc, appSlug(r));
  if (a) return a;
  const f = fold(r);
  const exact: Rec[] = doc.apps.filter((x: Rec) => fold(x.name) === f);
  const hits: Rec[] = exact.length ? exact : doc.apps.filter((x: Rec) => !!f && f.split(' ').every((w) => fold(x.name).includes(w)));
  if (hits.length) return [...hits].sort((x, y) => x.name.length - y.name.length)[0]!;
  throw new Refused(`no app '${r}' in the app list`, 'not_found');
}

/** A new app at the end of the list. `id` not given = the name as a slug. */
export function addApp(doc: Doc, name: unknown, o: { description?: unknown; id?: unknown; by?: string; source?: string } = {}): Rec {
  const n = nameOfApp(name);
  const id = appSlug(o.id === null || o.id === undefined || o.id === '' ? n : o.id);
  if (!id) throw new Refused("an app's id is a short name: letters, digits and dashes (media-drop)", 'invalid');
  if (getApp(doc, id)) throw new Refused(`'${id}' is already in the app list`, 'conflict');
  const at = now();
  const a = normApp({ id, name: n, description: text(o.description, DESC_MAX).trim(), source: o.source ?? '', createdAt: at, createdBy: o.by ?? '', updatedAt: at, updatedBy: o.by ?? '' });
  doc.apps.push(a);
  return a;
}

/** Change an app's name or description (its id is what plans hold, so it never changes). */
export function editApp(doc: Doc, ref: unknown, patch: unknown, by = ''): Rec {
  const a = findApp(doc, ref);
  const p: Rec = patch && typeof patch === 'object' ? (patch as Rec) : {};
  if (!Object.keys(p).length) throw new Refused('nothing to change', 'invalid');
  const bad = Object.keys(p).filter((k) => !APP_FIELDS.includes(k));
  if (bad.length) throw new Refused(`an app edit changes ${APP_FIELDS.join(', ')} (not ${bad.join(', ')})`, 'invalid');
  if ('name' in p) a.name = nameOfApp(p.name);
  if ('description' in p) a.description = text(p.description, DESC_MAX).trim();
  a.updatedAt = now();
  a.updatedBy = text(by, 120);
  return a;
}

/** Take an app off the list. Plans keep their `app`; a removed seed app is not seeded again. */
export function removeApp(doc: Doc, ref: unknown): Rec {
  const a = findApp(doc, ref);
  doc.apps = doc.apps.filter((x: Rec) => x.id !== a.id);
  return a;
}

/** The name of the app a 'new app' plan makes: what its title says after "New app:", else its slug in words. */
function nameOf(plan: Item): string {
  const m = String(plan.title ?? '').match(NEW_APP_HEAD);
  const said = m ? squash(m[1], NAME_MAX) : '';
  if (said && appSlug(said) === plan.app) return said;
  return String(plan.app ?? '').split('-').map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : '')).join(' ');
}

/** A plan of type `new-app` with an app named adds that app to the list, once per plan and app. */
export function fromPlan(doc: Doc, plan: Item): Rec | null {
  const id: string = plan.app || '';
  const mark = `plan:${plan.id}:${id}`;
  if (plan.type !== 'new-app' || !id || doc.appsSeeded.includes(mark)) return null;
  doc.appsSeeded.push(mark);
  if (getApp(doc, id)) return null;
  const desc = String(plan.notes ?? '').split('\n').map((ln) => ln.trim()).find(Boolean) ?? '';
  const at = plan.createdAt || now();
  const by = text(plan.by, 120);
  const a = normApp({ id, name: nameOf(plan) || id, description: text(desc, DESC_MAX), source: `plan:${plan.id}`, createdAt: at, createdBy: by, updatedAt: at, updatedBy: by });
  doc.apps.push(a);
  return a;
}

/** An app as it is shown: with how many live plans name it. */
export const appView = (doc: Doc, a: Rec): Rec => ({ ...a, plans: (doc.items as Item[]).filter((it) => it.app === a.id).length });
