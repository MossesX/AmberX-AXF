#!/usr/bin/env node
/**
 * store-profile-reset — move the whole build store into the profile `old` and start a fresh, active one (one-store@1).
 *
 * Brett, Nov 28 2026: "save the build store as a build store profile, like old or something, and then start a fresh
 * build store with just those four builds that we talked about, and all the completed builds that have been
 * successfully completed."
 *
 * What it does, in this order, as one plan that is checked before anything is written:
 *   1. every row that exists (plans and builds alike, deleted ones too) is tagged profile `old`; the row count per
 *      type and per status is the same before and after (verified, or nothing is written)
 *   2. the profile `fresh` is created
 *   3. every build that landed is copied into `fresh`: status landed / complete, not deleted, with a PR and a merge
 *      time. The copy is the whole record; the original stays in `old`
 *   4. four new plans go into `fresh`, each with Brett's words in origin.said (FRESH_PLANS below)
 *   5. the active profile becomes `fresh`
 * Running it again changes nothing (rows already in `fresh` stay, nothing is copied twice).
 *
 *   node framework/cli/store-profile-reset.mjs                 dry run: the counts before and after, nothing written
 *   node framework/cli/store-profile-reset.mjs --apply         do it (refused while a build is still running in the
 *                                                              store: its row would leave the active profile under
 *                                                              the session that builds it; --force overrides)
 *   node framework/cli/store-profile-reset.mjs counts          rows per profile, type and status, as they are now
 *   node framework/cli/store-profile-reset.mjs export [--out f]   the count manifest of the store as it is now (the
 *                                                              pre-migration export check-one-store.mjs compares with)
 *   --source table     the one table whatever its mode (default: the table once it is in use, else legacy)
 *   --source legacy    read the builds store (builds@1) and the Plan Studio tree (plan-tree@1) as they were before the
 *                      one table (dry run and export only)
 *   --file <f>         a one-store@1 JSON file instead of the live table (tests; also AXF_ONE_STORE_FILE)
 *   --json             print JSON
 *
 * The plan itself (planReset) is pure: rows in, rows out. A row here is { type: 'plan' | 'build', id, status,
 * profile, doc }: `doc` is the stored record (a builds@1 record or a plan-tree@1 plan item), never edited by this script.
 *
 * The live table is build-item@1 (framework/cli/build-items.mjs): a profile is part of every row's key, so tagging a
 * profile's rows `old` is a profile rename there (every row re-keyed, counted before and after), and a build that sits
 * on its plan's row counts as a plan and as a build.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'one-store@1';
export const OLD_PROFILE = 'old';
export const FRESH_PROFILE = 'fresh';
/** The one lifecycle of a row (plan → … → landed). Other build statuses (failed, archived, …) are kept as they are. */
export const LIFECYCLE = ['plan', 'pending', 'queued', 'building', 'built', 'landed'];
/** A build in one of these has a session or the lander working on its row right now. */
export const RUNNING = ['split', 'splitting', 'building', 'pulling-main'];
const LANDED = ['landed', 'complete'];
const BY = 'store-profile-reset';

/**
 * The four plans the fresh store starts with. `said` is what Brett said, word for word, taken from the build each one
 * replaces (the origin of that build, or the quote its detail carries).
 */
