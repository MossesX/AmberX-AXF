#!/usr/bin/env node
/**
 * migrate-all-profile-rows — retag the open rows of the builds store that carry the profile tag 'all'.
 *
 * Build archive-build-detail-reach-rows-tagged (found Dec 8 2026): a row whose profile tag is 'all' was shown by the
 * pipeline summary and found by nothing else. This lists every such row that is still open (status not landed,
 * complete or archived) and, with --apply, gives each the target profile instead, with one journal note per row.
 *
 *   node framework/cli/migrate-all-profile-rows.mjs                  dry run (the default): the list, nothing written
 *   … --apply                                                        retag, one note per row, one journal line
 *   … --to <profile>                                                 the target (default: the active profile, below)
 *   … --allow-unlisted                                               retag even when the target is not a profile the
 *                                                                    readers of the tag know (see "The guard")
 *   … --build <id>                                                   the build this run is recorded under
 *   … --json                                                         the report as JSON
 *
 * The tag and the two "active profiles". A row's tag is the `profiles` list of its builds@1 record (build-profiles@1;
 * 'all' is the base profile every build gets unless a writer names another). Where the row is kept is a second thing:
 * its build store profile (build-store-profiles@1, the key `builds/items/<profile>/…`). The target is the active build
 * store profile when the store is on the one table, else the active build profile.
 *
 * The guard. Every list of builds (the orchestrator, its status table, the Builds page, the pending list) takes the
 * rows whose tag names the active build profile (builds-store-core.mjs buildsOf). A row retagged to a profile that is
 * not on the build-profiles@1 list drops out of all of them: it would be hidden, which is the fault this build
 * removes. So a target that is not on that list is refused: the rows are listed as held and nothing is written.
 * --allow-unlisted overrides it once the readers reach such a row.
 *
 * Rows kept in another build store profile than the active one are listed and left as they are: the builds store
 * writes the active profile's rows only, and a row is not given the tag of a store it is not in.
 *
 * Safe to run again: a retagged row no longer carries 'all', so a second run finds nothing to do. It never deletes or
 * moves a row or the table, and it changes nothing of a row but its tag, the tag's order key and the note.
 * Reads and writes go through the builds store (builds-store.mjs / build-items.mjs over data-store@1) and nowhere else;
 * the write holds the store lock.
 */
import { pathToFileURL } from 'node:url';
import * as store from './builds-store.mjs';
import * as items from './build-items.mjs';
import { activeProfile as activeBuildProfile, readProfiles as readBuildProfiles } from './persist.mjs';

export const BUILD_ID = 'archive-build-detail-reach-rows-tagged';
export const OLD_TAG = 'all';
/** A row at rest: never retagged. */
export const DONE = Object.freeze(['landed', 'complete', 'archived']);
const str = (v) => (typeof v === 'string' ? v : '');
const tagsOf = (b) => (Array.isArray(b?.profiles) ? b.profiles : b?.profile ? [b.profile] : []);
const line = (b, home = '') => ({ id: str(b.id), number: str(b.number), title: str(b.title).slice(0, 80), status: str(b.status), tags: [...tagsOf(b)], home, since: str(b.statusAt) || str(b.updatedAt) || str(b.createdAt) });

/** Is this row one the migration is about: tagged 'all', not deleted, not at rest? */
export const isOpenAll = (b) => !!b && !b.deleted && tagsOf(b).includes(OLD_TAG) && !DONE.includes(str(b.status));

/** The note a retagged row gets (also the reason in the journal line). */
export const noteText = (to, build = BUILD_ID) => `Profile tag "${OLD_TAG}" → "${to}" (build ${build}): a row tagged "${OLD_TAG}" was shown by the pipeline summary but could not be opened by build detail or acted on by archive, so open rows carry the active profile.`;

/**
 * Retag in place: 'all' leaves the row's tag list, `to` joins it, the row keeps its place (the order number moves to
 * the new tag's key), and one note says what happened. → true when the row changed.
 */
export function retag(b, to, { now = new Date().toISOString(), by = 'migrate-all-profile-rows', build = BUILD_ID } = {}) {
  if (!isOpenAll(b) || !to || to === OLD_TAG) return false;
  const order = b.order && typeof b.order === 'object' ? b.order : {};
  const place = Number.isFinite(order[to]) ? order[to] : Number.isFinite(order[OLD_TAG]) ? order[OLD_TAG] : 0;
  b.profiles = [...new Set(tagsOf(b).map((p) => (p === OLD_TAG ? to : p)))];
  b.order = { ...order, [to]: place }; delete b.order[OLD_TAG];
  if ('profile' in b && b.profile === OLD_TAG) b.profile = to;
  b.notes = [...(Array.isArray(b.notes) ? b.notes : []), { text: noteText(to, build), at: now, by }];
  b.updatedAt = now;
  return true;
}

/** The target and what the guard knows: the active profiles of both kinds and the build-profiles@1 list. */
export function context({ to = '' } = {}) {
  const table = store.tableOn();
  const storeProfile = table ? items.activeProfile() : '';
  const reg = readBuildProfiles();
  const buildProfile = activeBuildProfile()?.id ?? reg.active;
  return { table, storeProfile, buildProfile, known: reg.profiles.map((p) => p.id), target: to || storeProfile || buildProfile };
}

