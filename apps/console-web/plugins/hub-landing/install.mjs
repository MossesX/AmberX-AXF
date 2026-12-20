#!/usr/bin/env node
/**
 * Installer (plugin-lifecycle@1): data folder + hooks.mjs onInstall + enable.
 *
 *   node install.mjs [lifecycle flags]          install the plugin into the console (plugin-lifecycle@1)
 *   node install.mjs --james-web [--dry-run]    on the VPS (root): bring up James's stack at james.amberxai.com, his hub
 *                                               AND his pages container (axhub-james-web), from assets/james-hub.compose.yml.
 *                                               Adds JAMES_WEB_TOKEN to his env file when missing (never printed).
 *                                               The pages container runs as its own app (assets/james-app.json,
 *                                               named by AXF_HUB_APP in the compose file): no application menu.
 *                                               No Dev Console plugin runs there: once it is up the container is
 *                                               asked which app it is, which switches every plugin that is not
 *                                               James's own off (plugins.own), and that is checked.
 *                                               --no-cache (a redeploy after a merge): builds the pages image again
 *                                               from nothing and starts BOTH containers again, the hub included, so
 *                                               neither keeps running old code.
 *
 *   node install.mjs --james-backups [--dry-run]  on the VPS (root): James's nightly backups (plain .tar.gz, not
 *                                               encrypted) in JAMES_BACKUP_DIR (default /var/backups/axhub-james):
 *                                               the cron file /etc/cron.d/axhub-james-backup (one tick a minute) and
 *                                               the sidecar axhub-james-backup Brett's console asks (server/backup.py).
 *                                               Makes JAMES_BACKUP_TOKEN in JAMES_BACKUP_ENV_FILE when missing.
 *   node install.mjs --james-backup-tick          what cron runs: the 03:30 UTC nightly, then what the console asked
 *   node install.mjs --james-backup-now           a manual backup right now
 *   node install.mjs --james-restore <name>       restore one (what is there now is backed up first)
 *
 * James's env file is JAMES_ENV_FILE (default /etc/axf/axhub-james/james.env, root only); Brett's hub env is never read.
 * uninstall.mjs --all removes the pages container again (removeJamesWeb below); his hub keeps running. It also removes
 * the backup cron file and sidecar (removeJamesBackups); the backups themselves stay unless --james-backups-data.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const JAMES_COMPOSE = join(HERE, 'assets', 'james-hub.compose.yml');
/** The app config James's pages container runs as (hub-app@1); the compose file names it in AXF_HUB_APP. */
export const JAMES_APP = 'james-app';
export const JAMES_APP_FILE = join(HERE, 'assets', `${JAMES_APP}.json`);
export const JAMES_WEB_CONTAINER = 'axhub-james-web';
export const JAMES_WEB_IMAGE = 'axhub-james-web:latest';
export const JAMES_WEB_VOLUME = 'axhub-james-web-data';
export const jamesEnvFile = (env = process.env) => env.JAMES_ENV_FILE || '/etc/axf/axhub-james/james.env';

const say = (m) => console.error(`[hub-landing] ${m}`);

/** True when the env text already holds a non-empty KEY=… line. */
export function hasEnvValue(text, key) {
  return new RegExp(`^${key}=\\S+`, 'm').test(text);
}

/** The docker compose command that brings James's whole stack up (hub + pages). */
export function jamesComposeArgs(envFile, { noCache = false } = {}) {
  const up = ['compose', '-f', JAMES_COMPOSE, '--env-file', envFile, 'up', '-d'];
  // After a no-cache build the image is already new; --force-recreate starts the hub's container again too.
  return noCache ? [...up, '--force-recreate'] : [...up, '--build'];
}

/** The build a --no-cache redeploy runs first: every layer of the pages image again, base image pulled fresh. */
export function jamesBuildArgs(envFile) {
  return ['compose', '-f', JAMES_COMPOSE, '--env-file', envFile, 'build', '--no-cache', '--pull'];
}

