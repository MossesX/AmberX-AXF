/**
 * Planner target of control@1 (planner.plans).
 *
 * planner.plans  plans through the plans@1 provider's module (Plan Studio 2.0's plans.mjs: the planning tree's `plan`
 *                items, the same store and rules as its page, its CLI and voice). `add` files a plan as parked unless a status
 *                is given (the "put it in a plan for later" rule).
 */
import { ControlError } from './common.mjs';
import { provider } from './providers.mjs';

const wrap = async (fn) => { try { return await fn(); } catch (e) { if (e instanceof ControlError) throw e; throw new ControlError(/^no (plan|build)\b/i.test(e.message) ? 'not_found' : 'validation', e.message); } };

export function runPlanner(c) {
  if (c.target !== 'planner.plans') throw new ControlError('invalid', `no planner target ${c.target}`);
  return runPlans(c);
}

const planRow = (p) => ({ id: p.id, title: p.title, status: p.status, priority: p.priority, category: p.category, tags: p.tags, project: p.project, profile: p.profile, summary: p.summary, steps: (p.steps ?? []).length, stepsDone: (p.steps ?? []).filter((s) => s.done).length, build: p.build ?? null, updatedAt: p.updatedAt });

async function runPlans(c) {
  const ps = await provider('plans@1');
  const need = () => { const p = ps.getPlan(c.path); if (!p) throw new ControlError('not_found', `no plan ${c.path}`); return p; };
  switch (c.op) {
    case 'list': {
      const f = c.select ?? {};
      const words = String(f.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      let rows = ps.loadPlans();
      if (f.status) rows = rows.filter((p) => p.status === f.status);
      if (f.priority) rows = rows.filter((p) => p.priority === f.priority);
      if (f.category) rows = rows.filter((p) => (p.category ?? '').toLowerCase().startsWith(String(f.category).toLowerCase()));
      if (f.tag) rows = rows.filter((p) => (p.tags ?? []).includes(f.tag));
      if (f.project) rows = rows.filter((p) => p.project === f.project);
      if (words.length) rows = rows.filter((p) => words.every((w) => `${p.title} ${p.summary} ${p.goal ?? ''} ${(p.tags ?? []).join(' ')} ${p.category ?? ''}`.toLowerCase().includes(w)));
      const total = rows.length;
      return { items: rows.slice(0, Math.max(1, Math.min(Number(f.limit) || 200, 500))).map(planRow), total };
    }
    case 'get': return { item: need(), history: ps.history(c.path)?.versions?.length ?? undefined };
    case 'add': {
      const r = await wrap(() => ps.savePlan({ status: 'parked', ...c.value }, { by: c.by ?? 'token-control', kind: 'save', note: c.reason ?? 'Added through Token control', force: true }));
      return { changed: true, item: r.plan, created: r.created !== false };
    }
    case 'set': {
      const p = need();
      const r = await wrap(() => ps.savePlan({ ...p, ...c.value, id: p.id }, { by: c.by ?? 'token-control', kind: 'save', note: c.reason ?? 'Changed through Token control', force: true }));
      return { changed: !r.unchanged, item: r.plan };
    }
    case 'remove': { need(); await wrap(() => ps.deletePlan(c.path)); return { removed: 1, note: 'in the trash with everything under it: act restore (or the page\'s Undo) brings it back' }; }
    case 'act': {
      const input = c.input ?? {};
      const by = c.by ?? 'token-control';
      // a deleted plan is not there to be named: restore brings the newest deleted one back (the provider's undo)
      if (c.action === 'restore' && ps.restoreDeleted && !ps.getPlan(c.path)) { const r = await wrap(() => ps.restoreDeleted(input.trashId ?? '')); return { changed: true, item: r.plan }; }
      const p = need();
      switch (c.action) {
        case 'park': { const r = await wrap(() => ps.savePlan({ ...p, status: 'parked' }, { by, kind: 'save', note: c.reason ?? 'Parked', force: true })); return { changed: !r.unchanged, item: r.plan }; }
        case 'restore': { const r = await wrap(() => ps.restore(p.id, Number(input.version), by)); return { changed: true, item: r.plan ?? ps.getPlan(p.id) }; }
        case 'export': return { changed: false, text: ps.exportPlans([p.id], input.format === 'md' ? 'md' : 'json'), format: input.format === 'md' ? 'md' : 'json' };
        case 'step': {
          const steps = p.steps ?? [];
          const st = steps.find((s) => s.id === input.step) ?? steps.find((s) => s.text === input.step) ?? steps[Number(input.step) - 1];
          if (!st) throw new ControlError('not_found', `plan ${p.id} has no step ${input.step}`);
          const r = await wrap(() => ps.savePlan({ ...p, steps: steps.map((s) => (s === st ? { ...s, done: !!input.done } : s)) }, { by, kind: 'save', note: `Step ${st.id ?? st.text} ${input.done ? 'done' : 'not done'}`, force: true }));
          return { changed: !r.unchanged, item: r.plan };
        }
        case 'comment': {
          const text = String(input.text ?? '').trim();
          if (!text) throw new ControlError('validation', 'a comment needs text');
          const r = await wrap(() => ps.savePlan({ ...p, comments: [...(p.comments ?? []), { text, by, at: new Date().toISOString() }] }, { by, kind: 'save', note: 'Comment', force: true }));
          return { changed: true, item: r.plan };
        }
        default: throw new ControlError('invalid', `planner.plans has no action ${c.action}`);
      }
    }
    default: throw new ControlError('invalid', `planner.plans does not take ${c.op}`);
  }
}