export const FRESH_PLANS = [
  {
    id: 'rip-out-the-7-mb-status-file',
    title: 'Rip out the 7 MB status file',
    body: 'Build status lives only in the builds store on Postgres. Delete the leftover pipeline status JSON file and every reader and writer of it; nothing may recreate it.',
    said: "The status change is only supposed to exist in the build store. We don't need that file. All the status states exist in the database. We haven't needed it for like two weeks.",
    saidAt: '2026-11-25T11:55:11.723Z', from: 'pipeline-fixes-drop-7-mb-status-file',
  },
  {
    id: 'clean-up-the-leftover-json-data-files',
    title: 'Clean up the leftover JSON data files',
    body: 'Postgres is the one store. For every JSON data file the tables already cover: switch its readers and writers to data-store@1, then delete the file and its writer. No dual writes, no JSON backups.',
    said: 'Does that include getting rid of all those JSON files you just found? Switch it over, not run both.',
    saidAt: '2026-11-25T11:59:12.382Z', from: 'remove-leftover-json-data-files-postgres',
  },
  {
    id: 'plugin-removal-check-report-only',
    title: 'Plugin removal check (report only)',
    body: 'Check whether each plugin marked for removal can be uninstalled: what depends on it (other plugins, nav, menus, tests, CI, hooks, docs) and what data it holds. Write the report; remove nothing.',
    said: "Can we run the Fable build that checks to see if plugin the plugins can be uninstalled? I want to do that first. In that same build, we'll be able to continue with delete if we wanted to remove them all. when it's done.",
    saidAt: '2026-11-26T23:39:59.000Z', from: 'fable-check-can-plugins-marked-removal',
  },
  {
    id: 'plugin-removal',
    title: 'Plugin removal',
    body: 'After the removal check report and on Brett\'s go: uninstall each plugin the report clears and wipe it completely (code, routes, assets, settings keys, stored data, CI lines, doc mentions).',
    said: "Can we run the Fable build that checks to see if plugin the plugins can be uninstalled? I want to do that first. In that same build, we'll be able to continue with delete if we wanted to remove them all. when it's done.",
    saidAt: '2026-11-26T23:39:59.000Z', from: 'fable-check-can-plugins-marked-removal',
  },
];

const str = (v) => (typeof v === 'string' ? v : '');

/** A build that landed for real: landed / complete, not deleted, with a PR and the time it was merged. */
export function isLanded(row) {
  if (row?.type !== 'build') return false;
  const d = row.doc ?? {};
  if (d.deleted === true || !LANDED.includes(row.status)) return false;
  const pr = d.pr ?? d.landed?.pr;
  const merged = str(d.mergedAt) || str(d.landed?.mergedAt);
  return (typeof pr === 'number' || str(pr).trim() !== '') && merged !== '';
}

/**
 * One of the four plans as a Plan Studio item (plan-tree@1). Plan Studio keeps only the fields it knows on an item, so
 * Brett's words are in two places: the row's own `origin` (build-origin@1, originOf below) and the top of the body, in
 * the block every brief carries ("## Brett said (verbatim)"), which no later edit of the row can drop.
 */
export function freshPlanDoc(p, order, now) {
  return {
    id: p.id, parent: null, order, kind: 'plan', title: p.title, body: `## Brett said (verbatim)\n> ${p.said}\n\n${p.body}`, status: 'draft', done: false, priority: '', tags: [],
    model: 'Fable', minutes: 0, links: [], collapsed: false, createdAt: now, updatedAt: now, by: BY,
  };
}
/** The origin (build-origin@1) of one of the four plans: Brett's words, when he said them, and the build they came from. */
export const originOf = (p) => ({ said: p.said, at: p.saidAt, source: 'voice', session: '', link: '', by: BY, verbatim: true, from: '', addenda: [], saidFor: p.from });

/**
 * The rows of the stores as they were before the one table: every builds@1 record (deleted ones too) and every Plan
 * Studio item of kind `plan`. A plan's row status is `plan`; the status it had in the tree stays in its doc.
 */
export function fromLegacy(store, tree) {
  const rows = [];
  for (const b of store?.builds ?? []) rows.push({ type: 'build', id: b.id, status: str(b.status), profile: '', doc: b });
  for (const i of tree?.items ?? []) if (i?.kind === 'plan') rows.push({ type: 'plan', id: i.id, status: 'plan', profile: '', doc: i });
  return rows;
}

/** Rows per profile → type → status, plus the totals. */
export function countsOf(rows) {
  const out = { total: rows.length, plans: 0, builds: 0, profiles: {} };
  for (const r of rows) {
    if (r.type === 'plan') out.plans += 1; else out.builds += 1;
    const p = (out.profiles[r.profile || '(none)'] ??= { total: 0, plans: 0, builds: 0, status: {} });
    p.total += 1; if (r.type === 'plan') p.plans += 1; else p.builds += 1;
    const k = r.type === 'plan' ? 'plan' : (r.doc?.deleted === true ? `deleted:${r.status}` : r.status);
    p.status[k] = (p.status[k] ?? 0) + 1;
  }
  return out;
}

const idsHash = (ids) => createHash('sha256').update([...ids].sort().join('\n')).digest('hex');

