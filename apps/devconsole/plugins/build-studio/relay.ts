/**
 * The hand-over relay (build-studio-handover@1): reads the old Build Studio and tells this one, through the shell.
 *
 * The plugin reaches nothing but its own tables, so something has to carry what the old Build Studio holds to it.
 * This is that carrier, and it is not part of the plugin's running code: it is run by hand or on a timer, on any
 * machine that reaches both consoles.
 *
 *   npx -y tsx relay.ts status  --to <this console>
 *   npx -y tsx relay.ts sync    --from <the old console> --to <this console>
 *   npx -y tsx relay.ts watch   --from … --to … [--every 60]      a reading every minute, so the copy stays fresh
 *   npx -y tsx relay.ts take    --from … --to … [--yes] [--why …]  one more reading, then the switch
 *   npx -y tsx relay.ts release --to … [--yes] [--why …]           hand the driver back; prints what was moved here
 *
 * From the old console it only reads (GET `state`, `archive`, `archive/<id>`, `test-log`, `test-log/<id>` of its
 * Build Studio): it never writes there. To this console it only runs Build Studio's commands (`POST api/shell/run`).
 * It keeps nothing: which archived rows and test runs are already here is asked of this console every time.
 *
 * Sign-in: the `Authorization` value for each side comes from the environment when the command is run
 * (BUILD_STUDIO_FROM_AUTH, BUILD_STUDIO_TO_AUTH); nothing is saved.
 */
import { PAGE_MAX } from './importer';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

/** The two doors the relay goes through. Tests hand in their own. */
export interface RelayIo {
  /** GET a path of the old Build Studio's read-only answers */
  get(path: string): Promise<Rec>;
  /** run a command of this console's shell */
  run(command: string, args?: Rec): Promise<Rec>;
  log?(line: string): void;
}

export const OLD_PATH = 'api/plugins/build-studio';
const LIST = 500;

async function pages(get: (offset: number) => Promise<{ rows: Rec[]; total: number }>): Promise<Rec[]> {
  const out: Rec[] = [];
  for (;;) {
    const page = await get(out.length);
    out.push(...page.rows);
    if (!page.rows.length || out.length >= page.total) return out;
  }
}

const must = (r: Rec, what: string): Rec => {
  if (!r || r.ok === false) throw new Error(`${what}: ${String(r?.message ?? r?.code ?? 'no answer')}`);
  return r;
};

/**
 * One full reading of the old Build Studio, sent to this one: the live plans and builds first, then only the
 * archived rows and test runs this one does not have yet (or that changed), a page at a time, then the list of every
 * archived id so copies of rows that are gone there are removed here.
 */
export async function sync(io: RelayIo): Promise<Rec> {
  const state = await io.get('state');
  if (!Array.isArray(state.items)) throw new Error('the old Build Studio did not answer with its plans');
  const live = must(await io.run('build-studio.driver.sync', { state, by: 'relay' }), 'reading the plans');

  const there = await pages(async (offset) => { const r = await io.get(`archive?limit=${LIST}&offset=${offset}`); return { rows: r.rows ?? [], total: Number(r.total) || 0 }; });
  const here = await pages(async (offset) => { const r = must(await io.run('build-studio.archive', { limit: LIST, offset }), 'listing the archive here'); return { rows: r.rows ?? [], total: Number(r.total) || 0 }; });
  const have = new Set(here.map((r) => String(r.id)));
  const missing = there.map((r) => String(r.id)).filter((id) => !have.has(id));
  let archived = 0;
  for (let i = 0; i < missing.length; i += PAGE_MAX) {
    const rows: Rec[] = [];
    for (const id of missing.slice(i, i + PAGE_MAX)) { const r = await io.get(`archive/${encodeURIComponent(id)}`); if (r.row) rows.push(r.row); }
    must(await io.run('build-studio.driver.sync', { archive: rows, by: 'relay' }), 'reading the archive');
    archived += rows.length;
  }
  const full = must(await io.run('build-studio.driver.sync', { archiveIds: there.map((r) => String(r.id)), by: 'relay' }), 'ending the archive reading');

  const runsThere: Rec[] = (await io.get(`test-log?limit=${LIST}`)).rows ?? [];
  const runsHere = new Map<string, string>(((must(await io.run('build-studio.test-log', { limit: LIST }), 'listing the test runs here').rows ?? []) as Rec[]).map((r) => [String(r.id), String(r.updatedAt ?? '')]));
  const stale = runsThere.filter((r) => runsHere.get(String(r.id)) !== String(r.updatedAt ?? ''));
  let runs = 0;
  for (let i = 0; i < stale.length; i += PAGE_MAX) {
    const rows: Rec[] = [];
    for (const r of stale.slice(i, i + PAGE_MAX)) { const one = await io.get(`test-log/${encodeURIComponent(String(r.id))}`); if (one.run) rows.push(one.run); }
    must(await io.run('build-studio.driver.sync', { testLog: rows, by: 'relay' }), 'reading the test runs');
    runs += rows.length;
  }
  const out = { plans: live.read?.plans ?? 0, building: live.read?.building ?? 0, queued: live.read?.queued ?? 0, archived, archiveRemoved: full.read?.archiveRemoved ?? 0, testRuns: runs, pipeline: state.pipeline?.state ?? 'unknown' };
  io.log?.(`read the old Build Studio: ${out.plans} plans and builds (${out.building} building, ${out.queued} queued), ${archived} archived rows new here, ${out.archiveRemoved} removed, ${runs} test runs; its pipeline is ${out.pipeline}`);
  return out;
}

