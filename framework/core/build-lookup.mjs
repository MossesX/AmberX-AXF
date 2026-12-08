/**
 * build-lookup — the one lookup for a build by its id or its number (build-lookup@1).
 *
 * The builds table holds every build store profile (build-item@1, framework/cli/build-items.mjs): a row's key and its
 * `profile` column say which store profile it is stored in, and the build on it carries its own `profiles` list (the
 * older build-profile tag, `all` on nearly every build). A reader or a command that looks in one named profile only
 * cannot see a row that is stored in another one, although the row is in the table: Dec 8 2026, B-3522
 * (fix-forward-4ed51f192-1) showed as building in the summary, which reads the whole table, while build detail and
 * archive, which read the active store profile, answered that it does not exist. It sat in the store profile that was
 * active until Dec 4.
 *
 *   findBuild(idOrNumber)     reads the WHOLE table and finds the row by build id, alias, B-number, pending id or plan
 *                             ref, whatever profile it is stored in or tagged with → a found record, or null
 *   inProfile(row, profile)   is this row in that profile; a row tagged `all` is in every profile
 *
 * No IO here: the table is read by whoever owns it. framework/cli/builds-store.mjs registers the whole-table reader
 * (`setTable`) and gives the Node side `findBuild`, `withBuildStore` (run a command in the store profile that holds
 * the row) and the by-id reads built on this. A caller may also pass its own rows (`{ rows }`).
 *
 * A found record: { build, id, number, storeProfile, key, etag, tags, matched, inActive }
 *   storeProfile  the store profile the row is stored in ('' when the source has none: a plain builds@1 store)
 *   tags          every profile tag of the row: its store profile and the build's own `profiles`
 *   matched       which name answered: id | alias | number | pendingId | planRef
 *   inActive      the row is stored in the active store profile (or the source has no store profiles)
 */
const str = (v) => (typeof v === 'string' ? v : '');

/** The tag that means every profile. */
export const ALL_PROFILES = 'all';

