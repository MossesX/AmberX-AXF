/**
 * The stage the proof of the walls between users stands on: the real console, as its own process, on a real Postgres
 * 16 and the real file service, with nothing of the live console's in reach.
 *
 *   - Postgres 16: `AMBERX_WALLS_PG` (an admin address) or a throwaway container, with a fresh database set up the
 *     way the installer sets one up (`bootstrapSql`), then handed to the owner account the way the installer hands
 *     it (`amberx_admin.own()`), so the rows are Brett's own as on the live console
 *   - the file service: `services/amberx-files/server.ts` as its own process on a scratch folder
 *   - the console: `apps/devconsole/server/main.ts` as its own process, behind the sign-in wall
 *
 * Who is signed in is said the way axHub says it: the wall's signed headers, made here with the stage's own secret
 * (`signed`). `ask` is one HTTP request as somebody (or as nobody). The stage holds no stand-in for the console: every
 * answer comes from the process the installer would start.
 *
 * Used by `walls-proof.test.ts` (CI) and by `deploy/devconsole-walls.drill.ts` (the live run with a real hub sign-in).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapSql } from '../../../framework/core/amberx-db';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '../../..');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const freePort = (): Promise<number> => new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });

export type Role = 'admin' | 'user';
/** Somebody signed in on the hub: a username and the hub's role. `null` is nobody. */
export type Who = readonly [name: string, role: Role] | null;

export interface Answer { status: number; headers: Record<string, string>; text: string; data: Record<string, any> }

