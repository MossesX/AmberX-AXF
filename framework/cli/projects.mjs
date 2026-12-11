#!/usr/bin/env node
/**
 * projects — projects@1: separate workspaces, each with its own notes, to-dos, tasks, lists and plans.
 * Rules and changes: framework/plan/projects-core.mjs. Registry: framework/plan/projects.json in the hub's shared data
 * (/projects/<repo>/_data/…, axhub memory "data" area), the repo copy where there is no hub.
 *
 * The active pick is the registry's `active` (one switch, saved for everyone). The base project, AmberX AXF, keeps
 * every original path: everything from before projects is its, in place (`migrate` records it).
 * Plugins keep a project's data in `<data folder>/projects/<id>/` (projectDataDir; the base project: the folder itself).
 *
 *   node framework/cli/projects.mjs                       list (★ = active)
 *   node framework/cli/projects.mjs current               the active project
 *   node framework/cli/projects.mjs new "<name>" [--id x] [--description "…"] [--no-select]   an empty workspace
 *   node framework/cli/projects.mjs select <id|name>      make it the active project (saved for everyone)
 *   node framework/cli/projects.mjs rename <id> "<name>" [--description "…"]
 *   node framework/cli/projects.mjs archive <id> --confirm <id> | unarchive <id>
 *   node framework/cli/projects.mjs delete <id> --confirm <id>   off the list (data stays on disk)
 *   node framework/cli/projects.mjs migrate               record the base project (AmberX AXF); safe to run again
 *   node framework/cli/projects.mjs act '{"action":"create","name":"…"}'   any change (console server, MCP, voice)
 *   --json on any command prints one JSON line.
 *
 * Who: AXF_ACTOR (else "cli") is recorded as createdBy on new projects.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../plan/projects-core.mjs';
import { baseDataPath } from './persist.mjs';

export const { PROJECTS_REL, BASE_PROJECT, SCHEMA } = core;
const now = () => new Date().toISOString();

export const registryFile = () => baseDataPath(PROJECTS_REL);

/** The registry (base project always there). Never throws. */
export function readProjects() {
  let raw = null;
  try { raw = JSON.parse(readFileSync(registryFile(), 'utf8')); } catch { /* missing or damaged → base only */ }
  const reg = core.normalizeRegistry(raw);
  reg.activeId = typeof raw?.active === 'string' ? raw.active : '';
  return reg;
}

function save(reg) {
  const f = registryFile();
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  const out = core.registryOut(reg, now());
  if (reg.activeId) out.active = reg.activeId;
  writeFileSync(tmp, `${JSON.stringify(out, null, 1)}\n`);
  renameSync(tmp, f);
}

/** The project in force: the registry's `active` pick (the base project when none, or when it is archived or gone). */
export function activeProject(reg = readProjects()) {
  const p = reg.projects.find((x) => x.id === reg.activeId && x.status !== 'archived') ?? reg.projects.find((x) => x.base);
  return { ...p, active: true };
}

/** Where a plugin keeps the active (or given) project's data, given its own data folder. */
export function projectDataDir(baseDir, project = activeProject()) {
  return project.base ? baseDir : join(baseDir, core.PROJECTS_SUBDIR, project.id);
}

/** Registry + active flag (what the console, MCP and voice read). */
export async function state() {
  const reg = readProjects();
  const act = activeProject(reg);
  return {
    $axf: core.SCHEMA,
    active: act.id,
    activeProject: act,
    file: registryFile(),
    projects: reg.projects.map((p) => ({ ...p, active: p.id === act.id, counts: null })),
  };
}

/** One change. Returns { project, log, state }. */
export async function act(change) {
  const reg = readProjects();
  const ctx = { now: now(), by: process.env.AXF_ACTOR || 'cli', activeProfile: activeProject(reg).profile, profileIds: [] };
  const r = core.applyChange(reg, change, ctx);
  const log = [...r.log];
  // the change's `profile` part says which project becomes active (select, create + select, or back to the base on remove)
  const pc = r.profile;
  const byProfile = (id) => r.reg.projects.find((x) => x.profile === id)?.id ?? '';
  if (pc?.action === 'select' || (pc?.action === 'create' && pc.select)) r.reg.activeId = byProfile(pc.id);
  else if (pc?.action === 'remove' && pc.selectFirst) r.reg.activeId = byProfile(pc.selectFirst);
  r.reg.activeId = r.reg.activeId ?? reg.activeId;
  save(r.reg);
  return { project: r.project ? { ...r.project } : null, log, state: await state() };
}

/** Record the base project (idempotent). */
export async function migrate() {
  save(readProjects());
  const s = await state();
  const base = s.projects.find((p) => p.base);
  return { log: [`${base.name} (${base.id}) is the base project: every note, to-do, task, list and plan already kept in the plugins' own folders is its`], state: s };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const VALUED = ['--id', '--description', '--confirm', '--name'];
  const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.includes(args[i - 1])));
  const out = (v) => console.log(json ? JSON.stringify({ ok: true, ...v }) : v.text ?? JSON.stringify(v, null, 2));
  try {
    const cmd = pos[0] ?? 'list';
    if (cmd === 'list' || cmd === 'state') {
      const s = await state();
      out({ ...s, text: s.projects.map((p) => `${p.active ? '★' : ' '} ${p.id.padEnd(24)} ${p.name}${p.base ? ' (main)' : ''}${p.status === 'archived' ? ' [archived]' : ''}`).join('\n') });
    } else if (cmd === 'current') {
      const p = activeProject(); out({ project: p, text: `${p.name} (${p.id})` });
    } else if (cmd === 'migrate') {
      const r = await migrate(); out({ ...r, text: r.log.join('\n') });
    } else {
      let change;
      if (cmd === 'act') change = JSON.parse(pos[1] ?? flag('--json') ?? '{}');
      else if (cmd === 'new' || cmd === 'create') change = { action: 'create', name: pos[1], id: flag('--id'), description: flag('--description'), select: !args.includes('--no-select') };
      else if (cmd === 'select' || cmd === 'switch') change = { action: 'select', id: pos[1] };
      else if (cmd === 'rename') change = { action: 'update', id: pos[1], name: pos[2], description: flag('--description') };
      else if (cmd === 'archive' || cmd === 'unarchive' || cmd === 'delete') change = { action: cmd, id: pos[1], confirm: flag('--confirm') };
      else throw new Error(`unknown command ${cmd}`);
      const r = await act(change);
      out({ ...r, text: r.log.join('\n') });
    }
  } catch (e) {
    if (json) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(e.message);
    process.exit(1);
  }
}