/** The digits of a build number however it is written (`B-3522`, `b-3522`, `B3522`, `#3522`, `3522`), else null. */
export function numberOf(name) {
  const m = /^\s*(?:#|b-?)?(\d{1,9})\s*$/i.exec(typeof name === 'number' ? String(name) : str(name));
  return m ? Number(m[1]) : null;
}

/** The store profile a table key names (`builds/items/<profile>/b-<id>.json`), or ''. */
const profileOfKey = (key) => { const m = /(?:^|\/)items\/([^/]+)\/[^/]+$/.exec(str(key)); return m && m[1] !== '_store' ? m[1] : ''; };

/**
 * One source row in the one shape the lookup works on, or null when it carries no build. Takes a table item
 * ({ key, etag, data: { profile, build } }), a table row ({ profile, build }), a record made here, or a builds@1 record.
 */
export function entryOf(row) {
  if (!row || typeof row !== 'object') return null;
  if (row.build && typeof row.build === 'object' && 'storeProfile' in row) return row;
  const data = row.data && typeof row.data === 'object' ? row.data : null;
  const holder = data ?? (row.build && typeof row.build === 'object' && typeof row.build.id === 'string' ? row : null);
  const build = holder ? holder.build : row;
  if (!build || typeof build !== 'object' || !str(build.id)) return null;
  const key = str(row.key);
  return { build, storeProfile: holder ? str(holder.profile) || profileOfKey(key) : '', key, etag: str(row.etag) };
}

/** Every profile tag of a row: the store profile it is stored in, then the build's own `profiles` / `profile`. */
export function tagsOf(row) {
  const e = entryOf(row); if (!e) return [];
  const b = e.build;
  const own = [...(Array.isArray(b.profiles) ? b.profiles : []), b.profile].map(str).filter(Boolean);
  return [...new Set([e.storeProfile, ...own].filter(Boolean))];
}

/**
 * Is the row in `profile`? No profile named, or `all`, takes every row. A row that says where it is stored (a table
 * row) is in that store profile, and in every profile when that tag is `all`. A row that does not (a builds@1 record
 * on its own) goes by the build's own tags: `all` there is every profile too.
 *
 * The store profile wins when it is known because the build's own `all` tag is on nearly every build of every store
 * profile (the build profiles were folded into `all` on Nov 7 2026): read as "in every store profile" it would put the
 * whole table into each profile's lists.
 */
export function inProfile(row, profile) {
  const want = str(profile);
  if (!want || want === ALL_PROFILES) return true;
  const e = entryOf(row); if (!e) return false;
  if (e.storeProfile) return e.storeProfile === ALL_PROFILES || e.storeProfile === want;
  const tags = tagsOf(e);
  return tags.includes(ALL_PROFILES) || tags.includes(want);
}

const NAMES = [
  ['id', (b, n) => b.id === n],
  ['alias', (b, n) => !!b.alias && b.alias === n],
  ['number', (b, n, num) => num !== null && numberOf(b.number) === num && /^b-?\d/i.test(str(b.number))],
  ['pendingId', (b, n) => !!b.pendingId && b.pendingId === n],
  ['planRef', (b, n) => !!b.planRef && b.planRef === n],
];

/**
 * The row `name` answers to among `rows`, or null. Names are tried in order (id, alias, number, pending id, plan ref:
 * the order of builds-store-core findBuild, with the number added). When several rows answer to the same kind of name
 * (a row copied into another store profile), the one in the `active` store profile wins, then one that is not
 * deleted, then the one changed last.
 */
export function findIn(rows, name, { active = '' } = {}) {
  const n = typeof name === 'number' ? String(name) : str(name).trim();
  if (!n) return null;
  const list = (Array.isArray(rows) ? rows : []).map(entryOf).filter(Boolean);
  const num = numberOf(n);
  const stamp = (b) => str(b.updatedAt) || str(b.statusAt) || str(b.createdAt);
  const rank = (e) => [e.storeProfile === str(active) || !e.storeProfile ? 0 : 1, e.build.deleted ? 1 : 0];
  for (const [matched, test] of NAMES) {
    const hits = list.filter((e) => test(e.build, n, num));
    if (!hits.length) continue;
    hits.sort((a, b) => { const ra = rank(a); const rb = rank(b); return ra[0] - rb[0] || ra[1] - rb[1] || (stamp(a.build) < stamp(b.build) ? 1 : stamp(a.build) > stamp(b.build) ? -1 : 0); });
    const e = hits[0];
    return { build: e.build, id: e.build.id, number: str(e.build.number), storeProfile: e.storeProfile, key: e.key, etag: e.etag, tags: tagsOf(e), matched, inActive: !e.storeProfile || e.storeProfile === str(active), copies: hits.length };
  }
  return null;
}

let table = null;
/**
 * Name the reader of the whole builds table: () => rows, or () => { rows, active } (active = the active store
 * profile). framework/cli/builds-store.mjs does this when it loads; a test may name its own. → the reader before.
 */
export function setTable(reader) { const was = table; table = typeof reader === 'function' ? reader : null; return was; }

/**
 * Find a build by its id or number in the WHOLE builds table, whatever its profile tag is. `rows` (an array, or a
 * function giving one) replaces the registered reader. → a found record (see the header), or null.
 */
export function findBuild(idOrNumber, { rows = null, active = null } = {}) {
  let src = typeof rows === 'function' ? rows() : rows;
  if (src === null || src === undefined) {
    if (!table) throw new Error('build-lookup: no builds table to read (import framework/cli/builds-store.mjs, or pass { rows })');
    src = table();
  }
  const list = Array.isArray(src) ? src : src?.rows;
  return findIn(list, idOrNumber, { active: active ?? (Array.isArray(src) ? '' : str(src?.active)) });
}