/** The count manifest of a set of rows: what a migration must reproduce (counts and the exact ids, per type). */
export function manifestOf(rows, { at = new Date().toISOString(), source = '' } = {}) {
  const plans = rows.filter((r) => r.type === 'plan'); const builds = rows.filter((r) => r.type === 'build');
  const status = {}; for (const b of builds) { const k = b.doc?.deleted === true ? `deleted:${b.status}` : b.status; status[k] = (status[k] ?? 0) + 1; }
  return {
    $axf: 'one-store-export@1', at, source,
    plans: { count: plans.length, idsSha256: idsHash(plans.map((r) => r.id)), ids: plans.map((r) => r.id).sort() },
    builds: { count: builds.length, deleted: builds.filter((b) => b.doc?.deleted === true).length, landed: builds.filter(isLanded).length, idsSha256: idsHash(builds.map((r) => r.id)), status: Object.fromEntries(Object.entries(status).sort()), ids: builds.map((r) => r.id).sort() },
    landedIds: builds.filter(isLanded).map((r) => r.id).sort(),
  };
}

/**
 * The whole reset as data. Nothing is written here.
 *   rows   every row of the store, any profile
 *   →  { rows, tag, add, profiles, active, before, after, landed, plans, problems }
 *      tag = rows whose profile changes to `old`; add = the new rows of `fresh`; problems = why it must not be applied
 */
export function planReset(rows, { now = new Date().toISOString(), old = OLD_PROFILE, fresh = FRESH_PROFILE, profiles = [] } = {}) {
  const before = countsOf(rows);
  const existing = rows.filter((r) => r.profile !== fresh);
  const tag = existing.filter((r) => r.profile !== old);
  const oldRows = existing.map((r) => (r.profile === old ? r : { ...r, profile: old }));
  const freshHave = rows.filter((r) => r.profile === fresh);
  const have = new Set(freshHave.map((r) => `${r.type}:${r.id}`));
  const landed = oldRows.filter(isLanded);
  const add = [];
  for (const r of landed) if (!have.has(`build:${r.id}`)) add.push({ type: 'build', id: r.id, status: r.status, profile: fresh, doc: r.doc, copiedFrom: old });
  FRESH_PLANS.forEach((p, i) => { if (!have.has(`plan:${p.id}`)) add.push({ type: 'plan', id: p.id, status: 'plan', profile: fresh, doc: freshPlanDoc(p, i, now), origin: originOf(p) }); });
  const next = [...oldRows, ...freshHave, ...add];
  const after = countsOf(next);

  const problems = [];
  const same = (a, b) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
  const flat = (c, skip) => { const t = { plans: 0, builds: 0, status: {} }; for (const [id, p] of Object.entries(c.profiles)) { if (id === skip) continue; t.plans += p.plans; t.builds += p.builds; for (const [s, n] of Object.entries(p.status)) t.status[s] = (t.status[s] ?? 0) + n; } t.status = Object.fromEntries(Object.entries(t.status).sort()); return t; };
  const was = flat(before, fresh); const is = flat({ profiles: { [old]: after.profiles[old] ?? { plans: 0, builds: 0, status: {} } } });
  if (!same(was, is)) problems.push(`profile ${old} would not hold exactly the rows that exist now: ${JSON.stringify(was)} → ${JSON.stringify(is)}`);
  if (Object.keys(after.profiles).some((p) => p !== old && p !== fresh)) problems.push(`rows left outside ${old} and ${fresh}: ${Object.keys(after.profiles).join(', ')}`);
  const freshRows = next.filter((r) => r.profile === fresh);
  const stray = freshRows.filter((r) => (r.type === 'build' ? !isLanded(r) : !FRESH_PLANS.some((p) => p.id === r.id)));
  if (stray.length) problems.push(`profile ${fresh} holds ${stray.length} row(s) that are neither a landed build nor one of the four plans: ${stray.slice(0, 8).map((r) => r.id).join(', ')}`);
  const wantFresh = landed.length + FRESH_PLANS.length;
  if (!stray.length && freshRows.length !== wantFresh) problems.push(`profile ${fresh} would hold ${freshRows.length} rows, expected ${wantFresh} (${landed.length} landed builds + ${FRESH_PLANS.length} plans)`);
  const dup = next.map((r) => `${r.profile}:${r.type}:${r.id}`).filter((k, i, a) => a.indexOf(k) !== i);
  if (dup.length) problems.push(`the same row twice in one profile: ${[...new Set(dup)].slice(0, 8).join(', ')}`);

  const meta = (id, name, description) => profiles.find((p) => p.id === id) ?? { id, name, description, createdAt: now, by: BY };
  return {
    rows: next, tag, add, before, after, problems,
    profiles: [meta(old, 'Old', 'Everything that was in the build store on the day of the reset.'), meta(fresh, 'Fresh', 'The landed builds and the plans to build next.'), ...profiles.filter((p) => p.id !== old && p.id !== fresh)],
    active: fresh,
    landed: landed.map((r) => r.id), plans: FRESH_PLANS.map((p) => p.id),
    running: existing.filter((r) => r.type === 'build' && r.doc?.deleted !== true && RUNNING.includes(r.status)).map((r) => r.id),
  };
}

