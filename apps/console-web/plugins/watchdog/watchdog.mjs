#!/usr/bin/env node
/**
 * watchdog.mjs — the Watchdog plugin's pass runner. It adds no schedule and no second watchdog: it exports WATCH, a
 * watch of the build watchdog that already runs on the VPS host every cron minute (build-watchdogs@1: the host loads
 * every plugin's watchdog.mjs that exports a WATCH and runs it in its one pass, with its one log, state and alerts).
 *
 * Stages of the pass (each runs every pass the watch is on and due):
 *   dead-line   nothing dead may hold the line: a failed or empty build gives up the active place, a `building` step
 *               with no live session is reset for the dispatcher to relaunch (./dead-line-pass.mjs, rules in ./rules/)
 *
 *   node apps/console-web/plugins/watchdog/watchdog.mjs run [--dry] [--by who] [--json]   one pass now
 *   … scan [--json]                  dry run: what the pass would clear now; nothing changes
 *   … status [--json]                the last pass: when, the active build, ghost steps, what is waiting
 *   … cleared [--limit n] [--json]   the cleared log, newest first
 *   … settings [--json]              the settings
 *   … set <key>=<value> …            change settings (enabled, deadHolderMinutes, ghostStepMinutes, alert; the full
 *                                    watchdog.deadLine.<key> names work too)
 *
 * A pass run inside the console container cannot see the host's tmux sessions or processes: the ghost-step half then
 * judges nothing (never "every step is dead") and says so; the host's cron pass is the one that clears ghosts.
 */
import { pathToFileURL } from 'node:url';
import { pluginData } from '../../../../framework/core/data-files.mjs';
import * as DL from './dead-line-pass.mjs';

export const STAGES = Object.freeze(['dead-line']);

/** The watch's settings as the host shows them (Settings, REST, MCP, the CLI and voice): `dead-line.<key>`. */
export const SETTINGS = Object.freeze({
  enabled: { type: 'boolean', default: DL.DEFAULTS.enabled, title: 'Dead line on: nothing dead may hold the line', key: DL.KEYS.enabled },
  intervalMin: { type: 'integer', min: 1, max: 60, default: 1, title: 'Run every (minutes)', key: 'watchdog.deadLine.intervalMin' },
  deadHolderMinutes: { type: 'integer', min: 0, max: 1440, default: DL.DEFAULTS.deadHolderMinutes, title: 'A failed or empty build gives up the active place after (minutes)', key: DL.KEYS.deadHolderMinutes },
  ghostStepMinutes: { type: 'integer', min: 0, max: 1440, default: DL.DEFAULTS.ghostStepMinutes, title: 'A building step with no live session is reset after (minutes)', key: DL.KEYS.ghostStepMinutes },
  alert: { type: 'boolean', default: DL.DEFAULTS.alert, title: 'Tell the phone each time something is cleared', key: DL.KEYS.alert },
});

const data = (env) => pluginData(DL.FOLDER, env);
const readDoc = async (env) => (await data(env).readJson(DL.FILES.settings, {})) ?? {};

export async function readSettings(env = process.env) {
  const doc = await readDoc(env);
  const s = DL.normSettings(doc);
  const every = Number(doc?.['watchdog.deadLine.intervalMin'] ?? doc?.values?.['watchdog.deadLine.intervalMin']);
  return { ...s, intervalMin: Number.isInteger(every) && every >= 1 && every <= 60 ? every : SETTINGS.intervalMin.default };
}

/** Change settings: short keys (enabled, deadHolderMinutes…) or the full watchdog.deadLine.<key> names. */
export async function writeSettings(patch = {}, { by = process.env.AXF_ACTOR || 'cli', env = process.env } = {}) {
  const doc = await readDoc(env);
  const into = doc.values && typeof doc.values === 'object' ? doc.values : doc;
  for (const [k, v] of Object.entries(patch ?? {})) {
    const short = k.replace(/^watchdog\.deadLine\./, '');
    const spec = SETTINGS[short];
    if (!spec) throw Object.assign(new Error(`no dead-line setting "${k}" (${Object.keys(SETTINGS).join(', ')})`), { code: 2 });
    let val = v;
    if (spec.type === 'boolean') {
      const t = String(v).toLowerCase();
      if (['on', 'true', '1', 'yes'].includes(t)) val = true; else if (['off', 'false', '0', 'no'].includes(t)) val = false;
      else throw Object.assign(new Error(`${short} is on or off`), { code: 2 });
    } else {
      val = Number(v);
      if (!Number.isInteger(val) || val < spec.min || val > spec.max) throw Object.assign(new Error(`${short} is a whole number from ${spec.min} to ${spec.max}`), { code: 2 });
    }
    into[spec.key] = val;
  }
  doc.setBy = String(by).slice(0, 80); doc.setAt = new Date().toISOString();
  await data(env).writeJson(DL.FILES.settings, doc);
  return readSettings(env);
}