/** Why James's pages can't come up as their own app, or '' when the app config and the compose file agree. */
export function jamesAppProblem({ appFile = JAMES_APP_FILE, compose = JAMES_COMPOSE, pluginsDir = dirname(HERE) } = {}) {
  let app;
  try { app = JSON.parse(readFileSync(appFile, 'utf8')); } catch { return `No app config at ${appFile}: James's pages would come up as the Dev Console.`; }
  if (app.$axf !== 'hub-app@1' || app.appMenu?.show !== false || app.appMenu?.contributions !== false || (app.appMenu?.asset?.data?.menus ?? [0]).length) {
    return `${appFile} must be a hub-app@1 with no application menu (appMenu.show and contributions false, no menus).`;
  }
  // None of the Dev Console's assets: no banner, no widgets, no toolbar, its own right-click menu and its own look.
  if (app.banner?.show !== false || app.banner?.plugins !== false || app.widgets !== false || app.toolbar?.show !== false) {
    return `${appFile} must switch the Dev Console's banner, plugin banners, widgets and toolbar off (banner.show, banner.plugins, widgets, toolbar.show: false).`;
  }
  const ctx = app.contextMenu?.asset;
  if (app.contextMenu?.own !== true || ctx?.type !== 'context-menu' || ctx?.data?.contributions !== false || ctx?.data?.search !== false || !(ctx?.data?.targets?.default ?? []).length) {
    return `${appFile} must carry the app's own right-click menu (contextMenu.own, a context-menu asset with its own items, no contributions, no console search).`;
  }
  const lookAssets = app.look?.assets ?? [];
  const lookHas = (type, id) => lookAssets.some((a) => a?.$axf === 'asset@1' && a.type === type && a.id === id);
  const skin = lookAssets.find((a) => a?.type === 'skin' && a.id === app.look?.skin)?.data;
  if (!skin || !lookHas('color-theme', skin.colorThemes?.light) || !lookHas('color-theme', skin.colorThemes?.dark) || !lookHas('style-theme', skin.styleTheme) || !lookHas('layout', skin.layoutTheme)
    || Object.entries(app.look?.defaults ?? {}).some(([t, id]) => !lookHas(t, id) && !(t === 'context-menu' && id === ctx.id))) {
    return `${appFile} must carry the app's own look (look.skin with a light and a dark colour theme, a style theme and a layout, all in look.assets).`;
  }
  // No Dev Console plugin: only the app's own plugins, each one a plugin folder next to this one.
  const own = app.plugins?.own;
  if (app.plugins?.others !== false || !Array.isArray(own) || !own.includes('hub-landing') || own.some((f) => typeof f !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(f) || !existsSync(join(pluginsDir, f, 'plugin.json')))) {
    return `${appFile} must name the app's own plugins and switch every other one off (plugins.own: plugin folders, this one included; plugins.others: false).`;
  }
  // None of the Dev Console's settings interface: one tab of its own, drawn through its own settings asset.
  const st = app.settings;
  if (st?.console !== false || typeof st?.tab?.id !== 'string' || !st.tab.id || !st.tab.label || !lookHas('settings', st.asset) || app.look?.defaults?.settings !== st.asset) {
    return `${appFile} must carry the app's own settings (settings.console: false, settings.tab, and settings.asset: a settings asset in look.assets that is the app's default).`;
  }
  for (const t of ['app-menu', 'toolbar', 'context-menu', 'banner']) if (!(app.hidden ?? []).includes(t)) return `${appFile} must hide the Dev Console's ${t} (hidden).`;
  if (!new RegExp(`^\\s*AXF_HUB_APP: ${JAMES_APP}\\s*$`, 'm').test(readFileSync(compose, 'utf8'))) return `${compose} doesn't name the app config (AXF_HUB_APP: ${JAMES_APP}).`;
  return '';
}

function docker(args, opts = {}) {
  return spawnSync('docker', args, { stdio: opts.quiet ? 'ignore' : 'inherit', env: { ...process.env, ...(opts.env || {}) } });
}

/** The address inside the pages container that says which app it is; asking it switches every other plugin off. */
export const JAMES_APP_URL = 'http://127.0.0.1:7090/api/plugins/hub-landing/device/app';

