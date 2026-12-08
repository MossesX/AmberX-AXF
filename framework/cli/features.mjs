#!/usr/bin/env node
/**
 * features — the features table (features@1, framework/core/features.mjs; framework/spec/FEATURES.md): one row per
 * feature in namespace `features`, read and written through data-store@1 (framework/core/data-files.mjs), so a row is
 * a `features` row on axf-data once the namespace is cut over and nothing here writes a JSON file by itself.
 *
 *   node framework/cli/features.mjs list [--status s] [--kind k] [--area a] [--category c] [--module m] [--plugin p]
 *                                        [--app a] [--build b] [--search text] [--limit n] [--full]
 *   node framework/cli/features.mjs get <id>
 *   node framework/cli/features.mjs set <id> [--title t] [--status s] [--kind k] [--area a] [--category c] [--module m]
 *                                        [--plugin p] [--app a] [--wave n] [--build b] [--branch b] [--pr n]
 *                                        [--shipped-at iso] [--notes text] [--tag t] [--parent id] [--by who]
 *   node framework/cli/features.mjs import [--apply] [--force]     the one-time import: the catalog status map, the
 *                                        tracker and the Shipped features manifests → rows. Without --apply it only
 *                                        reports. A row that already exists is left alone (--force rewrites it from
 *                                        the sources, keeping when it was created)
 *   node framework/cli/features.mjs import --verify                every source entry is held verbatim by a row (exit 1 if not)
 *   node framework/cli/features.mjs summary                        counts by status and kind, and the tracker's per-area summary
 *   …any command: --json
 *
 * Import sources (each read where it lives today; a missing one is skipped and said so):
 *   status map   the hub copy (persist.mjs baseDataPath: what the console and tracker.mjs read), then the repo's
 *                framework/catalog/status.json. Two copies that disagree: the hub's value is the row's, the repo's entry
 *                is kept on the row and the difference is listed
 *   tracker      the same two places (tracker.json)
 *   manifests    _claude/builds/shipped/*.json (shipped-files.mjs shippedDir)
 *   --status <file> --tracker <file> --shipped <dir>   read exactly these instead (one copy, named `given`)
 *
 * Environment
 *   AXF_FEATURES_DIR   the folder of rows (tests). Else <projects>/amberx-axf/_data/features, which
 *                      framework/schemas/data-store-paths.json maps to `features/<id>.json`
 *
 * Exit: 0 done · 1 not found / verify failed / import refused · 2 usage
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DF from '../core/data-files.mjs';
import * as F from '../core/features.mjs';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const STATUS_REL = 'framework/catalog/status.json';
const TRACKER_REL = 'tracker.json';
const USAGE = 'usage: features.mjs list [filters] | get <id> | set <id> [--field value …] | import [--apply] [--force] [--verify] | summary  [--json]';
const usage = (msg) => Object.assign(new Error(msg), { code: 2 });

/** The folder that holds one row per feature (see Environment). */
export function featuresDir(env = process.env) {
  if (env.AXF_FEATURES_DIR) return resolve(env.AXF_FEATURES_DIR);
  return join(DF.roots(env).projects, 'amberx-axf', '_data', F.NAMESPACE);
}
const rowFile = (id, env) => join(featuresDir(env), F.fileOf(id));

/** Run `fn` over `list`, `n` at a time, results in order. */
async function pool(list, n, fn) {
  const res = new Array(list.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { for (;;) { const i = next; next += 1; if (i >= list.length) return; res[i] = await fn(list[i], i); } }));
  return res;
}

/** One feature's row, or null. */
export async function getFeature(id, { env = process.env } = {}) {
  if (!F.validId(id)) return null;
  return F.norm(await DF.readJson(rowFile(id, env), null), id);
}
/** Every row (sorted: catalog order, shipped builds newest first, the rest by id), filtered. */
export async function listFeatures(filter = {}, { env = process.env } = {}) {
  const dir = featuresDir(env);
  const names = DF.listSync(dir).filter((n) => n.endsWith('.json'));
  const docs = await pool(names, 12, async (n) => F.norm(await DF.readJson(join(dir, n), null), n.slice(0, -5)));
  return F.sortRows(F.filterRows(docs.filter(Boolean), filter));
}
/** Change fields of a row (or create it). → { row, created }. The read and the write are one rev-checked update on axf-data. */
export async function setFeature(id, patch, { env = process.env, by = '', now } = {}) {
  let created = false; let row = null;
  await DF.updateJson(rowFile(id, env), (doc) => { created = !doc; row = F.applySet(doc || null, id, patch, { by, ...(now ? { now } : {}) }); return row; }, null);
  return { row, created };
}

const readPlain = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
/**
 * What the import reads: { copies, manifests, read: [{ what, file, found }] }. `given` = { status, tracker, shipped }
 * paths that replace the defaults.
 */
