/**
 * plans@1 over Build Studio's store: what control@1 `planner.plans` (token-control), MCP `plan_park` ("put it in a plan
 * for later") and the project seed CLI read and write. A plan is a Build Studio item; a new one is always **planned**
 * (Brett, Dec 12 2026), whatever status the caller asks for. Read and written through data-store@1 (data-files.mjs),
 * the same document the server part keeps (plugins/build-studio/store.json); a status move beyond planned goes through
 * the page, REST or MCP (send / recall), never through here.
 */
import { randomBytes } from 'node:crypto';
import { pluginData } from '../../../../framework/core/data-files.mjs';

export const FOLDER = 'build-studio';
const store = () => pluginData(FOLDER);
const now = () => new Date().toISOString();
const newId = (p) => `${p}-${randomBytes(4).toString('hex')}`;
const PRIORITIES = new Set(['', 'P0', 'P1', 'P2', 'P3']);
const TYPES = new Set(['', 'fix', 'feature', 'new-app']);   // contract.json → types
const appSlug = (v) => { const s = String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); return /^[a-z0-9][a-z0-9-]{0,40}$/.test(s) ? s : ''; };

export function storeDir() { return store().dir; }
function load() {
  const d = store().readJsonSync('store.json', null);
  return d && typeof d === 'object' && Array.isArray(d.items) ? d : { $axf: 'build-studio-store@1', rev: 0, undo: [], items: [] };
}
function save(doc) { doc.rev = (doc.rev | 0) + 1; store().writeJsonSync('store.json', doc, 1); return doc; }

function toPlan(it) {
  return {
    id: it.id, title: it.title, status: it.status, type: it.type ?? '', app: it.app ?? '', priority: it.priority ?? '', tags: it.tags ?? [], category: '', project: '', profile: '',
    summary: (it.notes ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 300) ?? '', body: it.notes ?? '',
    steps: (it.steps ?? []).map((s) => ({ id: s.id, text: s.title, done: !!s.done, model: s.model ?? '' })),
    comments: it.comments ?? [], focus: `build-studio.focus:${it.id}`, createdAt: it.createdAt, updatedAt: it.updatedAt, by: it.by ?? '',
  };
}

export function loadPlans() { return load().items.map(toPlan); }
export function getPlan(ref) {
  const items = load().items;
  const it = items.find((x) => x.id === ref) ?? items.find((x) => x.title.toLowerCase() === String(ref ?? '').toLowerCase());
  return it ? toPlan(it) : null;
}

/** Add (no id, or an unknown one) or change a plan: title, summary / body → notes, priority, tags, steps (texts). */
export function savePlan(raw = {}, meta = {}) {
  const doc = load();
  const at = now();
  const str = (x) => (typeof x === 'string' && x.trim() ? x : '');
  // a plan read back (toPlan) carries its notes as `body` and their first line as `summary`: never doubled
  const notes = [str(raw.body).startsWith(str(raw.summary).trim()) ? '' : str(raw.summary), str(raw.body), str(raw.goal), str(raw.why)].filter(Boolean).join('\n\n');
  let it = raw.id ? doc.items.find((x) => x.id === raw.id) : null;
  const created = !it;
  if (!it) {
    if (!String(raw.title ?? '').trim()) throw new Error('a plan needs a title');
    it = { id: newId('p'), kind: 'plan', title: '', notes: '', status: 'planned', priority: '', model: '', tags: [], emergency: false, queueRank: 0,
      createdAt: at, updatedAt: at, statusAt: at, sentAt: '', startedAt: '', finishedAt: '', by: meta.by ?? 'plans@1', steps: [], build: {},
      history: [{ at, by: meta.by ?? 'plans@1', from: '', to: 'planned', why: meta.note ?? 'new plan' }] };
    doc.items.unshift(it);
  } else if (!['planned', 'pending', 'queued', 'failed'].includes(it.status)) {
    throw new Error(`${it.title} is ${it.status}: the pipeline has it, so it can't change now`);
  }
  if (raw.title) it.title = String(raw.title).slice(0, 300);
  if (created || notes) it.notes = notes || it.notes;
  // type / app: set only when the caller says; a plan saved without them gets them worked out by the server part when it loads the store
  if (typeof raw.type === 'string' && TYPES.has(raw.type) && (raw.type || 'type' in it)) it.type = raw.type;
  if (typeof raw.app === 'string' && (appSlug(raw.app) || (!raw.app && 'app' in it))) it.app = appSlug(raw.app);
  if (PRIORITIES.has(raw.priority ?? '')) it.priority = raw.priority ?? it.priority;
  if (Array.isArray(raw.tags)) it.tags = raw.tags.map(String).slice(0, 20);
  if (Array.isArray(raw.comments)) it.comments = raw.comments.slice(-200);
  if (Array.isArray(raw.steps) && (created || raw.steps.length)) {
    it.steps = raw.steps.map((s) => ({ id: s.id && String(s.id).startsWith('s-') ? s.id : newId('s'), title: String(s.text ?? s.title ?? '').slice(0, 300) || 'Untitled step',
      text: '', done: !!s.done, status: s.done ? 'done' : 'todo', model: ['fable', 'opus'].includes(s.model) ? s.model : '', files: [], result: '', createdAt: at, updatedAt: at }));
  }
  it.updatedAt = at;
  save(doc);
  return { ok: true, plan: toPlan(it), created };
}

/** Remove a plan that hasn't started; Build Studio's undo brings it back. */
export function deletePlan(id) {
  const doc = load();
  const i = doc.items.findIndex((x) => x.id === id);
  if (i < 0) throw new Error(`no plan ${id}`);
  const [it] = doc.items.splice(i, 1);
  doc.undo = [...(doc.undo ?? []), { kind: 'plan', at: now(), by: 'plans@1', index: i, item: it }].slice(-30);
  save(doc);
  return { ok: true };
}
export function restoreDeleted() {
  const doc = load();
  const u = (doc.undo ?? []).filter((x) => x.kind === 'plan').pop();
  if (!u) throw new Error('nothing to undo');
  doc.undo = doc.undo.filter((x) => x !== u);
  doc.items.splice(Math.min(u.index ?? 0, doc.items.length), 0, u.item);
  save(doc);
  return { ok: true, plan: toPlan(u.item) };
}
export function restore() { throw new Error('Build Studio keeps no versions of a plan: a removed plan comes back with undo, an archived one with unarchive'); }
export function history() { return null; }
export function exportPlans(ids, format = 'json') {
  const items = load().items.filter((x) => !ids?.length || ids.includes(x.id));
  if (format !== 'md') return JSON.stringify(items.map(toPlan), null, 1);
  return items.map((it) => [`# ${it.title}`, `Status: ${it.status}`, it.notes, ...(it.steps ?? []).map((s, n) => `${n + 1}. [${s.done ? 'x' : ' '}] ${s.title}`)].filter(Boolean).join('\n\n')).join('\n\n---\n\n');
}
