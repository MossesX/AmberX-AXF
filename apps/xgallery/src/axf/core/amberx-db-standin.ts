/**
 * For tests that run without a Postgres: the wall of amberx-db@1 around a stand-in that only knows the data
 * statements (`AMBERX_SQL`).
 *
 * It answers the wall's own statements (`AMBERX_WALL_SQL`, `wallOpen`) the way the installer's functions do, hands
 * out connections, and holds the same line Postgres holds: a data statement reaches the stand-in only through
 * `run` (one statement of `AMBERX_SQL` by name, for one owner) or on a connection inside a transaction that took an
 * owner's role, and the owner it names (its first parameter) must be that owner. Sent bare, it is refused.
 *
 * It also holds the line between users the way row level security does in the real thing: every call names the user
 * it is asked for, a call that names nobody is refused, and what one user saved is never answered to another. The
 * console's own rows reach the stand-in behind this one under the owner's plain name (so a test can look at them
 * there); another user's reach it under `<owner>~<user id>`, a name no owner can have.
 *
 * The file records (`filePut` … `grantsOf`, amberx-files@1) are kept here, an owner's apart from every other's, the way
 * each schema's own tables keep them; an uninstall backs them up and a restore puts them back.
 *
 * The real thing is tested against a real Postgres in `apps/devconsole/server/db-walls.test.ts`.
 *
 * Pure: no DOM, no React, no Node.
 */
import { AMBERX_SQL, AMBERX_WALL_SQL, DB_CONSOLE_USER, DB_SCHEMA_VERSION, DB_USER_RE, ownerSchema, type AmberxSql, type AmberxSqlClient } from './amberx-db';

type Rows = Array<Record<string, unknown>>;
type Answer = { rows?: Rows } | null | undefined;
export interface StandInWalls extends AmberxSql {
  connect(): Promise<AmberxSqlClient>;
  /** the owners that have a schema now */
  installed(): string[];
  /** connections handed out and not given back */
  open(): number;
}

const CALL_RE = /^SELECT j FROM "(ax_[a-z0-9_$]+)"\.amberx_do\(\$1, \$2, \$3, \$4, \$5, \$6\) AS j$/;
const OPEN_RE = /^BEGIN; SET LOCAL amberx\.user_id = '([A-Za-z0-9_-]+)'; SET LOCAL ROLE "(axr_\d+_\d+)"; SET LOCAL search_path = "(ax_[a-z0-9_$]+)"$/;
/** where a user's rows of an owner are kept in the stand-in behind the walls */
export const standInKey = (owner: string, user: string): string => (user === DB_CONSOLE_USER ? owner : `${owner}~${user}`);

