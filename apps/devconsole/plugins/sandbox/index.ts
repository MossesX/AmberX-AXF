/**
 * The Sandbox plugin (amberx-plugin@1) of the Dev Console app.
 *
 * The sandbox is a second Dev Console at sandbox.amberxai.com: the same image, built from a test copy of the repo
 * (a clone on the VPS that can never push), with its own container, its own database and nothing else in common
 * with the live one. Whatever is tried in it touches nothing live.
 *
 * This plugin is how it is driven from inside either Dev Console, by a tap or by voice:
 *
 *   open     where the sandbox is, whether this Dev Console is the sandbox or the live one, what the test copy runs,
 *            and the reset waiting or last done
 *   where    is this the sandbox (asked of the host's `amberx.host` command)
 *   reset    ask for a fresh test copy (from the branch in its settings, or the one named): a row in its `requests`
 *            table on axHub. The VPS's 5-minute sandbox tick (`deploy/install-sandbox.sh --tick`) picks it up,
 *            makes the copy again from that branch and rebuilds the sandbox, then writes back what happened
 *   cancel   take back a reset nobody has started yet
 *   history  every reset asked, and what came of it
 *   clear    forget the finished ones
 *
 * It stores nothing by itself (its rows and settings are on axHub) and imports nothing: the contract's types only.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';

const SANDBOX_URL = 'https://sandbox.amberxai.com';
const TABLE = 'requests';
/** A branch the VPS may copy from: what git allows, minus anything a shell could read as more than a name. */
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const OPEN_STATES = Object.freeze(['asked', 'running']);

interface ResetRow { kind: 'reset'; branch: string; state: string; askedAt: string; from: string; note?: string; sha?: string; doneAt?: string }
interface Here { here: 'sandbox' | 'live' | 'unknown'; domain?: string; sha?: string }

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Which Dev Console this is, as its host says. A host without the command is "unknown", never an error. */
async function hereOf(ctx: PluginContext): Promise<Here> {
  const r = await ctx.run('amberx.host');
  if (!r.ok) return { here: 'unknown' };
  const sha = typeof r.sha === 'string' && r.sha ? r.sha.slice(0, 12) : undefined;
  const domain = typeof r.domain === 'string' && r.domain ? r.domain : undefined;
  return { here: r.sandbox === true ? 'sandbox' : 'live', ...(domain ? { domain } : {}), ...(sha ? { sha } : {}) };
}

/** Every reset row, oldest first (ids are zero-padded, so they sort in order). */
async function rowsOf(ctx: PluginContext): Promise<Array<ResetRow & { id: string }>> {
  const table = ctx.table(TABLE);
  const out: Array<ResetRow & { id: string }> = [];
  for (const id of [...(await table.rows())].sort()) {
    const row = (await table.get(id)) as Partial<ResetRow> | null;
    if (!row || typeof row !== 'object') continue;
    out.push({
      id, kind: 'reset', branch: String(row.branch ?? ''), state: String(row.state ?? 'asked'), askedAt: String(row.askedAt ?? ''),
      from: String(row.from ?? 'unknown'),
      ...(row.note ? { note: String(row.note) } : {}), ...(row.sha ? { sha: String(row.sha) } : {}), ...(row.doneAt ? { doneAt: String(row.doneAt) } : {}),
    });
  }
  return out;
}

const pendingOf = (rows: ReadonlyArray<ResetRow & { id: string }>) => rows.find((r) => OPEN_STATES.includes(r.state)) ?? null;
const lastDoneOf = (rows: ReadonlyArray<ResetRow & { id: string }>) => [...rows].reverse().find((r) => !OPEN_STATES.includes(r.state)) ?? null;

/** Forget the oldest finished rows beyond the number the settings keep. */
async function trim(ctx: PluginContext): Promise<number> {
  const keep = Math.max(1, Math.floor(Number(await ctx.settings.get('keep')) || 1));
  const done = (await rowsOf(ctx)).filter((r) => !OPEN_STATES.includes(r.state));
  const drop = done.slice(0, Math.max(0, done.length - keep));
  for (const r of drop) await ctx.table(TABLE).delete(r.id);
  return drop.length;
}

const open: PluginRun = async (_args, ctx) => {
  const [here, rows] = [await hereOf(ctx), await rowsOf(ctx)];
  return {
    screen: 'sandbox',
    url: SANDBOX_URL,
    ...here,
    branch: String(await ctx.settings.get('branch')),
    pending: pendingOf(rows),
    last: lastDoneOf(rows),
    note: here.here === 'sandbox'
      ? 'This is the sandbox: a test copy of the repo with its own database. Nothing done here touches anything live.'
      : `The sandbox is at ${SANDBOX_URL}: a test copy of the repo with its own database. Nothing done there touches anything live.`,
  };
};

const where: PluginRun = async (_args, ctx) => {
  const here = await hereOf(ctx);
  const said = here.here === 'sandbox' ? 'This is the sandbox.' : here.here === 'live' ? `This is the live Dev Console; the sandbox is at ${SANDBOX_URL}.` : 'This host does not say which Dev Console it is.';
  return { ...here, url: SANDBOX_URL, said };
};

const reset: PluginRun = async (args, ctx) => {
  const branch = String(args.branch ?? args.words ?? '').trim() || String(await ctx.settings.get('branch')).trim();
  if (!BRANCH_RE.test(branch) || branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock')) {
    throw fail('invalid', `"${branch}" is not a branch the sandbox can be copied from`);
  }
  const rows = await rowsOf(ctx);
  const pending = pendingOf(rows);
  if (pending) return { asked: false, pending, said: `A fresh sandbox from ${pending.branch} is already ${pending.state}.` };
  const next = rows.reduce((n, r) => Math.max(n, Number(r.id.slice(1)) || 0), 0) + 1;
  const id = `r${String(next).padStart(6, '0')}`;
  const here = await hereOf(ctx);
  const row: ResetRow = { kind: 'reset', branch, state: 'asked', askedAt: new Date().toISOString(), from: here.here };
  await ctx.table(TABLE).put(id, row);
  ctx.emit('reset.asked', { id, branch });
  await trim(ctx);
  return { asked: true, id, ...row, said: `A fresh sandbox from ${branch} is asked for; the VPS makes it within five minutes.` };
};

const cancel: PluginRun = async (_args, ctx) => {
  const pending = pendingOf(await rowsOf(ctx));
  if (!pending) throw fail('not_available', 'no sandbox reset is waiting');
  if (pending.state !== 'asked') throw fail('invalid', `the sandbox reset from ${pending.branch} has already started`);
  const { id, ...row } = pending;
  await ctx.table(TABLE).put(id, { ...row, state: 'cancelled', doneAt: new Date().toISOString() });
  ctx.emit('reset.cancelled', { id, branch: row.branch });
  return { cancelled: id, branch: row.branch };
};

const history: PluginRun = async (_args, ctx) => ({ resets: [...(await rowsOf(ctx))].reverse() });

const clear: PluginRun = async (_args, ctx) => {
  const done = (await rowsOf(ctx)).filter((r) => !OPEN_STATES.includes(r.state));
  for (const r of done) await ctx.table(TABLE).delete(r.id);
  return { cleared: done.length };
};

export const commands: PluginModule['commands'] = { open, where, reset, cancel, history, clear };
