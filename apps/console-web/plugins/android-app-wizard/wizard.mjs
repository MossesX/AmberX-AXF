#!/usr/bin/env node
/**
 * Android App Wizard, command line (android-wizard@1).
 *
 * Every wizard step from a terminal, a script or an agent: make a project, pick the boilerplate, the template and the
 * features, describe the app in plain English (AI), edit the app shell, generate the Android project, build the APK
 * and download it.
 *
 *   wizard new <name> [--package com.x.y] [--boilerplate id] [--template id] [--feature id]…
 *   wizard list | show <project> | delete <project> --yes
 *   wizard catalog [boilerplates|templates|features] [--search text]
 *   wizard set-boilerplate <project> <boilerplate>
 *   wizard set-template <project> <template>
 *   wizard feature add <project> <feature> [key=value]…
 *   wizard feature remove <project> <feature>
 *   wizard feature config <project> <feature> key=value…
 *   wizard describe <project|-> "<what the app should do>" [--apply]
 *   wizard shell show <project> [part]
 *   wizard shell set <project> <part> <json | @file | ->
 *   wizard shell reset <project> [part|all] --yes
 *   wizard generate <project> [--out <dir>] [--dry-run] [--force]
 *   wizard build <project>
 *   wizard status <project>
 *   wizard download <project> [--out <file.apk>]
 *
 * Where it runs. With AXF_TOKEN set it talks to the plugin routes on the console (AXF_CONSOLE_URL, default
 * https://console.amberxai.com) at /api/plugins/android-app-wizard/. Without a token, with --local, or when the
 * console cannot be reached (and --remote was not given) it works locally: projects are kept as files in
 * AXF_WIZARD_HOME (default ~/.axf/android-app-wizard), the catalog and the generator are gen/generate.mjs next to this
 * file, shell defaults come from gen/shell.mjs. Building, build status, download and AI need the console.
 * `generate --out <dir>` always generates locally into that folder (the project is read from wherever it lives).
 *
 * Shell parts: appMenu, navMenu, toolbars, dataViews, settings, animations. Destructive commands (delete, shell
 * reset) need --yes. Every command takes --json for machine-readable output ({ok, …}; a refusal is {ok: false, code,
 * message}). Exit codes: 0 done, 1 refused or failed, 2 bad usage.
 */
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTRACT = 'android-wizard@1';
const ROUTE_BASE = '/api/plugins/android-app-wizard';
const DEFAULT_CONSOLE = 'https://console.amberxai.com';
const SHELL_PARTS = ['appMenu', 'navMenu', 'toolbars', 'dataViews', 'settings', 'animations'];
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_JSON_BYTES = 256 * 1024;

const BOOL_FLAGS = new Set(['json', 'help', 'local', 'remote', 'yes', 'apply', 'dry-run', 'force']);
const LIST_FLAGS = new Set(['feature']);

// ───────────────────────────────────────────────────────────────── errors and output

class WizardError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}
const refuse = (code, message, extra) => { throw new WizardError(code, message, extra); };
const usage = (message) => refuse('usage', message);

function parseArgs(argv) {
  const pos = [];
  const flags = { feature: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a === '-h') { flags.help = true; continue; }
    if (!a.startsWith('--') || a === '-') { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (BOOL_FLAGS.has(key)) { flags[key] = true; continue; }
    const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined) usage(`--${key} needs a value`);
    if (LIST_FLAGS.has(key)) flags[key].push(value);
    else flags[key] = value;
  }
  return { pos, flags };
}

// ───────────────────────────────────────────────────────────────── values

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';

function checkId(value, what) {
  if (typeof value !== 'string' || !ID_RE.test(value)) usage(`${what}: "${value ?? ''}" is not an id (letters, digits, . _ -; up to 64)`);
  return value;
}

/** "key=value": the value is JSON when it parses (true, 5, [1,2], "x"), plain text otherwise. */
function parseConfigPairs(pairs) {
  const out = {};
  for (const p of pairs) {
    const eq = p.indexOf('=');
    if (eq < 1) usage(`config "${p}" must be key=value`);
    const key = p.slice(0, eq);
    if (!/^[A-Za-z_]\w{0,63}$/.test(key)) usage(`config key "${key}" is not a valid name`);
    const raw = p.slice(eq + 1);
    try { out[key] = JSON.parse(raw); } catch { out[key] = raw; }
  }
  return out;
}

