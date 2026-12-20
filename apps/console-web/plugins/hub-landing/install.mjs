#!/usr/bin/env node
/**
 * Installer (plugin-lifecycle@1): data folder + hooks.mjs onInstall + enable.
 *
 *   node install.mjs [lifecycle flags]          install the plugin into the console (plugin-lifecycle@1)
 *   node install.mjs --james-web [--dry-run]    on the VPS (root): bring up James's stack at james.amberxai.com, his hub
 *                                               AND his pages container (axhub-james-web), from assets/james-hub.compose.yml.
 *                                               Adds JAMES_WEB_TOKEN to his env file when missing (never printed).
 *
 * James's env file is JAMES_ENV_FILE (default /etc/axf/axhub-james/james.env, root only); Brett's hub env is never read.
 * uninstall.mjs --all removes the pages container again (removeJamesWeb below); his hub keeps running.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const JAMES_COMPOSE = join(HERE, 'assets', 'james-hub.compose.yml');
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
export function jamesComposeArgs(envFile) {
  return ['compose', '-f', JAMES_COMPOSE, '--env-file', envFile, 'up', '-d', '--build'];
}

function docker(args, opts = {}) {
  return spawnSync('docker', args, { stdio: opts.quiet ? 'ignore' : 'inherit', env: { ...process.env, ...(opts.env || {}) } });
}

export function installJamesWeb({ dryRun = false, env = process.env } = {}) {
  const envFile = jamesEnvFile(env);
  const cmd = ['docker', ...jamesComposeArgs(envFile)].join(' ');
  if (dryRun) { say(`would run: ${cmd}`); return 0; }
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
  say(`bringing up James's hub and pages: ${cmd}`);
  const r = docker(jamesComposeArgs(envFile), { env: { JAMES_ENV_FILE: envFile } });
  if (r.status !== 0) { say('docker compose failed (see above).'); return r.status || 1; }
  say(`${JAMES_WEB_CONTAINER} is up; James's pages answer on his domain once it's healthy.`);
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

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  if (args.includes('--james-web')) {
    process.exit(installJamesWeb({ dryRun: args.includes('--dry-run') }));
  }
  const { main } = await import('../../../../framework/cli/plugin-lifecycle.mjs');
  await main(['install', ...args], 'hub-landing');
}