// ── IO ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A one-store@1 JSON file: { $axf, active, profiles: [{id,…}], rows: [{type,id,status,profile,doc}] } (tests). */
export function fileAdapter(file) {
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { $axf: SCHEMA, active: '', profiles: [], rows: [] });
  return {
    name: `file ${file}`, writable: true,
    async read() { const d = read(); return { rows: d.rows ?? [], profiles: d.profiles ?? [], active: d.active ?? '' }; },
    async apply(plan) {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ $axf: SCHEMA, active: plan.active, profiles: plan.profiles, rows: plan.rows }, null, 1)}\n`); // axf-data: not data (the test double of the one table)
      renameSync(tmp, file);
    },
  };
}

/** The stores before the one table, read-only: the builds store and the Plan Studio tree. */
export async function legacyAdapter() {
  const { loadStore } = await import('./builds-store.mjs');
  const treeUrl = new URL('../../apps/console-web/plugins/plan-studio-2/tree.mjs', import.meta.url); // axf-plugin:plan-studio-2
  const tree = await import(treeUrl.href);
  return {
    name: 'legacy (builds@1 + plan-tree@1)', writable: false,
    async read() { return { rows: fromLegacy(loadStore(), tree.load()), profiles: [], active: '' }; },
    async apply() { throw new Error('the legacy stores are read-only here: run the one-table migration first'); },
  };
}

/**
 * The one table (build-item@1). `items` = framework/cli/build-items.mjs. A row with a build part is a build here, a row
 * with a plan part is a plan, a sent plan (both parts on one row) is both.
 */
export function tableAdapter(items) {
  const rowsOf = (profile) => {
    const out = [];
    for (const i of items.snapshot({ profile }).items) {
      const r = i.data; if (!r || !['plan', 'build'].includes(r.kind)) continue;
      if (r.build) out.push({ type: 'build', id: r.build.id, status: str(r.build.status), profile, doc: r.build });
      if (r.plan?.item) out.push({ type: 'plan', id: r.plan.item.id, status: 'plan', profile, doc: r.plan.item, ...(r.origin ? { origin: r.origin } : {}) });
    }
    return out;
  };
  const read = async () => {
    const reg = items.listProfiles({ counts: false });
    return { rows: reg.profiles.flatMap((p) => rowsOf(p.id)), profiles: reg.profiles, active: reg.active };
  };
  const must = (results) => { const bad = results.filter((r) => !r.ok); if (bad.length) throw new Error(`${bad.length} row(s) not written, first: ${bad[0].key}: ${bad[0].message}`); };
  return {
    name: `the one table (build-item@1, mode ${items.mode()})`, writable: items.tableOn(), read,
    async apply(plan) {
      const old = OLD_PROFILE; const fresh = FRESH_PROFILE;
      // 1. everything that exists → `old`: the profile that holds it is renamed (its rows re-keyed), then counted
      const from = [...new Set(plan.tag.map((r) => r.profile))];
      if (from.length > 1) throw new Error(`rows sit in ${from.length} profiles (${from.join(', ')}): merge them into one before the reset`);
      if (from.length) {
        if (rowsOf(old).length) throw new Error(`profile ${old} holds rows already and ${from[0]} does too: nothing moved`);
        const want = countsOf(plan.tag);
        items.renameProfile(from[0], old, { by: BY });
        const got = countsOf(rowsOf(old)); const left = rowsOf(from[0]).length;
        if (got.plans !== want.plans || got.builds !== want.builds || left) throw new Error(`profile ${old} holds ${got.plans} plans and ${got.builds} builds after the move, expected ${want.plans} and ${want.builds} (${left} left behind in ${from[0]}): the active profile was not switched`);
      }
      // 2. `fresh`, with the store's own fields (rules, the build number counter) carried over
      if (!items.listProfiles({ counts: false }).profiles.some((p) => p.id === fresh)) items.createProfile({ id: fresh, name: 'Fresh', description: plan.profiles.find((p) => p.id === fresh)?.description ?? '', by: BY });
      const have = items.snapshot({ profile: fresh }).items;
      const ops = [];
      if (!have.some((i) => i.data?.kind === 'head')) { const head = items.snapshot({ profile: old, only: '_head' }).items[0]?.data?.head; if (head) ops.push({ op: 'put', key: items.headKey(fresh), data: items.headRow(fresh, head), create: true }); }
      // 3. the landed builds, each on a row of its own, after the ones already there
      let pos = Math.max(0, ...have.map((i) => Number(i.data?.pos) || 0));
      for (const r of plan.add.filter((x) => x.type === 'build')) { pos += items.POS_GAP; ops.push({ op: 'put', key: items.rowKey(fresh, 'build', r.id), data: items.composeRow({ profile: fresh, build: r.doc, pos }), create: true }); }
      // 4. the four plans, and the tree row that lists them
      const plans = plan.add.filter((x) => x.type === 'plan');
      for (const r of plans) ops.push({ op: 'put', key: items.rowKey(fresh, 'plan', r.id), data: { ...items.composeRow({ profile: fresh, plan: { item: r.doc, nodes: [] } }), origin: r.origin }, create: true });
      if (plans.length) {
        const tree = have.find((i) => i.data?.kind === 'tree');
        const order = [...(tree?.data.order ?? []), ...plans.map((r) => r.id)];
        ops.push({ op: 'put', key: items.treeKey(fresh), data: items.treeRow(fresh, { head: tree?.data.tree ?? { $axf: 'plan-tree@1', rev: 1, trash: [] }, order, loose: tree?.data.loose ?? [] }), ...(tree ? { ifMatch: tree.etag } : { create: true }) });
      }
      must(items.write(ops, { stop: false }));
      // 5. the switch; readers still on the older builds store key get the new store's builds at once (its projection)
      items.switchProfile(fresh, { by: BY });
      try { const bs = await import('./builds-store.mjs'); if (typeof bs.projectActiveProfile === 'function') bs.projectActiveProfile(); } catch (e) { console.error(`store-profile-reset: switched, but the older store's projection was not rewritten (${e.message}); \`node framework/cli/profiles.mjs store switch ${fresh}\` repairs it`); }
    },
  };
}