function readJsonArg(arg, what) {
  if (arg === undefined) usage(`${what}: give JSON, @file or - (stdin)`);
  let text;
  if (arg === '-') text = readFileSync(0, 'utf8');
  else if (arg.startsWith('@')) {
    const path = resolve(arg.slice(1));
    if (!existsSync(path)) usage(`${what}: ${path} does not exist`);
    text = readFileSync(path, 'utf8');
  } else text = arg;
  if (Buffer.byteLength(text) > MAX_JSON_BYTES) usage(`${what}: larger than ${MAX_JSON_BYTES / 1024} KB`);
  try { return JSON.parse(text); } catch (e) { return usage(`${what}: not valid JSON (${e.message})`); }
}

function packageFor(name) {
  const words = slug(name).split('-').filter((w) => /^[a-z]/.test(w));
  return `com.example.${words.join('') || 'app'}`.slice(0, 150);
}

// ───────────────────────────────────────────────────────────────── console transport

function consoleTarget(flags) {
  const url = (flags.console || process.env.AXF_CONSOLE_URL || DEFAULT_CONSOLE).replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) usage(`console URL "${url}" must start with http:// or https://`);
  return { url, token: process.env.AXF_TOKEN || '' };
}

class Remote {
  constructor({ url, token }) { this.url = url; this.token = token; this.kind = 'console'; }

  async request(method, path, body, { raw = false } = {}) {
    const headers = { authorization: `Bearer ${this.token}`, accept: raw ? '*/*' : 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(`${this.url}${ROUTE_BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(raw ? 600_000 : 120_000) });
    } catch (e) {
      throw new WizardError('unreachable', `Can't reach the console at ${this.url} (${e?.cause?.code || e?.cause?.errors?.[0]?.code || e?.cause?.message || e?.message || e}).`);
    }
    if (raw && res.ok) return res;
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, code: `http_${res.status}`, message: text.slice(0, 300) || res.statusText }; }
    if (!res.ok || data.ok === false) {
      const code = data.code || (res.status === 401 || res.status === 403 ? 'unauthorized' : res.status === 404 && !data.message ? 'not_installed' : `http_${res.status}`);
      const message = data.message || data.detail?.message || (typeof data.detail === 'string' ? data.detail : '') || `${method} ${path} answered ${res.status}`;
      throw new WizardError(code, message, data.errors ? { errors: data.errors } : {});
    }
    return data;
  }

  catalog() { return this.request('GET', '/catalog'); }
  list() { return this.request('GET', '/projects').then((r) => r.projects ?? []); }
  get(id) { return this.request('GET', `/projects/${encodeURIComponent(id)}`).then((r) => r.project); }
  create(project) { return this.request('POST', '/projects', { project }).then((r) => r.project); }
  update(project) { return this.request('PUT', `/projects/${encodeURIComponent(project.id)}`, { project, ifUpdatedAt: project.updatedAt }).then((r) => r.project); }
  delete(id) { return this.request('DELETE', `/projects/${encodeURIComponent(id)}?confirm=true`, { confirm: true }); }
  aiMap(prompt, id, apply) { return this.request('POST', '/ai-map', { prompt, ...(id ? { id, apply } : {}) }); }
  generate(id, dryRun) { return this.request('POST', '/generate', { id, ...(dryRun ? { dryRun: true } : {}) }); }
  build(id) { return this.request('POST', '/build', { id }); }
  status(id) { return this.request('GET', `/build-status?id=${encodeURIComponent(id)}`); }
  download(id) { return this.request('GET', `/download?id=${encodeURIComponent(id)}`, undefined, { raw: true }); }
  shellDefaults(boilerplate, features) { return this.request('GET', `/shell/defaults?boilerplate=${encodeURIComponent(boilerplate)}&features=${encodeURIComponent(features.join(','))}`).then((r) => r.shell); }
  saveShell(id, parts) { return this.request('PUT', `/projects/${encodeURIComponent(id)}/shell`, { shell: parts }).then((r) => r.project); }
  resetShell(id, part) { return this.request('POST', `/projects/${encodeURIComponent(id)}/shell/reset`, { part, confirm: true }).then((r) => r.project); }
}