/** Every open row tagged 'all': the active store's own, and (on the one table) those kept in another store profile. */
export function scan(ctx) {
  const mine = store.readStoreNow().builds.filter(isOpenAll).map((b) => line(b, ctx.storeProfile));
  const elsewhere = [];
  if (ctx.table) {
    for (const p of items.readProfiles().doc.profiles.map((x) => x.id)) {
      if (p === ctx.storeProfile) continue;
      for (const i of items.snapshot({ profile: p }).items) if (isOpenAll(i.data?.build)) elsewhere.push(line(i.data.build, p));
    }
  }
  const byWhen = (a, b) => (a.since < b.since ? 1 : a.since > b.since ? -1 : a.id < b.id ? -1 : 1);
  return { mine: mine.sort(byWhen), elsewhere: elsewhere.sort(byWhen) };
}

/**
 * The migration. Dry run unless `apply`. `known` = the profiles the readers of the tag list (default: the
 * build-profiles@1 list); `allowUnlisted` skips that guard.
 * → { $axf, build, apply, target, storeProfile, buildProfile, known, found, retagged: [row], held: [row + why],
 *     left: [row + why], rev }
 */
export function migrate({ apply = false, to = '', known = null, allowUnlisted = false, build = BUILD_ID, by = 'migrate-all-profile-rows', now = new Date().toISOString() } = {}) {
  const ctx = context({ to });
  const list = known ?? ctx.known;
  const target = ctx.target;
  const out = { $axf: 'migrate-all-profile-rows@1', build, apply, at: now, target, storeProfile: ctx.storeProfile, buildProfile: ctx.buildProfile, known: list, found: 0, retagged: [], held: [], left: [], rev: null };
  const { mine, elsewhere } = scan(ctx);
  out.found = mine.length + elsewhere.length;
  out.left = elsewhere.map((r) => ({ ...r, why: `kept in build store profile "${r.home}", not the active one ("${ctx.storeProfile}"): not retagged to a store it is not in` }));
  const why = target === OLD_TAG ? `the active profile is "${OLD_TAG}" itself: nothing to retag`
    : !allowUnlisted && !list.includes(target) ? `"${target}" is not on the build-profiles@1 list (${list.join(', ') || 'empty'}): every builds list reads the rows tagged with the active build profile ("${ctx.buildProfile}"), so the retag would hide the row`
      : '';
  if (why) { out.held = mine.map((r) => ({ ...r, why })); return out; }
  if (!apply) { out.retagged = mine.map((r) => ({ ...r, to: target })); return out; }
  if (!mine.length) return out;
  const ids = new Set(mine.map((r) => r.id));
  const done = [];
  const r = store.withStoreLock(() => store.withStore((s) => {
    done.length = 0; // a conflict re-runs this on a fresh read
    for (const b of s.builds) if (ids.has(b.id)) { const before = line(b, ctx.storeProfile); if (retag(b, target, { now, by, build })) done.push({ ...before, to: target }); }
    return s;
  }, { by, action: 'migrate-all-profile-rows', note: `${noteText(target, build)} Rows: ${[...ids].join(', ')}`.slice(0, 1900) }));
  out.retagged = done; out.rev = r.rev ?? null;
  return out;
}

const row = (r) => `- ${r.number || '(no number)'} \`${r.id}\` · ${r.status} · tag ${JSON.stringify(r.tags)}${r.home ? ` · store ${r.home}` : ''}${r.since ? ` · since ${r.since}` : ''}${r.title ? ` · ${r.title}` : ''}`;
/** The report as text (what the CLI prints). */
export function reportText(o) {
  const L = [];
  L.push(`migrate-all-profile-rows (${o.apply ? 'apply' : 'dry run'}) · build ${o.build} · ${o.at}`);
  L.push(`target profile: ${o.target} · active build store profile: ${o.storeProfile || '(store not on the one table)'} · active build profile: ${o.buildProfile} · build profiles listed: ${o.known.join(', ')}`);
  L.push(`open rows tagged "${OLD_TAG}" (status not ${DONE.join(' / ')}): ${o.found}`);
  L.push('');
  L.push(`${o.apply ? 'Retagged' : 'Would retag'} "${OLD_TAG}" → "${o.target}": ${o.retagged.length}${o.apply && o.rev != null ? ` (store rev ${o.rev})` : ''}`);
  for (const r of o.retagged) L.push(row(r));
  if (o.held.length) { L.push('', `Held, not retagged: ${o.held.length}. Why: ${o.held[0].why}`); for (const r of o.held) L.push(row(r)); }
  if (o.left.length) {
    L.push('', `Left as they are (kept in another build store profile): ${o.left.length}`);
    for (const r of o.left) L.push(row(r));
  }
  if (!o.found) L.push('', 'Nothing to do.');
  return L.join('\n');
}

function main(argv) {
  const flag = (n) => argv.includes(n);
  const val = (n) => { const i = argv.indexOf(n); return i >= 0 ? str(argv[i + 1]) : ''; };
  const o = migrate({ apply: flag('--apply'), to: val('--to'), allowUnlisted: flag('--allow-unlisted'), build: val('--build') || BUILD_ID, by: process.env.AXF_ACTOR || 'migrate-all-profile-rows' });
  process.stdout.write(`${flag('--json') ? JSON.stringify(o, null, 1) : reportText(o)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); } catch (e) { process.stderr.write(`migrate-all-profile-rows: ${e.code ? `${e.code}: ` : ''}${e.message}\n`); process.exit(1); }
}