export interface WallsStage {
  /** the console's address (http, loopback) and the Host header it is asked under */
  base: string;
  host: string;
  /** the wall's secret (the stage's own; made for this run) */
  secret: string;
  /** the wall's headers for somebody, as axHub signs them now */
  signed(who: Who, o?: { at?: number; host?: string; uid?: string }): Record<string, string>;
  /** one request to the console as somebody; a body that is not a string is sent as JSON */
  ask(who: Who, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
  /** a command as somebody (`POST /api/shell/run`) */
  run(who: Who, command: string, args?: Record<string, unknown>): Promise<Answer>;
  /** what somebody said (`POST /api/shell/voice`) */
  say(who: Who, text: string): Promise<Answer>;
  /** rows straight from Postgres as its admin: what is really there, whoever asks */
  rows(text: string, params?: unknown[]): Promise<any[]>;
  /** the folder the file service keeps bytes in */
  filesRoot: string;
  /** the file service's own address (the internal network's, never offered outside) and its secret */
  filesUrl: string;
  filesSecret: string;
  /** stop the console and start it again (its memory is gone; what was saved is not) */
  restart(): Promise<void>;
  /** the last lines the console logged */
  consoleLog(): string;
  close(): Promise<void>;
}

export async function stage(o: { log?: (line: string) => void; keep?: boolean; /** extra environment for the console */ env?: Record<string, string>; /** leave the rows under the console's own id (a database nobody was handed) */ unowned?: boolean; mcpToken?: string } = {}): Promise<WallsStage> {
  const log = o.log ?? (() => undefined);
  const tag = randomBytes(4).toString('hex');
  const tmp = mkdtempSync(join(tmpdir(), 'axf-walls-'));
  const closers: Array<() => unknown> = [];
  const close = async () => { for (const c of closers.reverse()) { try { await c(); } catch { /* the rest is still closed */ } } if (!o.keep) rmSync(tmp, { recursive: true, force: true }); };
  try {
    const pg: any = await import('pg');
    const { Pool } = pg.default ?? pg;

    /* ---------------- Postgres 16 ---------------- */
    let adminUrl = String(process.env.AMBERX_WALLS_PG ?? '').trim();
    if (!adminUrl) {
      const port = await freePort();
      const container = `amberx-walls-${tag}`;
      const secret = randomBytes(12).toString('hex');
      const up = spawnSync('docker', ['run', '-d', '--rm', '--name', container, '-e', `POSTGRES_PASSWORD=${secret}`, '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine'], { encoding: 'utf8' });
      if (up.status !== 0) throw new Error(`no AMBERX_WALLS_PG and docker could not start Postgres: ${(up.stderr ?? '').trim().split('\n').pop()}`);
      closers.push(() => { spawnSync('docker', ['rm', '-f', container], { encoding: 'utf8' }); });
      adminUrl = `postgresql://postgres:${secret}@127.0.0.1:${port}/postgres`;
    }
    const at = (db: string, user?: string, password?: string) => { const u = new URL(adminUrl); u.pathname = `/${db}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };
    const root = new Pool({ connectionString: adminUrl, max: 2 });
    root.on('error', () => undefined);
    closers.push(() => root.end());
    for (let i = 0; ; i++) { try { await root.query('SELECT 1'); break; } catch (e) { if (i > 120) throw e; await sleep(500); } }
    const name = `walls_${tag}`;
    const login = `${name}_login`;
    const password = randomBytes(12).toString('hex');
    await root.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}'`);
    await root.query(`CREATE DATABASE ${name} OWNER ${login}`);
    await root.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
    const admin = new Pool({ connectionString: at(name), max: 2 });
    admin.on('error', () => undefined);
    closers.push(() => admin.end());
    await admin.query(bootstrapSql(login));
    log('a fresh Postgres 16 database with the walls is up');

    /* ---------------- the file service ---------------- */
    const filesRoot = join(tmp, 'files');
    mkdirSync(filesRoot);
    const filesSecret = randomBytes(24).toString('hex');
    const filesPort = await freePort();
    // what the processes say is kept here, in memory (the last 400 lines): the stage writes no log
    const said: string[] = [];
    const take = (d: Buffer) => { said.push(...String(d).split('\n').filter(Boolean)); if (said.length > 400) said.splice(0, said.length - 400); };
    const lastSaid = (n: number) => said.slice(-n);
    const procs: ChildProcess[] = [];
    const kill = async (p: ChildProcess | null) => {
      if (!p || p.exitCode !== null) return;
      try { process.kill(-p.pid!, 'SIGKILL'); } catch { p.kill('SIGKILL'); }
      for (let i = 0; i < 100 && p.exitCode === null; i++) await sleep(50);
    };
    const tsx = join(REPO, 'apps/devconsole/node_modules/.bin/tsx');
    const start = (file: string, env: Record<string, string>) => {
      const p = spawn(tsx, [join(REPO, file)], { cwd: REPO, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      p.stdout!.on('data', take); p.stderr!.on('data', take);
      procs.push(p);
      return p;
    };
    closers.push(async () => { for (const p of procs) await kill(p); });
    const filesProc = start('services/amberx-files/server.ts', { AMBERX_FILES_SECRET: filesSecret, AMBERX_FILES_ROOT: filesRoot, AMBERX_FILES_FLOOR_GB: '0', PORT: String(filesPort) });
    const filesUrl = `http://127.0.0.1:${filesPort}`;
    for (let i = 0; ; i++) {
      try { await fetch(`${filesUrl}/`, { signal: AbortSignal.timeout(2000) }); break; } catch { /* not up yet */ }
      if (filesProc.exitCode !== null) throw new Error(`the file service ended at its start: ${lastSaid(4).join(' | ')}`);
      if (i > 240) throw new Error('the file service did not answer in two minutes');
      await sleep(500);
    }
    log('the file service is up on a scratch folder');

    /* ---------------- the console ---------------- */
    const secret = randomBytes(24).toString('hex');
    const port = await freePort();
    const host = `127.0.0.1:${port}`;
    const base = `http://${host}`;
    const consoleEnv: Record<string, string> = {
      AMBERX_DATABASE_URL: at(name, login, password), AMBERX_WALL_SECRET: secret, AMBERX_TRUST_WALL: '1', AMBERX_SHA: 'walls-proof', PORT: String(port),
      AMBERX_FILES_URL: filesUrl, AMBERX_FILES_SECRET: filesSecret, ...(o.mcpToken ? { AMBERX_MCP_TOKEN: o.mcpToken } : {}), ...(o.env ?? {}),
    };
    const signed: WallsStage['signed'] = (who, x = {}) => {
      if (!who) return {};
      const ts = x.at ?? Math.floor(Date.now() / 1000);
      const [user, role] = who;
      const perms = role === 'admin' ? '*' : '';
      const forHost = (x.host ?? host).toLowerCase();
      const sig = x.uid === undefined
        ? `v1.${ts}.${createHmac('sha256', secret).update(['v1', ts, user, role, perms, forHost].join('|')).digest('hex')}`
        : `v2.${ts}.${createHmac('sha256', secret).update(['v2', ts, x.uid, user, role, perms, forHost].join('|')).digest('hex')}`;
      return { 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': perms, 'x-auth-sig': sig, ...(x.uid !== undefined ? { 'x-auth-uid': x.uid } : {}) };
    };
    const ask: WallsStage['ask'] = async (who, method, path, body, headers = {}) => {
      const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
      const res = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { accept: 'application/json', ...(text !== undefined ? { 'content-type': 'application/json' } : {}), ...signed(who), ...headers }, ...(text !== undefined ? { body: text } : {}), signal: AbortSignal.timeout(60_000) });
      const out = await res.text();
      let data: Record<string, any> = {};
      try { const v = JSON.parse(out); if (v && typeof v === 'object') data = v; } catch { /* not JSON */ }
      return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text: out, data };
    };
    let consoleProc: ChildProcess | null = null;
    const up = async () => {
      consoleProc = start('apps/devconsole/server/main.ts', consoleEnv);
      for (let i = 0; ; i++) {
        try { const h = await ask(null, 'GET', '/api/health'); if (h.data.ok === true && h.data.database === 'ready') return; } catch { /* not up yet */ }
        if (consoleProc.exitCode !== null) throw new Error(`the console ended at its start: ${lastSaid(6).join(' | ')}`);
        if (i > 360) throw new Error('the console did not answer in three minutes');
        await sleep(500);
      }
    };
    await up();
    if (!o.unowned) {
      // as the installer does at the swap: with the console stopped, everything it has is handed to the owner account
      await kill(consoleProc);
      await admin.query('SELECT amberx_admin.own()');
      await up();
    }
    log(`the console is up behind the sign-in wall${o.unowned ? '' : ', its rows handed to the owner account'}`);

    return {
      base, host, secret, signed, ask, filesRoot, filesUrl, filesSecret,
      run: (who, command, args = {}) => ask(who, 'POST', '/api/shell/run', { command, args }),
      say: (who, text) => ask(who, 'POST', '/api/shell/voice', { text }),
      rows: async (text, params = []) => (await admin.query(text, params)).rows,
      restart: async () => { await kill(consoleProc); await up(); },
      consoleLog: () => lastSaid(30).join('\n'),
      close,
    };
  } catch (e) { await close(); throw e; }
}