export async function readSources({ env = process.env, given = {} } = {}) {
  const read = []; const copies = [];
  const copy = (from, statusFile, trackerFile) => {
    const status = statusFile ? readPlain(statusFile) : null; const tracker = trackerFile ? readPlain(trackerFile) : null;
    if (statusFile) read.push({ what: `${from} status map`, file: statusFile, found: !!status });
    if (trackerFile) read.push({ what: `${from} tracker`, file: trackerFile, found: !!tracker });
    if (status || tracker) copies.push({ from, ...(status ? { status } : {}), ...(tracker ? { tracker } : {}) });
  };
  let shipped;
  if (given.status || given.tracker || given.shipped) {
    copy('given', given.status ? resolve(given.status) : '', given.tracker ? resolve(given.tracker) : '');
    shipped = given.shipped ? resolve(given.shipped) : '';
  } else {
    const { persistRoot } = await import('./persist.mjs');
    const { shippedDir } = await import('./shipped-files.mjs');
    const hub = persistRoot();
    // the hub copy is read where it is (never created by reading it)
    if (hub && (existsSync(join(hub, STATUS_REL)) || existsSync(join(hub, TRACKER_REL)))) copy('hub', join(hub, STATUS_REL), join(hub, TRACKER_REL));
    copy('repo', join(REPO, STATUS_REL), join(REPO, TRACKER_REL));
    shipped = shippedDir(env);
  }
  const manifests = [];
  if (shipped) {
    const names = DF.listSync(shipped).filter((n) => n.endsWith('.json'));
    const docs = await pool(names, 12, (n) => DF.readJson(join(shipped, n), null));
    for (const d of docs) if (d && typeof d === 'object' && d.build) manifests.push(d);
    read.push({ what: 'Shipped features manifests', file: shipped, found: names.length > 0, count: manifests.length, unreadable: names.length - manifests.length });
  }
  return { copies, manifests, read };
}
/**
 * The one-time import. → { ok, applied, planned, created, rewritten, kept, conflicts, clashes, skipped, read, verify? }
 * Nothing is written without `apply`, or when a build and a catalog feature share an id (`clashes`).
 */
export async function importFeatures({ env = process.env, apply = false, force = false, by = 'import', given = {}, now } = {}) {
  const sources = await readSources({ env, given });
  const plan = F.planImport(sources, { by, ...(now ? { now } : {}) });
  const dir = featuresDir(env);
  const have = new Set(DF.listSync(dir).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)));
  // a long id's key is shortened on axf-data, so a row is looked up by reading it when its name is not in the list
  const exists = async (id) => have.has(id) || (id.length > 75 && (await DF.readJson(rowFile(id, env), null)) !== null);
  const flags = await pool(plan.rows, 12, (r) => exists(r.id));
  const fresh = plan.rows.filter((_, i) => !flags[i]); const old = plan.rows.filter((_, i) => flags[i]);
  const res = { ok: plan.clashes.length === 0, applied: false, planned: plan.rows.length, created: fresh.length, rewritten: force ? old.length : 0, kept: force ? 0 : old.length,
    counts: F.countRows(plan.rows), conflicts: plan.conflicts, clashes: plan.clashes, skipped: plan.skipped, read: sources.read, dir };
  if (!apply || !res.ok) return res;
  await pool(fresh, 8, (r) => DF.writeJson(rowFile(r.id, env), r, 1));
  if (force) await pool(old, 8, (r) => DF.updateJson(rowFile(r.id, env), (doc) => F.ordered({ ...r, createdAt: (doc && typeof doc.createdAt === 'string' && doc.createdAt) || r.createdAt }), null));
  await DF.flush();
  res.applied = true;
  const v = await verifyFeatures({ env, given });
  res.verify = { ok: v.ok, checked: v.checked, lost: v.lost, rows: v.rows };
  res.ok = res.verify.ok;
  return res;
}
/** Is every source entry held verbatim by a row? → { ok, checked, lost, rows } */
export async function verifyFeatures({ env = process.env, given = {} } = {}) {
  const sources = await readSources({ env, given });
  const rows = await listFeatures({}, { env });
  return { ...F.verifyImport(rows, sources), rows: rows.length, read: sources.read };
}

// ── CLI ──
function parse(argv) {
  const pos = []; const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('='); const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (['json', 'apply', 'force', 'verify', 'full'].includes(name)) { flags[name] = true; continue; }
    if (eq > 0) { flags[name] = a.slice(eq + 1); continue; }
    if (i + 1 >= argv.length) throw usage(`--${name} needs a value`);
    flags[name] = argv[i += 1];
  }
  return { pos, flags };
}
const FLAG_FIELD = { 'shipped-at': 'shippedAt' };
const cell = (v, n) => { const s = String(v ?? ''); return (s.length > n ? `${s.slice(0, n - 1)}…` : s).padEnd(n); };