/** One more reading, then the switch. Without `yes` it only says what would happen. */
export async function take(io: RelayIo, o: { yes?: boolean; by?: string; why?: string } = {}): Promise<Rec> {
  await sync(io);
  const r = await io.run('build-studio.driver.take', { confirm: o.yes === true, by: o.by ?? 'relay', why: o.why ?? '' });
  io.log?.(String(r.said ?? r.message ?? ''));
  return r;
}

/** Hand the driver back. The answer lists what was made or moved here, for the old one. */
export async function release(io: RelayIo, o: { yes?: boolean; by?: string; why?: string } = {}): Promise<Rec> {
  const r = await io.run('build-studio.driver.release', { confirm: o.yes === true, by: o.by ?? 'relay', why: o.why ?? '' });
  io.log?.(String(r.said ?? r.message ?? ''));
  for (const c of (r.export?.changed ?? []) as Rec[]) io.log?.(`  ${c.change}: ${c.title} (${c.status}) ${c.id}`);
  return r;
}

/** The two doors over HTTP. */
export function httpIo(from: string, to: string, env: Rec = {}, log: (line: string) => void = () => undefined): RelayIo {
  const base = (u: string) => u.replace(/\/+$/, '');
  const auth = (v: unknown): Rec => (typeof v === 'string' && v ? { authorization: v } : {});
  return {
    log,
    async get(path) {
      if (!from) throw new Error('say where the old console is: --from <url>');
      const res = await fetch(`${base(from)}/${OLD_PATH}/${path}`, { headers: { accept: 'application/json', ...auth(env.BUILD_STUDIO_FROM_AUTH) } });
      if (!res.ok) throw new Error(`the old console answered ${res.status} for ${path}`);
      return (await res.json()) as Rec;
    },
    async run(command, args = {}) {
      if (!to) throw new Error('say where this console is: --to <url>');
      const res = await fetch(`${base(to)}/api/shell/run`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...auth(env.BUILD_STUDIO_TO_AUTH) }, body: JSON.stringify({ command, args }) });
      const body = (await res.json().catch(() => null)) as Rec | null;
      if (!body) throw new Error(`this console answered ${res.status} for ${command}`);
      return body;
    },
  };
}

/** The command line. Returns the exit code. */
export async function main(argv: string[], env: Rec = {}, log: (line: string) => void = () => undefined): Promise<number> {
  const [verb = '', ...rest] = argv;
  const opt = (name: string): string => { const i = rest.indexOf(`--${name}`); return i >= 0 ? String(rest[i + 1] ?? '') : ''; };
  const io = httpIo(opt('from'), opt('to'), env, log);
  const o = { yes: rest.includes('--yes'), by: opt('by') || 'relay', why: opt('why') };
  try {
    if (verb === 'status') { log(String((await io.run('build-studio.driver')).said ?? '')); return 0; }
    if (verb === 'sync') { await sync(io); return 0; }
    if (verb === 'take') return (await take(io, o)).ok === false ? 1 : 0;
    if (verb === 'release') return (await release(io, o)).ok === false ? 1 : 0;
    if (verb === 'watch') {
      const every = Math.max(15, Number(opt('every')) || 60) * 1000;
      for (;;) {
        try { await sync(io); } catch (e) { log(`not read: ${e instanceof Error ? e.message : String(e)}`); }
        await new Promise((r) => setTimeout(r, every));
      }
    }
    log('relay.ts status | sync | watch | take | release   --from <the old console> --to <this console> [--every 60] [--yes] [--by name] [--why text]');
    return verb ? 2 : 0;
  } catch (e) {
    log(`failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

const proc: any = (globalThis as any).process;
if (proc?.argv?.[1] && /(?:^|[\\/])relay\.ts$/.test(String(proc.argv[1]))) {
  void main(proc.argv.slice(2), proc.env ?? {}, (line) => console.log(line)).then((code) => { proc.exitCode = code; });
}
