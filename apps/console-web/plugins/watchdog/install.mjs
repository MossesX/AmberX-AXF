#!/usr/bin/env node
/**
 * Installer (plugin-lifecycle@1): data folder + hooks.mjs onInstall + enable, then the settings file.
 *
 * The plugin's data folder holds everything it stores: settings.json (the values of settings.json in this folder,
 * same keys) and the watchdog's cleared log. After the shared install this writes any setting that has no value yet
 * with its default (watchdog.deadLine.enabled on, deadHolderMinutes 5, ghostStepMinutes 5, alert on). A value that is
 * already there is never changed, so installing again is safe. An unreadable settings file is left alone.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, main, readManifest } from '../../../../framework/cli/plugin-lifecycle.mjs';

const FOLDER = 'watchdog';
const HERE = dirname(fileURLToPath(import.meta.url));

/** Every declared setting with its default: { key: default }. */
export function settingDefaults(schemaFile = join(HERE, 'settings.json')) {
  const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
  const out = {};
  for (const g of schema.groups ?? []) for (const s of g.settings ?? []) out[s.key] = s.default;
  return out;
}

/** Write the defaults of settings that have no stored value. Returns the keys it added. */
export function seedSettings(dataDir, defaults = settingDefaults()) {
  const file = join(dataDir, 'settings.json');
  let stored = {};
  if (existsSync(file)) {
    try { stored = JSON.parse(readFileSync(file, 'utf8')); } catch { return []; }
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return [];
  }
  const added = Object.keys(defaults).filter((k) => !(k in stored));
  if (!added.length) return [];
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const next = { $axf: 'watchdog-settings@1', ...stored };
  for (const k of added) next[k] = defaults[k];
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
  return added;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  await main(['install', ...argv], FOLDER);
  if (!process.exitCode) {
    const added = seedSettings(resolve(ROOT, readManifest(FOLDER).lifecycle.dataDir));
    if (added.length && !argv.includes('--json')) console.log(`settings: defaults written for ${added.join(', ')}`);
  }
}
