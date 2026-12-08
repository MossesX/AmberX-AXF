#!/usr/bin/env node
/**
 * Plan Studio 2.0: build a selection. Any items of one plan (single steps or features at any depth) or the whole plan
 * become ONE Pipeline 2.0 build (selection.mjs is the pure core).
 *
 *   node apps/console-web/plugins/plan-studio-2/selection-build.mjs preview|create --plan <planId>
 *        [--items a,b,c | --whole] [--title "…"] --said "…" [--by who] [--force] [--json]
 *
 * preview  the title, body and sources the build would get; nothing is written.
 * create   1. the build ID from the one maker (framework/cli/build-id.mjs create "<title>" --plan <planId>; never made here)
 *          2. ONE build in the builds store: flow pipeline-2, status pending, no steps (the orchestrator splits it),
 *             Brett's words verbatim as origin.said, the sources in its notes and body
 *          3. a `build` link to it on every selected plan item, written through tree.mjs (load / save)
 *          → {ok, buildId, title, sources}
 *
 * Exit 2 with {ok:false, error, field} on a missing --said, a missing or unknown plan, an empty or invalid selection,
 * or a selection already linked to a build that has not finished (--force builds it anyway). Exit 1 on any other error.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from './selection.mjs';
import * as tc from './web/tree-core.mjs';

const FOLDER = 'plan-studio-2';
/** Build statuses that leave a selection free to be built again: finished, or out of the flow. */
export const DONE_STATUSES = Object.freeze(['landed', 'complete', 'built', 'archived', 'rejected']);

export class UsageError extends Error { constructor(message, field) { super(message); this.field = field; } }

export function parseArgs(argv) {
  const flags = {}; const pos = [];
  const bare = new Set(['whole', 'json', 'force']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const k = a.slice(2);
    if (bare.has(k)) { flags[k] = true; continue; }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; }
  }
  return { cmd: pos[0] ?? '', flags };
}

/** The ask, checked before anything is read: → { planId, items, whole, title, said, by, force }. */
export function askOf(flags) {
  const planId = typeof flags.plan === 'string' ? flags.plan.trim() : '';
  if (!planId) throw new UsageError('name the plan: --plan <planId>', 'plan');
  const said = typeof flags.said === 'string' ? flags.said : '';
  if (!said.trim()) throw new UsageError("--said is required: Brett's words, verbatim", 'said');
  const items = typeof flags.items === 'string' ? flags.items.split(',').map((x) => x.trim()).filter(Boolean) : [];
  const whole = flags.whole === true;
  if (whole && items.length) throw new UsageError('give --items or --whole, not both', 'items');
  if (!whole && !items.length) throw new UsageError('nothing is selected: --items a,b,c or --whole', 'items');
  return { planId, items, whole, title: typeof flags.title === 'string' ? flags.title : '', said, by: typeof flags.by === 'string' ? flags.by : '', force: flags.force === true };
}

/** The build id a `build` link points at ('<profile>:<id>' or a bare id). */
const linkedId = (ref) => String(ref ?? '').split(':').pop();
/**
 * The builds a selection is already linked to that have not finished: links on the selected items, everything under
 * them and everything above them up to the plan. → [{ itemId, buildId, status }]
 */
export function openLinks(tree, sel, builds) {
  const byId = new Map(tree.items.map((i) => [i.id, i]));
  const ids = new Set();
  for (const id of sel.items) {
    ids.add(id);
    for (const d of tc.descendants(tree, id)) ids.add(d.id);
    for (const a of tc.ancestors(tree, id).reverse()) { ids.add(a.id); if (a.id === sel.planId) break; } // nearest first, up to the plan
  }
  const out = [];
  for (const id of ids) {
    for (const l of byId.get(id)?.links ?? []) {
      if (l.type !== 'build') continue;
      const bid = linkedId(l.ref);
      const b = builds.find((x) => (x.id === bid || x.alias === bid) && !x.deleted);
      if (b && !DONE_STATUSES.includes(b.status)) out.push({ itemId: id, buildId: b.id, status: b.status });
    }
  }
  return out;
}

/** Read the tree, normalize and compose (no writes). */
async function prepare(ask, T) {
  const tree = T.load();
  let sel;
  try { sel = S.normalizeSelection(tree, ask.planId, ask.whole ? [] : ask.items, { whole: ask.whole }); } catch (e) { throw new UsageError(e.message, e.field ?? 'plan'); }
  if (!sel.items.length) throw new UsageError(`none of the selected items is in plan "${ask.planId}": ${sel.dropped.join(', ')}`, 'items');
  const built = S.composeBuild(tree, ask.planId, sel, { title: ask.title, said: ask.said });
  return { tree, sel, built };
}