export function standInWalls(inner: { query(text: string, params?: unknown[]): Promise<Answer> }, o: {
  ready?: boolean;
  /** the owner account everything the console has was handed to (`amberx_admin.own()`), asked on every call; none = the console's own id */
  owner?: () => string | null | undefined;
} = {}): StandInWalls {
  const owners = new Map<string, { schema: string; role: string }>();
  let made = 0;
  let out = 0;
  const data = new Set<string>(Object.values(AMBERX_SQL));
  const namesRow = (n: { schema: string; role: string }) => ({ schema_name: n.schema, role_name: n.role });
  const rowsOf = async (text: string, params: unknown[]): Promise<Rows> => { try { return (await inner.query(text, params))?.rows ?? []; } catch { return []; } };

  /* the file records of each owner's schema (amberx_files, amberx_file_grants), and what an uninstall backed up */
  type Rec = Record<string, unknown>;
  const files = new Map<string, Map<string, Rec>>();
  const grants = new Map<string, Map<string, Rec>>();
  const backups = new Map<string, { files: Map<string, Rec>; grants: Map<string, Rec> }>();
  const mine = (m: Map<string, Map<string, Rec>>, owner: string) => m.get(owner) ?? m.set(owner, new Map()).get(owner)!;
  const FILE_SQL = new Set(['filePut', 'fileGet', 'filesAll', 'fileDelete', 'fileUsage', 'grantPut', 'grantGet', 'grantDelete', 'grantsOf']);
  const fileStatement = (owner: string, name: string, [a, b, c]: unknown[]): Rec[] => {
    const f = mine(files, owner);
    const g = mine(grants, owner);
    switch (name) {
      case 'filePut': {
        const r = JSON.parse(String(a)) as Rec;
        if (!/^[a-z0-9]{20,40}$/.test(String(r.id)) || !['uploading', 'ready', 'trashed'].includes(String(r.state)) || !(Number(r.size) >= 0)) throw Object.assign(new Error('new row violates a check constraint of amberx_files'), { code: '23514' });
        const was = f.get(String(r.id));
        f.set(String(r.id), { ...r, who: was ? was.who : r.who, created_at: was ? was.created_at : r.created_at ?? new Date().toISOString(), trashed_at: r.trashed_at ?? null });
        return [];
      }
      case 'fileGet': return f.has(String(a)) ? [{ ...f.get(String(a))! }] : [];
      case 'filesAll': return [...f.values()].sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)) || String(x.id).localeCompare(String(y.id))).map((r) => ({ ...r }));
      case 'fileDelete': {
        f.delete(String(a));
        for (const k of [...g.keys()]) if (g.get(k)!.file === a) g.delete(k);
        return [];
      }
      case 'fileUsage': {
        const by = new Map<string, { state: string; files: number; bytes: number }>();
        for (const r of f.values()) { const u = by.get(String(r.state)) ?? { state: String(r.state), files: 0, bytes: 0 }; u.files++; u.bytes += Number(r.size); by.set(u.state, u); }
        return [...by.values()];
      }
      case 'grantPut': {
        if (!f.has(String(a))) throw Object.assign(new Error('insert on amberx_file_grants violates its foreign key'), { code: '23503' });
        if (!g.has(`${a}\u0000${b}`)) g.set(`${a}\u0000${b}`, { file: a, grantee: b, who: c, at: new Date().toISOString() });
        return [];
      }
      case 'grantGet': return g.has(`${a}\u0000${b}`) ? [{ file: a }] : [];
      case 'grantDelete': g.delete(`${a}\u0000${b}`); return [];
      default: return [...g.values()].sort((x, y) => `${x.file} ${x.grantee}`.localeCompare(`${y.file} ${y.grantee}`)).map((r) => ({ ...r }));
    }
  };

  const add = (owner: string) => { owners.set(owner, { schema: ownerSchema(owner), role: `axr_1_${++made}` }); };
  /** the users that saved something under an owner */
  const users = new Map<string, Set<string>>();
  const usersOf = (owner: string) => users.get(owner) ?? users.set(owner, new Set()).get(owner)!;
  const userOf = (user: unknown): string => {
    if (typeof user !== 'string' || !DB_USER_RE.test(user)) throw Object.assign(new Error('nobody is asking, so there is nothing to read or save'), { code: '42501' });
    // the console's id is the other name of the owner account's rows: here they stay where they were, under the name
    return user === ownerId() ? DB_CONSOLE_USER : user;
  };
  const ownerId = (): string | null => { const id = o.owner?.(); return typeof id === 'string' && DB_USER_RE.test(id) && id !== DB_CONSOLE_USER ? id : null; };
  /** one of the stores' statements by name, as `owner` and nobody else, for `user` and nobody else */
  const statement = async (owner: string, name: unknown, userIn: unknown, rest: unknown[]): Promise<Answer> => {
    const user = userOf(userIn);
    const key = standInKey(owner, user);
    const text = (AMBERX_SQL as Record<string, string>)[String(name)];
    if (text && !/^SELECT\b/.test(text) && owners.has(owner)) usersOf(owner).add(user);
    if (FILE_SQL.has(String(name))) return { rows: (owners.has(owner) ? fileStatement(key, String(name), rest) : []).map((j) => ({ j })) };
    if (!text) throw Object.assign(new Error(`"${String(name)}" is not a statement of the stores`), { code: '22023' });
    const count = (text.match(/\$\d/g) ?? []).reduce((n, p) => Math.max(n, Number(p.slice(1))), 0);
    const named = /owner = \$1|VALUES \(\$1, /.test(text);
    if (named && rest[0] !== owner) throw Object.assign(new Error(`new row violates check constraint: "${owner}" was asked to keep a row of "${String(rest[0])}"`), { code: '23514' });
    return { rows: ((await inner.query(text, (named ? [key, ...rest.slice(1)] : rest).slice(0, count)))?.rows ?? []).map((j) => ({ j })) };
  };

  /** what the login may ask without a role: the installer's functions, and nothing of anybody's data */
  const asLogin = async (text: string, params: unknown[] = []): Promise<Answer> => {
    if (o.ready === false) throw Object.assign(new Error('schema "amberx_admin" does not exist'), { code: '3F000' });
    const owner = String(params[0] ?? '');
    switch (text) {
      case AMBERX_WALL_SQL.ready: return { rows: [{ version: DB_SCHEMA_VERSION }] };
      case AMBERX_WALL_SQL.expire: return { rows: [{ gone: 0 }] };
      case AMBERX_WALL_SQL.lookup: return { rows: owners.has(owner) ? [namesRow(owners.get(owner)!)] : [] };
      case AMBERX_WALL_SQL.install: {
        if (!owners.has(owner)) add(owner);
        return { rows: [namesRow(owners.get(owner)!)] };
      }
      case AMBERX_WALL_SQL.installed: return { rows: [...owners.keys()].map((x) => ({ owner: x })) };
      case AMBERX_WALL_SQL.users: return { rows: [...(users.get(owner) ?? [])].map((u) => (u === DB_CONSOLE_USER ? ownerId() ?? u : u)).sort().map((user_id) => ({ user_id })) };
      case AMBERX_WALL_SQL.console: return { rows: [{ id: ownerId() ?? DB_CONSOLE_USER }] };
      case AMBERX_WALL_SQL.owned: return { rows: [{ owner: ownerId() ? { account: ownerId(), at: '', rows: 0 } : null }] };
      case AMBERX_WALL_SQL.unwalled: return { rows: [] };
      case AMBERX_WALL_SQL.run: {
        const [, name, make, user, ...rest] = params;
        // a read for an owner with no schema finds nothing; here it is still asked of the stand-in, which a test may
        // have put data straight into
        if (!owners.has(owner) && make === true) add(owner);
        return statement(owner, name, user, rest);
      }
      case AMBERX_WALL_SQL.uninstall: {
        const user = userOf(params[1]);
        if (!owners.has(owner)) return { rows: [{ things: 0, dropped: false }] };
        const key = standInKey(owner, user);
        // the schema goes only with the console's own uninstall, and only when nobody else has anything in it
        const whole = user === DB_CONSOLE_USER && ![...usersOf(owner)].some((u) => u !== user);
        const f = mine(files, key);
        const kept = whole ? 0 : [...f.values()].filter((r) => r.state !== 'trashed').length;
        const things = Math.min((await rowsOf(AMBERX_SQL.settingsAll, [key])).length, 1) + (await rowsOf(AMBERX_SQL.rowsOf, [key])).length + (await rowsOf(AMBERX_SQL.docNames, [key])).length + (whole ? f.size : kept);
        for (const clear of [AMBERX_SQL.settingsClear, AMBERX_SQL.rowsClear, AMBERX_SQL.docsClear]) await rowsOf(clear, [key]);
        usersOf(owner).delete(user);
        if (whole) {
          if (f.size) backups.set(key, { files: f, grants: mine(grants, key) });
          files.delete(key);
          grants.delete(key);
          owners.delete(owner);
          users.delete(owner);
        } else {
          // the schema stays: this user's files go to its trash, marked so a restore brings them back
          for (const r of f.values()) if (r.state !== 'trashed') Object.assign(r, { meta: { ...(r.meta as Rec ?? {}), uninstalled: r.state }, state: 'trashed', trashed_at: new Date().toISOString() });
          if (kept) backups.set(key, { files: new Map(), grants: new Map() });
        }
        return { rows: [{ things, dropped: whole }] };
      }
      case AMBERX_WALL_SQL.restore: {
        // only the file records come back here: the stand-in behind this one keeps no backup of the rest
        const user = userOf(params[1]);
        const key = standInKey(owner, user);
        const b = backups.get(key);
        if (!b) throw Object.assign(new Error(`there is no backup of "${owner}" to restore`), { code: '02000' });
        if (!owners.has(owner)) add(owner);
        const f = mine(files, key);
        const trashed = [...f.values()].filter((r) => typeof (r.meta as Rec | undefined)?.uninstalled === 'string');
        const whole = trashed.length === 0 && b.files.size > 0;
        if (whole) {
          if (f.size) throw Object.assign(new Error(`"${owner}" has data again`), { code: '55000' });
          files.set(key, b.files);
          grants.set(key, b.grants);
        } else {
          for (const r of trashed) { const { uninstalled, ...meta } = r.meta as Rec; Object.assign(r, { state: uninstalled, trashed_at: null, meta }); }
        }
        if (b.files.size || trashed.length) usersOf(owner).add(user);
        backups.delete(key);
        return { rows: [{ things: whole ? b.files.size : trashed.length, whole }] };
      }
      default: {
        // an owner's own function, in its own schema: it runs as that owner and no other
        const call = CALL_RE.exec(text);
        if (call) {
          const hit = [...owners.entries()].find(([, n]) => n.schema === call[1]);
          if (!hit) throw Object.assign(new Error(`schema "${call[1]}" does not exist`), { code: '3F000' });
          return statement(hit[0], params[0], params[1], params.slice(2));
        }
        if (data.has(text)) throw Object.assign(new Error('permission denied: no role was taken for this statement'), { code: '42501' });
        throw new Error(`not a statement of the wall: ${text}`);
      }
    }
  };

  const connect = async (): Promise<AmberxSqlClient> => {
    out++;
    let under: string | null = null;
    let asking = DB_CONSOLE_USER;
    let released = false;
    return {
      async query(text: string, params: unknown[] = []) {
        if (released) throw new Error('this connection was given back');
        const open = OPEN_RE.exec(text);
        if (open) {
          const hit = [...owners.entries()].find(([, n]) => n.role === open[2] && n.schema === open[3]);
          if (!hit) throw Object.assign(new Error(`role "${open[2]}" does not exist`), { code: '42704' });
          under = hit[0];
          asking = userOf(open[1]);
          return { rows: [] };
        }
        if (text === AMBERX_WALL_SQL.commit || text === AMBERX_WALL_SQL.rollback) { under = null; return { rows: [] }; }
        if (under === null) return asLogin(text, params);
        if (data.has(text) && text.includes('owner = $1')) {
          if (params[0] !== under) throw Object.assign(new Error(`permission denied: "${under}" asked for "${String(params[0])}"`), { code: '42501' });
          return inner.query(text, [standInKey(under, asking), ...params.slice(1)]);
        }
        return inner.query(text, params);
      },
      release() { if (!released) { released = true; out--; } if (under !== null) throw new Error('a connection went back to the pool with a role still taken'); },
    };
  };

  return { query: asLogin, connect, installed: () => [...owners.keys()].sort(), open: () => out };
}

