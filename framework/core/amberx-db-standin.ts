/**
 * For tests that run without a Postgres: the wall of amberx-db@1 around a stand-in that only knows the data
 * statements (`AMBERX_SQL`).
 *
 * It answers the wall's own statements (`AMBERX_WALL_SQL`, `wallOpen`) the way the installer's functions do, hands
 * out connections, and holds the same line Postgres holds: a data statement reaches the stand-in only through
 * `run` (one statement of `AMBERX_SQL` by name, for one owner) or on a connection inside a transaction that took an
 * owner's role, and the owner it names (its first parameter) must be that owner. Sent bare, it is refused.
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

  const add = (owner: string) => { owners.set(owner, { schema: ownerSchema(owner), role: `axr_1_${++made}` }); };
  /** one of the stores' statements by name, as `owner` and nobody else */
  const statement = async (owner: string, name: unknown, rest: unknown[]): Promise<Answer> => {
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
        const things = Math.min((await rowsOf(AMBERX_SQL.settingsAll, [owner])).length, 1) + (await rowsOf(AMBERX_SQL.rowsOf, [owner])).length + (await rowsOf(AMBERX_SQL.docNames, [owner])).length;
        for (const clear of [AMBERX_SQL.settingsClear, AMBERX_SQL.rowsClear, AMBERX_SQL.docsClear]) await rowsOf(clear, [owner]);
        owners.delete(owner);
        return { rows: [{ things }] };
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