// ───────────────────────────────────────────────────────────────── local fallback

const needsConsole = (what) => refuse('needs_console', `${what} needs the console: set AXF_TOKEN (and AXF_CONSOLE_URL), or run it from the wizard in the console.`);

async function importOptional(rel) {
  const path = join(HERE, rel);
  if (!existsSync(path)) return null;
  return import(pathToFileURL(path).href);
}

class Local {
  constructor(home) {
    this.kind = 'local';
    this.home = resolve(home);
    this.projectsDir = join(this.home, 'projects');
    this.generatedDir = join(this.home, 'generated');
    this._catalog = undefined;
  }

  async generator() {
    const gen = await importOptional('gen/generate.mjs');
    if (!gen) refuse('not_installed', 'The generator (gen/generate.mjs) is not installed next to this CLI.');
    return gen;
  }

  async loadCatalog() {
    if (this._catalog === undefined) {
      const gen = await importOptional('gen/generate.mjs');
      this._catalog = gen?.loadCatalog ? gen.loadCatalog(HERE) : null;
    }
    return this._catalog;
  }

  async catalog() {
    const cat = await this.loadCatalog();
    if (!cat) refuse('not_installed', 'The catalog is not readable here (gen/generate.mjs is missing).');
    const byCategory = {};
    for (const f of Object.values(cat.features)) (byCategory[f.category || 'other'] ??= []).push(f);
    return { ok: true, contract: CONTRACT, boilerplates: Object.values(cat.boilerplates), templates: Object.values(cat.templates), features: Object.values(cat.features), featuresByCategory: byCategory, ai: { available: false }, build: { available: false } };
  }

  file(id) { return join(this.projectsDir, `${checkId(id, 'project')}.json`); }