/**
 * The plainest stand-in behind the walls: settings, rows and docs kept in memory, answering the data statements of
 * `AMBERX_SQL` and no other. For tests that need a database that works and do not look inside it.
 */
export function standInData(): { query(text: string, params?: unknown[]): Promise<Answer> } {
  const maps = { settings: new Map<string, unknown>(), rows: new Map<string, unknown>(), docs: new Map<string, unknown>() };
  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const k = (...parts: unknown[]) => parts.map(String).join('\u0000');
  const cut = (key: string) => key.split('\u0000');
  const of = (m: Map<string, unknown>, owner: unknown) => [...m.keys()].filter((x) => cut(x)[0] === owner).sort();
  const clear = (m: Map<string, unknown>, owner: unknown) => { for (const x of of(m, owner)) m.delete(x); };
  return {
    async query(text: string, params: unknown[] = []) {
      const name = names.get(text);
      const [owner, a, b, c] = params;
      const { settings, rows, docs } = maps;
      let out: Rows = [];
      switch (name) {
        case 'settingsAll': out = of(settings, owner).map((x) => ({ key: cut(x)[1], value: settings.get(x) })); break;
        case 'settingGet': out = settings.has(k(owner, a)) ? [{ value: settings.get(k(owner, a)) }] : []; break;
        case 'settingSet': settings.set(k(owner, a), JSON.parse(String(b))); break;
        case 'settingDelete': settings.delete(k(owner, a)); break;
        case 'settingsReplace': { const next = JSON.parse(String(a)) as Record<string, unknown>; clear(settings, owner); for (const [key, v] of Object.entries(next)) settings.set(k(owner, key), v); break; }
        case 'settingsClear': clear(settings, owner); break;
        case 'rowGet': out = rows.has(k(owner, a, b)) ? [{ data: rows.get(k(owner, a, b)) }] : []; break;
        case 'rowPut': rows.set(k(owner, a, b), JSON.parse(String(c))); break;
        case 'rowDelete': rows.delete(k(owner, a, b)); break;
        case 'rowIds': out = of(rows, owner).filter((x) => cut(x)[1] === a).map((x) => ({ id: cut(x)[2] })); break;
        case 'rowsOf': out = of(rows, owner).map((x) => ({ tbl: cut(x)[1], id: cut(x)[2] })); break;
        case 'rowsClear': clear(rows, owner); break;
        case 'docGet': out = docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : []; break;
        case 'docPut': docs.set(k(owner, a), JSON.parse(String(b))); break;
        case 'docDelete': docs.delete(k(owner, a)); break;
        case 'docNames': out = of(docs, owner).map((x) => ({ name: cut(x)[1] })); break;
        case 'docsClear': clear(docs, owner); break;
        default: throw new Error(`the stand-in does not know ${name ?? text}`);
      }
      return { rows: out };
    },
  };
}