/** What the container answered about its plugins: '' when only the app's own are on, else what is wrong. */
export function jamesPluginsProblem(answer, own) {
  const p = answer?.plugins;
  if (answer?.app?.$axf !== 'hub-app@1' || !p || !Array.isArray(p.on) || !Array.isArray(p.switchedOff)) return "the pages container didn't say which app it is";
  const extra = p.on.filter((f) => !own.includes(f));
  return extra.length ? `plugins that are not the app's own are still on: ${extra.join(', ')}` : '';
}

/**
 * After the pages are up: ask the container which app it is (server/app_config.py switches every plugin that is not
 * the app's own off right then) and check only James's own plugins are on. It waits for the container to answer.
 */
export function holdJamesPlugins({ tries = 30, waitMs = 3000, run = (args) => spawnSync('docker', args, { encoding: 'utf8' }), appFile = JAMES_APP_FILE } = {}) {
  const own = JSON.parse(readFileSync(appFile, 'utf8')).plugins.own;
  let why = 'no answer';
  for (let i = 0; i < tries; i++) {
    const r = run(['exec', JAMES_WEB_CONTAINER, 'curl', '-fs', JAMES_APP_URL]);
    if (r.status === 0) {
      let answer = null;
      try { answer = JSON.parse(r.stdout); } catch { /* not the app's answer yet */ }
      why = jamesPluginsProblem(answer, own);
      if (!why) return { ok: true, on: answer.plugins.on, switchedOff: answer.plugins.switchedOff };
    }
    if (i < tries - 1 && waitMs > 0) spawnSync('sleep', [String(waitMs / 1000)]);
  }
  return { ok: false, why };
}

export function installJamesWeb({ dryRun = false, noCache = false, env = process.env } = {}) {
  const envFile = jamesEnvFile(env);
  const cmd = ['docker', ...jamesComposeArgs(envFile, { noCache })].join(' ');
  const build = noCache ? ['docker', ...jamesBuildArgs(envFile)].join(' ') : '';
  const appProblem = jamesAppProblem();
  if (appProblem) { say(appProblem); return 1; }
  if (dryRun) { if (build) say(`would run: ${build}`); say(`would run: ${cmd}`); say(`the pages run as their own app: ${JAMES_APP} (no application menu, banner, widgets or toolbar; its own look, right-click menu and settings; no Dev Console plugin)`); say(`would run: docker exec ${JAMES_WEB_CONTAINER} curl -fs ${JAMES_APP_URL} (switches every plugin that is not James's own off and checks it)`); return 0; }
  if (process.getuid && process.getuid() !== 0) { say('Run this as root on the VPS.'); return 1; }
  if (!existsSync(envFile)) { say(`No env file at ${envFile}: set up James's hub first (apps/console-web/james.env.example).`); return 1; }
  if (docker(['version'], { quiet: true }).status !== 0) { say('Docker is required.'); return 1; }
  const text = readFileSync(envFile, 'utf8');
  if (!hasEnvValue(text, 'AXHUB_WALL_SECRET')) { say(`AXHUB_WALL_SECRET is empty in ${envFile}: James's hub needs it to sign the wall.`); return 1; }
  if (!hasEnvValue(text, 'JAMES_WEB_TOKEN')) {
    const token = randomBytes(36).toString('base64url');
    appendFileSync(envFile, `${text.endsWith('\n') ? '' : '\n'}# The console token of James's pages container (axhub-james-web); made by hub-landing install.mjs --james-web\nJAMES_WEB_TOKEN=${token}\n`);
    chmodSync(envFile, 0o600);
    say(`made JAMES_WEB_TOKEN in ${envFile} (not shown)`);
  }
  if (noCache) {
    say(`building James's pages image from nothing: ${build}`);
    const b = docker(jamesBuildArgs(envFile), { env: { JAMES_ENV_FILE: envFile } });
    // Nothing was stopped yet: a failed build leaves both containers running as they were.
    if (b.status !== 0) { say('docker compose build failed (see above); the running containers were not touched.'); return b.status || 1; }
  }
  say(`bringing up James's hub and pages: ${cmd}`);
  const r = docker(jamesComposeArgs(envFile, { noCache }), { env: { JAMES_ENV_FILE: envFile } });
  if (r.status !== 0) { say('docker compose failed (see above).'); return r.status || 1; }
  say(`${JAMES_WEB_CONTAINER} is up; James's pages answer on his domain once it's healthy.`);
  const held = holdJamesPlugins();
  if (!held.ok) { say(`couldn't check that only James's own plugins run (${held.why}); the pages switch the others off the first time one is opened.`); return 1; }
  say(`only James's own plugins run there (${held.on.join(', ')})${held.switchedOff.length ? `; switched off ${held.switchedOff.length} Dev Console plugins` : ''}; no Dev Console settings tab`);
  return 0;
}