  async list() {
    if (!existsSync(this.projectsDir)) return [];
    const out = [];
    for (const name of readdirSync(this.projectsDir)) {
      if (!name.endsWith('.json')) continue;
      try { out.push(JSON.parse(readFileSync(join(this.projectsDir, name), 'utf8'))); } catch { /* skip an unreadable file */ }
    }
    return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  async get(id) {
    const path = this.file(id);
    if (!existsSync(path)) refuse('not_found', `There is no wizard project ${id} in ${this.projectsDir}.`);
    return JSON.parse(readFileSync(path, 'utf8'));
  }

  write(doc) {
    mkdirSync(this.projectsDir, { recursive: true, mode: 0o700 });
    const path = this.file(doc.id);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
    return doc;
  }

  async check(doc) {
    const cat = await this.loadCatalog();
    if (!cat) return;
    const known = (section, id) => !Object.keys(cat[section] ?? {}).length || !!cat[section][id];  // an empty catalog section is not installed yet
    if (doc.boilerplate && !known('boilerplates', doc.boilerplate)) refuse('invalid', `boilerplate "${doc.boilerplate}" is not in the catalog.`);
    if (doc.template && !known('templates', doc.template)) refuse('invalid', `template "${doc.template}" is not in the catalog.`);
    for (const f of doc.features ?? []) if (!known('features', f.id)) refuse('invalid', `feature "${f.id}" is not in the catalog.`);
  }

  async create(project) {
    await this.check(project);
    const now = nowIso();
    let id = project.id ? checkId(project.id, 'id') : `${slug(project.name)}-${randomBytes(3).toString('hex')}`;
    if (existsSync(this.file(id))) refuse('conflict', `A project ${id} already exists.`);
    return this.write({ contract: CONTRACT, ...project, id, ai: project.ai ?? { enabled: false, prompt: '', mapping: null }, build: { status: 'none', runId: null, apkUrl: null }, createdAt: now, updatedAt: now });
  }

  async update(project) {
    const old = await this.get(project.id);
    if (project.updatedAt && old.updatedAt !== project.updatedAt) refuse('conflict', 'This project was changed somewhere else since you opened it. Run the command again.');
    await this.check(project);
    return this.write({ ...old, ...project, contract: CONTRACT, updatedAt: nowIso() });
  }

  async delete(id) {
    const path = this.file(id);
    if (!existsSync(path)) refuse('not_found', `There is no wizard project ${id}.`);
    rmSync(path);
    rmSync(join(this.generatedDir, id), { recursive: true, force: true });
    return { ok: true, deleted: id };
  }

  async aiMap() {
    return refuse('ai_off', 'AI is off here: describing the app needs the console (AXF_TOKEN). The template path works without it: set-boilerplate, set-template, feature add.');
  }

  async generate(id, dryRun) {
    const doc = await this.get(id);
    const outDir = join(this.generatedDir, id);
    const result = await runLocalGenerate(this, doc, dryRun ? null : outDir, { force: true });
    return { ok: true, dryRun: !!dryRun, id, ...result };
  }

  build() { return needsConsole('Building the APK'); }
  status() { return needsConsole('Build status'); }
  download() { return needsConsole('Downloading the APK'); }

  async shellDefaults(boilerplate, features) {
    const shell = await importOptional('gen/shell.mjs');
    if (!shell?.defaultShell) refuse('not_installed', 'Shell defaults need gen/shell.mjs, which is not installed next to this CLI.');
    const cat = await this.loadCatalog();
    const bp = cat?.boilerplates?.[boilerplate] ?? { id: boilerplate };
    const feats = features.map((id) => cat?.features?.[id] ?? { id });
    return shell.defaultShell(bp, feats);
  }

  async saveShell(id, parts) {
    const doc = await this.get(id);
    return this.write({ ...doc, shell: { ...(isObj(doc.shell) ? doc.shell : {}), ...parts }, updatedAt: nowIso() });
  }

  async resetShell(id, part) {
    const doc = await this.get(id);
    const defaults = await this.shellDefaults(doc.boilerplate, (doc.features ?? []).map((f) => f.id));
    const shell = part === 'all' ? defaults : { ...(isObj(doc.shell) ? doc.shell : defaults), [part]: defaults?.[part] };
    return this.write({ ...doc, shell, updatedAt: nowIso() });
  }
}

async function runLocalGenerate(local, project, outDir, { force = false } = {}) {
  const gen = await local.generator();
  try {
    const r = await gen.generate({ project, outDir: outDir ?? undefined, dryRun: !outDir, force, pluginDir: HERE });
    return { outDir: r.outDir, files: r.files.length, report: r.report, warnings: r.warnings, removed: r.removed };
  } catch (e) {
    if (e instanceof gen.GenerateError) throw new WizardError('invalid', e.message);
    throw e;
  }
}

/** Remote first; with no token, --local, or an unreachable console (unless --remote) the local store. */
async function backend(flags) {
  const home = process.env.AXF_WIZARD_HOME || join(homedir(), '.axf', 'android-app-wizard');
  const local = new Local(home);
  if (flags.local) return { api: local, local, notes: [] };
  const target = consoleTarget(flags);
  if (!target.token) {
    if (flags.remote) refuse('unauthorized', 'AXF_TOKEN is not set: the console needs it.');
    return { api: local, local, notes: [`AXF_TOKEN is not set: working locally in ${local.home}.`] };
  }
  const remote = new Remote(target);
  if (flags.remote) return { api: remote, local, notes: [] };
  // One cheap probe decides; a console that answers but refuses is a real answer, not a reason to fall back.
  try { await remote.catalog(); } catch (e) {
    if (e.code !== 'unreachable' && e.code !== 'not_installed') throw e;
    return { api: local, local, notes: [`${e.message} Working locally in ${local.home}.`] };
  }
  return { api: remote, local, notes: [] };
}

// ───────────────────────────────────────────────────────────────── text output

function projectLine(p) {
  const feats = (p.features ?? []).length;
  return `${p.id}  ${p.name ?? ''}  (${p.boilerplate ?? 'no boilerplate'}${p.template ? ` / ${p.template}` : ''}, ${feats} feature${feats === 1 ? '' : 's'}, build ${p.build?.status ?? 'none'})`;
}

function projectText(p) {
  const lines = [
    `${p.name}  [${p.id}]`,
    `  package      ${p.packageName ?? '-'}`,
    `  boilerplate  ${p.boilerplate ?? '-'}`,
    `  template     ${p.template ?? '-'}`,
    `  features     ${(p.features ?? []).length ? '' : '-'}`,
    ...(p.features ?? []).map((f) => `    ${f.id}${isObj(f.config) && Object.keys(f.config).length ? `  ${JSON.stringify(f.config)}` : ''}`),
    `  shell        ${isObj(p.shell) ? SHELL_PARTS.filter((k) => p.shell[k] !== undefined).join(', ') || 'empty' : 'defaults'}`,
    `  ai           ${p.ai?.enabled ? `on${p.ai.prompt ? `: "${String(p.ai.prompt).slice(0, 80)}"` : ''}` : 'off'}`,
    `  build        ${p.build?.status ?? 'none'}${p.build?.runId ? ` (run ${p.build.runId})` : ''}`,
    `  updated      ${p.updatedAt ?? '-'}`,
  ];
  return lines.join('\n');
}

function catalogText(cat, section, search) {
  const q = (search ?? '').toLowerCase();
  const hit = (e) => !q || [e.id, e.label, e.description, e.category].some((v) => String(v ?? '').toLowerCase().includes(q));
  const out = [];
  const show = (title, entries, extra = () => '') => {
    const list = (entries ?? []).filter(hit);
    out.push(`${title} (${list.length})`);
    for (const e of list) out.push(`  ${e.id.padEnd(24)} ${e.label ?? ''}${extra(e)}`);
  };
  if (!section || section === 'boilerplates') show('Boilerplates', cat.boilerplates);
  if (!section || section === 'templates') show('Templates', cat.templates, (e) => (e.boilerplates?.length ? `  [${e.boilerplates.join(', ')}]` : ''));
  if (!section || section === 'features') {
    const feats = Array.isArray(cat.features) ? cat.features : Object.values(cat.featuresByCategory ?? cat.features ?? {}).flat();
    show('Features', [...feats].sort((a, b) => `${a.category}${a.id}`.localeCompare(`${b.category}${b.id}`)), (e) => `  (${e.category ?? 'other'})`);
  }
  return out.join('\n');
}

// ───────────────────────────────────────────────────────────────── commands

const HELP = `Android App Wizard CLI (${CONTRACT})

  new <name> [--package com.x.y] [--boilerplate id] [--template id] [--feature id]…
  list
  show <project>
  delete <project> --yes
  catalog [boilerplates|templates|features] [--search text]
  set-boilerplate <project> <boilerplate>
  set-template <project> <template>
  feature add <project> <feature> [key=value]…
  feature remove <project> <feature>
  feature config <project> <feature> key=value…
  describe <project|-> "<what the app should do>" [--apply]     AI: maps it to boilerplate, template, features
  shell show <project> [part]
  shell set <project> <part> <json | @file | ->
  shell reset <project> [part|all] --yes
  generate <project> [--out <dir>] [--dry-run] [--force]
  build <project>
  status <project>
  download <project> [--out <file.apk>]

Shell parts: ${SHELL_PARTS.join(', ')}.
Options: --json  --console <url>  --local  --remote  --yes  --help
Console: AXF_CONSOLE_URL (default ${DEFAULT_CONSOLE}) + AXF_TOKEN. Without them, or with --local, projects live in
AXF_WIZARD_HOME (default ~/.axf/android-app-wizard) and generate runs gen/generate.mjs here. build, status,
download and describe need the console.`;

async function cmdNew(ctx, pos, flags) {
  const name = pos.join(' ').trim();
  if (!name) usage('new: give the app a name, e.g. wizard new "Family Tracker"');
  if (name.length > 60) usage('new: the name is longer than 60 characters');
  const project = {
    contract: CONTRACT,
    name,
    packageName: flags.package || packageFor(name),
    boilerplate: flags.boilerplate ? checkId(flags.boilerplate, 'boilerplate') : null,
    template: flags.template ? checkId(flags.template, 'template') : null,
    features: flags.feature.map((id) => ({ id: checkId(id, 'feature'), config: {} })),
    ai: { enabled: false, prompt: '', mapping: null },
  };
  if (!project.boilerplate) delete project.boilerplate;
  if (!project.template) delete project.template;
  const doc = await ctx.api.create(project);
  return { result: { ok: true, project: doc }, text: `Created ${projectLine(doc)}` };
}

async function mutate(ctx, id, change) {
  const doc = await ctx.api.get(checkId(id, 'project'));
  const next = change(structuredClone(doc));
  return ctx.api.update(next);
}

async function cmdFeature(ctx, pos) {
  const [action, id, featureId, ...pairs] = pos;
  if (!['add', 'remove', 'config'].includes(action)) usage('feature: add | remove | config');
  if (!id || !featureId) usage(`feature ${action} <project> <feature>${action === 'remove' ? '' : ' [key=value]…'}`);
  checkId(featureId, 'feature');
  const config = parseConfigPairs(pairs);
  if (action === 'config' && !pairs.length) usage('feature config: give at least one key=value');
  const doc = await mutate(ctx, id, (p) => {
    const list = Array.isArray(p.features) ? p.features : [];
    const at = list.findIndex((f) => f.id === featureId);
    if (action === 'add') {
      if (at >= 0) list[at] = { ...list[at], config: { ...(list[at].config ?? {}), ...config } };
      else list.push({ id: featureId, config });
    } else if (action === 'remove') {
      if (at < 0) refuse('not_found', `Feature ${featureId} is not in this project.`);
      list.splice(at, 1);
    } else {
      if (at < 0) refuse('not_found', `Feature ${featureId} is not in this project. Add it first: feature add ${id} ${featureId}`);
      list[at] = { ...list[at], config: { ...(list[at].config ?? {}), ...config } };
    }
    p.features = list;
    return p;
  });
  const verb = { add: 'Added', remove: 'Removed', config: 'Configured' }[action];
  return { result: { ok: true, project: doc }, text: `${verb} ${featureId}. ${projectLine(doc)}` };
}

async function cmdDescribe(ctx, pos, flags) {
  const [id, ...words] = pos;
  const prompt = words.join(' ').trim();
  if (!id || !prompt) usage('describe <project|-> "<what the app should do>" [--apply]');
  if (prompt.length > 4000) usage('describe: keep the description under 4000 characters');
  const pid = id === '-' ? null : checkId(id, 'project');
  if (flags.apply && !pid) usage('describe --apply needs a project id');
  const r = await ctx.api.aiMap(prompt, pid, !!flags.apply);
  const m = r.mapping ?? {};
  const lines = [
    `AI picked: boilerplate ${m.boilerplate ?? '-'}, template ${m.template ?? '-'}`,
    `  features: ${(m.features ?? []).map((f) => f.id).join(', ') || 'none'}`,
    ...(m.gaps ?? []).map((g) => `  gap: ${g.need}${g.suggestion ? ` -> ${g.suggestion}` : ''}`),
    r.applied ? `Applied to ${pid}.` : pid ? `Not applied. Add --apply to put these picks on ${pid}.` : '',
  ].filter(Boolean);
  return { result: r, text: lines.join('\n') };
}

async function cmdShell(ctx, pos, flags) {
  const [action, id, part, value] = pos;
  if (!['show', 'set', 'reset'].includes(action)) usage('shell: show | set | reset');
  if (!id) usage(`shell ${action} <project>${action === 'set' ? ' <part> <json>' : ' [part]'}`);
  const pid = checkId(id, 'project');
  const checkPart = (p, allowAll) => {
    if (SHELL_PARTS.includes(p) || (allowAll && p === 'all')) return p;
    return usage(`part "${p}": one of ${SHELL_PARTS.join(', ')}${allowAll ? ', or all' : ''}`);
  };
  if (action === 'show') {
    const doc = await ctx.api.get(pid);
    let shell = isObj(doc.shell) ? doc.shell : null;
    let defaults = false;
    if (!shell && doc.boilerplate) {
      shell = await ctx.api.shellDefaults(doc.boilerplate, (doc.features ?? []).map((f) => f.id));
      defaults = true;
    }
    const body = part ? shell?.[checkPart(part)] : shell;
    return { result: { ok: true, id: pid, part: part ?? null, defaults, shell: body ?? null }, text: `${defaults ? '(defaults, not yet edited)\n' : ''}${JSON.stringify(body ?? null, null, 2)}` };
  }
  if (action === 'set') {
    if (!part) usage('shell set <project> <part> <json | @file | ->');
    const v = readJsonArg(value, `shell ${checkPart(part)}`);
    const doc = await ctx.api.saveShell(pid, { [part]: v });
    return { result: { ok: true, id: pid, saved: [part], shell: doc?.shell ?? null }, text: `Saved ${part} on ${pid}.` };
  }
  const which = checkPart(part ?? 'all', true);
  if (!flags.yes) refuse('confirmation_required', `Resetting discards your changes to ${which === 'all' ? 'the whole shell' : which}. Add --yes to go ahead.`);
  const doc = await ctx.api.resetShell(pid, which);
  return { result: { ok: true, id: pid, reset: which, shell: doc?.shell ?? null }, text: `Reset ${which === 'all' ? 'the whole shell' : which} on ${pid} to defaults.` };
}

async function cmdGenerate(ctx, pos, flags) {
  const pid = checkId(pos[0], 'project');
  if (flags.out) {
    const doc = await ctx.api.get(pid);
    const out = resolve(flags.out);
    const r = await runLocalGenerate(ctx.local, doc, flags['dry-run'] ? null : out, { force: !!flags.force });
    return { result: { ok: true, id: pid, where: 'local', dryRun: !!flags['dry-run'], ...r }, text: generateText(doc, r, !!flags['dry-run']) };
  }
  const r = await ctx.api.generate(pid, !!flags['dry-run']);
  const files = Array.isArray(r.files) ? r.files.length : r.files;
  const lines = [`${r.dryRun ? 'Checked' : 'Generated'} ${pid}${files !== undefined ? `: ${files} files` : ''}${r.outDir && ctx.api.kind === 'local' ? ` in ${r.outDir}` : ''}.`];
  for (const w of r.warnings ?? []) lines.push(`  warning: ${w}`);
  if (!r.dryRun) lines.push(ctx.api.kind === 'local' ? `Build it with: ./gradlew assembleDebug (in ${r.outDir}), or from the console.` : `Next: wizard build ${pid}`);
  return { result: { where: ctx.api.kind, ...r }, text: lines.join('\n') };
}

function generateText(doc, r, dry) {
  const rep = r.report ?? {};
  const lines = [`${doc.name}: ${r.files} files${dry ? ' (dry run, nothing written)' : ` in ${r.outDir}`}`];
  if (rep.features) lines.push(`  features: ${rep.features.map((f) => f.id).join(', ') || 'none'}`);
  if (rep.screens) lines.push(`  ${rep.screens.length} screens, ${rep.manifest?.permissions?.length ?? 0} permissions`);
  for (const w of r.warnings ?? []) lines.push(`  warning: ${w}`);
  return lines.join('\n');
}

function buildText(id, b, extra = '') {
  if (!b) return `${id}: no build yet.`;
  return `${id}: build ${b.status ?? 'unknown'}${b.runId ? ` (run ${b.runId})` : ''}${b.error ? `\n  ${b.error}` : ''}${b.status === 'succeeded' || b.apkUrl ? `\nNext: wizard download ${id}` : ''}${extra}`;
}

async function cmdDownload(ctx, pos, flags) {
  const pid = checkId(pos[0], 'project');
  const res = await ctx.api.download(pid);
  const disp = res.headers.get('content-disposition') ?? '';
  const named = /filename="?([^";]+)"?/.exec(disp)?.[1]?.replace(/[^\w.-]/g, '_');
  const out = resolve(flags.out || named || `${pid}.apk`);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  renameSync(tmp, out);
  const bytes = readFileSync(out).length;
  return { result: { ok: true, id: pid, file: out, bytes }, text: `Saved ${out} (${(bytes / 1048576).toFixed(1)} MB). Install: adb install -r "${out}"` };
}