const inConsole = (env) => env.AXF_WATCHDOG_IN_CONSOLE === '1';
const titleOf = (r) => (r.kind === 'ghost-step' ? `${r.buildId} ${r.stepId}: building with no live session` : `${r.buildId}: ${r.action === 'close-landed' ? 'already landed, held the active place' : 'failed, held the active place'}`);
/** One cleared row as the host's catch (watchdog-catch@1). `notified` set = this stage sent its own alert. */
export const catchOf = (r, alertOn = true) => ({
  at: r.at, watch: STAGES[0], build: r.buildId, title: titleOf(r), status: r.kind === 'ghost-step' ? 'building' : (r.status || ''),
  cause: r.kind === 'ghost-step' ? 'no live session' : (r.action === 'close-landed' ? 'no diff against main' : 'failed'),
  action: r.action, minutes: r.minutesDead ?? 0, ok: true, gaveUp: false, notified: r.notified || (alertOn ? '' : 'off'), note: `${r.reason}${r.note ? ` ${r.note}` : ''}`,
});

/** One pass of every stage. `deps` replaces the machine (tests); `dry` decides only. */
export async function pass({ env = process.env, now = Date.now(), by = DL.BY, dry = false, deps = null } = {}) {
  const res = await DL.runDeadLine({ env, now, by, dry, deps });
  return { $axf: 'watchdog-pass@1', at: res.at, by, stages: { 'dead-line': res } };
}

export const WATCH = Object.freeze({
  id: STAGES[0],
  label: 'Dead line',
  what: 'Nothing dead may hold the line: a failed build, or one whose branch has no diff against main, gives up the active place; a building step with no live session is reset and relaunched.',
  schema: SETTINGS,
  hostOnly: true,
  settings: (env = process.env) => readSettings(env),
  set: (patch, { by, env } = {}) => writeSettings(patch, { by, env }),
  async scan({ env = process.env, deps = null } = {}) {
    const r = await DL.runDeadLine({ env, dry: true, deps });
    return { at: r.at, watching: (r.holder ? 1 : 0) + r.ghosts.length, items: r.cleared.map((c) => catchOf(c)) };
  },
  async run({ env = process.env, by = DL.BY, deps = null, now = Date.now() } = {}) {
    const r = await DL.runDeadLine({ env, by, deps, now });
    // inside the console container the host's sessions are out of sight: that is said once here, not as an error each pass
    const blind = inConsole(env) ? r.unreadable.filter((u) => /tmux|claude process/i.test(u)) : [];
    return {
      at: r.at, watching: (r.holder ? 1 : 0) + r.ghosts.length + r.pending.length,
      catches: r.cleared.map((c) => catchOf(c, r.enabled)),
      skipped: blind.length ? [{ id: '', why: 'ghost steps are judged by the host pass (the console cannot see the host\'s sessions)' }] : [],
      errors: [...r.errors, ...r.unreadable.filter((u) => !blind.includes(u))],
    };
  },
});

/** The last pass as it was recorded, plus the settings now. */
export async function status({ env = process.env, now = Date.now() } = {}) {
  const st = (await data(env).readJson(DL.FILES.state, null)) ?? {};
  const s = await readSettings(env);
  const last = Date.parse(st.lastPassAt || '') || 0;
  return { $axf: DL.SCHEMA, ...s, lastPassAt: st.lastPassAt || '', lastHostPassAt: st.lastHostPassAt || '', ageMin: last ? Math.round((now - last) / 6000) / 10 : null,
    active: st.active ?? null, ghosts: st.ghosts ?? [], pending: st.pending ?? [], unreadable: st.unreadable ?? [], errors: st.errors ?? [], lastCleared: st.lastCleared || '', clearedCount: st.clearedCount ?? 0 };
}