/** uninstall --all: James's pages container and its image go; his files volume only with keepData false. */
export function removeJamesWeb({ dryRun = false, keepData = true } = {}) {
  if (docker(['version'], { quiet: true }).status !== 0) return 0;
  const there = spawnSync('docker', ['container', 'inspect', JAMES_WEB_CONTAINER], { stdio: 'ignore' }).status === 0;
  if (!there) return 0;
  if (dryRun) { say(`would remove container ${JAMES_WEB_CONTAINER} and image ${JAMES_WEB_IMAGE}`); return 0; }
  docker(['rm', '-f', JAMES_WEB_CONTAINER], { quiet: true });
  docker(['image', 'rm', JAMES_WEB_IMAGE], { quiet: true });
  say(`removed ${JAMES_WEB_CONTAINER} (James's hub keeps running; "/" there says the pages aren't running again)`);
  if (keepData) say(`kept volume ${JAMES_WEB_VOLUME} (James's files); --james-web-data removes it too`);
  else { docker(['volume', 'rm', JAMES_WEB_VOLUME], { quiet: true }); say(`removed volume ${JAMES_WEB_VOLUME}`); }
  return 0;
}

/* ---------- James's nightly backups (server/backup.py; Brett, Dec 20 2026: no encryption) ---------- */

export const JAMES_BACKUP_CONTAINER = 'axhub-james-backup';
export const JAMES_BACKUP_CRON = '/etc/cron.d/axhub-james-backup';
export const BACKUP_IMAGE = 'alpine:3.20';
export const SIDECAR_IMAGE = 'python:3.12-alpine';
/** What a backup holds: the folder name inside the archive → James's volume. */
export const BACKUP_PARTS = { 'hub-data': 'axhub-james-data', 'hub-projects': 'axhub-james-projects', 'web-data': JAMES_WEB_VOLUME };
export const BACKUP_KEEP = { nightly: 14, manual: 5, 'before-restore': 5 };
export const NIGHTLY_AT = { hour: 3, minute: 30 }; // UTC
const BACKUP_NAME = /^james-(\d{8})-(\d{6})-(nightly|manual|before-restore)\.tar\.gz$/;
const JAMES_CONTAINERS = ['axhub-james-web', 'axhub-james'];
export const jamesBackupDir = (env = process.env) => env.JAMES_BACKUP_DIR || '/var/backups/axhub-james';
export const jamesBackupEnvFile = (env = process.env) => env.JAMES_BACKUP_ENV_FILE || '/etc/axf/axhub-james/backup.env';

const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** james-<YYYYMMDD>-<HHMMSS>-<kind>.tar.gz (UTC); server/backup.py reads the same names. */
export function backupName(kind, now = new Date()) {
  if (!(kind in BACKUP_KEEP)) throw new Error(`unknown backup kind ${kind}`);
  return `james-${stamp(now)}-${kind}.tar.gz`;
}

export function parseBackup(name) {
  const m = BACKUP_NAME.exec(name);
  return m ? { name, day: m[1], time: m[2], kind: m[3] } : null;
}