async function run(argv) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, ...rest] = pos;
  if (!cmd || flags.help || cmd === 'help') return { result: { ok: true, help: HELP }, text: HELP };
  const ctx = await backend(flags);
  const need = (n, form) => { if (rest.length < n) usage(`${cmd} ${form}`); };
  let out;
  switch (cmd) {
    case 'new': out = await cmdNew(ctx, rest, flags); break;
    case 'list': {
      const projects = await ctx.api.list();
      out = { result: { ok: true, projects }, text: projects.length ? projects.map(projectLine).join('\n') : 'No wizard projects yet. Start one: wizard new "My App"' };
      break;
    }
    case 'show': {
      need(1, '<project>');
      const doc = await ctx.api.get(checkId(rest[0], 'project'));
      out = { result: { ok: true, project: doc }, text: projectText(doc) };
      break;
    }
    case 'delete': {
      need(1, '<project> --yes');
      const pid = checkId(rest[0], 'project');
      if (!flags.yes) refuse('confirmation_required', `Deleting ${pid} removes the project, its generated source and its APK. Add --yes to go ahead.`);
      await ctx.api.delete(pid);
      out = { result: { ok: true, deleted: pid }, text: `Deleted ${pid}.` };
      break;
    }
    case 'catalog': {
      const section = rest[0];
      if (section && !['boilerplates', 'templates', 'features'].includes(section)) usage('catalog [boilerplates|templates|features]');
      const cat = await ctx.api.catalog();
      out = { result: cat, text: catalogText(cat, section, flags.search) };
      break;
    }
    case 'set-boilerplate': {
      need(2, '<project> <boilerplate>');
      const bp = checkId(rest[1], 'boilerplate');
      const doc = await mutate(ctx, rest[0], (p) => ({ ...p, boilerplate: bp }));
      out = { result: { ok: true, project: doc }, text: `Boilerplate set. ${projectLine(doc)}` };
      break;
    }
    case 'set-template': {
      need(2, '<project> <template>');
      const t = checkId(rest[1], 'template');
      const doc = await mutate(ctx, rest[0], (p) => ({ ...p, template: t }));
      out = { result: { ok: true, project: doc }, text: `Template set. ${projectLine(doc)}` };
      break;
    }
    case 'feature': out = await cmdFeature(ctx, rest); break;
    case 'describe': out = await cmdDescribe(ctx, rest, flags); break;
    case 'shell': out = await cmdShell(ctx, rest, flags); break;
    case 'generate': need(1, '<project> [--out <dir>] [--dry-run] [--force]'); out = await cmdGenerate(ctx, rest, flags); break;
    case 'build': {
      need(1, '<project>');
      const pid = checkId(rest[0], 'project');
      const r = await ctx.api.build(pid);
      out = { result: r, text: buildText(pid, r.build, `\nFollow it: wizard status ${pid}`) };
      break;
    }
    case 'status': {
      need(1, '<project>');
      const pid = checkId(rest[0], 'project');
      const r = await ctx.api.status(pid);
      out = { result: r, text: buildText(pid, r.build) };
      break;
    }
    case 'download': need(1, '<project> [--out <file.apk>]'); out = await cmdDownload(ctx, rest, flags); break;
    default: usage(`unknown command "${cmd}". Run with --help.`);
  }
  out.notes = ctx.notes;
  return out;
}

async function main(argv) {
  const json = argv.includes('--json');
  try {
    const out = await run(argv);
    if (json) process.stdout.write(`${JSON.stringify({ ...out.result, ...(out.notes?.length ? { notes: out.notes } : {}) }, null, 2)}\n`);
    else {
      for (const n of out.notes ?? []) process.stderr.write(`note: ${n}\n`);
      process.stdout.write(`${out.text}\n`);
    }
    return 0;
  } catch (e) {
    const err = e instanceof WizardError ? e : new WizardError('error', e?.message ?? String(e));
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, code: err.code, message: err.message, ...err.extra }, null, 2)}\n`);
    else {
      process.stderr.write(`${err.code === 'usage' ? 'usage: ' : ''}${err.message}\n`);
      for (const x of err.extra?.errors ?? []) process.stderr.write(`  ${typeof x === 'string' ? x : JSON.stringify(x)}\n`);
      if (!(e instanceof WizardError) && process.env.AXF_DEBUG) process.stderr.write(`${e.stack}\n`);
    }
    return err.code === 'usage' ? 2 : 1;
  }
}

export { run, parseArgs, parseConfigPairs, Local, Remote, SHELL_PARTS };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.on('error', () => {});
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