export async function run(cmd, ask) {
  const T = await import('./tree.mjs');
  const { tree, sel, built } = await prepare(ask, T);
  if (cmd === 'preview') return { ok: true, preview: true, title: built.title, body: built.body, sources: built.sources, notes: built.notes, whole: sel.whole, dropped: sel.dropped, subsumed: sel.subsumed };

  const BS = await import('../../../../framework/cli/builds-store.mjs');
  const core = await import('../../../../framework/plan/builds-store-core.mjs');
  const P2 = await import('../../../../framework/core/pipeline-status.mjs');
  const BID = await import('../../../../framework/cli/build-id.mjs');

  const open = openLinks(tree, sel, BS.loadStore().builds);
  if (open.length && !ask.force) {
    throw new UsageError(`already linked to a build that has not finished: ${open.map((o) => `${o.itemId} → ${o.buildId} (${o.status})`).join('; ')}. Wait for it, cancel it, or pass --force`, 'items');
  }

  const who = ask.by || 'plan-studio-2';
  // the one build ID maker: its CLI, asked as a child process (on the VPS it makes the id, elsewhere it asks the console)
  const made = BID.requestBuildIdSync({ title: built.title, via: 'cli', by: who, plan: ask.planId });
  const buildId = made.id;
  const tag = T.buildProfileTag();
  const prof = tag.profile;
  const now = new Date().toISOString();
  const byId = new Map(tree.items.map((i) => [i.id, i]));
  const planning = sel.items.map((id) => { const it = byId.get(id); return { text: built.sources.find((s) => s.itemId === id).path, model: it?.model ? String(it.model).toLowerCase() : '', estimate: it?.minutes ? `${it.minutes} min` : '' }; });
  const sourceLine = built.sources.map((s) => `${s.planId}/${s.itemId} (${s.path})`).join('; ');

  BS.withStore((s) => {
    if (core.findBuild(s, buildId)) throw new Error(`"${buildId}" is already a build`);
    const b = P2.transition({
      id: buildId, title: built.title, detail: built.body, source: FOLDER, profiles: [prof], createdAt: now, updatedAt: now, flow: P2.FLOW,
      notes: [
        { text: `Plan Studio 2.0 selection of plan ${sel.planId}${sel.whole ? ' (the whole plan)' : ` (${sel.items.length} item${sel.items.length === 1 ? '' : 's'})`}: one Pipeline 2.0 build, no steps; the splitting stage designs them.`, at: now, by: who },
        { text: `Sources: ${sourceLine}`.slice(0, 2000), at: now, by: who },
        ...(open.length ? [{ text: `Built with --force over: ${open.map((o) => `${o.itemId} → ${o.buildId} (${o.status})`).join('; ')}`.slice(0, 2000), at: now, by: who }] : []),
      ],
      origin: { said: ask.said, at: now, source: 'console', by: 'Brett' },
      sources: built.sources,
      planning,
      steps: [],
    }, 'pending', { at: now, by: who, why: 'Create build from a Plan Studio selection' }).rec;
    s.builds.push(core.normBuild(b, { now, profile: prof }));
    return s;
  }, { by: who, action: 'plan-studio-2:selection-build', note: `${buildId}: ${built.sources.length} source item(s) of ${sel.planId}` });

  // the build id on every selected item, through the tree's own write path
  let st = T.load();
  for (const src of built.sources) st = tc.link(st, src.itemId, { type: 'build', ref: `${prof}:${buildId}`, label: built.title }).state;
  T.save(st);
  T.refreshBuilds();
  return { ok: true, buildId, title: built.title, sources: built.sources, profile: prof };
}

export async function main(argv = process.argv.slice(2)) {
  const { cmd, flags } = parseArgs(argv);
  const json = flags.json === true;
  const say = (o, text) => console.log(json ? JSON.stringify(o) : text);
  try {
    if (!['preview', 'create'].includes(cmd)) throw new UsageError('usage: selection-build.mjs preview|create --plan <planId> [--items a,b,c | --whole] [--title "…"] --said "…" [--force] [--json]', 'command');
    const r = await run(cmd, askOf(flags));
    // create always answers in JSON (what the page and the tools read); preview reads as text without --json
    if (cmd === 'create') return console.log(JSON.stringify(r));
    return say(r, `${r.title}\n\n${r.body}\n\nSources:\n${r.sources.map((s) => `  ${s.planId}/${s.itemId}  ${s.path}`).join('\n')}${r.dropped.length ? `\nDropped (unknown): ${r.dropped.join(', ')}` : ''}`);
  } catch (e) {
    const usage = e instanceof UsageError || e instanceof S.SelectionError;
    const err = { ok: false, error: String(e?.message || e), ...(usage ? { field: e.field } : { code: e?.code ?? 'error' }) };
    console.log(JSON.stringify(err));
    process.exitCode = usage ? 2 : 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