async function main(argv) {
  const { pos, flags } = parse(argv);
  const [cmd, id] = pos;
  const out = (obj, text) => process.stdout.write(flags.json ? `${JSON.stringify(obj, null, 1)}\n` : `${text}\n`);
  if (cmd === 'list') {
    const filter = Object.fromEntries(['status', 'kind', 'area', 'category', 'module', 'plugin', 'app', 'build', 'source', 'parent', 'search'].filter((k) => flags[k] !== undefined).map((k) => [k, flags[k]]));
    if (filter.status && !F.STATUSES.includes(filter.status)) throw usage(`unknown status "${filter.status}" (${F.STATUSES.join(' | ')})`);
    let rows = await listFeatures(filter);
    const total = rows.length; const limit = Number(flags.limit);
    if (Number.isFinite(limit) && limit > 0) rows = rows.slice(0, Math.floor(limit));
    const shown = flags.full ? rows : rows.map(F.brief);
    return out({ ok: true, total, rows: shown }, [...rows.map((r) => `${cell(r.status, 11)} ${cell(r.kind, 7)} ${cell(r.id, 44)} ${cell(r.title, 70)}`), `${total} feature(s)${rows.length < total ? `, ${rows.length} shown` : ''}`].join('\n'));
  }
  if (cmd === 'get') {
    if (!id) throw usage(USAGE);
    const row = await getFeature(id);
    if (!row) { process.exitCode = 1; return out({ ok: false, error: `no feature "${id}"` }, `no feature "${id}"`); }
    return out({ ok: true, row }, JSON.stringify(row, null, 1));
  }
  if (cmd === 'set') {
    if (!id) throw usage(USAGE);
    const patch = {};
    for (const [k, v] of Object.entries(flags)) { if (['json', 'by'].includes(k)) continue; const f = FLAG_FIELD[k] || k; if (!F.SETTABLE.includes(f)) throw usage(`unknown field --${k} (fields: ${F.SETTABLE.join(', ')})`); patch[f] = v; }
    if (!Object.keys(patch).length) throw usage('set needs at least one --field value');
    let r;
    try { r = await setFeature(id, patch, { by: flags.by || process.env.AXF_ACTOR || 'cli' }); }
    catch (e) { if (typeof e.code === 'string' && (e.code.startsWith('invalid_') || e.code === 'missing_title')) throw usage(e.message); throw e; }
    await DF.flush();
    return out({ ok: true, created: r.created, row: F.brief(r.row) }, `${r.created ? 'added' : 'updated'} ${r.row.id}: ${r.row.status} · ${r.row.title}`);
  }
  if (cmd === 'import') {
    const given = { status: flags.status, tracker: flags.tracker, shipped: flags.shipped };
    if (flags.verify) {
      const v = await verifyFeatures({ given });
      if (!v.ok) process.exitCode = 1;
      return out({ ok: v.ok, ...v }, [`${v.rows} row(s), ${v.checked} source entr${v.checked === 1 ? 'y' : 'ies'} checked: ${v.ok ? 'nothing lost' : `${v.lost.length} NOT in the table`}`, ...v.lost.slice(0, 40).map((l) => `  lost  ${l.what}: ${l.why}`)].join('\n'));
    }
    const r = await importFeatures({ apply: !!flags.apply, force: !!flags.force, by: flags.by || 'import', given });
    if (!r.ok) process.exitCode = 1;
    const lines = [
      ...r.read.map((s) => `  ${s.found ? 'read   ' : 'missing'} ${s.what}: ${s.file}${s.count !== undefined ? ` (${s.count}${s.unreadable ? `, ${s.unreadable} unreadable` : ''})` : ''}`),
      `${r.planned} feature(s): ${Object.entries(r.counts.status).map(([k, n]) => `${k} ${n}`).join(', ')}`,
      `${r.applied ? 'created' : 'to create'} ${r.created} · ${r.applied ? 'rewritten' : 'to rewrite'} ${r.rewritten} · already there, left alone ${r.kept}`,
      ...(r.conflicts.length ? [`${r.conflicts.length} difference(s) between copies (the first copy's value is the row's; the other entry is kept on the row):`, ...r.conflicts.slice(0, 20).map((c) => `  ${c.id} ${c.field}: ${c.from} ${JSON.stringify(c.kept).slice(0, 60)} · ${c.otherFrom} ${JSON.stringify(c.other).slice(0, 60)}`)] : []),
      ...r.skipped.map((s) => `  skipped ${s.what}: ${s.why}`),
      ...(r.clashes.length ? [`REFUSED: ${r.clashes.length} build id(s) are also catalog feature ids: ${r.clashes.slice(0, 10).join(', ')}`] : []),
      ...(r.verify ? [`verify: ${r.verify.checked} source entries checked, ${r.verify.ok ? 'nothing lost' : `${r.verify.lost.length} NOT in the table`}`] : []),
      ...(!r.applied && r.ok ? ['nothing written (report only): add --apply'] : []),
      `rows: ${r.dir}`,
    ];
    return out(r, lines.join('\n'));
  }
  if (cmd === 'summary') {
    const rows = await listFeatures();
    const counts = F.countRows(rows); const areas = F.summaryOf(rows);
    return out({ ok: true, ...counts, areas }, [`${counts.total} feature(s): ${Object.entries(counts.status).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`,
      ...Object.entries(areas).map(([a, s]) => `${a.padEnd(12)} built ${String(s.built).padStart(3)}  partial ${String(s.partial).padStart(3)}  placeholder ${String(s.placeholder).padStart(3)}  planned ${String(s.planned).padStart(3)}   ${s.coverage}% built`)].join('\n'));
  }
  throw usage(USAGE);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = e.code === 2 ? 2 : 1;
  });
}