/** The names to delete: per kind, everything past the newest BACKUP_KEEP[kind]. */
export function pruneList(names, keep = BACKUP_KEEP) {
  const byKind = {};
  for (const n of names) { const b = parseBackup(n); if (b) (byKind[b.kind] ||= []).push(b); }
  const out = [];
  for (const [kind, rows] of Object.entries(byKind)) {
    rows.sort((a, b) => (b.day + b.time).localeCompare(a.day + a.time));
    out.push(...rows.slice(keep[kind] ?? 5).map((r) => r.name));
  }
  return out;
}

/** True once it is past 03:30 UTC and today has no nightly backup yet. */
export function nightlyDue(names, now = new Date()) {
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (mins < NIGHTLY_AT.hour * 60 + NIGHTLY_AT.minute) return false;
  const today = stamp(now).slice(0, 8);
  return !names.some((n) => { const b = parseBackup(n); return b && b.kind === 'nightly' && b.day === today; });
}

/** Every member of an archive must sit under one of the known parts, with no "..": anything else is refused. */
export function archiveMembersOk(members) {
  const parts = Object.keys(BACKUP_PARTS);
  const list = members.map((m) => m.replace(/^\.\//, '')).filter((m) => m && m !== '.');
  return list.length > 0 && list.every((m) => !m.startsWith('/') && !m.split('/').includes('..') && parts.includes(m.split('/')[0]));
}

export function cronFileText(here = HERE) {
  return [
    "# James's nightly backups (hub-landing install.mjs --james-backups). One tick a minute: the 03:30 UTC nightly,",
    "# then what Brett asked for from his console (back up now, restore). Removed by uninstall.mjs --all.",
    `* * * * * root flock -n /run/axhub-james-backup.lock node ${join(here, 'install.mjs')} --james-backup-tick >/dev/null 2>&1`,
    '',
  ].join('\n');
}

/** The docker run that starts the sidecar: backups read-only, only requests/ writable, no socket, no other host folder. */
export function sidecarArgs({ dir, envFile, network, here = HERE }) {
  return ['run', '-d', '--name', JAMES_BACKUP_CONTAINER, '--restart', 'unless-stopped', '--network', network,
    '--label', 'axf.plugin=hub-landing', '--env-file', envFile, '--security-opt', 'no-new-privileges:true', '--read-only',
    '-v', `${join(here, 'server')}:/app:ro`, '-v', `${dir}:/backups:ro`, '-v', `${join(dir, 'requests')}:/backups/requests`,
    SIDECAR_IMAGE, 'python', '-I', '/app/backup.py', 'serve'];
}

const backupLog = (dir, line) => {
  try { appendFileSync(join(dir, 'backup.log'), `${new Date().toISOString().slice(0, 19)}Z ${line}\n`); } catch { /* the log is best effort */ }
};
const out = (args) => spawnSync('docker', args, { encoding: 'utf8' });
const volumeThere = (v) => spawnSync('docker', ['volume', 'inspect', v], { stdio: 'ignore' }).status === 0;
const containerThere = (c) => spawnSync('docker', ['container', 'inspect', c], { stdio: 'ignore' }).status === 0;

export function installJamesBackups({ dryRun = false, env = process.env } = {}) {
  const dir = jamesBackupDir(env); const envFile = jamesBackupEnvFile(env); const network = env.JAMES_PROXY_NETWORK || 'coolify';
  if (dryRun) {
    say(`would write ${JAMES_BACKUP_CRON}:\n${cronFileText()}`);
    say(`would run: docker ${sidecarArgs({ dir, envFile, network }).join(' ')}`);
    return 0;
  }
  if (process.getuid && process.getuid() !== 0) { say('Run this as root on the VPS.'); return 1; }
  if (docker(['version'], { quiet: true }).status !== 0) { say('Docker is required.'); return 1; }
  mkdirSync(join(dir, 'requests'), { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const text = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  if (!hasEnvValue(text, 'JAMES_BACKUP_TOKEN')) {
    mkdirSync(dirname(envFile), { recursive: true, mode: 0o700 });
    appendFileSync(envFile, `${text && !text.endsWith('\n') ? '\n' : ''}# The token Brett's console uses to ask James's backup sidecar; made by hub-landing install.mjs --james-backups\nJAMES_BACKUP_TOKEN=${randomBytes(36).toString('base64url')}\n`);
    say(`made JAMES_BACKUP_TOKEN in ${envFile} (not shown): set it as AXF_JAMES_BACKUP_TOKEN on Brett's console (or point AXF_JAMES_BACKUP_TOKEN_FILE at that file)`);
  }
  chmodSync(envFile, 0o600);
  writeFileSync(JAMES_BACKUP_CRON, cronFileText(), { mode: 0o644 });
  docker(['rm', '-f', JAMES_BACKUP_CONTAINER], { quiet: true });
  const r = docker(sidecarArgs({ dir, envFile, network }));
  if (r.status !== 0) { say('the backup sidecar didn\'t start (see above).'); return r.status || 1; }
  say(`nightly backups at 03:30 UTC into ${dir} (not encrypted); ${JAMES_BACKUP_CONTAINER} answers Brett's console`);
  return 0;
}

/** One backup of James's volumes into dir. His containers are paused for the copy (a consistent snapshot), then go on. */
export function runJamesBackup(kind, { env = process.env, now = new Date() } = {}) {
  const dir = jamesBackupDir(env);
  mkdirSync(join(dir, 'requests'), { recursive: true, mode: 0o700 });
  const parts = Object.entries(BACKUP_PARTS).filter(([, vol]) => volumeThere(vol));
  if (!parts.length) { backupLog(dir, `fail backup ${kind}: none of James's volumes are on this VPS`); return { ok: false }; }
  const name = backupName(kind, now); const tmp = `.partial-${name}`;
  const mounts = parts.flatMap(([part, vol]) => ['-v', `${vol}:/src/${part}:ro`]);
  const running = JAMES_CONTAINERS.filter((c) => out(['container', 'inspect', '-f', '{{.State.Running}}', c]).stdout?.trim() === 'true');
  for (const c of running) docker(['pause', c], { quiet: true });
  let r;
  try {
    r = out(['run', '--rm', '--network', 'none', ...mounts, '-v', `${dir}:/out`, BACKUP_IMAGE, 'tar', 'czf', `/out/${tmp}`, '-C', '/src', ...parts.map(([p]) => p)]);
  } finally {
    for (const c of running) docker(['unpause', c], { quiet: true });
  }
  if (r.status !== 0) {
    rmSync(join(dir, tmp), { force: true });
    backupLog(dir, `fail backup ${kind}: ${(r.stderr || '').trim().split('\n').pop() || 'tar failed'}`);
    return { ok: false };
  }
  renameSync(join(dir, tmp), join(dir, name));
  chmodSync(join(dir, name), 0o600);
  const mb = (statSync(join(dir, name)).size / 1048576).toFixed(1);
  backupLog(dir, `ok backup ${kind} ${name} ${mb} MB (${parts.map(([p]) => p).join(', ')})`);
  for (const old of pruneList(readdirSync(dir))) { rmSync(join(dir, old), { force: true }); backupLog(dir, `ok pruned ${old}`); }
  return { ok: true, name };
}

/** Put one backup back: check it, back up what is there now, stop James's containers, replace, start them again. */
export function restoreJamesBackup(name, { env = process.env } = {}) {
  const dir = jamesBackupDir(env);
  if (!parseBackup(name) || !existsSync(join(dir, name))) { backupLog(dir, `fail restore ${name}: no such backup`); return 1; }
  const list = out(['run', '--rm', '--network', 'none', '-v', `${dir}:/in:ro`, BACKUP_IMAGE, 'tar', 'tzf', `/in/${name}`]);
  const members = (list.stdout || '').split('\n').filter(Boolean);
  if (list.status !== 0 || !archiveMembersOk(members)) { backupLog(dir, `fail restore ${name}: the archive isn't a James backup`); return 1; }
  const parts = Object.keys(BACKUP_PARTS).filter((p) => members.some((m) => m.replace(/^\.\//, '').split('/')[0] === p));
  const before = runJamesBackup('before-restore', { env });
  if (!before.ok) { backupLog(dir, `fail restore ${name}: the backup of what is there now failed, so nothing was changed`); return 1; }
  const there = JAMES_CONTAINERS.filter(containerThere);
  for (const c of there) docker(['stop', '-t', '25', c], { quiet: true });
  let r;
  try {
    const mounts = parts.flatMap((p) => ['-v', `${BACKUP_PARTS[p]}:/dst/${p}`]);
    const wipe = parts.map((p) => `find /dst/${p} -mindepth 1 -delete`).join(' && ');
    r = out(['run', '--rm', '--network', 'none', ...mounts, '-v', `${dir}:/in:ro`, BACKUP_IMAGE, 'sh', '-c', `set -e; ${wipe}; tar xzf /in/${name} -C /dst`]);
  } finally {
    for (const c of [...there].reverse()) docker(['start', c], { quiet: true });
  }
  if (r.status !== 0) { backupLog(dir, `fail restore ${name}: ${(r.stderr || '').trim().split('\n').pop() || 'tar failed'} (what was there is in ${before.name})`); return 1; }
  backupLog(dir, `ok restore ${name} (${parts.join(', ')}); what was there before is ${before.name}`);
  return 0;
}

/** What cron runs every minute: the nightly when due, then a queued backup, then a queued restore. */
export function jamesBackupTick({ env = process.env, now = new Date() } = {}) {
  const dir = jamesBackupDir(env); const req = join(dir, 'requests');
  mkdirSync(req, { recursive: true, mode: 0o700 });
  let code = 0;
  if (nightlyDue(readdirSync(dir), now)) code |= runJamesBackup('nightly', { env, now }).ok ? 0 : 1;
  if (existsSync(join(req, 'request-backup'))) { rmSync(join(req, 'request-backup'), { force: true }); code |= runJamesBackup('manual', { env }).ok ? 0 : 1; }
  if (existsSync(join(req, 'request-restore'))) {
    const name = readFileSync(join(req, 'request-restore'), 'utf8').trim();
    rmSync(join(req, 'request-restore'), { force: true });
    code |= restoreJamesBackup(name, { env });
  }
  return code;
}

/** uninstall --all: the cron file and the sidecar go; the backups stay unless keepData is false. */
export function removeJamesBackups({ dryRun = false, keepData = true, env = process.env, cronFile = JAMES_BACKUP_CRON } = {}) {
  const dir = jamesBackupDir(env);
  if (dryRun) {
    say(`would remove ${cronFile} and container ${JAMES_BACKUP_CONTAINER}${keepData ? ` (backups in ${dir} kept)` : ` and the backups in ${dir}`}`);
    return 0;
  }
  if (existsSync(cronFile)) { rmSync(cronFile, { force: true }); say(`removed ${cronFile}`); }
  if (docker(['version'], { quiet: true }).status === 0 && containerThere(JAMES_BACKUP_CONTAINER)) {
    docker(['rm', '-f', JAMES_BACKUP_CONTAINER], { quiet: true }); say(`removed ${JAMES_BACKUP_CONTAINER}`);
  }
  if (keepData) { if (existsSync(dir)) say(`kept James's backups in ${dir}; --james-backups-data removes them too`); }
  else if (existsSync(dir)) { rmSync(dir, { recursive: true, force: true }); say(`removed James's backups in ${dir}`); }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  if (args.includes('--james-web')) {
    process.exit(installJamesWeb({ dryRun: args.includes('--dry-run'), noCache: args.includes('--no-cache') }));
  }
  if (args.includes('--james-backups')) process.exit(installJamesBackups({ dryRun: args.includes('--dry-run') }));
  if (args.includes('--james-backup-tick')) process.exit(jamesBackupTick());
  if (args.includes('--james-backup-now')) process.exit(runJamesBackup('manual').ok ? 0 : 1);
  if (args.includes('--james-restore')) process.exit(restoreJamesBackup(args[args.indexOf('--james-restore') + 1] || ''));
  const { main } = await import('../../../../framework/cli/plugin-lifecycle.mjs');
  await main(['install', ...args], 'hub-landing');
}