/** The live table when it is in use (shadow, cutover), else the stores it replaces, read-only. */
async function openAdapter(o) {
  const file = o.file || process.env.AXF_ONE_STORE_FILE;
  if (file) return fileAdapter(resolve(file));
  if (o.source === 'legacy') return legacyAdapter();
  let items = null;
  try { items = await import('./build-items.mjs'); } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
  if (o.source === 'table' && !items) throw new Error('framework/cli/build-items.mjs (the one table) is not in this checkout');
  if (items && (o.source === 'table' || items.mode() !== 'local')) return tableAdapter(items);
  const legacy = await legacyAdapter();
  return { ...legacy, name: `${legacy.name}; the one table is not in use here` };
}

// ── CLI ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function countsTable(c) {
  const L = [];
  for (const [id, p] of Object.entries(c.profiles).sort(([a], [b]) => a.localeCompare(b))) {
    L.push(`  ${id.padEnd(8)} ${String(p.total).padStart(5)} rows · ${p.plans} plans · ${p.builds} builds`);
    for (const [s, n] of Object.entries(p.status).sort(([a], [b]) => a.localeCompare(b))) L.push(`    ${s.padEnd(22)} ${String(n).padStart(5)}`);
  }
  L.push(`  ${'total'.padEnd(8)} ${String(c.total).padStart(5)} rows · ${c.plans} plans · ${c.builds} builds`);
  return L.join('\n');
}