// ------------------------------------------------------------------ CLI

function printRun(r) {
  console.log(`dead line ${r.at}: ${r.enabled ? 'on' : `off${r.off ? ` (${r.off})` : ''}`} · active ${r.holder ? `${r.holder.buildId} (${r.holder.status}${r.holder.dead ? ', dead' : ''})` : 'none'} · ${r.ghosts.length} ghost step(s) · ${r.cleared.length} cleared · ${r.alerts} alert(s)`);
  if (r.holder && r.holder.action === 'none') console.log(`  · ${r.holder.reason}`);
  for (const c of r.cleared) console.log(`  ${c.dry ? '·' : '✓'} ${c.kind} ${c.buildId}${c.stepId ? ` ${c.stepId}` : ''} → ${c.action}: ${c.reason}${c.note ? ` [${c.note}]` : ''}`);
  for (const p of r.pending) console.log(`  … waiting: ${p.kind} ${p.buildId}${p.stepId ? ` ${p.stepId}` : ''} since ${p.since}`);
  for (const u of r.unreadable) console.log(`  ! ${u}`);
  for (const e of r.errors) console.log(`  ✗ ${e}`);
}

export async function main(argv = process.argv.slice(2)) {
  const json = argv.includes('--json');
  const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const pos = argv.filter((a, i) => !a.startsWith('--') && !['--by', '--limit'].includes(argv[i - 1]));
  const [cmd = 'status', ...rest] = pos;
  const out = (o, print) => (json ? console.log(JSON.stringify(o, null, 1)) : print(o));
  if (cmd === 'run' || cmd === 'scan') {
    const r = (await pass({ dry: cmd === 'scan' || argv.includes('--dry'), by: opt('by') ?? (process.env.AXF_ACTOR || 'cli') })).stages['dead-line'];
    out(r, printRun); if (r.errors.length) process.exitCode = 1; return r;
  }
  if (cmd === 'status') {
    const s = await status();
    return out(s, () => {
      console.log(`dead line: ${s.enabled ? 'on' : 'off'} · dead holder after ${s.deadHolderMinutes} min · ghost step after ${s.ghostStepMinutes} min · last pass ${s.lastPassAt || 'never'}${s.ageMin != null ? ` (${s.ageMin} min ago)` : ''}`);
      console.log(`  active: ${s.active ? `${s.active.buildId}${s.active.dead ? ` (dead: ${s.active.reason})` : ''}` : 'none'} · ${s.ghosts.length} ghost step(s) · ${s.pending.length} waiting · ${s.clearedCount} cleared so far`);
      for (const u of s.unreadable) console.log(`  ! ${u}`);
    });
  }
  if (cmd === 'cleared') {
    const rows = await DL.readCleared({ limit: Number(opt('limit')) || 50 });
    return out({ $axf: 'watchdog-cleared-list@1', rows }, () => { for (const r of rows) console.log(`${r.at}  ${r.kind}  ${r.buildId}${r.stepId ? ` ${r.stepId}` : ''}  ${r.action}  ${r.reason}`); if (!rows.length) console.log('nothing cleared yet'); });
  }
  if (cmd === 'settings') { const s = await readSettings(); return out(s, () => { for (const [k, v] of Object.entries(s)) console.log(`${SETTINGS[k]?.key ?? k} = ${v}`); }); }
  if (cmd === 'set') {
    const patch = Object.fromEntries(rest.map((kv) => { const i = kv.indexOf('='); if (i < 1) throw Object.assign(new Error('set <key>=<value> …'), { code: 2 }); return [kv.slice(0, i), kv.slice(i + 1)]; }));
    const s = await writeSettings(patch);
    return out(s, () => { for (const [k, v] of Object.entries(s)) console.log(`${SETTINGS[k]?.key ?? k} = ${v}`); });
  }
  console.error('watchdog.mjs run [--dry] | scan | status | cleared [--limit n] | settings | set <key>=<value> …   (--json)');
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`watchdog: ${e.message}`); process.exitCode = e.code === 2 ? 2 : 1; });
}
