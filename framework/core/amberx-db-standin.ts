/**
 * For tests that run without a Postgres: the wall of amberx-db@1 around a stand-in that only knows the data
 * statements (`AMBERX_SQL`).
 *
 * It answers the wall's own statements (`AMBERX_WALL_SQL`, `wallOpen`) the way the installer's functions do, hands
 * out connections, and holds the same line Postgres holds: a data statement reaches the stand-in only through
 * `run` (one statement of `AMBERX_SQL` by name, for one owner) or on a connection inside a transaction that took an
 * owner's role, and the owner it names (its first parameter) must be that owner. Sent bare, it is refused.
 *
 * The file records (`filePut` … `grantsOf`, amberx-files@1) are kept here, an owner's apart from every other's, the way
 * each schema's own tables keep them; an uninstall backs them up and a restore puts them back.
 *
 * The real thing is tested against a real Postgres in `apps/devconsole/server/db-walls.test.ts`.
 *
 * Pure: no DOM, no React, no Node.
 */
import { AMBERX_SQL, AMBERX_WALL_SQL, DB_SCHEMA_VERSION, ownerSchema, type AmberxSql, type AmberxSqlClient } from './amberx-db';

type Rows = Array<Record<string, unknown>>;
type Answer = { rows?: Rows } | null | undefined;
export interface StandInWalls extends AmberxSql {
  connect(): Promise<AmberxSqlClient>;
  /** the owners that have a schema now */
  installed(): string[];
  /** connections handed out and not given back */
  open(): number;
}

const CALL_RE = /^SELECT j FROM "(ax_[a-z0-9_$]+)"\.amberx_do\(\$1, \$2, \$3, \$4, \$5\) AS j$/;
const OPEN_RE = /^BEGIN; SET LOCAL ROLE "(axr_\d+_\d+)"; SET LOCAL search_path = "(ax_[a-z0-9_$]+)"$/;

export function standInWalls(inner: { query(text: string, params?: unknown[]): Promise<Answer> }, o: { ready?: boolean } = {}): StandInWalls {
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
  /** one of the stores' statements by name, as `owner` and nobody else */
  const statement = async (owner: string, name: unknown, rest: unknown[]): Promise<Answer> => {
    if (FILE_SQL.has(String(name))) return { rows: (owners.has(owner) ? fileStatement(owner, String(name), rest) : []).map((j) => ({ j })) };
    const text = (AMBERX_SQL as Record<string, string>)[String(name)];
    if (!text) throw Object.assign(new Error(`"${String(name)}" is not a statement of the stores`), { code: '22023' });
    const count = (text.match(/\$\d/g) ?? []).reduce((n, p) => Math.max(n, Number(p.slice(1))), 0);
    if (/owner = \$1|VALUES \(\$1, /.test(text) && rest[0] !== owner) throw Object.assign(new Error(`new row violates check constraint: "${owner}" was asked to keep a row of "${String(rest[0])}"`), { code: '23514' });
    return { rows: ((await inner.query(text, rest.slice(0, count)))?.rows ?? []).map((j) => ({ j })) };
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
      case AMBERX_WALL_SQL.run: {
        const [, name, make, ...rest] = params;
        // a read for an owner with no schema finds nothing; here it is still asked of the stand-in, which a test may
        // have put data straight into
        if (!owners.has(owner) && make === true) add(owner);
        return statement(owner, name, rest);
      }
      case AMBERX_WALL_SQL.uninstall: {
        if (!owners.has(owner)) return { rows: [{ things: 0 }] };
        const things = Math.min((await rowsOf(AMBERX_SQL.settingsAll, [owner])).length, 1) + (await rowsOf(AMBERX_SQL.rowsOf, [owner])).length + (await rowsOf(AMBERX_SQL.docNames, [owner])).length + mine(files, owner).size;
        for (const clear of [AMBERX_SQL.settingsClear, AMBERX_SQL.rowsClear, AMBERX_SQL.docsClear]) await rowsOf(clear, [owner]);
        if (mine(files, owner).size) backups.set(owner, { files: mine(files, owner), grants: mine(grants, owner) });
        files.delete(owner);
        grants.delete(owner);
        owners.delete(owner);
        return { rows: [{ things }] };
      }
      case AMBERX_WALL_SQL.restore: {
        // only the file records come back here: the stand-in behind this one keeps no backup of the rest
        const b = backups.get(owner);
        if (!b) throw Object.assign(new Error(`there is no backup of "${owner}" to restore`), { code: '02000' });
        if (!owners.has(owner)) add(owner);
        if (mine(files, owner).size) throw Object.assign(new Error(`"${owner}" has data again`), { code: '55000' });
        files.set(owner, b.files);
        grants.set(owner, b.grants);
        backups.delete(owner);
        return { rows: [{ things: b.files.size }] };
      }
      default: {
        // an owner's own function, in its own schema: it runs as that owner and no other
        const call = CALL_RE.exec(text);
        if (call) {
          const hit = [...owners.entries()].find(([, n]) => n.schema === call[1]);
          if (!hit) throw Object.assign(new Error(`schema "${call[1]}" does not exist`), { code: '3F000' });
          return statement(hit[0], params[0], params.slice(1));
        }
        if (data.has(text)) throw Object.assign(new Error('permission denied: no role was taken for this statement'), { code: '42501' });
        throw new Error(`not a statement of the wall: ${text}`);
      }
    }
  };

  const connect = async (): Promise<AmberxSqlClient> => {
    out++;
    let under: string | null = null;
    let released = false;
    return {
      async query(text: string, params: unknown[] = []) {
        if (released) throw new Error('this connection was given back');
        const open = OPEN_RE.exec(text);
        if (open) {
          const hit = [...owners.entries()].find(([, n]) => n.role === open[1] && n.schema === open[2]);
          if (!hit) throw Object.assign(new Error(`role "${open[1]}" does not exist`), { code: '42704' });
          under = hit[0];
          return { rows: [] };
        }
        if (text === AMBERX_WALL_SQL.commit || text === AMBERX_WALL_SQL.rollback) { under = null; return { rows: [] }; }
        if (under === null) return asLogin(text, params);
        if (data.has(text) && text.includes('owner = $1') && params[0] !== under) throw Object.assign(new Error(`permission denied: "${under}" asked for "${String(params[0])}"`), { code: '42501' });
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