async function main(argv) {
  const o = { cmd: 'reset', apply: false, force: false, json: false, source: '', file: '', out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') o.apply = true; else if (a === '--force') o.force = true; else if (a === '--json') o.json = true;
    else if (a === '--source') o.source = argv[++i] ?? ''; else if (a === '--file') o.file = argv[++i] ?? ''; else if (a === '--out') o.out = argv[++i] ?? '';
    else if (!a.startsWith('-')) o.cmd = a; else throw new Error(`unknown option ${a}`);
  }
  const store = await openAdapter(o);
  const state = await store.read();
  const say = (obj, text) => console.log(o.json ? JSON.stringify(obj) : text);

  if (o.cmd === 'counts') { const c = countsOf(state.rows); return say({ ok: true, store: store.name, active: state.active, counts: c }, `${store.name} · active profile: ${state.active || '(none)'}\n${countsTable(c)}`); }
  if (o.cmd === 'export') {
    const m = manifestOf(state.rows, { source: store.name });
    if (o.out) writeFileSync(resolve(o.out), `${JSON.stringify(m, null, 1)}\n`); // axf-data: not data (a count manifest of the tables, for the migration check)
    return say({ ok: true, ...m }, `${store.name}: ${m.plans.count} plans, ${m.builds.count} builds (${m.builds.deleted} deleted, ${m.builds.landed} landed)${o.out ? ` → ${o.out}` : ''}`);
  }
  if (o.cmd !== 'reset') throw new Error(`unknown command ${o.cmd}`);

  const plan = planReset(state.rows, { profiles: state.profiles });
  const head = `${store.name}\nBefore (active profile: ${state.active || '(none)'}):\n${countsTable(plan.before)}\nAfter (active profile: ${plan.active}):\n${countsTable(plan.after)}\n${plan.tag.length} row(s) tagged ${OLD_PROFILE} · ${plan.add.filter((r) => r.type === 'build').length} landed build(s) copied and ${plan.add.filter((r) => r.type === 'plan').length} plan(s) added to ${FRESH_PROFILE}`;
  const res = { ok: true, applied: false, store: store.name, activeBefore: state.active, active: plan.active, before: plan.before, after: plan.after, tagged: plan.tag.length, copied: plan.add.filter((r) => r.type === 'build').length, plansAdded: plan.add.filter((r) => r.type === 'plan').length, landed: plan.landed, plans: plan.plans, running: plan.running, problems: plan.problems };
  if (plan.problems.length) { say({ ...res, ok: false }, `${head}\nNOT SAFE, nothing written:\n${plan.problems.map((p) => `  - ${p}`).join('\n')}`); return 1; }
  if (!o.apply) return say(res, `${head}\nDry run: nothing written. --apply does it.${plan.running.length ? `\n${plan.running.length} build(s) still running; --apply waits for them (or --force).` : ''}`);
  if (!store.writable) { say({ ...res, ok: false, error: 'read_only' }, `${head}\n${store.name} is read-only: nothing written.`); return 1; }
  if (plan.running.length && !o.force) { say({ ...res, ok: false, error: 'builds_running' }, `${head}\nRefused: ${plan.running.length} build(s) are still running (${plan.running.slice(0, 6).join(', ')}${plan.running.length > 6 ? ', …' : ''}). Their rows would leave the active profile mid-build. Run it again when they have landed, or pass --force.`); return 1; }
  await store.apply(plan);
  // read it back: what is stored now must be what was planned
  const back = await store.read();
  const got = countsOf(back.rows);
  const drift = JSON.stringify(got) !== JSON.stringify(plan.after) || back.active !== plan.active;
  if (drift) { say({ ...res, ok: false, applied: true, error: 'verify_failed', stored: got, activeStored: back.active }, `${head}\nWRITTEN BUT NOT AS PLANNED (active: ${back.active}):\n${countsTable(got)}`); return 1; }
  return say({ ...res, applied: true }, `${head}\nApplied and read back: the counts match. Active profile: ${back.active}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code ?? 0; }, (e) => { console.error(process.argv.includes('--json') ? JSON.stringify({ ok: false, error: e.message }) : `store-profile-reset: ${e.message}`); process.exitCode = 1; });
}
export const HERE = fileURLToPath(new URL('.', import.meta.url));
